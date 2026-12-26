/**
 * robots.txt の読みと当たった行がクロールを通る道 (CAPTURE-475・`055`)。段の報告の `robots[]` と `results[].robotsLine` を
 * 書く SQL と、ページの答えの `robotsMatch`。
 *
 * 本物の Kysely に SQL を組ませる代役 (`recording-db.ts`) で見る。確かめて行に組む係そのものは `robots-report.test.ts`、
 * 判断のエンドポイントの束は `routes-crawl-decisions.test.ts`、Postgres で通るかは `src/tools/level-report-smoke.ts`。
 */
import { createHash } from "node:crypto";

import Fastify, { type FastifyInstance } from "fastify";
import { describe, expect, it } from "vitest";

import { registerCrawlRoutes, type CrawlRouteDeps } from "../src/api/crawls.js";
import { parseCaptureFormats } from "../src/config/capture-formats.js";
import { LEVEL_KEY, levelResponder, type LevelOptions } from "./level-responder.js";
import { recordingDb, type RecordedQuery, type Responder } from "./recording-db.js";

const CRAWL = "d272d256-e528-4581-bb4e-8d9477d78196";
const FIXTURES = "http://web-fixtures.capture-ledger:8080";
const HOST = "web-fixtures.capture-ledger:8080";
const HUB = `${FIXTURES}/links/hub`;
const HIDDEN = `${FIXTURES}/links/hidden`;
const COMPILED = { typescript: "6.0.3", hostTypes: "v0.2.0", scripts: [] };

const crawlRow = (overrides: Record<string, unknown> = {}) => ({
  id: CRAWL,
  seeds: [HUB],
  rules: [{ follow: "same-host" }],
  orgId: "acme",
  requestedBy: "alice-sub",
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
  userAgent: null,
  recordRandom: false,
  exemptionEligibility: "none",
  ...overrides,
});

/** 段の行の問い合わせは `levelResponder` が、robots の 2 つの表への書き込みは空で答える (並べた行を使わない)。 */
const withRobots = (level: LevelOptions = {}): Responder => {
  const inner = levelResponder(level);
  return {
    answer: (sql, parameters) => {
      if (
        sql.startsWith('insert into "crawl_robots') ||
        sql.startsWith('delete from "crawl_robots"')
      )
        return [];
      return inner.answer(sql, parameters);
    },
    ...(inner.seen && { seen: inner.seen }),
  };
};

const build = async (db: ReturnType<typeof recordingDb>): Promise<FastifyInstance> => {
  const app = Fastify({ logger: false, ajv: { customOptions: { removeAdditional: false } } });
  registerCrawlRoutes(app, {
    db: db.db,
    fga: { check: () => Promise.resolve({ allowed: true }) },
    resolveIdentity: () => Promise.resolve({ subject: "alice-sub", organizations: ["acme"] }),
    identityMode: "jwt",
    dispatch: () => Promise.resolve("key"),
    s3: { send: () => Promise.reject(new Error("not read")) },
    bucket: "b",
    capture: parseCaptureFormats("wacz", false),
    tsCompile: { compile: () => Promise.reject(new Error("not compiled")) },
    writeReplayBundle: () => Promise.resolve(undefined),
  } as unknown as CrawlRouteDeps);
  await app.ready();
  return app;
};

const report = (app: FastifyInstance, body: Record<string, unknown>) =>
  app.inject({
    method: "POST",
    url: `/api/crawls/${CRAWL}/pages`,
    headers: { "idempotency-key": LEVEL_KEY },
    payload: { depth: 0, compiled: COMPILED, ...body },
  });

const FETCHED = {
  host: HOST,
  origin: FIXTURES,
  outcome: "fetched",
  httpStatus: 200,
  fetchedAt: "2026-12-26T10:00:00.000Z",
  userAgent: "Mozilla/5.0 HeadlessChrome",
  token: "*",
  lines: [{ line: 3, rule: "Disallow: /links/hidden", groupLine: 1, agents: "User-agent: *" }],
};
const RESULTS = [
  { url: HUB, status: "captured" },
  { url: HIDDEN, status: "skipped", skipReason: "robots", robotsLine: 3 },
];

