/**
 * 段の報告の robots.txt の欄 (CAPTURE-475・`055`) を確かめ、`crawl_robots`・`crawl_robots_lines` の行に組む。
 *
 * flow (capture-scheduler の plan の段) が、段とホストごとに robots.txt を読んだ結果と当たった行を `robots[]` に、ページごとの
 * 当たった行の番号を `results[].robotsLine` に載せる。ページには番号だけを持たせ、行の字と組はホストごとに 1 度だけ送る
 * (段の報告の 1 MiB の上限に掛からないように)。
 *
 * **食い違う報告は 400 で断り、何も書かない** (例外の行の番号と同じ扱い) —— 番号の行がどこにも無いページを黙って記録すると、
 * 画面は「何行目」と言えないまま、番号だけが残る。DB の CHECK に任せると 500 になり、訳が読めない。
 *
 * 純粋な関数にしてあるのは、この repo の試験が DB を立てないから (`crawl/decisions.ts` と同じ)。
 */
import type { CrawlRobotsOutcome } from "../db/database.js";
import { parseHttpUrl } from "./scope.js";

/** 段とホストごとの robots.txt の読み (段の報告の `robots[]` の 1 件)。 */
export interface RobotsReport {
  /** ページの URL の host と同じ形 (port 付き)。 */
  host: string;
  origin: string;
  outcome: CrawlRobotsOutcome;
  httpStatus?: number;
  fetchedAt?: string;
  userAgent: string;
  token: string;
  lines?: RobotsLineReport[];
  /** 撮った時の本文の sha256 (`056`)。fetched の時だけ。先に `PUT /api/crawls/:id/robots-txt/:sha256` で置いた本文を指す。 */
  bodySha256?: string;
  /** 取った本文の、切る前のバイトの大きさ (`056`)。fetched の時だけ。 */
  bodyBytes?: number;
  /** 500 KiB で切ったか (`056`)。fetched の時だけ。 */
  truncated?: boolean;
}

/** 当たった行 1 つ。 */
export interface RobotsLineReport {
  line: number;
  rule: string;
  groupLine: number;
  agents: string;
}

export interface RobotsRow {
  crawlId: string;
  depth: number;
  host: string;
  origin: string;
  outcome: CrawlRobotsOutcome;
  httpStatus: number | null;
  fetchedAt: string | null;
  userAgent: string;
  token: string;
  bodySha256: string | null;
  bodyBytes: number | null;
  truncated: boolean | null;
}

export interface RobotsLineRow {
  crawlId: string;
  depth: number;
  host: string;
  line: number;
  rule: string;
  groupLine: number;
  agents: string;
}

export type RobotsRows =
  | { robots: RobotsRow[]; lines: RobotsLineRow[] }
  | { error: string; detail: Record<string, unknown> };

/** HTTP の状態を持つ結果。 */
const WITH_STATUS: ReadonlySet<CrawlRobotsOutcome> = new Set([
  "fetched",
  "missing",
  "server-error",
]);

/**
 * 報告の欄を確かめて行に組む。確かめるのは、DB の制約が 500 で落とす物と、記録が食い違う物:
 *
 * - 同じホストの読みが 2 つ (主キーがぶつかる)・同じホストの同じ行が 2 つ
 * - 結果と HTTP の状態・取った時刻の組 (`crawl_robots` の CHECK と同じ)
 * - 組の頭が当たった行より前に無い
 * - ページの `robotsLine` が正の数なのに、そのホストの `lines` に同じ行が無い
 */
export const robotsRowsOf = (
  crawlId: string,
  depth: number,
  robots: readonly RobotsReport[],
  results: readonly { url: string; robotsLine?: number }[],
): RobotsRows => {
  const byHost = new Map<string, RobotsReport>();
  const rows: RobotsRow[] = [];
  const lines: RobotsLineRow[] = [];
  for (const read of robots) {
    if (byHost.has(read.host)) {
      return { error: "robots has the same host twice", detail: { host: read.host } };
    }
    byHost.set(read.host, read);
    if ((read.httpStatus !== undefined) !== WITH_STATUS.has(read.outcome)) {
      return {
        error: "robots httpStatus does not go with its outcome",
        detail: { host: read.host, outcome: read.outcome },
      };
    }
    if ((read.fetchedAt === undefined) !== (read.outcome === "not-read")) {
      return {
        error: "robots fetchedAt does not go with its outcome",
        detail: { host: read.host, outcome: read.outcome },
      };
    }
    const bodied =
      read.bodySha256 !== undefined || read.bodyBytes !== undefined || read.truncated !== undefined;
    if (bodied && read.outcome !== "fetched") {
      return {
        error: "robots body fields go only with a fetched robots.txt",
        detail: { host: read.host, outcome: read.outcome },
      };
    }
    rows.push({
      crawlId,
      depth,
      host: read.host,
      origin: read.origin,
      outcome: read.outcome,
      httpStatus: read.httpStatus ?? null,
      fetchedAt: read.fetchedAt ?? null,
      userAgent: read.userAgent,
      token: read.token,
      bodySha256: read.bodySha256 ?? null,
      bodyBytes: read.bodyBytes ?? null,
      truncated: read.truncated ?? null,
    });
    const seen = new Set<number>();
    for (const at of read.lines ?? []) {
      if (seen.has(at.line)) {
        return {
          error: "robots lines has the same line twice",
          detail: { host: read.host, line: at.line },
        };
      }
      seen.add(at.line);
      if (at.groupLine >= at.line) {
        return {
          error: "robots lines groupLine is not before its line",
          detail: { host: read.host, line: at.line },
        };
      }
      lines.push({ crawlId, depth, host: read.host, ...at });
    }
  }

  const unknown: { url: string; robotsLine: number }[] = [];
  for (const page of results) {
    if (page.robotsLine === undefined || page.robotsLine < 1) continue;
    const host = parseHttpUrl(page.url)?.host;
    const read = host === undefined ? undefined : byHost.get(host);
    if (!(read?.lines ?? []).some(({ line }) => line === page.robotsLine)) {
      unknown.push({ url: page.url, robotsLine: page.robotsLine });
    }
  }
  if (unknown.length > 0) {
    return { error: "robotsLine is not a line in robots of its host", detail: { pages: unknown } };
  }
  return { robots: rows, lines };
};
