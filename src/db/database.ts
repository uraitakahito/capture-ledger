/**
 * Kysely のデータベース型定義。
 *
 * Kysely の client が触るすべてのテーブルの列について、唯一の出どころ。
 * client は `Kysely<Database>` を通してこれを参照するので、
 * `insertInto` / `selectFrom` に型検査が効き、`CamelCasePlugin` が TS 側の
 * camelCase (`urlHash`) を DB 側の snake_case (`url_hash`) へ自動で写せる。
 */
import type { ColumnType, Generated, GeneratedAlways } from "kysely";
import type { StoredLevel } from "../crawl/launch.js";
import type { CrawlBody, PreparedCrawl } from "../crawl/prepare.js";

/**
 * BrowserHive が実際に生んだ WACZ 1 本。運ぶのは在り処と来歴だけ ——
 * 誰が読めるかは関係であり、関係は OpenFGA に在る。
 */
export interface ArchivesTable {
  id: Generated<string>;
  taskId: string;
  correlationId: string | null;
  bucket: string;
  objectKey: string;
  sourceUrl: string;
  /**
   * GENERATED ALWAYS AS (digest(source_url, 'sha256')) STORED —— 書き込むことはない (`042`)。同じ URL の取り込みを
   * 引く索引の鍵 (`changes/history.ts`)。
   */
  sourceUrlHash: GeneratedAlways<Buffer>;
  labels: ColumnType<string[], string[] | undefined, string[]>;
  waczComplete: boolean | null;
  /** wacz-auth の署名を持って出たか。NULL は「求めていない」。`005` を見ること。 */
  signed: boolean | null;
  /** 全文検索の索引に載せた時刻。NULL は「まだ」。`009` を見ること。 */
  indexedAt: ColumnType<Date | null, string | null | undefined, string | null>;
  capturedAt: ColumnType<Date, string, string>;
  createdAt: ColumnType<Date, string | undefined, never>;
  /**
   * どのクロールの取り込みか (`027`)。受けるときに入れる (`archive/admit.ts`)。NULL は 027 より前の行か、
   * クロールの外の取り込み。更新するのは作り直しの道具だけ (027 より前の行をクロールに繋ぐ)。
   */
  crawlId: ColumnType<string | null, string | null, string>;
  /** WACZ のファイル全体の sha256 (16 進の小文字)。検めたときに入る (`027`)。 */
  waczSha256: ColumnType<string | null, never, string>;
  /** WACZ の大きさ。bigint なので node-pg は文字列で返す。 */
  waczBytes: ColumnType<string | null, never, number>;
  /** 記録が 0 の WACZ (索引が空、または `waczStats.totalRecorded` が 0)。合本から外す (`027`)。 */
  indexEmpty: ColumnType<boolean | null, never, boolean>;
  /** 検めた時刻。NULL は「まだ」。検めた行は上の 3 つを必ず持つ (CHECK)。 */
  inspectedAt: ColumnType<Date | null, never, string>;
  /** その WACZ が最初に入った合本のバージョン (`027`)。 */
  replayBundleRev: ColumnType<number | null, never, number>;
  /** 撮った BrowserHive のバージョン (`035`。BrowserHive WACZ の `datapackage.json` の `browserhive:capture.build.version`)。検めたときに入る。 */
  browserhiveVersion: ColumnType<string | null, never, string | null>;
  /** 撮った Chrome のバージョン (`035`。同じく `browser.product`)。 */
  browserVersion: ColumnType<string | null, never, string | null>;
  /**
   * 節目のスクリーンショットについて検めた時刻 (`041`)。NULL は「まだ」。検めたが `datapackage.json` に欄が
   * 無い WACZ は、これが在って `archive_screenshots` の行が 0。
   */
  screenshotsRecordedAt: ColumnType<Date | null, never, string>;
}

/**
 * 節目のスクリーンショット 1 つの在り処 (`041`。`archive/stage-screenshots.ts`)。主キーは (archiveId, stage)。
 * 位置・理由・問題の 3 つの形のどれか 1 つ (CHECK)。
 */
export interface ArchiveScreenshotsTable {
  archiveId: string;
  stage: string;
  skipped: string | null;
  /** WACZ のオブジェクトの中の位置。bigint なので node-pg は文字列で返す。 */
  waczOffset: ColumnType<string | null, number | null, never>;
  waczLength: number | null;
  bytes: number | null;
  recordId: string | null;
  problem: string | null;
}

/**
 * WACZ の `pages/pages.jsonl` のページの行 1 つ (`027`)。合本の `pages.json` はここから組む。
 * 主キーは (archiveId, ordinal)。`pageId` は行の `id`。
 */
export interface ArchivePagesTable {
  archiveId: string;
  ordinal: number;
  pageId: string | null;
  url: string;
  ts: string | null;
  title: string | null;
  stage: string | null;
  /** 正規化した URL。文書の行だけが持つ (写しの行は空)。 */
  keys: ColumnType<string[], string[], never>;
  /** 文字 (`text`) の sha256 (`035`)。文字の無い行は NULL。前回からの変化は、これが同じなら WACZ を開かない。 */
  textSha256: ColumnType<string | null, string | null | undefined, string | null>;
  /** 文字の長さ (UTF-16 の数。`035`)。 */
  textChars: ColumnType<number | null, number | null | undefined, number | null>;
  /** 伏せた理由 (`textWithheld`。`035`)。伏せた行は比べない。 */
  textWithheld: ColumnType<string | null, string | null | undefined, string | null>;
}

/** 再生の確かめの状態 (`058`)。 */
export type FidelityCheckState = "checking" | "retry" | "done" | "failed";
/** 再生の確かめの判定。「同じ」「違いあり」「判じられない」。 */
export type FidelityVerdict = "same" | "differs" | "undetermined";

/**
 * 再生の確かめの仕事と結果 (`058`。`fidelity/worker.ts`)。主キーは (archiveId, viewer, judge)。
 * 判定と `checkedAt` は `done` の行だけ、`leaseUntil` は `checking` の行だけが持つ (CHECK)。
 */
