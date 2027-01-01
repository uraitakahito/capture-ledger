/**
 * 合本の形 v1 を組む。**純粋な部分** —— 保管庫も DB も知らないので、どちらも立てずに確かめられる
 * (`search/document.ts` と同じ切り方)。I/O は `replay-bundle/inspect.ts` (WACZ を検める) と
 * `replay-bundle/write.ts` (バージョンを払い出して書く)。
 *
 * 合本は、クロールの WACZ を全部並べた `replay.json` (replay の `?source=` に渡す物) と、そのページの行を全部並べた
 * `pages.json` (replayweb-player が `pagesQueryUrl` に答えるために読む物) の組。形の約束は replayweb-player の
 * docs/replay-bundle.md (合本の形 v1) で、両方の repo が同じ正規化の例 (`test/vectors/canonical-url.json`) で試す。
 *
 * ## 並び
 *
 * - `resources`: **起点 (深さ 0) の WACZ を先頭に**、深さ・撮った時刻の順。決まった順にして、人が読む順と、
 *   バージョンどうしで比べられる形にするため。replay (ReplayWeb.page 2.5.0) がページの中で見つからない物 (favicon など) を
 *   探す 3 本は、この並びではなく WACZ の名前の順で選ばれる (replayweb-player の docs/replay-bundle.md。段 1 で確かめた)
 * - `initialPages`: `pages.json` の行を、**`/q/` の問いなしの並び (深さ → 時刻 → id)** で 25 行まで。文書の行も
 *   DOM の写しの行 (after-load・after-capture-scripts) も入れる。replay は一覧の 1 ページ目をここから作り (問い合わせの
 *   エンドポイントは検索と 2 ページ目以降だけ)、2 ページ目は `/q/` の 26 行目から読む —— 並びが `/q/` と違うと、
 *   行が抜けたり 2 度出たりする。写しの行を外すと、合本の一覧に写しが出ず、押して開く所が無い (WACZ 1 本で開いた
 *   一覧には在る)。写しの行の `isSeed` は同じページの文書の行と同じ (深さ 0 なら true): 起点と起点でない行が混ざると、
 *   replay は既定で `isSeed` の行だけを並べるので、false にすると起点の写しが隠れる
 * - `pages.json`: 並びの約束は無い (server が自分で引けるように持つ)。ここでは `resources` の順・行の順
 *
 * ## 行の id は必ず文字列
 *
 * replayweb-player は `id` を文字列に限って読む (null の行が 1 つでもあると `/q/` が 502)。BrowserHive の
 * pages.jsonl の行は id を持つが、BrowserHive WACZ でない WACZ では欠けうる (`archive_pages.page_id` が null)。そのときは
 * `<filename>#<ordinal>` を振る —— filename はクロールの中で一意、ordinal は WACZ の中で一意なので、合本の中で一意。
 *
 * ## 記録が 0 の WACZ は外す
 *
 * `indexes/index.cdxj` が空、または BrowserHive の答えの `waczStats.totalRecorded` が 0 の WACZ (`index_empty`)。
 * replay は長さ 0 の Range を求め、保管庫の 416 で JSON を読み直し続ける。`resources` にも `pages.json` にも入れず、
 * 数を `replayBundle.skipped` に、名前と sha256 を `replayBundle.skippedResources` に残す。capture-ledger のページの表
 * (`crawl_pages`) には残る。
 *
 * ## 署名が覆うのは replay.json のバイト列 (CAPTURE-61)
 *
 * 終わったクロールの合本は、`replay.json` の sha256 に wacz-signer の署名を貰い、同じ置き場に
 * `replay-digest.json` を書く (`replay-bundle/write.ts`)。だから**クロールについて証したい事は、どれも
 * replay.json の中に書く**: WACZ ごとの sha256 (`resources[].hash`)、`pages.json` の sha256 (`pagesHash`)、
 * 外した WACZ (`skippedResources`)、バージョンを払い出した時のクロールの状態 (`crawlState`・`stopReason`・`finishedAt`)。
 * バイト列はここで 1 度だけ作り、hash を計るのと保管庫に置くのに同じ Buffer を使う (作り直すと、署名した物と
 * 置いた物が別のバイト列になりうる)。
 *
 * 形の `version` は 1 のまま。欄を足しただけで、replay は `replayBundle` を読まない。`initialPages` に写しの行を
 * 入れたのも欄の形は同じで、上げない (CAPTURE-456)。定数は `pages.json` の `version` と共用で、上げると
 * replayweb-player が `pages.json` を読めなくなる (`/q/` が 502)。
 */
