/**
 * 段の報告で締めるとき、1 枚も撮れていなければ failed にする (`crawl/close.ts`)。
 *
 * 本物の Kysely に SQL を組ませ、実行の直前で取り上げる代役 (`recording-db.ts`) で見る。走っている行だけを
 * 締める条件そのものは `routes-crawl-decisions.test.ts`。ここで見るのは、数え方と、書く値。
 *
 * `admitLevel` は偽物にする。拾い直し (`failed` の報告に成功の manifest が在る) の場面を、manifest を
 * 組まずに作るため。
 */
import { describe, it, expect, vi } from "vitest";
import Fastify from "fastify";
import type { CrawlRouteDeps } from "../src/api/crawls.js";
import { nothingCaptured, nothingCapturedError } from "../src/crawl/close.js";
import { LEVEL_KEY, levelResponder } from "./level-responder.js";
import { recordingDb, type RecordedQuery } from "./recording-db.js";

vi.mock("../src/crawl/admit-level.js", () => ({ admitLevel: vi.fn() }));

const { admitLevel } = await import("../src/crawl/admit-level.js");
const { registerCrawlRoutes } = await import("../src/api/crawls.js");
const { parseCaptureFormats } = await import("../src/config/capture-formats.js");

const CRAWL = "d272d256-e528-4581-bb4e-8d9477d78196";
const TASK = "550e8400-e29b-41d4-a716-446655440000";
const SEED = "https://site.test/";
const OTHER = "https://site.test/other";
/** 段の報告に渡す OpenFGA の client。admitLevel に同じ物が渡るかを見る */
const FGA = { check: () => Promise.resolve({ allowed: true }), write: () => Promise.resolve({}) };
const SUBJECT = { "x-capture-ledger-subject": "alice", "x-capture-ledger-organizations": "acme" };

const crawlRow = (
  over: { pagesCaptured?: number; pagesDiscovered?: number; state?: string } = {},
) => ({
  id: CRAWL,
  seeds: [SEED],
  rules: [{ follow: "same-host" }],
  orgId: "acme",
  requestedBy: "alice",
  state: "running",
  stopReason: null,
  maxDepth: 2,
  maxPages: 20,
  perHostDelayMs: 0,
  hostParallelism: 1,
  pagesDiscovered: 0,
  pagesCaptured: 0,
  artifactKeyPrefix: null,
  captureScripts: [],
  variables: {},
  secrets: {},
  ...over,
});

