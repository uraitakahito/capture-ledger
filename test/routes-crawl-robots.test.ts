/**
 * robots.txt の読みと当たった行がクロールを通る道 (CAPTURE-475・`055`)。段の報告の `robots[]` と `results[].robotsLine` を
 * 書く SQL と、ページの答えの `robotsMatch`。
 *
 * 本物の Kysely に SQL を組ませる代役 (`recording-db.ts`) で見る。確かめて行に組む係そのものは `robots-report.test.ts`、
 * 判断のエンドポイントの束は `routes-crawl-decisions.test.ts`、Postgres で通るかは `src/tools/level-report-smoke.ts`。
 */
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
        '"user_agent", "token") values ($1, $2, $3, $4, $5, $6, $7, $8, $9)',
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
      },
      { line: -1, rule: null, groupLine: null, agents: null, token: "*" },
      null,
    ]);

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
