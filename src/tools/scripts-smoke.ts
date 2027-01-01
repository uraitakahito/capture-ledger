#!/usr/bin/env node
/**
 * Capture scripts の CLI (`pnpm run capture-scripts`) を、本物の Postgres に当てる。
 *
 * 試験は DB を立てない。`test/recording-db.ts` は Kysely が組んだ SQL を記録するが、その SQL が
 * Postgres で本当に通るか、バージョンを本当に絞るか、`020` の表が本当にバージョンを足すかは見られない。Capture scripts を読むエンドポイント
 * (`GET /api/capture-scripts/:id/versions/:version` など) は CLI と同じ関数 (`readScript`・`listScripts` の id・
 * `addHostTypes`・`readHostTypes`) を呼ぶので、**それを Postgres で見るのは、ここだけ。**
 *
 * CI の check job が、migration を当てた後に走らせる (`.github/workflows/ci.yaml`)。手元でも走る:
 *
 *   pnpm run build && pnpm run build:tools && DATABASE_URL=postgres://… node dist/tools/scripts-smoke.js
 *
 * **向ける DB は使い捨てのものにすること。** 自分の id (`smoke-<pid>`) の行と、自分で足した受け皿の型
 * (中身に pid を書くので、ほかと重ならない) だけを足して最後に消し、ほかの行には触らないが、それでも書く。
 *
 * catalog は一時ディレクトリに書く。CI の check job は submodule を取らないので、
 * `.upstream/capture-scripts` は読めない。
 *
 * どれか 1 つでも期待と違えば、全部を並べてから終了コード 1。
 */
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import pg from "pg";
import { ROOT } from "./root.js";

const CLI = resolve(ROOT, "dist/scripts/cli.js");
const databaseUrl = process.env["DATABASE_URL"];
if (!databaseUrl) {
  console.error("DATABASE_URL が無い。使い捨ての DB を指して走らせること");
  process.exit(1);
}
if (!existsSync(CLI)) {
  console.error("dist/scripts/cli.js が無い。先に pnpm run build");
  process.exit(1);
}

const id = `smoke-${String(process.pid)}`;
const imported = `${id}-import`;
// 対象サイト (`021`) の CHECK を DB に直に当てる行。取り込みと CLI は同じ式で先に断るので、DB の守りはここでしか見えない
const sited = `${id}-site`;
// CLI で対象サイトを付けて足す 2 本 (起点で選ばれる物と、選ばれない物)
const onExample = `${id}-ex`;
const onOther = `${id}-other`;
// 宣言 (`024`) つきで取り込む 1 本。名前に `_` を含む宣言が読み返しても化けないことを見る
const withDecl = `${id}-params`;
// catalog の並びが既定の実行順になることを見る 2 本。id と逆の順に書く (`029`)
const orderZ = `${id}-order-z`;
const orderA = `${id}-order-a`;
// 分類 (`054`。t-pj3r) を /7 の catalog で取り込み、バージョンを足し、/6 で取り込み直す 1 本
const categorized = `${id}-cat`;
// 中身を隠すバージョン (`051`) を足す 1 本と、それを走らせたことにするクロール (`052`・`053`)
const hiding = `${id}-hide`;
const hiddenCrawl = randomUUID();
// 隠した物の原本。pid を書くので、ほかの行とは重ならない
const HIDDEN_JS = `/* ${id} の隠した物 */\n`;
const NONCE = "ab".repeat(32);
// 中身の違う 2 本。古いバージョンを読めたかを、中身で区別する
const A = `// ${id} の v1\nglobalThis.__bh.report({ v: 1 });\n`;
const B = `// ${id} の v2\nglobalThis.__bh.report({ v: 2 });\n`;
// pid を書くので、手元の DB に向けても、既に在る型と同じ中身にはならない
const TYPES = `// ${id}\ndeclare var __bh: { report(data: object): void };\n`;

const pool = new pg.Pool({ connectionString: databaseUrl });
const work = mkdtempSync(join(tmpdir(), "scripts-smoke-"));
/** 鍵の順に依らない比べ方。jsonb は object の鍵を並べ替えて持つ (短い鍵が先) ので、書いた順とは一致しない */
const canonical = (value: unknown) =>
  JSON.stringify(value, (_key, item: unknown) =>
    typeof item === "object" && item !== null && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : item,
  );
const results: { name: string; ok: boolean; detail: string }[] = [];
const check = (name: string, ok: boolean, detail = "") => {
  results.push({ name, ok, detail });
};