import { createHash } from "node:crypto";
import { parseHttpUrl } from "../crawl/scope.js";
import type { CrawlState, CrawlStopReason } from "../db/database.js";
import type { PageLine } from "../search/document.js";
import type { SignedData } from "./verify-signed-data.js";

/** 合本の形のバージョン。replayweb-player の docs/replay-bundle.md と対。 */
export const REPLAY_BUNDLE_VERSION = 1;

/** `initialPages` の行の数の上限。replay の一覧の 1 ページの大きさ。 */
export const INITIAL_PAGES = 25;

/**
 * 正規化。WHATWG の URL として読み、http(s) でなければ null、fragment を外して直列化した物。
 * **capture-ledger の `parseHttpUrl` (`crawl/scope.ts`) そのもの** —— クロールが重複を落とす形と、合本がページを引く形を
 * 1 つにする。replayweb-player も同じ例で試す (`test/vectors/canonical-url.json`)。
 */
export const canonicalUrl = (raw: string): string | null => parseHttpUrl(raw)?.normalized ?? null;

/**
 * 文書の行の `keys`: 頼んだ URL と、BrowserHive の答えの `document.url` (リダイレクトの後。在れば) を
 * 正規化した物。読めない物は落とし、重複は 1 つに。
 */
export const pageKeys = (requestedUrl: string, documentUrl: string | undefined): string[] => {
  const keys: string[] = [];
  for (const raw of documentUrl === undefined ? [requestedUrl] : [requestedUrl, documentUrl]) {
    const key = canonicalUrl(raw);
    if (key !== null && !keys.includes(key)) keys.push(key);
  }
  return keys;
};

/** `archive_pages` の 1 行 (`archiveId` を除く)。 */
export interface ArchivePageRow {
  ordinal: number;
  pageId: string | null;
  url: string;
  ts: string | null;
  title: string | null;
  stage: string | null;
  keys: string[];
}

/** 検めるときに `archive_pages` へ入れる行。合本には要らない文字の欄 (`035`。前回からの変化が読む) を足した物。 */
export interface InspectedPageRow extends ArchivePageRow {
  /** 文字の sha256 と長さ。文字の無い行は null。 */
  textSha256: string | null;
  textChars: number | null;
  /** 伏せた理由 (`textWithheld`)。 */
  textWithheld: string | null;
}

const textOrNull = (value: unknown): string | null => (typeof value === "string" ? value : null);

/**
 * `pages.jsonl` のページの行 (`search/document.ts` の `parsePagesJsonl` が読んだ物) を、`archive_pages` の行にする。
 * `id`・`url`・`ts`・`title`・`stage` は行のまま (無ければ null)。`keys` は文書の行 (`stage` の無い行) だけ。
 */
export const archivePageRows = (
  lines: readonly PageLine[],
  documentUrl: string | undefined,
): InspectedPageRow[] =>
  lines.map((line, ordinal) => {
    const stage = typeof line.stage === "string" && line.stage !== "" ? line.stage : null;
    const text = textOrNull(line.text);
    return {
      ordinal,
      pageId: textOrNull(line.id),
      url: line.url,
      ts: textOrNull(line.ts),
      title: textOrNull(line.title),
      stage,
      keys: stage === null ? pageKeys(line.url, documentUrl) : [],
      textSha256: text === null ? null : createHash("sha256").update(text).digest("hex"),
      textChars: text === null ? null : text.length,
      textWithheld: textOrNull(line.textWithheld),
    };
  });

