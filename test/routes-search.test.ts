import { describe, it, expect, beforeEach, afterEach } from "vitest";
import Fastify, { type FastifyError } from "fastify";
import { registerSearchRoutes, type SearchRouteDeps } from "../src/api/search.js";

/**
 * 検索のエンドポイント。**押さえているのは認可で絞っていること**。
 *
 * 索引は誰に見せてよいかを知らない (知るべきでもない) ので、絞りは OpenFGA を
 * 訊く 1 か所にしかない。そこが抜けても**索引は正しく答え続ける**ため、
 * 閲覧権限のないアーカイブが黙って結果に出る。赤くならない失敗なので、ここで押さえる。
 *
 * fga が「誰を拒むか」はここでは見ていない —— それは `fga/model.fga.yaml` の
 * assertion の仕事。ここで見るのは、**拒まれたものが結果から消えること**。
 */

const SUBJECT = { "x-capture-ledger-subject": "alice", "x-capture-ledger-organizations": "acme" };

/** 索引が返す 2 件。片方だけ閲覧権限がある、という状況を作る。 */
const MINE = "11111111-1111-1111-1111-111111111111";
const NOT_MINE = "22222222-2222-2222-2222-222222222222";

const hit = (archiveId: string, title: string, stage: string | null = null) => ({
  _source: {
    archiveId,
    stage,
    url: `http://web-fixtures.capture-ledger:8080/${title}`,
    title,
    objectKey: `${archiveId}.wacz`,
    capturedAt: "2026-09-07T22:06:40.697Z",
    textTruncated: false,
    textWithheld: null,
  },
});

/** 索引の張りぼて。**両方を返す** —— 絞るのは索引の仕事ではない。 */
const fakeSearch = (hits: unknown[]) => ({
  search: () => Promise.resolve({ body: { hits: { hits, total: { value: hits.length } } } }),
  indices: { exists: () => Promise.resolve({ body: true }) },
});

/** 許す archive id を明示する fga。 */
const fakeFga = (allowedIds: string[]) => ({
  batchCheck: (req: { checks: { object: string }[] }) =>
    Promise.resolve({
      result: req.checks.map((check) => ({
        allowed: allowedIds.some((id) => check.object === `archive:${id}`),
        request: { object: check.object },
      })),
    }),
});

const build = async (deps: Partial<SearchRouteDeps>) => {
  const app = Fastify({ logger: false, ajv: { customOptions: { removeAdditional: false } } });
  app.setErrorHandler((error: FastifyError, _request, reply) => {
    if (error.statusCode !== undefined && error.statusCode < 500) return reply.send(error);
    return reply.code(500).send({ error: "internal error" });
  });
  registerSearchRoutes(app, {
    resolveIdentity: () => Promise.resolve({ subject: "alice", organizations: ["acme"] }),
    index: "capture-pages",
    ...deps,
  } as unknown as SearchRouteDeps);
  await app.ready();
  return app;
};

