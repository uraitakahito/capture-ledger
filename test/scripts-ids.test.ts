import { describe, expect, it } from "vitest";
import { SCRIPT_ID_MAX, catalogIdRefusal, isInlineId } from "../src/scripts/store.js";

/**
 * 登録済みの capture script の id と、このクロール専用の script の id の境目。`inline-` は後者（`POST /api/crawls` の
 * `scripts[].inline`）に取ってあり、登録しない —— アーカイブの id だけで、登録済みの capture script か
 * そのクロール専用の物かを分けるため。DB の CHECK (`019`) が最後の守りで、ここは CLI が先に言う文。
 */
describe("登録済みの capture script の id から inline- を空ける", () => {
  it("inline- で始まる id は、このクロール専用の script の id と読む", () => {
    expect(isInlineId("inline-close-banner")).toBe(true);
    expect(isInlineId("autoscroll")).toBe(false);
    // 頭だけを見る。途中に在るのは登録済みの capture script の id として構わない
    expect(isInlineId("not-inline-x")).toBe(false);
  });

  it("登録済みの capture script の id として、inline- で始まる物を断り、文で id を名指す", () => {
    expect(catalogIdRefusal("autoscroll")).toBeUndefined();
    expect(catalogIdRefusal("inline-x")).toBe(
      "inline-x: inline- で始まる id は、このクロール専用の script に取ってある",
    );
  });
});

describe("登録済みの capture script の id の形は、ts-compile-service の ScriptId と同じ（CAPTURE-611）", () => {
  it("英小文字で始まる英小文字・数字・- の 64 字までを通す", () => {
    for (const id of [
      "autoscroll",
      "egov-law-search",
      "a",
      "a1-b2",
      `a${"b".repeat(SCRIPT_ID_MAX - 1)}`,
    ]) {
      expect(catalogIdRefusal(id), id).toBeUndefined();
    }
  });

  it("形の外は、読める文で id を名指して断る", () => {
    for (const id of [
      "日本語",
      "Autoscroll",
      "auto_scroll",
      "auto.scroll",
      "auto scroll",
      " autoscroll",
      "1-autoscroll",
      "-autoscroll",
      "",
      `a${"b".repeat(SCRIPT_ID_MAX)}`,
    ]) {
      expect(catalogIdRefusal(id), id).toBe(
        `${id}: capture script の id は、英小文字で始まる英小文字・数字・- の 64 字まで (ts-compile-service の ScriptId と同じ)`,
      );
    }
  });
});
