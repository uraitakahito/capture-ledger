import { describe, expect, it } from "vitest";
import Fastify from "fastify";

import {
  registerRobotsExemptionsRoute,
  type RobotsExemptionsRouteDeps,
} from "../src/api/robots-exemptions.js";
import type { Identity } from "../src/config/identity.js";
import type { ExemptionRow } from "../src/exemptions/store.js";
import type { Authzdesk, AuthzItem, AuthzQuestion } from "../src/authz/authzdesk.js";
import { recordingDb } from "./recording-db.js";

/**
 * robots.txt の例外のエンドポイント (`src/api/robots-exemptions.ts`) の検査。
 *
 * DB は Kysely に SQL を組ませて記録する代役 (`recording-db.ts`)、authzdesk は訊かれた問いを記録する代役。だから
 * 「断る時は SQL を出さない」「編集 (`can_edit`) を、正しい組織の区分に、確かめた主体で訊く」を、組んだ SQL と問いで言える。
 *
 * **ここの authzdesk は、言われた答えを返すだけ** (偽物で作った許し・断りは、本物の判定の証拠にならない。
 * tasks/lessons.md)。見ているのは経路 (どの問いを訊き、答えでどう分かれるか) と、「判定できなかった」を
 * 403 とも空の一覧とも違う 503 で返すこと。「閲覧だけでは編集できない」のような認可そのものは、authzdesk の repo の
 * `fga/model.fga.yaml` の assertion が本物のモデルで見る。
 * 同時の登録が 1 本だけ通るかは、CI の `src/tools/robots-exemptions-smoke.ts` が本物の Postgres で見る。
 */
const NOW = new Date("2026-11-28T03:00:00.000Z");
const EXPIRES = "2026-12-28T03:00:00.000Z";
const UA = "BrowserHive/1.0 (+https://site.test/bot)";

const alice: Identity = { subject: "alice-sub", organizations: ["acme"], name: "alice" };

const rowOf = (overrides: Partial<ExemptionRow> = {}): ExemptionRow => ({
  id: "7",
  orgId: "acme",
  host: "site.test",
  pathPattern: "/",
  scope: "seeds",
  appliesTo: "all",
  userAgent: UA,
  reason: "証拠として残す",
  dailyLimit: 100,
  linkLimit: 20,
  createdBy: "alice-sub",
  createdByName: "alice",
  createdAt: NOW,
  expiresAt: new Date(EXPIRES),
  revokedAt: null,
  revokedBy: null,
  revokedByName: null,
  ...overrides,
});

/** 行の答え。時刻は JSON の字になる。 */
const answerOf = (row: ExemptionRow, state: string) => ({
  ...row,
  createdAt: row.createdAt.toISOString(),
  expiresAt: row.expiresAt.toISOString(),
  revokedAt: row.revokedAt?.toISOString() ?? null,
  state,
});

const body = (overrides: Record<string, unknown> = {}) => ({
  orgId: "acme",
  host: "Site.TEST",
  scope: "seeds",
  userAgent: UA,
  reason: "証拠として残す",
  expiresAt: EXPIRES,
  ...overrides,
});

/** authzdesk の代役の答え。関数なら問いごとに項目の答えを決め、物なら呼び全体を「判定できなかった」にする。 */
type Desk =
  | ((question: AuthzQuestion) => AuthzItem["kind"])
  | { state: "unavailable" | "overloaded" | "unconfigured" };

interface Options {
  /** 名乗り。null は名乗り無し。 */
  identity?: Identity | null;
  identityMode?: RobotsExemptionsRouteDeps["identityMode"];
  /** authzdesk の答え。既定はみな許す。 */
  desk?: Desk;
  rows?: readonly (readonly object[])[];
  payload?: object;
}

/** 訊かれた問い。どの道 (1 件か一括か) で訊いたかも残す。 */
interface Asked {
  via: "check" | "checkBatch";
  questions: AuthzQuestion[];
}

