/**
 * 再生の確かめの一式 (submodule `.upstream/capture-fidelity`) の、pin と動いているバージョン。`dev:up` の段 fidelity・`dev:down`・
 * `dev:status` が使う。
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

import { ROOT } from "./root.js";

export const FIDELITY_ROOT = resolve(ROOT, ".upstream/capture-fidelity");

/** submodule の居るタグ。タグの上に無い・初期化していないなら undefined。 */
export const fidelityPin = (): string | undefined => {
  // 初期化していない folder で git に訊くと、この repo のタグが返る
  if (!existsSync(resolve(FIDELITY_ROOT, ".git"))) return undefined;
  const result = spawnSync("git", ["-C", FIDELITY_ROOT, "describe", "--tags", "--exact-match"], {
    encoding: "utf8",
  });
  return result.status === 0 ? result.stdout.trim() : undefined;
};

/**
 * 撮る側 (compose の chromium-1。host の loopback に出ている CDP) の Chromium のバージョン。答えなければ undefined。
 *
 * capture-fidelity は、撮ったバージョンと再生するバージョンの字が違う取り込みを「判じられない」で終える。その答えは済んだ物として残るので、
 * BrowserHive の Chromium を上げたら、一式も起こし直す。
 */
export const capturingChromium = async (): Promise<string | undefined> => {
  try {
    const response = await fetch("http://127.0.0.1:9222/json/version", {
      signal: AbortSignal.timeout(3000),
    });
    const { Browser: browser } = (await response.json()) as Record<string, unknown>;
    return typeof browser === "string" ? browser : undefined;
  } catch {
    return undefined;
  }
};

/** 動いているサービスのタグと、届いている Chromium のバージョン (届いていなければ null)。答えなければ undefined。 */
export const fidelityRunning = async (
  url: string,
): Promise<{ tag: string | null; chromium: string | null } | undefined> => {
  try {
    const response = await fetch(`${url}/__version`, { signal: AbortSignal.timeout(3000) });
    if (!response.ok) return undefined;
    const { tag, chromium } = (await response.json()) as Record<string, unknown>;
    return {
      tag: typeof tag === "string" ? tag : null,
      chromium: typeof chromium === "string" ? chromium : null,
    };
  } catch {
    return undefined;
  }
};

/**
 * 動いているサービスが、この token を受けるか。答えなければ undefined。
 *
 * 一式は機械に 1 組で、token は checkout ごとの `.env.local` に在る。別の checkout が起こした一式に当たると、頼みは全て
 * 401 になり、確かめが静かに止まる。サービスは token を本文より先に見るので、空の本文なら、合っていても 400 が返るだけで
 * 何も始まらない。
 */
export const fidelityAccepts = async (url: string, token: string): Promise<boolean | undefined> => {
  try {
    const response = await fetch(`${url}/checks`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(3000),
    });
    await response.body?.cancel();
    return response.status === 400 ? true : response.status === 401 ? false : undefined;
  } catch {
    return undefined;
  }
};
