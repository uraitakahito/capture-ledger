/**
 * `fga_outbox` に積まれた関係の tuple を OpenFGA へ配送する。
 *
 * at-least-once: 行は OpenFGA が受け入れるまで残り、重複した書き込みは成功として
 * 扱う。もう一方の道 —— 送信時に消す —— では、書き込みと更新の間にプロセスが
 * 死ぬたびに tuple を落とすことになる。そして欠けた tuple は、誰かが不当に
 * 拒まれるまで目に見えない。
 *
 * `FOR UPDATE SKIP LOCKED` のおかげで、掃き出しは同時に何本走ってもよい (タイマーで
 * 動く API プロセスと、手で叩く `capture-ledger fga:drain`)。同じ行を 2 度処理することも、
 * 互いを待たせることもない。
 *
 * もう 1 つの道は `deliverOutboxRows` —— 段の報告が、その段で積んだ行を **名指して** すぐ届ける
 * (CAPTURE-334)。タイマーだけだと、クロールが締まってから 5 秒まで権限が OpenFGA に無く、署名付き
 * URL の要求が 404 になる。こちらは錠を **待つ** (SKIP LOCKED を付けない): タイマーが同じ行を
 * 掴んでいたら、その取引が終わるまで待ち、`processed_at` が入っていれば何もしない。
 */
import { sql, type Kysely, type Transaction } from "kysely";
import type { OpenFgaClient } from "@openfga/sdk";
import type { Database } from "../db/database.js";
import { isAlreadyInDesiredState, isUnreachable } from "./client.js";
import { createChildLogger } from "../logger.js";

const log = createChildLogger({ module: "fga-outbox" });

/** OpenFGA は 1 回の書き込みを 100 tuple までに制限する。ここの batch はずっと小さい。 */
const DEFAULT_BATCH_SIZE = 100;

/**
 * 名指して届ける道で、タイマーの取引の錠を待つ長さ。締め切り (呼ぶ側の 3 秒) より短く —— 錠を待って
 * 締め切りを使い切らない。越えれば `55P03` で取引ごと戻り、行はタイマーが拾う。
 */
const DELIVER_LOCK_TIMEOUT = "2s";

/**
 * 名指して届ける道の書き込みは、やり直さない (SDK の既定は 3 回)。やり直すのはタイマーで、
 * こちらは段の報告を待たせている。
 */
const NO_RETRY = { retryParams: { maxRetry: 0 } };

export interface DrainResult {
  delivered: number;
  failed: number;
  /**
   * 締め切りを過ぎたので、残りの行を試さずに止めた (`deliverOutboxRows` だけ)。残りはタイマーが拾う。
   */
  outOfTime?: true;
  /**
   * OpenFGA に届かずに途中で止めたときの、その誤りの文。届いていれば無い。
   *
   * 届かない間は、残りの行を試しても同じ誤りが並ぶだけなので、最初の 1 行で止める ——
   * 以前は batch の全行 (最大 100) が、それぞれ stack trace つきで失敗を記録していた。
   * 止めた後ろの行は attempts を増やさず、次の掃き出しでそのまま拾われる。
   */
  unreachable?: string;
}

interface TupleKey {
  user: string;
  relation: string;
  object: string;
}

interface WritePayload {
  writes?: TupleKey[];
  deletes?: TupleKey[];
}

const isTupleKey = (value: unknown): value is TupleKey =>
  typeof value === "object" &&
  value !== null &&
  ["user", "relation", "object"].every(
    (field) => typeof (value as Record<string, unknown>)[field] === "string",
  );

const isTupleKeys = (value: unknown): value is TupleKey[] =>
  Array.isArray(value) && value.every(isTupleKey);

/**
 * outbox の 1 行の payload を解析する。
 *
 * 中身は自分で書いた JSONB だが、書いた時期と読む時期は同じとは限らない ——
 * 形を変えた配備をまたいで残っている行は、`as` で名乗らせると型が嘘になる。
 *
 * 投げるのは呼ぶ側の try の中。**1 行の失敗で batch 全体を落としてはいけない**
 * ので、既存の「その行だけ attempts を増やして lastError を残す」経路に乗せる。
 */