const fakeAuthzdesk = (desk: Desk) => {
  const asked: Asked[] = [];
  const itemOf = (question: AuthzQuestion): AuthzItem => {
    if (typeof desk !== "function") throw new Error("unreachable");
    const kind = desk(question);
    return kind === "error" ? { kind, code: "errors.unavailable" } : { kind };
  };
  const authzdesk: Authzdesk = {
    check: (question) => {
      asked.push({ via: "check", questions: [question] });
      return Promise.resolve(
        typeof desk === "function" ? { state: "ok", item: itemOf(question) } : desk,
      );
    },
    checkBatch: (questions) => {
      asked.push({ via: "checkBatch", questions: [...questions] });
      return Promise.resolve(
        typeof desk === "function" ? { state: "ok", items: questions.map(itemOf) } : desk,
      );
    },
  };
  return { authzdesk, asked };
};

const call = async (method: "GET" | "POST", url: string, options: Options = {}) => {
  const { db, queries } = recordingDb(options.rows ?? []);
  const { authzdesk, asked } = fakeAuthzdesk(options.desk ?? (() => "allowed"));
  // 本物の server.ts と同じ設定 (知らない鍵を、削らずに拒む)
  const app = Fastify({ ajv: { customOptions: { removeAdditional: false } } });
  const identity = options.identity === undefined ? alice : options.identity;
  registerRobotsExemptionsRoute(app, {
    db,
    authzdesk,
    resolveIdentity: () => Promise.resolve(identity ?? undefined),
    identityMode: options.identityMode ?? "jwt",
    now: () => NOW,
  });
  await app.ready();
  const res = await app.inject({
    method,
    url,
    ...(options.payload !== undefined && { payload: options.payload }),
  });
  await app.close();
  return { res, queries, asked };
};

/** 編集の問い 1 つ (登録・取り消しが訊く物)。 */
const editOf = (org: string): Asked => ({
  via: "check",
  questions: [
    {
      subject: "user:idp/alice-sub",
      relation: "can_edit",
      area: `webcapture/${org}/robots-exemptions`,
    },
  ],
});

const NO_EDIT = { error: "no permission to edit robots exemptions" };
const UNAVAILABLE = { error: "authorization service unavailable", code: "authzUnavailable" };
const OVERLOADED = { error: "authorization service overloaded", code: "authzOverloaded" };
const UNCONFIGURED = {
  error: "authorization service is not configured",
  code: "authzUnconfigured",
};

const WRITES = [
  ["/api/robots-exemptions", body()],
  ["/api/robots-exemptions/7/revoke", undefined],
] as const;