describe("検索の認可", () => {
  beforeEach(() => {
    process.env["CAPTURE_LEDGER_DEV_IDENTITY"] = "1";
  });
  afterEach(() => {
    delete process.env["CAPTURE_LEDGER_DEV_IDENTITY"];
  });

  it("閲覧権限のあるものだけを返す", async () => {
    // **これが肝。** 索引は 2 件返し、fga は 1 件しか許さない。絞りが抜けると
    // 2 件返り、しかも索引側は何も間違えていないので、どこも赤くならない。
    const app = await build({
      search: fakeSearch([hit(MINE, "mine"), hit(NOT_MINE, "secret")]) as never,
      fga: fakeFga([MINE]) as never,
    });
    const res = await app.inject({ method: "GET", url: "/api/search?q=x", headers: SUBJECT });

    expect(res.statusCode).toBe(200);
    const body = res.json<{ hits: { archiveId: string }[] }>();
    expect(body.hits).toHaveLength(1);
    expect(body.hits[0]!.archiveId).toBe(MINE);
    await app.close();
  });

  it("どれも許されなければ 0 件", async () => {
    const app = await build({
      search: fakeSearch([hit(MINE, "mine"), hit(NOT_MINE, "secret")]) as never,
      fga: fakeFga([]) as never,
    });
    const res = await app.inject({ method: "GET", url: "/api/search?q=x", headers: SUBJECT });
    expect(res.json<{ hits: unknown[] }>().hits).toHaveLength(0);
    await app.close();
  });

  it("total は閲覧権限のある当たりの数で、認可で落ちた分を数えない（生の件数を漏らさない）", async () => {
    // 以前は索引が数えた生の件数 ({ value: 2 }) を返していた。生の件数は、閲覧権限のない
    // アーカイブの当たりの数を教えてしまう (CAPTURE-53)。
    const app = await build({
      search: fakeSearch([hit(MINE, "mine"), hit(NOT_MINE, "secret")]) as never,
      fga: fakeFga([MINE]) as never,
    });
    const body = (
      await app.inject({ method: "GET", url: "/api/search?q=x", headers: SUBJECT })
    ).json<{ hits: unknown[]; total: unknown }>();
    expect(body.hits).toHaveLength(1);
    expect(body.total).toBe(1);
    await app.close();
  });

  it("OpenSearch が答えなければ 503（索引が無いときも、0 件にしない）", async () => {
    const app = await build({
      search: {
        search: () => Promise.reject(new Error("index_not_found_exception")),
        indices: { exists: () => Promise.resolve({ body: true }) },
      } as never,
      fga: fakeFga([MINE]) as never,
    });
    const res = await app.inject({ method: "GET", url: "/api/search?q=x", headers: SUBJECT });
    expect(res.statusCode).toBe(503);
    expect(res.json<{ error: string }>().error).toBe("search unavailable");
    await app.close();
  });

  it("同じアーカイブの検索前と検索後は 2 件とも返し、fga には 1 回だけ訊く", async () => {
    // 1 件は 1 時点。認可の答えはアーカイブで決まるので、同じ id を 2 回訊かない。
    const checked: string[] = [];
    const app = await build({
      search: fakeSearch([
        hit(MINE, "before", "after-load"),
        hit(MINE, "after", "after-capture-scripts"),
      ]) as never,
      fga: {
        batchCheck: (req: { checks: { object: string }[] }) => {
          checked.push(...req.checks.map((check) => check.object));
          return fakeFga([MINE]).batchCheck(req);
        },
      } as never,
    });
    const res = await app.inject({ method: "GET", url: "/api/search?q=x", headers: SUBJECT });

    expect(res.statusCode).toBe(200);
    const body = res.json<{ hits: { stage: string | null }[] }>();
    expect(body.hits.map((one) => one.stage)).toEqual(["after-load", "after-capture-scripts"]);
    expect(checked).toEqual([`archive:${MINE}`]);
    await app.close();
  });

  it("ヒットが無ければ fga に訊きに行かない", async () => {
    // 0 件で batchCheck を投げると、OpenFGA は空の checks を拒む。
    const app = await build({
      search: fakeSearch([]) as never,
      fga: { batchCheck: () => Promise.reject(new Error("fga に触れた")) } as never,
    });
    const res = await app.inject({ method: "GET", url: "/api/search?q=x", headers: SUBJECT });
    expect(res.statusCode).toBe(200);
    expect(res.json<{ hits: unknown[] }>().hits).toHaveLength(0);
    await app.close();
  });

  it("身元が解けなければ 401", async () => {
    const app = await build({
      search: fakeSearch([hit(MINE, "mine")]) as never,
      fga: fakeFga([MINE]) as never,
      resolveIdentity: () => Promise.resolve(undefined),
    });
    const res = await app.inject({ method: "GET", url: "/api/search?q=x" });
    expect(res.statusCode).toBe(401);
    await app.close();
  });

  it("q が無ければ 400", async () => {
    const app = await build({
      search: fakeSearch([]) as never,
      fga: fakeFga([]) as never,
    });
    expect(
      (await app.inject({ method: "GET", url: "/api/search", headers: SUBJECT })).statusCode,
    ).toBe(400);
    await app.close();
  });
});

