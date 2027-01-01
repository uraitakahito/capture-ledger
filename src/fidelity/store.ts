/**
 * 再生の確かめ (CAPTURE-512) の store。周回 (`fidelity/worker.ts`) は直に SQL を書かず、これを deps で受ける。
 * Postgres で本当に通るか (`for update skip locked`・CHECK・2 つの process の取り合い) は、CI の `fidelity-smoke` が
 * 本物の DB に当てる。
 *
 * ## 拾う取り込み
 *
 * 決めた時刻 (`CAPTURE_LEDGER_FIDELITY_SINCE`) から後に撮り終え、今の確かめのバージョンの行がまだ無い物を、撮り終えた順に。
 * 時刻は撮り終えた時 (`captured_at`) で見る —— 前に撮って後から記録に入った物 (reconcile) は拾わない。やり直しの時刻が
 * 来た行を先に拾う。期限の切れた行は、落ちた回に数えてやり直しに戻す。前のバージョンの行は、拾う相手にしない。
 *
 * ## 書き換えるのは「今の試行」の行だけ
 *
 * 拾うときに試行の id と期限を立てて確定し、答えを待つ間はトランザクションを持たない。期限が切れて拾い直された後に前の試行の
 * 答えが届いても、試行の id が違うので、どの書き込みも 0 行になる。
 */
import { randomUUID } from "node:crypto";

import { sql, type Kysely, type RawBuilder } from "kysely";

import type { Database } from "../db/database.js";
import type { FidelityAnswer, FidelityVersion } from "./client.js";

/** 落ちてから、やり直すまでの間。3 つ目より後は 30 分おき。 */
export const RETRY_DELAYS_SECONDS = [60, 5 * 60, 30 * 60] as const;
/** これだけ落ちた取り込みは、ほかが済んでいれば失敗にする。 */
export const MAX_ATTEMPTS = 3;

/** 拾った 1 件。 */
export interface FidelityClaim {
  archiveId: string;
  attemptId: string;
  version: FidelityVersion;
  orgId: string;
  bucket: string;
  objectKey: string;
}

export interface FidelityStore {
  /** 1 件を拾い、確かめ中にする。無ければ undefined。 */
  claim(
    version: FidelityVersion,
    since: Date,
    now: Date,
    leaseMs: number,
  ): Promise<FidelityClaim | undefined>;
  /** 判定を残して終える。今の試行でなくなっていたら、何も書かずに false。 */
  finish(
    claim: FidelityClaim,
    result: { answer: FidelityAnswer; replayKey: string | null; diffKey: string | null },
    now: Date,
  ): Promise<boolean>;
  /** 落ちた回に数えずに戻す (サービスが塞がっていた・設定の誤り・API を止めた)。 */
  release(
    claim: FidelityClaim,
    next: { at: Date; error: string | null },
    now: Date,
  ): Promise<boolean>;
  /**
   * 落ちた回を 1 つ数える。`terminal` なら失敗で終える。でなければやり直しに戻すが、`MAX_ATTEMPTS` 回落ちて、
   * **初めに落ちた後にほかの取り込みが済んでいれば**失敗で終える —— 何も済んでいない間は、この取り込みでなく、
   * サービスか保管庫か設定の側の誤りと見る。
   */
  fail(
    claim: FidelityClaim,
    failure: { error: string; terminal: boolean },
    now: Date,
  ): Promise<"failed" | "retry" | "lost">;
}

const iso = (date: Date) => date.toISOString();

/** 今の試行の行。書き換える所は、どれもこれを当てる。 */
const current = (claim: FidelityClaim): RawBuilder<unknown> => sql`
  archive_id = ${claim.archiveId} and viewer = ${claim.version.viewer} and judge = ${claim.version.judge}
  and attempt_id = ${claim.attemptId} and state = 'checking'`;