/** 合本に組む前の、クロールのアーカイブ 1 本 (検めた物)。 */
export interface BundleArchive {
  id: string;
  objectKey: string;
  waczSha256: string;
  indexEmpty: boolean;
  capturedAt: Date;
  /** その取り込みのページの深さ (`crawl_pages.depth`)。引けなければ null (並びの最後)。 */
  depth: number | null;
}

/** 合本に組む前の、ページの行 1 つ。 */
export interface BundlePage extends ArchivePageRow {
  archiveId: string;
}

export interface ReplayResource {
  name: string;
  path: string;
  hash: string;
  crawlId: string;
}

export interface InitialPage {
  id: string;
  url: string;
  ts: string | null;
  title: string | null;
  filename: string;
  isSeed: boolean;
  crawl_id: string;
}

export interface ReplayJson {
  title: string;
  resources: ReplayResource[];
  pagesQueryUrl: string;
  initialPages: InitialPage[];
  totalPages: number;
  /** capture-ledger の記録。replay は読まない (ほかの欄の名前とぶつけない)。署名の中に入る。 */
  replayBundle: {
    version: number;
    crawlId: string;
    rev: number;
    depth: number | null;
    /** capture-ledger の時計で組んだ時刻。**主張にすぎない** —— 時刻として確かなのは署名の時刻印 (genTime) だけ。 */
    builtAt: string;
    /** バージョンを払い出した時のクロールの状態。`running` のバージョンには署名しない。 */
    crawlState: CrawlState;
    stopReason: CrawlStopReason | null;
    finishedAt: string | null;
    members: number;
    skipped: number;
    /** 記録が 0 で外した WACZ (名前の順)。このクロールに属するが、replay では開かない物。 */
    skippedResources: SkippedResource[];
    /** `pages.json` のバイト列の sha256 (`sha256:<hex>`)。 */
    pagesHash: string;
  };
}

export interface SkippedResource {
  name: string;
  hash: string;
}

export interface PagesJsonRow {
  /** 行の id。無い行には `<filename>#<ordinal>` (上の「行の id は必ず文字列」) */
  id: string;
  url: string;
  ts: string | null;
  title: string | null;
  filename: string;
  depth: number | null;
  stage: string | null;
  keys: string[];
}

export interface PagesJson {
  version: number;
  crawlId: string;
  rev: number;
  pages: PagesJsonRow[];
}

export interface ReplayBundle {
  /** 合本の置き場 (`org/<orgId>/crawls/<crawlId>/r<rev>`)。 */
  dir: string;
  replayKey: string;
  pagesKey: string;
  /** 署名を置く鍵 (`<dir>/replay-digest.json`)。署名したときだけ書く。 */
  digestKey: string;
  replayJson: ReplayJson;
  pagesJson: PagesJson;
  /** 保管庫に置く `replay.json` のバイト列。署名の hash もこれから計る (同じ Buffer)。 */
  replayBytes: Buffer;
  /** 保管庫に置く `pages.json` のバイト列。`pagesHash` はこれから計る。 */
  pagesBytes: Buffer;
  /** `resources` に入れたアーカイブの id (並びのまま)。 */
  members: string[];
  /** 記録が 0 で外したアーカイブの数。 */
  skipped: number;
}

/** 合本の置き場。WACZ と同じ bucket の、持ち主を言う鍵の下 (受け取り先の `org/<orgId>/` と同じ考え)。 */
export const replayBundleDir = (orgId: string, crawlId: string, rev: number): string =>
  `org/${orgId}/crawls/${crawlId}/r${String(rev)}`;

/** 保管庫の鍵を、origin の根からの path にする (区切りごとに百分率の符号に)。 */
export const keyPath = (key: string): string => key.split("/").map(encodeURIComponent).join("/");

