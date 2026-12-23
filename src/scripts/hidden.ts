/**
 * 中身をアーカイブに残さない capture scripts (CAPTURE-74)。別名と乱数を付ける・始める前に断る・指紋を計算する。
 * flow へ送る形に分けるのは `crawl/launch.ts` の `scriptsForFlow`。
 *
 * アーカイブに残るのは、別名 (`hidden-1`) と指紋だけ。指紋は「乱数の 64 字の直後に、ページに置いた JavaScript」の SHA-256 で、
 * 計算するのは BrowserHive。ここの `digestOf` は、開示の控え (`scripts/disclose.ts`) に書くための同じ計算。
 *
 * capture-ledger の中では、隠す capture script も元の名前のまま動く (変換の報告・型の誤り・値の宣言が名前で突き合わせる)。
 * 名前を別名に替えるのは、BrowserHive に送る直前の flow (`crawl_host`) だけ。
 */
import { createHash, randomBytes } from "node:crypto";

import type { CrawlScript, HiddenScriptMark } from "../db/database.js";

/** 別名の頭。登録済みの capture script の id には使わせない (`catalogIdRefusal` と `051` の CHECK)。 */
export const HIDDEN_PREFIX = "hidden-";

/** flow へ送る、隠す capture script 1 本。`position` は `scripts` と合わせた 1 本の並びの中の位置 (0 から)。 */
export interface HiddenScript extends CrawlScript, HiddenScriptMark {
  position: number;
}

/**
 * 隠す本に、別名と乱数を付ける。**クロールの行を足すたびに呼ぶ** (`insertCrawl`) —— 予定は頼みを固定して持つので、
 * 頼みの側に付けると、どの回も同じ乱数になり、指紋を見比べるだけで「同じコードが走った」と分かってしまう。
 */
export const markHidden = (
  scripts: readonly CrawlScript[],
  newNonce: () => string = () => randomBytes(32).toString("hex"),
): CrawlScript[] => {
  let count = 0;
  return scripts.map((script) => {
    if (script.archive !== "digest") return script;
    count += 1;
    return { ...script, hidden: { alias: `${HIDDEN_PREFIX}${String(count)}`, nonce: newNonce() } };
  });
};

/** アーカイブの行の `digest` と同じ計算 (BrowserHive WACZ の「指紋の作り方」)。 */
export const digestOf = (nonce: string, javascript: string): string =>
  `sha256:${createHash("sha256").update(nonce, "ascii").update(javascript, "utf8").digest("hex")}`;

/** 隠す本のうち、渡す値 (`options`) を持つ物。別名では値を引けず、黙って既定の値で動くので、始める前に断る。 */
export const hiddenWithOptions = (scripts: readonly CrawlScript[]): string[] =>
  scripts
    .filter((s) => s.archive === "digest" && Object.keys(s.options).length > 0)
    .map((s) => s.id);

/**
 * 同じ中身を、隠す本と隠さない本の両方で頼んだ id。通すと隠さない側の行に中身が残るので、BrowserHive は取り込みを
 * みな 400 で断る。見るのは TypeScript の字で、変換した後に同じになる物は BrowserHive が断る。
 */
export const bothHiddenAndShown = (scripts: readonly CrawlScript[]): string[] => {
  const hidden = new Set(scripts.filter((s) => s.archive === "digest").map((s) => s.sha256));
  const shown = new Set(scripts.filter((s) => s.archive !== "digest").map((s) => s.sha256));
  return scripts.filter((s) => hidden.has(s.sha256) && shown.has(s.sha256)).map((s) => s.id);
};
