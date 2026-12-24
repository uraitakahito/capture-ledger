#!/usr/bin/env node
/**
 * アーカイブの一覧の絞りと続き (CAPTURE-25) の読む SQL を、本物の Postgres に当てる (CI の check の job)。
 *
 * `ILIKE` の逃がし (`escape '\'`)・大文字と小文字・`since` は含み `until` は含まない・完全かの 3 つ・時刻と id の組の
 * 続き (同じ時刻の行が境をまたいでも、落とさず重ねない)・**続きの読みが撮った時刻の索引で読み始めること**は、
 * 試験の記録する DB では確かめられない。索引は explain に出る名前で見る。
 *
 * 自分の物 (組織 smoke-<pid> の host・鍵が smoke-<pid>/ で始まるアーカイブ) だけを足して、最後に消す。絞りは
 * いつも自分の host で掛けるので、ほかの行が在る DB でも答えは変わらない。**使い捨ての DB を指して走らせること**
 * —— 統計を取り直す (`analyze archives`)。
 */
import { randomUUID } from "node:crypto";

import { sql } from "kysely";

import {
  ARCHIVES_PAGE_SIZE,
  archiveListQuery,
  pageOf,
  type ArchiveListQuery,
} from "../api/archive-list.js";
import { createKyselyClient } from "../db/kysely.js";

const databaseUrl = process.env["DATABASE_URL"];
if (!databaseUrl) {
  console.error("DATABASE_URL が無い。使い捨ての DB を指して走らせること");
  process.exit(1);
}

const db = createKyselyClient(databaseUrl);
const org = `smoke-${String(process.pid)}`;
const prefix = `${org}/`;
const HOST = `https://${org}.test`;
const results: { name: string; ok: boolean; detail: string }[] = [];
const check = (name: string, ok: boolean, detail = "") => {
  results.push({ name, ok, detail });
};

const INDEX = "archives_captured_at_idx";
const T = new Date("2026-12-01T00:00:00.000Z");
const minutes = (n: number) => new Date(T.getTime() + n * 60_000);

const insert = async (
  path: string,
  capturedAt: Date,
  complete: boolean | null,
): Promise<string> => {
  const id = randomUUID();
  await sql`
    insert into archives (id, task_id, bucket, object_key, source_url, captured_at, wacz_complete)
    values (${id}, ${randomUUID()}, 'smoke', ${`${prefix}${id}`}, ${`${HOST}${path}`}, ${capturedAt},
      ${complete})`.execute(db);
  return id;
};

const list = async (query: ArchiveListQuery) => {
  const found = await archiveListQuery(db, query, true).execute();
  return pageOf(found, true);
};