export interface ArchiveFidelityChecksTable {
  archiveId: string;
  /** 確かめのバージョン: ビューアの tag と、判定の決まりのバージョン。 */
  viewer: string;
  judge: number;
  state: FidelityCheckState;
  /** 今の試行。行を書き換える所は、どれもこれを照らす。 */
  attemptId: string;
  attempts: ColumnType<number, number | undefined, number>;
  firstFailedAt: ColumnType<Date | null, string | null | undefined, string | null>;
  leaseUntil: ColumnType<Date | null, string | null | undefined, string | null>;
  nextAttemptAt: ColumnType<Date, string | undefined, string>;
  error: string | null;
  verdict: FidelityVerdict | null;
  reason: string | null;
  differentPixels: number | null;
  comparedRatio: number | null;
  differentRatio: number | null;
  failedRequests: number | null;
  details: ColumnType<Record<string, unknown> | null, string | null | undefined, string | null>;
  checkedAt: ColumnType<Date | null, string | null | undefined, string | null>;
  /** bigint なので node-pg は文字列で返す。 */
  captureOffset: ColumnType<string | null, number | null | undefined, number | null>;
  captureLength: number | null;
  replayKey: string | null;
  diffKey: string | null;
  createdAt: ColumnType<Date, string | undefined, never>;
  updatedAt: ColumnType<Date, string | undefined, string>;
}

/** 前回からの変化の、予定の回ごとの状態 (`036`)。 */
export type CrawlChangeState =
  | "comparing"
  | "no_previous"
  | "unchanged"
  | "diffed"
  | "summarizing"
  | "summarized"
  | "budget_wait"
  | "failed";

/** 要約の重さ。`none` < `minor` < `content`。 */
export type ChangeSignificance = "none" | "minor" | "content";

/** 前回からの変化の、予定の回 1 本 (`036`・CAPTURE-167)。周回 (`changes/worker.ts`) が作り、進める。 */
export interface CrawlChangesTable {
  crawlId: string;
  scheduleId: string;
  orgId: string;
  prevCrawlId: string | null;
  state: CrawlChangeState;
  pagesCompared: ColumnType<number, number | undefined, number>;
  pagesChanged: ColumnType<number, number | undefined, number>;
  significance: ChangeSignificance | null;
  headline: string | null;
  attempts: ColumnType<number, number | undefined, number>;
  nextAttemptAt: ColumnType<Date, string | undefined, string>;
  leaseUntil: ColumnType<Date | null, string | null | undefined, string | null>;
  derivationId: string | null;
  error: string | null;
  createdAt: ColumnType<Date, string | undefined, never>;
  updatedAt: ColumnType<Date, string | undefined, string>;
}

/**
 * 前回からの変化の、ページ 1 つの差分 (`035`・CAPTURE-167)。Claude なしで 2 本の WACZ から作り直せる物だけを持つ
 * (`changes/change-of.ts`)。要約は派生の層 (`derivations`) に分けて残す。主キーは (crawlId, url)。
 */
export interface PageChangesTable {
  crawlId: string;
  prevCrawlId: string;
  url: string;
  archiveId: string | null;
  prevArchiveId: string | null;
  /** 比べた行の時点。文書の行なら null。 */
  stage: string | null;
  /** `diffed` は差分を作れた組、`prev_missing` は前の回の WACZ が保管庫に無く作れなかった組。 */
  state: "diffed" | "prev_missing";
  added: number;
  removed: number;
  hunks: ColumnType<string[][], string, never>;
  diffVersion: number;
  createdAt: ColumnType<Date, string | undefined, never>;
}

/**
 * 未処理の OpenFGA への書き込み。属するアーカイブの行と同じトランザクションで
 * 記録される。`003-create-fga-outbox` を見ること。
 */
export interface FgaOutboxTable {
  // BIGSERIAL —— node-pg は精度を落とさないために int8 を `string` で返す。
  id: Generated<string>;
  // OpenFGA への書き込みリクエスト 1 つ分そのまま: `{ writes: [...] }`。
  payload: ColumnType<unknown, string, string>;
  createdAt: ColumnType<Date, string | undefined, never>;
  processedAt: ColumnType<Date | null, string | null | undefined, string | null>;
  attempts: ColumnType<number, number | undefined, number>;
  lastError: ColumnType<string | null, string | null | undefined, string | null>;
}

/** その取り込みがどの組織のために投げられたか。`004` を見ること。 */
export interface CaptureSubmissionsTable {
  taskId: string;
  correlationId: string | null;
  orgId: string;
  submittedBy: string | null;
  submittedAt: ColumnType<Date, string | undefined, never>;
  /** 結果 manifest の鍵 (bucket を除く)。段の報告が運んだもの。`014`。 */
  manifestKey: string | null;
  /** manifest を書けなかった、または capture-ledger に読めない場所だった理由。`014`。 */
  manifestError: string | null;
}

/**
 * リンクを辿る取り込み 1 本。走行中の行は部分 unique index により高々 1 つ。`007` を見ること。
 */
