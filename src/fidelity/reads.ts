/**
 * 再生の確かめ (CAPTURE-512) の結果を読む所。route (`api/fidelity.ts`・一覧の行) は直に SQL を書かず、これを受ける。
 *
 * ## 見せる状態は 3 つ
 *
 * - `waiting`: まだ判定が無い (拾っていない・確かめている・やり直しを待っている)
 * - `done`: 判定が出た
 * - `failed`: 判定を出せなかった
 *
 * 決めた時刻 (`CAPTURE_LEDGER_FIDELITY_SINCE`) より前に撮った物は、確かめないので null。
 *
 * ## バージョンが上がった後
 *
 * 今のバージョンの結果 (`done`・`failed`) が在ればそれを、まだなら、済んだ中で最も新しい前のバージョンの結果を `current: false` で答える。
 * バージョンを上げるたびに、出ていた結果が「まだ」に戻る事は無い。
 *
 * 今のバージョンは、周回がサービスに聞いた物。API を起こしてからまだ聞けていない間は、行の内で最も新しく作られた物のバージョンを使う。
 */
import { sql, type Kysely } from "kysely";

import type { Database, FidelityVerdict } from "../db/database.js";
import type { FidelityVersion } from "./client.js";
import { newestVersion } from "./store.js";

export type FidelityShownState = "waiting" | "done" | "failed";

/** 一覧の行の欄。 */
export interface FidelitySummary {
  state: FidelityShownState;
  verdict: FidelityVerdict | null;
}

export type FidelityPicture = "capture" | "replay" | "diff";

/** アーカイブ 1 本の結果。`waiting` の間は、結果の欄が null。 */
export interface FidelityDetail extends FidelitySummary {
  /** 今の確かめのバージョンの物か。false なら、今のバージョンでの確かめ直しを待っている。 */
  current: boolean;
  version: FidelityVersion | null;
  attemptId: string | null;
  /** 落ちた回数。 */
  attempts: number;
  /** 最後に落ちたか譲った訳の語。 */
  error: string | null;
  reason: string | null;
  differentPixels: number | null;
  comparedRatio: number | null;
  differentRatio: number | null;
  failedRequests: number | null;
  details: Record<string, unknown> | null;
  checkedAt: Date | null;
  /** 読める絵。 */
  pictures: FidelityPicture[];
}

/** 絵 1 枚の在り処。撮った時の絵は WACZ の中、ほかは保管庫の 1 つの物。 */
export type FidelityPicturePlace =
  | {
      kind: "record";
      bucket: string;
      objectKey: string;
      waczOffset: number;
      waczLength: number;
      recordId: string;
      bytes: number | null;
    }
  | { kind: "object"; bucket: string; objectKey: string };

export interface FidelityReads {
  /** 一覧の行の欄。確かめない物は、答えに入らない。 */
  summaries(
    archives: readonly { id: string; capturedAt: Date }[],
  ): Promise<Map<string, FidelitySummary>>;
  /** アーカイブ 1 本。確かめない物は null、無いアーカイブは undefined。 */
  detail(archiveId: string): Promise<FidelityDetail | null | undefined>;
  /** 判定の出た試行の、絵 1 枚の在り処。 */
  picture(
    archiveId: string,
    attemptId: string,
    picture: FidelityPicture,
  ): Promise<FidelityPicturePlace | undefined>;
  /** 待ちと失敗の数 (今のバージョン)。 */
  counts(): Promise<{ version: FidelityVersion | null; waiting: number; failed: number }>;
}

/** 撮った時の絵のレコードを確かめる材料 (`fidelity/client.ts` が `details` に入れる)。 */
const capturedPictureOf = (
  details: Record<string, unknown> | null,
): { recordId: string; bytes: number | null } | undefined => {
  const captured = details?.["capturedPicture"] as
    { recordId?: unknown; bytes?: unknown } | null | undefined;
  return typeof captured?.recordId === "string"
    ? {
        recordId: captured.recordId.replace(/^<|>$/g, ""),
        bytes: typeof captured.bytes === "number" ? captured.bytes : null,
      }
    : undefined;
};

