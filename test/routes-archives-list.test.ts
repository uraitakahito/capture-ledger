/**
 * アーカイブの一覧の絞りと続き (`GET /api/archives`) と、アーカイブ 1 本 (`GET /api/archives/:id`) (CAPTURE-25)。
 *
 * DB は本物の Kysely が組んだ SQL を記録する代役 (`recording-db.ts`)。SQL が Postgres で本当に通るか・索引を使うかは、
 * CI の `archives-smoke`。OpenFGA は、頼めるか (`can_submit`) と閲覧権限があるか (`can_view`) を別々に答える偽物。
 */
import type { OpenFgaClient } from "@openfga/sdk";
import Fastify, { type FastifyError } from "fastify";
import { describe, expect, it } from "vitest";

import { ARCHIVES_PAGE_SIZE, likeLiteral } from "../src/api/archive-list.js";
import { registerRoutes, type RouteDeps } from "../src/api/routes.js";
import { recordingDb } from "./recording-db.js";

const id = (n: number) => `a0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const NOW = new Date("2026-12-24T03:00:00.000Z");
const at = (n: number) => new Date(NOW.getTime() - n * 60_000);

/** DB が返す一覧の 1 行 (select の形。絵は記録が無い)。 */
const row = (n: number, over: Record<string, unknown> = {}) => ({
  id: id(n),
  taskId: `t0000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
  sourceUrl: `https://site.test/${String(n)}`,
  labels: [],
  waczComplete: true,
  capturedAt: at(n),
  objectKey: `${id(n)}.browserhive.wacz`,
  shotStage: null,
  shotSkipped: null,
  shotBytes: null,
  shotProblem: null,
  ...over,
});
const rows = (count: number) => Array.from({ length: count }, (_, i) => row(i + 1));

interface Options {
  /** 頼めるか (`can_submit`)。既定は頼める */
  submit?: boolean;
  /** 閲覧権限のある archive の id。省けば全部 */
  view?: readonly string[];
  results?: readonly (readonly object[])[];
  signedIn?: boolean;
}

const build = async (opts: Options) => {
  const { db, queries } = recordingDb(opts.results);
  const asked: { relation: string; object: string }[] = [];
  const viewable = (object: string) =>
    opts.view === undefined || opts.view.includes(object.replace(/^archive:/, ""));
  const fga = {
    check: (body: { relation: string; object: string }) => {
      asked.push({ relation: body.relation, object: body.object });
      const allowed =
        body.relation === "can_submit" ? (opts.submit ?? true) : viewable(body.object);
      return Promise.resolve({ allowed });
    },
    batchCheck: (req: { checks: { object: string }[] }) => {
      for (const c of req.checks) asked.push({ relation: "can_view (batch)", object: c.object });
      return Promise.resolve({
        result: req.checks.map((c) => ({
          allowed: viewable(c.object),
          request: { object: c.object },
        })),
      });
    },
  } as unknown as OpenFgaClient;
  const app = Fastify({ logger: false, ajv: { customOptions: { removeAdditional: false } } });
  app.setErrorHandler((error: FastifyError, _request, reply) => {
    if (error.statusCode !== undefined && error.statusCode < 500) return reply.send(error);
    return reply.code(500).send({ error: "internal error", message: error.message });
  });
  registerRoutes(app, {
    db,
    fga,
    s3: {},
    resolveIdentity: () =>
      Promise.resolve(
        opts.signedIn === false ? undefined : { subject: "alice", organizations: ["acme"] },
      ),
  } as unknown as RouteDeps);
  await app.ready();
  return { app, queries, asked };
};

const get = async (url: string, opts: Options = {}) => {
  const built = await build(opts);
  const res = await built.app.inject({ method: "GET", url });
  await built.app.close();
  return { res, queries: built.queries, asked: built.asked };
};

interface Answer {
  archives: { id: string; capturedAt: string }[];
  next: { before: string; beforeId: string } | null;
}

const ORDER = 'order by "archives"."captured_at" desc, "archives"."id" desc limit $';