export interface CrawlsTable {
  id: string;
  /** 出発点。1 本以上。起点からの範囲は、このどれかと比べて決まる (`crawl/scope.ts`)。 */
  seeds: string[];
  /**
   * どのリンクを辿り、撮り、落とすか。**上から当て、最初に当たった規則が勝つ** (`crawl/rules.ts`・`022`)。
   * 始めたときに読んだ形 (前方一致は正規化した URL) で固定し、後から書き換えない。
   *
   * 書くときは JSON の文字列 (`captureScripts` と同じ扱い)。
   */
  rules: ColumnType<CrawlRule[], string, never>;
  maxDepth: number;
  maxPages: number;
  perHostDelayMs: number;
  hostParallelism: number;
  orgId: string;
  requestedBy: string;
  /**
   * 始めた時の読める名前 (`044`)。人はトークンの `username`、機械は app client の名前。**表示のための物** ——
   * 許可と `owner` tuple は `requestedBy` で書く。定期の回は予定を作った者の名前 (`045`。それより前に作った予定は NULL)。
   * `044` より前の行・ヘッダの経路は NULL。後から書き換えない。
   * (申告の名前 `requestedSessionName` だけは、ヘッダの経路でも見出しを送れば残る。)
   */
  requestedByName: ColumnType<string | null, string | null | undefined, never>;
  /** どの app client から来たか (`044`。受ける一覧に書いた名前)。分からなければ NULL。後から書き換えない。 */
  requestedClient: ColumnType<string | null, string | null | undefined, never>;
  /**
   * 呼び手が見出し `X-Capture-ledger-Session-Name` で申告したセッションの名前 (`044` で足し、
   * `050` で今の名に改めた)。**確かめていない** —— 誰でも好きな名前を書ける。画面は「申告」と書いて出す。無ければ NULL。後から書き換えない。
   */
  requestedSessionName: ColumnType<string | null, string | null | undefined, never>;
  /**
   * この回の「いま撮る」を押した主体と、その読める名前 (`045`)。**主体 (`requestedBy`) は予定を作った主体のまま** ——
   * 予定の中身は作った主体の名前で解く。期限の回・手で始めたクロール・`045` より前の行は NULL。後から書き換えない。
   */
  runRequestedBy: ColumnType<string | null, string | null | undefined, never>;
  runRequestedByName: ColumnType<string | null, string | null | undefined, never>;
  /**
   * このクロールがページの中で走らせるもの。**解決済み・並びが実行順**で、
   * 登録済みの capture scripts (`capture_scripts`) を引き直すことはしない —— 途中でバージョンが足されても、同じクロールの
   * 前半と後半で違うコードが走ることは無い (`018` を見ること)。
   *
   * 書くときは JSON の文字列 (`fgaOutbox.payload` と同じ扱い)。
   */
  captureScripts: ColumnType<CrawlScript[], string | undefined, string>;
  /**
   * 頼みで渡された変数 (名前 → 文字列。`024`)。Capture scripts の宣言 (`params`) に照らして受け、行に固定する。
   * 段ごとに flow へ運ばれ、BrowserHive が `datapackage.json` の `browserhive:capture.settings.variables` に**値を書く**。
   *
   * 書くときは JSON の文字列 (`captureScripts` と同じ扱い)。後から書き換えない。
   */
  variables: ColumnType<Record<string, string>, string, never>;
  /**
   * 頼まれた User-Agent (`031`)。打った字のままで、`{chrome}` は解かない。`null` は「指定なし」。
   * 段ごとに flow へ運ばれる。後から書き換えない。
   */
  userAgent: ColumnType<string | null, string | null, never>;
  /**
   * ページの JS が受け取った乱数を BrowserHive に記録させるか (`040`)。段ごとに flow へ運ばれる。既に在った行は false。
   * 後から書き換えない。
   */
  recordRandom: ColumnType<boolean, boolean | undefined, never>;
  /**
   * 宣言で結んだシークレット (名前 → path と `edited_at`。`024`)。**値は持たない** —— 解くのは flow の
   * `crawl_host` で、capture-ledger が持つのは Windmill の変数の path と、始めたときの更新時刻と、値を BrowserHive WARC に残すか
   * (宣言の `archive`) だけ。段を送るたびに読み直し、変わっていれば `rotated` を書き足す (`CrawlSecret`)。
   *
   * 書くときは JSON の文字列。
   */
  secrets: ColumnType<Record<string, CrawlSecret>, string, string>;
  state: CrawlState;
  // 走行中は NULL。なぜ終わったかが入る。
  stopReason: ColumnType<
    CrawlStopReason | null,
    CrawlStopReason | null | undefined,
    CrawlStopReason | null
  >;
  startedAt: ColumnType<Date, string | undefined, never>;
  finishedAt: ColumnType<Date | null, string | null | undefined, string | null>;
  // 撮ったページのリンクのうち規則が通した数。起点は数えないので、`pagesCaptured` との差は落とした数にならない。
  pagesDiscovered: ColumnType<number, number | undefined, number>;
  // 撮れたページの数 (起点も数える)。0 のまま締めたクロールは failed (`succeeded` は 1 枚以上撮れた行だけ)。
  pagesCaptured: ColumnType<number, number | undefined, number>;
  error: ColumnType<string | null, string | null | undefined, string | null>;
  /**
   * `error` の文の鍵と、埋めた値 (`048`・`i18n/messages.ts`)。**鍵の表 (`MESSAGE_KEYS`) の文にだけ入る** (いまは、
   * 1 枚も撮れずに終わった時の文) —— flow が報告した文・人が打った字・capture-ledger のほかの決まった文
   * (`crawl/launch.ts`・`schedules/tick.ts` の英語の文) は null のままで、`error` の字をそのまま返す。鍵の在る行は、返す時に、頼みの言語の辞書で組む (`i18n/locale.ts`)。
   *
   * 値を書くときは JSON の文字列 (`captureScripts` と同じ扱い)。
   */
  errorKey: ColumnType<string | null, string | null | undefined, string | null>;
  errorParams: ColumnType<
    Record<string, string | number> | null,
    string | null | undefined,
    string | null
  >;
  /**
   * 成果物を置いた場所の接頭辞 (`org/<orgId>/<YYYY-MM>/`)。**置く側 (受け取り先) が読む
   * 唯一の出どころ。** 探す側 (段の登録と reconcile) は読まない —— 報告が運んだ manifest の場所
   * (`capture_submissions.manifest_key`・`014`) を読む。
   *
   * 更新側が `never` なのは、後から書き換えないから —— これは設定ではなく、
   * 既に置いた場所という事実。NULL は「記録が無い」であって「平ら」ではない。
   * 詳しくは `013`。
   */
  artifactKeyPrefix: ColumnType<string | null, string | null | undefined, never>;
  /**
   * 最後に投げた段の Windmill の job と、その段の深さ。段は 1 つずつ別の run として投げられ、
   * 失敗はいつも最後に投げた段で起きるので、辿る先はこの 1 つで足りる (`016`)。
   * Windmill が id を返さなかったら NULL。
   */
  lastJobId: ColumnType<string | null, string | null | undefined, string | null>;
  lastJobDepth: ColumnType<number | null, number | null | undefined, number | null>;
  /**
   * 合本のバージョンの払い出し (`027`)。次に払い出すバージョンで、合本を作るたびに行の更新で 1 つ進める。
   */
  replayBundleNextRev: ColumnType<number, never, number>;
  /**
   * capture-ledger が指す合本 (書き終えたバージョンのうち最も大きい物) のバージョン・`replay.json` の鍵・ページの数・書いた時刻 (`027`)。
   * **前へだけ進める** —— 書き終えたバージョンがいまより大きいときだけ差し替える (`replay-bundle/write.ts`)。
   */
  replayBundleRev: ColumnType<number | null, never, number>;
  replayBundleKey: ColumnType<string | null, never, string>;
  replayBundlePages: ColumnType<number | null, never, number>;
  replayBundleBuiltAt: ColumnType<Date | null, never, string>;
  /** 合本を書けなかった理由。次に書けたら消す。クロールは止めない (`027`)。 */
  replayBundleError: ColumnType<string | null, never, string | null>;
  /**
   * 署名した合本のバージョンのうち最も大きい物と、その `replay-digest.json` の鍵 (`028`)。**capture-ledger が指すバージョンとは別に持ち、
   * 前へだけ進める**。2 つは一緒に書く (両方 NULL か両方に値。CHECK)。
   */
  replayBundleSignedRev: ColumnType<number | null, never, number>;
  replayBundleDigestKey: ColumnType<string | null, never, string>;
  /**
   * capture-ledger が指すバージョンに署名しなかった (できなかった) 理由 (`028`)。指すバージョンと同じ UPDATE で書く。走っているクロールのバージョンと、
   * 署名の設定が無い配備では NULL。
   */
  replayBundleSignError: ColumnType<string | null, never, string | null>;
  /** どの予定の回か (`032`)。手で始めたクロールは NULL。 */
  scheduleId: ColumnType<string | null, string | null | undefined, never>;
  /** 本来の時刻 (`032`)。「いま撮る」と手で始めたクロールは NULL。 */
  scheduledFor: ColumnType<Date | null, string | null | undefined, never>;
  /** 1 回にまとめた欠けの数 (`032`)。 */
  scheduleMissed: ColumnType<number, number | undefined, never>;
  /**
   * 撮り方の digest (`035`・`crawl/recipe-digest.ts`)。前回からの変化は、同じ予定でこれが同じ回どうしだけを比べる。
   * 埋める前の古い行は NULL (組にしない)。
   */
  recipeSha256: ColumnType<string | null, string | null | undefined, string>;
  /**
   * リンクを 1 本ずつ記録し始めた時刻 (`039`・`crawl_links`)。NULL は「記録が無いクロール」 —— リンクが 0 本の
   * クロールは、行が無くてもここが立つ。
   */
  linksRecordedAt: ColumnType<Date | null, never, string | null>;
  /**
   * robots.txt の例外の資格 (`047`・`exemptions/eligibility.ts`)。始める時に 1 度決めて残し、段ごとに効く行を引くときに
   * 読む (`exemptions/dispatch.ts`)。書かなければ `none` (どの行も当てない)。後から書き換えない。
   */
  exemptionEligibility: ColumnType<ExemptionEligibility, ExemptionEligibility | undefined, never>;
}