describe("検索の絞り（回とアーカイブ）", () => {
  const CRAWL = "44444444-4444-4444-4444-444444444444";
  const OTHER = "55555555-5555-5555-5555-555555555555";
  beforeEach(() => {
    process.env["CAPTURE_LEDGER_DEV_IDENTITY"] = "1";
  });
  afterEach(() => {
    delete process.env["CAPTURE_LEDGER_DEV_IDENTITY"];
  });

  /** 索引の張りぼて。渡された問い合わせを残す。返すのは渡された当たり —— 絞りを当てるのは本物の索引の仕事。 */
  const recordingSearch = (hits: unknown[]) => {
    const bodies: unknown[] = [];
    return {
      bodies,
      client: {
        search: (req: { body: unknown }) => {
          bodies.push(req.body);
          return Promise.resolve({ body: { hits: { hits } } });
        },
        indices: { exists: () => Promise.resolve({ body: true }) },
      },
    };
  };
  /** 引かれたら落ちる索引。「引かずに返す」を押さえる。 */
  const untouchableSearch = {
    search: () => Promise.reject(new Error("OpenSearch に触れた")),
    indices: { exists: () => Promise.resolve({ body: true }) },
  };
  /** `can_view` は MINE だけ、`can_submit` は submit の値。 */
  const fga = (submit: boolean) => ({
    ...fakeFga([MINE]),
    check: () => Promise.resolve({ allowed: submit }),
  });
  const filterOf = (body: unknown) =>
    (body as { query: { bool?: { filter: unknown } } }).query.bool?.filter;

  it("絞りが無ければ、問い合わせは今と同じ（bool も filter も無い）", async () => {
    const search = recordingSearch([hit(MINE, "mine")]);
    const app = await build({
      search: search.client as never,
      fga: fga(true) as never,
      archivesOf: () => Promise.reject(new Error("DB に触れた")),
    });
    const res = await app.inject({ method: "GET", url: "/api/search?q=x", headers: SUBJECT });
    expect(res.statusCode).toBe(200);
    expect((search.bodies[0] as { query: unknown }).query).toEqual({
      multi_match: { query: "x", fields: ["title^2", "text"] },
    });
    await app.close();
  });

  it("crawlId は、その回のアーカイブの id で索引を絞る", async () => {
    const search = recordingSearch([hit(MINE, "mine")]);
    const asked: string[] = [];
    const app = await build({
      search: search.client as never,
      fga: fga(true) as never,
      archivesOf: (crawlId) => {
        asked.push(crawlId);
        return Promise.resolve([MINE, NOT_MINE]);
      },
    });
    const res = await app.inject({
      method: "GET",
      url: `/api/search?q=x&crawlId=${CRAWL}`,
      headers: SUBJECT,
    });
    expect(res.statusCode).toBe(200);
    expect(asked).toEqual([CRAWL]);
    expect(filterOf(search.bodies[0])).toEqual({ terms: { archiveId: [MINE, NOT_MINE] } });
    expect(res.json<{ hits: { archiveId: string }[] }>().hits.map((h) => h.archiveId)).toEqual([
      MINE,
    ]);
    await app.close();
  });

  it("回にアーカイブが無ければ、OpenSearch を引かずに 0 件（空の一覧で全体を返さない）", async () => {
    const app = await build({
      search: untouchableSearch as never,
      fga: fga(true) as never,
      archivesOf: () => Promise.resolve([]),
    });
    const res = await app.inject({
      method: "GET",
      url: `/api/search?q=x&crawlId=${CRAWL}`,
      headers: SUBJECT,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ hits: [], total: 0 });
    await app.close();
  });

  it("can_submit の無い者の crawlId は 0 件で、DB も OpenSearch も引かない", async () => {
    const app = await build({
      search: untouchableSearch as never,
      fga: fga(false) as never,
      archivesOf: () => Promise.reject(new Error("DB に触れた")),
    });
    const res = await app.inject({
      method: "GET",
      url: `/api/search?q=x&crawlId=${CRAWL}`,
      headers: SUBJECT,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ hits: [], total: 0 });
    await app.close();
  });

  it("archiveId は DB を引かず、その id だけで絞る（can_submit が無くても使える）", async () => {
    const search = recordingSearch([hit(MINE, "mine")]);
    const app = await build({
      search: search.client as never,
      fga: fga(false) as never,
      archivesOf: () => Promise.reject(new Error("DB に触れた")),
    });
    const res = await app.inject({
      method: "GET",
      url: `/api/search?q=x&archiveId=${MINE}`,
      headers: SUBJECT,
    });
    expect(res.statusCode).toBe(200);
    expect(filterOf(search.bodies[0])).toEqual({ terms: { archiveId: [MINE] } });
    await app.close();
  });

  it("archiveId の大文字は小文字に揃えて絞る（索引の id は小文字）", async () => {
    const search = recordingSearch([]);
    const upper = "ABCDEF01-2345-6789-ABCD-EF0123456789";
    const app = await build({ search: search.client as never, fga: fga(true) as never });
    await app.inject({
      method: "GET",
      url: `/api/search?q=x&archiveId=${upper}`,
      headers: SUBJECT,
    });
    expect(filterOf(search.bodies[0])).toEqual({ terms: { archiveId: [upper.toLowerCase()] } });
    await app.close();
  });

  it("両方なら「かつ」: その回のアーカイブなら、その 1 つで絞る", async () => {
    const search = recordingSearch([hit(MINE, "mine")]);
    const app = await build({
      search: search.client as never,
      fga: fga(true) as never,
      archivesOf: () => Promise.resolve([MINE, NOT_MINE]),
    });
    const res = await app.inject({
      method: "GET",
      url: `/api/search?q=x&crawlId=${CRAWL}&archiveId=${MINE}`,
      headers: SUBJECT,
    });
    expect(res.statusCode).toBe(200);
    expect(filterOf(search.bodies[0])).toEqual({ terms: { archiveId: [MINE] } });
    await app.close();
  });

  it("両方で、アーカイブがその回の物でなければ、OpenSearch を引かずに 0 件", async () => {
    const app = await build({
      search: untouchableSearch as never,
      fga: fga(true) as never,
      archivesOf: () => Promise.resolve([NOT_MINE]),
    });
    const res = await app.inject({
      method: "GET",
      url: `/api/search?q=x&crawlId=${CRAWL}&archiveId=${MINE}`,
      headers: SUBJECT,
    });
    expect(res.json()).toEqual({ hits: [], total: 0 });
    await app.close();
  });

  it.each([
    ["crawlId", "not-a-uuid"],
    ["crawlId", `urn:uuid:${OTHER}`],
    ["archiveId", `urn:uuid:${OTHER}`],
    ["archiveId", ""],
  ])("%s=%s は 400（Postgres が読めない綴りを通さない）", async (name, value) => {
    const app = await build({
      search: untouchableSearch as never,
      fga: fga(true) as never,
      archivesOf: () => Promise.reject(new Error("DB に触れた")),
    });
    const res = await app.inject({
      method: "GET",
      url: `/api/search?q=x&${name}=${encodeURIComponent(value)}`,
      headers: SUBJECT,
    });
    expect(res.statusCode).toBe(400);
    await app.close();
  });
});