describe("robots.txt の例外のエンドポイントの認可", () => {
  it.each([
    ["GET", "/api/robots-exemptions", undefined],
    ["POST", "/api/robots-exemptions", body()],
    // 名乗らない `{}` も 400 でなく 401 (schema に required を書かない訳)
    ["POST", "/api/robots-exemptions", {}],
    ["POST", "/api/robots-exemptions/7/revoke", undefined],
  ] as const)(
    "名乗りが無ければ 401 で、SQL も authzdesk への問いも出さない: %s %s %j",
    async (method, url, payload) => {
      const { res, queries, asked } = await call(method, url, {
        identity: null,
        ...(payload !== undefined && { payload }),
      });
      expect(res.statusCode).toBe(401);
      expect(res.json()).toEqual({ error: "unauthenticated" });
      expect(queries).toEqual([]);
      expect(asked).toEqual([]);
    },
  );

  it.each(WRITES)("機械の主体の書き込みは 403 で、何も訊かない: %s", async (url, payload) => {
    const { res, queries, asked } = await call("POST", url, {
      identity: { subject: "client-id", organizations: ["acme"], machine: true },
      ...(payload !== undefined && { payload }),
    });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ error: "machine identities cannot manage robots exemptions" });
    expect(queries).toEqual([]);
    expect(asked).toEqual([]);
  });

  it.each(WRITES)("ヘッダの経路の書き込みは 403 で、何も訊かない: %s", async (url, payload) => {
    const { res, queries, asked } = await call("POST", url, {
      identityMode: "header",
      ...(payload !== undefined && { payload }),
    });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({
      error: "robots exemptions are not available with header identities",
    });
    expect(queries).toEqual([]);
    expect(asked).toEqual([]);
  });

  it("名乗りの組織でない orgId の登録は 403 で、authzdesk に訊かない (IdP の組の門が先)", async () => {
    const { res, queries, asked } = await call("POST", "/api/robots-exemptions", {
      payload: body({ orgId: "contoso" }),
    });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual(NO_EDIT);
    expect(queries).toEqual([]);
    expect(asked).toEqual([]);
  });

  it("orgId の無い登録は 403 (名乗りの 1 つ目の組織に頼らない)", async () => {
    const { res, asked } = await call("POST", "/api/robots-exemptions", {
      payload: { ...body(), orgId: undefined },
    });
    expect(res.statusCode).toBe(403);
    expect(asked).toEqual([]);
  });

  it("編集を許されていなければ登録は 403。can_edit を本文の組織の区分に、確かめた主体で訊く", async () => {
    const { res, queries, asked } = await call("POST", "/api/robots-exemptions", {
      // 閲覧 (can_view) を許されていても、編集でなければ通らない
      desk: (question) => (question.relation === "can_view" ? "allowed" : "denied"),
      payload: body(),
    });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual(NO_EDIT);
    expect(queries).toEqual([]);
    // 問いは主体・関係・区分だけ (所属の申告を渡すと、検査が申告で満たせる。tasks/lessons.md)
    expect(asked).toEqual([editOf("acme")]);
  });

  it("編集の検査は、本文の検査より先 (許されていない者に、本文のどこが駄目かを言わない)", async () => {
    const { res } = await call("POST", "/api/robots-exemptions", {
      desk: () => "denied",
      payload: body({ userAgent: "Mozilla/5.0" }),
    });
    expect(res.statusCode).toBe(403);
  });

  it.each([
    [{ state: "unavailable" }, UNAVAILABLE, undefined],
    [{ state: "overloaded" }, OVERLOADED, "1"],
    [{ state: "unconfigured" }, UNCONFIGURED, undefined],
  ] as const)(
    "authzdesk が判定できなければ、登録は 403 でなく 503 で、書かない: %j",
    async (desk, answer, retryAfter) => {
      const { res, queries } = await call("POST", "/api/robots-exemptions", {
        desk,
        payload: body(),
      });
      expect(res.statusCode).toBe(503);
      expect(res.json()).toEqual(answer);
      expect(res.headers["retry-after"]).toBe(retryAfter);
      expect(queries).toEqual([]);
    },
  );

  it.each([
    [{ state: "unavailable" }, UNAVAILABLE, undefined],
    [{ state: "overloaded" }, OVERLOADED, "1"],
    [{ state: "unconfigured" }, UNCONFIGURED, undefined],
  ] as const)(
    "authzdesk が判定できなければ、取り消しは 403 でなく 503 で、書かない: %j",
    async (desk, answer, retryAfter) => {
      const { res, queries } = await call("POST", "/api/robots-exemptions/7/revoke", {
        desk,
        rows: [[rowOf()]],
      });
      expect(res.statusCode).toBe(503);
      expect(res.json()).toEqual(answer);
      expect(res.headers["retry-after"]).toBe(retryAfter);
      // 行を引いた 1 本だけ (取り消しの update は出さない)
      expect(queries).toHaveLength(1);
    },
  );
});

