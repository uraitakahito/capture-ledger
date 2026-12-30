// 原稿の図の印 <figure data-db-figure="<名>"></figure> を、src/figures/db-<名>.<言語>.svg の中身に差し替える Sätteri の HAST プラグイン。
//
// 図は docs-site/figures/databases.json から scripts/docs-figures.mjs が Archify で描き、描いた物を commit してある
// (build は Archify を取りに行かない。描き直し方は docs の「開発環境」の「データベースの図を描き直す」)。
// <img> にせず、ページに inline で埋める。SVG は Starlight の色の変数 (src/styles/figures.css) を読むので明るい・暗いの
// 切り替えに付いていき、図の表を押すと解説へ飛べる。
//
// Sätteri は原稿の生の HTML を要素でなく raw の節で渡す (element の filter では当たらない) ので、raw の節を見る。
// 印は 1 行に書き、中は空にする。図の中身の説明は、印のすぐ下の段落 (画面に出さない <p class="sr-only">図：…</p>) に書く。
// 印の名の図が無ければ build を止める (readFileSync が落ちる)。
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineHastPlugin } from "satteri";

const FIGURE_MARK = /^<figure data-db-figure="([a-z-]+)"><\/figure>$/;

const FIGURES = new URL("../figures/", import.meta.url);

export default defineHastPlugin({
  name: "db-figure",
  raw(node, ctx) {
    const name = FIGURE_MARK.exec(node.value.trim())?.[1];
    if (name === undefined) return;
    // 日本語のページかどうかはファイルパスで判定する (hast-rebase-links.ts と同じ)。
    const path = ctx.fileURL ? fileURLToPath(ctx.fileURL) : "";
    const lang = /[\\/]docs[\\/]ja[\\/]/.test(path) ? "ja" : "en";
    const file = readFileSync(new URL(`db-${name}.${lang}.svg`, FIGURES), "utf8");
    // 1 行めは、どの元から描いたかの覚え書き (scripts/docs-figures.mjs --check が見る)。ページには出さない。
    const svg = file.slice(file.indexOf("<svg")).trim();
    ctx.replaceNode(node, {
      type: "raw",
      value: `<figure class="db-figure not-content">${svg}</figure>`,
    });
  },
});
