/**
 * 051-add-capture-scripts-archive
 *
 * Capture script の版に、アーカイブに何を残すか (`archive`) を足す (CAPTURE-74)。
 *
 * `source` (既定) は今までどおり、ページに置いた JavaScript と名前がアーカイブに残る。`digest` の版は、名前が別名
 * (`hidden-1`) に、JavaScript が指紋 (乱数を混ぜた SHA-256) に替わる。**版の性質**で、変えたら版を足す
 * (`options`・`sites`・`params` と同じ)。
 *
 * ## `digest` の版は渡す値 (`options`) を持てない
 *
 * Capture script は渡す値を自分の名前で引く (`__bh.opts["autoscroll"]`)。別名で走らせると引けず、黙って既定の値で
 * 動く。CLI の `add` とクロールを始める所が、先に読める文で断る。
 *
 * ## `hidden-` で始まる id を登録させない
 *
 * アーカイブに残る名前だけで「隠した物の別名か、登録済みの capture script か」を分けるため (`inline-` を空けた `019` と同じ)。
 */
import type { Kysely } from "kysely";
import { sql } from "kysely";

export const up = async (db: Kysely<unknown>): Promise<void> => {
  await db.schema
    .alterTable("capture_scripts")
    // #region capture-scripts-archive
    // アーカイブに残す物。source は JavaScript と名前、digest は別名と指紋だけ。
    .addColumn("archive", "text", (col) =>
      col
        .notNull()
        .defaultTo("source")
        .check(sql`archive IN ('source', 'digest')`),
    )
    // #endregion capture-scripts-archive
    .execute();
  await sql`ALTER TABLE capture_scripts
    ADD CONSTRAINT capture_scripts_digest_without_options
      CHECK (archive <> 'digest' OR options = '{}'::jsonb),
    ADD CONSTRAINT capture_scripts_id_not_hidden CHECK (id NOT LIKE 'hidden-%')`.execute(db);
};

export const down = async (db: Kysely<unknown>): Promise<void> => {
  await sql`ALTER TABLE capture_scripts
    DROP CONSTRAINT capture_scripts_id_not_hidden,
    DROP CONSTRAINT capture_scripts_digest_without_options`.execute(db);
  await db.schema.alterTable("capture_scripts").dropColumn("archive").execute();
};
