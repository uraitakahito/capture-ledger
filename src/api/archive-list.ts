/**
 * アーカイブの一覧 (`GET /api/archives`) の読む SQL と、絞りの引数 (CAPTURE-25)。
 *
 * ## 絞りと続きは、クロールを頼める人だけ
 *
 * 絞り (`url`・`since`・`until`・`complete`) と続きの印 (`next`) は、`maySubmit` が通る人にだけ効かせる。
 * 続きの印は SQL の 51 行目が在るかで決まるので (閲覧権限のある行の数からは決めない ── 閲覧権限のある行が 0 本のページでも
 * 続きを読めるように)、誰にでも出すと、閲覧権限のないアーカイブが「在るか」と「いつ撮ったか」を、絞りと組んで
 * 引けてしまう (`url=secret.example` で引いて、見える行が 0 本でも `next` が在る)。capture-ledger は「閲覧権限がない」と
 * 「存在しない」を区別させない (`routes.ts` の `POST /api/archives/:id/url`・`search.ts` の件数)。
 *
 * 頼める人どうしでは、ほかの組織の当たりの在りかと時刻と id が `next` から分かる (出た id では、どの route も 404 しか
 * 返さない)。URL の履歴 (`GET /api/history`) が同じ作り (門をしてから SQL の行で `next`) で、`authorization.ts` は「組織を跨いで信頼できる相手にだけ submitter を
 * 与える」とする。ここも同じ線に立つ (提案 CAPTURE-25 proposal-3 の門 (a))。履歴より分かることは広い (履歴は URL の
 * 完全一致 1 つずつ、こちらは部分一致・期間・完全かを組める)。
 *
 * 頼めない人 (見るだけの member・期限付きの許しで見る人) は、今までどおり新しい 50 本 (と `before`) だけ。絞りか
 * `beforeId` を渡したら、DB を読まずに空で答える (URL の履歴・検索の `crawlId` と同じ答え方)。
 *
 * ## 並びと続き
 *
 * 新しい順 (`captured_at desc, id desc`)。同じ時刻の行がページの境をまたいでも落とさないよう、続きの印は時刻と id の
 * 組 (`before`・`beforeId`)。`before` だけ (今までの cursor) なら、今までどおり「その時刻より前」。
 *
 * **時刻は ms までの前提。** 印の時刻は JS の `Date` (ms まで) を通るが、`captured_at` は timestamptz (µs まで)。ms より
 * 細かい時刻の行が在ると、印が丸まり、境の行が続きから落ちうる。`captured_at` を書くのは `archive/admit.ts` だけで、
 * BrowserHive の時刻 (`new Date().toISOString()`) は ms までなので、今は起きない。µs の時刻を受けるようになったら、印の
 * 時刻を DB の字のまま返す (前からの `before` と URL の履歴の印も同じ前提)。
 */
import { sql, type Kysely } from "kysely";

import type { Database } from "../db/database.js";
import { onListedScreenshot, SCREENSHOT_COLUMNS } from "./stage-screenshot.js";
import { UUID } from "./uuid.js";

/** アーカイブ一覧 1 ページあたりの行数。 */
export const ARCHIVES_PAGE_SIZE = 50;

/** `url` の絞りの字の長さの上限。URL の長さの上限 (クロールの起点と同じ目安) に合わせる。 */
export const URL_FILTER_MAX_CHARS = 2048;

/** 完全かの絞り。`unknown` は `wacz_complete` が null の行 (「欠けあり」とは別)。 */
export const COMPLETE_VALUES = ["yes", "no", "unknown"] as const;
export type CompleteFilter = (typeof COMPLETE_VALUES)[number];

/** query の形 (fastify の schema が形を確かめた後)。 */
export interface ArchiveListQuery {
  before?: string;
  beforeId?: string;
  url?: string;
  since?: string;
  until?: string;
  complete?: CompleteFilter;
}

export const ARCHIVE_LIST_QUERYSTRING = {
  type: "object",
  properties: {
    // カーソルは、答えの `next.before` (頼める人。SQL の 50 行目で、見せていない行のこともある) か、受け取った
    // 最後の行の `capturedAt`。形式が違えば 400 ——
    // new Date() は不正な文字列でも投げず Invalid Date を返すので、ここで
    // 落とさないと SQL のパラメータになり、Postgres が拒んで 500 になる。
    before: { type: "string", format: "date-time" },
    beforeId: { type: "string", pattern: UUID },
    url: { type: "string", minLength: 1, maxLength: URL_FILTER_MAX_CHARS },
    since: { type: "string", format: "date-time" },
    until: { type: "string", format: "date-time" },
    complete: { type: "string", enum: COMPLETE_VALUES },
  },
  // 時刻と id の組の片方だけは、どこから読むかが決まらない (draft-07 の書き方。fastify の ajv の既定)
  dependencies: { beforeId: ["before"] },
} as const;