describe("索引のエンドポイント", () => {
  const CRAWL = "33333333-3333-3333-3333-333333333333";
  /** まだ載せていないアーカイブ。中身は indexOne の偽物しか読まない。 */
  const archive = (id: string) => ({
    id,
    bucket: "browserhive",
    objectKey: `${id}.wacz`,
    sourceUrl: "http://site.test/",
    labels: [],
    capturedAt: new Date("2026-11-05T00:00:00.000Z"),
  });
  const submitter = { check: () => Promise.resolve({ allowed: true }) };
  const post = (app: Awaited<ReturnType<typeof build>>) =>
    app.inject({ method: "POST", url: `/api/crawls/${CRAWL}/index`, headers: SUBJECT });

  beforeEach(() => {
    process.env["CAPTURE_LEDGER_DEV_IDENTITY"] = "1";
  });
  afterEach(() => {
    delete process.env["CAPTURE_LEDGER_DEV_IDENTITY"];
  });

  it("待っていた数・載せた数・取りこぼした数・載せたページの数を返す", async () => {
    // 1 本の失敗は 202 のまま、failed で言う。以前は { indexed, pages } だけで、取りこぼしは
    // ログの 1 行にしか残らなかった (CAPTURE-53)。
    const app = await build({
      search: fakeSearch([]) as never,
      fga: submitter as never,
      pendingOf: () => Promise.resolve([archive(MINE), archive(NOT_MINE), archive(CRAWL)]),
      indexOne: (one: { id: string }) =>
        one.id === NOT_MINE ? Promise.reject(new Error("bulk failed")) : Promise.resolve(2),
    });
    const res = await post(app);
    expect(res.statusCode).toBe(202);
    expect(res.json()).toEqual({ pending: 3, indexed: 2, failed: 1, pages: 4 });
    await app.close();
  });

  it("待つ物が無ければ、OpenSearch に触れずに 0 を返す", async () => {
    const app = await build({
      search: {
        indices: { exists: () => Promise.reject(new Error("OpenSearch に触れた")) },
      } as never,
      fga: submitter as never,
      pendingOf: () => Promise.resolve([]),
      indexOne: () => Promise.reject(new Error("載せに行った")),
    });
    const res = await post(app);
    expect(res.statusCode).toBe(202);
    expect(res.json()).toEqual({ pending: 0, indexed: 0, failed: 0, pages: 0 });
    await app.close();
  });

  it("OpenSearch が答えなければ 503 で、1 本も載せに行かない", async () => {
    // 以前は 500 (internal error)。flow はこれを「OpenSearch が答えない」と言い分けられなかった。
    let tried = 0;
    const app = await build({
      search: {
        indices: { exists: () => Promise.reject(new Error("connect ECONNREFUSED 127.0.0.1:9200")) },
      } as never,
      fga: submitter as never,
      pendingOf: () => Promise.resolve([archive(MINE)]),
      indexOne: () => {
        tried += 1;
        return Promise.resolve(1);
      },
    });
    const res = await post(app);
    expect(res.statusCode).toBe(503);
    expect(res.json<{ error: string }>().error).toBe("search unavailable");
    expect(tried).toBe(0);
    await app.close();
  });

  it("can_submit が無ければ 404", async () => {
    const app = await build({
      search: fakeSearch([]) as never,
      fga: { check: () => Promise.resolve({ allowed: false }) } as never,
      pendingOf: () => Promise.reject(new Error("capture-ledger を引いた")),
    });
    expect((await post(app)).statusCode).toBe(404);
    await app.close();
  });
});
