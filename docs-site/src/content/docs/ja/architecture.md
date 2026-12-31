---
title: アーキテクチャ
description: capture-ledger とまわりの部品の関係と、クロール・記録・閲覧の流れ。
---

capture-ledger は、Web ページのクロールを段ごとに進め、撮れた物を記録し、閲覧権限のある人にだけ渡すサービスです。
ページを撮るのは BrowserHive で、capture-ledger は撮りません。

## 全体

<figure data-docs-figure="arch-overview"></figure>

<p class="sr-only">図：中央に capture-ledger（API と定期実行）がある。呼び出し元（capture-workbench など）が、クロールを始める・読むために capture-ledger を呼ぶ。capture-ledger は Windmill で動くクロールの flow に段を渡し、flow は結果を報告する。flow は BrowserHive に URL を渡し、BrowserHive は Chromium でページを撮って WACZ を SeaweedFS に置く。capture-ledger は SeaweedFS から結果を読む。capture-ledger は Postgres に記録し、OpenFGA に権限を訊き、OpenSearch で本文を探す。</p>

図の箱を押すと、その部品の説明へ飛びます。

| 部品            | 受け持つこと                                                            |
| --------------- | ----------------------------------------------------------------------- |
| capture-ledger  | 何を撮るかを決め、結果を記録し、読む人の権限を確かめる                  |
| クロールの flow | 1 段ぶんの URL を BrowserHive に頼み、結果を報告する（Windmill で動く） |
| BrowserHive     | Chromium でページを撮り、WACZ などを SeaweedFS に置く                   |
| SeaweedFS       | 撮れた物の置き場（S3 の API で読み書きする）                            |
| Postgres        | [クロールとアーカイブの記録](/capture-ledger/ja/databases/)             |
| OpenFGA         | 誰がどのアーカイブを見られるかを答える                                  |
| OpenSearch      | アーカイブの本文を探すための索引                                        |

**capture-ledger と BrowserHive は、直接は話しません。** あいだに必ず flow が入ります。
capture-ledger の設定に、BrowserHive の宛先はありません。

## クロールは段ごとに回る

クロールは、起点の URL を 1 段目、そこで見つけたリンクを 2 段目、というように段で進みます。
図の 1〜7 が 1 段で、7 は次の段の 1 です。

<figure data-docs-figure="arch-level"></figure>

<p class="sr-only">図：1. capture-ledger がクロールの flow に URL と段の鍵を渡す。2. flow が BrowserHive に URL ごとに取り込みを頼む。3. BrowserHive が SeaweedFS に WACZ・リンク・結果を置く。4. BrowserHive が flow に撮れたかを答える。5. flow が capture-ledger に段の結果を報告する。6. capture-ledger が SeaweedFS の結果とリンクを読み、記録して次の URL を決める。7. capture-ledger が flow に次の段を渡し、1 に戻る。</p>