/**
 * `resources[].path` (`/wacz/<鍵を区切りごとに符号にした物>`) から、保管庫の鍵を戻す。`/wacz/` で始まらない・
 * 符号が壊れている物は `undefined`。
 */
export const waczKeyOf = (path: string): string | undefined => {
  if (!path.startsWith("/wacz/")) return undefined;
  try {
    return path.slice("/wacz/".length).split("/").map(decodeURIComponent).join("/");
  } catch {
    return undefined;
  }
};

/** WACZ の鍵の最後の区切り (ファイル名。`<taskId>_<crawlId>.browserhive.wacz`（BrowserHive v30 までは `.wacz`）で、クロールの中で一意)。 */
export const waczName = (objectKey: string): string =>
  objectKey.slice(objectKey.lastIndexOf("/") + 1);

/** 深さの順 (引けない深さは最後)。 */
const byDepth = (a: number | null, b: number | null): number =>
  (a ?? Number.POSITIVE_INFINITY) - (b ?? Number.POSITIVE_INFINITY);

/** 時刻 (`ts`) の順。読めない時刻は最後。 */
const timeOf = (ts: string | null): number => {
  const time = ts === null ? Number.NaN : Date.parse(ts);
  return Number.isNaN(time) ? Number.POSITIVE_INFINITY : time;
};

const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const compare = (a: number, b: number): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * `/q/` の問いなしの並び: 深さ → 時刻 → id (深さと時刻の無い行は後ろ)。replayweb-player と capture-player の
 * src/replay-bundle.ts の `byDefaultOrder` と同じ鍵・同じ向き (`initialPages` の続きを `/q/` の 2 ページ目に繋ぐため)。
 */
const byQueryOrder = (a: PagesJsonRow, b: PagesJsonRow): number =>
  compare(a.depth ?? Number.POSITIVE_INFINITY, b.depth ?? Number.POSITIVE_INFINITY) ||
  compare(timeOf(a.ts), timeOf(b.ts)) ||
  byText(a.id, b.id);

export interface ComposeInput {
  crawlId: string;
  orgId: string;
  rev: number;
  /** flow の段の深さ。記録だけ (作り直しの道具は null)。 */
  depth: number | null;
  builtAt: Date;
  /** バージョンを払い出した時のクロールの状態と、終わった理由・時刻 (`crawls` の行。払い出しの行の鍵の下で読んだ物)。 */
  crawlState: CrawlState;
  stopReason: CrawlStopReason | null;
  finishedAt: Date | null;
  archives: readonly BundleArchive[];
  pages: readonly BundlePage[];
}

/**
 * 合本を組む。`archives` はクロールの検めたアーカイブ全部 (記録が 0 の物も)、`pages` はそのページの行。
 * 並びは問わない (ここで並べる)。
 */