/** 次の段が無い報告を投げ、応答と、締める UPDATE を返す。 */
const close = async (
  results: Record<string, unknown>[],
  opts: { row?: ReturnType<typeof crawlRow>; recovered?: string[] } = {},
): Promise<{
  status: number;
  body: unknown;
  update: RecordedQuery | undefined;
  /** 段の行に書いた数 (CAPTURE-180)。足さずに書く */
  levelCounts: RecordedQuery | undefined;
  /** クロールの合計の書き直し (段の行の和) */
  totals: RecordedQuery | undefined;
  queries: RecordedQuery[];
  /** 偽の admitLevel が返った時点で、記録されていた SQL の数 (CAPTURE-334) */
  admittedAt: number | undefined;
  /** 偽の admitLevel が受け取った OpenFGA の client */
  admittedWith: unknown;
}> => {
  let admittedAt: number | undefined;
  let admittedWith: unknown;
  vi.mocked(admitLevel).mockImplementation(async (_pages, options) => {
    admittedWith = options.fga;
    // 届ける手を模して、少し待ってから返る。返った時点の SQL の数を控える
    await new Promise((settle) => setImmediate(settle));
    admittedAt = queries.length;
    return {
      admittedUrls: opts.recovered ?? [],
      logCounts: new Map(),
    } as unknown as Awaited<ReturnType<typeof admitLevel>>;
  });
  const { db, queries } = recordingDb(
    [
      [opts.row ?? crawlRow()], // クロールの行
      ...results.map(() => [{ id: "11" }]), // 報告した行を閉じる
      ...(results.some((page) => "taskId" in page) ? [[]] : []), // capture_submissions
      ...(opts.recovered === undefined ? [] : [[]]), // 拾い直した行を直す
      [{ url: SEED }, { url: OTHER }], // crawl_pages の URL
      [], // crawls の集計
    ],
    levelResponder(),
  );
  const app = Fastify({ logger: false, ajv: { customOptions: { removeAdditional: false } } });
  registerCrawlRoutes(app, {
    db,
    fga: FGA,
    resolveIdentity: () => Promise.resolve({ subject: "alice", organizations: ["acme"] }),
    dispatch: () => Promise.resolve(),
    s3: {},
    bucket: "b",
    capture: parseCaptureFormats("wacz", false),
  } as unknown as CrawlRouteDeps);
  await app.ready();
  const res = await app.inject({
    method: "POST",
    url: `/api/crawls/${CRAWL}/pages`,
    headers: { ...SUBJECT, "idempotency-key": LEVEL_KEY },
    payload: {
      depth: 1,
      compiled: { typescript: "6.0.3", hostTypes: "v0.2.0", scripts: [] },
      results,
    },
  });
  await app.close();
  return {
    status: res.statusCode,
    body: res.json(),
    update: queries.find((query) => query.sql.startsWith('update "crawls" set "stop_reason"')),
    levelCounts: queries.find((query) =>
      query.sql.startsWith('update "crawl_levels" set "pages_captured"'),
    ),
    totals: queries.find((query) => query.sql.startsWith('update "crawls" set "pages_captured"')),
    queries,
    admittedAt,
    admittedWith,
  };
};

describe("1 枚も撮れずに終わったクロール", () => {
  it("全部が取れなければ failed で締め、理由を error に書く", async () => {
    const reason = "failed: s3://browserhive/x.wacz: 500 InternalError (3 attempts, 20s)";
    const { status, body, update } = await close([
      { url: SEED, status: "failed", skipReason: reason },
      { url: OTHER, status: "failed", skipReason: "http_error: HTTP 404: Not Found" },
    ]);
    expect(status).toBe(200);
    expect(body).toEqual({ next: [], stopReason: "failed" });
    // 走っている行だけを動かす条件は、state・stop_reason・error の 3 つとも更新の中に在る
    // 数は足さない —— 段の行に書き、合計は段の行の和で書き直す (CAPTURE-180)
    expect(update?.sql).toBe(
      'update "crawls" set "stop_reason" = case when "state" = $1 then $2 else "stop_reason" end, ' +
        '"state" = case when "state" = $3 then $4 else "state" end, ' +
        '"finished_at" = case when "state" = $5 then $6 else "finished_at" end, ' +
        '"error" = case when "state" = $7 then $8 else "error" end, ' +
        '"error_key" = case when "state" = $9 then $10 else "error_key" end, ' +
        '"error_params" = case when "state" = $11 then $12::jsonb else "error_params" end ' +
        'where "id" = $13',
    );
    const parameters = update?.parameters ?? [];
    expect(parameters.slice(0, 5)).toEqual(["running", "failed", "running", "failed", "running"]);
    expect(parameters[6]).toBe("running");
    expect(parameters[7]).toBe(
      `1 枚も撮れませんでした（取れず 2・見送り 0）。最初の理由: ${reason}`,
    );
    // 文の鍵と埋めた値 (`048`)。字と同じく、走っている行にだけ書く
    expect(parameters[8]).toBe("running");
    expect(parameters[9]).toBe("crawl.nothingCapturedBecause");
    expect(parameters[10]).toBe("running");
    expect(JSON.parse(String(parameters[11]))).toEqual({ failed: 2, skipped: 0, reason });
    expect(parameters[12]).toBe(CRAWL);
  });

  it("全部を見送っても failed で締め、見送りの数と理由を書く", async () => {
    const { body, update } = await close([{ url: SEED, status: "skipped", skipReason: "robots" }]);
    expect(body).toEqual({ next: [], stopReason: "failed" });
    expect(update?.parameters).toContain("failed");
    expect(update?.parameters).toContain(
      "1 枚も撮れませんでした（取れず 0・見送り 1）。最初の理由: robots",
    );
    expect(update?.parameters).toContain("crawl.nothingCapturedBecause");
    expect(update?.parameters).toContain(
      JSON.stringify({ failed: 0, skipped: 1, reason: "robots" }),
    );
  });
});

