---
title: crawl_robots
description: クロールの flow が robots.txt を読んだ結果（段とホストごと）と、ページを断った行。
---

**段のホスト 1 つが 1 行です。** 主キーはクロールの id・深さ・ホスト（`crawl_pages.host` と同じく port 付き）。capture-scheduler の flow（plan の段）が、段ごと・ホストごとに robots.txt を 1 度読み、その結果を段の報告で送ります（`POST /api/crawls/:id/pages` の `robots`。v0.136.0 から）。robots.txt がページを断らなかったホストにも行が在ります。**robots.txt を読めなかったホストは、規則が無いものとして撮られ**、それを言うのはこの表だけです。

```ts file="src/db/migrations/055-create-crawl-robots.ts#crawl-robots-columns"

```

| `outcome`      | 意味                                                                  |
| -------------- | --------------------------------------------------------------------- |
| `fetched`      | 2xx。規則のとおりに撮った                                             |
| `missing`      | 4xx。RFC 9309 では「規則なし」で、規則なしで撮った                    |
| `server-error` | 5xx。RFC 9309 では「全部禁止」だが、flow は規則なしで撮る             |
| `unreachable`  | 答えが無い（時間切れ・接続の失敗）。扱いは `server-error` と同じ      |
| `not-read`     | クロールの `respect_robots` が偽なので読まなかった。`fetched_at` は空 |

## 断った行

`crawl_robots_lines` は、段とホストごとに、robots.txt がページを断った（か[例外](/capture-ledger/ja/databases/robots-exemptions/)の行が外した）行を持ちます。行の番号・字・その組の頭の `User-agent` の行です。ページの行は番号だけを持ちます（`crawl_pages.robots_line`）。同じ字をページごとに段の報告に載せないためです（報告は Fastify の既定の 1 MiB を越えられません）。

```ts file="src/db/migrations/055-create-crawl-robots.ts#crawl-robots-lines-columns"

```

番号は robots-parser の物で、1 から数えた物理の行です（コメントと空の行も数えます）。ページの行の `-1` は、robots.txt が当たった行なしにページを断ったことを言います。flow が読んだ robots.txt と scheme の違う URL を、robots-parser はそう答えます（同じホストに http と https が混ざった時。直していません）。`robots_line` の空は、v0.136.0 より前のページか、robots.txt と関わらないページです。読み戻し方は[規則が何を決めたか](/capture-ledger/ja/archive-ledger/#規則が何を決めたか)と[ページと取り込みのログ](/capture-ledger/ja/archive-ledger/#ページと取り込みのログ)に書きました。

同じ段を報告し直すと、その段の行を消してから書き直します。2 本目の報告に無いホストや行は残りません。2 本目で番号を持たないページは、前の番号を失います。2 つの表とも、クロールと一緒に消えます。