/**
 * クロールに、robots.txt の例外のどの行を当ててよいか (`047`)。`none` はどの行も当てない、`machine` は
 * `applies_to = 'all'` の行だけ、`human` は全ての行。
 */
export type ExemptionEligibility = "none" | "machine" | "human";

/** 解決して固定した撮り方 (`032`)。シークレットは宣言だけを持ち、回ごとに Windmill へ訊き直す。 */
export type ScheduleRecipe = Omit<PreparedCrawl, "kind" | "secrets" | "recordRandom"> & {
  /** `040` より前に作った予定の行には無い。読むときは false (`schedules/tick.ts`)。 */
  recordRandom?: boolean;
};

/** 定期実行の予定 (`032`)。回は `crawls` の行そのもので、回だけの表は無い。 */
export interface CrawlSchedulesTable {
  id: string;
  orgId: string;
  name: string;
  /** 5 欄の cron の式。 */
  cron: string;
  timezone: ColumnType<string, string | undefined, never>;
  enabled: ColumnType<boolean, boolean | undefined, boolean>;
  /** 次の期限。回を始めたときと再開のときに進める。 */
  nextRunAt: ColumnType<Date, string, string>;
  /** 「いま撮る」の頼み。周回が始めたら消す。 */
  runRequestedAt: ColumnType<Date | null, string | null | undefined, string | null>;
  /**
   * 待っている「いま撮る」を押した主体と、その読める名前 (`045`)。`runRequestedAt` と一緒に立て、一緒に消す。
   * 始まった回の行 (`crawls.runRequestedBy`) に写る。表示のための物。
   */
  runRequestedBy: ColumnType<string | null, string | null | undefined, string | null>;
  runRequestedByName: ColumnType<string | null, string | null | undefined, string | null>;
  /** form の中身。`POST /api/crawls` と同じ形で、「固定し直す」が読み直す。 */
  request: ColumnType<CrawlBody, string, never>;
  recipe: ColumnType<ScheduleRecipe, string, string>;
  pinnedAt: ColumnType<Date, string, string>;
  createdBy: string;
  /** 作った時の読める名前 (`045`)。回の `requestedByName` に写る。`045` より前の行とヘッダの経路は NULL。 */
  createdByName: ColumnType<string | null, string | null | undefined, never>;
  createdAt: ColumnType<Date, string | undefined, never>;
  /** 消した時刻。行は残す (クロールの行に名前を出すため)。 */
  deletedAt: ColumnType<Date | null, never, string>;
}

/**
 * 走らせるもの 1 本。**`capture_scripts` の行から解決した写し**で、`crawls.capture_scripts` と、そこから
 * flow へ渡す本文に、同じ形で出る。
 *
 * `source` は TypeScript で、`sha256` は `capture_scripts` の生成列 (その TS の hash) をそのまま運ぶ。
 * これと `source` を照合するのは ts-compile-service で、食い違えば 409 で拒む —— 運ぶ途中で
 * 入れ替わっていないか、だけを見る。BrowserHive が照らすのは変換後の JS とその hash で、
 * この欄ではない (capture-ledger には段の報告から `jsSha256` として写る)。
 */
