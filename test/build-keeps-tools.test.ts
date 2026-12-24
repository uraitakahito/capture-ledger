/**
 * `pnpm run build` の掃除 (package.json の `clean:product`) が、道具の `dist/tools/` を残すこと。
 *
 * build は、消した source の .js を残さないために、先に dist を空ける。丸ごと消すと、`build:tools` が置いた
 * `dist/tools/` も消え、build は道具を書き出さない (tsconfig.build.json の exclude) ので、`capture-scripts` や `api` を
 * 打つたびに道具が無くなっていた。
 *
 * 掃除は package.json の字をそのまま、一時の folder で走らせる。
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const { scripts } = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8"),
) as { scripts: Record<string, string> };

describe("build の掃除", () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "clean-product-"));
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  const put = (path: string): void => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), "");
  };
  const clean = (): void => {
    execFileSync("sh", ["-c", scripts["clean:product"] ?? "exit 1"], { cwd: root });
  };

  it("dist/tools を残し、製品の側は消す（消した source の .js が残らない）", () => {
    put("dist/tools/dev-up.js");
    put("dist/tools/docs-shots/docs-shots.js");
    put("dist/removed.js");
    put("dist/scripts/tools/removed.js");
    clean();
    expect(existsSync(join(root, "dist/tools/dev-up.js"))).toBe(true);
    expect(existsSync(join(root, "dist/tools/docs-shots/docs-shots.js"))).toBe(true);
    expect(existsSync(join(root, "dist/removed.js"))).toBe(false);
    expect(existsSync(join(root, "dist/scripts"))).toBe(false);
  });

  it("dist が無くても止まらない（clone した直後と、image の build）", () => {
    clean();
    expect(existsSync(join(root, "dist"))).toBe(true);
  });

  it("build は clean:product を先に流す", () => {
    expect(scripts["build"]).toMatch(/^pnpm run clean:product && /);
  });
});