/** 落ちた回を 1 つ数える時に書く欄 (行の別名は `c`)。決まりは `FidelityStore.fail`。 */
const counted = (failure: { error: string; terminal: boolean }, now: Date): RawBuilder<unknown> => {
  const [first, second, rest] = RETRY_DELAYS_SECONDS;
  return sql`
    state = case
      when ${failure.terminal}::boolean then 'failed'
      when c.attempts + 1 >= ${MAX_ATTEMPTS} and exists (
        select 1 from archive_fidelity_checks o
        where o.viewer = c.viewer and o.judge = c.judge and o.state = 'done'
          and o.archive_id <> c.archive_id and o.checked_at > c.first_failed_at
      ) then 'failed'
      else 'retry' end,
    attempts = c.attempts + 1,
    first_failed_at = coalesce(c.first_failed_at, ${iso(now)}::timestamptz),
    error = ${failure.error}, lease_until = null, updated_at = ${iso(now)},
    next_attempt_at = ${iso(now)}::timestamptz + make_interval(secs =>
      case c.attempts when 0 then ${first}::int when 1 then ${second}::int else ${rest}::int end)`;
};

export const fidelityStoreOf = (db: Kysely<Database>): FidelityStore => {
  /**
   * 期限の切れた行を、落ちた回に数えて待ちへ戻す。答えを書けずに終わった試行 (process が落ちた・DB に書けなかった) で、
   * 数えないと、process ごと落とす 1 件がいつまでも終わらない。
   */
  const expire = async (version: FidelityVersion, now: Date): Promise<void> => {
    await sql`
      update archive_fidelity_checks as c set ${counted({ error: "lease-expired", terminal: false }, now)}
      where c.viewer = ${version.viewer} and c.judge = ${version.judge}
        and c.state = 'checking' and c.lease_until < ${iso(now)}`.execute(db);
  };

  /** やり直しの時刻が来た行。 */
  const claimDue = async (
    version: FidelityVersion,
    since: Date,
    now: Date,
    attemptId: string,
    lease: string,
  ): Promise<string | undefined> => {
    const due = await sql<{ archiveId: string }>`
      update archive_fidelity_checks
      set state = 'checking', attempt_id = ${attemptId}, lease_until = ${lease}, updated_at = ${iso(now)}
      where viewer = ${version.viewer} and judge = ${version.judge} and archive_id = (
        select c.archive_id from archive_fidelity_checks c join archives a on a.id = c.archive_id
        where c.viewer = ${version.viewer} and c.judge = ${version.judge}
          and a.captured_at >= ${iso(since)}
          and c.state = 'retry' and c.next_attempt_at <= ${iso(now)}
        order by a.captured_at, a.id limit 1 for update of c skip locked
      )
      returning archive_id`.execute(db);
    return due.rows[0]?.archiveId;
  };

  /**
   * まだ行の無い取り込み。別の process と同じ 1 件を選んだら、行を作れなかった方は次の候補を選び直す
   * (`candidate` が在るのに `claimed` が空)。
   */
  const claimNew = async (
    version: FidelityVersion,
    since: Date,
    now: Date,
    attemptId: string,
    lease: string,
  ): Promise<string | undefined> => {
    for (;;) {
      const picked = await sql<{ candidate: string; claimed: string | null }>`
        with candidate as (
          select a.id from archives a
          where a.captured_at >= ${iso(since)}
            and exists (select 1 from capture_submissions s where s.task_id = a.task_id)
            and not exists (
              select 1 from archive_fidelity_checks c
              where c.archive_id = a.id and c.viewer = ${version.viewer} and c.judge = ${version.judge}
            )
          order by a.captured_at, a.id limit 1
        ), inserted as (
          insert into archive_fidelity_checks (archive_id, viewer, judge, state, attempt_id, lease_until, next_attempt_at)
          select id, ${version.viewer}, ${version.judge}, 'checking', ${attemptId}, ${lease}, ${iso(now)} from candidate
          on conflict (archive_id, viewer, judge) do nothing
          returning archive_id
        )
        select candidate.id as candidate, inserted.archive_id as claimed
        from candidate left join inserted on true`.execute(db);
      const row = picked.rows[0];
      if (row === undefined) return undefined;
      if (row.claimed !== null) return row.claimed;
    }
  };

  return {
    async claim(version, since, now, leaseMs) {
      const attemptId = randomUUID();
      const lease = iso(new Date(now.getTime() + leaseMs));
      await expire(version, now);
      const archiveId =
        (await claimDue(version, since, now, attemptId, lease)) ??
        (await claimNew(version, since, now, attemptId, lease));
      if (archiveId === undefined) return undefined;
      const archive = await db
        .selectFrom("archives")
        .innerJoin("captureSubmissions", "captureSubmissions.taskId", "archives.taskId")
        .select(["archives.bucket", "archives.objectKey", "captureSubmissions.orgId"])
        .where("archives.id", "=", archiveId)
        .executeTakeFirstOrThrow();
      return { archiveId, attemptId, version, ...archive };
    },

    async finish(claim, { answer, replayKey, diffKey }, now) {
      const result = await sql`
        update archive_fidelity_checks set
          state = 'done', error = null, lease_until = null, checked_at = ${iso(now)}, updated_at = ${iso(now)},
          verdict = ${answer.verdict}, reason = ${answer.reason},
          different_pixels = ${answer.differentPixels}, compared_ratio = ${answer.comparedRatio},
          different_ratio = ${answer.differentRatio}, failed_requests = ${answer.failedRequests},
          details = ${JSON.stringify(answer.details)}::jsonb,
          capture_offset = ${answer.capture?.offset ?? null}, capture_length = ${answer.capture?.length ?? null},
          replay_key = ${replayKey}, diff_key = ${diffKey}
        where ${current(claim)}`.execute(db);
      return result.numAffectedRows === 1n;
    },

    async release(claim, next, now) {
      const result = await sql`
        update archive_fidelity_checks set
          state = 'retry', error = ${next.error}, lease_until = null,
          next_attempt_at = ${iso(next.at)}, updated_at = ${iso(now)}
        where ${current(claim)}`.execute(db);
      return result.numAffectedRows === 1n;
    },

    async fail(claim, failure, now) {
      const result = await sql<{ state: "failed" | "retry" }>`
        update archive_fidelity_checks as c set ${counted(failure, now)}
        where ${current(claim)}
        returning state`.execute(db);
      return result.rows[0]?.state ?? "lost";
    },
  };
};

