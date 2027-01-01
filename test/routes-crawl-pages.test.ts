/**
 * クロールのページと、1 ページの取り込みのログを読むエンドポイント。
 *
 * 本物の Kysely に SQL を組ませ、実行の直前で取り上げる代役 (`recording-db.ts`) で見る。返す行は試験が並べた物
 * なので、**SQL が Postgres で本当に通るかはここでは言えない** (この repo に DB の試験は無い)。ここで見るのは、
 * 組まれた SQL の形 (task_id はどちらも uuid で cast しない・ページはクロールとの組で引く) と、エンドポイントが答える形 (並び・続き・
 * 読めない理由・認可・400・502)。保管庫は、読みに来た鍵を数える偽物。
 */
import { describe, it, expect } from "vitest";
import Fastify, { type FastifyError, type FastifyInstance } from "fastify";
import { registerCrawlRoutes, type CrawlRouteDeps } from "../src/api/crawls.js";
import { parseCaptureFormats } from "../src/config/capture-formats.js";
import { LEVEL_KEY, levelResponder, type LevelOptions } from "./level-responder.js";
import { recordingDb, type RecordedQuery } from "./recording-db.js";

const CRAWL = "d272d256-e528-4581-bb4e-8d9477d78196";
const TASK = "550e8400-e29b-41d4-a716-446655440000";
const ARCHIVE = "0f1e2d3c-4b5a-4978-8796-a5b4c3d2e1f0";
/** その WACZ を撮った時刻 (`archives.captured_at`)。 */
const CAPTURED_AT = "2026-11-04T00:00:00.000Z";
const SUBJECT = { "x-capture-ledger-subject": "alice", "x-capture-ledger-organizations": "acme" };
/** 報告が運んだ鍵。BrowserHive の命名規則では作れない綴り (組み直す実装なら別の鍵を読みに行く)。 */
const KEY = "elsewhere/x y+z.result.json";

/** 保管庫に置いた物。object は JSON にして返し、文字列はそのまま返し、Error は投げる。無い鍵は NoSuchKey。 */
type Stored = object | string | Error;

interface Built {
  app: FastifyInstance;
  queries: RecordedQuery[];
  /** 保管庫から読みに来た `bucket/鍵`。 */
  read: string[];
}

const build = async (opts: {
  /** 段の行の答え方 (`level-responder.ts`)。省けば受け取り確認済みの段 */
  level?: LevelOptions;
  results?: readonly (readonly object[])[];
  allowed?: boolean;
  store?: Record<string, Stored>;
  /** 閲覧権限のあるアーカイブ (`can_view`)。渡すと、再生の確かめが在る配備になる */
  view?: readonly string[] | Error;
}): Promise<Built> => {
  const { db, queries } = recordingDb(opts.results, levelResponder(opts.level));
  const read: string[] = [];
  const s3 = {
    send: (command: { input: { Bucket: string; Key: string } }) => {
      read.push(`${command.input.Bucket}/${command.input.Key}`);
      const stored = opts.store?.[command.input.Key];
      if (stored === undefined) {
        // 本物の SDK が無い鍵に投げる物 (`archive/s3.ts` の isNotFound が name で見分ける)
        const missing = Object.assign(new Error("The specified key does not exist."), {
          name: "NoSuchKey",
        });
        return Promise.reject(missing);
      }
      if (stored instanceof Error) return Promise.reject(stored);
      const body = typeof stored === "string" ? stored : JSON.stringify(stored);
      return Promise.resolve({ Body: { transformToString: () => Promise.resolve(body) } });
    },
  };
  const app = Fastify({ logger: false, ajv: { customOptions: { removeAdditional: false } } });
  app.setErrorHandler((error: FastifyError, _request, reply) => {
    if (error.statusCode !== undefined && error.statusCode < 500) return reply.send(error);
    return reply.code(500).send({ error: "internal error", message: error.message });
  });
  registerCrawlRoutes(app, {
    db,
    fga: {
      check: () => Promise.resolve({ allowed: opts.allowed ?? true }),
      batchCheck: (req: { checks: { object: string }[] }) => {
        const { view } = opts;
        if (view instanceof Error) return Promise.reject(view);
        return Promise.resolve({
          result: req.checks.map(({ object }) => ({
            allowed: view?.includes(object.replace(/^archive:/, "")),
            request: { object },
          })),
        });
      },
    },
    ...(opts.view && {
      fidelity: {
        since: new Date(CAPTURED_AT),
        reads: {
          summaries: (archives: readonly { id: string }[]) =>
            Promise.resolve(
              new Map(archives.map(({ id }) => [id, { state: "done", verdict: "differs" }])),
            ),
        },
      },
    }),
    resolveIdentity: () => Promise.resolve({ subject: "alice", organizations: ["acme"] }),
    dispatch: () => Promise.resolve(undefined),
    s3,
    bucket: "b",
    capture: parseCaptureFormats("wacz", false),
  } as unknown as CrawlRouteDeps);
  await app.ready();
  return { app, queries, read };
};