const sqls = (queries: RecordedQuery[]) => queries.map((query) => query.sql);
const insertOf = (queries: RecordedQuery[], table: string) =>
  queries.find((query) => query.sql.startsWith(`insert into "${table}"`));

describe("段の報告の robots[] と robotsLine", () => {
  it("1・2 の取引の中で、段とホストの読みと当たった行を書き、同じ段のやり直しは置き換える", async () => {
    const db = recordingDb([[crawlRow()], [{ id: "11" }], [{ id: "12" }]], withRobots());
    const app = await build(db);
    const res = await report(app, { results: RESULTS, robots: [FETCHED] });
    await app.close();
    expect(res.statusCode).toBe(200);

    const robots = insertOf(db.queries, "crawl_robots");
    const lines = insertOf(db.queries, "crawl_robots_lines");
    expect(robots?.sql).toBe(
      'insert into "crawl_robots" ("crawl_id", "depth", "host", "origin", "outcome", "http_status", "fetched_at", ' +
        '"user_agent", "token", "body_sha256", "body_bytes", "truncated") ' +
        "values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)",
    );
    expect(robots?.parameters).toEqual([
      CRAWL,
      0,
      HOST,
      FIXTURES,
      "fetched",
      200,
      "2026-12-26T10:00:00.000Z",
      "Mozilla/5.0 HeadlessChrome",
      "*",
      null,
      null,
      null,
    ]);
    expect(lines?.sql).toBe(
      'insert into "crawl_robots_lines" ("crawl_id", "depth", "host", "line", "rule", "group_line", "agents") ' +
        "values ($1, $2, $3, $4, $5, $6, $7)",
    );
    expect(lines?.parameters).toEqual([
      CRAWL,
      0,
      HOST,
      3,
      "Disallow: /links/hidden",
      1,
      "User-agent: *",
    ]);

    // 同じ段のやり直しは置き換える: 段の読みを消してから書く (行は cascade で消える)
    const cleared = db.queries.find((query) => query.sql.startsWith('delete from "crawl_robots"'));
    expect(cleared?.sql).toBe('delete from "crawl_robots" where "crawl_id" = $1 and "depth" = $2');
    expect(cleared?.parameters).toEqual([CRAWL, 0]);

    // ページを閉じるのと同じ取引の中 (最初の begin と、その後の最初の commit の間)。消す・読み・行の順 (外部の鍵)
    const all = sqls(db.queries);
    const begin = all.indexOf("begin");
    const commit = all.indexOf("commit", begin);
    expect(all.indexOf(cleared!.sql)).toBeGreaterThan(begin);
    expect(all.indexOf(cleared!.sql)).toBeLessThan(all.indexOf(robots!.sql));
    expect(all.indexOf(robots!.sql)).toBeGreaterThan(begin);
    expect(all.indexOf(robots!.sql)).toBeLessThan(all.indexOf(lines!.sql));
    expect(all.indexOf(lines!.sql)).toBeLessThan(commit);

    // 見送ったページの行に番号を書き、欄の無いページは空に戻す (やり直しで判定が変わったページに前の番号を残さない)
    const closing = db.queries.filter((query) =>
      query.sql.startsWith('update "crawl_pages" set "state"'),
    );
    expect(closing[0]?.sql).toContain('"robots_line" = $7');
    expect(closing[0]?.parameters[6]).toBeNull();
    expect(closing[1]?.sql).toContain('"robots_line" = $7');
    expect(closing[1]?.parameters[6]).toBe(3);
  });

  it("締めたクロールへの報告でも書く（ページは記録されるので）", async () => {
    const db = recordingDb(
      [[crawlRow({ state: "failed", stopReason: "failed" })], [{ id: "11" }], [{ id: "12" }]],
      withRobots(),
    );
    const app = await build(db);
    const res = await report(app, { results: RESULTS, robots: [FETCHED] });
    await app.close();
    expect(res.statusCode).toBe(200);
    expect(insertOf(db.queries, "crawl_robots")).toBeDefined();
    expect(insertOf(db.queries, "crawl_robots_lines")).toBeDefined();
  });

  it("欄の無い報告（古い flow）は、2 つの表にもページの番号にも触らない", async () => {
    const db = recordingDb([[crawlRow()], [{ id: "11" }]], withRobots());
    const app = await build(db);
    const res = await report(app, { results: [{ url: HUB, status: "captured" }] });
    await app.close();
    expect(res.statusCode).toBe(200);
    expect(db.queries.some((query) => query.sql.includes("crawl_robots"))).toBe(false);
    expect(db.queries.some((query) => query.sql.includes("robots_line"))).toBe(false);
  });

  it("行の無い番号は 400 で、何も書かない", async () => {
    const db = recordingDb([[crawlRow()]], withRobots());
    const app = await build(db);
    const res = await report(app, {
      results: [{ url: HIDDEN, status: "skipped", skipReason: "robots", robotsLine: 4 }],
      robots: [FETCHED],
    });
    await app.close();
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({
      error: "robotsLine is not a line in robots of its host",
      pages: [{ url: HIDDEN, robotsLine: 4 }],
    });
    expect(db.queries.some((query) => query.sql.startsWith("insert"))).toBe(false);
    expect(db.queries.some((query) => query.sql.startsWith('update "crawl_pages"'))).toBe(false);
  });

  it("形の違う欄は schema の 400（番号 0・-2・長すぎる行の字・知らない結果・知らない欄）", async () => {
    const bodies = [
      { results: [{ url: HIDDEN, status: "skipped", robotsLine: 0 }] },
      { results: [{ url: HIDDEN, status: "skipped", robotsLine: -2 }] },
      {
        results: [],
        robots: [{ ...FETCHED, lines: [{ ...FETCHED.lines[0], rule: "D".repeat(1025) }] }],
      },
      { results: [], robots: [{ ...FETCHED, outcome: "forbidden" }] },
      { results: [], robots: [{ ...FETCHED, body: "User-agent: *" }] },
      // NUL は Postgres の text に書けない (500 にせず 400)
      {
        results: [],
        robots: [{ ...FETCHED, lines: [{ ...FETCHED.lines[0], rule: "Disallow: /a\u0000b" }] }],
      },
      {
        results: [],
        robots: [{ ...FETCHED, lines: [{ ...FETCHED.lines[0], agents: "User-agent: \u0000" }] }],
      },
      // 列は integer
      { results: [], robots: [{ ...FETCHED, bodyBytes: 2147483648 }] },
    ];
    for (const body of bodies) {
      const db = recordingDb([[crawlRow()]], withRobots());
      const app = await build(db);
      const res = await report(app, body);
      await app.close();
      expect(res.statusCode, JSON.stringify(body).slice(0, 80)).toBe(400);
      expect(db.queries).toEqual([]);
    }
  });
});