describe("アーカイブの一覧の絞り（頼める人）", () => {
  it("url は撮った URL に含む字で、大文字と小文字を区別せず、% と _ と \\ を字のまま探す", async () => {
    const { res, queries } = await get(`/api/archives?url=${encodeURIComponent("50%_a\\b")}`);
    expect(res.statusCode).toBe(200);
    expect(queries[0]?.sql).toContain(
      `where "archives"."source_url" ilike $1 escape '\\' ${ORDER}2`,
    );
    expect(queries[0]?.parameters).toEqual(["%50\\%\\_a\\\\b%", ARCHIVES_PAGE_SIZE + 1]);
  });

  it("since は含み、until は含まない", async () => {
    const { queries } = await get(
      "/api/archives?since=2026-11-01T00:00:00.000%2B09:00&until=2026-12-01T00:00:00.000%2B09:00",
    );
    expect(queries[0]?.sql).toContain(
      `where "archives"."captured_at" >= $1 and "archives"."captured_at" < $2 ${ORDER}3`,
    );
    expect(queries[0]?.parameters).toEqual([
      new Date("2026-10-31T15:00:00.000Z"),
      new Date("2026-11-30T15:00:00.000Z"),
      ARCHIVES_PAGE_SIZE + 1,
    ]);
  });

  it.each([
    ["yes", '"archives"."wacz_complete" = $1', [true]],
    ["no", '"archives"."wacz_complete" = $1', [false]],
    ["unknown", '"archives"."wacz_complete" is null', []],
  ] as const)("complete=%s は %s", async (value, where, params) => {
    const { queries } = await get(`/api/archives?complete=${value}`);
    expect(queries[0]?.sql).toContain(`where ${where} ${ORDER}`);
    expect(queries[0]?.parameters).toEqual([...params, ARCHIVES_PAGE_SIZE + 1]);
  });

  it("before と beforeId の組は行の比べで、同じ時刻の行を id で分ける", async () => {
    const { queries } = await get(
      `/api/archives?before=${at(3).toISOString()}&beforeId=${id(3)}&url=site`,
    );
    expect(queries[0]?.sql).toContain(
      'where ("archives"."captured_at", "archives"."id") < ($1, $2::uuid) ' +
        `and "archives"."source_url" ilike $3 escape '\\' ${ORDER}4`,
    );
    expect(queries[0]?.parameters).toEqual([at(3), id(3), "%site%", ARCHIVES_PAGE_SIZE + 1]);
  });

  it("before だけなら、今までどおり「その時刻より前」", async () => {
    const { queries } = await get(`/api/archives?before=${at(3).toISOString()}`);
    expect(queries[0]?.sql).toContain(`where "archives"."captured_at" < $1 ${ORDER}2`);
  });

  it("続きが在れば next は 50 行目の時刻と id で、51 行目は返さず、閲覧権限も訊かない", async () => {
    const { res, asked } = await get("/api/archives", { results: [rows(ARCHIVES_PAGE_SIZE + 1)] });
    const body = res.json<Answer>();
    expect(body.archives).toHaveLength(ARCHIVES_PAGE_SIZE);
    expect(body.next).toEqual({
      before: at(ARCHIVES_PAGE_SIZE).toISOString(),
      beforeId: id(ARCHIVES_PAGE_SIZE),
    });
    expect(asked.filter((a) => a.object === `archive:${id(ARCHIVES_PAGE_SIZE + 1)}`)).toEqual([]);
  });

  it("ちょうど 50 行なら next は null", async () => {
    const { res } = await get("/api/archives", { results: [rows(ARCHIVES_PAGE_SIZE)] });
    expect(res.json<Answer>().next).toBeNull();
  });

  it("閲覧権限のある行が 0 本でも、続きが在れば next を返す（そこで止まらない）", async () => {
    const { res } = await get("/api/archives?url=site", {
      view: [],
      results: [rows(ARCHIVES_PAGE_SIZE + 1)],
    });
    expect(res.json<Answer>()).toEqual({
      archives: [],
      next: { before: at(ARCHIVES_PAGE_SIZE).toISOString(), beforeId: id(ARCHIVES_PAGE_SIZE) },
    });
  });

  // 門 (a) で受け入れた漏れ (CAPTURE-25 の proposal-3・plan のレビュー): 続きの印は SQL の 50 行目から作るので、
  // その行が閲覧権限のないアーカイブでも、時刻と id は頼める人に出る。出た id では、どの route も 404 しか返さない
  it("続きの印には、閲覧権限のない 50 行目の時刻と id も出る（頼める人に受け入れた漏れ）", async () => {
    const { res } = await get("/api/archives", {
      view: [id(1)],
      results: [rows(ARCHIVES_PAGE_SIZE + 1)],
    });
    expect(res.json<Answer>()).toEqual({
      archives: [expect.objectContaining({ id: id(1) })],
      next: { before: at(ARCHIVES_PAGE_SIZE).toISOString(), beforeId: id(ARCHIVES_PAGE_SIZE) },
    });
  });

  it("閲覧権限のない行は archives に出ず、続きの印が無ければ id も時刻も答えに出ない", async () => {
    const { res } = await get("/api/archives?url=site", {
      view: [id(1), id(3)],
      results: [rows(3)],
    });
    const text = res.body;
    expect(res.json<Answer>().archives.map((a) => a.id)).toEqual([id(1), id(3)]);
    expect(text).not.toContain(id(2));
    expect(text).not.toContain(at(2).toISOString());
  });
});

