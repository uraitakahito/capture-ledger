/**
 * 055-create-crawl-robots
 *
 * robots.txt を読んだ結果と、見送りに当たった行 (CAPTURE-475 の段 1)。これまで robots.txt で見送ったページに残るのは
 * `skip_reason = 'robots'` の 1 語だけで、何行目で断られたかも、robots.txt を読めたかどうかも、どこにも残らなかった。
 *
 * ## 3 つに分ける
 *
 * - `crawl_robots`: 段とホストごとに 1 行。robots.txt を読んだ結果 (取れた・無かった (4xx)・読めなかった (5xx)・
 *   届かなかった・読まなかった (`respect_robots` が偽))・HTTP の状態・取った時刻・読んだ名乗り・照らした名。
 *   **見送りの無いホストも残す** —— 読めずに全部撮ったホスト (RFC 9309 は 5xx と届かない時を「全部禁止」とするが、
 *   capture-scheduler は「制限なし」として撮る) は、ここにしか出ない。
 * - `crawl_robots_lines`: 段とホストごとの、当たった行の字と組の `User-agent` の行。当たった行だけを持つ。
 * - `crawl_pages.robots_line`: ページごとには行の番号だけ。**行の字をページごとに持たない** —— 段の報告は 1 回の
 *   POST に段の結果をみな載せ (上限は Fastify の既定の 1 MiB)、字をページごとに送ると、見送りの多い段で上限に近づく。
 *
 * ## 行の番号
 *
 * robots-parser の `getMatchingLineNumber` の物で、1 から数えた物理の行 (コメントと空の行も数える)。-1 は「断られたが
 * 当たった行が無い」—— robots.txt と scheme の違う URL を robots-parser は断ると答える (http と https が同じホストに
 * 混ざった時。直していない)。空は、この版より前の記録か、robots.txt と関わらないページ。
 *
 * ## ホストは port 付き
 *
 * `crawl_pages.host` と同じ形にする (ページの行から当たった行を引くため)。画面に出すホスト名は、読む時に port を外す
 * (`crawl_decisions` と同じ)。
 *
 * ## クロールと一緒に消す
 *
 * ほかのクロールの表 (`crawl_pages`・`crawl_decisions`) と同じく `on delete cascade`。無いと、クロールを消す道と
 * CI の smoke の後片付けが外部の鍵の違反で落ちる。
 *
 * 足すだけの migration で、既存の行は空のまま (書き足さない —— 撮った時の robots.txt が無い)。
 */
import type { Kysely } from "kysely";
import { sql } from "kysely";

export const up = async (db: Kysely<unknown>): Promise<void> => {
  await db.schema
    .alterTable("crawl_pages")
    .addColumn("robots_line", "integer", (col) =>
      col.check(sql`robots_line = -1 OR robots_line > 0`),
    )
    .execute();

  await db.schema
    .createTable("crawl_robots")
    // #region crawl-robots-columns
    .addColumn("crawl_id", "uuid", (col) =>
      col.notNull().references("crawls.id").onDelete("cascade"),
    )
    // 読んだ段の深さ (起点の段は 0)。
    .addColumn("depth", "integer", (col) => col.notNull().check(sql`depth >= 0`))
    // `crawl_pages.host` と同じ形 (port 付き)。
    .addColumn("host", "text", (col) => col.notNull().check(sql`host <> ''`))
    // 読んだ robots.txt の scheme と host (`http://web-fixtures.capture-ledger:8080`)。段の最初の URL の scheme。
    .addColumn("origin", "text", (col) => col.notNull().check(sql`origin <> ''`))
    .addColumn("outcome", "text", (col) =>
      col
        .notNull()
        .check(sql`outcome IN ('fetched', 'missing', 'server-error', 'unreachable', 'not-read')`),
    )
    // fetched・missing・server-error の時だけ。
    .addColumn("http_status", "integer", (col) => col.check(sql`http_status BETWEEN 100 AND 599`))
    // 取りに行った時刻。読まなかった (not-read) 時は空。
    .addColumn("fetched_at", "timestamptz")
    // 読んだ名乗り (撮る時と同じ字)。読まなかった時も、撮る名乗りを残す。
    .addColumn("user_agent", "text", (col) => col.notNull())
    // 照らした名 (`BrowserHive` か `*`)。
    .addColumn("token", "text", (col) => col.notNull().check(sql`token <> ''`))
    // #endregion crawl-robots-columns
    .addPrimaryKeyConstraint("crawl_robots_pkey", ["crawl_id", "depth", "host"])
    .addCheckConstraint(
      "crawl_robots_status_by_outcome",
      sql`(http_status IS NOT NULL) = (outcome IN ('fetched', 'missing', 'server-error'))`,
    )
    .addCheckConstraint(
      "crawl_robots_fetched_at_by_outcome",
      sql`(fetched_at IS NULL) = (outcome = 'not-read')`,
    )
    .execute();

  await db.schema
    .createTable("crawl_robots_lines")
    // #region crawl-robots-lines-columns
    .addColumn("crawl_id", "uuid", (col) => col.notNull())
    .addColumn("depth", "integer", (col) => col.notNull())
    .addColumn("host", "text", (col) => col.notNull())
    // 当たった行の番号 (1 から)。
    .addColumn("line", "integer", (col) => col.notNull().check(sql`line > 0`))
    // その行の字 (1,024 字まで。capture-scheduler が切る)。
    .addColumn("rule", "text", (col) => col.notNull().check(sql`char_length(rule) <= 1024`))
    // 組の頭の `User-agent` の行の番号。
    .addColumn("group_line", "integer", (col) =>
      col.notNull().check(sql`group_line > 0 AND group_line < line`),
    )
    // 組の `User-agent` の行の字 (2 行以上は改行で継ぐ。1,024 字まで)。
    .addColumn("agents", "text", (col) =>
      col.notNull().check(sql`agents <> '' AND char_length(agents) <= 1024`),
    )
    // #endregion crawl-robots-lines-columns
    .addPrimaryKeyConstraint("crawl_robots_lines_pkey", ["crawl_id", "depth", "host", "line"])
    .addForeignKeyConstraint(
      "crawl_robots_lines_robots_fkey",
      ["crawl_id", "depth", "host"],
      "crawl_robots",
      ["crawl_id", "depth", "host"],
      (fk) => fk.onDelete("cascade"),
    )
    .execute();
};

export const down = async (db: Kysely<unknown>): Promise<void> => {
  await db.schema.dropTable("crawl_robots_lines").execute();
  await db.schema.dropTable("crawl_robots").execute();
  await db.schema.alterTable("crawl_pages").dropColumn("robots_line").execute();
};
