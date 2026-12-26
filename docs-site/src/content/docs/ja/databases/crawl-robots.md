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

## 撮った時の robots.txt の本文

v0.137.0 から、`robots_txt_bodies` が、flow が判定に使った robots.txt の本文を、sha256（本文の字を UTF-8 にしたバイトの物）を鍵に 1 つずつ持ちます。`crawl_robots` の行は `body_sha256` で本文を指し（`fetched` の行だけ。本文を残せなかった時と、v0.137.0 より前の行は空）、`body_bytes`（切る前の大きさ）と `truncated` を持ちます。flow は本文を UTF-8 として読み、500 KiB（512,000 バイト。RFC 9309 が読む側に求める最小の量）の内の最後の改行で切ってから照らすので、残した字が判定に使った字で、上の行の番号はこの字の行です。UTF-8 として読めないバイトは U+FFFD になっていて、sha256 も読んだ後の字の物です（受け取ったバイトの物ではありません）。

```ts file="src/db/migrations/056-create-robots-txt-bodies.ts#robots-txt-bodies-columns"

```

flow は段の報告より先に `PUT /api/crawls/:id/robots-txt/:sha256` で本文を置き、報告がそれを指します。置いていない本文を指す報告は 400 で断ります。本文はクロールより長く残し（ほかのクロールも同じ本文を指す）、クロールと一緒には消しません。報告が届かずに終わったクロールの本文は、どこからも指されずに残ります。本文は記録と同じ DB に在り、署名も時刻の証明もありません。記録した行を撮った時の本文と照らせますが、後から書き替えられていないことまでは、これだけでは言えません。