describe("1 枚でも撮れたクロール", () => {
  /**
   * 書いた状態と、エラーの欄を書かないことを見る。理由は試験ごとに渡す —— 深さ 2 を頼んでリンクが 1 本も
   * 無ければ `no_links`、前の段でリンクを見つけていれば `completed`（CAPTURE-245）。
   */
  const expectSucceeded = (
    {
      body,
      update,
    }: {
      body: unknown;
      update: RecordedQuery | undefined;
    },
    stopReason: "completed" | "no_links",
  ): void => {
    expect(body).toEqual({ next: [], stopReason });
    expect(update?.parameters).toContain("succeeded");
    expect(update?.parameters).not.toContain("failed");
    expect(update?.sql).not.toContain('"error"');
  };

  /**
   * 締めるのは、入れた物の権限を OpenFGA へ届け終えた後 (CAPTURE-334)。届ける前に締めると、締まった直後の
   * WACZ の署名付き URL が 404 になる。admitLevel が届け終わるまで待って返るので、締めの UPDATE はその後に来る。
   */
  it("入れた物を届け終えてから締める（admitLevel が返った後に締めの UPDATE）", async () => {
    const closed = await close([
      { url: SEED, status: "captured", taskId: TASK, manifestLocation: "s3://b/x.result.json" },
    ]);

    expect(closed.status).toBe(200);
    expect(closed.admittedWith).toBe(FGA);
    expect(closed.admittedAt).toBeDefined();
    const closing = closed.queries.findIndex((query) =>
      query.sql.startsWith('update "crawls" set "stop_reason"'),
    );
    expect(closing).toBeGreaterThanOrEqual(closed.admittedAt ?? Infinity);
  });

  it("取れないページが混ざっても succeeded で締める", async () => {
    expectSucceeded(
      await close([
        { url: SEED, status: "captured" },
        { url: OTHER, status: "failed", skipReason: "http_error: HTTP 404: Not Found" },
      ]),
      "no_links",
    );
  });

  it("最後の段が全部取れなくても、前の段で撮れていれば succeeded で締める", async () => {
    expectSucceeded(
      await close(
        [{ url: OTHER, status: "failed", skipReason: "http_error: HTTP 404: Not Found" }],
        { row: crawlRow({ pagesCaptured: 3, pagesDiscovered: 3 }) },
      ),
      "completed",
    );
  });

  // 報告は flow の言い分で、正本は manifest。数えた結果と capture-ledger の中身が食い違わないように
  it("failed と報告されても manifest から拾い直せたら撮れたと数え、succeeded で締める", async () => {
    const closed = await close(
      [
        {
          url: SEED,
          status: "failed",
          skipReason: "no report",
          taskId: TASK,
          manifestLocation: "s3://b/x.result.json",
        },
      ],
      { recovered: [SEED] },
    );
    expectSucceeded(closed, "no_links");
    expect(closed.levelCounts?.parameters[0]).toBe(1);
  });
});

describe("締めたクロールに届いた、1 枚も撮れていない報告", () => {
  // CAPTURE-77・CAPTURE-180: ページは記録するが、状態は書かず (締めた時の理由を上書きしない)、次の段も作らない
  it("状態の UPDATE を送らず、合計だけを段の行から数え直す", async () => {
    const { status, body, update, totals } = await close(
      [{ url: SEED, status: "failed", skipReason: "http_error: HTTP 404: Not Found" }],
      { row: crawlRow({ state: "failed" }) },
    );
    expect(status).toBe(200);
    expect(body).toEqual({ next: [], stopReason: null });
    expect(update).toBeUndefined();
    expect(totals).toBeDefined();
  });
});