export const composeReplayBundle = (input: ComposeInput): ReplayBundle => {
  const { crawlId, rev } = input;
  const dir = replayBundleDir(input.orgId, crawlId, rev);

  const recorded = input.archives.filter((archive) => !archive.indexEmpty);
  const members = [...recorded].sort(
    (a, b) =>
      byDepth(a.depth, b.depth) ||
      a.capturedAt.getTime() - b.capturedAt.getTime() ||
      byText(waczName(a.objectKey), waczName(b.objectKey)),
  );

  const rowsOf = new Map<string, BundlePage[]>();
  for (const page of input.pages) {
    const rows = rowsOf.get(page.archiveId) ?? [];
    rows.push(page);
    rowsOf.set(page.archiveId, rows);
  }

  const pages: PagesJsonRow[] = [];
  for (const archive of members) {
    const filename = waczName(archive.objectKey);
    const rows = [...(rowsOf.get(archive.id) ?? [])].sort((a, b) => a.ordinal - b.ordinal);
    for (const row of rows) {
      pages.push({
        id: row.pageId ?? `${filename}#${String(row.ordinal)}`,
        url: row.url,
        ts: row.ts,
        title: row.title,
        filename,
        depth: archive.depth,
        stage: row.stage,
        // 写しの行は、DB に何が在っても空 (replay は写しを、URL の後ろの http の部分で問う)
        keys: row.stage === null ? row.keys : [],
      });
    }
  }

  // 写しの行も。`/q/` と同じ並びの先頭 25 行 (sort は安定なので、鍵の同じ行も pages.json の順で `/q/` と揃う)
  const initialPages: InitialPage[] = [...pages]
    .sort(byQueryOrder)
    .slice(0, INITIAL_PAGES)
    .map((page) => ({
      id: page.id,
      url: page.url,
      ts: page.ts,
      title: page.title,
      filename: page.filename,
      // 写しの行は文書の行と同じ WACZ の行なので、深さも isSeed も同じ
      isSeed: page.depth === 0,
      crawl_id: crawlId,
    }));

  // pages.json を先に組む。その sha256 を replay.json に書き、署名で覆う
  const pagesJson: PagesJson = { version: REPLAY_BUNDLE_VERSION, crawlId, rev, pages };
  const pagesBytes = Buffer.from(JSON.stringify(pagesJson));

  // 外した WACZ も、このクロールに属する物として名前と sha256 を残す (名前の順)
  const skippedResources: SkippedResource[] = input.archives
    .filter((archive) => archive.indexEmpty)
    .map((archive) => ({
      name: waczName(archive.objectKey),
      hash: `sha256:${archive.waczSha256}`,
    }))
    .sort((a, b) => byText(a.name, b.name));

  const replayJson: ReplayJson = {
    title: `クロール ${crawlId.slice(0, 8)} の合本 r${String(rev)}`,
    resources: members.map((archive) => ({
      name: waczName(archive.objectKey),
      path: `/wacz/${keyPath(archive.objectKey)}`,
      hash: `sha256:${archive.waczSha256}`,
      crawlId,
    })),
    pagesQueryUrl: `/q/${keyPath(dir)}/pages`,
    initialPages,
    totalPages: pages.length,
    replayBundle: {
      version: REPLAY_BUNDLE_VERSION,
      crawlId,
      rev,
      depth: input.depth,
      builtAt: input.builtAt.toISOString(),
      crawlState: input.crawlState,
      stopReason: input.stopReason,
      finishedAt: input.finishedAt === null ? null : input.finishedAt.toISOString(),
      members: members.length,
      skipped: skippedResources.length,
      skippedResources,
      pagesHash: sha256Of(pagesBytes),
    },
  };

  return {
    dir,
    replayKey: `${dir}/replay.json`,
    pagesKey: `${dir}/pages.json`,
    digestKey: `${dir}/${REPLAY_DIGEST_NAME}`,
    replayJson,
    pagesJson,
    replayBytes: Buffer.from(JSON.stringify(replayJson)),
    pagesBytes,
    members: members.map((archive) => archive.id),
    skipped: skippedResources.length,
  };
};

/** バイト列の sha256 を、合本の書き方 (`sha256:<hex>`) で。 */
export const sha256Of = (bytes: Buffer): string =>
  `sha256:${createHash("sha256").update(bytes).digest("hex")}`;

/** 署名を置くファイルの名前。replay.json・pages.json と同じ置き場に置く。 */
export const REPLAY_DIGEST_NAME = "replay-digest.json";

/**
 * `replay-digest.json` のバイト列。WACZ の `datapackage-digest.json` と同じ形 (`{path, hash, signedData}`) で、
 * `path` だけが `replay.json`。**`hash` はこちらが計った物** —— 応答がこだました物ではない (同じでなければ
 * 置く前の検めで落ちている)。書き方は BrowserHive の createHttpSigner と同じ (2 字の字下げと末尾の改行)。
 */
export const replayDigestBytes = (hash: string, signedData: SignedData): Buffer =>
  Buffer.from(`${JSON.stringify({ path: "replay.json", hash, signedData }, null, 2)}\n`, "utf-8");
