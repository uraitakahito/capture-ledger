/**
 * 隠した capture scripts の原本と乱数を出す (`pnpm run capture-scripts disclose` の芯。CAPTURE-74)。
 *
 * アーカイブを受け取った人は、出した JavaScript と乱数から指紋を計算し直し、アーカイブの行の `digest` と見比べる。
 * 出したことは `hidden_script_disclosures` (`053`) に残す。**記録を書けてから渡す** —— 逆にすると、記録の無い開示が残りうる。
 *
 * API は無い。乱数が在れば、候補のコードが走った物と同じかを誰でも確かめられるので、DB に入れる人の手だけに置く。
 */
import type { Kysely } from "kysely";

import type { Database } from "../db/database.js";
import { digestOf } from "./hidden.js";

/** 出す 1 本。 */
export interface DisclosedScript {
  alias: string;
  id: string;
  version: number;
  nonce: string;
  /** 乱数と JavaScript から計算し直した指紋。アーカイブの行の `digest` と同じはず。 */
  digest: string;
  jsSha256: string;
  source: string;
}

export type DiscloseResult =
  | { kind: "ok"; scripts: DisclosedScript[] }
  /** クロールが無い。 */
  | { kind: "missing" }
  /** 隠した本が無い。 */
  | { kind: "nothing" }
  /** 原本が届いていない別名 (flow が預ける前に落ちたクロール)。1 本でも在れば何も出さない。 */
  | { kind: "not-kept"; aliases: string[] };

export const discloseHidden = async (
  db: Kysely<Database>,
  { crawlId, by }: { crawlId: string; by: string },
): Promise<DiscloseResult> =>
  db.transaction().execute(async (trx) => {
    const crawl = await trx
      .selectFrom("crawls")
      .select("captureScripts")
      .where("id", "=", crawlId)
      .executeTakeFirst();
    if (crawl === undefined) return { kind: "missing" };
    const marked = crawl.captureScripts.flatMap((s) =>
      s.hidden === undefined ? [] : [{ ...s.hidden, script: s }],
    );
    if (marked.length === 0) return { kind: "nothing" };

    const shas = marked.flatMap(({ script }) => script.jsSha256 ?? []);
    const rows =
      shas.length === 0
        ? []
        : await trx
            .selectFrom("hiddenScriptSources")
            .select(["sha256", "source"])
            .where("sha256", "in", shas)
            .execute();
    const sources = new Map(rows.map((row) => [row.sha256, row.source]));

    const scripts: DisclosedScript[] = [];
    const absent: string[] = [];
    for (const { alias, nonce, script } of marked) {
      const jsSha256 = script.jsSha256;
      const source = jsSha256 === undefined ? undefined : sources.get(jsSha256);
      if (jsSha256 === undefined || source === undefined) {
        absent.push(alias);
        continue;
      }
      scripts.push({
        alias,
        id: script.id,
        version: script.version,
        nonce,
        digest: digestOf(nonce, source),
        jsSha256,
        source,
      });
    }
    if (absent.length > 0) return { kind: "not-kept", aliases: absent };

    await trx
      .insertInto("hiddenScriptDisclosures")
      .values(scripts.map(({ alias }) => ({ crawlId, alias, disclosedBy: by })))
      .execute();
    return { kind: "ok", scripts };
  });