/** 失敗の訳の語ごとの数 (`fidelity:retry` が、選ぶ前に見せる)。 */
export const failedByError = async (
  db: Kysely<Database>,
): Promise<{ viewer: string; judge: number; error: string | null; count: number }[]> => {
  const rows = await db
    .selectFrom("archiveFidelityChecks")
    .select((eb) => ["viewer", "judge", "error", eb.fn.countAll<string>().as("count")])
    .where("state", "=", "failed")
    .groupBy(["viewer", "judge", "error"])
    .orderBy("viewer")
    .orderBy("judge")
    .orderBy("error")
    .execute();
  return rows.map((row) => ({ ...row, count: Number(row.count) }));
};

/** 最も新しく作られた行のバージョン。行が無ければ undefined。 */
export const newestVersion = (db: Kysely<Database>): Promise<FidelityVersion | undefined> =>
  db
    .selectFrom("archiveFidelityChecks")
    .select(["viewer", "judge"])
    .orderBy("createdAt", "desc")
    .limit(1)
    .executeTakeFirst();

/**
 * そのバージョンの、名指した訳で失敗した行を、落ちた回数を 0 にして待ちへ戻す。戻した数を返す。周回は今のバージョンの行しか拾わないので、
 * 前のバージョンの行は戻さない。
 */
export const reopenFailed = async (
  db: Kysely<Database>,
  version: FidelityVersion,
  errors: readonly string[],
  now: Date,
): Promise<number> => {
  const result = await db
    .updateTable("archiveFidelityChecks")
    .set({
      state: "retry",
      attempts: 0,
      firstFailedAt: null,
      nextAttemptAt: iso(now),
      updatedAt: iso(now),
    })
    .where("viewer", "=", version.viewer)
    .where("judge", "=", version.judge)
    .where("state", "=", "failed")
    .where("error", "in", [...errors])
    .executeTakeFirst();
  return Number(result.numUpdatedRows);
};
