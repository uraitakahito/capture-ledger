import { describe, it, expect } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import { ConsistencyPreference } from "@openfga/sdk";
import { registerMeRoute, type MeRouteDeps } from "../src/api/me.js";
import {
  unconfiguredAuthzdesk,
  type Authzdesk,
  type AuthzBatch,
  type AuthzQuestion,
} from "../src/authz/authzdesk.js";

/**
 * `GET /api/me` の検査。
 *
 * **認可そのものを見ているのではない** —— fga は言われた答えを返しているだけ。見るのは、
 * クロールのエンドポイントと**同じ問い** (`can_submit`・強い一貫性) を訊いていること、そして
 * 許可が無くても 404 にせず、`canSubmit: false` として答えること。
 *
 * robots.txt の例外の権限 (`robotsExemptions`) も同じ: authzdesk は言われた答えを返す代役で、見るのは
 * 例外のエンドポイントと同じ問い (`can_view`・`can_edit` を組織の区分に) と、authzdesk の区分の画面を開けるかの問い
 * (`can_manage`。CAPTURE-522) を 1 度の一括で訊くことと、
 * 判定できなかった時に「権限が無い」と言わずにそう言うこと。
 */
const TOUCHED = "fga に訊いた";
const untouchable = new Proxy(
  {},
  {
    get: () => {
      throw new Error(TOUCHED);
    },
  },
);

interface CheckCall {
  body: { user: string; relation: string; object: string };
  options: { consistency?: ConsistencyPreference };
}

const fgaAnswering = (allowed: boolean) => {
  const calls: CheckCall[] = [];
  const fga = {
    check: (body: CheckCall["body"], options: CheckCall["options"]) => {
      calls.push({ body, options });
      return Promise.resolve({ allowed });
    },
  };
  return { fga, calls };
};

/** 訊かれた一括の問いを残す authzdesk の代役。`answer` は一括の答え (関数なら問いから作る)。 */
const deskAnswering = (answer: AuthzBatch | ((questions: AuthzQuestion[]) => AuthzBatch)) => {
  const asked: AuthzQuestion[][] = [];
  const authzdesk: Authzdesk = {
    check: () => Promise.reject(new Error("/api/me は一括で訊く")),
    checkBatch: (questions) => {
      asked.push([...questions]);
      return Promise.resolve(typeof answer === "function" ? answer([...questions]) : answer);
    },
  };
  return { authzdesk, asked };
};

/** みな許さない authzdesk。既定の代役。 */
const denyAll = () =>
  deskAnswering((questions) => ({
    state: "ok",
    items: questions.map(() => ({ kind: "denied" })),
  })).authzdesk;

const buildApp = async (deps: MeRouteDeps): Promise<FastifyInstance> => {
  const app = Fastify({ logger: false });
  registerMeRoute(app, deps);
  await app.ready();
  return app;
};

const me = async (deps: MeRouteDeps) => {
  const app = await buildApp(deps);
  const res = await app.inject({ method: "GET", url: "/api/me" });
  await app.close();
  return res;
};

describe("GET /api/me", () => {
  it("身元が解けなければ 401 で、OpenFGA には訊かない", async () => {
    const res = await me({
      fga: untouchable as unknown as MeRouteDeps["fga"],
      authzdesk: untouchable as unknown as Authzdesk,
      resolveIdentity: () => Promise.resolve(undefined),
    });
    expect(res.statusCode).toBe(401);
  });

  it("名前と組織と、クロールを始められるかを返す", async () => {
    const { fga } = fgaAnswering(true);
    const res = await me({
      fga: fga as unknown as MeRouteDeps["fga"],
      authzdesk: denyAll(),
      resolveIdentity: () => Promise.resolve({ subject: "windmill", organizations: ["acme"] }),
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      subject: "windmill",
      organizations: ["acme"],
      canSubmit: true,
      name: null,
      client: null,
      machine: false,
      robotsExemptions: {
        state: "ok",
        organizations: {
          acme: {
            view: false,
            edit: false,
            manage: false,
            area: "webcapture/acme/robots-exemptions",
          },
        },
      },
    });
  });

  // クロールの行に残るのと同じ物を、呼び手が自分で確かめられる (CAPTURE-450)。
  it("名前・app client・機械かを返す", async () => {
    const { fga } = fgaAnswering(true);
    const res = await me({
      fga: fga as unknown as MeRouteDeps["fga"],
      authzdesk: denyAll(),
      resolveIdentity: () =>
        Promise.resolve({
          subject: "ai-id",
          organizations: ["acme"],
          name: "ai",
          client: "ai",
          machine: true,
        }),
    });
    expect(res.json()).toMatchObject({ name: "ai", client: "ai", machine: true });
  });

  it("クロールのエンドポイントと同じ問いを訊く（can_submit・強い一貫性）", async () => {
    const { fga, calls } = fgaAnswering(true);
    await me({
      fga: fga as unknown as MeRouteDeps["fga"],
      authzdesk: denyAll(),
      resolveIdentity: () => Promise.resolve({ subject: "windmill", organizations: ["acme"] }),
    });
    expect(calls).toEqual([
      {
        body: { user: "user:windmill", relation: "can_submit", object: "organization:acme" },
        options: { consistency: ConsistencyPreference.HigherConsistency },
      },
    ]);
  });

  it("許可が無くても 404 にせず、canSubmit: false と答える", async () => {
    const { fga } = fgaAnswering(false);
    const res = await me({
      fga: fga as unknown as MeRouteDeps["fga"],
      authzdesk: denyAll(),
      resolveIdentity: () => Promise.resolve({ subject: "windmill", organizations: ["acme"] }),
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      subject: "windmill",
      organizations: ["acme"],
      canSubmit: false,
    });
  });

  it("組織を持たない呼び出し元は、OpenFGA に訊かずに canSubmit: false", async () => {
    const res = await me({
      fga: untouchable as unknown as MeRouteDeps["fga"],
      authzdesk: untouchable as unknown as Authzdesk,
      resolveIdentity: () => Promise.resolve({ subject: "windmill", organizations: [] }),
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      subject: "windmill",
      organizations: [],
      canSubmit: false,
      // 訊く組織が無いので authzdesk にも訊かない
      robotsExemptions: { state: "ok", organizations: {} },
    });
  });
});