export interface CrawlScript {
  id: string;
  version: number;
  phase: ScriptPhase;
  source: string;
  sha256: string;
  options: Record<string, unknown>;
  /**
   * 対象サイト（どのサイト用か。`021`）。登録済みの capture scripts だけが持つ写しで、このクロール専用の script には無い。古いクロールの行にも
   * 無い（無ければ空と読む）。flow へは渡さない（`toDispatched`）—— 選ぶための物で、走らせる側には要らない。
   */
  sites?: string[];
  /**
   * 変換サービスが返した JS の sha256。段の報告 (`POST /api/crawls/:id/pages` の `compiled`) から
   * 写す (`crawl/compiled.ts`)。無ければまだ 1 段も報告が来ていない。archive の
   * `behaviors/custom.jsonl` (phase が preload の物は `preload/scripts.jsonl`) に残る JS はこの hash の物。flow へは渡さない。
   */
  jsSha256?: string;
  /** 何で (typescript のバージョン)・何に向けて (受け皿の型の tag) 変換したか。`jsSha256` と一緒に写す。 */
  compiledWith?: { typescript: string; hostTypes: string };
  /**
   * クロールごとの値の宣言 (`024`)。変数は始めるときに ts-compile-service が source の `defineParams` から読んだ物、
   * シークレットは `capture_scripts.params` か頼みの `inline.params` の写し (`crawl/values.ts` の `pinDeclarations`)。
   * 古い行には無いことがある。flow へは渡さない (`toDispatched`)。
   */
  params?: ScriptParam[];
  /**
   * 中身をアーカイブに残さない (CAPTURE-74)。無ければ今までどおり残す。ts-compile-service へは渡さない (`toDispatched`)。
   */
  archive?: "digest";
  /**
   * 隠すのに要る物。クロールを始めるとき (`insertCrawl`) に、`archive` の在る本にだけ付ける。
   * **nonce は API の答えにも、段の控え (`crawl_levels.args`) にも、log にも出さない** —— 出すのは
   * `pnpm run capture-scripts disclose` だけ。flow に渡す (`crawl/launch.ts`) ので、Windmill の run の引数には載る。
   */
  hidden?: HiddenScriptMark;
}

/** 隠した capture script の、アーカイブに残る名前と、指紋に混ぜる乱数 (CAPTURE-74)。 */
export interface HiddenScriptMark {
  /** `hidden-1`。phase をまたぐ、クロールの中の通し番号。 */
  alias: string;
  /** 小文字の 16 進 64 字 (32 バイト)。クロールと capture script の組ごとに 1 つ。 */
  nonce: string;
}

/** アーカイブに何を残すか (`051`)。source は JavaScript と名前、digest は別名と指紋だけ。 */
export type ScriptArchive = "source" | "digest";

/**
 * クロールごとの値の種類。`variable` は記録に値が残る (BrowserHive WACZ の `settings.variables`)。`secret` は BrowserHive WACZ の settings に
 * 名前しか残らず、値は BrowserHive が WARC からも既定で隠す (`ScriptParam.archive`)。
 */
export type ParamKind = "variable" | "secret";

/** 変数の値の JSON Schema。鍵はこの 4 つだけ (capture-scripts の宣言の読み手が書ける物)。 */
export interface ParamSchema {
  type: "string";
  minLength?: number;
  maxLength?: number;
  enum?: string[];
}

/**
 * Capture scripts が読む、クロールごとの値の宣言 1 つ (`024`)。capture-scripts の catalog.json の `params` と同じ形。
 * `name` は `^[a-z][a-z0-9_]*$` で 64 字まで (`scripts/store.ts` の `VALUE_NAME`)。**既定値は持たない** ——
 * 既定値はソースの中にだけ在り、省かれた値を capture scripts は `undefined` と読む。
 */
export interface ScriptParam {
  name: string;
  kind: ParamKind;
  /** 無ければ `POST /api/crawls` が 400 で止める。省けば false。 */
  required: boolean;
  /** 人に見せる 1 行。catalog では空にできない。このクロール専用の script では省ける。 */
  summary?: string;
  /** 値の形。`variable` だけが持つ (シークレットの値を capture-ledger は見ない)。 */
  schema?: ParamSchema;
  /**
   * 値を BrowserHive WARC に残すか。`secret` だけが持ち、書けるのは `"keep"` だけ (capture-scripts の `/6`)。**省けば隠す**:
   * BrowserHive (v29.0.0 から) が、capture scripts が通信に載せた値もサイトが返した値も `***` に置き換える。`keep` なら
   * 通信の記録に値のまま残る。capture-ledger は行に写し (`CrawlSecret.archive`)、段ごとに BrowserHive の `secretArchive` へ運ぶ。
   */
  archive?: "keep";
}

/**
 * クロールの行に固定したシークレット 1 つ (`crawls.secrets` の値。鍵は名前)。**値は持たない** —— 持つのは
 * Windmill の変数の path (`f/waggle_secrets/<名前>`) と、始めたときの `edited_at` と、宣言の `archive`。段を送るたびに
 * 読み直し、変わっていれば `rotated` に、気づいた段の深さと新しい時刻を書く (もう 1 度変われば書き換える)。
 */
export interface CrawlSecret {
  path: string;
  /** Windmill が答えた更新時刻。答えに無ければ null。 */
  editedAt: string | null;
  rotated: { depth: number; editedAt: string | null } | null;
  /**
   * 宣言の `archive` の写し (`ScriptParam.archive`)。`"keep"` なら値を BrowserHive WARC に残し、無ければ隠す。段ごとに
   * BrowserHive の `secretArchive` に組む (`crawl/launch.ts` の `secretsForFlow`)。行に在る名前だけが flow へ行くので、
   * 任意で Windmill に無いシークレットの `keep` は、ここに無く、送られもしない。
   */
  archive?: "keep";
}

/**
 * どちらの phase で入れるか。BrowserHive の 2 つの phase にそのまま対応する。
 *
 * `behavior` は読み込みの後・主フレーム・1 回で、受け皿を通して報告できる。
 * `preload` は遷移の**前**・iframe を含む全フレーム・遷移のたびに走り、報告できない。
 */
export type ScriptPhase = "preload" | "behavior";

/**
 * ページの中で走らせる capture scripts。`017` を見ること。
 *
 * BrowserHive は顔ぶれを持たないので、**ここが「何を走らせるか」の唯一の出どころ**。
 */
