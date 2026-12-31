/** 再生の確かめの設定 (`src/config/fidelity.ts`)。**4 つで 1 組** —— 一部だけ・形の違う値は起動で止める。 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { fidelityFromEnv } from "../src/config/fidelity.js";

/** 作り物。capture-fidelity が受ける最も短い長さ (32 字)。 */
const hidden = "test-only.".padEnd(32, "x");
const FOUR = {
  CAPTURE_LEDGER_FIDELITY_URL: "http://127.0.0.1:18500",
  CAPTURE_LEDGER_FIDELITY_TOKEN: hidden,
  CAPTURE_LEDGER_FIDELITY_S3_ENDPOINT: "http://store.test:8333",
  CAPTURE_LEDGER_FIDELITY_SINCE: "2026-12-31T00:00:00Z",
};
type Name = keyof typeof FOUR;
const NAMES = Object.keys(FOUR) as Name[];

const env = (values: Partial<Record<Name, string>>): void => {
  for (const name of NAMES) vi.stubEnv(name, values[name]);
};

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("再生の確かめの設定", () => {
  it("4 つとも無ければ確かめない (undefined)", () => {
    env({});
    expect(fidelityFromEnv()).toBeUndefined();
  });

  it("4 つが揃えば読む。宛先の終わりの / は落とす", () => {
    env({ ...FOUR, CAPTURE_LEDGER_FIDELITY_URL: "http://127.0.0.1:18500/" });
    expect(fidelityFromEnv()).toEqual({
      url: "http://127.0.0.1:18500",
      token: hidden,
      s3Endpoint: "http://store.test:8333",
      since: new Date("2026-12-31T00:00:00.000Z"),
    });
  });

  it.each(NAMES)("%s だけが欠ければ、その名前を言って止める", (missing) => {
    env({ ...FOUR, [missing]: undefined });
    expect(() => fidelityFromEnv()).toThrow(new RegExp(`missing: ${missing}$`));
  });

  it.each([
    ["31 字", hidden.slice(1)],
    ["空白が在る", `${hidden} x`],
    ["ASCII でない", `${hidden}あ`],
  ])("token が capture-fidelity の受けない形なら、値を出さずに止める: %s", (_name, token) => {
    env({ ...FOUR, CAPTURE_LEDGER_FIDELITY_TOKEN: token });
    expect(() => fidelityFromEnv()).toThrow(
      /^CAPTURE_LEDGER_FIDELITY_TOKEN must be at least 32 printable ASCII characters without spaces$/,
    );
  });

  it.each([
    "2026-12-31",
    "2026-12-31T00:00:00",
    "2026-12-31T00:00:00+09:00",
    "2026-13-01T00:00:00Z",
    "now",
  ])("時刻が UTC の決めた形でなければ止める: %s", (since) => {
    env({ ...FOUR, CAPTURE_LEDGER_FIDELITY_SINCE: since });
    expect(() => fidelityFromEnv()).toThrow(/CAPTURE_LEDGER_FIDELITY_SINCE must be a UTC time/);
  });

  it.each([
    ["CAPTURE_LEDGER_FIDELITY_URL", "127.0.0.1:18500"],
    ["CAPTURE_LEDGER_FIDELITY_URL", "http://127.0.0.1:18500/checks"],
    ["CAPTURE_LEDGER_FIDELITY_URL", "http://user:pass@127.0.0.1:18500"],
    ["CAPTURE_LEDGER_FIDELITY_S3_ENDPOINT", "s3://bucket"],
  ] as const)("宛先が http://host:port でなければ止める: %s=%s", (name, value) => {
    env({ ...FOUR, [name]: value });
    expect(() => fidelityFromEnv()).toThrow(
      new Error(`${name} must be http://host:port, without a path or credentials`),
    );
  });
});
