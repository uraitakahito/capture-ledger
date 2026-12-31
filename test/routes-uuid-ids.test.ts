import { readFileSync } from "node:fs";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import Fastify, { type FastifyInstance, type RouteOptions } from "fastify";

import { registerChangeRoutes } from "../src/api/changes.js";
import { registerCrawlRoutes } from "../src/api/crawls.js";
import { registerFidelityRoutes } from "../src/api/fidelity.js";
import { registerHistoryRoutes } from "../src/api/history.js";
import { registerMeRoute } from "../src/api/me.js";
import { registerPicker } from "../src/api/picker.js";
import { registerReplayBundleRoutes } from "../src/api/replay-bundle.js";
import { registerRobotsExemptionsRoute } from "../src/api/robots-exemptions.js";
import { registerRoutes } from "../src/api/routes.js";
import { registerScheduleRoutes } from "../src/api/schedules.js";
import { registerScriptsRoute } from "../src/api/scripts.js";
import { registerSearchRoutes } from "../src/api/search.js";
import { registerSinkRoutes } from "../src/api/sink.js";
import { registerTraceRoutes } from "../src/api/trace.js";
import { registerLowercaseUuids, UUID } from "../src/api/uuid.js";

/**
 * uuid を受ける欄は、みな `UUID`（`src/api/uuid.ts`）の形で受ける（CAPTURE-514）。
 *
 * ajv-formats の `format: "uuid"` は `urn:uuid:` の頭を許し、Postgres の uuid がそれを拒んで 500 になる。
 * route を 1 つずつ試すと、後から足した route が漏れる。そこで、`server.ts` が登録する route の module を
 * みな（`registerScopeGate` は route でなく hook なので除く）登録して
 * `onRoute` で schema を集め、(1) どの schema にも `format: "uuid"` が無いこと、(2) `UUID` の欄はみな
 * `urn:uuid:` を 400 で断り、ふつうの uuid は検証を通すこと、を確かめる。
 *
 * deps は張りぼて。何を引いても同じ張りぼてを返し、呼ぶと投げる（検証を通った証拠になる）。
 * 検証は handler より前なので、400 の入力では一度も呼ばれない。
 */
const TOUCHED = "deps を使った（検証を通過した証拠）";
const dummy: unknown = new Proxy(() => undefined, {
  get: (_target, key) => (key === "then" ? undefined : dummy),
  apply: () => {
    throw new Error(TOUCHED);
  },
});
const deps = dummy as never;

const GOOD = "d272d256-e528-4581-bb4e-8d9477d78196";
const URN = `urn:uuid:${GOOD}`;

interface Schema {
  type?: string;
  format?: string;
  pattern?: string;
  enum?: readonly string[];
  properties?: Record<string, Schema>;
  items?: Schema;
}

/** schema の中の `format: "uuid"` の居場所を、みな挙げる */
const uuidFormats = (schema: unknown, at: string): string[] => {
  if (schema === null || typeof schema !== "object") return [];
  const here = (schema as Schema).format === "uuid" ? [at] : [];
  return [
    ...here,
    ...Object.entries(schema).flatMap(([key, value]) => uuidFormats(value, `${at}.${key}`)),
  ];
};

/** 欄の schema に合う値。`UUID` の欄はふつうの uuid、ほかは形に合う物 */
const valid = (schema: Schema): string => {
  if (schema.enum !== undefined) return String(schema.enum[0]);
  if (schema.pattern === UUID) return GOOD;
  if (schema.pattern === "^[0-9]{1,18}$") return "1";
  if (schema.pattern?.startsWith("^[1-9]") === true) return "1";
  if (schema.format === "date-time") return "2026-12-25T00:00:00.000Z";
  return "a";
};

/** 張りぼての deps で登録する route の module。`registerPicker` は下で別に */
const WITH_DEPS: Record<string, (app: FastifyInstance, deps: never) => void> = {
  registerRoutes,
  registerCrawlRoutes,
  registerScheduleRoutes,
  registerReplayBundleRoutes,
  registerSearchRoutes,
  registerTraceRoutes,
  registerChangeRoutes,
  registerFidelityRoutes,
  registerHistoryRoutes,
  registerMeRoute,
  registerScriptsRoute,
  registerRobotsExemptionsRoute,
  registerSinkRoutes,
};

