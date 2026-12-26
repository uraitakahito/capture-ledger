/**
 * 056-create-robots-txt-bodies
 *
 * 撮った時の robots.txt の本文 (CAPTURE-475 の段 2)。`055` で残した当たった行を、撮った時の全文と並べて見せるため。相手が後で
 * robots.txt を書き替えても、どの本文のどの行で断ったかを示せる。
 *
 * ## sha256 で 1 つにまとめる
 *
 * 同じ robots.txt は、段ごと・クロールごとに何度も読まれる。本文は sha256 (本文の字を UTF-8 にしたバイトの) を主キーに 1 つだけ
 * 持ち、`crawl_robots.body_sha256` が段とホストの読みから指す。dev の 2 か月 (2026-11〜12) で別々のホストは 25 で、本文は
 * おおよそホストの数と、相手が書き替えた回数だけ増える。
 *
 * ## 本文は判定に使った字
 *
 * capture-scheduler は、取った本文を UTF-8 として読み、UTF-8 で 500 KiB (512,000 バイト) の内の最後の改行で切ってから照らす
 * (RFC 9309 が読む側に求める最小の量)。残すのはその切った字で、画面が付ける行の番号は、この字の物理の行と同じ。切ったかと、
 * 切る前のバイトの大きさは `crawl_robots` に残す。UTF-8 として読めないバイトは置き換えの字 (U+FFFD) になっていて、sha256 も
 * 読んだ後の字の物 (元のバイトの物ではない)。
 *
 * ## クロールより長く残す
 *
 * `crawl_robots` からの外部の鍵は cascade にしない —— 本文はほかのクロールも指す。どこからも指されなくなった本文
 * (報告が届かずに終わったクロールの分) は、今は消さない (量が小さい)。
 *
 * 同じ capture-ledger の DB に在り、署名も時刻の証明も無いので、言えるのは「記録した行を撮った時の本文と照らせる」まで。
 */
import type { Kysely } from "kysely";
import { sql } from "kysely";

export const up = async (db: Kysely<unknown>): Promise<void> => {
  await db.schema
    .createTable("robots_txt_bodies")
    // #region robots-txt-bodies-columns
    // 本文の字を UTF-8 にしたバイトの sha256 (小文字の 16 進)。
    .addColumn("sha256", "text", (col) => col.primaryKey().check(sql`sha256 ~ '^[0-9a-f]{64}$'`))
    // 判定に使った本文 (UTF-8 で 512,000 バイトまで)。
    .addColumn("body", "text", (col) => col.notNull().check(sql`octet_length(body) <= 512000`))
    .addColumn("created_at", "timestamptz", (col) => col.notNull().defaultTo(sql`now()`))
    // #endregion robots-txt-bodies-columns
    .execute();

  await db.schema
    .alterTable("crawl_robots")
    // 撮った時の本文 (fetched の時だけ。本文を残せなかった時は空)
    .addColumn("body_sha256", "text", (col) => col.references("robots_txt_bodies.sha256"))
    // 取った本文の、切る前のバイトの大きさ
    .addColumn("body_bytes", "integer", (col) => col.check(sql`body_bytes >= 0`))
    // 500 KiB で切ったか
    .addColumn("truncated", "boolean")
    .execute();
  await db.schema
    .alterTable("crawl_robots")
    .addCheckConstraint(
      "crawl_robots_body_by_outcome",
      sql`(body_sha256 IS NULL AND body_bytes IS NULL AND truncated IS NULL) OR outcome = 'fetched'`,
    )
    .execute();
  // 本文を読むエンドポイントが、クロールとその本文の組で引く
  await db.schema
    .createIndex("crawl_robots_body_sha256_idx")
    .on("crawl_robots")
    .columns(["body_sha256"])
    .where(sql.ref("body_sha256"), "is not", null)
    .execute();
};

export const down = async (db: Kysely<unknown>): Promise<void> => {
  await db.schema.dropIndex("crawl_robots_body_sha256_idx").execute();
  await db.schema
    .alterTable("crawl_robots")
    .dropConstraint("crawl_robots_body_by_outcome")
    .execute();
  await db.schema
    .alterTable("crawl_robots")
    .dropColumn("truncated")
    .dropColumn("body_bytes")
    .dropColumn("body_sha256")
    .execute();
  await db.schema.dropTable("robots_txt_bodies").execute();
};
