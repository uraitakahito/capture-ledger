import { defineConfig } from "astro/config";
import starlight from "@astrojs/starlight";
import mermaid from "astro-mermaid";
import { satteri } from "@astrojs/markdown-satteri";
import mdastCodeRegion from "./src/plugins/mdast-code-region";
import hastRebaseLinks from "./src/plugins/hast-rebase-links";
import hastDocsFigure from "./src/plugins/hast-docs-figure";

const BASE = "/capture-ledger";

// BrowserHive の公開ドキュメント。ledger は BrowserHive の挙動を一切書かず、
// ここへリンクする(DRY: 一次情報は向こうにしかない)。絶対 URL なのは意図的で、
// root-relative にすると Starlight が日本語ページ上で /ja/ を注入し 404 になる。

export default defineConfig({
  site: "https://uraitakahito.github.io",
  base: BASE,
  integrations: [
    // ```mermaid をクライアントサイドで描画。starlight より前に置く。
    //
    // wrappingWidth は mermaid 11 の既定値 (200) を明示している。mermaid 12 は既定を 120 に
    // 狭めたので、書かないと「決める・記録する」のような短い行が語の途中で折れる (実際に
    // トップページの図がそうなった)。図のソースは改行を <br/> で書いてあり、自動の折り返し
    // には頼っていない。
    //
    // 図は本文の欄に収まるまで縮められ、文字の大きさに下限は無い (mermaid の useMaxWidth と
    // astro-mermaid の max-width: 100%)。16px で描いた図の幅が欄を超えた分だけ文字が小さくなる
    // ので、横に段が並ぶ図は縦向き (flowchart TB) にするか、何枚かに割る。
    //
    // 配置の既定は mermaid 12 の ELK。縦向きの図は、図の頭で `layout: dagre` を指定すると線の回り込みが
    // 少なく、背も低くなることがある (CAPTURE-286 で両方を撮って比べた)。
    //
    // 色は astro-mermaid の autoTheme が Starlight のテーマに合わせて default と dark を選ぶので、
    // theme は書かない (書いても使われない)。
    mermaid({ mermaidConfig: { flowchart: { wrappingWidth: 200 } } }),
    starlight({
      title: "capture-ledger Docs",
      customCss: ["./src/styles/tables.css", "./src/styles/figures.css"],
      defaultLocale: "root",
      locales: {
        root: { label: "English", lang: "en" },
        ja: { label: "日本語", lang: "ja" },
      },
      // 各項目に `ja` 訳を持たせる。Starlight はページを翻訳するが
      // ナビゲーションは翻訳しないので、これが無いと日本語ドキュメントは
      // 翻訳済みのページが英語の目次にぶら下がった状態になる。
      sidebar: [
        {
          label: "API reference",
          translations: { ja: "API リファレンス" },
          link: "/api-reference/",
        },
        { label: "Quickstart", translations: { ja: "クイックスタート" }, slug: "quickstart" },
        {
          label: "Guides",
          translations: { ja: "ガイド" },
          items: [
            {
              label: "Development environment",
              translations: { ja: "開発環境" },
              slug: "development-environment",
            },
            {
              label: "The shared IdP",
              translations: { ja: "共有の IdP" },
              slug: "shared-idp",
            },
            {
              label: "Schedules",
              translations: { ja: "定期実行" },
              slug: "schedules",
            },
            {
              label: "Capture options",
              translations: { ja: "キャプチャオプション" },
              slug: "capture-options",
            },
            // 何を撮るか → どう撮るか → **撮れたものを見る** → capture-ledger と API の詳細、の順。
            {
              label: "Browsing archives",
              translations: { ja: "アーカイブを見る" },
              slug: "picker",
            },
            {
              label: "Archive ledger",
              translations: { ja: "アーカイブの記録" },
              slug: "archive-ledger",
            },
            {
              label: "Upgrading BrowserHive",
              translations: { ja: "BrowserHive の更新" },
              slug: "upgrading-browserhive",
            },
          ],
        },
        {
          label: "For developers",
          translations: { ja: "開発者向け" },
          items: [
            { label: "Architecture", translations: { ja: "アーキテクチャ" }, slug: "architecture" },
            {
              label: "Databases",
              translations: { ja: "データベース" },
              items: [
                { label: "Overview", translations: { ja: "全体像" }, slug: "databases" },
                // docs-site/public/figures/databases/ の、Archify の操作できるページ (scripts/docs-figures.mjs が描く)。
                {
                  label: "Every table and column",
                  translations: { ja: "全部の表と列の図" },
                  link: "/figures/databases/",
                },
                { label: "capture_submissions", slug: "databases/capture-submissions" },
                { label: "archives", slug: "databases/archives" },
                { label: "crawl_schedules", slug: "databases/crawl-schedules" },
                { label: "crawl_requests", slug: "databases/crawl-requests" },
                { label: "crawl_levels", slug: "databases/crawl-levels" },
                { label: "crawl_links", slug: "databases/crawl-links" },
                { label: "crawl_robots", slug: "databases/crawl-robots" },
                { label: "robots_exemptions", slug: "databases/robots-exemptions" },
                { label: "hidden_script_sources", slug: "databases/hidden-script-sources" },
                { label: "fga_outbox", slug: "databases/fga-outbox" },
                { label: "tuple", slug: "databases/tuple" },
              ],
            },
          ],
        },
        // 一次情報 (BrowserHive の docs) への出口はここに置いていた。あちらが
        // web への公開をやめ、チェックアウトで `pnpm run docs:local` を実行して
        // 読む形になったので、リンクとして張れるものが無くなった。
      ],
    }),
  ],
  // ```ts file="src/…#region" を実ソースに差し替える(コード片を live 化)
  markdown: {
    // Astro 7.2 の既定プロセッサ。legacy の remarkPlugins/rehypePlugins は
    // @astrojs/markdown-remark(unified) を要求するので、そちらは使わない。
    processor: satteri({
      mdastPlugins: [mdastCodeRegion],
      hastPlugins: [hastRebaseLinks, hastDocsFigure],
    }),
  },
});