describe("POST /api/robots-exemptions", () => {
  it("登録して 201 で行を返す。ホストは整え、既定を埋め、登録した主体と名前を残す", async () => {
    const row = rowOf();
    const { res, queries, asked } = await call("POST", "/api/robots-exemptions", {
      rows: [[], [], [row]],
      payload: body(),
    });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toEqual(answerOf(row, "active"));
    expect(asked).toEqual([editOf("acme")]);

    expect(queries.map(({ sql }) => sql.split(" ")[0])).toEqual([
      "begin",
      "select",
      "select",
      "insert",
      "commit",
    ]);
    expect(queries[3]!.parameters).toEqual([
      "acme",
      "site.test",
      "/",
      "seeds",
      "all",
      UA,
      "証拠として残す",
      100,
      20,
      "alice-sub",
      "alice",
      NOW.toISOString(),
      EXPIRES,
    ]);
  });

  it("名乗りの 2 つ目の組織にも登録できる (編集はその組織の区分で訊く)", async () => {
    const { res, asked } = await call("POST", "/api/robots-exemptions", {
      identity: { subject: "alice-sub", organizations: ["acme", "contoso"] },
      rows: [[], [], [rowOf({ orgId: "contoso", createdByName: null })]],
      payload: body({ orgId: "contoso" }),
    });
    expect(res.statusCode).toBe(201);
    expect(asked).toEqual([editOf("contoso")]);
  });

  it.each([
    [{ host: "*.site.test" }, "host"],
    [{ host: "https://site.test/path" }, "host"],
    [{ pathPattern: "/a\nDisallow: /" }, "pathPattern"],
    [{ pathPattern: "status" }, "pathPattern"],
    [{ scope: "all" }, "scope"],
    [{ appliesTo: "machine" }, "appliesTo"],
    [{ userAgent: "" }, "userAgent"],
    [{ userAgent: "BrowserHive/1.0 Chrome/131.0" }, "userAgent"],
    [{ userAgent: "BrowserHive/1.0 ({chrome})" }, "userAgent"],
    [{ userAgent: "BrowserHive/1.0 (Mozilla/5.0)" }, "userAgent"],
    [{ reason: "   " }, "reason"],
    [{ reason: "あ".repeat(501) }, "reason"],
    [{ expiresAt: "2026-11-28T03:00:00.000Z" }, "expiresAt"],
    // 90 日を 1 日超える
    [{ expiresAt: "2027-02-27T03:00:00.000Z" }, "expiresAt"],
    [{ expiresAt: "来月" }, "expiresAt"],
    [{ dailyLimit: 0 }, "dailyLimit"],
    [{ linkLimit: 1001 }, "linkLimit"],
  ])("中身が駄目なら 400 で欄を名指し、SQL を出さない: %j", async (overrides, field) => {
    const { res, queries } = await call("POST", "/api/robots-exemptions", {
      payload: body(overrides),
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: expect.any(String) as string, field });
    expect(queries).toEqual([]);
  });

  it("欄の無い本文は 400 で、最初に足りない欄を名指す", async () => {
    const { res } = await call("POST", "/api/robots-exemptions", { payload: { orgId: "acme" } });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ field: "host" });
  });

  // 型は fastify の ajv が既定で寄せる ("100" は 100 になる)。寄せられない物と、知らない鍵が 400
  it.each([
    [{ unknown: 1 }],
    [{ dailyLimit: 1.5 }],
    [{ dailyLimit: "many" }],
    [{ reason: { text: "x" } }],
  ])("知らない鍵と型の違う欄は 400 (黙って削らない): %j", async (overrides) => {
    const { res, queries } = await call("POST", "/api/robots-exemptions", {
      payload: body(overrides),
    });
    expect(res.statusCode).toBe(400);
    expect(queries).toEqual([]);
  });

  it("同じ path の型で効いている行が在れば 409 で、その行を名指す", async () => {
    const { res, queries } = await call("POST", "/api/robots-exemptions", {
      rows: [[], [{ id: "4", pathPattern: "/", userAgent: UA }]],
      payload: body(),
    });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({
      error: "an active robots exemption already covers this host and path pattern",
      id: "4",
    });
    expect(queries.some(({ sql }) => sql.startsWith("insert"))).toBe(false);
  });

  it("効いている行の名乗りが違えば 409 で、今の名乗りを返す", async () => {
    const { res } = await call("POST", "/api/robots-exemptions", {
      rows: [[], [{ id: "4", pathPattern: "/status/", userAgent: "BrowserHive/2.0" }]],
      payload: body(),
    });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({
      error: "active robots exemptions for this host use a different user agent",
      userAgent: "BrowserHive/2.0",
    });
  });
});

