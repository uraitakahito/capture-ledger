/**
 * 054-add-capture-scripts-category
 *
 * 分類 (t-pj3r)。capture-scripts の catalog.json (profile `capture-scripts/7`) の `category` を写す。capture-workbench の
 * 新しいクロールの画面が、「ほかから選ぶ」の対象サイトの無い capture scripts をこの分類ごとに畳む。無ければ「分類なし」。
 *
 * ## 版ではなく id の性質 (`position` と同じ)
 *
 * 行は版ごとだが、分類は id に 1 つ。`scripts import` が各 id の全部の版に同じ値を書き (`setScriptCategories`)、手で足した
 * 新しい版は最新版の値を受け継ぐ (`addScript`)。import は毎回書くので、分類を書いていない catalog (`/6` も) では null に戻る。
 *
 * ## 形だけを見る
 *
 * 書ける id の集合は capture-scripts が持つ (その repo の tools/check.mjs の CATEGORIES)。ここは形 (英小文字で始まる英小文字・数字・-)
 * だけを見る —— 分類を足すたびに capture-ledger を変えないため。画面の名は capture-workbench の辞書が持つ。
 *
 * 足すだけの migration で、既存の行は null (分類なし)。
 */
import type { Kysely } from "kysely";
import { sql } from "kysely";

export const up = async (db: Kysely<unknown>): Promise<void> => {
  await db.schema
    .alterTable("capture_scripts")
    .addColumn("category", "text", (col) => col.check(sql`category ~ '^[a-z][a-z0-9-]*$'`))
    .execute();
};

export const down = async (db: Kysely<unknown>): Promise<void> => {
  await db.schema.alterTable("capture_scripts").dropColumn("category").execute();
};
