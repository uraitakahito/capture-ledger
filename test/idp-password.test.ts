import { describe, it, expect, vi } from "vitest";

import { passwordToSet } from "../src/tools/idp.js";

/**
 * 手元の Floci の利用者に置くパスワード（CAPTURE-604）。プールを作り直して利用者を作り直したときも、
 * 引き渡しファイルの前のパスワードを使い続ける —— 人はブラウザに覚えさせてサインインするので。
 */
describe("passwordToSet", () => {
  it("作り直した利用者でも、前のパスワードがあれば make を呼ばずにそれを返す", () => {
    const make = vi.fn(() => "made");
    expect(passwordToSet("kept", make)).toBe("kept");
    expect(make).not.toHaveBeenCalled();
  });

  it("前のパスワードが無いときだけ make で決める", () => {
    const make = vi.fn(() => "made");
    expect(passwordToSet(undefined, make)).toBe("made");
    expect(make).toHaveBeenCalledTimes(1);
  });
});