/** CLI を子プロセスで走らせる。接続先は旗で明示する (環境変数に頼らない)。 */
const cli = (args: string[], input?: string) => {
  const run = spawnSync(process.execPath, [CLI, ...args, "--database-url", databaseUrl], {
    encoding: "utf8",
    input: input ?? "",
  });
  return { status: run.status, stdout: run.stdout, stderr: run.stderr };
};
/** 期待と違ったときに出す手がかり。CLI の予期しない誤りは標準出力に JSON で出るので、両方を見る。 */
const why = (run: ReturnType<typeof cli>) =>
  `rc=${String(run.status)} ${(run.stderr.trim() || run.stdout.trim()).split("\n")[0]?.slice(0, 200)}`;
const write = (name: string, text: string) => {
  const path = join(work, name);
  writeFileSync(path, text);
  return path;
};

try {
  let run = cli(["add", id, "--file", write("a.ts", A)]);
  const first = run;
  run = cli(["add", id, "--file", write("b.ts", B)]);
  check(
    "中身の違う 2 本を足すと v1 と v2 になる",
    first.status === 0 && first.stdout.includes(`${id} v1`) && run.stdout.includes(`${id} v2`),
    `${why(first)} / ${why(run)}`,
  );

  // 021: 対象サイトを書かずに足したバージョンの対象サイトは空。CHECK は形を見る
  const sitesOf = await pool.query<{ sites: string[] }>(
    "SELECT sites FROM capture_scripts WHERE id = $1 AND version = 1",
    [id],
  );
  check(
    "021: 対象サイトを書かずに足したバージョンの対象サイトは空",
    Array.isArray(sitesOf.rows[0]?.sites) && sitesOf.rows[0].sites.length === 0,
    JSON.stringify(sitesOf.rows),
  );
  let siteVersion = 0;
  /** 対象サイトだけを変えて 1 行足す。断られたら Postgres の誤りの code (23514 は CHECK) */
  const insertSites = (sites: string[]) =>
    pool
      .query(
        "INSERT INTO capture_scripts (id, version, phase, source, sites) VALUES ($1, $2, 'behavior', 'x;', $3)",
        [sited, (siteVersion += 1), sites],
      )
      .then(
        () => "ok",
        // 誤りは DatabaseError とは限らない (繋がらないときの誤りにも code がある)。読むのは code だけ
        (err: { code?: unknown }) => String(err.code),
      );
  let said = await insertSites(["Google.com"]);
  check("021: 対象サイトの CHECK は大文字のホスト名を断る", said === "23514", said);
  said = await insertSites(["google.com:443"]);
  check("021: 対象サイトの CHECK はポートを断る", said === "23514", said);
  said = await insertSites(["xn--wgv71a.jp", "web-fixtures.capture-ledger"]);
  check("021: 対象サイトの CHECK は punycode と開発のホスト名を通す", said === "ok", said);

  run = cli(["show", id, "--version", "1"]);
  check(
    "show --version 1 は古いバージョンの中身を出す",
    run.status === 0 && run.stdout === A,
    why(run),
  );

  run = cli(["show", id]);
  check(
    "show はバージョンを省くと最新バージョンの中身を出す",
    run.status === 0 && run.stdout === B,
    why(run),
  );

  run = cli(["disable", id, "--version", "1"]);
  run = cli(["show", id, "--version", "1"]);
  check(
    "無効にしたバージョンも show --version で読める (有効かどうかは見ない)",
    run.status === 0 && run.stdout === A,
    why(run),
  );

  run = cli(["list", id, "--all", "--json"]);
  // 試験が形を確かめる欄 (createdAt) は unknown のまま
  let versions: { id: string; version: number; createdAt: unknown }[] = [];
  try {
    versions = JSON.parse(run.stdout) as typeof versions;
  } catch {
    // 読めなければ空のまま
  }
  check(
    "list <id> --all --json は、その id のバージョンだけを新しい順に、取り込んだ時刻つき・source なしで返す",
    run.status === 0 &&
      versions.map((v) => `${v.id}@${String(v.version)}`).join(",") === `${id}@2,${id}@1` &&
      versions.every((v) => typeof v.createdAt === "string" && !("source" in v)),
    `${why(run)} ${JSON.stringify(versions).slice(0, 200)}`,
  );

  run = cli(["list", id]);
  check(
    "list <id> は --all が無ければ最新バージョンだけ",
    run.status === 0 && run.stdout.includes(`${id} v2`) && !run.stdout.includes(`${id} v1`),
    why(run),
  );

  run = cli(["show", id, "--version", "9"]);
  check(
    "無いバージョンは終了コード 1 で、そのバージョンが無いと言う",
    run.status === 1 && run.stderr.includes(`${id} に v9 は無い`),
    why(run),
  );

  run = cli(["list", `${id}-nothing`]);
  check("名指しした id が無ければ、終了コード 1", run.status === 1, why(run));

  // import は catalog と同じ置き場所の types/host.d.ts も写す
  const dir = join(work, "capture-scripts");
  mkdirSync(join(dir, "scripts"), { recursive: true });
  mkdirSync(join(dir, "types"));
  writeFileSync(
    join(dir, "catalog.json"),
    JSON.stringify({
      profile: "capture-scripts/6",
      scripts: [
        {
          id: imported,
          phase: "behavior",
          file: "scripts/x.ts",
          summary: "smoke",
          sites: ["site.test"],
        },
      ],
    }),
  );
  writeFileSync(join(dir, "scripts", "x.ts"), A);
  writeFileSync(join(dir, "types", "host.d.ts"), TYPES);

  run = cli(["import", dir]);
  check(
    "import は受け皿の型も足す (✓ host.d.ts)",
    run.status === 0 &&
      run.stdout.includes(`✓ ${imported} v1`) &&
      /✓ host\.d\.ts v\d+/.test(run.stdout),
    why(run),
  );

  run = cli(["types"]);
  check("types は取り込んだ型をそのまま出す", run.status === 0 && run.stdout === TYPES, why(run));

  run = cli(["import", dir]);
  check(
    "もう 1 度 import しても、中身が同じなら型のバージョンは増えない (= host.d.ts)",
    run.status === 0 && /= host\.d\.ts v\d+/.test(run.stdout),
    why(run),
  );

  const { rows } = await pool.query<{ n: number }>(
    "SELECT count(*)::int AS n FROM host_types WHERE source = $1",
    [TYPES],
  );
  check("型の行は 1 つだけ", rows[0]?.n === 1, `行=${String(rows[0]?.n)}`);

  const importedSites = await pool.query<{ sites: string[] }>(
    "SELECT sites FROM capture_scripts WHERE id = $1",
    [imported],
  );
  check(
    "import は catalog の対象サイトをバージョンに入れる",
    JSON.stringify(importedSites.rows.map((row) => row.sites)) === JSON.stringify([["site.test"]]),
    JSON.stringify(importedSites.rows),
  );

  // catalog の並びが既定の実行順 (029)。id と逆の順に書いて、list --seed の順を見る。ほかの行も
  // 返るので、順を見るのは自分の id だけ
  const orderDir = join(work, "order-scripts");
  mkdirSync(join(orderDir, "scripts"), { recursive: true });
  writeFileSync(join(orderDir, "scripts", "z.ts"), A);
  writeFileSync(join(orderDir, "scripts", "a.ts"), B);
  const writeOrder = (ids: string[]) => {
    writeFileSync(
      join(orderDir, "catalog.json"),
      JSON.stringify({
        profile: "capture-scripts/6",
        scripts: ids.map((script) => ({
          id: script,
          phase: "behavior",
          file: script === orderZ ? "scripts/z.ts" : "scripts/a.ts",
          summary: "smoke",
        })),
      }),
    );
  };
  const orderNow = () => {
    const listed = cli(["list", "--seed", "https://order.test/", "--json"]);
    try {
      return (JSON.parse(listed.stdout) as { id: string }[])
        .map((script) => script.id)
        .filter((script) => script === orderZ || script === orderA);
    } catch {
      return [why(listed)];
    }
  };

  writeOrder([orderA, orderZ]);
  run = cli(["import", orderDir]);
  check(
    "catalog の並びが既定の実行順になる",
    run.status === 0 && orderNow().join(" ") === `${orderA} ${orderZ}`,
    `${why(run)} ${orderNow().join(" ")}`,
  );

  // id と逆の順にする。id の順に落ちていれば、ここで分かる
  writeOrder([orderZ, orderA]);
  run = cli(["import", orderDir]);
  check(
    "並びだけを変えて流し直すと、バージョンを増やさずに順が変わる (id と逆の順でも、その順)",
    run.status === 0 &&
      run.stdout.includes(`= ${orderZ} v1`) &&
      orderNow().join(" ") === `${orderZ} ${orderA}`,
    `${why(run)} ${orderNow().join(" ")}`,
  );

  run = cli(["add", orderZ, "--file", write("order-z2.ts", `${A}// v2\n`)]);
  check(
    "手で足した新しいバージョンは順を受け継ぐ (後ろへ飛ばない)",
    run.status === 0 && orderNow().join(" ") === `${orderZ} ${orderA}`,
    `${why(run)} ${orderNow().join(" ")}`,
  );

  // default: false の id は、取り込むと全てのバージョンが無効になる (古いバージョンを既定に昇格させない)
  const offDir = join(work, "off-scripts");
  mkdirSync(join(offDir, "scripts"), { recursive: true });
  writeFileSync(
    join(offDir, "catalog.json"),
    JSON.stringify({
      profile: "capture-scripts/6",
      scripts: [
        {
          id: imported,
          phase: "behavior",
          file: "scripts/x.ts",
          summary: "smoke",
          sites: ["site.test"],
          default: false,
        },
      ],
    }),
  );
  writeFileSync(join(offDir, "scripts", "x.ts"), A);
  run = cli(["import", offDir]);
  check(
    "import は default: false を言う",
    run.status === 0 && run.stdout.includes("既定に入らない"),
    why(run),
  );
  // bool_or は行が無ければ null
  const off = await pool.query<{ any: boolean | null }>(
    "SELECT bool_or(enabled) AS any FROM capture_scripts WHERE id = $1",
    [imported],
  );
  check(
    "default: false の id は全てのバージョンが無効",
    off.rows[0]?.any === false,
    JSON.stringify(off.rows),
  );
  run = cli(["list", "--seed", "https://site.test/", "--json"]);
  check(
    "default: false の id は、起点に合っても既定に入らない",
    run.status === 0 && !run.stdout.includes(imported),
    why(run),
  );
  // default を省いた catalog を取り込み直すと、取り込んだバージョンが有効に戻る (カタログが正)
  run = cli(["import", dir]);
  const on = await pool.query<{ any: boolean | null }>(
    "SELECT bool_or(enabled) AS any FROM capture_scripts WHERE id = $1",
    [imported],
  );
  check(
    "default を省いた import で、取り込んだバージョンが有効に戻る",
    run.status === 0 && on.rows[0]?.any === true,
    JSON.stringify(on.rows),
  );

  // 対象サイトの形が悪い catalog は、1 本も足さずに断る
  const badDir = join(work, "bad-scripts");
  mkdirSync(join(badDir, "scripts"), { recursive: true });
  writeFileSync(
    join(badDir, "catalog.json"),
    JSON.stringify({
      profile: "capture-scripts/6",
      scripts: [
        {
          id: `${id}-bad`,
          phase: "behavior",
          file: "scripts/x.ts",
          summary: "smoke",
          sites: ["Site.test"],
        },
      ],
    }),
  );
  writeFileSync(join(badDir, "scripts", "x.ts"), A);
  run = cli(["import", badDir]);
  check(
    "import は対象サイトの形が悪い catalog を断る (大文字のホスト名)",
    run.status === 1 && run.stderr.includes("Site.test"),
    why(run),
  );

  // 024: 宣言 (params) は catalog からバージョンに入り、名前の `_` は Kysely で読み返しても化けない。
  // シークレットの archive (`/6`) も jsonb を往復して残る (落ちると、残すつもりの値が黙って隠れる)
  const withParams = join(work, "params-scripts");
  mkdirSync(join(withParams, "scripts"), { recursive: true });
  const declared = [
    {
      name: "query",
      kind: "variable",
      required: false,
      summary: "検索語",
      schema: { type: "string", minLength: 1 },
    },
    { name: "api_token", kind: "secret", required: true, summary: "鍵", archive: "keep" },
  ];
  writeFileSync(
    join(withParams, "catalog.json"),
    JSON.stringify({
      profile: "capture-scripts/6",
      scripts: [
        {
          id: withDecl,
          phase: "behavior",
          file: "scripts/x.ts",
          summary: "smoke",
          params: declared,
        },
      ],
    }),
  );
  writeFileSync(join(withParams, "scripts", "x.ts"), A);
  run = cli(["import", withParams]);
  check(
    "024: import は宣言をバージョンに入れ、読む値を言う（BrowserHive WARC に残すシークレットは keep と添える）",
    run.status === 0 && run.stdout.includes("値:query,api_token(秘・keep)!"),
    why(run),
  );
  const paramsOf = await pool.query<{ params: unknown }>(
    "SELECT params FROM capture_scripts WHERE id = $1",
    [withDecl],
  );
  check(
    "024: 宣言は jsonb にそのまま入る (required を埋めた形。鍵の順は jsonb が並べ替える)",
    canonical(paramsOf.rows[0]?.params) === canonical(declared),
    JSON.stringify(paramsOf.rows),
  );
  run = cli(["list", withDecl, "--all", "--json"]);
  let listed: { params: unknown }[] = [];
  try {
    listed = JSON.parse(run.stdout) as typeof listed;
  } catch {
    // 読めなければ空のまま
  }
  check(
    "024: Kysely で読み返しても宣言の名前の _ は化けない (api_token のまま。列名の plugin は jsonb の中を写さない)",
    run.status === 0 && canonical(listed[0]?.params) === canonical(declared),
    `${why(run)} ${JSON.stringify(listed).slice(0, 300)}`,
  );
  // 同じ宣言を取り込み直してもバージョンは増えず、宣言を変えるとバージョンが増える
  run = cli(["import", withParams]);
  check(
    "024: 同じ宣言の import はバージョンを増やさない（archive も jsonb の往復で同じと読める）",
    run.status === 0 && run.stdout.includes(`= ${withDecl} v1`),
    why(run),
  );
  /** 取り込む宣言だけを替えて catalog を書き直す。 */
  const declare = (params: unknown[]) =>
    writeFileSync(
      join(withParams, "catalog.json"),
      JSON.stringify({
        profile: "capture-scripts/6",
        scripts: [
          { id: withDecl, phase: "behavior", file: "scripts/x.ts", summary: "smoke", params },
        ],
      }),
    );
  // archive だけを外す (残す → 隠す)。バージョンを足さないと、既定に残った古いバージョンが値を BrowserHive WARC に残し続ける
  declare([declared[0], { name: "api_token", kind: "secret", required: true, summary: "鍵" }]);
  run = cli(["import", withParams]);
  check(
    "024: シークレットの archive だけを変えた import もバージョンを足す",
    run.status === 0 &&
      run.stdout.includes(`✓ ${withDecl} v2`) &&
      run.stdout.includes("api_token(秘)!"),
    why(run),
  );
  declare([declared[0]]);
  run = cli(["import", withParams]);
  check(
    "024: 宣言を変えた import はバージョンを足す",
    run.status === 0 && run.stdout.includes(`✓ ${withDecl} v3`),
    why(run),
  );

  // 壊れた宣言の catalog は 1 本も足さずに断る。/5 の catalog (archive を知らない形) も断る
  const badParams = join(work, "bad-params");
  mkdirSync(join(badParams, "scripts"), { recursive: true });
  writeFileSync(
    join(badParams, "catalog.json"),
    JSON.stringify({
      profile: "capture-scripts/6",
      scripts: [
        {
          id: `${id}-badp`,
          phase: "behavior",
          file: "scripts/x.ts",
          summary: "smoke",
          params: [{ name: "q", kind: "token", summary: "x" }],
        },
      ],
    }),
  );
  writeFileSync(join(badParams, "scripts", "x.ts"), A);
  run = cli(["import", badParams]);
  check(
    "024: import は kind の違う宣言の catalog を断る",
    run.status === 1 && run.stderr.includes("kind は variable か secret"),
    why(run),
  );
  const oldProfile = join(work, "old-profile");
  mkdirSync(join(oldProfile, "scripts"), { recursive: true });
  writeFileSync(
    join(oldProfile, "catalog.json"),
    JSON.stringify({
      profile: "capture-scripts/5",
      scripts: [{ id: `${id}-old`, phase: "behavior", file: "scripts/x.ts", summary: "smoke" }],
    }),
  );
  writeFileSync(join(oldProfile, "scripts", "x.ts"), A);
  run = cli(["import", oldProfile]);
  check(
    "import は /5 の catalog を断る (シークレットの archive を知らない形)",
    run.status === 1 && run.stderr.includes("capture-scripts/7 ではない"),
    why(run),
  );

  // 054: 分類は /7 の catalog から。id の全てのバージョンに書き、新しいバージョンは受け継ぎ、/6 で取り込み直すと null に戻る
  const categoryDir = join(work, "category");
  mkdirSync(join(categoryDir, "scripts"), { recursive: true });
  writeFileSync(join(categoryDir, "scripts", "x.ts"), A);
  const writeCategoryCatalog = (profile: string, category?: string) =>
    writeFileSync(
      join(categoryDir, "catalog.json"),
      JSON.stringify({
        profile,
        scripts: [
          {
            id: categorized,
            phase: "behavior",
            file: "scripts/x.ts",
            summary: "smoke",
            ...(category === undefined ? {} : { category }),
          },
        ],
      }),
    );
  const categories = async () =>
    (
      await pool.query<{ version: number; category: string | null }>(
        "SELECT version, category FROM capture_scripts WHERE id = $1 ORDER BY version",
        [categorized],
      )
    ).rows;
  writeCategoryCatalog("capture-scripts/7", "load");
  run = cli(["import", categoryDir]);
  check(
    "054: import は /7 の catalog の分類を書く",
    run.status === 0 &&
      run.stdout.includes("分類 load") &&
      JSON.stringify(await categories()) === JSON.stringify([{ version: 1, category: "load" }]),
    `${why(run)} ${JSON.stringify(await categories())}`,
  );
  run = cli(["add", categorized, "--file", write("cat-b.ts", B)]);
  check(
    "054: 手で足した新しいバージョンは、最新バージョンの分類を受け継ぐ",
    run.status === 0 &&
      JSON.stringify(await categories()) ===
        JSON.stringify([
          { version: 1, category: "load" },
          { version: 2, category: "load" },
        ]),
    `${why(run)} ${JSON.stringify(await categories())}`,
  );
  writeCategoryCatalog("capture-scripts/6");
  run = cli(["import", categoryDir]);
  check(
    "054: /6 の catalog で取り込み直すと、全てのバージョンの分類が null に戻る (/6 も読む)",
    run.status === 0 && (await categories()).every((row) => row.category === null),
    `${why(run)} ${JSON.stringify(await categories())}`,
  );
  writeCategoryCatalog("capture-scripts/6", "load");
  run = cli(["import", categoryDir]);
  check(
    "054: /6 の catalog に分類を書いた項目は断る (どちらの形かを取り違えない)",
    run.status === 1 && run.stderr.includes("category は capture-scripts/7 から"),
    why(run),
  );
  writeCategoryCatalog("capture-scripts/7", "Load");
  run = cli(["import", categoryDir]);
  check(
    "054: 形の違う分類は断る",
    run.status === 1 && run.stderr.includes("category が英小文字で始まる"),
    why(run),
  );
  said = await pool
    .query("UPDATE capture_scripts SET category = 'Bad Category' WHERE id = $1", [categorized])
    .then(
      () => "ok",
      (err: { code?: unknown }) => String(err.code),
    );
  check("054: 分類の CHECK は形の違う物を断る", said === "23514", said);

  // 024: CHECK を DB に直に当てる。params は配列、crawls の variables と secrets は object
  said = await pool
    .query(
      "INSERT INTO capture_scripts (id, version, phase, source, params) VALUES ($1, 1, 'behavior', 'x;', '{}'::jsonb)",
      [`${id}-pcheck`],
    )
    .then(
      () => "ok",
      (err: { code?: unknown }) => String(err.code),
    );
  check("024: capture_scripts.params の CHECK は配列でない物を断る", said === "23514", said);
  /** クロールの行を、値の列だけ変えて 1 行足す。断られたら Postgres の誤りの code */
  const insertCrawl = (column: "variables" | "secrets", value: string) =>
    pool
      .query(
        `INSERT INTO crawls (id, seeds, rules, max_depth, max_pages, per_host_delay_ms, host_parallelism, ` +
          `org_id, requested_by, state, ${column}) ` +
          `VALUES (gen_random_uuid(), ARRAY['https://smoke.invalid/'], '[]'::jsonb, 0, 1, 0, 1, $1, $1, 'failed', $2::jsonb)`,
        [id, value],
      )
      .then(
        () => "ok",
        (err: { code?: unknown }) => String(err.code),
      );
  said = await insertCrawl("variables", "[]");
  check("024: crawls.variables の CHECK は object でない物を断る", said === "23514", said);
  said = await insertCrawl("secrets", '"x"');
  check("024: crawls.secrets の CHECK は object でない物を断る", said === "23514", said);
  said = await insertCrawl("variables", '{"query":"個人情報"}');
  check(
    "024: crawls.variables は object なら通り、secrets は既定の {} で埋まる",
    said === "ok",
    said,
  );
  const crawlValues = await pool.query<{ variables: unknown; secrets: unknown }>(
    "SELECT variables, secrets FROM crawls WHERE org_id = $1 ORDER BY started_at DESC LIMIT 1",
    [id],
  );
  check(
    "024: 値は書いた形のまま読める",
    JSON.stringify(crawlValues.rows[0]) ===
      JSON.stringify({ variables: { query: "個人情報" }, secrets: {} }),
    JSON.stringify(crawlValues.rows),
  );

  run = cli([
    "add",
    onExample,
    "--file",
    write("ex.ts", A),
    "--site",
    "site.test",
    "--site",
    "www.site.test",
  ]);
  check(
    "add --site は対象サイトつきのバージョンを足す (何度でも書ける)",
    run.status === 0 && run.stdout.includes("対象サイト:site.test,www.site.test"),
    why(run),
  );
  run = cli(["add", onOther, "--file", write("other.ts", B), "--site", "other.test"]);
  run = cli(["add", `${id}-bad`, "--file", write("bad.ts", A), "--site", "site.test:8080"]);
  check("add --site はポートつきの対象サイトを断る", run.status === 1, why(run));

  run = cli(["list", "--seed", "http://site.test:8080/a", "--json"]);
  let chosen: string[] = [];
  try {
    chosen = (JSON.parse(run.stdout) as { id: string }[]).map((script) => script.id);
  } catch {
    // 読めなければ空のまま
  }
  check(
    "list --seed は対象サイトの無い物と、起点に合う物を選ぶ (ポートは見ない)",
    run.status === 0 &&
      chosen.includes(id) &&
      chosen.includes(onExample) &&
      !chosen.includes(onOther),
    `${why(run)} ${JSON.stringify(chosen).slice(0, 200)}`,
  );

  run = cli(["list", "--seed", "https://other.test/", "--json"]);
  try {
    chosen = (JSON.parse(run.stdout) as { id: string }[]).map((script) => script.id);
  } catch {
    chosen = [];
  }
  check(
    "list --seed は別の起点なら、その起点に合う物に入れ替わる",
    run.status === 0 && chosen.includes(onOther) && !chosen.includes(onExample),
    `${why(run)} ${JSON.stringify(chosen).slice(0, 200)}`,
  );

  // 051: 中身を隠すバージョン。省いた add は最新バージョンの物を受け継ぎ、source と言えば残すバージョンに戻る
  run = cli(["add", hiding, "--file", write("h1.ts", A), "--archive", "digest"]);
  check(
    "051: add --archive digest は、中身を残さないバージョンを足す",
    run.status === 0 && run.stdout.includes("中身はアーカイブに残さない"),
    why(run),
  );
  run = cli(["add", hiding, "--file", write("h2.ts", B)]);
  check(
    "051: --archive を省いて中身を直しても、隠したまま",
    run.status === 0 && run.stdout.includes(`${hiding} v2`) && run.stdout.includes("残さない"),
    why(run),
  );
  run = cli(["add", hiding, "--file", write("h2.ts", B), "--archive", "source"]);
  check(
    "051: --archive source で、残すバージョンに戻る (中身が同じでもバージョンを足す)",
    run.status === 0 && run.stdout.includes(`${hiding} v3`) && !run.stdout.includes("残さない"),
    why(run),
  );
  run = cli([
    "add",
    hiding,
    "--file",
    write("h2.ts", B),
    "--archive",
    "digest",
    "--options",
    '{"n":1}',
  ]);
  check(
    "051: 渡す値を持つ隠すバージョンは、CLI が読める文で断る",
    run.status === 1 && run.stderr.includes("渡す値 (options) を持てない"),
    why(run),
  );
  const insertScript = (scriptId: string, archive: string, options: string) =>
    pool
      .query(
        "INSERT INTO capture_scripts (id, version, phase, source, archive, options) VALUES ($1, 99, 'behavior', 'x;', $2, $3::jsonb)",
        [scriptId, archive, options],
      )
      .then(
        () => "ok",
        (err: { code?: unknown }) => String(err.code),
      );
  said = await insertScript(hiding, "digest", '{"n":1}');
  check("051: CHECK は、渡す値を持つ隠すバージョンを断る", said === "23514", said);
  said = await insertScript(hiding, "none", "{}");
  check("051: CHECK は、source と digest のほかを断る", said === "23514", said);
  said = await insertScript(`hidden-${id}`, "source", "{}");
  check("051: CHECK は、hidden- で始まる id を断る", said === "23514", said);

  // 057: id の形 (CAPTURE-611)。CLI が読める文で先に断り、DB は手の INSERT を断る。どの CHECK が断ったかまで
  // 名で照らすので、ほかの CHECK に当たったら落ちる
  run = cli(["add", "日本語", "--file", write("shape.ts", A)]);
  check(
    "057: 形の外の id は、CLI が読める文で断る",
    run.status === 1 && run.stderr.includes("ts-compile-service の ScriptId と同じ"),
    why(run),
  );
  const insertShaped = (scriptId: string) =>
    pool
      .query(
        "INSERT INTO capture_scripts (id, version, phase, source) VALUES ($1, 1, 'behavior', 'x;')",
        [scriptId],
      )
      .then(
        async () => {
          await pool.query("DELETE FROM capture_scripts WHERE id = $1", [scriptId]);
          return "ok";
        },
        (err: { code?: unknown; constraint?: unknown }) =>
          `${String(err.code)} ${String(err.constraint)}`,
      );
  for (const shaped of ["日本語", `${id}-Upper`, `${id}_x`, `1${id}`, `${id}-${"a".repeat(64)}`]) {
    said = await insertShaped(shaped);
    check(
      `057: CHECK は、形の外の id (${shaped.slice(0, 24)}) を断る`,
      said === "23514 capture_scripts_id_shape",
      said,
    );
  }
  said = await insertShaped(`${id}-${"a".repeat(64 - id.length - 1)}`);
  check("057: CHECK は、64 字ちょうどの id を通す", said === "ok", said);

  // 052・053: 原本と開示。クロールの行は、flow が原本を預けた後の形を直に作る
  const jsSha256 = createHash("sha256").update(HIDDEN_JS, "utf8").digest("hex");
  await pool.query(
    `INSERT INTO crawls (id, seeds, rules, max_depth, max_pages, per_host_delay_ms, host_parallelism, ` +
      `org_id, requested_by, state, capture_scripts) ` +
      `VALUES ($1, ARRAY['https://smoke.invalid/'], '[]'::jsonb, 0, 1, 0, 1, $2, $2, 'failed', $3::jsonb)`,
    [
      hiddenCrawl,
      id,
      JSON.stringify([
        {
          id: hiding,
          version: 1,
          phase: "behavior",
          source: A,
          sha256: "0".repeat(64),
          options: {},
          archive: "digest",
          hidden: { alias: "hidden-1", nonce: NONCE },
          jsSha256,
        },
      ]),
    ],
  );
  const disclosures = async () =>
    (
      await pool.query<{ alias: string; disclosed_by: string }>(
        "SELECT alias, disclosed_by FROM hidden_script_disclosures WHERE crawl_id = $1",
        [hiddenCrawl],
      )
    ).rows;
  const out = join(work, "disclosed");
  const disclose = ["disclose", "--crawl", hiddenCrawl, "--out", out, "--by", "smoke"];
  run = cli(disclose);
  check(
    "053: 原本が届いていないクロールの disclose は断り、記録も書かない",
    run.status === 1 && run.stderr.includes("hidden-1") && (await disclosures()).length === 0,
    why(run),
  );
  await pool.query("INSERT INTO hidden_script_sources (source) VALUES ($1)", [HIDDEN_JS]);
  const keptSha = await pool.query<{ sha256: string }>(
    "SELECT sha256 FROM hidden_script_sources WHERE source = $1",
    [HIDDEN_JS],
  );
  check(
    "052: 原本の鍵は、UTF-8 の SHA-256 (flow が言う物と同じ)",
    keptSha.rows[0]?.sha256 === jsSha256,
    JSON.stringify(keptSha.rows),
  );
  run = cli(disclose);
  const digest = createHash("sha256")
    .update(NONCE, "ascii")
    .update(HIDDEN_JS, "utf8")
    .digest("hex");
  const told = await disclosures();
  check(
    "053: disclose は、原本をバイトのまま書き、指紋と確かめの命令を出し (乱数は印字しない)、記録を 1 行残す",
    run.status === 0 &&
      !`${run.stdout}${run.stderr}`.includes(NONCE) &&
      run.stdout.includes(`sha256:${digest}`) &&
      readFileSync(join(out, "hidden-1.js"), "utf8") === HIDDEN_JS &&
      told.length === 1 &&
      told[0]?.disclosed_by === "smoke",
    `${why(run)} ${JSON.stringify(told)}`,
  );
  // 印字した確かめの命令を、受け取った人と同じく shell で打つ
  const command = run.stdout.split("\n").find((line) => line.includes("shasum")) ?? "false";
  const shell = spawnSync("sh", ["-c", command], { cwd: out, encoding: "utf8" });
  check(
    "053: 印字した確かめの命令は、アーカイブの行と同じ指紋を出す",
    shell.stdout.startsWith(digest),
    `${shell.stdout} ${shell.stderr}`,
  );
  run = cli(disclose);
  check(
    "053: 空でない folder には出さず、記録も増やさない",
    run.status === 1 && (await disclosures()).length === 1,
    why(run),
  );

  run = cli(["rm", id, imported]);
  check("rm で消せる", run.status === 0, why(run));
} finally {
  await pool.query(
    "DELETE FROM capture_scripts WHERE id IN ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)",
    [
      id,
      imported,
      sited,
      onExample,
      onOther,
      withDecl,
      `${id}-badp`,
      `${id}-old`,
      `${id}-pcheck`,
      orderZ,
      orderA,
      hiding,
      categorized,
    ],
  );
  // クロールの行より先に消す (記録は `crawls` を指す)
  await pool.query("DELETE FROM hidden_script_disclosures WHERE crawl_id = $1", [hiddenCrawl]);
  await pool.query("DELETE FROM hidden_script_sources WHERE source = $1", [HIDDEN_JS]);
  // 024 の CHECK を当てたクロールの行 (通った 1 行だけ残る。org_id に自分の id を書いてある)
  await pool.query("DELETE FROM crawls WHERE org_id = $1", [id]);
  await pool.query("DELETE FROM host_types WHERE source = $1", [TYPES]);
  await pool.end();
  rmSync(work, { recursive: true, force: true });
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
  `✓ scripts smoke: ${String(results.length)} 件とも期待どおり (id ${id} の行と、足した型は消した)`,
);
