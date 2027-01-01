#!/usr/bin/env node
/**
 * docs のデータベースの図の元 (docs-site/figures/databases.json) が言う表と列が、本物の Postgres と合うかを見る。
 *
 * 図は `scripts/docs-figures.mjs` が描き、描いた物が元より古くないことは同じ script の `--check` が見る。元そのものが
 * migration に付いて来ているかは、migration を当てた DB に訊かないと分からない。**それを見るのは、ここだけ。**
 * 表や列を足して図の元を直し忘れると、ここが赤くなる。
 *
 *   - 表の顔ぶれ (capture-ledger の DB の全部。Kysely の帳簿も)
 *   - 列の名・型・NULL が入るか・並び
 *   - 主キー・一意 (条件つきの索引は、列だけでは一意と言えないので数えない)・外部キーの指す先
 *   - 点線の結び (`links`) の両端の列が在り、外部キーの在る組でないこと
 *
 * OpenFGA の DB の表は見ない。CI のこの DB には無く、バージョンを固定した OpenFGA が自分で作る。
 *
 * CI の check job が、migration を当てた後に走らせる (`.github/workflows/ci.yaml`)。手元でも走る:
 *
 *   pnpm run build:tools && DATABASE_URL=postgres://… node dist/tools/db-figures-smoke.js
 *
 * 読むだけで、何も書かない。違えば、違う行を全部並べてから終了コード 1。
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { sql } from "kysely";

import { createKyselyClient } from "../db/kysely.js";
import { ROOT } from "./root.js";

const SOURCE = "docs-site/figures/databases.json";

interface Source {
  groups: { id: string; db: string }[];
  /** 列は「<名> <型>[?] [pk] [uk] [-> <表>.<列>]…」の 1 行。 */
  tables: Record<string, { group: string; columns: string[] }>;
  /** 外部キーの無い、値だけの結び。[<表>.<列>, <表>.<列>] */
  links: [string, string][];
}

interface Column {
  table: string;
  name: string;
  type: string;
  nullable: boolean;
  primary: boolean;
  unique: boolean;
  references: string[];
}

const databaseUrl = process.env["DATABASE_URL"];
if (!databaseUrl) {
  console.error("DATABASE_URL が無い。migration を当てた DB を指して走らせること");
  process.exit(1);
}

const SHORT_TYPES: Record<string, string> = {
  "timestamp with time zone": "timestamptz",
  "character varying(255)": "varchar",
};

/** DB の列を、図の元と同じ 1 行に書く。 */
const lineOf = (column: Column): string =>
  [
    column.name,
    `${SHORT_TYPES[column.type] ?? column.type}${column.nullable ? "?" : ""}`,
    ...(column.primary ? ["pk"] : []),
    ...(column.unique ? ["uk"] : []),
    ...column.references.map((reference) => `-> ${reference}`),
  ].join(" ");

const source = JSON.parse(readFileSync(join(ROOT, SOURCE), "utf8")) as Source;
const db = createKyselyClient(databaseUrl);

const { rows } = await sql<Column>`
  SELECT
    c.relname AS "table",
    a.attname AS "name",
    format_type(a.atttypid, a.atttypmod) AS "type",
    NOT a.attnotnull AS "nullable",
    EXISTS (
      SELECT 1 FROM pg_index i
      WHERE i.indrelid = c.oid AND i.indisprimary AND a.attnum = ANY (i.indkey)
    ) AS "primary",
    EXISTS (
      SELECT 1 FROM pg_index i
      WHERE i.indrelid = c.oid AND i.indisunique AND NOT i.indisprimary AND i.indpred IS NULL
        AND a.attnum = ANY (i.indkey)
    ) AS "unique",
    ARRAY (
      SELECT format('%s.%s', target.relname, ta.attname)
      FROM pg_constraint k
      CROSS JOIN LATERAL unnest(k.conkey, k.confkey) AS pair (own, other)
      JOIN pg_class target ON target.oid = k.confrelid
      JOIN pg_attribute ta ON ta.attrelid = k.confrelid AND ta.attnum = pair.other
      WHERE k.conrelid = c.oid AND k.contype = 'f' AND pair.own = a.attnum
      ORDER BY k.conname
    ) AS "references"
  FROM pg_class c
  JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
  WHERE c.relkind = 'r' AND c.relnamespace = 'public'::regnamespace
  ORDER BY c.relname, a.attnum
`.execute(db);
await db.destroy();

const actual = new Map<string, string[]>();
for (const column of rows) {
  actual.set(column.table, [...(actual.get(column.table) ?? []), lineOf(column)]);
}

const own = new Set(source.groups.filter((g) => g.db === "capture-ledger").map((g) => g.id));
const drawn = new Map(
  Object.entries(source.tables)
    .filter(([, table]) => own.has(table.group))
    .map(([name, table]) => [name, table.columns]),
);

const problems: string[] = [];
for (const [name, columns] of actual) {
  const inFigure = drawn.get(name);
  if (inFigure === undefined) {
    problems.push(`表 ${name} が図の元に無い`);
    continue;
  }
  for (const line of columns.filter((l) => !inFigure.includes(l))) {
    problems.push(`${name}: DB は「${line}」。図の元に無い`);
  }
  for (const line of inFigure.filter((l) => !columns.includes(l))) {
    problems.push(`${name}: 図の元の「${line}」が DB に無い`);
  }
  if (
    columns.join() !== inFigure.join() &&
    [...columns].sort().join() === [...inFigure].sort().join()
  ) {
    problems.push(`${name}: 列の並びが DB と違う`);
  }
}
for (const name of drawn.keys()) {
  if (!actual.has(name)) problems.push(`図の元の表 ${name} が DB に無い`);
}

/** 図の元の「<表>.<列>」の行。OpenFGA の表の分も引く。 */
const drawnLine = (at: string): string | undefined => {
  const [table = "", column = ""] = at.split(".");
  return source.tables[table]?.columns.find((line) => line.startsWith(`${column} `));
};
for (const [from, to] of source.links) {
  for (const end of [from, to]) {
    if (drawnLine(end) === undefined) problems.push(`links の ${end} が、図の元の表に無い`);
  }
  if (drawnLine(from)?.includes(`-> ${to}`)) {
    problems.push(`links の ${from} → ${to} は外部キーが在る (実線で出るので、links から外す)`);
  }
}

if (problems.length > 0) {
  console.error(`${SOURCE} が DB と違う:\n`);
  for (const problem of problems) console.error(`  ${problem}`);
  console.error(
    "\n元を直し、図を描き直して一緒に commit する (docs の「開発環境」の「ページの図を描き直す」)。",
  );
  process.exit(1);
}
console.log(
  `✓ データベースの図の元は DB と合う (${String(actual.size)} 表・${String(rows.length)} 列)`,
);
