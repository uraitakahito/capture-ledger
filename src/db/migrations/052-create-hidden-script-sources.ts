/**
 * 052-create-hidden-script-sources
 *
 * 中身を隠した capture scripts の、ページに置いた JavaScript (原本) を持つ表 (CAPTURE-74)。
 *
 * アーカイブに残るのは指紋だけなので、後から「置いたのはこのコードだ」と示すには、指紋に入れたバイト列そのものが要る。
 * flow が、変換の後・取り込みの前に預ける (`POST /api/crawls/:id/hidden-scripts`)。
 *
 * ## 鍵は中身の SHA-256
 *
 * 同じ JavaScript を何度走らせても 1 行。どのクロールのどれかは、クロールの行の `capture_scripts[].jsSha256` が指す
 * (預かった時に書く)。**行は消さない** —— 登録済みの capture script を消しても、過去のアーカイブの指紋は残っている。
 */
import type { Kysely } from "kysely";
import { sql } from "kysely";

export const up = async (db: Kysely<unknown>): Promise<void> => {
  await db.schema
    .createTable("hidden_script_sources")
    // #region hidden-script-sources-columns
    // source の UTF-8 の SHA-256。DB が打つので、中身と食い違わない。
    .addColumn("sha256", "text", (col) =>
      col
        .generatedAlwaysAs(sql`encode(digest(source, 'sha256'), 'hex')`)
        .stored()
        .primaryKey(),
    )
    // BrowserHive に送ったのと同じ JavaScript。
    .addColumn("source", "text", (col) => col.notNull().check(sql`source <> ''`))
    .addColumn("created_at", "timestamptz", (col) => col.notNull().defaultTo(sql`now()`))
    // #endregion hidden-script-sources-columns
    .execute();
};

export const down = async (db: Kysely<unknown>): Promise<void> => {
  await db.schema.dropTable("hidden_script_sources").execute();
};