/** 絞りか、時刻と id の組の続きを頼んでいるか (頼めない人には効かせない物)。 */
export const asksFiltered = (query: ArchiveListQuery): boolean =>
  query.url !== undefined ||
  query.since !== undefined ||
  query.until !== undefined ||
  query.complete !== undefined ||
  query.beforeId !== undefined;

/** `ILIKE` の型の字 (`%`・`_`) と逃がしの字 (`\`) を、字のまま探すように逃がす。 */
export const likeLiteral = (text: string): string => text.replace(/[\\%_]/g, (c) => `\\${c}`);

/** 一覧の 1 行の select (絵の欄つき)。1 本の GET も同じ欄を読む。 */
export const archiveRowsQuery = (db: Kysely<Database>) =>
  db
    .selectFrom("archives")
    // 読み込みの後の節目のスクリーンショット (`api/stage-screenshot.ts`)。主キーが (archive_id, stage) なので
    // 行は増えず、limit はずれない
    .leftJoin("archiveScreenshots as sh", onListedScreenshot("archives.id"))
    // objectKey は picker が replayweb-player へ渡す鍵。bucket は返さない —— replayweb-player は
    // 自分の S3_BUCKET_URL で既に持っていて、両方返すと「どちらが正か」が
    // 2 つになる。
    .select([
      "archives.id",
      "archives.taskId",
      "archives.sourceUrl",
      "archives.labels",
      "archives.waczComplete",
      "archives.capturedAt",
      "archives.objectKey",
      ...SCREENSHOT_COLUMNS,
    ]);

/**
 * 一覧の 1 ページを読む SQL。`filtered` (頼める人か。呼ぶ側が `maySubmit` で決める) が false なら、絞りと `beforeId`
 * は見ない。続きが在るかを知るため、1 行多く読む。
 */
export const archiveListQuery = (
  db: Kysely<Database>,
  query: ArchiveListQuery,
  filtered: boolean,
) => {
  let q = archiveRowsQuery(db)
    .orderBy("archives.capturedAt", "desc")
    .orderBy("archives.id", "desc")
    .limit(ARCHIVES_PAGE_SIZE + 1);
  const { before } = query;
  if (filtered && before !== undefined && query.beforeId !== undefined) {
    // 行の比べ。Postgres は頭の列 (撮った時刻) の `<=` を引き出して、撮った時刻の索引 (`archives_captured_at_idx`)
    // で読み始める (CI の `archives-smoke` が explain で見る)
    q = q.where(
      sql<boolean>`(${sql.ref("archives.capturedAt")}, ${sql.ref("archives.id")}) < (${new Date(before)}, ${query.beforeId}::uuid)`,
    );
  } else if (before !== undefined) {
    q = q.where("archives.capturedAt", "<", new Date(before));
  }
  if (!filtered) return q;
  if (query.url !== undefined) {
    q = q.where(
      sql<boolean>`${sql.ref("archives.sourceUrl")} ilike ${`%${likeLiteral(query.url)}%`} escape '\\'`,
    );
  }
  if (query.since !== undefined) q = q.where("archives.capturedAt", ">=", new Date(query.since));
  if (query.until !== undefined) q = q.where("archives.capturedAt", "<", new Date(query.until));
  if (query.complete === "yes") q = q.where("archives.waczComplete", "=", true);
  if (query.complete === "no") q = q.where("archives.waczComplete", "=", false);
  if (query.complete === "unknown") q = q.where("archives.waczComplete", "is", null);
  return q;
};

/** 続きの印。次のページは `before` と `beforeId` に、この 2 つを渡す。 */
export interface ArchivesNext {
  before: string;
  beforeId: string;
}

/**
 * 読んだ行 (1 行多く読んだ物) を、返す 50 行と続きの印に分ける。印は SQL の 50 行目から作る (閲覧権限のある行からは
 * 作らない)。`filtered` が false (頼めない人) なら、印はいつも null。
 */
export const pageOf = <T extends { id: string; capturedAt: Date }>(
  found: readonly T[],
  filtered: boolean,
): { rows: T[]; next: ArchivesNext | null } => {
  const rows = found.slice(0, ARCHIVES_PAGE_SIZE);
  const last = rows[rows.length - 1];
  const more = found.length > ARCHIVES_PAGE_SIZE && last !== undefined;
  return {
    rows,
    next: filtered && more ? { before: last.capturedAt.toISOString(), beforeId: last.id } : null,
  };
};
