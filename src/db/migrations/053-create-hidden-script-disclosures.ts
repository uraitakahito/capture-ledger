/**
 * 053-create-hidden-script-disclosures
 *
 * 隠した capture script の原本と乱数を出した記録 (CAPTURE-74)。誰が・いつ・どのクロールの・どれを出したか。
 *
 * 書くのは `pnpm run capture-scripts disclose` だけで、出す前に書く (`scripts/disclose.ts`)。1 本につき 1 行。
 * `disclosed_by` は打った人の申告 (`--by`) で、確かめていない —— CLI は DB に直に入れる人の道具で、認可を通らない。
 */
import type { Kysely } from "kysely";
import { sql } from "kysely";

export const up = async (db: Kysely<unknown>): Promise<void> => {
  await db.schema
    .createTable("hidden_script_disclosures")
    // #region hidden-script-disclosures-columns
    .addColumn("id", "bigserial", (col) => col.primaryKey())
    .addColumn("crawl_id", "uuid", (col) => col.notNull().references("crawls.id"))
    // アーカイブに残る名前 (`hidden-1`)。元の名前はクロールの行に在る。
    .addColumn("alias", "text", (col) => col.notNull())
    // 打った人の申告。
    .addColumn("disclosed_by", "text", (col) => col.notNull().check(sql`btrim(disclosed_by) <> ''`))
    .addColumn("disclosed_at", "timestamptz", (col) => col.notNull().defaultTo(sql`now()`))
    // #endregion hidden-script-disclosures-columns
    .execute();
  await db.schema
    .createIndex("hidden_script_disclosures_crawl_idx")
    .on("hidden_script_disclosures")
    .column("crawl_id")
    .execute();
};

export const down = async (db: Kysely<unknown>): Promise<void> => {
  await db.schema.dropTable("hidden_script_disclosures").execute();
};