describe("ページの答えの robotsMatch", () => {
  const pageRow = (overrides: Record<string, unknown>) => ({
    id: "12",
    url: HIDDEN,
    depth: 1,
    state: "skipped",
    skipReason: "robots",
    taskId: null,
    logCounts: null,
    robotsExemptionId: null,
    robotsLine: null,
    robotsRule: null,
    robotsGroupLine: null,
    robotsAgents: null,
    robotsToken: null,
    robotsBodySha256: null,
    archiveId: null,
    capturedAt: null,
    bundledRev: null,
    shotStage: null,
    shotSkipped: null,
    shotBytes: null,
    shotProblem: null,
    ...overrides,
  });

  it("当たった行を段とホストの行から引き、番号の無いページは null、-1 は字と組を持たない", async () => {
    const db = recordingDb(
      [
        [{ id: CRAWL }],
        [
          pageRow({
            robotsLine: 3,
            robotsRule: "Disallow: /links/hidden",
            robotsGroupLine: 1,
            robotsAgents: "User-agent: *",
            robotsToken: "*",
            robotsBodySha256: "a".repeat(64),
          }),
          pageRow({
            id: "13",
            url: `http://${HOST}/links/leaf/1`,
            robotsLine: -1,
            robotsToken: "*",
          }),
          pageRow({ id: "14", url: HUB, state: "captured", skipReason: null }),
        ],
      ],
      { answer: () => undefined },
    );
    const app = await build(db);
    const res = await app.inject({ method: "GET", url: `/api/crawls/${CRAWL}/pages` });
    await app.close();
    expect(res.statusCode).toBe(200);
    const pages = res.json<{ pages: { robotsMatch: unknown }[] }>().pages;
    expect(pages.map((page) => page.robotsMatch)).toEqual([
      {
        line: 3,
        rule: "Disallow: /links/hidden",
        groupLine: 1,
        agents: "User-agent: *",
        token: "*",
        // その行を読んだ本文 (`056`)。全文は GET …/robots-txt/:sha256 で読む
        bodySha256: "a".repeat(64),
      },
      { line: -1, rule: null, groupLine: null, agents: null, token: "*", bodySha256: null },
      null,
    ]);
    // toEqual は欄の undefined を見逃すので、本文の欄が在る事を名指して見る
    expect(Object.keys(pages[1]?.robotsMatch as object)).toContain("bodySha256");

    const select = db.queries[1]?.sql ?? "";
    expect(select).toContain(
      'left join "crawl_robots_lines" as "rl" on "rl"."crawl_id" = "p"."crawl_id" and "rl"."depth" = "p"."depth" ' +
        'and "rl"."host" = "p"."host" and "rl"."line" = "p"."robots_line"',
    );
    expect(select).toContain(
      'left join "crawl_robots" as "rr" on "rr"."crawl_id" = "p"."crawl_id" and "rr"."depth" = "p"."depth" ' +
        'and "rr"."host" = "p"."host"',
    );
  });
});

