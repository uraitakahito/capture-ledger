---
title: データベース
description: capture-ledger と OpenFGA がそれぞれ持つ Postgres と、その中のテーブル。
---

capture-ledger の開発スタックには **Postgres が 2 つ**あります。別々のものを入れる、
別々のデータベースです。

<figure data-docs-figure="db-overview"></figure>

<p class="sr-only">図：capture-ledger は、自分の Postgres（postgres）に SQL で読み書きする。その DB の表は、取り込みとアーカイブ・クロール・robots.txt・Capture scripts・前回からの変化・Kysely の帳簿の 6 つのまとまりに分かれる。OpenFGA へは HTTP API で書き、OpenFGA だけが自分の Postgres（openfga-db）に SQL で読み書きする。</p>

図の箱を押すと、そのまとまりの説明へ飛びます。列を 1 つも省かない図は
[全部の表と列の図](/capture-ledger/ja/figures/databases/)で、拡大・検索・画像での保存ができます。

| コンテナ                    | 中身                                                                       | 誰が SQL で触るか |
| --------------------------- | -------------------------------------------------------------------------- | ----------------- |
| `postgres.capture-ledger`   | `crawls` / `archives` / `fga_outbox` ほか（[下記](#capture-ledger-の-db)） | capture-ledger    |
| `openfga-db.capture-ledger` | `tuple` / `authorization_model` ほか（[下記](#openfga-の-db)）             | OpenFGA だけ      |

重なるテーブルは 1 つもありません。資格情報も相互に通らず、`openfga-db` は
ポートを公開していないので、覗くには `container exec` が要ります。

## なぜ分けたのか

同じインスタンスに同居していると、`tuple` を capture-ledger のトランザクションの中で
書けるかのように錯覚します。**実際には書けません** — OpenFGA へは HTTP API 経由
でしか書かず、SQL では書かないので、両方にまたがるトランザクションは存在しません。

分けておけば、その錯覚が起きる余地が物理的に消えます。そして分けた結果として
[`fga_outbox`](/capture-ledger/ja/databases/fga-outbox/) が必要になります。

## テーブル

図の読み方は、どの図も同じです。

- **列**: 図に出すのは主な列だけで、残りの数を表の最後の行に「ほか N 列」と書きます。型の後ろの `?` は、NULL が入る列です。
- **鍵**: PK は主キー、FK は外部キー、UK は一意です。
- **線**: 実線は外部キー、点線は値だけの結び（外部キーは無い）です。枝分かれした端が「多」、丸が「無いこともある」です。
- **色**: 灰色の見出しは、ほかのまとまりの表です。
- **リンク**: 表を押すと、その表の説明へ飛びます。

### capture-ledger の DB

#### 取り込みとアーカイブ

取り込みを投げた記録から、できた WACZ の記録と、OpenFGA へ送る予定のタプルまでです。

<figure data-docs-figure="db-captures"></figure>

<p class="sr-only">図：archives の 1 行に、archive_pages・archive_screenshots・archive_fidelity_checks の行が外部キーで付く。archives は crawl_id で crawls を指し、task_id の値で capture_submissions と結ぶ。fga_outbox は、payload の中の値で archives を指す。</p>

| テーブル                                                                   | 役割                                                                                                            |
| -------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| [`capture_submissions`](/capture-ledger/ja/databases/capture-submissions/) | 投げた記録。組織を知る唯一の出どころ（クロールのページも投げるので、図では[クロール](#クロール)のまとまりの表） |
| [`archives`](/capture-ledger/ja/databases/archives/)                       | WACZ の記録。アーカイブを生んだ取り込みだけ                                                                     |
| [`archive_pages`](#archive_pages)                                          | WACZ のページの一覧の写し                                                                                       |
| [`archive_screenshots`](#archive_screenshots)                              | 節目のスクリーンショットの、WACZ の中の在り処                                                                   |
| [`archive_fidelity_checks`](#archive_fidelity_checks)                      | 撮った時と同じ見た目で再生できるかを確かめた結果                                                                |
| [`fga_outbox`](/capture-ledger/ja/databases/fga-outbox/)                   | OpenFGA へ送る予定のタプル                                                                                      |

#### クロール

`crawls` の 1 行がクロール 1 本で、段・ページ・リンク・規則の決めたことが、その下に付きます。

<figure data-docs-figure="db-crawls"></figure>

<p class="sr-only">図：crawls の 1 行に、crawl_levels・crawl_pages・crawl_links・crawl_decisions・crawl_requests の行が外部キーで付く。crawls は schedule_id で crawl_schedules を指す。crawl_links は from_page で crawl_pages を指す。crawl_pages は task_id の値で capture_submissions と結ぶ。</p>

| テーブル                                                                   | 役割                                                                                                      |
| -------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| [`crawls`](#crawls)                                                        | クロール 1 本につき 1 行。方針・状態・停止理由と、誰が始めたか                                            |
| [`crawl_schedules`](/capture-ledger/ja/databases/crawl-schedules/)         | 定期実行の予定。時計の表で、回は `crawls` の行                                                            |
| [`crawl_requests`](/capture-ledger/ja/databases/crawl-requests/)           | クロールを始める要求の鍵（`Idempotency-Key`）。組織と鍵ごとに最初の答えを覚える                           |
| [`crawl_levels`](/capture-ledger/ja/databases/crawl-levels/)               | クロールの段。Windmill の job の id を段の鍵に持ち、送り直しと段の報告の 2 回目を見分ける                 |
| [`crawl_pages`](#crawl_pages)                                              | クロールが触った URL 1 つにつき 1 行（取る前の pending も）                                               |
| [`crawl_links`](/capture-ledger/ja/databases/crawl-links/)                 | 撮ったページにあったリンク 1 本ずつと、どうなったか（次の段に入れた・枚数や深さで切った・規則で落とした） |
| [`crawl_decisions`](#crawl_decisions)                                      | クロールの規則が決めたこと。段 × 規則 × ホスト名で 1 行                                                   |
| [`capture_submissions`](/capture-ledger/ja/databases/capture-submissions/) | ページごとに投げた取り込みの記録                                                                          |

#### robots.txt

段を起こすたびに読んだ robots.txt と、それでも撮ってよいと決めた例外です。

<figure data-docs-figure="db-robots"></figure>

<p class="sr-only">図：crawls の 1 行に crawl_robots の行が付き、その 1 行に crawl_robots_lines の行が付く。crawl_robots は body_sha256 で robots_txt_bodies を指す。crawl_pages は robots_exemption_id で robots_exemptions を指す。</p>

| テーブル                                                                                      | 役割                                                                                                                                                                                              |
| --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`crawl_robots`](/capture-ledger/ja/databases/crawl-robots/)                                  | 段とホストごとに robots.txt を読んだ結果（`055`）                                                                                                                                                 |
| [`crawl_robots_lines`](/capture-ledger/ja/databases/crawl-robots/#断った行)                   | ページを断った行の字と組（`055`）                                                                                                                                                                 |
| [`robots_txt_bodies`](/capture-ledger/ja/databases/crawl-robots/#撮った時の-robotstxt-の本文) | 撮った時の robots.txt の本文。同じ本文は 1 行（`056`）                                                                                                                                            |
| [`robots_exemptions`](/capture-ledger/ja/databases/robots-exemptions/)                        | robots.txt の例外。authzdesk がその組織の例外の編集を許した者が、ホストと path の型ごとに理由・期限・名乗る User-Agent と一緒に登録する（`046`）。クロールは段を起こすたびに効く行を引く（`047`） |

#### Capture scripts

クロールが名指す capture scripts と、中身を隠した物の控えの表です。

<figure data-docs-figure="db-scripts"></figure>

<p class="sr-only">図：crawls は、capture_scripts 列の中の値で capture_scripts のバージョンと hidden_script_sources を指す。hidden_script_disclosures は crawl_id の外部キーで crawls に付く。host_types は、どの表とも結ばない。</p>

| テーブル                                                                                      | 役割                                                                                  |
| --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| [`capture_scripts`](#capture_scripts)                                                         | クロールが名指せる capture scripts                                                    |
| [`host_types`](#host_types)                                                                   | 受け皿（`__bh`）の型。Capture scripts を読む人に見せる写し                            |
| [`hidden_script_sources`](/capture-ledger/ja/databases/hidden-script-sources/)                | 中身をアーカイブに残さなかった capture scripts の、ページに置いた JavaScript（`052`） |
| [`hidden_script_disclosures`](/capture-ledger/ja/databases/hidden-script-sources/#出した記録) | 上の JavaScript と乱数を出した記録。誰が・いつ・どれを（`053`）                       |

#### 前回からの変化

定期の回どうしを比べた結果です。差分は WACZ から作り直せる物、`derivations` は Claude が作った物で、表を分けてあります。

<figure data-docs-figure="db-changes"></figure>

<p class="sr-only">図：crawl_changes は crawl_id で crawls を、derivation_id で derivations を指す。page_changes は crawl_id で crawls を、archive_id で archives を指す。derivations は archive_id で archives を指す。</p>

| テーブル                          | 役割                                                                                                            |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| [`crawl_changes`](#crawl_changes) | 予定の回ごとの状態（比べ中・変化なし・差分あり・要約済み・上限で待つ・失敗）。周回が作り、進める                |
| [`page_changes`](#page_changes)   | ページ 1 つの差分。2 本の WACZ から作り直せる物だけ                                                             |
| [`derivations`](#derivations)     | 派生の層。Claude が作った物（直す係の案・前回からの変化の要約）を、model・prompt のバージョン・費用と一緒に残す |

このほかに、Kysely が作る帳簿の表（`kysely_migration` / `kysely_migration_lock`）が 2 つあります（[下記](#kysely-が作る表)）。

### OpenFGA の DB

OpenFGA が自分で作る表です。表どうしに外部キーは無く、どれも `store` の値で仕切られます。

<figure data-docs-figure="db-openfga"></figure>

<p class="sr-only">図：authorization_model・tuple・changelog・assertion は、store 列の値で store の行と結ぶ（外部キーは無い）。goose_db_version は、どの表とも結ばない。</p>

| テーブル                                       | 役割                                |
| ---------------------------------------------- | ----------------------------------- |
| [`tuple`](/capture-ledger/ja/databases/tuple/) | 関係そのもの。OpenFGA の中核        |
| [`authorization_model`](#authorization_model)  | モデル。バージョンごとに 1 行、不変 |
| [`changelog`](#changelog)                      | 書き込みの履歴                      |
| [`store`](#store)                              | 名前空間。削除は soft delete        |
| [`assertion`](#assertion)                      | 使っていない                        |
| [`goose_db_version`](#goose_db_version)        | OpenFGA 自身のスキーマ移行          |

## crawls の誰が始めたかの列

クロールを誰が・どこから始めたかは、4 つの列が持ちます。認可に使うのは `requested_by` だけで、
残りの 3 つ（`044`）は capture-workbench の一覧が「始めた人」を読める形で出すための写しです。

| 列                       | 要点                                                                                                                                                                                                                               |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `requested_by`           | 始めた主体。JWT ならトークンの `sub`（人は IdP が付けた ID、機械は app client の ID）。定期の回では予定を作った主体。許可も `owner` tuple もこの値で書く                                                                           |
| `requested_by_name`      | 始めた時の読める名前。人はトークンの `username`、機械は app client の名前。分からなければ NULL                                                                                                                                     |
| `requested_client`       | どの app client から来たか。`CAPTURE_LEDGER_OIDC_CLIENT_IDS` に `名前=ID` と書いた名前（手元では `workbench`・`cli`・`windmill`）。名前を書いていない client と定期の回は NULL                                                     |
| `requested_session_name` | 呼び手が見出し `X-Capture-ledger-Session-Name` で**申告**したセッションの名前（AI のメンバーのセッションの名前など。`050` で今の名に改めた）。**確かめていません** —— 誰でも好きな名前を書けるので、画面は「申告」と書いて出します |

3 つとも、始めた時に行へ写します（後から ID で引き直しません）。app client の ID は、client を作り直すと
替わる（手元の IdP は、CAPTURE-618 で共有の IdP に移るまで、スタックを作り直すたびに作り直していた）ので、
ID から引くと古い行の名前が出なくなるためです。`044` より前の行は NULL のままです。

## crawls のリプレイバンドルの列

クロールの[リプレイバンドル](/capture-ledger/ja/archive-ledger/#リプレイバンドル)はバージョンごとに保管庫へ書き、`crawls` の行は、capture-ledger がそれを指す
ための列（`027`）と、署名したかを言う列（`028`）を持ちます。

```ts file="src/db/migrations/027-replay-bundles.ts#crawls-replay-bundle-columns"

```

```ts file="src/db/migrations/028-replay-bundle-signatures.ts#crawls-replay-bundle-signature-columns"

```

| 列                         | 何を持つか                                                                                                         |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `replay_bundle_next_rev`   | 次に払い出すバージョン（1 から）。行の更新で取るので、行の鍵も掛かる                                               |
| `replay_bundle_rev`        | capture-ledger が指すバージョン —— 書けたバージョンのうち最も大きい物。**前へだけ進む**                            |
| `replay_bundle_key`        | そのバージョンの `replay.json` の鍵（`org/<orgId>/crawls/<crawlId>/r<バージョン>/replay.json`）                    |
| `replay_bundle_pages`      | そのバージョンの `pages.json` の行の数                                                                             |
| `replay_bundle_built_at`   | 組んだ時刻（capture-ledger の時計）                                                                                |
| `replay_bundle_error`      | 新しいバージョンを書けなかった理由。次に書けたら消える                                                             |
| `replay_bundle_signed_rev` | **署名した**バージョンのうち最も大きい物。`replay_bundle_rev` とは別に、前へだけ進む                               |
| `replay_bundle_digest_key` | そのバージョンの `replay-digest.json` の鍵。`replay_bundle_signed_rev` と一緒に書く（両方 NULL か両方に値。CHECK） |
| `replay_bundle_sign_error` | capture-ledger が指すバージョンに署名しなかった理由。走っているクロールと、署名の設定が無い配備では NULL           |

`replay_bundle_sign_error` は `replay_bundle_rev` を動かすのと同じ更新で書くので、いつも指すバージョンのことを言います。
`replay_bundle_signed_rev = replay_bundle_rev` なら、そのバージョンは署名されています。

## crawls の失敗の文の列

`crawls.error` は、1 つの言語（日本語）の字です。capture-ledger が自分で書く文（いまは、1 枚も撮れずに終わった
クロールの文）には、どの文かと、文に埋めた値も行に残し（`048`）、辞書（`src/i18n/`）から文を組み直せるようにします。

```ts file="src/db/migrations/048-add-crawls-error-key.ts#crawls-error-key"

```

| 列             | 何を持つか                                                                                    |
| -------------- | --------------------------------------------------------------------------------------------- |
| `error`        | 文の字。失敗した行はどれも持つ。鍵の無い行は、この字をそのまま返す                            |
| `error_key`    | どの文か（`src/i18n/messages.ts` の `MESSAGE_KEYS` の名前）。その文でない `error` の行は NULL |
| `error_params` | その文に埋めた値（名前 → 字か数。object であることを CHECK が守る）。`error_key` と一緒に書く |

flow が報告した失敗・人が打った理由と、capture-ledger のほかの決まった文（`Windmill did not take level …`・
`could not start: …`）には鍵がありません（行は `error` だけを持ちます）。`048` は、既に
capture-ledger の文を持っていた行にも鍵と値を入れました。入れたのは、組み直した字が保存された字と 1 字も
違わない行だけで、`error` は書き換えていません。

## 子ページを持たないテーブル

このページだけで説明する表です。`authorization_model` から後ろの、Kysely と OpenFGA の表は
**道具が作って道具が使う**もので、capture-ledger 側から意識することがほとんどありません。

### archive_pages

アーカイブのページの一覧（WACZ の中の `pages/pages.jsonl`）の 1 行が、この表の 1 行です。主キーは
`archive_id` と行の順（`ordinal`）です。クロールのリプレイバンドルのために 1 度だけ読み、バージョンの `pages.json` は
この表から組みます（`027`）。

`text_sha256` はページの文字の digest、`text_chars` は長さです（`035`）。前回と digest が同じなら、WACZ を開かずに
「変化なし」と言えます。文字そのものは持ちません。

### archive_screenshots

節目のスクリーンショット（BrowserHive WACZ の中の WARC の resource）の在り処です。時点（`stage`）ごとに 1 行で、
次のどれか 1 つの形を取ります（`041` の CHECK）。

| 形               | 列                                                    | 意味                                           |
| ---------------- | ----------------------------------------------------- | ---------------------------------------------- |
| 在り処           | `wacz_offset` / `wacz_length` / `bytes` / `record_id` | WACZ の中の位置。絵はここから読む              |
| 残さなかった理由 | `skipped`                                             | BrowserHive が、その時点の絵を残さなかった理由 |
| 引けなかった理由 | `problem`                                             | 位置を引けなかった理由                         |

WACZ を検める時に書き、絵そのものは写しません。まだ検めていないアーカイブと、絵の無いアーカイブは、
`archives.screenshots_recorded_at` で見分けます。

### archive_fidelity_checks

[再生の確かめ](/capture-ledger/ja/archive-ledger/#再生の確かめ)の仕事と結果です（`058`）。アーカイブと確かめのバージョンの組ごとに
1 行です。確かめのバージョンは、ビューアのタグ（`viewer`）と、判定の決まりのバージョン（`judge`）の組です。どちらかが上がると、新しい行で
確かめ直します。前のバージョンの行は残ります。

| `state`    | 意味                                                                                                       |
| ---------- | ---------------------------------------------------------------------------------------------------------- |
| `checking` | 確かめている。`lease_until` を過ぎると、次の周回が落ちた 1 回に数えて待ちへ戻す                            |
| `retry`    | 落ちたか、戻した。`next_attempt_at` に拾い直す。訳は `error`                                               |
| `done`     | 判定が出た。`verdict` は `same`・`differs`・`undetermined` のどれか。`same` のほかは、訳が `reason` に入る |
| `failed`   | 判定を出せなかった。訳は `error`。`pnpm run fidelity:retry` で待ちへ戻せる                                 |

行の無いアーカイブは、まだ拾っていません。`attempt_id` は拾うたびに替わり、書き込みは今の値の行にだけ当たります。遅れて
届いた答えが、後の試行を書き換えることはありません。

`differs` になったページは、もう 1 度再生し、2 度とも違った時だけ `differs` にします。待ちが延びた再生は、数えずにし直します。
再生は合わせて 4 度までで、それで決まらなければ `undetermined`（訳は `replay-late`）です。回ごとの結果は
`details.attempts` に残ります。

撮った時の絵は写しません。`capture_offset`・`capture_length` が、WACZ の中の位置を言います。再生した絵と差の絵は、
アーカイブと同じ bucket のオブジェクトです（`replay_key`・`diff_key`）。

### crawls

クロール 1 本につき 1 行です。列が多いので、主な物をまとまりごとに挙げます。

| まとまり          | 主な列                                              | 要点                                                                                                                      |
| ----------------- | --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| 誰が始めたか      | `requested_by` ほか                                 | [下の節](#crawls-の誰が始めたかの列)                                                                                      |
| 何をどう撮るか    | `seeds` / `rules` / `capture_scripts` / `variables` | 始めた時に決めて、後から変えない。規則は上から順に見て、最初に当たった物が決める                                          |
| いまの状態        | `state` / `stop_reason`                             | `state` は running・succeeded・failed。`stop_reason` は、行けるリンクが尽きた・深さや枚数の上限に届いた、などの停止の理由 |
| どの予定の回か    | `schedule_id` / `scheduled_for`                     | どの予定の回か。手で始めたクロールでは NULL（予定を「いま撮る」で始めた時は、`scheduled_for` だけが NULL）                |
| 比べる鍵          | `recipe_sha256`                                     | 撮り方の digest。同じ予定で、これが同じ回どうしだけを比べる                                                               |
| robots.txt の例外 | `exemption_eligibility`                             | 例外を使う資格（[`robots_exemptions`](/capture-ledger/ja/databases/robots-exemptions/#クロールの側の列)）                 |
| リプレイバンドル  | `replay_bundle_rev` ほか                            | [下の節](#crawls-のリプレイバンドルの列)                                                                                  |
| 失敗の文          | `error` / `error_key` / `error_params`              | [下の節](#crawls-の失敗の文の列)                                                                                          |

シークレットは、使った path と、その更新の時刻だけを持ちます。値は入りません。

### crawl_pages

クロールが触った URL 1 つにつき 1 行です（`008`）。取る前の URL も `pending` の行で在ります。

- **重複排除の索引でもあります。** `crawl_id` と `url_hash` の一意が、同じ URL を 2 度撮らないことを守る唯一の物です。
- **`discovered_from`** は、その URL を見つけたページの行を指します。クロールの木の枝です。
- **`submitted_at` / `finished_at`** は、相手に負荷を掛けすぎなかったことの証拠です。
- **`log_counts`** は、取り込みのログの数です（`025`）。
- **`robots_exemption_id`** は robots.txt を外した例外の行（`047`）、**`robots_line`** はページを断った robots.txt の行の番号（`055`）です。

### crawl_decisions

クロールの規則がリンクをどう決めたかを、段 × 規則 × ホスト名で 1 行に数えます（`023`）。`rule` の 0 は、どの規則にも
当たらなかったリンクです。`links` は URL の数（同じ URL は 1 つ）で、`samples` に例を少しだけ残します。段の報告が
もう 1 度来たら、行を置き換えます。

### capture_scripts

クロールが名指せる capture scripts です（`017`）。主キーは `id` と `version` で、直すたびにバージョンを足し、前のバージョンは
上書きしません。クロールの行は、始めた時のバージョンの写しを `crawls.capture_scripts` に持つので、後からバージョンを足しても、
走ったクロールの記録は変わりません。`sha256` は DB が数えます。

### host_types

受け皿（`__bh`）の型の写しです（`020`）。Capture scripts の source を読む人が、`globalThis.__bh` が何かを同じ所で
読めるように置いてあります。中身が変わった時だけバージョンを足し、いちばん新しいバージョンを見せます。

### crawl_changes

前回からの変化の、予定の回ごとの状態です（`036`）。1 回に 1 行で、周回が作り、進めます。

| `state`       | 意味                                                             |
| ------------- | ---------------------------------------------------------------- |
| `comparing`   | 比べている                                                       |
| `no_previous` | 同じ予定・同じ撮り方の、前の回が無い                             |
| `unchanged`   | 差分の在るページが無い。Claude は呼ばない                        |
| `diffed`      | 差分を `page_changes` に残した。要約の設定が無ければここで終わる |
| `summarizing` | Claude の答えを待っている                                        |
| `summarized`  | 要約を `derivations` に残した                                    |
| `budget_wait` | 組織の月の上限に届いたので待っている                             |
| `failed`      | Claude が 3 回続けて答えなかったか、断った                       |

`significance` と `headline` は、一覧のための要約の写しです。正は `derivations` の行です。

### page_changes

前回からの変化の、ページ 1 つの差分です（`035`）。主キーは `crawl_id` と `url` です。2 本の WACZ から作り直せる物だけを
持ち、Claude の要約は入れません。

### derivations

派生の層です（`026`）。Claude が作った物（直す係の案と、前回からの変化の要約）を、証拠と分けて、model・prompt のバージョン・
費用（`usd`）と一緒に残します。通らなかった回も残します。Claude を呼んだ分は、答えがどれでも費用が掛かるためです。
組織ごとの月の上限も、この表の `usd` を足して数えます。

`crawl_id` は外部キーにしていません。元の行が無くなっても、費用の記録として読めるようにするためです。

### Kysely が作る表

`kysely_migration` / `kysely_migration_lock`。

中身は「どの migration をもう流したか」の 2 列（`name` / `timestamp`）だけで、
`_lock` のほうは 1 行だけの鍵です。

### authorization_model

**モデル（スキーマ）。更新も削除もありません。** 書き込むたびに新しい ID が発行され、
古い行はそのまま残ります。モデル全体が `serialized_protobuf` に直列化されて入ります。

Check で ID を指定すればそのバージョンで評価され、省略すれば常に最新です。**だから
`CAPTURE_LEDGER_FGA_MODEL_ID` を固定します** — 固定しないと、モデルを書き換えた瞬間に
すべての判断が一斉に変わります。

### changelog

**`tuple` は現在の状態しか持ちません**（消した行は消えます）。その履歴を保つのが
この表です。`operation` は `0` が追加、`1` が削除。

用途は監査（いつ誰の権限が付き、いつ外れたか）と、Watch API による変更の購読です。

### store

1 つの OpenFGA に複数の store を置けます。tuple もモデルも store で仕切られるので、
別プロジェクトが同居できます。

:::caution[store の削除は soft delete です]
API で削除しても `deleted_at` が立つだけで、`tuple` も `changelog` も残ります
（API からは見えなくなります）。ディスクを空けたい場合は SQL で物理削除が要ります。
:::

### assertion

モデルに紐づくテストを OpenFGA 側に保存する場所ですが、**capture-ledger は使っていません**。
テストは `fga/model.fga.yaml` としてリポジトリに置き、`pnpm run fga:test` で
サーバ不要・in-process で走らせています。だから CI ではスタックを立てずに検証できます。

### goose_db_version

OpenFGA 自身のスキーマ移行の記録です。capture-ledger 側の `kysely_migration` と同じ役割で、
`pnpm run fga:migrate` がこれを流します。**2 つの DB がそれぞれ自分の migration 管理を
持っている**ことも、別物であることの傍証です。

## 覗き方

### DB クライアントから繋ぐ

TablePlus や psql などの DB クライアントで繋げるのは、ポートを公開している capture-ledger の Postgres だけです。手元の Mac から `127.0.0.1` で繋ぎます。

| 項目       | 値                                                                              |
| ---------- | ------------------------------------------------------------------------------- |
| host       | `127.0.0.1`                                                                     |
| port       | `5432`                                                                          |
| DB 名      | `capture_ledger`                                                                |
| user       | `capture_ledger`                                                                |
| パスワード | `docker-compose.yml` の `postgres` の `POSTGRES_PASSWORD`（値は下の命令で見る） |

`POSTGRES_PASSWORD` が効くのは、Postgres がデータの置き場（volume）を初めて作る時だけです。置き場を作った後に compose の値を変えても、DB のパスワードは変わりません。2 つが食い違うときは、API が繋げている `.env` の `DATABASE_URL` のほうが今の DB に合っています。

コンテナの名前（`postgres.capture-ledger`）やコンテナの IP では繋がりません。macOS 26 が、Apple の署名の無いアプリからコンテナの subnet への接続を止めるためです（`.env.example` の `DATABASE_URL` の注記）。必ず `127.0.0.1` の公開のポートで繋ぎます。

全文検索の索引（OpenSearch）は SQL の DB ではありませんが、`http://127.0.0.1:9200` で読めます。dev では security plugin を切っているので、認証はありません。

```sh
curl -s 'http://127.0.0.1:9200/_cat/indices?v'
```

Windmill の Postgres（`windmill-db.capture-scheduler`）は capture-scheduler のスタックの物なので、このページでは扱いません。

### コンテナの中の psql で覗く

```sh
# capture-ledger 側 — ホストの psql でも繋がる (5432 を公開している)
container exec postgres.capture-ledger psql -U capture_ledger -d capture_ledger -c "\dt"

# OpenFGA 側 — ポート非公開なので container exec から
container exec openfga-db.capture-ledger psql -U openfga -d openfga -c "\d tuple"
```

**OpenFGA の DB は読んでよいが、書いてはいけません。** 直接 `INSERT` や `UPDATE` を
すると、キャッシュや `changelog` と食い違います。