const parseWritePayload = (raw: unknown): WritePayload => {
  if (typeof raw !== "object" || raw === null) {
    throw new Error(`outbox payload is not an object: ${typeof raw}`);
  }
  const { writes, deletes } = raw as { writes?: unknown; deletes?: unknown };
  if (writes !== undefined && !isTupleKeys(writes)) {
    throw new Error("outbox payload has a malformed `writes`");
  }
  if (deletes !== undefined && !isTupleKeys(deletes)) {
    throw new Error("outbox payload has a malformed `deletes`");
  }
  return { ...(writes && { writes }), ...(deletes && { deletes }) };
};

/**
 * outbox の 1 行分の tuple を配送する。既に在るものは許容する。
 *
 * これが `fga.write(payload)` 以上のものになっている理由: **OpenFGA の書き込みは
 * batch 全体でトランザクショナル**。中の tuple が 1 つでも既に存在すると
 * リクエスト全体が拒まれ、何も書かれない —— 新しかった tuple も含めて。だから
 * その拒否を「配送済み」と扱うと、新しいほうを黙って落とすことになり、その損失は
 * 誰かが不当に拒まれるまで目に見えない。
 *
 * これは机上の話ではない: 新しい `archive` の tuple の隣に、以前の行から来た
 * `organization → capture_job` の tuple が並んだ行は毎回これに当たる。再登録された
 * アーカイブがまさにその形を作る。
 *
 * なので: まず batch を試し (1 リクエスト・原子的・これが普通の場合)、既に在る
 * ことが **原因で** 失敗したときに限り、1 tuple ずつ再試行して新しいほうを入れる。
 * それ以外の失敗は伝播させ、その行は丸ごと再試行になる。
 */
/** 名指して届ける道の決まり。タイマーの道は、どちらも持たない (やり直しは SDK の既定・締め切りは無い)。 */
interface Pace {
  /** 締め切り (`Date.now()` の ms)。1 tuple ずつの送り直しでも、1 本ごとに見る。 */
  until?: number;
  noRetry?: true;
}

const pastDeadline = (pace: Pace): boolean => pace.until !== undefined && Date.now() >= pace.until;

/** 1 tuple ずつの送り直しの途中で締め切りを過ぎた。その行は届いていない物として残す。 */
class OutOfTime extends Error {
  constructor() {
    super("deadline passed while delivering one tuple at a time");
  }
}

const writePayload = async (
  fga: OpenFgaClient,
  payload: WritePayload,
  pace: Pace = {},
): Promise<void> => {
  const opts = pace.noRetry ? NO_RETRY : undefined;
  try {
    await fga.write(payload, opts);
    return;
  } catch (cause) {
    if (!isAlreadyInDesiredState(cause)) throw cause;
  }

  for (const tuple of payload.writes ?? []) {
    if (pastDeadline(pace)) throw new OutOfTime();
    try {
      await fga.write({ writes: [tuple] }, opts);
    } catch (cause) {
      if (!isAlreadyInDesiredState(cause)) throw cause;
      log.debug({ tuple }, "Tuple already present; skipping");
    }
  }
  for (const tuple of payload.deletes ?? []) {
    if (pastDeadline(pace)) throw new OutOfTime();
    try {
      await fga.write({ deletes: [tuple] }, opts);
    } catch (cause) {
      // 存在しない tuple を消そうとしたときも同じ種類のエラーになり、
      // 同じく「既に望む状態」である。
      if (!isAlreadyInDesiredState(cause)) throw cause;
      log.debug({ tuple }, "Tuple already absent; skipping");
    }
  }
};

interface OutboxRow {
  id: string;
  payload: unknown;
  attempts: number;
}

/**
 * 取った行を順に届ける。**2 つの道の共通の中身** —— 行を取る形 (SKIP LOCKED か、名指して待つか) だけが違う。
 *
 * 締め切り (`pace.until`) は **行ごとの loop の頭で** 見る。過ぎていれば残りの行を試さずに止める —— 段の報告が
 * 締め切りで先へ進んだ後も、裏に残るのは始めてしまった書き込み 1 回ぶんで済む (行の錠と DB の接続を握り続けない)。
 */
