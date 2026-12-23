---
title: hidden_script_sources
description: 中身をアーカイブに残さなかった capture scripts の、ページに置いた JavaScript。後から「置いたのはこのコードだ」と示すために持つ。
---

**隠した capture scripts の、ページに置いた JavaScript（原本）が 1 行です。** アーカイブには指紋だけが残るので（[中身をアーカイブに残さない](/capture-ledger/ja/capture-options/#中身をアーカイブに残さない)）、置いたコードを後から示すには、指紋に入れたバイト列そのものが要ります（`052`）。

```ts file="src/db/migrations/052-create-hidden-script-sources.ts#hidden-script-sources-columns"

```

| 列           | 中身                                                                                           |
| ------------ | ---------------------------------------------------------------------------------------------- |
| `sha256`     | `source` の UTF-8 の SHA-256。主キーで、Postgres が打つ生成列なので、中身と食い違わない        |
| `source`     | BrowserHive に送ったのと同じ JavaScript。TypeScript ではない（それはクロールの行の写しに在る） |
| `created_at` | 初めて預かった時刻                                                                             |

## 同じ中身は 1 行

同じ JavaScript を何度走らせても、行は増えません。どのクロールのどれかは、クロールの行の `capture_scripts` の要素が持つ `jsSha256` が指します。同じ要素の `hidden` に、別名と乱数が在ります。乱数は、この表には入れません。

## 誰が書くか

flow が、変換の後・取り込みの前に `POST /api/crawls/:id/hidden-scripts` で預けます。API は、そのクロールに別名が在ることと、中身が `sha256` と合うことを見てから入れます。クロールの行の `jsSha256` を書くのも、同じトランザクションです。

## 行は消さない

登録済みの capture script を消しても、この表の行は残します。過去のアーカイブの指紋が残っているからです。

## 出した記録

`pnpm run capture-scripts disclose` は、原本と乱数を渡す前に、`hidden_script_disclosures` に 1 本につき 1 行を書きます（`053`）。

```ts file="src/db/migrations/053-create-hidden-script-disclosures.ts#hidden-script-disclosures-columns"

```

`disclosed_by` は `--by` の申告で、確かめていません。CLI は DB に直に入れる人の道具で、認可を通らないからです。
