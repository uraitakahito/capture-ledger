---
title: キャプチャオプション
description: この配備が「何を撮るか」をどう決めるか。形式と署名は環境変数から決まる。
---

capture-ledger 自身は何も撮りませんし、CLI が消えた今は BrowserHive とも話しません
（投げるのは Windmill の flow です）。ここに残っているのは **1 つの判断** ——
どの形式を要求するか、署名を必須にするか —— だけで、capture-ledger はそれを環境変数から
決め、投げるたびに載せます。

線の引き方はクロールの API と同じです。**呼ぶ側が「いつ」を決め、capture-ledger が
「何を」決める。** 形式はリクエストの性質ではなく配備の性質なので、呼び出し元から
受け取らないようにしてあります。

## フォーマット

`CAPTURE_LEDGER_CAPTURE_FORMATS` にカンマ区切りで書きます。既定は `wacz` ——
このパイプラインが作るのは再生できるアーカイブで、他の形式はその付随物だからです。

```sh
CAPTURE_LEDGER_CAPTURE_FORMATS=wacz   # webp, html, links, mhtml, wacz
CAPTURE_LEDGER_CAPTURE_SIGNING=1      # wacz-auth 署名を要求する。wacz が要る
```

| 値      | `captureFormats` のキー |
| ------- | ----------------------- |
| `webp`  | `webp`                  |
| `html`  | `html`                  |
| `links` | `links`                 |
| `mhtml` | `mhtml`                 |
| `wacz`  | `wacz`                  |

キーは毎回**全部を明示して**送ります —— BrowserHive にとって「未設定」と
`false` は別物です。最低 1 つが true でないとサーバがリクエストを拒みます。