describe("GET /api/me の robotsExemptions (authzdesk)", () => {
  const alice = { subject: "alice-sub", organizations: ["acme", "contoso"] };
  const { fga } = fgaAnswering(true);
  const asMe = (authzdesk: Authzdesk) =>
    me({
      fga: fga as unknown as MeRouteDeps["fga"],
      authzdesk,
      resolveIdentity: () => Promise.resolve(alice),
    });

  it("組織ごとの閲覧と編集と管理を、1 度の一括で訊いて返し、区分の名を添える", async () => {
    const { authzdesk, asked } = deskAnswering((questions) => ({
      state: "ok",
      items: questions.map((question) => ({
        // acme は閲覧も編集も管理も、contoso は閲覧だけ
        kind:
          question.area.includes("/acme/") || question.relation === "can_view"
            ? "allowed"
            : "denied",
      })),
    }));
    const res = await asMe(authzdesk);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      robotsExemptions: {
        state: "ok",
        organizations: {
          acme: { view: true, edit: true, manage: true, area: "webcapture/acme/robots-exemptions" },
          contoso: {
            view: true,
            edit: false,
            manage: false,
            area: "webcapture/contoso/robots-exemptions",
          },
        },
      },
    });
    expect(asked).toEqual([
      ["acme", "contoso"].flatMap((org) =>
        (["can_view", "can_edit", "can_manage"] as const).map((relation) => ({
          subject: "user:idp/alice-sub",
          relation,
          area: `webcapture/${org}/robots-exemptions`,
        })),
      ),
    ]);
  });

  it.each([["unavailable"], ["overloaded"]] as const)(
    "判定できなければ、権限が無いとは言わず state: %s と答える (200 のまま)",
    async (state) => {
      const res = await asMe(deskAnswering({ state }).authzdesk);
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ canSubmit: true, robotsExemptions: { state } });
      expect(res.json()).not.toHaveProperty("robotsExemptions.organizations");
    },
  );

  it("どれか 1 つの項目でも判定できなければ、state: unavailable", async () => {
    const { authzdesk } = deskAnswering((questions) => ({
      state: "ok",
      items: questions.map((_, index) =>
        index === 3 ? { kind: "error", code: "errors.unavailable" } : { kind: "allowed" },
      ),
    }));
    const res = await asMe(authzdesk);
    expect(res.json()).toMatchObject({ robotsExemptions: { state: "unavailable" } });
  });

  it("管理だけを許された組織は manage: true (閲覧と編集とは別に読む)", async () => {
    const { authzdesk } = deskAnswering((questions) => ({
      state: "ok",
      items: questions.map((question) => ({
        kind: question.relation === "can_manage" ? "allowed" : "denied",
      })),
    }));
    const res = await asMe(authzdesk);
    expect(res.json()).toMatchObject({
      robotsExemptions: {
        state: "ok",
        organizations: {
          acme: { view: false, edit: false, manage: true },
          contoso: { view: false, edit: false, manage: true },
        },
      },
    });
  });

  it("機械の主体は authzdesk に訊かず、どの組織も view・edit・manage とも false (区分の名は添える)", async () => {
    const res = await me({
      fga: fga as unknown as MeRouteDeps["fga"],
      authzdesk: untouchable as unknown as Authzdesk,
      resolveIdentity: () =>
        Promise.resolve({
          subject: "client-id",
          organizations: ["acme", "contoso"],
          machine: true,
        }),
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      robotsExemptions: {
        state: "ok",
        organizations: {
          acme: {
            view: false,
            edit: false,
            manage: false,
            area: "webcapture/acme/robots-exemptions",
          },
          contoso: {
            view: false,
            edit: false,
            manage: false,
            area: "webcapture/contoso/robots-exemptions",
          },
        },
      },
    });
  });

  it("authzdesk の設定が無ければ state: unconfigured", async () => {
    const res = await asMe(unconfiguredAuthzdesk);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ robotsExemptions: { state: "unconfigured" } });
  });
});