const get = async (url: string, opts: Parameters<typeof build>[0] = {}) => {
  const built = await build(opts);
  const res = await built.app.inject({ method: "GET", url, headers: SUBJECT });
  await built.app.close();
  return { res, queries: built.queries, read: built.read };
};

/** DB が返すページの行 (`pageRows` の select の形)。 */
const row = (over: Record<string, unknown> = {}) => ({
  id: "42",
  url: "https://site.test/",
  depth: 0,
  state: "captured",
  skipReason: null,
  taskId: TASK,
  logCounts: { debug: 0, info: 12, warn: 1, error: 0, dropped: 0 },
  // robots.txt を例外で外したページだけが、行の番号を持つ (`047`)
  robotsExemptionId: null,
  robotsLine: null,
  robotsRule: null,
  robotsGroupLine: null,
  robotsAgents: null,
  robotsToken: null,
  robotsBodySha256: null,
  archiveId: ARCHIVE,
  capturedAt: new Date(CAPTURED_AT),
  bundledRev: 2,
  // 読み込みの後の節目のスクリーンショット (`archive_screenshots` を left join した列)
  shotStage: "after-load",
  shotSkipped: null,
  shotBytes: 47692,
  shotProblem: null,
  ...over,
});

/** BrowserHive が `.result.json` に書くとおりの答え (`log` は持たない)。 */
const manifest = {
  taskId: TASK,
  url: "https://site.test/",
  labels: [],
  status: "success",
  timestamp: "2026-11-04T00:00:00.000Z",
  captureProcessingTimeMs: 100,
  artifacts: { wacz: "s3://b/x.wacz" },
};

/** BrowserHive v24.0.0 から答えと `.result.json` に載る取り込みのログ。行は届いた順 (`ms` が減らない)。 */
const log = {
  lines: [
    {
      at: "2026-11-04T05:12:04.551Z",
      ms: 4522,
      dpr: 1,
      source: "script",
      script: "egov-law-search",
      level: "info",
      msg: "検索語を入れて押した",
      data: { query: "個人情報" },
    },
    {
      at: "2026-11-04T05:12:14.531Z",
      ms: 14531,
      dpr: 1,
      source: "script",
      script: "egov-law-search",
      level: "warn",
      msg: "件数が出ない",
      data: { remainingMs: 17343 },
    },
    { at: "2026-11-04T05:12:14.873Z", ms: 14873, source: "page", level: "error", msg: "Uncaught" },
  ],
  counts: { debug: 0, info: 1, warn: 1, error: 1 },
  dropped: 0,
};

describe("クロールの一覧の行", () => {
  it("深さの上限を選んで行に載せる（capture-workbench が「このページだけ」と言うのに要る）", async () => {
    // 手書きの代役 (`routes-crawls.test.ts`) は行を丸ごと返すので、select に書き忘れても緑のまま。ここで SQL を見る
    const { res, queries } = await get("/api/crawls", {
      results: [[{ id: CRAWL, maxDepth: 0 }]],
    });
    expect(res.statusCode).toBe(200);
    expect(queries[0]?.sql).toContain('"max_depth"');
    expect(res.json<{ crawls: { maxDepth: number }[] }>().crawls[0]?.maxDepth).toBe(0);
  });
});

