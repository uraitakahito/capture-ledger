import { afterEach, describe, expect, it, vi } from "vitest";

import {
  authzdeskAt,
  robotsExemptionsArea,
  unconfiguredAuthzdesk,
  userSubjectOf,
  type AuthzQuestion,
} from "../src/authz/authzdesk.js";
import { authzdeskEnvProblems, createAuthzdesk } from "../src/config/authzdesk.js";

/**
 * authzdesk (権限管理のサービス) のクライアント (`src/authz/authzdesk.ts`)。
 *
 * **ここの fetch は言われた答えを返すだけ。** 見ているのは、答えをどう読むか —— とくに「判定できなかった」
 * (503・届かない・時間切れ・資格の誤り・形の違う答え) を、許す・許さないのどちらにも読まないこと。
 * 誰に何を許すかは authzdesk の model (向こうの repo の `fga/model.fga.yaml`) が決め、ここでは見ない。
 */
const BASE = "http://authzdesk.test:8805";
const KEY = "app-key-for-tests";
const VIEW_ACME: AuthzQuestion = {
  subject: "user:idp/alice-sub",
  relation: "can_view",
  area: "webcapture/acme/robots-exemptions",
};
const EDIT_ACME: AuthzQuestion = { ...VIEW_ACME, relation: "can_edit" };

interface Call {
  url: string;
  init: RequestInit;
}

const answering = (status: number, body: unknown) => {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return Promise.resolve(
      new Response(typeof body === "string" ? body : JSON.stringify(body), { status }),
    );
  });
  return calls;
};

const failing = (err: Error) => {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return Promise.reject(err);
  });
  return calls;
};

/** 答えない相手。signal が切れたら、fetch と同じく中断の誤りで落ちる。 */
const hanging = () => {
  vi.stubGlobal(
    "fetch",
    (_url: string, init: RequestInit) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener("abort", () => {
          // AbortSignal.timeout の reason は DOMException (TimeoutError)。Error でなければ包む
          const reason: unknown = init.signal?.reason;
          reject(reason instanceof Error ? reason : new Error("aborted", { cause: reason }));
        });
      }),
  );
};

const client = (timeoutMs = 1000) => authzdeskAt({ base: BASE, key: KEY, timeoutMs });

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("主体と区分の名", () => {
  it("主体は確かめた身元の subject から作る (user:idp/<sub>)", () => {
    expect(userSubjectOf({ subject: "alice-sub" })).toBe("user:idp/alice-sub");
  });

  it("robots.txt の例外の区分は webcapture/<組織>/robots-exemptions", () => {
    expect(robotsExemptionsArea("acme")).toBe("webcapture/acme/robots-exemptions");
  });
});

