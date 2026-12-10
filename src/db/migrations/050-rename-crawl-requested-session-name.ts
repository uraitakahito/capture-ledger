/**
 * 050-rename-crawl-requested-session-name
 *
 * 呼び手が申告した名前の列 `crawls.requested_actor` (`044`) を `requested_session_name` に替える (CAPTURE-525)。
 * 入るのは castlist に登録されたセッションの名前 (例 `capture-525-swe.1`) か、旗・環境変数で書いた名前で、
 * 「席 (actor)」の語をやめて、roster と castlist の語 (セッション) に揃える。
 *
 * 列には索引も制約も無い (`044` は text の列を足しただけ) ので、替える名は列だけ。行の値は動かない。
 * down は逆の rename で、いつでも戻せる。
 *
 * **改名と API の起こし直しを離さない。** v0.125.x の API は古い列を、v0.126.0 の API は新しい列を読むので、
 * migrate と API の起こし直しの間は、クロールの一覧と始める道が誤りになる (API は起こす時に migration を見ない)。
 */
import { sql, type Kysely } from "kysely";

export const up = async (db: Kysely<unknown>): Promise<void> => {
  await sql`alter table crawls rename column requested_actor to requested_session_name`.execute(db);
};

export const down = async (db: Kysely<unknown>): Promise<void> => {
  await sql`alter table crawls rename column requested_session_name to requested_actor`.execute(db);
};