`webp`・`html`・`mhtml` はページが描いた物やページの字をそのまま持つので、シークレットの値を置き換えられません。
これを 1 つでも頼む配備では、隠すシークレットを送るクロールは始められず、`POST /api/crawls` が
`400 formats that cannot hide secrets` で断ります（[クロールごとの値](#クロールごとの値)）。通すと、BrowserHive がそのクロールの
取り込みを全部断るからです。

## 読むのは起動時の 1 回だけ

`CAPTURE_LEDGER_CAPTURE_FORMATS` はクロールのたびではなく、API の起動時に解釈します。
綴りを間違えていれば、その値を名指しでサーバが落ちます。毎回解釈する形にすると、
`waxz` のような打ち間違いは夜中の定期クロールが「形式が 1 つも有効でない」で
失敗して初めて表に出ます —— 原因の設定名を一言も含まないメッセージで。

## `links` はいつも付く

環境変数が何であれ、どのクロールのどの段にも `links: true` が付きます（`links` を
書いても書かなくても同じです）。無いとリンクを数えられず、「数えなかった」が
「そのページにリンクが 1 本も無かった」に見えます —— 設定の誤りが、サイトの事実と
区別できなくなります。

深さ 0 のクロールにも付きます。辿りませんが、数えます。読み込み済みの DOM を読むだけなので、
相手への要求は増えません。増えるのは、ページごとに bucket へ置く小さな JSON が 1 つです。

## 署名は落ちず、取り込みが落ちる

`CAPTURE_LEDGER_CAPTURE_SIGNING=1` は形式に `wacz` があることを要求します。BrowserHive に後から
400 を言わせるのではなく、capture-ledger が起動時に拒みます。

**署名が得られなければ、その取り込みは失敗します。** BrowserHive は zip を書く前に
落とすので、署名済みのはずのものが未署名で出ることはありません。これは意図した
挙動ですが、運用上の帰結を明記しておきます —— 署名サービスの設定されていない配備で
署名を有効にすると、**全件**が失敗します。

無効のままにすれば、判断はサーバの `--signing-policy` に委ねられます。`required` で
動いている配備なら、capture-ledger が何も言わなくても署名されます。

結果は capture-ledger に残ります。`archives.signed` は署名が付けば `true`、そもそも求めて
いなければ `null` —— 「このクロールは証拠として使える形のアーカイブを作ったか」に、
zip を 1 つも開かずに答えられます。

## ページの中で走らせるもの

BrowserHive v11.0.0 から、サーバは**走らせるものの顔ぶれを持ちません**。組み込みの
behavior も、サイト別の behavior もありません。送らなければページの中では何も走らず、
受け皿すら注入されません。それでも取り込みは成功し、アーカイブも出ます ——
スクロールも遅延読み込みも起きていない、というだけです。BrowserHive が自分で入れるのは乱数を記録するスクリプトだけで、
それも頼んだクロール（[`recordRandom`](#乱数を記録する)）に限ります。入れるのはページの JS より先です。

**だから capture scripts がここに在ります。** 既定を持てるのは「このクロールは何を走らせるか」を
決める側だけなので、capture-ledger が `capture_scripts` 表を持ち、解決した結果をクロールの行に
固定します。

ソースの出どころは [capture-scripts](https://github.com/uraitakahito/capture-scripts) で、
`.upstream/capture-scripts` の submodule として固定しています。あちらの `catalog.json` が、
ソースが自分では言えないこと —— `id` と `phase`、サイト用の capture script なら `sites`、既定に入るか（`default`）—— を持ちます。項目の並びが既定の実行順です。

```sh
# Capture scripts（catalog.json）と受け皿の型を入れる。何度流しても同じ（同じバイト列は同じバージョン）
pnpm run capture-scripts import .upstream/capture-scripts
pnpm run capture-scripts list                     # 各 id の最新バージョン（対象サイトつき）
pnpm run capture-scripts list --seed https://laws.e-gov.go.jp/   # その起点のクロールが、scripts を書かないと走らせるもの（capture-scripts の egov-law-search も入る）
pnpm run capture-scripts list autoscroll --all    # 1 つの id のバージョンの並び
pnpm run capture-scripts show autoscroll --version 1   # そのバージョンの source（無効なバージョンも）
pnpm run capture-scripts types                    # 受け皿（__bh）の型。import が写した物

# 1 本だけ試す・設定を変えるのは、いまも手で
pnpm run capture-scripts add autoscroll --file ./autoscroll.ts --options '{"maxSteps":60}'
pnpm run capture-scripts add my-search --file ./my-search.ts --site www.example.com   # サイト用の capture scripts
pnpm run capture-scripts add my-search --file ./my-search.ts --archive digest   # 中身をアーカイブに残さない（下記）
pnpm run capture-scripts disable autoscroll       # 既定から外す。名指しすれば走る（次の import でカタログに戻る）
```

**id の形は決まっています。** 英小文字で始まり、英小文字・数字・`-` だけで 64 字までです（ts-compile-service の `ScriptId`
と同じ。クロールの変換の段が id ごと送るので、ほかの形の id は登録できても走りません）。`inline-`・`hidden-` で始まる id は
取ってあります。`add` と `import` は DB に届く前に断り、DB の CHECK（`057`）も同じ形を断ります。

`import` は **options について意見を持ちません**。同じ source なら options が何であれ同じバージョン
として扱うので、手で調整したバージョンを黙って置き換えることがありません。`--options` を渡すのは
意見なので、そちらはバージョンを分けます。

**既定に入るかは、カタログが決めます。** `"default": false` の項目は既定に入りません。`import` はその id の
全てのバージョンを無効にします（最新バージョンだけを無効にすると、古いバージョンが既定に出てくるため）。`default` を省いた（`true` の）
項目は、取り込んだバージョンを有効にします。`enable`・`disable` で手で替えた物は、次の `import` まで効きます。
どれが既定に入らないかは capture-scripts の `catalog.json` に書いてあり、`import` の後は `pnpm run capture-scripts list` で
「無効」と出ます。走らせるには `scripts` で名指しします。

`import` は、同じ置き場所の `types/host.d.ts`（受け皿 `__bh` の型）も `host_types` に写します。
こちらも中身が変わったときだけバージョンを足します。Capture scripts を読む人に見せる写しで、クロールの変換が使う型は
ts-compile-service の pin です（`compiledWith.hostTypes` に出る）。ファイルの無い置き場所は、型を
入れずに capture scripts だけを入れ、そう言います。

`sha256` は**生成列**です。Postgres が `source` から数え、手で書き込むことはできません。
ts-compile-service は受け取った両者を照合し、食い違えば 409 で断ります ——
生成列にしてあるので、あの照合が capture-ledger の数え間違いに答えていることはありえません。BrowserHive に届くのは
変換後の JavaScript とその SHA-256 で、BrowserHive もその 2 つを照合し、食い違えば 400 で断ります。

`phase` は BrowserHive が capture scripts を差し込む 2 つの時（phase）のどちらを使うかです。`behavior` は読み込みの後・主フレーム・1
回で、受け皿を通して取り込みのログに行を書け（`__bh.log`）、結果を 1 回述べられます（`__bh.report`。
capture-scripts v0.7.0 から引数は 1 つ）。`preload` は**遷移の前**・iframe
を含む全フレーム・遷移のたびに走り、**ログに書く手段も報告する手段も持ちません**。書いた行の読み方は
[ページと取り込みのログ](/capture-ledger/ja/archive-ledger/#ページと取り込みのログ)にあります。

### サイト用の capture scripts（`sites`）

Capture script は 1 本ずつ `sites`（対象サイト）を持てます。小文字のホスト名の列で、IDN は punycode で書き、ポート・
scheme・`*` は書けません。対象サイトのある capture script は**サイト用の capture scripts**で、クロールの起点のどれかがそのホストに
あるときだけ走ります。照らすのは起点のホスト名との完全一致で、ポートは見ません。`example.com` と
`www.example.com` は別のホストです。対象サイトの無い capture script は、今までどおりどこでも走ります。対象サイトはバージョンの一部で、
`options` と同じく、変えたらバージョンが足されます。`import` が読む `catalog.json` の形は `capture-scripts/7`
（capture-scripts v0.15.0 で `category` が入った）と `capture-scripts/6`（capture-scripts v0.13.0 で、[クロールごとの値](#クロールごとの値)の
シークレットの宣言に、値を BrowserHive WARC に残すかの `archive` が入った）で、`import` はそれより前の形を断ります。
形の悪いホスト名や宣言も、DB に触る前に断ります。

`category` は、capture-workbench の新しいクロールの画面が capture script を畳む組（分類）です。書ける id は capture-scripts が持ち、
capture-ledger は形（英小文字で始まる英小文字・数字・`-`）だけを見ます。実行の順と同じくバージョンではなく id の性質で、`import` は
毎回 id の全てのバージョンに書きます。書いていない項目（と `/6` の catalog）は分類なしに戻り、手で足したバージョンは最新バージョンの分類を受け継ぎます。
`/6` の catalog に `category` を書いた物は断ります。

capture-scripts のサイト用の capture script の見本は `egov-law-search`（対象サイト `laws.e-gov.go.jp`・v0.4.0 から）です。
[e-Gov 法令検索](https://laws.e-gov.go.jp/)のページの中で、必須の変数 `query` の語で法令名を引き、件数と法令名を報告します。
起点が e-Gov 法令検索のクロールだけが既定で走らせ、ほかの起点では選ばれません（`query` を渡さなければ 400 です）。

決まりはクロールの単位で、起点で決まります。選ばれたサイト用の capture script は、そのクロールの全部のページで
走ります。リンクを辿って別のホストへ出たページでもです。だからサイト用の capture scripts は、冒頭で
`location.hostname` を見て、ほかのページでは何もせずに終わります。capture-scripts では `if (!onSite()) return;` と
書き、`pnpm run build` が `catalog.json` の `sites` をこの比較に書き込みます。`capture-scripts add` で入れる capture script は、
この比較を自分で書きます。

### クロールが固定するもの

`POST /api/crawls` は capture scripts を**始めるときに 1 度だけ**解決し、その結果 —— id・バージョン・phase・
source・sha256・options・対象サイト・宣言・アーカイブに残す物 —— をクロールの行に書きます。以後の段はそれをそのまま使い、
登録済みの capture scripts を引き直しません。長いクロールの途中でバージョンを足しても、後半のページで走るものは
変わりません。[クロールごとの値](#クロールごとの値)も同じように固定します。`variables` は値ごと、
`secrets` は名前を結んだ Windmill の変数の path と、値を BrowserHive WARC に残すかを。

| `scripts`                                                         | 走るもの                                                                                                               |
| ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| 省く                                                              | **有効な**各 id の最新バージョンのうち、対象サイトの無い物と、対象サイトが起点のホスト名を含む物を、カタログの順で     |
| `[{"catalog": "b"}, {"catalog": "a"}]`                            | そのとおり、**その並びで** —— 並びは指示の一部                                                                         |
| `[{"inline": {"name": "x", "phase": "behavior", "source": "…"}}]` | 書いた TS を `inline-x`・バージョン 1 で。登録はされない（下記）                                                       |
| `[]`                                                              | 何も走らない。「既定でよい」と「何も走らせない」は別の意思                                                             |
| 登録されていない id・同じ id の重ね                               | **400** で名指し（`ids`）。クロールは立たない                                                                          |
| 対象サイトが起点のどのホスト名も含まないサイト用の capture script | **400** `site scripts need a seed on their site` で名指し（`ids`、対象サイトは `hint` と `hints`）。クロールは立たない |
| 中身を隠せない組（[下記](#中身をアーカイブに残さない)）           | **400** で名指し（`ids`）。クロールは立たない                                                                          |
| 省いたのに、有効な capture scripts が全部ほかのホスト用           | **400** `no default scripts for these seeds`（`hint` と `hints` に並べる）。「capture scripts が無い」とは言わない     |

要素は、鍵が 1 つの object です（`catalog` か `inline` のどちらか）。

`GET /api/crawls/:id` が返すのは、登録済みの capture scripts は身元 —— id・バージョン・phase・sha256 —— と対象サイト、アーカイブに残す物
（`archive` と `alias`。[下記](#中身をアーカイブに残さない)）だけで、source は返しません。走ったバイト列はアーカイブ（`behaviors/custom.jsonl` と
`preload/scripts.jsonl`）と登録済みの capture script のバージョン（[バージョンを読む](#バージョンを読む)）に在ります。このクロール専用の script には `inline`（`name`・`phase`・
source の UTF-8 の大きさ `bytes`）も返しますが、ここでも source は返しません。[capture-workbench](https://github.com/uraitakahito/capture-workbench) は走行中の
クロールを数秒ごとに引き直し、source は 1 MiB まであり得るからです。source は
`GET /api/crawls/:id/inline/:name` が `{ name, phase, source, sha256 }` で返します。このクロール専用の script は登録されず、
アーカイブに在るのは変換後の JS なので、書いた物を取り戻せるのはこのエンドポイント（HTTP の method と path の組）だけです。登録済みの capture scripts には 404 を
返します。

型の検査で落ちたクロールの誤りは、`GET /api/crawls/:id/diagnostics` で読み直せます。capture-ledger は、そのクロールに
固定した capture scripts の写しを、webhook と同じ形で ts-compile-service に送り直します。flow の compile の段と
同じ組み合わせを検査するので、同じ誤りが、全部、行と列で返ります ——
`{ typescript, diagnostics: [{ script, line, col, code, message }] }`（capture scripts の外、型の lib の誤りは、
`script` の代わりに `file` を持ちます）。通る組み合わせなら `diagnostics` は空で、検査に使った
`hostTypes` も返します。このエンドポイントには `CAPTURE_LEDGER_TS_COMPILE_URL` が要り（capture-scheduler の compose が
ts-compile を host の `127.0.0.1:28080` に出しています）、無ければエンドポイントを出しません。何も書き換えず、
ts-compile-service しか呼ばないので GET で、許可はクロールのほかのエンドポイントと同じです。サービスに届かなければ
503 を返します。

`POST /api/crawls/:id/inline/:name/fix`（本文は `{}`）は、このクロール専用の script の型の誤りの直し方を Claude に訊き、
**同じ検査に通った直ししか返しません**。capture-ledger はまず組み合わせを検査し直してから、行番号つきの「このクロール専用の script」・
一緒に走る capture scripts（読むだけで、変えさせない）・誤り・受け皿の型（`host_types`）を Claude に渡し、
行の範囲の置き換えと、誤りごとの 1 行の理由を返させます。一緒に走る物のうち[中身を隠す capture scripts](#中身をアーカイブに残さない) は、
中身も誤りの文も渡さず、本数だけを言います。直す TS そのものは、隠す物でも渡します。置き換えを当て、`// @ts-nocheck`・`@ts-ignore`・
`@ts-expect-error`・`as any`・`: any` を足した案、`import` か `export` を足した案（module になり、黙って
走らなくなる）、元の行の半分（少なくとも 3 行は許す）を超えて置き換えた案は断り、ほかの capture scripts と
一緒に ts-compile-service で検査します。通らなければ、同じ会話に継ぎ足してもう 1 度だけ訊きます
（2 回まで）。ほかには何も送りません（ページの文字・変数の値・シークレットは送らない）。確かめるのは型だけで、
動きが変わっていないかは差分を読んで確かめてください。

| 答え                                                    | いつ                                                                             | Claude を呼んだか  |
| ------------------------------------------------------- | -------------------------------------------------------------------------------- | ------------------ |
| 200 `{ rounds, source, edits, notes, compiled, usage }` | 検査に通った直しがある（`edits` は置き換えた範囲ごとの `before` と `after`）     | 呼んだ             |
| 409 `scripts compile`                                   | いまの組み合わせが型を通る（直す物が無い）                                       | 呼ばない           |
| 422 `no errors in this inline script`                   | 誤りがこの capture script に無い（ほかの capture scripts か lib に在る）         | 呼ばない           |
| 429 `claude budget exhausted`                           | 組織がこの月の上限に届いた                                                       | 呼ばない           |
| 422 `no fix passed the checks`                          | 2 回で通らなかった（最後の誤りと、断った理由の `refusals`・`refusalHints` つき） | 呼んだ             |
| 422 `claude refused`                                    | 安全の判定で断られた                                                             | 呼んだ             |
| 502 `claude failed`・503 `ts-compile unreachable`       | API か ts-compile-service が答えなかった                                         | 呼んだかもしれない |

Claude を呼んだ頼みは、1 回ごとに表 `derivations` に 1 行残します（入力の digest・model・prompt のバージョン・
effort・回数・出力・usage・費用）。WACZ には書きません。組織ごとの月の上限は、その費用を足して数えます
（`CAPTURE_LEDGER_CLAUDE_BUDGET_USD`、既定 5）。上限は、予定の回の前回からの変化の要約（[定期実行](/capture-ledger/ja/schedules/)。
こちらはページの文字の差分を送ります）と、好きな 2 本の取り込みの差分の要約（`POST /api/archives/:id/changes/summary`。同じく差分を送ります）と分け合います。エンドポイントは `CAPTURE_LEDGER_ANTHROPIC_API_KEY` があるときだけ出し、
鍵があって `CAPTURE_LEDGER_TS_COMPILE_URL` が無ければ API は起動で止まります。答えの `usage` に token の数と
費用（`usd`）が載ります。

最初の段の報告が来ると、各要素に `jsSha256` と `compiledWith`（`{ typescript, hostTypes }`）も
付きます。その段が走らせた JavaScript の sha256 と、何で・何に向けて変換したか ——
ts-compile-service が答え、flow が報告（`POST /api/crawls/:id/pages` の `compiled`）で
運んだ物です。登録済みの capture scripts の `sha256` は TypeScript に打たれ、アーカイブに残るのは JavaScript。
その間を継ぐのがこの値で、capture-ledger が報告から写します。段ごとに同じ hash が来なければ 409 ——
走行中のクロールの下で変換サービスが替わったということです。報告が来る前はどちらも
`null` です。

### バージョンを読む

Capture scripts の source は、クロールを始められる人が HTTP で読めます。

| エンドポイント                                   | 返すもの                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/capture-scripts`                       | 各 id に 1 行（サイト用の capture scripts も、既定に入らない物も）: 既定で走るバージョン（有効なバージョンの中の最新）か、無ければ最新バージョンを `enabled: false` で。`id`・`version`・`phase`・`sha256`・`sites`・`params`・`archive`・`enabled`・`category`（無ければ null）。`scripts` を書かないクロールが走らせるのは、`enabled` の物のうち対象サイトの無い物と、起点のホストに合う物。行は既定の実行順（カタログの順で、カタログに無い物はその後ろに `id` 順） |
| `GET /api/capture-scripts/:id/versions`          | 1 つの id のバージョンの並び（新しい順）: `version`・`phase`・`sha256`・`sites`・`params`・`archive`・`enabled`・`bytes`・`createdAt`。source は返さない                                                                                                                                                                                                                                                                                                               |
| `GET /api/capture-scripts/:id/versions/:version` | 1 つのバージョンを丸ごと: 上に `id`・`source`・`options` を足した物。無効なバージョンも返す（過去のクロールが走らせた物）                                                                                                                                                                                                                                                                                                                                              |
| `GET /api/host-types`                            | `import` が写した、いちばん新しい受け皿の型: `version`・`sha256`・`createdAt`・`source`・`bytes`                                                                                                                                                                                                                                                                                                                                                                       |
| `POST /api/capture-scripts/check`                | 書きかけの TS の変数の宣言と誤り: `params`・`diagnostics`（[クロールごとの値](#クロールごとの値)）。ts-compile-service の宛先が無い配備には無い                                                                                                                                                                                                                                                                                                                        |

どれもクロールのエンドポイントと同じ問い（呼び出し元の組織のどれかに `can_submit`）を訊きます。名乗りが
無ければ 401 です。許可が無ければ、どれも何も無い時と同じ答えです: 名指しの無い一覧（`GET /api/capture-scripts`）は
200 の空の `scripts` で、クロール・予定・アーカイブの一覧と同じです。名指す物と、その下の一覧・検査・書き込み（バージョンの並び・
1 つのバージョン・受け皿の型・`POST /api/capture-scripts/check`）は 404 で、在らない id やバージョンと同じ答えです。バージョンが 1 以上の整数でなければ、
何より先に 400 です。`bytes` は UTF-8 の大きさです。`pnpm run capture-scripts show --version` は 1 つのバージョンのエンドポイントと
同じ関数で読みます。

**バージョンの番号は使い回されます。** `add` は最新バージョンの番号 + 1 を採るので、最新バージョンを消して足し直すと、同じ番号が
別の中身になります（capture-scheduler の e2e は毎回これをします）。あるバージョンがクロールの走らせた物かを
確かめるには、その `sha256` をクロールの物と比べます。

### このクロール専用の script

`scripts` の要素には、登録済みの capture script の名指しのほかに、このクロール専用の script（頼みの本文に書く TS）を置けます。

```json
{ "inline": { "name": "close-banner", "phase": "behavior", "source": "(() => {\n  …\n})();\n" } }
```

- **登録はされません。** capture-ledger はクロールの行の写しにだけ、`inline-<name>`・バージョン 1・options 空で
  固定します。sha256 は capture-ledger が `source` から打ちます（`capture_scripts` の生成列と同じ値）。写しの形は登録済みの capture scripts と
  同じなので、flow も変換も BrowserHive も区別しません。
- **`inline-` は、このクロール専用の script に取ってあります。** 登録済みの capture script の id には使えません（CLI の `add` と
  `import` が断り、DB の CHECK が最後に断ります）。アーカイブに残るのは id と JS だけなので、
  id の頭で、登録済みの capture script か、そのクロール専用の物かが分かります。
- **`name` は `^[a-z][a-z0-9-]*$` で、`inline-` と合わせて 64 字まで。** ts-compile-service の id と
  同じ綴りで、合わなければ `POST` が 400 で断ります。
- **書けるのは、strict の TypeScript として型が通る capture script です。** 段の最初に ts-compile-service が
  登録済みの capture scripts と一緒に型を検査し、1 本でも誤りがあれば段ごと落ちます（`error` に最初の診断が、capture-ledger の上限の 2,000 字まで残ります。
  全部を読み直すのは `GET /api/crawls/:id/diagnostics`）。
  IIFE で包んでください。同じ段の capture scripts は 1 つの program で検査されるので、top-level の名前は
  ほかの capture scripts や DOM の大域（`name` など）とぶつかります。`export` は `BH0006` で段ごと落ちます
  （ページでは構文エラーになり、何も走らないためです）。型の検査を外すなら、1 行目に `// @ts-nocheck`
  （構文は見ます）。
- **[Zod](https://zod.dev/) を読めます。** 先頭の文に `import { z } from "zod"` か `import * as z from "zod/mini"`
  を書きます。ts-compile-service が使う名前だけを JS に束ねるので、capture script ごとに 85 KB ほど増え（`zod/mini` は
  15 KB）、BrowserHive WACZ の `behaviors/custom.jsonl` にもその大きさで残ります。形が合わなくてもクロールは成功のままなので、
  `parse` より `safeParse` と `__bh.log.error` を使います。`preload` では使えません（`BH0004`）。
  書き方は capture-scripts の README の「Zod」。
- **`POST /api/crawls` の本文は、全体で 1 MiB までです。** 超えると、何かを検査する前に 413 で断ります。
- **`preload` には受け皿（`__bh`）がありません。** 型の上では見えますが、ページには在りません。

### 中身をアーカイブに残さない

アーカイブ（WACZ）には、ページに置いた JavaScript がそのまま残ります（`behaviors/custom.jsonl` と `preload/scripts.jsonl`）。
アーカイブを渡す相手に capture script の中身や名前を見せたくない時は、1 本ずつ「残さない」と頼めます。
その行には、名前の代わりに別名（`hidden-1` から、走らせる並びの順）が、JavaScript の代わりに指紋（`digest`）が残ります。
頼まない capture scripts は、今までどおり残ります。

| 頼み方                    | 書き方                                                                                                                                       |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| 登録済みの capture script | 登録の時に決める: `pnpm run capture-scripts add <id> --file <file> --archive digest`。バージョンの性質で、クロールを始める時には変えられない |
| このクロール専用の script | `inline` に `"archive": "digest"` を足す                                                                                                     |

`--archive` を省いた `add` と `import` は、最新バージョンの物を受け継ぎます。隠していた capture script の中身を直しても、隠したままです。
残す側に戻すには `--archive source` と書きます（バージョンが足されます）。

**隠す相手は、アーカイブを受け取った人までです。** capture-ledger の DB と API、Windmill の run の記録には、中身も名前も在ります。
クロールを始められる人は、登録済みのバージョンも、このクロール専用の script も今までどおり読めます。`GET /api/crawls/:id` は、
`scripts` の要素に `archive`（`source` か `digest`）と `alias`（別名。隠していなければ `null`）を返します。
[ページと取り込みのログ](/capture-ledger/ja/archive-ledger/#ページと取り込みのログ)の行は別名のままなので、これで元の名前に引き直します。

**capture script が自分で書いた字は隠れません。** `__bh.log`・`__bh.report` の中身、ページに足した要素、送った要求は、
そのままアーカイブに残ります。隠れるのは、コードと名前だけです。コードの一部が見えることもあります —— 構文の誤りの文はコードの中の
名前を引くことがあり、取り込みの経緯（`trace/events.jsonl`）には、要求を出した行の番号が在ります。コードを残さない時の決まりは
[BrowserHive WACZ Profile](https://uraitakahito.github.io/browserhive-specs/wacz-profile/1.32.0/ja/#withheld-sources) に在ります。

次の組は、始める前に 400 で断ります。

- 隠す capture script が `options` を持つ（`hidden scripts cannot have options`）。`options` は名前で引くので、別名では届きません。
  [クロールごとの値](#クロールごとの値)で渡してください。CLI の `add` も同じ理由で断ります。
- 同じ中身を、隠す物と隠さない物の両方で頼む（`the same source is both hidden and not hidden`）。隠さない側の行に中身が残ります。

#### ページに置いた原本を持つ

指紋は、クロールごと・1 本ごとに変わる乱数（16 進で 64 字）と、ページに置いた JavaScript から作ります。同じコードでも毎回違う値になるので、
アーカイブを見比べても、候補のコードを当てはめても、どのコードを置いたかは分かりません。乱数はクロールの行だけに在り、API は返しません。

flow は、変換の後・取り込みの前に、走らせる JavaScript（原本）を `POST /api/crawls/:id/hidden-scripts`
（`{ alias, sha256, source }`）で預けます。capture-ledger は中身が `sha256` と合うかを見て
[`hidden_script_sources`](/capture-ledger/ja/databases/hidden-script-sources/) に入れます。**預かったと答えるまで、取り込みは始まりません。**
同じ物は何度届いても同じ答えで、同じ別名に違う中身が届けば 409、終わったクロールには 404 です。

このための入力（`hidden_scripts`）を知るのは、capture-scheduler v0.46.0 からの flow です。古い flow は隠す capture scripts を
走らせず、段の報告にその分が無いので、capture-ledger が 400 で断ってクロールは `failed` で終わります。その段までに撮ったアーカイブに、
隠した中身は入りません。アーカイブの側は、BrowserHive v35.1.0 からです。

#### 後から示す

```sh
pnpm run capture-scripts disclose --crawl <クロールの id> --out ./disclosed --by "<出す人の名前>"
```

空の folder に、1 本につき原本（`hidden-1.js`）と乱数（`hidden-1.nonce`）を、それに別名・元の名前・バージョン・乱数・指紋・JavaScript だけの
SHA-256 を 1 行ずつ書いた `hidden-scripts.jsonl` を出します。受け取った人には、原本と乱数の file を渡します。`hidden-scripts.jsonl` は
どの本の乱数も持つので、渡さず、画面にも出しません。画面には、受け取った人が打つ確かめの命令が出ます。乱数は出ません。

```sh
cat hidden-1.nonce hidden-1.js | shasum -a 256
```

出た値が、アーカイブの `digest` の `sha256:` の後と同じなら、そのクロールがページに置いたのはそのコードです。
署名の在るアーカイブなら、署名を確かめれば、その `digest` が撮った後に書き換えられていないことも言えます。次の 2 つは、これでは示せません。

- 最後まで走ったこと。構文の誤りで 1 行も走らなかった物にも指紋は残ります。走ったかは、ページの取り込みのログで見ます
- 名前が合っていること。指紋に入るのは乱数とコードだけです

原本が 1 本でも届いていなければ、何も出しません。出したことは、誰が・いつ・どれを、
[`hidden_script_disclosures`](/capture-ledger/ja/databases/hidden-script-sources/#出した記録) に残ります。`--by` は申告で、確かめません。

**後から示せるのは、capture-ledger の DB が残っている間だけです。** 原本と乱数をそろえて持ち続けるのは、DB だけです。
Windmill の run の記録にも載りますが、いつまで残るかは Windmill の設定で決まるので、頼れません。**Windmill の run を見られる人は、
原本も乱数も読めます。** 見てよい人は、DB と同じに絞ります。DB のバックアップは、運用する側の責めです。
capture-ledger は原本と乱数を期限なしで持ち、消しません。

#### 中身の入ったアーカイブができてしまったら

隠すのを頼み忘れたクロールのアーカイブから、後で中身だけを消すことはできません（署名と digest が合わなくなります）。
渡す前なら、`--archive digest` で登録し直して撮り直し、前のクロールの WACZ とリプレイバンドルを保管庫から消します。WACZ の鍵は
`archives.object_key`、リプレイバンドルの鍵は `crawls.replay_bundle_key` に在ります。

### クロールごとの値

Capture scripts は、クロールごとに違う値 —— 検索語や、口座の鍵 —— を読めます。変数は capture scripts の中で宣言し、
シークレットは `params` で宣言します。

**変数**は source の `defineParams` で宣言します。`.optional()` の無い名前は必須です。

```ts
import { z } from "zod";

const { query } = defineParams(z.object({ query: z.string().min(1).describe("法令名の検索語") }));
```

`POST /api/crawls` の本文の `variables`（名前 → 文字列）で渡し、**記録に残ります**。クロールの行に固定され、段ごとに
運ばれ、BrowserHive がアーカイブの `settings.variables` に書き、`GET /api/crawls/:id` が返します。

**capture-ledger は行を立てる前に ts-compile-service に訊きます。** Capture scripts と、渡した変数の名前（値は送りません）を `/compile` に
送り、答えの宣言を行に固定します。必須の名前が足りなければ `400 missing variables` で、行も run も残りません。
判定は ts-compile-service の 1 か所です（`BH0001`）。宣言に無い名前も、宣言の形（`.min`・`.max`・`.length`・`z.enum`）に
合わない値も 400 です。ふつうの型の誤りはここでは断らず、行を立てて flow の compile の段で落とします（落ちた行から
「直し方を訊く」へ進むため）。宣言を読めない capture script（`BH0002`）が混ざるときも行を立て、同じ段で理由を残します。
書ける形は capture-scripts の README の「クロールごとの値」にあります。

登録済みの capture scripts の変数は `catalog.json` の `params` にも写され（`GET /api/capture-scripts` が `params` で返します）、
workbench はそれで欄を作ります。

```json
{
  "name": "query",
  "kind": "variable",
  "required": true,
  "summary": "法令名の検索語",
  "schema": { "type": "string", "minLength": 1 }
}
```

書きかけの TS の宣言は `POST /api/capture-scripts/check`（`{ source, phase }` → `{ params, diagnostics }`）で読めます。行を立てず、
値も受けません。`BH0001` は誤りに数えません（書いている最中の「まだ渡していない」は誤りではないので）。

**シークレット**（`kind: "secret"`）は、`catalog.json` の `params` か、このクロール専用の script に添える `params` で宣言します（変数は
ここには書けません）。本文に欄はありません。宣言が名前を Windmill の secret 変数
`f/waggle_secrets/<名前>` に結び、そこへは人が前もって置きます（`wmill variable add <値> f/waggle_secrets/<名前> --secret`。
置き場と手順は capture-scheduler の docs にあります）。クロールを始めるとき、capture-ledger は webhook と同じ URL と token で
Windmill に「在るか・secret か」を訊き、**値は読まずに**（`variables/get` に `decrypt_secret=false`）、
`{ path, editedAt }` を、宣言の `archive` と一緒に行に固定します。値を読むのは flow の `crawl_host` だけで、取り込みの
直前に読みます。値は capture-ledger にも webhook の本文にも `GET /api/crawls/:id` にも無く、アーカイブの `settings.secrets` に在るのは
名前だけです。Capture scripts が値を取り込みのログ（`__bh.log`・`__bh.report`・例外の文）に書いても、BrowserHive が
**長さに依らず** `***` に替えてから行に残すので、`.result.json` と 1 ページのログのエンドポイントにも在りません。
隠せるのは記録からだけで、ページの JS からは読めますし、値を受け取ったサイトには届いています。次の段を送る前に capture-ledger は
`editedAt` を読み直し、変わっていてもクロールは止めず、`rotated`（気づいた段と新しい時刻）に残します。

**BrowserHive WARC の中でも、値は既定で隠れます**（BrowserHive v29.0.0）。Capture scripts が値を通信に載せても（URL・見出し・本文）、
サイトが値を返しても、BrowserHive が WARC のレコードの中と外（文書の URL・ページの文字と題・写し・ツリー・`.links.json`）で
`***` に置き換えます。置き換えるのは値と、その符号化した形だけで、値から作った物（ハッシュ・暗号文）は追いません。値を
BrowserHive WARC に残したい宣言は、そう書きます。

```json
{
  "name": "api_token",
  "kind": "secret",
  "required": true,
  "summary": "サイトの API の鍵",
  "archive": "keep"
}
```

`archive` を書けるのはシークレットの宣言だけで、値は `"keep"` だけです。省けば隠します。capture-ledger は行に写し
（`crawls.secrets[<名前>].archive`）、段ごとに、値を残す名前を `secret_archive`（名前 → `"keep"`。無ければ `{}`）で送り、
`crawl_host` が BrowserHive の `secretArchive` に渡します。**載るのは、そのクロールが実際に送る名前だけです**。
`required` でなく Windmill に無いシークレットは送らず、その `keep` も送りません（BrowserHive は `secrets` に無い名前の
`secretArchive` を断り、クロールの取り込みが全部落ちるため）。`crawl_host` も、解いた名前だけを残します。どのシークレットを
残したかはアーカイブに残ります（`settings.secretArchive`）。

隠すシークレットが BrowserHive の決まりに外れれば、BrowserHive は撮る前に断り、文にはシークレットの名前だけを書きます
（値は書きません）。capture-ledger は値を見ないので、そのうち 2 つはクロールのページで初めて分かります（ページごとに BrowserHive の
400 で失敗する）。隠す値は 8 字以上（UTF-16 の code unit で数える）であること、取り込む URL（起点など）に値を書かないこと
です。短い値は `"keep"` にするか、長くします。3 つ目は capture-ledger が先に見ます。`CAPTURE_LEDGER_CAPTURE_FORMATS` に `webp`・
`html`・`mhtml` のある配備では、隠すシークレットを送るクロールは `400 formats that cannot hide secrets` です（`keep` の物は
通ります）。BrowserHive は web storage の値（`storageValues`）も隠すシークレットと一緒には撮りません。capture-ledger は
頼まず、BrowserHive の既定も無効ですが、BrowserHive の配備で有効にすると（`BROWSERHIVE_STORAGE_VALUES`）、そうした
クロールのページは全部失敗します。

名前は `^[a-z][a-z0-9_]*$` で 64 字まで、1 クロールの変数は 32 個まで、値は 4,096 字までの文字列です。
宣言に既定値は書けません。任意の変数とシークレットは、渡されなければ `undefined` で、capture scripts が自分のソースの既定に倒します。

| 答え                                                                              | いつ                                                                                                                      |
| --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `400 missing variables`（`names`・`diagnostics`）                                 | 必須の変数が渡されていない（`diagnostics` は `BH0001` の行と列）                                                          |
| `400 invalid variables`（`names`・`hint`・`hints`）                               | 値が宣言の形に合わない（`.min` に足りない字数、`z.enum` に無い字など）                                                    |
| `400 unknown variables`（`names`）                                                | どの capture script も宣言していない名前を渡した（宣言を読めない capture script が在れば見ない）                          |
| `400 secrets cannot be passed as variables`（`names`）                            | シークレットとして宣言された名前を変数で渡した —— アーカイブに値が残ってしまう                                            |
| `400 conflicting params`（`names`）                                               | 同じ名前を、別々の capture script が別の種類か別の形で宣言している。シークレットの値を片方は残し（`archive`）、片方は隠す |
| `400 invalid params`（`script`・`hint`・`hints`）                                 | このクロール専用の script の `params` が宣言の決まり（`import` と同じ）に合わない。変数は書けない                         |
| `503 ts-compile unreachable`                                                      | ts-compile-service に訊けない（400・409 の答えも含む。バージョンのずれはログの本文で分かる）。何も始めない                |
| `400 unknown secrets`（`secrets: [{ name, path, declaredBy }]`・`hint`・`hints`） | `required` のシークレットが Windmill に無い。`required` でない物が無ければ渡さないだけ                                    |
| `400 not a secret variable`（`secrets`）                                          | Windmill に在るが secret の印が無い                                                                                       |
| `400 secrets need the windmill webhook`（`names`）                                | シークレットを宣言した capture script が在るのに、この配備の webhook の URL が flow の物でない                            |
| `503 windmill unreachable`                                                        | Windmill に訊けなかった。何も始めない                                                                                     |
| `400 formats that cannot hide secrets`（`formats`・`names`・`hint`・`hints`）     | クロールが送るシークレットに隠す物が在り、この配備の形式に `webp`・`html`・`mhtml` がある                                 |

どれもクロールは立ちません。`GET /api/crawls/:id` は `variables`（値ごと）と `secrets`
（`[{ name, path, editedAt, rotated, archive }]`。名前順。`archive` は値を BrowserHive WARC に残すなら `"keep"`、隠すなら `null`）を返します。

### 断りの文を、人にもプログラムにも（`hint`・`hints`）

`hint` のある断りには、`hints` も付きます。`hint` は人に見せる日本語の文で、字は今までと変わりません。
`hints` は同じ内容を文ごとに分けた `[{ key, params, text }]` です。クライアント（capture-workbench など）が、
日本語の字を見分けずに、自分の言語で同じ文を書けるようにするための欄です。

| 欄       | 入る物                                                                                                                                                                                       |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `text`   | `hint` に出ているとおりの文。`hint` が複数の文を `/` で繋いでいるときは、文ごとに 1 つ                                                                                                       |
| `key`    | 文の種類の名前。`<まとまり>.<意味>` の形（`params.duplicateName`・`variables.tooShort`）。訳す物でない文（打つ命令の例・capture scripts の id と対象サイト・library が書いた文）には付かない |
| `params` | 文に埋めた値の全部を、名前ごとに。文字列・数・文字列の配列（引用符つきで埋めた値は、引用符ごとの文字列）。埋めた値の無い文には付かない                                                       |

```json
{
  "error": "invalid variables",
  "names": ["query"],
  "hint": "query は 1 字以上",
  "hints": [
    {
      "key": "variables.tooShort",
      "params": { "name": "query", "min": 1 },
      "text": "query は 1 字以上"
    }
  ]
}
```

鍵と、鍵ごとの値の名前の一覧は、コードの中の 1 つの表（`src/types/hint.ts` の `HINT_KEYS`）です。
これは読む側との約束で、一度出した鍵と値の名前は変えません（`text` の字は直すことがあります）。
直し方のエンドポイントの 422 `no fix passed the checks` も、断った理由を同じ形で返します。`refusals` が文、
`refusalHints` が同じ並びの組です。

## capture-ledger がいまも決めないもの

以前の CLI は BrowserHive の `CaptureRequest` のフィールドそれぞれに旗を対応させていました
（`--device-pixel-ratios` / `--operation-delay-ms` / `--dismiss-banners` /
`--accept-language` / `--session`）。**これらはもう存在しません。** `captureFormats`・
`signing`・上の capture scripts とそのクロールごとの値（`variables` と宣言したシークレット）・
`userAgent`・`recordRandom` を除けば、capture-ledger はページの描き方について何も送りません
—— 送らないものはすべて、その BrowserHive サーバの設定どおりになります（意味は
BrowserHive 自身のドキュメントが定義します）。

## 呼び出し元がクロールごとに渡せるもの

相手への当たり方と範囲を、`POST /api/crawls` のボディで渡せます
（[アーカイブの記録](/capture-ledger/ja/archive-ledger/#リンクを辿る)を参照）。

| フィールド        | 既定                                                                             | 意味                                                                             |
| ----------------- | -------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `rules`           | `[{ "follow": "same-origin" }]`                                                  | どのリンクを撮って辿り、撮るだけにし、落とすか                                   |
| `maxDepth`        | 2                                                                                | どこまで辿るか                                                                   |
| `maxPages`        | 30。ただし起点の数は下回らない                                                   | 総ページ数                                                                       |
| `perHostDelayMs`  | 2000                                                                             | 同じホストのページ間の間隔                                                       |
| `hostParallelism` | 4                                                                                | 同時に触るホストの数                                                             |
| `scripts`         | 有効な各 id の最新バージョン（ほかのホスト用のサイト用の capture script を除く） | ページの中で走らせるもの（上記）                                                 |
| `variables`       | 無し                                                                             | 選んだ capture scripts が宣言した、クロールごとの値（[上記](#クロールごとの値)） |
| `userAgent`       | 無し（ブラウザの字のまま）                                                       | 送る `User-Agent`（[下記](#クロールごとの-user-agent)）                          |
| `recordRandom`    | `false`                                                                          | ページの JS が受け取った乱数を記録するか（[下記](#乱数を記録する)）              |

知らないキーは黙って落とさず **400** で返します。

### クロールごとの User-Agent

`userAgent` は、そのクロールで送る `User-Agent` です。省くか空白だけなら、ブラウザの字（`HeadlessChrome` を含み、断るサイトがあります）のまま送ります。
`{chrome}` はブラウザの字から Headless を外した物を指すので、`{chrome} BrowserHive` はブラウザを上げても古くなりません。解くのは BrowserHive で、capture-ledger は打った字のまま持ちます。
`GET /api/crawls/:id` はその字を返し（頼まなければ `null`）、実際に送った字はアーカイブの `settings.userAgent` に残ります。

形は BrowserHive の契約と同じです。合わなければ `400 userAgent must be printable ASCII, at most 512 characters` で断ります。字の中身は頼む人が決めます。

`BrowserHive` の語は 2 つのことを変えます。相手のサイトが BrowserHive が撮ったと分かるのは、字にこの語があるときだけです（`{chrome}` だけなら普通の Chrome と同じ字です）。robots.txt の読み方も決まります。語として含めば `BrowserHive` の名前で（その組が先で、無ければ `*`）、含まなければ `*` で照らします（`NotBrowserHiveAtAll` は語として含みません）。

### 乱数を記録する

`recordRandom: true` を渡すと、BrowserHive はページの JS が受け取った乱数（`Math.random`・`crypto.getRandomValues`・
`crypto.randomUUID` の値）を値を変えずに記録し、BrowserHive WACZ の `random/values.jsonl` に残します
（[BrowserHive WACZ Profile](https://uraitakahito.github.io/browserhive-specs/wacz-profile/1.26.0/ja/) 1.26.0）。省けば `false` で、
BrowserHive は乱数を記録するための物をページに入れません。`true` なら、乱数を記録するスクリプトをページの JS より先に（上の capture scripts よりも先に）入れます。

乱数の記録を残す先は BrowserHive WACZ だけです。`CAPTURE_LEDGER_CAPTURE_FORMATS` に `wacz` の無い配備では、
`400 recordRandom needs wacz in CAPTURE_LEDGER_CAPTURE_FORMATS` で断り、行を作りません。頼んだかはクロールの行
（`crawls.record_random`）に残り、`GET /api/crawls/:id` が返します。定期実行の予定も、固定した撮り方の一部として持ちます
（この欄より前に作った予定は `false` と読みます）。取り込みごとに記録した乱数の数は、その取り込みの経緯（`capture.random`。
[アーカイブの記録](/capture-ledger/ja/archive-ledger/#取り込みの経緯)を参照）に在ります。

BrowserHive へは flow の入力 `record_random` で届きます。読むのは capture-scheduler v0.41.0 からの flow です。古い flow は
黙って捨て、ページは乱数を記録せずに撮られます。

前回からの変化で回どうしを組にする撮り方の digest には入れません。乱数を記録してもページは変わらないので、記録し始めた回も前の回と比べます。