describe("check (POST /api/check)", () => {
  it("主体・関係・区分だけを本文にし、使い手の鍵を Bearer で送る。allowed: true は許す", async () => {
    const calls = answering(200, { allowed: true });
    const answer = await client().check(EDIT_ACME);
    expect(answer).toEqual({ state: "ok", item: { kind: "allowed" } });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(`${BASE}/api/check`);
    expect(calls[0]!.init.method).toBe("POST");
    expect(new Headers(calls[0]!.init.headers).get("authorization")).toBe(`Bearer ${KEY}`);
    // 所属の申告 (contextual tuple) を送らない。判断材料は authzdesk に保存された物だけ (tasks/lessons.md)
    expect(JSON.parse(calls[0]!.init.body as string)).toEqual({
      subject: "user:idp/alice-sub",
      relation: "can_edit",
      area: "webcapture/acme/robots-exemptions",
    });
    expect(calls[0]!.init.signal).toBeInstanceOf(AbortSignal);
  });

  it("allowed: false は許さない", async () => {
    answering(200, { allowed: false });
    expect(await client().check(EDIT_ACME)).toEqual({ state: "ok", item: { kind: "denied" } });
  });

  it("末尾の / を重ねない", async () => {
    const calls = answering(200, { allowed: true });
    await authzdeskAt({ base: `${BASE}/`, key: KEY, timeoutMs: 1000 }).check(EDIT_ACME);
    expect(calls[0]!.url).toBe(`${BASE}/api/check`);
  });

  it.each([
    [{ code: "errors.unavailable", message: "OpenFGA が答えない" }, "unavailable"],
    [{ code: "errors.storeUnavailable", message: "資格の表を読めない" }, "unavailable"],
    [{ code: "errors.overloaded", message: "混んでいる" }, "overloaded"],
    // 印の無い 503 (守りの層の時間切れなど) も、判定できなかった
    [{ message: "時間がかかりすぎた" }, "unavailable"],
    ["not json", "unavailable"],
  ] as const)("503 は判定できなかった (許さないではない): %j → %s", async (body, state) => {
    answering(503, body);
    expect(await client().check(EDIT_ACME)).toEqual({ state });
  });

  it.each([
    [401, { code: "errors.unauthorized", message: "資格が違う" }],
    [403, { code: "errors.foreignArea", message: "この資格の使い手の区分でない" }],
    [400, { message: "定義に合わない", fieldList: [] }],
    [404, "not found"],
    [500, "boom"],
  ] as const)("思わない %s は判定できなかったとし、許すとは読まない", async (status, body) => {
    answering(status, body);
    expect(await client().check(EDIT_ACME)).toEqual({ state: "unavailable" });
  });

  it.each([[{}], [{ allowed: "true" }], [{ results: [] }], ["<html>"]])(
    "200 でも形が違えば判定できなかった: %j",
    async (body) => {
      answering(200, body);
      expect(await client().check(EDIT_ACME)).toEqual({ state: "unavailable" });
    },
  );

  it("届かない (ポートが閉じている) は判定できなかった", async () => {
    failing(new TypeError("fetch failed", { cause: new Error("connect ECONNREFUSED") }));
    expect(await client().check(EDIT_ACME)).toEqual({ state: "unavailable" });
  });

  it("答えない相手は、時間切れで判定できなかったとする", async () => {
    hanging();
    const started = Date.now();
    expect(await client(30).check(EDIT_ACME)).toEqual({ state: "unavailable" });
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it("名に使えない字を含む組織は、訊かずに許さない (authzdesk はその区分を持てない)", async () => {
    const calls = answering(200, { allowed: true });
    const answer = await client().check({ ...EDIT_ACME, area: robotsExemptionsArea("Acme Corp") });
    expect(answer).toEqual({ state: "ok", item: { kind: "denied" } });
    expect(calls).toEqual([]);
  });
});

describe("checkBatch (POST /api/check-batch)", () => {
  it("問いを並びのまま 1 度に送り、答えを同じ順で読む (項目の誤りは誤りのまま)", async () => {
    const calls = answering(200, {
      results: [
        { allowed: true },
        { allowed: false },
        { error: { code: "errors.unavailable", message: "OpenFGA が答えない" } },
      ],
    });
    const contoso = { ...VIEW_ACME, area: "webcapture/contoso/robots-exemptions" };
    const answer = await client().checkBatch([VIEW_ACME, EDIT_ACME, contoso]);
    expect(answer).toEqual({
      state: "ok",
      items: [
        { kind: "allowed" },
        { kind: "denied" },
        { kind: "error", code: "errors.unavailable" },
      ],
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(`${BASE}/api/check-batch`);
    expect(new Headers(calls[0]!.init.headers).get("authorization")).toBe(`Bearer ${KEY}`);
    expect(JSON.parse(calls[0]!.init.body as string)).toEqual({
      checks: [VIEW_ACME, EDIT_ACME, contoso],
    });
  });

  it("問いが無ければ訊かずに空で答える", async () => {
    const calls = answering(200, { results: [] });
    expect(await client().checkBatch([])).toEqual({ state: "ok", items: [] });
    expect(calls).toEqual([]);
  });

  it("50 件を越える問いは 50 件ずつに分けて送り、順を保って繋ぐ", async () => {
    const calls: Call[] = [];
    vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
      calls.push({ url, init });
      const { checks } = JSON.parse(init.body as string) as { checks: AuthzQuestion[] };
      // 区分の組織の番号が偶数なら許す
      const results = checks.map((check) => ({
        allowed: Number(/org(\d+)/.exec(check.area)![1]) % 2 === 0,
      }));
      return Promise.resolve(new Response(JSON.stringify({ results }), { status: 200 }));
    });
    const questions = Array.from({ length: 51 }, (_, index) => ({
      ...VIEW_ACME,
      area: robotsExemptionsArea(`org${String(index)}`),
    }));
    const answer = await client().checkBatch(questions);
    expect(
      calls.map((call) => (JSON.parse(call.init.body as string) as { checks: [] }).checks),
    ).toHaveLength(2);
    expect(answer.state).toBe("ok");
    expect(answer.state === "ok" && answer.items.map((item) => item.kind)).toEqual(
      questions.map((_, index) => (index % 2 === 0 ? "allowed" : "denied")),
    );
  });

  it("名に使えない字を含む区分の項目は、送らずに許さないとし、ほかの項目の順を保つ", async () => {
    const calls = answering(200, { results: [{ allowed: true }] });
    const odd = { ...VIEW_ACME, area: robotsExemptionsArea("Acme Corp") };
    expect(await client().checkBatch([odd, VIEW_ACME])).toEqual({
      state: "ok",
      items: [{ kind: "denied" }, { kind: "allowed" }],
    });
    expect(JSON.parse(calls[0]!.init.body as string)).toEqual({ checks: [VIEW_ACME] });
  });

  it("名に使えない字を含む主体の項目も、送らずに許さない", async () => {
    const calls = answering(200, { results: [] });
    expect(await client().checkBatch([{ ...VIEW_ACME, subject: "user:idp/a b" }])).toEqual({
      state: "ok",
      items: [{ kind: "denied" }],
    });
    expect(calls).toEqual([]);
  });

  it.each([
    [{ code: "errors.overloaded", message: "混んでいる" }, "overloaded"],
    [{ code: "errors.unavailable", message: "OpenFGA に届かない" }, "unavailable"],
  ] as const)("一括の全体の 503 は判定できなかった: %j → %s", async (body, state) => {
    answering(503, body);
    expect(await client().checkBatch([VIEW_ACME])).toEqual({ state });
  });

  it.each([[401], [403], [500]])("思わない %s は判定できなかった", async (status) => {
    answering(status, { code: "errors.x", message: "x" });
    expect(await client().checkBatch([VIEW_ACME])).toEqual({ state: "unavailable" });
  });

  it.each([
    // 数が合わない答えは、どの問いの答えか分からない
    [{ results: [{ allowed: true }, { allowed: true }] }],
    [{ results: [] }],
    [{ results: [{}] }],
    [{ results: [{ error: { message: "code が無い" } }] }],
    [{}],
  ])("200 でも形が違えば判定できなかった: %j", async (body) => {
    answering(200, body);
    expect(await client().checkBatch([VIEW_ACME])).toEqual({ state: "unavailable" });
  });

  it("届かない・時間切れは判定できなかった", async () => {
    failing(new TypeError("fetch failed"));
    expect(await client().checkBatch([VIEW_ACME])).toEqual({ state: "unavailable" });
    hanging();
    expect(await client(30).checkBatch([VIEW_ACME])).toEqual({ state: "unavailable" });
  });
});

describe("設定が無い", () => {
  it("設定の無いクライアントは、訊かずに unconfigured と答える", async () => {
    const calls = answering(200, { allowed: true });
    expect(await unconfiguredAuthzdesk.check(EDIT_ACME)).toEqual({ state: "unconfigured" });
    expect(await unconfiguredAuthzdesk.checkBatch([VIEW_ACME])).toEqual({ state: "unconfigured" });
    expect(calls).toEqual([]);
  });

  it("設定の無いクライアントも、問いの無い一括は空で答える (Authzdesk の約束)", async () => {
    expect(await unconfiguredAuthzdesk.checkBatch([])).toEqual({ state: "ok", items: [] });
  });

  it.each([["127.0.0.1:8805"], ["ftp://127.0.0.1:8805"], ["not a url"]])(
    "宛先が http(s) の URL でなければ unconfigured で、起動の記録がその変数を名指す: %s",
    async (url) => {
      vi.stubEnv("CAPTURE_LEDGER_AUTHZDESK_URL", url);
      vi.stubEnv("CAPTURE_LEDGER_AUTHZDESK_KEY", KEY);
      const calls = answering(200, { allowed: true });
      expect(await createAuthzdesk().check(EDIT_ACME)).toEqual({ state: "unconfigured" });
      expect(calls).toEqual([]);
      expect(authzdeskEnvProblems()).toEqual([
        "CAPTURE_LEDGER_AUTHZDESK_URL is not an http(s) URL",
      ]);
    },
  );

  it.each([
    [{}],
    [{ CAPTURE_LEDGER_AUTHZDESK_URL: BASE }],
    [{ CAPTURE_LEDGER_AUTHZDESK_KEY: KEY }],
  ])("宛先か鍵のどちらかが無ければ unconfigured (OpenFGA の admin に戻らない): %j", async (env) => {
    vi.stubEnv("CAPTURE_LEDGER_AUTHZDESK_URL", undefined);
    vi.stubEnv("CAPTURE_LEDGER_AUTHZDESK_KEY", undefined);
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
    const calls = answering(200, { allowed: true });
    expect(await createAuthzdesk().check(EDIT_ACME)).toEqual({ state: "unconfigured" });
    expect(calls).toEqual([]);
  });

  it("両方あれば、その宛先と鍵で訊く", async () => {
    vi.stubEnv("CAPTURE_LEDGER_AUTHZDESK_URL", BASE);
    vi.stubEnv("CAPTURE_LEDGER_AUTHZDESK_KEY", KEY);
    const calls = answering(200, { allowed: true });
    expect(await createAuthzdesk().check(EDIT_ACME)).toEqual({
      state: "ok",
      item: { kind: "allowed" },
    });
    expect(calls[0]!.url).toBe(`${BASE}/api/check`);
    expect(new Headers(calls[0]!.init.headers).get("authorization")).toBe(`Bearer ${KEY}`);
  });
});
