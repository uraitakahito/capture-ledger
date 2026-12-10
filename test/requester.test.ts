import { describe, it, expect } from "vitest";
import {
  CONFLICTING_SESSION_NAME,
  declaredSessionNameOf,
  INVALID_SESSION_NAME,
  requesterOf,
  sessionNameOf,
} from "../src/crawl/requester.js";

/**
 * クロールを頼んだ者を、名乗りと見出しから組む (CAPTURE-450)。行に残すのは主体の ID と、表示のための
 * 名前・app client・申告の名前。申告の名前は呼び手が自分で書くので、字の形だけを見る。
 */
describe("sessionNameOf", () => {
  it("見出しが無ければ undefined (申告なし)", () => {
    expect(sessionNameOf(undefined)).toBeUndefined();
  });

  it.each(["capture-450-swe.1", "a", "Name_1", "x".repeat(64)])("%j は受ける", (value) => {
    expect(sessionNameOf(value)).toBe(value);
  });

  // null は「在るが形が違う」。route はこれを 400 にする (黙って落とすと、申告したつもりのセッションが気づけない)。
  // 道具が「セッションの名前が分からなければ空」で見出しをいつも送っても、クロールは始まる。
  it.each(["", " ", "\t"])("空の見出し %j は、無いのと同じ (申告なし)", (value) => {
    expect(sessionNameOf(value)).toBeUndefined();
  });

  it("前後の空白は落として読む", () => {
    expect(sessionNameOf(" name-1 ")).toBe("name-1");
  });

  it.each(["a b", ".hidden", "-x", "名前", "a/b", "x".repeat(65)])("%j は null", (value) => {
    expect(sessionNameOf(value)).toBeNull();
  });

  it("見出しが 2 つ在れば null", () => {
    expect(sessionNameOf(["a", "b"])).toBeNull();
  });
});

describe("declaredSessionNameOf (新しい見出しと古い見出し)", () => {
  it("どちらも無ければ申告なし", () => {
    expect(declaredSessionNameOf(undefined, undefined)).toEqual({ name: undefined });
  });

  it("新しい見出しだけ・古い見出しだけでも読む", () => {
    expect(declaredSessionNameOf("swe.1", undefined)).toEqual({ name: "swe.1" });
    expect(declaredSessionNameOf(undefined, "swe.1")).toEqual({ name: "swe.1" });
  });

  it("同じ名なら 1 つ (空白はそれぞれ落としてから比べる)", () => {
    expect(declaredSessionNameOf("swe.1", " swe.1 ")).toEqual({ name: "swe.1" });
  });

  // 生の値で比べると、片方が空の時に 400 になる。それぞれ読んでから比べる
  it("片方が空なら、もう片方の名", () => {
    expect(declaredSessionNameOf("", "swe.1")).toEqual({ name: "swe.1" });
    expect(declaredSessionNameOf("swe.1", "")).toEqual({ name: "swe.1" });
  });

  it("違う名なら、違うと言う 400", () => {
    expect(declaredSessionNameOf("swe.1", "swe.2")).toEqual({ error: CONFLICTING_SESSION_NAME });
  });

  it("どちらかの形が違えば、形の 400", () => {
    expect(declaredSessionNameOf("a b", "swe.1")).toEqual({ error: INVALID_SESSION_NAME });
    expect(declaredSessionNameOf("swe.1", "a b")).toEqual({ error: INVALID_SESSION_NAME });
    expect(declaredSessionNameOf(["a", "b"], undefined)).toEqual({ error: INVALID_SESSION_NAME });
  });
});

describe("requesterOf", () => {
  it("組織は 1 つ目、主体は subject", () => {
    expect(requesterOf({ subject: "alice", organizations: ["acme", "contoso"] })).toEqual({
      orgId: "acme",
      subject: "alice",
    });
  });

  it("組織が無ければ空文字 (今までどおり)", () => {
    expect(requesterOf({ subject: "alice", organizations: [] })).toEqual({
      orgId: "",
      subject: "alice",
    });
  });

  it("名前・app client・申告の名前を、在る物だけ足す", () => {
    expect(
      requesterOf(
        { subject: "ai-id", organizations: ["acme"], name: "ai", client: "ai", machine: true },
        "capture-450-swe.1",
      ),
    ).toEqual({
      orgId: "acme",
      subject: "ai-id",
      name: "ai",
      client: "ai",
      sessionName: "capture-450-swe.1",
    });
  });
});