const deliverRows = async (
  trx: Transaction<Database>,
  fga: OpenFgaClient,
  rows: readonly OutboxRow[],
  pace: Pace = {},
): Promise<DrainResult> => {
  let delivered = 0;
  let failed = 0;
  let unreachable: string | undefined;
  let outOfTime = false;

  for (const row of rows) {
    if (pastDeadline(pace)) {
      outOfTime = true;
      break;
    }
    try {
      await writePayload(fga, parseWritePayload(row.payload), pace);
    } catch (cause) {
      if (cause instanceof OutOfTime) {
        // 誤りではない。attempts を増やさず、次に拾う物として残す
        outOfTime = true;
        break;
      }
      failed += 1;
      await trx
        .updateTable("fgaOutbox")
        .set({
          attempts: row.attempts + 1,
          lastError: cause instanceof Error ? cause.message : String(cause),
        })
        .where("id", "=", row.id)
        .execute();
      // processedAt は null のままにする: その行は次の掃き出しでまた拾われる。
      if (isUnreachable(cause)) {
        unreachable = cause.message;
        log.error(
          { outboxId: row.id, attempts: row.attempts + 1, reason: cause.message },
          "OpenFGA unreachable; stopping this drain",
        );
        break;
      }
      log.error(
        { outboxId: row.id, attempts: row.attempts + 1, err: cause },
        "Outbox delivery failed; will retry",
      );
      continue;
    }

    await trx
      .updateTable("fgaOutbox")
      .set({ processedAt: sql<string>`now()` })
      .where("id", "=", row.id)
      .execute();
    delivered += 1;
  }

  return {
    delivered,
    failed,
    ...(outOfTime && { outOfTime: true as const }),
    ...(unreachable !== undefined && { unreachable }),
  };
};

export const drainOutbox = async (
  db: Kysely<Database>,
  fga: OpenFgaClient,
  batchSize = DEFAULT_BATCH_SIZE,
): Promise<DrainResult> => {
  // batch 全体を 1 つのトランザクションの中で走らせる。SKIP LOCKED が取った行の
  // ロックを、その行を扱っている間ずっと保つため。
  const result = await db.transaction().execute(async (trx) => {
    const rows = await trx
      .selectFrom("fgaOutbox")
      .select(["id", "payload", "attempts"])
      .where("processedAt", "is", null)
      .orderBy("id")
      .limit(batchSize)
      .forUpdate()
      .skipLocked()
      .execute();
    return deliverRows(trx, fga, rows);
  });

  if (result.delivered > 0 || result.failed > 0) {
    log.info({ delivered: result.delivered, failed: result.failed }, "Outbox drained");
  }
  return result;
};

/**
 * 名指した行を、いま届ける (CAPTURE-334)。段の報告が、その段で積んだ行を締める前に届けるための道。
 *
 * **錠を待つ** (`SKIP LOCKED` を付けない)。タイマーの掃き出しが同じ行を掴んでいたら、その取引が終わるまで待つ。
 * Postgres の READ COMMITTED は、待った後に `processed_at IS NULL` を見直すので、タイマーが届けた行は外れ、
 * 届けられずに戻した行は、こちらが取る。`SKIP LOCKED` だと、掴まれた行を飛ばして空のまま返り、届く前に
 * クロールを締めうる。
 *
 * 待つ長さは `lock_timeout` (2 秒) で切る。締め切り (`until`) は行ごとに見て、過ぎたら残りをタイマーに任せる。
 * 書き込みはやり直さない。**投げることはある** (錠の時間切れ・DB の誤り) —— 呼ぶ側が受ける。
 *
 * 空の配列では DB に触れない。
 */
export const deliverOutboxRows = async (
  db: Kysely<Database>,
  fga: OpenFgaClient,
  ids: readonly string[],
  until: number,
): Promise<DrainResult> => {
  if (ids.length === 0) return { delivered: 0, failed: 0 };
  return db.transaction().execute(async (trx) => {
    await sql`set local lock_timeout = ${sql.lit(DELIVER_LOCK_TIMEOUT)}`.execute(trx);
    const rows = await trx
      .selectFrom("fgaOutbox")
      .select(["id", "payload", "attempts"])
      .where("id", "in", [...ids])
      .where("processedAt", "is", null)
      .orderBy("id")
      .forUpdate()
      .execute();
    return deliverRows(trx, fga, rows, { until, noRetry: true });
  });
};