describe("クロールのページを読む", () => {
  const url = `/api/crawls/${CRAWL}/pages`;

  it("ページを id の昇順で返し、WACZ は task_id で cast せずに繋ぐ（続きが無ければ next は null）", async () => {
    const pending = row({
      id: "43",
      url: "https://site.test/next",
      depth: 1,
      state: "pending",
      taskId: null,
      logCounts: null,
      archiveId: null,
      capturedAt: null,
      bundledRev: null,
      shotStage: null,
    });
    const failed = row({
      id: "44",
      url: "https://site.test/slow",
      depth: 1,
      state: "failed",
      skipReason: "timeout: capture exceeded its budget",
      // 例外で外して撮りに行き、撮れなかったページにも番号は残る
      robotsExemptionId: "7",
      archiveId: null,
      capturedAt: null,
      bundledRev: null,
      shotStage: null,
    });
    const { res, queries } = await get(url, {
      results: [[{ id: CRAWL }], [row(), pending, failed]],
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      pages: [
        {
          id: "42",
          url: "https://site.test/",
          depth: 0,
          state: "captured",
          reason: null,
          taskId: TASK,
          archiveId: ARCHIVE,
          // WACZ を撮った時刻と、その WACZ が最初に入った合本のバージョン (`027`)
          capturedAt: CAPTURED_AT,
          bundledRev: 2,
          logCounts: { debug: 0, info: 12, warn: 1, error: 0, dropped: 0 },
          // robots.txt を例外で外していないページは null
          robotsExemptionId: null,
          robotsMatch: null,
          // 読み込みの後の節目のスクリーンショット (`api/stage-screenshot.ts`)
          screenshot: { stage: "after-load", bytes: 47692 },
          fidelity: null,
        },
        {
          id: "43",
          url: "https://site.test/next",
          depth: 1,
          state: "pending",
          reason: null,
          taskId: null,
          archiveId: null,
          capturedAt: null,
          bundledRev: null,
          logCounts: null,
          robotsExemptionId: null,
          robotsMatch: null,
          screenshot: null,
          fidelity: null,
        },
        {
          id: "44",
          url: "https://site.test/slow",
          depth: 1,
          state: "failed",
          reason: "timeout: capture exceeded its budget",
          taskId: TASK,
          archiveId: null,
          capturedAt: null,
          bundledRev: null,
          logCounts: { debug: 0, info: 12, warn: 1, error: 0, dropped: 0 },
          robotsExemptionId: "7",
          robotsMatch: null,
          screenshot: null,
          fidelity: null,
        },
      ],
      next: null,
    });

    expect(queries[0]?.sql).toBe('select "id" from "crawls" where "id" = $1');
    expect(queries[1]?.sql).toBe(
      'select distinct on ("p"."id") "p"."id", "p"."url", "p"."depth", "p"."state", "p"."skip_reason", ' +
        '"p"."task_id", "p"."log_counts", "p"."robots_exemption_id", "p"."robots_line", "rl"."rule" as "robots_rule", ' +
        '"rl"."group_line" as "robots_group_line", "rl"."agents" as "robots_agents", "rr"."token" as "robots_token", "rr"."body_sha256" as "robots_body_sha256", ' +
        '"a"."id" as "archive_id", "a"."captured_at", ' +
        '"a"."replay_bundle_rev" as "bundled_rev", "sh"."stage" as "shot_stage", "sh"."skipped" as "shot_skipped", ' +
        '"sh"."bytes" as "shot_bytes", "sh"."problem" as "shot_problem" from "crawl_pages" as "p" ' +
        'left join "archives" as "a" on "p"."task_id" = "a"."task_id" ' +
        // 絵は読み込みの後の 1 枚。時点は字で埋める (引数の番号をずらさない)
        'left join "archive_screenshots" as "sh" on "sh"."archive_id" = "a"."id" and "sh"."stage" = \'after-load\' ' +
        'left join "crawl_robots_lines" as "rl" on "rl"."crawl_id" = "p"."crawl_id" and "rl"."depth" = "p"."depth" ' +
        'and "rl"."host" = "p"."host" and "rl"."line" = "p"."robots_line" ' +
        'left join "crawl_robots" as "rr" on "rr"."crawl_id" = "p"."crawl_id" and "rr"."depth" = "p"."depth" ' +
        'and "rr"."host" = "p"."host" ' +
        'where "p"."crawl_id" = $1 order by "p"."id", "a"."created_at" limit $2',
    );
    // 既定の 100 本より 1 本多く引く (続きが在るかを言うため)
    expect(queries[1]?.parameters).toEqual([CRAWL, 101]);
  });

  it("再生の確かめの欄は、アーカイブの閲覧権限のある行だけに出す", async () => {
    const other = "1f1e2d3c-4b5a-4978-8796-a5b4c3d2e1f1";
    const { res } = await get(url, {
      view: [ARCHIVE],
      results: [
        [{ id: CRAWL }],
        [row(), row({ id: "43", archiveId: other }), row({ id: "44", archiveId: null })],
      ],
    });
    expect(
      res.json<{ pages: { fidelity: unknown }[] }>().pages.map((page) => page.fidelity),
    ).toEqual([{ state: "done", verdict: "differs" }, null, null]);
  });

  it("閲覧権限を訊けなくても、ページの一覧は答える（再生の確かめの欄は null）", async () => {
    const { res } = await get(url, {
      view: new Error("OpenFGA が答えない"),
      results: [[{ id: CRAWL }], [row()]],
    });
    expect(res.statusCode).toBe(200);
    expect(res.json<{ pages: { fidelity: unknown }[] }>().pages[0]?.fidelity).toBeNull();
  });

  it("limit より 1 本多く返れば、最後に返したページの id を next にし、after はその次から引く", async () => {
    const { res, queries } = await get(`${url}?after=7&limit=2`, {
      results: [[{ id: CRAWL }], [row({ id: "8" }), row({ id: "9" }), row({ id: "10" })]],
    });
    expect(res.statusCode).toBe(200);
    const body = res.json<{ pages: { id: string }[]; next: string | null }>();
    expect(body.pages.map((page) => page.id)).toEqual(["8", "9"]);
    expect(body.next).toBe("9");
    expect(queries[1]?.sql).toContain('where "p"."crawl_id" = $1 and "p"."id" > $2 order by');
    expect(queries[1]?.parameters).toEqual([CRAWL, "7", 3]);
  });

  it("ちょうど limit 本なら next は null", async () => {
    const { res } = await get(`${url}?limit=2`, {
      results: [[{ id: CRAWL }], [row({ id: "8" }), row({ id: "9" })]],
    });
    expect(res.json()).toMatchObject({ next: null });
  });

  it("after は数字だけで 18 桁まで、limit は 1〜500。外れは 400 で、DB を引かない", async () => {
    for (const query of [
      "after=abc",
      "after=-1",
      "after=1.5",
      "after=",
      `after=${"9".repeat(19)}`,
      "limit=0",
      "limit=501",
      "limit=1.5",
      "limit=x",
    ]) {
      const { res, queries } = await get(`${url}?${query}`);
      expect(res.statusCode, query).toBe(400);
      expect(queries, query).toEqual([]);
    }
    // 境目の内側は通る (外れの 400 が、境目を広く取りすぎた schema のせいではないことの確かめ)
    for (const query of [`after=${"9".repeat(18)}`, "after=0", "limit=500", "limit=1"]) {
      const { res } = await get(`${url}?${query}`, { results: [[{ id: CRAWL }], []] });
      expect(res.statusCode, query).toBe(200);
    }
  });

  it("クロールが無ければ 404 で、ページを引かない", async () => {
    const { res, queries } = await get(url, { results: [[]] });
    expect(res.statusCode).toBe(404);
    expect(queries).toHaveLength(1);
  });

  it("許可が無ければ 404 で、DB を引かない", async () => {
    const { res, queries } = await get(url, { allowed: false });
    expect(res.statusCode).toBe(404);
    expect(queries).toEqual([]);
  });
});