export interface CaptureScriptsTable {
  id: string;
  version: number;
  phase: ScriptPhase;
  source: string;
  // GENERATED ALWAYS AS (encode(digest(source, 'sha256'), 'hex')) STORED —— 書くことはない。
  sha256: GeneratedAlways<string>;
  options: ColumnType<Record<string, unknown>, string | undefined, string>;
  /** 対象サイト（どのサイト用か。`021`）。空ならどこでも走る。小文字のホスト名で、CHECK が形を見る */
  sites: ColumnType<string[], string[] | undefined, string[]>;
  /**
   * クロールごとの値の宣言 (`024`)。バージョンの一部で、変えたらバージョンを足す (`options`・`sites` と同じ)。
   * 書くときは JSON の文字列 (`options` と同じ扱い)。
   */
  params: ColumnType<ScriptParam[], string | undefined, string>;
  /** アーカイブに何を残すか (`051`)。バージョンの一部で、変えたらバージョンを足す。digest のバージョンは `options` を持てない (CHECK) */
  archive: ColumnType<ScriptArchive, ScriptArchive | undefined, never>;
  enabled: ColumnType<boolean, boolean | undefined, boolean>;
  /**
   * 既定の実行順 (`029`)。小さいほど先。バージョンではなく id の性質で、全てのバージョンに同じ値を持つ (`enabled` と同じく
   * カタログが正)。カタログに無い物は既定の 1000。
   */
  position: ColumnType<number, number | undefined, number>;
  /**
   * 分類 (`054`。t-pj3r)。`position` と同じくバージョンではなく id の性質で、全てのバージョンに同じ値を持つ (カタログが正)。
   * 無ければ null (分類なし)。CHECK は形だけを見る
   */
  category: ColumnType<string | null, string | null | undefined, string | null>;
  createdAt: ColumnType<Date, string | undefined, never>;
}

/**
 * 受け皿 `__bh` の型の写し（読む人に見せる物）。`020` を見ること。
 *
 * 走る JS の型を決めるのは ts-compile-service の pin で、ここではない。
 */
export interface HostTypesTable {
  version: number;
  source: string;
  // GENERATED ALWAYS AS (encode(digest(source, 'sha256'), 'hex')) STORED —— 書くことはない。
  sha256: GeneratedAlways<string>;
  createdAt: ColumnType<Date, string | undefined, never>;
}

/** 隠した capture scripts の、ページに置いた JavaScript (`052`)。どのクロールの物かは `crawls.capture_scripts[].jsSha256` が指す。 */
export interface HiddenScriptSourcesTable {
  // GENERATED ALWAYS AS (encode(digest(source, 'sha256'), 'hex')) STORED —— 書くことはない。
  sha256: GeneratedAlways<string>;
  source: ColumnType<string, string, never>;
  createdAt: ColumnType<Date, string | undefined, never>;
}

/** 原本と乱数を出した記録 (`053`)。書くのは `capture-scripts disclose` だけ。 */
export interface HiddenScriptDisclosuresTable {
  id: GeneratedAlways<string>;
  crawlId: string;
  alias: string;
  /** 打った人の申告 (`--by`)。確かめていない。 */
  disclosedBy: string;
  disclosedAt: ColumnType<Date, string | undefined, never>;
}

export type CrawlState = "running" | "succeeded" | "failed";

/** 規則の動き。撮って辿る・撮るだけ・落とす。 */
export type CrawlRuleAction = "follow" | "capture" | "skip";

/**
 * 規則 1 本。**鍵が 1 つの object** で、鍵が動き、値が当てる物 (`{ "skip": "ads.example.com" }`)。
 * 当てる物の読み方は `crawl/rules.ts` の `parsePattern`。
 */
export type CrawlRule = { follow: string } | { capture: string } | { skip: string };

/**
 * なぜ終わったか。これが無いと「全部辿った」と「上限で切った」が区別できない。
 *
 * `no_links` は、辿るよう頼んだ (深さ 1 以上) のに、規則が通したリンクが 1 本も無いまま締まったクロール。
 * 起点から 1 歩も進めなかったことは、`completed` (全部辿った) と分けて言う。
 */
export type CrawlStopReason = "completed" | "no_links" | "max_depth" | "max_pages" | "failed";

/**
 * クロールが触った URL 1 つ。重複排除は `(crawlId, urlHash)` の unique index が持つ。`008` を見ること。
 */
export interface CrawlPagesTable {
  // BIGSERIAL —— node-pg は精度を落とさないために int8 を `string` で返す。
  id: Generated<string>;
  crawlId: string;
  url: string;
  // GENERATED ALWAYS AS (digest(url, 'sha256')) STORED —— 書き込むことはない。
  urlHash: GeneratedAlways<Buffer>;
  depth: number;
  host: string;
  state: CrawlPageState;
  // 取らなかった・取れなかった理由。`skipped` と `failed` のときに入る —— `crawl_host` は
  // 取り込みの失敗の理由もここへ入れる (名前は `skip` だが、失敗の理由の置き場でもある)。
  skipReason: ColumnType<string | null, string | null | undefined, string | null>;
  // BrowserHive の task id。uuid (`043`。それまでは text)。node-pg は uuid を文字列で返す。
  taskId: ColumnType<string | null, string | null | undefined, string | null>;
  correlationId: ColumnType<string | null, string | null | undefined, string | null>;
  discoveredFrom: ColumnType<string | null, string | null | undefined, string | null>;
  // 礼儀の証拠。この 2 つが無いと、間隔と重なりを後から測れない。
  submittedAt: ColumnType<Date | null, string | null | undefined, string | null>;
  finishedAt: ColumnType<Date | null, string | null | undefined, string | null>;
  createdAt: ColumnType<Date, string | undefined, never>;
  /**
   * 取り込みのログの level ごとの行の数と、残さなかった行の数 (`025`)。`.result.json` の `log` から写す。
   * NULL は「この行の取り込みの `.result.json` から数を読んでいない」—— 理由は列に残さない。
   * 書くときは JSON の文字列 (`crawls.variables` と同じ扱い)。
   */
  logCounts: ColumnType<LogCounts | null, string | null | undefined, string | null>;
  /**
   * robots.txt が断っていて、例外の行で外したページにだけ入る、その行の番号 (`047`・`robots_exemptions.id`)。段の報告の
   * `robotsExemptionId` から写す。行の枚数の上限は、この列で数える (`exemptions/dispatch.ts`)。
   */
  robotsExemptionId: ColumnType<string | null, string | null | undefined, string | null>;
  /**
   * robots.txt で見送ったページ・例外の行で外したページの、当たった行の番号 (`055`)。-1 は「断られたが当たった行が無い」
   * (robots.txt と scheme の違う URL)。行の字と組は `crawl_robots_lines` に段とホストごとに在る。空はこのバージョンより前の記録か、
   * robots.txt と関わらないページ。
   */
  robotsLine: ColumnType<number | null, number | null | undefined, number | null>;
}

