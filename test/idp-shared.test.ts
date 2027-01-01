import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  clientNameOf,
  findPool,
  listAll,
  passwordSource,
  pickClient,
  readPasswordFile,
  requireGroup,
  subOf,
} from "../src/tools/idp.js";

/**
 * 共有の IdP（CAPTURE-618）の道具の共通部分。プール・人・群は共通の DevOps が作るので、道具は探して読むだけで、
 * 無ければ作らずに止まる。Floci の管理の API は、x-amz-target の名で答えを返す偽の fetch で置き換える。
 */
type Answer = Record<string, unknown> | { status: number; body: Record<string, unknown> };
const calls: { action: string; body: Record<string, unknown> }[] = [];
const stubIdp = (answer: (action: string, body: Record<string, unknown>) => Answer) => {
  vi.stubGlobal(
    "fetch",
    vi.fn((_url: string, init: { headers: Record<string, string>; body: string }) => {
      const action = init.headers["x-amz-target"]?.split(".")[1] ?? "";
      const body = JSON.parse(init.body) as Record<string, unknown>;
      calls.push({ action, body });
      const got = answer(action, body);
      const { status, body: json } =
        "status" in got && typeof got.status === "number"
          ? (got as { status: number; body: Record<string, unknown> })
          : { status: 200, body: got };
      return Promise.resolve(new Response(JSON.stringify(json), { status }));
    }),
  );
};

beforeEach(() => {
  calls.length = 0;
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("listAll", () => {
  it("NextToken を終わりまで追い、全てのページを集める", async () => {
    stubIdp((_action, body) =>
      body["NextToken"] === undefined
        ? { UserPools: [{ Id: "p1", Name: "a" }], NextToken: "t2" }
        : { UserPools: [{ Id: "p2", Name: "b" }] },
    );
    const pools = await listAll<{ Id: string }>("ListUserPools", {}, "UserPools");
    expect(pools.map((pool) => pool.Id)).toEqual(["p1", "p2"]);
    expect(calls.map((call) => call.body["NextToken"])).toEqual([undefined, "t2"]);
    expect(calls[0]?.body["MaxResults"]).toBe(60);
  });
});

describe("findPool", () => {
  it("名が shared-dev のプールの ID を返す（ほかの製品のプールがあっても取り違えない）", async () => {
    stubIdp(() => ({
      UserPools: [
        { Id: "us-east-1_other", Name: "capture-ledger-test-1" },
        { Id: "us-east-1_shared", Name: "shared-dev" },
      ],
    }));
    await expect(findPool()).resolves.toBe("us-east-1_shared");
  });

  it("プールが無ければ作らずに止まり、共通の DevOps に頼む字を出す", async () => {
    stubIdp(() => ({ UserPools: [{ Id: "us-east-1_other", Name: "capture-ledger-dev" }] }));
    await expect(findPool()).rejects.toThrow(/shared-dev が無い.*roster ask devops/);
    expect(calls.map((call) => call.action)).not.toContain("CreateUserPool");
  });

  it("同じ名のプールが 2 つあれば止まる", async () => {
    stubIdp(() => ({
      UserPools: [
        { Id: "a", Name: "shared-dev" },
        { Id: "b", Name: "shared-dev" },
      ],
    }));
    await expect(findPool()).rejects.toThrow(/2 つある/);
  });
});

describe("subOf", () => {
  it("利用者の sub を返す", async () => {
    stubIdp(() => ({ UserAttributes: [{ Name: "sub", Value: "s-1" }] }));
    await expect(subOf("pool", "alice")).resolves.toBe("s-1");
  });

  it("居なければ作らずに止まり、共通の DevOps に頼む字を出す", async () => {
    stubIdp(() => ({ status: 400, body: { __type: "UserNotFoundException", message: "nope" } }));
    await expect(subOf("pool", "alice")).rejects.toThrow(
      /利用者 alice が居ない.*roster ask devops/,
    );
    expect(calls.map((call) => call.action)).toEqual(["AdminGetUser"]);
  });
});

describe("requireGroup", () => {
  it("群は AdminListGroupsForUser（ページの大きさは Limit）で見て、居れば通る", async () => {
    stubIdp(() => ({ Groups: [{ GroupName: "acme" }] }));
    await expect(requireGroup("pool", "alice", "acme")).resolves.toBeUndefined();
    expect(calls[0]?.action).toBe("AdminListGroupsForUser");
    expect(calls[0]?.body["Limit"]).toBe(60);
    expect(calls[0]?.body["MaxResults"]).toBeUndefined();
  });

  it("群に居なければ、入れずに止まる", async () => {
    stubIdp(() => ({ Groups: [{ GroupName: "contoso" }] }));
    await expect(requireGroup("pool", "alice", "acme")).rejects.toThrow(/群 acme に居ない/);
    expect(calls.map((call) => call.action)).not.toContain("AdminAddUserToGroup");
  });
});

describe("readPasswordFile", () => {
  let dir = "";
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "idp-password-"));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("終わりの改行を 1 つだけ落とす（ブラウザが覚えた字と合わせる）", () => {
    writeFileSync(join(dir, "a"), "Dev-abc9a!\n");
    writeFileSync(join(dir, "b"), "Dev-abc9a!\r\n");
    writeFileSync(join(dir, "c"), "Dev-abc9a!");
    expect(readPasswordFile(join(dir, "a"))).toBe("Dev-abc9a!");
    expect(readPasswordFile(join(dir, "b"))).toBe("Dev-abc9a!");
    expect(readPasswordFile(join(dir, "c"))).toBe("Dev-abc9a!");
  });

  it("file が無ければ undefined", () => {
    expect(readPasswordFile(join(dir, "none"))).toBeUndefined();
  });
});

describe("pickClient", () => {
  const clients = [
    { ClientId: "c1", ClientName: "workbench" },
    { ClientId: "c2", ClientName: "authzdesk-ui" },
    { ClientId: "c3", ClientName: "capture-ledger-workbench" },
  ];

  it("頭 capture-ledger- の付いた名だけを選び、ほかの製品の client を取り違えない", () => {
    expect(clientNameOf("workbench")).toBe("capture-ledger-workbench");
    expect(pickClient(clients, clientNameOf("workbench"))?.ClientId).toBe("c3");
  });

  it("無ければ undefined（作るのは呼び手）", () => {
    expect(pickClient(clients, clientNameOf("deck"))).toBeUndefined();
  });

  it("同じ名が 2 つあれば止まる", () => {
    const twice = [...clients, { ClientId: "c4", ClientName: "capture-ledger-workbench" }];
    expect(() => pickClient(twice, clientNameOf("workbench"))).toThrow(/2 つある/);
  });
});

describe("passwordSource", () => {
  it("人の利用者は file から読み、置き直さない", () => {
    expect(passwordSource("alice", "alice")).toBe("file");
  });

  it("決まった試験の利用者だけ置き直す", () => {
    expect(passwordSource("capture-scheduler-e2e", "alice")).toBe("reset");
    expect(passwordSource("capture-scheduler-exemptions-check", "alice")).toBe("reset");
  });

  it("人でも試験の利用者でもない名は断る（頭が capture- でも、一覧に無ければ断る）", () => {
    expect(passwordSource("bob", "alice")).toBe("refuse");
    expect(passwordSource("capture-fidelity-e2e", "alice")).toBe("refuse");
    expect(passwordSource("alice", undefined)).toBe("refuse");
  });
});
