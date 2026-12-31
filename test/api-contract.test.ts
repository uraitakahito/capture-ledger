import { readFileSync } from "node:fs";
import Fastify from "fastify";
import { Ajv2020 } from "ajv/dist/2020.js";
import { expect, it } from "vitest";
import { registerRoutes } from "../src/api/routes.js";
import { registerMeRoute } from "../src/api/me.js";
import { registerCrawlRoutes } from "../src/api/crawls.js";
import { registerScheduleRoutes } from "../src/api/schedules.js";
import { registerTraceRoutes } from "../src/api/trace.js";
import { registerReplayBundleRoutes } from "../src/api/replay-bundle.js";
import { registerChangeRoutes } from "../src/api/changes.js";
import { registerFidelityRoutes } from "../src/api/fidelity.js";
import { registerHistoryRoutes } from "../src/api/history.js";
import { registerRobotsExemptionsRoute } from "../src/api/robots-exemptions.js";
import { registerScriptsRoute } from "../src/api/scripts.js";
import { registerSearchRoutes } from "../src/api/search.js";
import { registerSinkRoutes } from "../src/api/sink.js";

interface Operation {
  responses: Record<string, { content: Record<string, { schema: object }> }>;
}
const spec = JSON.parse(readFileSync("generated/openapi.json", "utf8")) as {
  paths: Record<string, Record<string, Operation>>;
  components: { schemas: Record<string, object> };
};

it("条件付きの経路も含めて Fastify と OpenAPI の操作が一致する", async () => {
  const app = Fastify();
  const routes: string[] = [];
  app.addHook("onRoute", ({ method, url }) => {
    if (method !== "HEAD") routes.push(String(method) + " " + url.replace(/:(\w+)/g, "{$1}"));
  });
  const register = [
    registerRoutes,
    registerMeRoute,
    registerCrawlRoutes,
    registerScheduleRoutes,
    registerTraceRoutes,
    registerReplayBundleRoutes,
    registerChangeRoutes,
    registerFidelityRoutes,
    registerHistoryRoutes,
    registerRobotsExemptionsRoute,
    registerScriptsRoute,
    registerSearchRoutes,
    registerSinkRoutes,
  ];
  // 新しい登録関数をテストに加え忘れても検出する。
  const calls = readFileSync("src/api/server.ts", "utf8").match(/\bregister\w*Routes?(?=\(app\b)/g);
  expect(register.map((fn) => fn.name).sort()).toEqual(calls?.sort());
  // 全機能を有効にして登録だけを行う。外部サービスには接続しない。
  const deps = { levels: {}, claude: {}, derivations: {}, tsCompile: {} };
  try {
    for (const fn of register) fn(app, deps as never);
    await app.ready();
    const documented = Object.entries(spec.paths).flatMap(([url, methods]) =>
      Object.keys(methods).map((method) => method.toUpperCase() + " " + url),
    );
    expect(routes.sort()).toEqual(documented.sort());
  } finally {
    await app.close();
  }
});

it("稼働確認、未認証の応答、利用者の null を実際の JSON で検証する", async () => {
  const ajv = new Ajv2020({ strict: false, validateFormats: false });
  const app = Fastify();
  let signedIn = false;
  const deps = {
    resolveIdentity: () =>
      Promise.resolve(signedIn ? { subject: "alice", organizations: [] } : undefined),
    fga: { check: () => Promise.resolve({ allowed: false }) },
  };
  registerRoutes(app, deps as unknown as Parameters<typeof registerRoutes>[1]);
  registerMeRoute(app, deps as unknown as Parameters<typeof registerMeRoute>[1]);
  try {
    for (const [url, status] of [
      ["/healthz", 200],
      ["/api/me", 401],
      ["/api/me", 200],
    ] as const) {
      signedIn = url === "/api/me" && status === 200;
      const response = await app.inject({ method: "GET", url });
      expect(response.statusCode).toBe(status);
      const schema =
        spec.paths[url]!["get"]!.responses[status]!.content["application/json"]!.schema;
      const validate = ajv.compile({ ...schema, components: spec.components });
      expect(validate(response.json()), ajv.errorsText(validate.errors)).toBe(true);
    }
  } finally {
    await app.close();
  }
});