try {
  const percent = await insert("/sale/50%off", minutes(-10), true);
  const plain = await insert("/sale/50xoff", minutes(-11), true);
  const underscore = await insert("/a_b", minutes(-12), false);
  const at = await insert("/edge/at", T, null);
  const before = await insert("/edge/before", minutes(-1), true);
  // 続きの境: 同じ時刻の 55 本 (1 ページ 50 本の境をまたぐ)
  await sql`
    insert into archives (id, task_id, bucket, object_key, source_url, captured_at, wacz_complete)
    select gen_random_uuid(), gen_random_uuid(), 'smoke', ${prefix}::text || 'tie-' || g::text,
      ${HOST}::text || '/tie/' || g::text, ${minutes(-100)}::timestamptz, true
    from generate_series(1, ${ARCHIVES_PAGE_SIZE + 5}::int) g`.execute(db);
  // 索引が効く大きさにするための行
  await sql`
    insert into archives (id, task_id, bucket, object_key, source_url, captured_at)
    select gen_random_uuid(), gen_random_uuid(), 'smoke', ${prefix}::text || 'filler-' || g::text,
      ${HOST}::text || '/filler/' || g::text, ${minutes(-200)}::timestamptz - make_interval(mins => g)
    from generate_series(1, 3000) g`.execute(db);
  await sql`analyze archives`.execute(db);

  // ── url ────────────────────────────────────────────────
  const sale = await list({ url: `${org}.test/sale/50%off` });
  check(
    "% は字のまま探す (型の字にならない)",
    JSON.stringify(sale.rows.map((r) => r.id)) === JSON.stringify([percent]),
    JSON.stringify(sale.rows.map((r) => r.sourceUrl)),
  );
  const underscored = await list({ url: `${org}.test/a_b` });
  check(
    "_ は字のまま探す",
    JSON.stringify(underscored.rows.map((r) => r.id)) === JSON.stringify([underscore]),
    JSON.stringify(underscored.rows.map((r) => r.sourceUrl)),
  );
  const loud = await list({ url: `${org.toUpperCase()}.TEST/SALE/50` });
  check(
    "大文字と小文字を区別しない・含む字で当たる",
    JSON.stringify(loud.rows.map((r) => r.id)) === JSON.stringify([percent, plain]),
    JSON.stringify(loud.rows.map((r) => r.sourceUrl)),
  );

  // ── since・until ───────────────────────────────────────
  const since = await list({ url: `${org}.test/edge/`, since: T.toISOString() });
  check(
    "since はその時刻を含む",
    JSON.stringify(since.rows.map((r) => r.id)) === JSON.stringify([at]),
    JSON.stringify(since.rows.map((r) => r.capturedAt)),
  );
  const until = await list({ url: `${org}.test/edge/`, until: T.toISOString() });
  check(
    "until はその時刻を含まない",
    JSON.stringify(until.rows.map((r) => r.id)) === JSON.stringify([before]),
    JSON.stringify(until.rows.map((r) => r.capturedAt)),
  );

  // ── complete ───────────────────────────────────────────
  const edges = { url: `${org}.test/`, since: minutes(-12).toISOString() };
  const yes = await list({ ...edges, complete: "yes" });
  const no = await list({ ...edges, complete: "no" });
  const unknown = await list({ ...edges, complete: "unknown" });
  check(
    "完全か: yes は true・no は false・unknown は null の行",
    JSON.stringify(yes.rows.map((r) => r.id)) === JSON.stringify([before, percent, plain]) &&
      JSON.stringify(no.rows.map((r) => r.id)) === JSON.stringify([underscore]) &&
      JSON.stringify(unknown.rows.map((r) => r.id)) === JSON.stringify([at]),
    JSON.stringify({ yes: yes.rows.length, no: no.rows.length, unknown: unknown.rows.length }),
  );

  // ── 時刻と id の組の続き ───────────────────────────────
  const tie = { url: `${org}.test/tie/` };
  const first = await list(tie);
  const second = first.next === null ? undefined : await list({ ...tie, ...first.next });
  const seen = [...first.rows, ...(second?.rows ?? [])].map((r) => r.id);
  check(
    "同じ時刻の行が境をまたいでも、続きで落とさず重ねない",
    first.rows.length === ARCHIVES_PAGE_SIZE &&
      second?.rows.length === 5 &&
      second.next === null &&
      new Set(seen).size === ARCHIVES_PAGE_SIZE + 5,
    JSON.stringify({
      first: first.rows.length,
      second: second?.rows.length,
      unique: new Set(seen).size,
    }),
  );
  check(
    "同じ時刻の行は id の大きい順",
    JSON.stringify(seen) === JSON.stringify([...seen].sort().reverse()),
    "",
  );

  // ── 索引 ───────────────────────────────────────────────
  // 表の走査を外して見る (表が小さいと planner が走査と sort を選び、索引の条件の有無で揺れる)。見るのは、索引を
  // 使うと決めた時に、続きの位置 (行の比べ) から撮った時刻の条件を引き出して読み始めるか
  const plan = await db.transaction().execute(async (trx) => {
    await sql`set local enable_seqscan = off`.execute(trx);
    return archiveListQuery(
      trx,
      { before: minutes(-300).toISOString(), beforeId: randomUUID(), url: `${org}.test/filler/` },
      true,
    ).explain();
  });
  // explain の行 (`QUERY PLAN`)。撮った時刻の索引の走査の直下に、撮った時刻の索引の条件が在るかを見る ——
  // 「Index Cond」の字は絵の表の join (主キーの索引) にも出るので、字が在るだけでは見分けられない
  const lines = plan.map((line) => String(Object.values(line)[0]));
  const scan = lines.findIndex((line) => line.includes(`using ${INDEX}`));
  check(
    `続きの読みは撮った時刻の索引 (${INDEX}) の条件で読み始める`,
    scan >= 0 && /Index Cond: .*captured_at/.test(lines[scan + 1] ?? ""),
    lines.join("\n"),
  );
} finally {
  await sql`delete from archives where bucket = 'smoke' and object_key like ${`${prefix}%`}`.execute(
    db,
  );
  await db.destroy();
}

for (const { name, ok, detail } of results) {
  console.log(`${ok ? "✓" : "✗"} ${name}${ok ? "" : ` —— ${detail}`}`);
}
const failed = results.filter((result) => !result.ok).length;
if (failed > 0) {
  console.error(`\n${String(failed)} 件が期待と違う (${String(results.length)} 件中)`);
  process.exit(1);
}
console.log(
  `✓ archives smoke: ${String(results.length)} 件とも期待どおり (組織 ${org} の行は消した)`,
);