export const fidelityReadsOf = (
  db: Kysely<Database>,
  options: { since: Date; version: () => FidelityVersion | undefined },
): FidelityReads => {
  const { since } = options;

  const currentVersion = async (): Promise<FidelityVersion | undefined> =>
    options.version() ?? (await newestVersion(db));

  /** アーカイブごとに、見せる結果の行を 1 つ。今のバージョンが先で、無ければ済んだ中で最も新しい物。 */
  const shown = (ids: readonly string[], version: FidelityVersion) => {
    const isCurrent = sql<boolean>`(c.viewer = ${version.viewer} and c.judge = ${version.judge})`;
    return db
      .selectFrom("archiveFidelityChecks as c")
      .distinctOn("c.archiveId")
      .select(isCurrent.as("current"))
      .where("c.archiveId", "in", [...ids])
      .where((eb) =>
        eb.or([eb("c.state", "=", "done"), eb.and([eb("c.state", "=", "failed"), isCurrent])]),
      )
      .orderBy("c.archiveId")
      .orderBy(isCurrent, "desc")
      .orderBy("c.checkedAt", (order) => order.desc().nullsLast());
  };

  return {
    async summaries(archives) {
      const recent = archives.filter((a) => a.capturedAt >= since).map((a) => a.id);
      const ids =
        recent.length === 0
          ? []
          : (
              await db
                .selectFrom("archives")
                .innerJoin("captureSubmissions", "captureSubmissions.taskId", "archives.taskId")
                .select("archives.id")
                .where("archives.id", "in", recent)
                .execute()
            ).map((row) => row.id);
      const found = new Map<string, FidelitySummary>(
        ids.map((id) => [id, { state: "waiting", verdict: null }]),
      );
      if (ids.length === 0) return found;
      const version = await currentVersion();
      if (version === undefined) return found;
      const rows = await shown(ids, version)
        .select(["c.archiveId", "c.state", "c.verdict"])
        .execute();
      for (const row of rows) {
        found.set(row.archiveId, {
          state: row.state === "done" ? "done" : "failed",
          verdict: row.verdict,
        });
      }
      return found;
    },

    async detail(archiveId) {
      const archive = await db
        .selectFrom("archives")
        .leftJoin("captureSubmissions", "captureSubmissions.taskId", "archives.taskId")
        .select(["archives.capturedAt", "captureSubmissions.orgId"])
        .where("archives.id", "=", archiveId)
        .executeTakeFirst();
      if (archive === undefined) return undefined;
      if (archive.capturedAt < since || archive.orgId === null) return null;

      const version = await currentVersion();
      const row = version && (await shown([archiveId], version).selectAll("c").executeTakeFirst());
      if (row !== undefined) {
        const captured = capturedPictureOf(row.details);
        return {
          state: row.state === "done" ? "done" : "failed",
          current: row.current,
          version: { viewer: row.viewer, judge: row.judge },
          attemptId: row.attemptId,
          attempts: row.attempts,
          error: row.error,
          verdict: row.verdict,
          reason: row.reason,
          differentPixels: row.differentPixels,
          comparedRatio: row.comparedRatio,
          differentRatio: row.differentRatio,
          failedRequests: row.failedRequests,
          details: row.details,
          checkedAt: row.checkedAt,
          pictures: [
            ...(row.captureOffset !== null && captured !== undefined ? ["capture" as const] : []),
            ...(row.replayKey !== null ? ["replay" as const] : []),
            ...(row.diffKey !== null ? ["diff" as const] : []),
          ],
        };
      }
      // まだ判定が無い。やり直しを待っているなら、落ちた回数と訳は言える
      const working =
        version &&
        (await db
          .selectFrom("archiveFidelityChecks")
          .select(["attempts", "error"])
          .where("archiveId", "=", archiveId)
          .where("viewer", "=", version.viewer)
          .where("judge", "=", version.judge)
          .executeTakeFirst());
      return {
        state: "waiting",
        current: true,
        version: version ?? null,
        attemptId: null,
        attempts: working?.attempts ?? 0,
        error: working?.error ?? null,
        verdict: null,
        reason: null,
        differentPixels: null,
        comparedRatio: null,
        differentRatio: null,
        failedRequests: null,
        details: null,
        checkedAt: null,
        pictures: [],
      };
    },

    async picture(archiveId, attemptId, picture) {
      const row = await db
        .selectFrom("archiveFidelityChecks as c")
        .innerJoin("archives as a", "a.id", "c.archiveId")
        .select([
          "a.bucket",
          "a.objectKey",
          "c.captureOffset",
          "c.captureLength",
          "c.details",
          "c.replayKey",
          "c.diffKey",
        ])
        .where("c.archiveId", "=", archiveId)
        .where("c.attemptId", "=", attemptId)
        .where("c.state", "=", "done")
        .executeTakeFirst();
      if (row === undefined) return undefined;
      const { bucket, objectKey } = row;
      if (picture === "capture") {
        const captured = capturedPictureOf(row.details);
        if (row.captureOffset === null || row.captureLength === null || captured === undefined) {
          return undefined;
        }
        return {
          kind: "record",
          bucket,
          objectKey,
          waczOffset: Number(row.captureOffset),
          waczLength: row.captureLength,
          ...captured,
        };
      }
      const key = picture === "replay" ? row.replayKey : row.diffKey;
      return key === null ? undefined : { kind: "object", bucket, objectKey: key };
    },

    async counts() {
      const version = (await currentVersion()) ?? null;
      const finished = (state: "done" | "failed") => sql`
        select 1 from archive_fidelity_checks c
        where c.archive_id = a.id and c.state = ${state}
          and c.viewer = ${version?.viewer ?? null} and c.judge = ${version?.judge ?? null}::int`;
      const row = await sql<{ waiting: string; failed: string }>`
        select
          count(*) filter (where not exists (${finished("done")}) and not exists (${finished("failed")})) as waiting,
          count(*) filter (where exists (${finished("failed")})) as failed
        from archives a
        where a.captured_at >= ${since.toISOString()}
          and exists (select 1 from capture_submissions s where s.task_id = a.task_id)`.execute(db);
      return {
        version: version && { viewer: version.viewer, judge: version.judge },
        waiting: Number(row.rows[0]?.waiting ?? 0),
        failed: Number(row.rows[0]?.failed ?? 0),
      };
    },
  };
};