interface Field {
  route: RouteOptions;
  where: "params" | "querystring";
  name: string;
}

describe("uuid の欄", () => {
  let app: FastifyInstance;
  const routes: RouteOptions[] = [];

  beforeAll(async () => {
    process.env["CAPTURE_LEDGER_DEV_IDENTITY"] = "1";
    app = Fastify({ logger: false });
    app.addHook("onRoute", (route) => {
      // GET に添えて作られる HEAD は、同じ schema で本文を返さないので外す
      if (route.method !== "HEAD") routes.push(route);
    });
    registerLowercaseUuids(app);
    // 小文字にそろえた後の値を覗く。hook は足した順に走るので、そろえる hook の後ろ。
    // 検証より前に答えるので、本文の要る route でも本文の誤りで 400 にならない
    app.addHook("preValidation", async (request, reply) => {
      if (request.headers["x-probe"] === undefined) return;
      await reply
        .code(299)
        .send({ params: request.params, query: request.query, body: request.body ?? null });
    });
    for (const register of Object.values(WITH_DEPS)) register(app, deps);
    // 名乗りの画面は登録の時に画面を組むので、張りぼてでなく形の合う値を渡す
    registerPicker(app, {
      replaywebPlayerOrigin: "http://127.0.0.1:8899",
      identity: { mode: "header" },
      listen: { host: "127.0.0.1", port: 7070 },
    });
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
    delete process.env["CAPTURE_LEDGER_DEV_IDENTITY"];
  });

  const uuidFields = (): Field[] =>
    routes.flatMap((route) =>
      (["params", "querystring"] as const).flatMap((where) => {
        const schema = (route.schema?.[where] ?? {}) as Schema;
        return Object.entries(schema.properties ?? {})
          .filter(([, field]) => field.pattern === UUID)
          .map(([name]) => ({ route, where, name }));
      }),
    );

  /** 欄に `value` を入れ、ほかの欄（path と、要る query）は形に合う値で埋めた要求 */
  const request = ({ route, where, name }: Field, value: string, probe = false) => {
    const params = (route.schema?.params ?? {}) as Schema;
    const url = route.url.replace(/:([A-Za-z]+)/g, (_, key: string) =>
      where === "params" && key === name
        ? encodeURIComponent(value)
        : valid(params.properties?.[key] ?? {}),
    );
    const qs = (route.schema?.querystring ?? {}) as Schema & {
      required?: string[];
      dependencies?: Record<string, string[]>;
    };
    // 要る欄と、この欄が在る時に要る欄（`dependencies`。`/api/archives` の `beforeId` には `before`）を埋める
    const needed = [
      ...(qs.required ?? []),
      ...(where === "querystring" ? (qs.dependencies?.[name] ?? []) : []),
    ];
    const query = new URLSearchParams(
      needed.map((key) => [key, valid(qs.properties?.[key] ?? {})]),
    );
    if (where === "querystring") query.set(name, value);
    const method = [route.method].flat()[0] as "GET";
    return app.inject({
      method,
      url: query.size === 0 ? url : `${url}?${query.toString()}`,
      headers: { "x-capture-ledger-subject": "alice", ...(probe && { "x-probe": "1" }) },
    });
  };

  // module の一覧を手で書くと、新しい module を足した時に漏れる。server.ts の登録と突き合わせる。
  // 数えるのは `register…(app` の形の呼びだけ。server.ts の登録はみなこの形で、別の形（plugin・
  // 変数に入れた関数など）で登録する module を足したら、ここも合わせて直す
  const server = readFileSync(new URL("../src/api/server.ts", import.meta.url), "utf8");
  const HOOKS = ["registerScopeGate", "registerLowercaseUuids"]; // route でなく hook

  it("server.ts が登録する route の module を、みな登録している", () => {
    const inServer = new Set(server.match(/\bregister\w+(?=\(app\b)/g));
    for (const hook of HOOKS) inServer.delete(hook);
    expect([...inServer].sort()).toEqual([...Object.keys(WITH_DEPS), "registerPicker"].sort());
  });

  it("server.ts は、uuid を小文字にそろえる hook を、どの route の module より先に掛ける", () => {
    const calls = [...server.matchAll(/\bregister\w+(?=\(app\b)/g)];
    const hook = calls.find((call) => call[0] === "registerLowercaseUuids");
    const firstRoute = calls.find((call) => !HOOKS.includes(call[0]));
    expect(hook).toBeDefined();
    expect(firstRoute).toBeDefined();
    expect(hook?.index).toBeLessThan(firstRoute?.index ?? -1);
  });

  it("どの route の schema にも format: uuid が無い", () => {
    expect(routes.length).toBeGreaterThan(20);
    const found = routes.flatMap((route) =>
      uuidFormats(route.schema ?? {}, `${[route.method].flat().join(",")} ${route.url}`),
    );
    expect(found).toEqual([]);
  });

  it("UUID の欄を持つ route を集められている", () => {
    const names = uuidFields().map(({ route, where, name }) => `${route.url} ${where}.${name}`);
    // 漏れずに集められているかの目安。route を足せば増え、減らせば減る
    expect(names).toContain("/api/crawls/:id params.id");
    expect(names).toContain("/api/archives/:id/url params.id");
    expect(names).toContain("/api/schedules/:id params.id");
    expect(names).toContain("/api/archives/:id/changes querystring.since");
    expect(names).toContain("/api/search querystring.crawlId");
    expect(names.length).toBeGreaterThan(25);
  });

  it("urn:uuid: の頭の付いた uuid は、どの欄でも 400", async () => {
    for (const field of uuidFields()) {
      const res = await request(field, URN);
      const at = `${[field.route.method].flat().join(",")} ${field.route.url} ${field.where}.${field.name}`;
      expect(res.statusCode, at).toBe(400);
      expect(res.json<{ message: string }>().message, at).toContain(`${field.where}/${field.name}`);
    }
  });

  // 本文を要る route は、本文が無いので別の訳で 400 になる。見るのは「この欄で断られない」こと
  it("ふつうの uuid は、どの欄でも断られない", async () => {
    for (const field of uuidFields()) {
      const res = await request(field, GOOD);
      const at = `${[field.route.method].flat().join(",")} ${field.route.url} ${field.where}.${field.name}`;
      if (res.statusCode !== 400) continue;
      expect(res.json<{ message: string }>().message, at).not.toContain(
        `${field.where}/${field.name}`,
      );
    }
  });

  // OpenFGA の object の名と保管庫の鍵は大文字小文字を分ける。Postgres が返す小文字にそろえる
  it("大文字の uuid は、どの欄でも小文字になって handler に届く", async () => {
    const upper = GOOD.toUpperCase();
    for (const field of uuidFields()) {
      const res = await request(field, upper, true);
      const at = `${[field.route.method].flat().join(",")} ${field.route.url} ${field.where}.${field.name}`;
      expect(res.statusCode, at).toBe(299);
      const seen = res.json<{ params: Record<string, string>; query: Record<string, string> }>();
      const values = field.where === "params" ? seen.params : seen.query;
      expect(values[field.name], at).toBe(GOOD);
    }
  });

  it("本文の uuid の欄も小文字にそろえる", async () => {
    const res = await app.inject({
      method: "POST",
      url: `/api/archives/${GOOD.toUpperCase()}/changes/summary`,
      headers: { "x-capture-ledger-subject": "alice", "x-probe": "1" },
      payload: { since: GOOD.toUpperCase() },
    });
    expect(res.statusCode).toBe(299);
    expect(res.json()).toMatchObject({ params: { id: GOOD }, body: { since: GOOD } });
  });

  it("uuid の形で受けない欄は、大文字のまま", async () => {
    const named = await app.inject({
      method: "GET",
      url: "/api/capture-scripts/ABC/versions",
      headers: { "x-capture-ledger-subject": "alice", "x-probe": "1" },
    });
    expect(named.json()).toMatchObject({ params: { id: "ABC" } });
  });
});
