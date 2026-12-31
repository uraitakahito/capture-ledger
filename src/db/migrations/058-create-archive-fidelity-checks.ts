/**
 * 058-create-archive-fidelity-checks
 *
 * 再生の確かめ (CAPTURE-512) の仕事と結果。取り込みを再生した絵と、撮った時の絵を capture-fidelity が比べ、その答えを
 * ここに残す。周回 (`fidelity/worker.ts`) が作り、進める。
 *
 * ## 取り込み × 確かめの版に 1 行
 *
 * 確かめの版は、ビューアの tag と判定の決まりの版の組。どちらかが変われば同じ WACZ でも結果が変わりうるので、版ごとに
 * 行を分け、前の版の結果を消さない。版が上がると、行の無い取り込みとして拾い直す。
 *
 * ## 状態
 *
 * - `checking`: 確かめている。`lease_until` を過ぎていれば、次の周回が落ちた回に数えて `retry` に戻す (API が落ちた後)
 * - `retry`: 落ちたか、譲った。`next_attempt_at` に拾い直す
 * - `done`: 判定が出た。終わり
 * - `failed`: 判定が出せなかった。終わり。`pnpm run fidelity:retry` で待ちへ戻せる
 *
 * 行が無い取り込みは、まだ拾っていない (待ちの行は作らない。待ちの長さは、行の無い取り込みを数えて出す)。
 *
 * ## `attempt_id`
 *
 * 拾うたびに新しくする。行を書き換える所は、どれも「今の試行の id」の行にだけ当てる —— 期限が切れて拾い直された後に届いた
 * 前の試行の答えが、後の試行を書き換えないため。絵の保管庫の鍵にも入れる。
 *
 * ## 取り込みと一緒に消す
 *
 * `on delete cascade`。保管庫の絵は消えない (保管庫の物を消す道は、まだどの成果物にも無い)。
 */
import type { Kysely } from "kysely";
import { sql } from "kysely";

export const up = async (db: Kysely<unknown>): Promise<void> => {
  await db.schema
    .createTable("archive_fidelity_checks")
    // #region archive-fidelity-checks-columns
    .addColumn("archive_id", "uuid", (col) =>
      col.notNull().references("archives.id").onDelete("cascade"),
    )
    // 確かめの版: ビューア (capture-player) の tag と、判定の決まりの版。
    .addColumn("viewer", "text", (col) => col.notNull().check(sql`viewer <> ''`))
    .addColumn("judge", "integer", (col) => col.notNull())
    .addColumn("state", "text", (col) =>
      col.notNull().check(sql`state IN ('checking', 'retry', 'done', 'failed')`),
    )
    // 今の試行。拾うたびに新しくする。
    .addColumn("attempt_id", "uuid", (col) => col.notNull())
    // 落ちた回数。譲った回 (サービスが塞がっていた・設定の誤り) は数えない。
    .addColumn("attempts", "integer", (col) => col.notNull().defaultTo(0))
    .addColumn("first_failed_at", "timestamptz")
    .addColumn("lease_until", "timestamptz")
    .addColumn("next_attempt_at", "timestamptz", (col) => col.notNull().defaultTo(sql`now()`))
    // 最後に落ちたか譲った訳の語 (capture-fidelity の `error` か、周回の語)。URL は入れない。
    .addColumn("error", "text")
    .addColumn("verdict", "text", (col) =>
      col.check(sql`verdict IN ('same', 'differs', 'undetermined')`),
    )
    .addColumn("reason", "text")
    .addColumn("different_pixels", "integer")
    // 比べられた広さの割合と、比べた所の内で違った割合 (0〜1)。
    .addColumn("compared_ratio", "double precision")
    .addColumn("different_ratio", "double precision")
    // 再生で誤り (400 以上) になった要求の数。再生しなかった時は空。
    .addColumn("failed_requests", "integer")
    // 判定の線・動いていた所・要求の一覧・Chromium の版など、一覧に出さない物。
    .addColumn("details", "jsonb")
    .addColumn("checked_at", "timestamptz")
    // 撮った時の絵のレコードの、WACZ の中の位置と長さ。
    .addColumn("capture_offset", "bigint")
    .addColumn("capture_length", "integer")
    // 保管庫の鍵 (WACZ と同じ bucket)。
    .addColumn("replay_key", "text")
    .addColumn("diff_key", "text")
    .addColumn("created_at", "timestamptz", (col) => col.notNull().defaultTo(sql`now()`))
    .addColumn("updated_at", "timestamptz", (col) => col.notNull().defaultTo(sql`now()`))
    // #endregion archive-fidelity-checks-columns
    .addPrimaryKeyConstraint("archive_fidelity_checks_pkey", ["archive_id", "viewer", "judge"])
    .addCheckConstraint(
      "archive_fidelity_checks_lease_by_state",
      sql`(lease_until IS NOT NULL) = (state = 'checking')`,
    )
    .addCheckConstraint(
      "archive_fidelity_checks_result_by_state",
      sql`(verdict IS NOT NULL) = (state = 'done') AND (checked_at IS NOT NULL) = (state = 'done')`,
    )
    // 「同じ」の時だけ、訳が無い。
    .addCheckConstraint(
      "archive_fidelity_checks_reason_by_verdict",
      sql`(reason IS NOT NULL) = (verdict IS NOT NULL AND verdict <> 'same')`,
    )
    .addCheckConstraint(
      "archive_fidelity_checks_capture_location",
      sql`(capture_offset IS NULL) = (capture_length IS NULL)`,
    )
    .execute();

  // 周回が拾う行 (終わっていない物だけ)。
  await db.schema
    .createIndex("archive_fidelity_checks_pick_idx")
    .on("archive_fidelity_checks")
    .columns(["viewer", "judge", "next_attempt_at"])
    .where(sql.ref("state"), "in", sql`('checking', 'retry')`)
    .execute();
  // 「初めに落ちた後に、ほかが済んだか」を引く。
  await db.schema
    .createIndex("archive_fidelity_checks_checked_at_idx")
    .on("archive_fidelity_checks")
    .columns(["viewer", "judge", "checked_at"])
    .where(sql.ref("state"), "=", sql`'done'`)
    .execute();
};

export const down = async (db: Kysely<unknown>): Promise<void> => {
  await db.schema.dropTable("archive_fidelity_checks").execute();
};