describe("撮った時の robots.txt の本文（段 2・056）", () => {
  const BODY = "User-agent: *\nCrawl-delay: 3\nDisallow: /links/hidden\nDisallow: /exempt/\n";
  const SHA = createHash("sha256").update(Buffer.from(BODY, "utf8")).digest("hex");
  const put = (
    app: FastifyInstance,
    body: string,
    sha256 = SHA,
    type = "text/plain; charset=utf-8",
  ) =>
    app.inject({
      method: "PUT",
      url: `/api/crawls/${CRAWL}/robots-txt/${sha256}`,
      headers: { "content-type": type },
      payload: body,
    });

  it("本文を置く。同じ本文がもう在れば何もしない（on conflict do nothing）", async () => {
    const db = recordingDb([[{ id: CRAWL }], []]);
    const app = await build(db);
    const res = await put(app, BODY);
    await app.close();
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ sha256: SHA });
    const insert = insertOf(db.queries, "robots_txt_bodies");
    expect(insert?.sql).toBe(
      'insert into "robots_txt_bodies" ("sha256", "body") values ($1, $2) on conflict ("sha256") do nothing',
    );
    expect(insert?.parameters).toEqual([SHA, BODY]);
  });

  it("sha256 が本文と合わなければ 400、UTF-8 で 512,000 バイトを超えれば 413、JSON は 415、無いクロールは 404。どれも書かない", async () => {
    const cases: [number, (app: FastifyInstance) => ReturnType<typeof put>, object[][]][] = [
      [400, (app) => put(app, BODY, "0".repeat(64)), [[{ id: CRAWL }]]],
      [413, (app) => put(app, "D".repeat(512_001)), [[{ id: CRAWL }]]],
      // route の上限 (600 KiB) を超える本文は、Fastify が読む前に断る
      [413, (app) => put(app, "D".repeat(600 * 1024 + 1)), [[{ id: CRAWL }]]],
      [
        415,
        (app) => put(app, JSON.stringify({ body: BODY }), SHA, "application/json"),
        [[{ id: CRAWL }]],
      ],
      [404, (app) => put(app, BODY), [[]]],
      // sha256 の形が違えば schema の 400 (大文字も断る)
      [400, (app) => put(app, BODY, SHA.toUpperCase()), []],
      // NUL は Postgres の text に書けない (500 にせず 400。capture-scheduler は本文なしで報告する)
      [
        400,
        (app) => {
          const nul = "User-agent: *\u0000\n";
          return put(app, nul, createHash("sha256").update(Buffer.from(nul, "utf8")).digest("hex"));
        },
        [[{ id: CRAWL }]],
      ],
    ];
    for (const [status, send, rows] of cases) {
      const db = recordingDb(rows);
      const app = await build(db);
      const res = await send(app);
      await app.close();
      expect(res.statusCode, `${String(status)} ${res.body.slice(0, 80)}`).toBe(status);
      expect(insertOf(db.queries, "robots_txt_bodies")).toBeUndefined();
    }
  });

  it("本文を読む: そのクロールの読みが指す本文だけを text/plain で返し、ほかは 404", async () => {
    const db = recordingDb([[{ body: BODY }]]);
    const app = await build(db);
    const res = await app.inject({ method: "GET", url: `/api/crawls/${CRAWL}/robots-txt/${SHA}` });
    expect(res.statusCode).toBe(200);
    expect(res.body).toBe(BODY);
    expect(res.headers["content-type"]).toBe("text/plain; charset=utf-8");
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(db.queries[0]?.sql).toBe(
      'select "b"."body" from "crawl_robots" as "r" inner join "robots_txt_bodies" as "b" on "b"."sha256" = "r"."body_sha256" ' +
        'where "r"."crawl_id" = $1 and "r"."body_sha256" = $2 limit $3',
    );
    expect(db.queries[0]?.parameters).toEqual([CRAWL, SHA, 1]);

    const none = recordingDb([[]]);
    const other = await build(none);
    const missing = await other.inject({
      method: "GET",
      url: `/api/crawls/${CRAWL}/robots-txt/${SHA}`,
    });
    await other.close();
    await app.close();
    expect(missing.statusCode).toBe(404);
  });

  it("段の報告が指す本文は、置いてある物だけ。無ければ 400 で何も書かない。在れば読みの行に sha256 と大きさを書く", async () => {
    const withBody = { ...FETCHED, bodySha256: SHA, bodyBytes: 72, truncated: false };
    const missingDb = recordingDb([[crawlRow()], []], withRobots());
    const missingApp = await build(missingDb);
    const refused = await report(missingApp, { results: RESULTS, robots: [withBody] });
    await missingApp.close();
    expect(refused.statusCode).toBe(400);
    expect(refused.json()).toEqual({
      error: "robots bodySha256 is not a stored robots.txt",
      bodySha256: [SHA],
    });
    expect(missingDb.queries.some((query) => query.sql.startsWith("insert"))).toBe(false);
    expect(missingDb.queries.some((query) => query.sql.startsWith('update "crawl_pages"'))).toBe(
      false,
    );

    const db = recordingDb(
      [[crawlRow()], [{ sha256: SHA }], [{ id: "11" }], [{ id: "12" }]],
      withRobots(),
    );
    const app = await build(db);
    const res = await report(app, { results: RESULTS, robots: [withBody] });
    await app.close();
    expect(res.statusCode).toBe(200);
    expect(insertOf(db.queries, "crawl_robots")?.parameters.slice(-3)).toEqual([SHA, 72, false]);
  });
});