describe("アーカイブの一覧の絞り（頼めない人）", () => {
  it.each([
    ["url", "url=secret.test"],
    ["since", `since=${at(9).toISOString()}`],
    ["until", `until=${at(9).toISOString()}`],
    ["complete", "complete=no"],
    ["beforeId", `before=${at(9).toISOString()}&beforeId=${id(9)}`],
  ])("%s を渡すと、DB を読まずに空で、閲覧権限も訊かない", async (_name, query) => {
    const { res, queries, asked } = await get(`/api/archives?${query}`, {
      submit: false,
      results: [rows(ARCHIVES_PAGE_SIZE + 1)],
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ archives: [], next: null });
    expect(queries).toEqual([]);
    expect(asked.map((a) => a.relation)).toEqual(["can_submit"]);
  });

  it("当たりが在っても無くても、答えはバイト列まで同じ（在りかが漏れない）", async () => {
    const found = await get("/api/archives?url=secret.test", { submit: false, results: [rows(5)] });
    const none = await get("/api/archives?url=secret.test", { submit: false, results: [[]] });
    expect(found.res.body).toBe(none.res.body);
    expect(found.res.headers["content-length"]).toBe(none.res.headers["content-length"]);
  });

  it("絞らなければ今のまま新しい 50 本で、続きが在っても next は null", async () => {
    const { res, queries } = await get("/api/archives", {
      submit: false,
      results: [rows(ARCHIVES_PAGE_SIZE + 1)],
    });
    expect(queries[0]?.sql).toContain(`from "archives" left join`);
    expect(queries[0]?.sql).not.toContain("where");
    expect(res.json<Answer>().archives).toHaveLength(ARCHIVES_PAGE_SIZE);
    expect(res.json<Answer>().next).toBeNull();
  });

  it("before（今までの cursor）は今までどおり効く", async () => {
    const { queries } = await get(`/api/archives?before=${at(3).toISOString()}`, { submit: false });
    expect(queries[0]?.sql).toContain(`where "archives"."captured_at" < $1 ${ORDER}2`);
  });
});

describe("アーカイブの一覧の引数の形", () => {
  it.each([
    ["beforeId だけ", `beforeId=${id(1)}`],
    ["beforeId が uuid でない", `before=${at(1).toISOString()}&beforeId=abc`],
    ["since が日時でない", "since=yesterday"],
    ["until が日時でない", "until=2026-12-01"],
    ["complete が 3 つの外", "complete=maybe"],
    ["url が空", "url="],
    ["url が 2048 字を超える", `url=${"a".repeat(2049)}`],
  ])("%s は 400 で、DB を読まない", async (_name, query) => {
    const { res, queries } = await get(`/api/archives?${query}`);
    expect(res.statusCode).toBe(400);
    expect(queries).toEqual([]);
  });

  it("名乗らなければ 401", async () => {
    expect((await get("/api/archives?url=a", { signedIn: false })).res.statusCode).toBe(401);
  });

  it("likeLiteral は型の字と逃がしの字だけを逃がす", () => {
    expect(likeLiteral("a%b_c\\d.e*")).toBe("a\\%b\\_c\\\\d.e*");
  });
});

describe("アーカイブ 1 本", () => {
  it("閲覧権限があれば、一覧の行と同じ形を archive に入れて返す", async () => {
    const { res, queries } = await get(`/api/archives/${id(7)}`, { results: [[row(7)]] });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      archive: {
        id: id(7),
        taskId: row(7).taskId,
        sourceUrl: "https://site.test/7",
        labels: [],
        waczComplete: true,
        capturedAt: at(7).toISOString(),
        objectKey: `${id(7)}.browserhive.wacz`,
        screenshot: null,
        fidelity: null,
      },
    });
    expect(queries[0]?.sql).toContain('where "archives"."id" = $1');
  });

  it("閲覧権限がない・行が無いは、どちらも同じ 404 で、閲覧権限がなければ DB を読まない", async () => {
    const denied = await get(`/api/archives/${id(7)}`, { view: [], results: [[row(7)]] });
    const missing = await get(`/api/archives/${id(7)}`, { results: [[]] });
    expect(denied.res.statusCode).toBe(404);
    expect(missing.res.statusCode).toBe(404);
    expect(denied.res.body).toBe(missing.res.body);
    expect(denied.queries).toEqual([]);
  });

  it("can_view を訊き、頼めるかは訊かない（見るだけの人も開ける）", async () => {
    const { res, asked } = await get(`/api/archives/${id(7)}`, {
      submit: false,
      results: [[row(7)]],
    });
    expect(res.statusCode).toBe(200);
    expect(asked).toEqual([{ relation: "can_view", object: `archive:${id(7)}` }]);
  });

  it("uuid でない id は、認可より前に 400 で、DB も読まない", async () => {
    const { res, asked, queries } = await get("/api/archives/abc");
    expect(res.statusCode).toBe(400);
    expect(asked).toEqual([]);
    expect(queries).toEqual([]);
  });
});