describe("nothingCaptured", () => {
  it("理由が在れば、数と理由を値に持つ鍵", () => {
    expect(
      nothingCaptured([
        { status: "failed", skipReason: "http_error: HTTP 404: Not Found" },
        { status: "skipped", skipReason: "robots" },
      ]),
    ).toEqual({
      key: "crawl.nothingCapturedBecause",
      params: { failed: 1, skipped: 1, reason: "http_error: HTTP 404: Not Found" },
    });
  });

  it("理由が無ければ、数だけの鍵", () => {
    expect(nothingCaptured([{ status: "failed" }])).toEqual({
      key: "crawl.nothingCaptured",
      params: { failed: 1, skipped: 0 },
    });
  });

  it("200 字の境で割れた絵文字 (片割れのサロゲート) は、U+FFFD に替える", () => {
    // 片割れは JSON で \\ud83d と書かれ、Postgres の jsonb が断る (値を書く UPDATE ごと落ちる)
    const told = nothingCaptured([{ status: "failed", skipReason: `${"あ".repeat(199)}😀の後ろ` }]);
    const reason = String(told.params["reason"]);
    expect(reason).toBe(`${"あ".repeat(199)}\uFFFD`);
    expect(JSON.stringify(told.params)).not.toMatch(/\\ud[89a-f]/iu);
    // 字 (`error`) も、同じ理由から組む —— 値から日本語で組み直した字と 1 字も違わない
    expect(
      nothingCapturedError([{ status: "failed", skipReason: `${"あ".repeat(199)}😀の後ろ` }]),
    ).toBe(`1 枚も撮れませんでした（取れず 1・見送り 0）。最初の理由: ${"あ".repeat(199)}\uFFFD`);
  });

  it("もともと片割れを含む理由も、U+FFFD に替える。揃った対はそのまま", () => {
    const told = nothingCaptured([{ status: "failed", skipReason: "a\uD83Db\uDE00c 😀" }]);
    expect(told.params["reason"]).toBe("a\uFFFDb\uFFFDc 😀");
  });

  it("理由は 200 字で切って値に入れる", () => {
    expect(
      nothingCaptured([{ status: "failed", skipReason: "あ".repeat(201) }]).params["reason"],
    ).toBe("あ".repeat(200));
  });
});

describe("nothingCapturedError", () => {
  it("取れなかった理由を、見送りの理由より先に出す", () => {
    expect(
      nothingCapturedError([
        { status: "skipped", skipReason: "robots" },
        { status: "failed", skipReason: "http_error: HTTP 404: Not Found" },
      ]),
    ).toBe(
      "1 枚も撮れませんでした（取れず 1・見送り 1）。最初の理由: http_error: HTTP 404: Not Found",
    );
  });

  it("例外の行の上限で見送ったページだけのクロールも、理由の字のまま読める", () => {
    expect(
      nothingCapturedError([
        { status: "skipped", skipReason: "robots-exemption-limit" },
        { status: "skipped", skipReason: "robots" },
      ]),
    ).toBe("1 枚も撮れませんでした（取れず 0・見送り 2）。最初の理由: robots-exemption-limit");
  });

  it("理由が無ければ数だけを言う", () => {
    expect(nothingCapturedError([{ status: "failed" }])).toBe(
      "1 枚も撮れませんでした（取れず 1・見送り 0）。",
    );
  });

  it("報告が空でも文を作る", () => {
    expect(nothingCapturedError([])).toBe("1 枚も撮れませんでした（取れず 0・見送り 0）。");
  });

  it("理由は 200 字までで切る", () => {
    expect(nothingCapturedError([{ status: "failed", skipReason: "あ".repeat(201) }])).toBe(
      `1 枚も撮れませんでした（取れず 1・見送り 0）。最初の理由: ${"あ".repeat(200)}`,
    );
  });
});