/** 取り込みのログの数 (`crawl_pages.log_counts`・`025`)。`log.counts` の 4 つに `log.dropped` を足した物。 */
export interface LogCounts {
  debug: number;
  info: number;
  warn: number;
  error: number;
  dropped: number;
}

export type CrawlPageState = "pending" | "captured" | "failed" | "skipped";

/**
 * 規則でリンクをどう決めたか。段 × 規則 × ホスト名で 1 行 (`023`)。
 *
 * 数えるのは**その段で見つけた、別々の URL** で、同じ段の報告をやり直しても置き換えるだけなので増えない。
 * 撮るだけのページのリンクは見ていないので、ここには来ない。
 */
export interface CrawlDecisionsTable {
  crawlId: string;
  /** リンク先の深さ (見つけたページの深さ + 1)。 */
  depth: number;
  /** 当たった規則の番号。1 から数え、0 はどれにも当たらなかった (落とした)。 */
  rule: number;
  action: CrawlRuleAction;
  /** リンク先のホスト名。**ポートは外す** —— ドメインの規則も、ドメインで引くエンドポイントも、ホスト名で照らす。 */
  hostname: string;
  /** 別々の URL の数。1 以上。 */
  links: number;
  /** 例の URL。見つけた順に `SAMPLES` 本まで (`crawl/decisions.ts`)。 */
  samples: string[];
}

/** robots.txt を読んだ結果 (`055`)。4xx は「無かった」(RFC 9309 では制限なし)、5xx は「読めなかった」。 */
export type CrawlRobotsOutcome =
  "fetched" | "missing" | "server-error" | "unreachable" | "not-read";

/** 段とホストごとに、robots.txt を読んだ結果 (`055`)。主キーは `(crawlId, depth, host)`。 */
export interface CrawlRobotsTable {
  crawlId: string;
  depth: number;
  /** `crawl_pages.host` と同じ形 (port 付き)。 */
  host: string;
  /** 読んだ robots.txt の scheme と host。 */
  origin: string;
  outcome: CrawlRobotsOutcome;
  /** fetched・missing・server-error の時だけ。 */
  httpStatus: ColumnType<number | null, number | null | undefined, number | null>;
  /** 読まなかった (not-read) 時は空。 */
  fetchedAt: ColumnType<Date | null, string | null | undefined, string | null>;
  userAgent: string;
  /** 照らした名 (`BrowserHive` か `*`)。 */
  token: string;
  /** 撮った時の本文の sha256 (`056`・`robots_txt_bodies`)。fetched の時だけで、本文を残せなかった時と `056` より前は空。 */
  bodySha256: ColumnType<string | null, string | null | undefined, string | null>;
  /** 取った本文の、切る前のバイトの大きさ (`056`)。 */
  bodyBytes: ColumnType<number | null, number | null | undefined, number | null>;
  /** 500 KiB で切ったか (`056`)。 */
  truncated: ColumnType<boolean | null, boolean | null | undefined, boolean | null>;
}

/** 撮った時の robots.txt の本文。sha256 で 1 つ (`056`)。 */
export interface RobotsTxtBodiesTable {
  /** 本文の字を UTF-8 にしたバイトの sha256 (小文字の 16 進)。 */
  sha256: string;
  /** 判定に使った本文 (UTF-8 で 512,000 バイトまで)。 */
  body: string;
  createdAt: ColumnType<Date, string | undefined, never>;
}

/** 段とホストごとの、当たった行の字と組 (`055`)。主キーは `(crawlId, depth, host, line)`。 */
export interface CrawlRobotsLinesTable {
  crawlId: string;
  depth: number;
  host: string;
  line: number;
  /** その行の字。 */
  rule: string;
  /** 組の頭の `User-agent` の行の番号。 */
  groupLine: number;
  /** 組の `User-agent` の行の字 (2 行以上は改行で継ぐ)。 */
  agents: string;
}

/** リンク 1 本がどうなったか (`039`)。決めるのは `crawl/link-outcomes.ts`。 */
export type CrawlLinkOutcome =
  "followed" | "known" | "max_pages" | "max_depth" | "closed" | "skip" | "nofollow";

/** 撮ったページにあったリンク 1 本ずつ (`039`)。主キーは `(from_page, seq)`。 */
export interface CrawlLinksTable {
  crawlId: string;
  /** リンクのあったページ (`crawl_pages.id`)。 */
  fromPage: string;
  /** ページの中の順。0 から。 */
  seq: number;
  /** 正規化したリンク先。 */
  url: string;
  urlHash: GeneratedAlways<Buffer>;
  /** ポートを外したホスト名。 */
  hostname: string;
  /** リンクの文字。 */
  text: string;
  /** 当たった規則の番号。0 はどれにも当たらなかった。規則を当てていなければ NULL。 */
  rule: number | null;
  outcome: CrawlLinkOutcome;
}

/**
 * 派生の層 (`026`)。Claude が作った物を、証拠と分けて残す。いまの `kind` は `fix` と `change` (`034`)。
 * `usd` は numeric なので、node-pg は文字列で返す。
 */
export interface DerivationsTable {
  id: string;
  kind: "fix" | "change";
  orgId: string;
  crawlId: string | null;
  /** `034`。何のアーカイブについての物か (無ければ NULL)。 */
  archiveId: ColumnType<string | null, string | null | undefined, string | null>;
  target: ColumnType<Record<string, unknown>, string, string>;
  inputSha256: string;
  model: string;
  promptVersion: string;
  effort: string;
  rounds: number;
  output: ColumnType<Record<string, unknown>, string, string>;
  usage: ColumnType<Record<string, unknown>, string, string>;
  usd: ColumnType<string, string, never>;
  createdBy: string;
  createdAt: ColumnType<Date, string | undefined, never>;
}