- **始まり**: `POST /api/crawls` を受けるか、[定期実行](/capture-ledger/ja/schedules/)の時刻が来ると始まります。走るクロールは[同時に 1 本](/capture-ledger/ja/archive-ledger/#クロールは同時に-1-本)です。
- **次の URL**: 見つけたリンクに[規則](/capture-ledger/ja/archive-ledger/#何を辿るか)と上限を当てて決めます。次の段が無ければ、クロールはそこで終わりです。
- **段の鍵**: 段ごとに 1 つ決め、Windmill の job の id にします。同じ段を送り直しても、flow は 1 本しか走りません（[段の鍵](/capture-ledger/ja/archive-ledger/#段の鍵)）。
- **渡せない時**: その場で 3 回試し、その後は 30 秒ごとに送り直します。10 分たっても渡せなければ、クロールを `failed` で終えます。

flow は段の報告の後に、もう 2 つ頼みます。[リプレイバンドル](/capture-ledger/ja/archive-ledger/#リプレイバンドル)を作ることと、
本文を[全文検索](/capture-ledger/ja/archive-ledger/#全文検索)の索引に載せることです。

## 撮れた物を記録する

flow の報告には、WACZ の場所は載っていません。載っているのは、BrowserHive が結果を書いたファイル（マニフェスト）の場所です。
capture-ledger はそれを読み、WACZ があれば `archives` に 1 行書きます。

<figure data-docs-figure="arch-record"></figure>

<p class="sr-only">図：1. クロールの flow が段の結果を報告し、capture-ledger は crawl_pages と capture_submissions を 1 つのトランザクションで書く。2. SeaweedFS のマニフェスト（.result.json）を読む。3. WACZ があれば、archives と fga_outbox を 1 つのトランザクションで書く。4. fga_outbox の行を、届くまで OpenFGA に送る。別の道として、reconcile というコマンドが capture_submissions から記録の無い鍵を拾い、同じ 2 と 3 を行う。</p>

- **点線の枠**: 1 つのトランザクションです。中の表は、両方書けるか、どちらも書けないかです。
- **`fga_outbox`**: OpenFGA は別のサービスなので、Postgres と同じトランザクションには入りません。そこで「OpenFGA へ送る予定」を記録と一緒に書き、受け取られるまで送り直します（[なぜ outbox が要るのか](/capture-ledger/ja/archive-ledger/#なぜ-outbox-が要るのか)）。
- **`reconcile`**: 記録が途中で止まった分を拾う、手で打つコマンド（`pnpm run fga:reconcile`）です。同じ WACZ を 2 度通しても、行は増えません（[記録を埋める 2 つの経路](/capture-ledger/ja/archive-ledger/#記録を埋める-2-つの経路)）。

報告が 1 度も届かなかった取り込みは、`reconcile` でも拾えません。マニフェストの場所が分からないからです。

## 読む時は毎回権限を訊く

<figure data-docs-figure="arch-read"></figure>

<p class="sr-only">図：1. 呼び出し元が capture-ledger に WACZ を読みたいと頼む。2. capture-ledger が OpenFGA に、この人は見られるかを訊く。3. OpenFGA が見られると答える。4. capture-ledger が呼び出し元に、300 秒だけ使える署名付き URL を返す。5. 呼び出し元がその URL で SeaweedFS から直に読む。</p>

- **断る時**: 閲覧権限が無い時の答えは、アーカイブが無い時と同じ `404` です。在ることも教えません。
- **組織**: どの組織の人かは、毎回トークンから読みます。capture-ledger も OpenFGA も保存しません（[身元](/capture-ledger/ja/archive-ledger/#身元)）。
- **検索**: OpenSearch で見つけた物も、OpenFGA に訊いてから返します。[索引は権限を持ちません](/capture-ledger/ja/archive-ledger/#索引は誰に見せてよいかを知りません)。

## モジュール構成

capture-ledger は Node.js のプロセス 1 つです。API と、一定の間隔で動く仕事を、同じプロセスが受け持ちます。

| 場所                                  | 受け持つこと                                           |
| ------------------------------------- | ------------------------------------------------------ |
| `src/api/`                            | HTTP の API。`src/api/server.ts` が入口                |
| `src/crawl/`                          | リンクの規則と上限、段の受け渡し                       |
| `src/schedules/`                      | 定期実行                                               |
| `src/archive/`                        | マニフェストの読み取り、アーカイブの記録、`reconcile`  |
| `src/fga/`                            | OpenFGA への問い合わせと、`fga_outbox` の配達          |
| `src/search/`                         | 全文検索の索引                                         |
| `src/replay-bundle/`・`src/fidelity/` | リプレイバンドルと、再生の確かめ                       |
| `src/changes/`・`src/claude/`         | 前回からの変化と、その要約                             |
| `src/exemptions/`・`src/authz/`       | robots.txt の例外と、それを登録できるかの確認          |
| `src/scripts/`                        | capture scripts の保管と版                             |
| `src/db/`                             | Postgres への接続とマイグレーション                    |
| `src/rpc/`                            | BrowserHive の API の型（`generated/` は手で直さない） |

### 一定の間隔で動く仕事

| 間隔  | 仕事                                                                                    |
| ----- | --------------------------------------------------------------------------------------- |
| 5 秒  | `fga_outbox` を OpenFGA へ送る                                                          |
| 30 秒 | 時刻の来た[定期実行](/capture-ledger/ja/schedules/#周回の-1-回)を始める                 |
| 30 秒 | 渡せていない段を flow へ送り直す                                                        |
| 30 秒 | [前回からの変化](/capture-ledger/ja/schedules/#前回からの変化)を出す                    |
| 30 秒 | [再生の確かめ](/capture-ledger/ja/archive-ledger/#再生の確かめ)を頼む（設定した時だけ） |

### 要る相手と、足せる相手

Postgres・SeaweedFS・OpenFGA・OpenSearch は、起動に要ります。クロールを始めるには、Windmill の webhook と
ts-compile-service（capture scripts の型を検査するサービス）も要ります。次の相手は、設定した時だけ使います。

| 相手             | できるようになること                                                                           |
| ---------------- | ---------------------------------------------------------------------------------------------- |
| capture-fidelity | [再生の確かめ](/capture-ledger/ja/archive-ledger/#再生の確かめ)                                |
| wacz-signer      | [リプレイバンドルの署名](/capture-ledger/ja/archive-ledger/#リプレイバンドルの署名)            |
| authzdesk        | [robots.txt の例外](/capture-ledger/ja/archive-ledger/#robotstxt-の例外)の登録                 |
| Claude           | [前回からの変化](/capture-ledger/ja/schedules/#前回からの変化)の要約と、capture scripts の直し |

BrowserHive に置き場の鍵を渡したくない時は、撮れた物を capture-ledger が受け取って置く形にもできます
（[受け取り先を通す](/capture-ledger/ja/development-environment/#受け取り先を通す)）。

### 予期しない失敗

`500` の答えは、いつも `{ "error": "internal error" }` だけです。Postgres のエラーなどには内部の型や値が入るので、外に出しません。
`4xx` の答えには、呼び出し元が直すための文がそのまま入ります。

## 開発環境での宛先

コンテナどうしは `<サービス名>.capture-ledger` で呼び合います。
capture-ledger はホストで動き、`127.0.0.1` のホストポートを使います。

| サービス              | コンテナポート | ホストポート | 起こす条件             |
| --------------------- | -------------- | ------------ | ---------------------- |
| `capture-ledger`      | なし           | 7070         | ホストで動く           |
| `postgres`            | 5432           | 5432         |                        |
| `openfga`             | 8080           | 8090         |                        |
| `opensearch`          | 9200           | 9200         | profile `search`       |
| `idp`                 | 4566           | 4566         |                        |
| `browserhive-1`・`-2` | 50051          | 50051・50052 |                        |
| `chromium-1`・`-2`    | 9222           | 9222・9223   |                        |
| `replayweb-player`    | 8080           | 8899         |                        |
| `capture-player`      | 8080           | 8897         |                        |
| `wacz-signer`         | 8080           | 18091        | profile `signing`      |
| `web-fixtures`        | 8080           | 18085        | profile `web-fixtures` |

**SeaweedFS は、このスタックには入っていません。** [Web Capture](/capture-ledger/ja/#web-capture) の repo が共有する置き場で、
宛先は `seaweedfs.crawler-storage:8333` です。[seaweedfs](https://github.com/uraitakahito/seaweedfs) の `scripts/stack.sh up` で起こします。

起こし方は[開発環境](/capture-ledger/ja/development-environment/)に、BrowserHive の版の上げ方は
[BrowserHive の更新](/capture-ledger/ja/upgrading-browserhive/)にあります。