describe("1 ページの取り込みのログを読む", () => {
  const url = `/api/crawls/${CRAWL}/pages/42/log`;
  /** 読めなかったときの答え。ページは一覧と同じ形。 */
  const unreadable = (reason: string, over: Record<string, unknown> = {}) => ({
    page: {
      id: "42",
      url: "https://site.test/",
      depth: 0,
      state: "captured",
      reason: null,
      taskId: TASK,
      archiveId: ARCHIVE,
      capturedAt: CAPTURED_AT,
      bundledRev: 2,
      logCounts: { debug: 0, info: 12, warn: 1, error: 0, dropped: 0 },
      robotsExemptionId: null,
      robotsMatch: null,
      screenshot: { stage: "after-load", bytes: 47692 },
      ...over,
    },
    log: null,
    reason,
  });

  it("ページはクロールとの組で引き、capture_submissions は task_id で cast せずに繋ぐ", async () => {
    const { queries } = await get(url, { results: [[row({ manifestKey: null })]] });
    expect(queries).toHaveLength(1);
    expect(queries[0]?.sql).toBe(
      'select distinct on ("p"."id") "p"."id", "p"."url", "p"."depth", "p"."state", "p"."skip_reason", ' +
        '"p"."task_id", "p"."log_counts", "p"."robots_exemption_id", "p"."robots_line", "rl"."rule" as "robots_rule", ' +
        '"rl"."group_line" as "robots_group_line", "rl"."agents" as "robots_agents", "rr"."token" as "robots_token", "rr"."body_sha256" as "robots_body_sha256", ' +
        '"a"."id" as "archive_id", "a"."captured_at", ' +
        '"a"."replay_bundle_rev" as "bundled_rev", "sh"."stage" as "shot_stage", "sh"."skipped" as "shot_skipped", ' +
        '"sh"."bytes" as "shot_bytes", "sh"."problem" as "shot_problem", "s"."manifest_key" ' +
        'from "crawl_pages" as "p" ' +
        'left join "archives" as "a" on "p"."task_id" = "a"."task_id" ' +
        'left join "archive_screenshots" as "sh" on "sh"."archive_id" = "a"."id" and "sh"."stage" = \'after-load\' ' +
        'left join "crawl_robots_lines" as "rl" on "rl"."crawl_id" = "p"."crawl_id" and "rl"."depth" = "p"."depth" ' +
        'and "rl"."host" = "p"."host" and "rl"."line" = "p"."robots_line" ' +
        'left join "crawl_robots" as "rr" on "rr"."crawl_id" = "p"."crawl_id" and "rr"."depth" = "p"."depth" ' +
        'and "rr"."host" = "p"."host" ' +
        'left join "capture_submissions" as "s" on "s"."task_id" = "p"."task_id" ' +
        'where "p"."crawl_id" = $1 and "p"."id" = $2 order by "p"."id", "a"."created_at"',
    );
    expect(queries[0]?.parameters).toEqual([CRAWL, "42"]);
  });

  it("取り込みの答えが無いページは not-captured で、保管庫を読まない", async () => {
    const { res, read } = await get(url, {
      results: [
        [
          row({
            state: "pending",
            taskId: null,
            logCounts: null,
            archiveId: null,
            capturedAt: null,
            bundledRev: null,
            shotStage: null,
            manifestKey: null,
          }),
        ],
      ],
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual(
      unreadable("not-captured", {
        state: "pending",
        taskId: null,
        archiveId: null,
        capturedAt: null,
        bundledRev: null,
        logCounts: null,
        screenshot: null,
      }),
    );
    expect(read).toEqual([]);
  });

  it("答えはあるが .result.json の場所が記録されていなければ no-manifest で、保管庫を読まない", async () => {
    const { res, read } = await get(url, { results: [[row({ manifestKey: null })]] });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual(unreadable("no-manifest"));
    expect(read).toEqual([]);
  });

  it("記録した場所に .result.json が無ければ manifest-missing（設定の bucket の、記録した鍵を読む）", async () => {
    const { res, read } = await get(url, { results: [[row({ manifestKey: KEY })]], store: {} });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual(unreadable("manifest-missing"));
    expect(read).toEqual([`b/${KEY}`]);
  });

  it("契約に合わない .result.json は manifest-invalid（JSON でない物も）", async () => {
    for (const stored of [{ ...manifest, status: "CAPTURE_STATUS_SUCCESS" }, "{ not json"]) {
      const { res } = await get(url, {
        results: [[row({ manifestKey: KEY })]],
        store: { [KEY]: stored },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual(unreadable("manifest-invalid"));
    }
  });

  it("契約に合っても log の無い .result.json は no-log", async () => {
    const { res, read } = await get(url, {
      results: [[row({ manifestKey: KEY })]],
      store: { [KEY]: manifest },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual(unreadable("no-log"));
    expect(read).toEqual([`b/${KEY}`]);
  });

  it("log の在る .result.json は、行を届いたままの順と形で返す（reason は null）", async () => {
    const { res } = await get(url, {
      results: [[row({ manifestKey: KEY })]],
      store: { [KEY]: { ...manifest, log } },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ...unreadable("x"), log, reason: null });
  });

  it("保管庫に届かなければ 502", async () => {
    const { res } = await get(url, {
      results: [[row({ manifestKey: KEY })]],
      store: { [KEY]: new Error("connect ECONNREFUSED 127.0.0.1:8333") },
    });
    expect(res.statusCode).toBe(502);
    expect(res.json()).toEqual({ error: "storage unreachable" });
  });

  it("無いページ（他のクロールのページも）は 404", async () => {
    const { res, read } = await get(url, { results: [[]] });
    expect(res.statusCode).toBe(404);
    expect(read).toEqual([]);
  });

  it("許可が無ければ 404 で、DB を引かない", async () => {
    const { res, queries } = await get(url, { allowed: false });
    expect(res.statusCode).toBe(404);
    expect(queries).toEqual([]);
  });

  it("ページの id が数字だけで 18 桁までの綴りでなければ 400 で、許可を見る前に断る", async () => {
    for (const page of ["abc", "-1", "1.5", "4%202", "9".repeat(19)]) {
      const { res, queries } = await get(`/api/crawls/${CRAWL}/pages/${page}/log`, {
        allowed: false,
      });
      expect(res.statusCode, page).toBe(400);
      expect(queries, page).toEqual([]);
    }
  });
});

/**
 * 段の報告 (`POST /api/crawls/:id/pages`) で、取り込みのログの数をページの行に写す (`025`)。数は本物の
 * `admitLevel` が偽の保管庫の manifest から取る。**WACZ の無い取り込みこそ見たい** —— 時間切れは `archives` に入らないが、
 * 行と数は在る (`admitArchive` の後で数えると、ここが NULL のまま)。
 */
describe("段の報告で、取り込みのログの数をページの行に写す", () => {
  const crawlRow = {
    id: CRAWL,
    seeds: ["https://site.test/"],
    rules: [{ follow: "same-host" }],
    orgId: "acme",
    requestedBy: "alice",
    state: "running",
    stopReason: null,
    maxDepth: 0,
    maxPages: 20,
    perHostDelayMs: 0,
    hostParallelism: 1,
    pagesDiscovered: 1,
    pagesCaptured: 0,
    artifactKeyPrefix: null,
    captureScripts: [],
    variables: {},
    secrets: {},
  };
  /** 時間切れの取り込みの答え。WACZ は無く、log は在る。 */
  const timedOut = {
    ...manifest,
    status: "timeout",
    artifacts: {},
    errorDetails: { type: "timeout", message: "capture exceeded its budget" },
    log,
  };
  /** 答えの並びは問い合わせの順。数を書く問い合わせは、数が在るときだけ挟まる。 */
  const report = async (stored: object, counted: boolean) => {
    const built = await build({
      results: [
        [crawlRow], // クロールの行
        [{ id: "42" }], // 報告した行を閉じる (returning id)
        [], // capture_submissions
        ...(counted ? [[]] : []), // log_counts
        [{ url: "https://site.test/" }], // crawl_pages の URL
        [], // crawls の集計 (次が無いので締める)
      ],
      store: { [KEY]: stored },
    });
    const res = await built.app.inject({
      method: "POST",
      url: `/api/crawls/${CRAWL}/pages`,
      headers: { ...SUBJECT, "idempotency-key": LEVEL_KEY },
      payload: {
        depth: 0,
        compiled: { typescript: "6.0.3", hostTypes: "v0.7.0", scripts: [] },
        results: [
          {
            url: "https://site.test/",
            status: "failed",
            skipReason: "timeout: capture exceeded its budget",
            taskId: TASK,
            manifestLocation: `s3://b/${KEY}`,
          },
        ],
      },
    });
    await built.app.close();
    return { res, queries: built.queries, read: built.read };
  };
  const countsWrite = (queries: RecordedQuery[]) =>
    queries.filter((q) => q.sql.startsWith('update "crawl_pages" set "log_counts"'));

  it("WACZ の無い時間切れの取り込みでも、数をクロールと taskId の組で書く", async () => {
    const { res, queries, read } = await report(timedOut, true);
    expect(res.statusCode).toBe(200);
    expect(read).toEqual([`b/${KEY}`]);
    // `archives` には入らない (WACZ が無い)
    expect(queries.some((q) => q.sql.startsWith('insert into "archives"'))).toBe(false);
    const written = countsWrite(queries);
    expect(written).toHaveLength(1);
    expect(written[0]?.sql).toBe(
      'update "crawl_pages" set "log_counts" = $1 where "crawl_id" = $2 and "task_id" = $3',
    );
    expect(written[0]?.parameters).toEqual([
      JSON.stringify({ debug: 0, info: 1, warn: 1, error: 1, dropped: 0 }),
      CRAWL,
      TASK,
    ]);
  });

  it("log の無い manifest（BrowserHive v24.0.0 より前）なら書かない（NULL のまま）", async () => {
    const { res, queries } = await report({ ...timedOut, log: undefined }, false);
    expect(res.statusCode).toBe(200);
    expect(countsWrite(queries)).toEqual([]);
  });
});