describe("GET /api/robots-exemptions", () => {
  it("呼び手が閲覧を許された組織の行だけを引き、状態を付けて返す (一括で 1 度だけ訊く)", async () => {
    const active = rowOf({ id: "9" });
    const expired = rowOf({ id: "8", expiresAt: new Date("2026-11-27T00:00:00.000Z") });
    const revoked = rowOf({
      id: "7",
      revokedAt: new Date("2026-11-20T00:00:00.000Z"),
      revokedBy: "erin-sub",
      revokedByName: "erin",
    });
    const { res, queries, asked } = await call("GET", "/api/robots-exemptions", {
      identity: { subject: "alice-sub", organizations: ["acme", "contoso", "globex"] },
      // contoso は閲覧を許されていない
      desk: (question) => (question.area.includes("/contoso/") ? "denied" : "allowed"),
      // 24 時間で外した枚数は、行と一緒に引く (`listExemptions`)
      rows: [[{ ...active, usedLast24h: 3 }, { ...expired, usedLast24h: 0 }, revoked]],
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      exemptions: [
        { ...answerOf(active, "active"), usedLast24h: 3 },
        { ...answerOf(expired, "expired"), usedLast24h: 0 },
        { ...answerOf(revoked, "revoked"), usedLast24h: 0 },
      ],
    });
    // 訊くのは can_view (読むのに編集は要らない)。名乗りの組織ごとに 1 問、一括で
    expect(asked).toEqual([
      {
        via: "checkBatch",
        questions: ["acme", "contoso", "globex"].map((org) => ({
          subject: "user:idp/alice-sub",
          relation: "can_view",
          area: `webcapture/${org}/robots-exemptions`,
        })),
      },
    ]);
    expect(queries).toHaveLength(1);
    expect(queries[0]!.sql).toContain('where "org_id" in ($2, $3)');
    // 1 つ目は「24 時間で外した枚数」を測り始める時刻 (API の時計から 24 時間前)
    expect(queries[0]!.parameters).toEqual([
      new Date(NOW.getTime() - 24 * 60 * 60_000),
      "acme",
      "globex",
    ]);
  });

  it("閲覧を許された組織が無ければ 200 の空で、SQL を出さない", async () => {
    const { res, queries } = await call("GET", "/api/robots-exemptions", {
      desk: () => "denied",
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ exemptions: [] });
    expect(queries).toEqual([]);
  });

  it("どれか 1 つの項目でも判定できなければ、空の一覧でなく 503 で、SQL を出さない", async () => {
    const { res, queries } = await call("GET", "/api/robots-exemptions", {
      identity: { subject: "alice-sub", organizations: ["acme", "contoso"] },
      desk: (question) => (question.area.includes("/contoso/") ? "error" : "allowed"),
    });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual(UNAVAILABLE);
    expect(queries).toEqual([]);
  });

  it.each([
    [{ state: "unavailable" }, UNAVAILABLE, undefined],
    [{ state: "overloaded" }, OVERLOADED, "1"],
    [{ state: "unconfigured" }, UNCONFIGURED, undefined],
  ] as const)(
    "authzdesk が判定できなければ、一覧は空でなく 503: %j",
    async (desk, answer, retryAfter) => {
      const { res, queries } = await call("GET", "/api/robots-exemptions", { desk });
      expect(res.statusCode).toBe(503);
      expect(res.json()).toEqual(answer);
      expect(res.headers["retry-after"]).toBe(retryAfter);
      expect(queries).toEqual([]);
    },
  );

  it("機械の主体は authzdesk に訊かず、SQL も出さずに 200 の空 (authzdesk に機械の主体の型が無い)", async () => {
    const { res, queries, asked } = await call("GET", "/api/robots-exemptions", {
      identity: { subject: "client-id", organizations: ["acme"], machine: true },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ exemptions: [] });
    expect(asked).toEqual([]);
    expect(queries).toEqual([]);
  });

  it("組織を持たない呼び手は、authzdesk に訊かずに 200 の空 (設定が無くても)", async () => {
    const { res, queries, asked } = await call("GET", "/api/robots-exemptions", {
      identity: { subject: "alice-sub", organizations: [] },
      desk: { state: "unconfigured" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ exemptions: [] });
    expect(asked).toEqual([]);
    expect(queries).toEqual([]);
  });

  it("ヘッダの経路でも、読むのは通る", async () => {
    const { res, asked } = await call("GET", "/api/robots-exemptions", {
      identityMode: "header",
      rows: [[]],
    });
    expect(res.statusCode).toBe(200);
    expect(asked).toHaveLength(1);
  });
});

describe("POST /api/robots-exemptions/:id/revoke", () => {
  const revoke = (options: Options = {}) =>
    call("POST", "/api/robots-exemptions/7/revoke", options);

  it("取り消して 200 で行を返す。取り消した主体と名前を残す", async () => {
    const revoked = rowOf({ revokedAt: NOW, revokedBy: "alice-sub", revokedByName: "alice" });
    const { res, queries, asked } = await revoke({ rows: [[rowOf()], [revoked]] });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual(answerOf(revoked, "revoked"));
    // 編集は、行の組織の区分で訊く
    expect(asked).toEqual([editOf("acme")]);
    expect(queries).toHaveLength(2);
    expect(queries[1]!.sql).toContain('update "robots_exemptions"');
    expect(queries[1]!.parameters).toEqual([NOW.toISOString(), "alice-sub", "alice", "7", NOW]);
  });

  it("無い行は 404 で、authzdesk に訊かない", async () => {
    const { res, asked } = await revoke({ rows: [[]] });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: "not found" });
    expect(asked).toEqual([]);
  });

  it("名乗りの組織に無い行は、在っても 404 (無い行と同じ答え) で、authzdesk に訊かず、書かない", async () => {
    const { res, queries, asked } = await revoke({ rows: [[rowOf({ orgId: "contoso" })]] });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: "not found" });
    expect(asked).toEqual([]);
    expect(queries).toHaveLength(1);
  });

  it("自分の組織の行でも、編集を許されていなければ 403 で、書かない", async () => {
    const { res, queries, asked } = await revoke({
      desk: (question) => (question.relation === "can_view" ? "allowed" : "denied"),
      rows: [[rowOf()]],
    });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual(NO_EDIT);
    expect(asked).toEqual([editOf("acme")]);
    expect(queries).toHaveLength(1);
  });

  it("もう取り消した行は 409", async () => {
    const gone = rowOf({ revokedAt: NOW, revokedBy: "erin-sub" });
    const { res } = await revoke({ rows: [[gone], [], [gone]] });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ error: "robots exemption is already revoked" });
  });

  it("期限の過ぎた行は 409 (取り消す物が無い)", async () => {
    const expired = rowOf({ expiresAt: new Date("2026-11-27T00:00:00.000Z") });
    const { res } = await revoke({ rows: [[expired], [], [expired]] });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ error: "robots exemption has already expired" });
  });

  it.each(["0", "abc", "-1", "1.5", "9".repeat(19)])(
    "番号の形でなければ 400 で、SQL を出さない: %s",
    async (id) => {
      const { res, queries } = await call("POST", `/api/robots-exemptions/${id}/revoke`);
      expect(res.statusCode).toBe(400);
      expect(queries).toEqual([]);
    },
  );
});