/**
 * クロールを始める要求の鍵 (`037`・CAPTURE-180)。組織と鍵の組ごとに、最初に始めたクロールの答えを覚える。
 * 主キーは (orgId, key)。`crawls` の行と同じトランザクションで入る。
 */
export interface CrawlRequestsTable {
  orgId: string;
  key: string;
  requestSha256: string;
  crawlId: string;
  /** 返した 202 の本文。jsonb なので、書くときは文字列、読むと object。 */
  answer: ColumnType<{ crawlId: string }, string, never>;
  createdAt: ColumnType<Date, string | undefined, never>;
}

/** 段の状態 (`038`・CAPTURE-180)。 */
export type CrawlLevelState =
  "pending" | "sent" | "accepted" | "reporting" | "reported" | "abandoned";

/**
 * クロールの段 1 つ (`038`・CAPTURE-180)。主キーは (crawlId, depth)。`jobId` が Windmill への投入と段の報告の鍵。
 * `args` は送る段そのもの (`StoredLevel`。受け取り先の印と、隠す capture scripts は抜いてある)。jsonb なので、書くときは文字列、読むと object。
 */
export interface CrawlLevelsTable {
  crawlId: string;
  depth: number;
  jobId: string;
  state: CrawlLevelState;
  args: ColumnType<StoredLevel, string, string>;
  attempts: ColumnType<number, number | undefined, number>;
  lastError: string | null;
  nextAttemptAt: ColumnType<Date, string | undefined, string>;
  sentAt: ColumnType<Date | null, string | null | undefined, string | null>;
  acceptedAt: ColumnType<Date | null, string | null | undefined, string | null>;
  reportToken: string | null;
  leaseUntil: ColumnType<Date | null, string | null | undefined, string | null>;
  reportedAt: ColumnType<Date | null, string | null | undefined, string | null>;
  pagesCaptured: ColumnType<number, number | undefined, number>;
  pagesDiscovered: ColumnType<number, number | undefined, number>;
  /** 最初の報告に返した 200 の本文。同じ鍵の 2 回目に返す。 */
  answer: ColumnType<LevelAnswer | null, string | null | undefined, string | null>;
  createdAt: ColumnType<Date, string | undefined, never>;
}

/** 段の報告の答え (`POST /api/crawls/:id/pages` の 200)。 */
export interface LevelAnswer {
  next: { url: string; host: string; depth: number }[];
  stopReason: string | null;
}

/** robots.txt の例外の範囲 (`046`)。`seeds` は起点 (深さ 0) だけ、`links` は辿ったリンクも。 */
export type RobotsExemptionScope = "seeds" | "links";

/** robots.txt の例外が当たるクロール (`046`)。`all` はどのクロールにも、`human` は人が始めたクロールにだけ。 */
export type RobotsExemptionAppliesTo = "all" | "human";

/**
 * robots.txt の例外 1 つ (`046`・t-6bc6。`exemptions/store.ts`)。編集を許された人（authzdesk）が登録し、行は消さない (取り消しは
 * `revokedAt` を立てる)。クロールは、段を起こすたびに効く行をここから引く (`exemptions/dispatch.ts`・`047`)。
 */
export interface RobotsExemptionsTable {
  /** 連番。bigserial なので node-pg は文字列で返す。 */
  id: Generated<string>;
  orgId: string;
  /** `url.host` の形 (小文字・punycode・既定でないポートは残る)。`crawlPages.host` と同じ語彙。 */
  host: string;
  /** robots.txt と同じ書き方の path の型。 */
  pathPattern: ColumnType<string, string | undefined, never>;
  scope: ColumnType<RobotsExemptionScope, RobotsExemptionScope, never>;
  appliesTo: ColumnType<RobotsExemptionAppliesTo, RobotsExemptionAppliesTo | undefined, never>;
  /** このホストで名乗る名。形は `exemptions/validate.ts` が決める。 */
  userAgent: string;
  reason: string;
  /** この行で外して撮る枚数の上限。24 時間で。 */
  dailyLimit: ColumnType<number, number | undefined, never>;
  /** 同じく、1 クロールの辿ったリンクで。 */
  linkLimit: ColumnType<number, number | undefined, never>;
  createdBy: string;
  createdByName: ColumnType<string | null, string | null | undefined, never>;
  createdAt: ColumnType<Date, string | undefined, never>;
  expiresAt: ColumnType<Date, string, never>;
  /** 取り消した時刻と主体。一緒に在るか一緒に無い (CHECK)。 */
  revokedAt: ColumnType<Date | null, never, string>;
  revokedBy: ColumnType<string | null, never, string>;
  revokedByName: ColumnType<string | null, never, string | null>;
}

export interface Database {
  crawlSchedules: CrawlSchedulesTable;
  archives: ArchivesTable;
  archivePages: ArchivePagesTable;
  archiveScreenshots: ArchiveScreenshotsTable;
  archiveFidelityChecks: ArchiveFidelityChecksTable;
  fgaOutbox: FgaOutboxTable;
  captureSubmissions: CaptureSubmissionsTable;
  crawls: CrawlsTable;
  crawlPages: CrawlPagesTable;
  crawlDecisions: CrawlDecisionsTable;
  crawlRobots: CrawlRobotsTable;
  crawlRobotsLines: CrawlRobotsLinesTable;
  robotsTxtBodies: RobotsTxtBodiesTable;
  captureScripts: CaptureScriptsTable;
  hostTypes: HostTypesTable;
  derivations: DerivationsTable;
  pageChanges: PageChangesTable;
  crawlChanges: CrawlChangesTable;
  crawlRequests: CrawlRequestsTable;
  crawlLevels: CrawlLevelsTable;
  crawlLinks: CrawlLinksTable;
  robotsExemptions: RobotsExemptionsTable;
  hiddenScriptSources: HiddenScriptSourcesTable;
  hiddenScriptDisclosures: HiddenScriptDisclosuresTable;
}
