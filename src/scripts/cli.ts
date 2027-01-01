#!/usr/bin/env node
/**
 * ページの中で走らせる capture scripts (`capture_scripts`) を足す・見る・切り替える・消す、
 * 開発用の CLI。
 *
 *   pnpm run capture-scripts import .upstream/capture-scripts               # catalog.json と受け皿の型
 *   pnpm run capture-scripts add autoscroll --file ./autoscroll.ts
 *   pnpm run capture-scripts add autoscroll --file - < ./autoscroll.ts      # 標準入力から
 *   pnpm run capture-scripts add hide-webdriver --file ./x.ts --phase preload
 *   pnpm run capture-scripts add autoscroll --file ./x.ts --options '{"maxSteps":60}'
 *   pnpm run capture-scripts add my-search --file ./x.ts --site www.example.com   # サイト用 (対象サイト)。--site は何度でも
 *   pnpm run capture-scripts add my-search --file ./x.ts --params '[{"name":"query","kind":"variable","summary":"検索語"}]'   # 読む値の宣言
 *   pnpm run capture-scripts list                                           # 各 id の最新バージョン
 *   pnpm run capture-scripts list --all --json                              # 全てのバージョン、機械向け
 *   pnpm run capture-scripts list autoscroll --all                          # 1 つの id のバージョンの並び
 *   pnpm run capture-scripts list --seed https://example.com/               # その起点で既定が走らせる物
 *   pnpm run capture-scripts show autoscroll                                # source をそのまま出す
 *   pnpm run capture-scripts show autoscroll --version 1                    # 古いバージョン (無効なバージョンも)
 *   pnpm run capture-scripts types                                          # 受け皿 __bh の型
 *   pnpm run capture-scripts disable autoscroll                             # 既定の顔ぶれから外す (次の import でカタログの default に戻る)
 *   pnpm run capture-scripts enable autoscroll
 *   pnpm run capture-scripts rm autoscroll --version 2
 *   pnpm run capture-scripts add my-search --file ./x.ts --archive digest   # 中身をアーカイブに残さない (別名と指紋だけ)
 *   pnpm run capture-scripts disclose --crawl <id> --out ./out --by alice   # 隠した物の JavaScript と乱数を出す (記録が残る)
 *
 * **DB に直接書く開発用の道具で、認可は通らない。** 中身は `store.ts`。
 *
 * ## なぜ capture-ledger が capture scripts を持つのか
 *
 * BrowserHive v11.0.0 で、サーバは走らせるものの顔ぶれを持たなくなった。送らなければ
 * ページでは何も走らない —— そして **それは成功した取り込みと見分けが付かない**。
 * 既定を持てるのは頼む側だけなので、ここに置く (`017` を見ること)。
 *
 * ## 出力
 *
 * 結果は標準出力、誤りは標準エラー。誤りのときは終了コード 1 で、DB は何も変えていない。
 */
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Command, InvalidArgumentError, Option } from "commander";
import type { Kysely } from "kysely";
import { UUID } from "../api/uuid.js";
import { databaseUrlOption } from "../cli/database-url-option.js";
import { parseHttpUrl } from "../crawl/scope.js";
import type { Database, ScriptArchive, ScriptParam, ScriptPhase } from "../db/database.js";
import { createKyselyClient } from "../db/kysely.js";
import { fatal } from "../logger.js";
import { discloseHidden } from "./disclose.js";
import {
  addHostTypes,
  addScript,
  catalogIdRefusal,
  HiddenWithOptions,
  listScripts,
  readHostTypes,
  readParams,
  readScript,
  removeScripts,
  resolveScripts,
  setScriptEnabled,
  setScriptCategories,
  setScriptPositions,
  sitesRefusal,
  type ScriptRow,
} from "./store.js";

const nonEmpty = (raw: string): string => {
  const value = raw.trim();
  if (value === "") throw new InvalidArgumentError("空にはできない");
  return value;
};

/** `--options` は JSON のオブジェクトだけ。配列や数値は `__bh.opts[<id>]` の形に合わない。 */
const parseOptions = (raw: string): Record<string, unknown> => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new InvalidArgumentError("JSON として読めない");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new InvalidArgumentError("JSON のオブジェクトで渡す (例: '{\"maxSteps\":60}')");
  }
  return parsed as Record<string, unknown>;
};

const parseVersion = (raw: string): number => {
  if (!/^[1-9][0-9]*$/.test(raw)) throw new InvalidArgumentError("バージョンは 1 以上の整数");
  return Number(raw);
};

/** `--params` は catalog.json の `params` と同じ形。決まりは catalog の取り込みと同じ関数で見る (`readParams`) */
const parseParams = (raw: string): ScriptParam[] => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new InvalidArgumentError("JSON として読めない");
  }
  const params = readParams(parsed, { summaryRequired: true });
  if ("refused" in params) throw new InvalidArgumentError(params.refused.text);
  return params;
};

/** 何度でも書ける旗 (`--site`・`--seed`) を、書いた順の列に集める */
const collect = (value: string, previous: string[] = []): string[] => [...previous, value];

/** 対象サイトを 1 行の終わりに添える。対象サイトの無い capture script (どこでも走る) には何も添えない */
const sitesNote = (sites: readonly string[]): string =>
  sites.length === 0 ? "" : `  対象サイト:${sites.join(",")}`;

/**
 * 読む値の宣言を 1 行の終わりに添える (`query`・`token(秘)!` のように、シークレットには `(秘)`、値を BrowserHive WARC に残す物は
 * `(秘・keep)`、required には `!`)。宣言が無ければ何も添えない
 */
const paramsNote = (params: readonly ScriptParam[]): string =>
  params.length === 0
    ? ""
    : `  値:${params.map((p) => `${p.name}${p.kind === "secret" ? (p.archive === "keep" ? "(秘・keep)" : "(秘)") : ""}${p.required ? "!" : ""}`).join(",")}`;

/** 中身を隠すバージョンにだけ、そう添える */
const archiveNote = (archive: ScriptArchive): string =>
  archive === "digest" ? "  中身はアーカイブに残さない" : "";

const fail = (message: string): void => {
  process.stderr.write(`${message}\n`);
  process.exitCode = 1;
};

/** ストリームを最後まで読んで、文字列にする (`--file -`)。 */
const readAll = async (stream: NodeJS.ReadableStream): Promise<string> => {
  stream.setEncoding("utf8");
  let text = "";
  for await (const chunk of stream) {
    text += typeof chunk === "string" ? chunk : chunk.toString("utf8");
  }
  return text;
};

const withDb = async (
  databaseUrl: string,
  run: (db: Kysely<Database>) => Promise<void>,
): Promise<void> => {
  const db = createKyselyClient(databaseUrl);
  try {
    await run(db);
  } finally {
    await db.destroy();
  }
};

const program = new Command()
  .name("capture-scripts")
  .description(
    "ページで走らせる capture scripts (表 capture_scripts) を足す・見る・切り替える・消す。DB に直接書く開発用の道具で、認可は通らない",
  )
  .showHelpAfterError(true);

program
  .command("add")
  .description("Capture script を 1 本足す。バージョンは自動で採番する (中身が同じなら足さない)")
  .argument("<id>", "報告と archive に出る名前 (例: autoscroll)")
  .requiredOption(
    "--file <path>",
    "読む TypeScript のファイル (capture-scripts の .ts。ts-compile-service が JS にする)。`-` なら標準入力から",
  )
  .addOption(
    new Option("--phase <phase>", "どちらの phase で入れるか")
      .choices(["behavior", "preload"])
      .default("behavior"),
  )
  .addOption(new Option("--options <json>", "その capture script に渡す値").argParser(parseOptions))
  .option(
    "--site <host>",
    "対象サイト: 起点のどれかがこのホスト名のクロールでだけ走る (何度でも。小文字のホスト名)",
    collect,
  )
  .addOption(
    new Option(
      "--params <json>",
      "読む値の宣言 (catalog.json の params と同じ形: [{ name, kind, required?, summary, archive? }])",
    ).argParser(parseParams),
  )
  .addOption(
    new Option(
      "--archive <what>",
      "アーカイブに残す物。source は JavaScript と名前、digest は別名と指紋だけ (省けば最新バージョンと同じ。最初のバージョンは source)",
    ).choices(["source", "digest"]),
  )
  .addOption(databaseUrlOption)
  .action(
    async (
      rawId: string,
      opts: {
        file: string;
        phase: ScriptPhase;
        options?: Record<string, unknown>;
        site?: string[];
        params?: ScriptParam[];
        archive?: ScriptArchive;
        databaseUrl: string;
      },
    ) => {
      const id = nonEmpty(rawId);
      // 対象サイトは DB の CHECK (`021`) より先に、読める文で断る
      const sitesRefused = opts.site === undefined ? undefined : sitesRefusal(opts.site);
      if (sitesRefused !== undefined) return fail(sitesRefused);
      // id の形と取ってある頭 (`inline-`・`hidden-`) は、DB の CHECK (`019`・`051`・`057`) より先に、ファイルを読む前に断る
      const refused = catalogIdRefusal(id);
      if (refused !== undefined) return fail(refused);
      const source =
        opts.file === "-"
          ? await readAll(process.stdin)
          : await readFile(opts.file, "utf-8").catch(() => undefined);
      if (source === undefined) return fail(`読めない: ${opts.file}`);
      if (source.trim() === "") return fail("中身が空。何も足していない");

      await withDb(opts.databaseUrl, async (db) => {
        const result = await addScript(db, {
          id,
          phase: opts.phase,
          source,
          ...(opts.options === undefined ? {} : { options: opts.options }),
          ...(opts.site === undefined ? {} : { sites: opts.site }),
          ...(opts.params === undefined ? {} : { params: opts.params }),
          ...(opts.archive === undefined ? {} : { archive: opts.archive }),
        }).catch((err: unknown) => {
          if (err instanceof HiddenWithOptions) return err;
          throw err;
        });
        if (result instanceof HiddenWithOptions) return fail(result.message);
        process.stdout.write(
          `${result.reused ? "=" : "✓"} ${id} v${String(result.version)}  ${opts.phase}  ` +
            `sha256:${result.sha256.slice(0, 12)}…  ` +
            `${result.reused ? "中身が同じなので、バージョンは増やしていない" : "足した"}` +
            `${sitesNote(opts.site ?? [])}${paramsNote(opts.params ?? [])}${archiveNote(result.archive)}\n`,
        );
      });
    },
  );

/**
 * `catalog.json` を読んで、書かれているものを全部足す。
 *
 * **`phase` を手で打たないためのもの。** phase はその capture script の性質 (遷移の前か、
 * 読み込みの後か) であって、打つ人の選択ではない。`--phase` を打ち間違えると、
 * 遷移の前に入れるはずのコードが読み込みの後に 1 回だけ走り、**しかも成功する**。
 *
 * 中身が同じものはバージョンが増えない (`addScript`) ので、**何度流しても構わない**。
 * 置き場所を移したあとの流し直しも、capture-ledger から見れば何も起きない。
 *
 * **既定に入るか (`enabled`) もカタログが正。** `default: false` の id は全てのバージョンを無効にする —— 最新バージョンだけを
 * 無効にすると、既定は「有効なバージョンの中の最新」を選ぶので古いバージョンが昇格する (`setScriptEnabled` を見ること)。
 * `default` が真 (省いた) なら、取り込んだバージョンを有効にする。CLI の `enable`・`disable` で手で替えた物も、
 * 次の import でカタログに戻る。
 *
 * **既定の実行順もカタログが正。** 項目の並びの添字を、各 id の全てのバージョンに書く (`setScriptPositions`)。
 * バージョンが増えなくても書くので、並びだけを変えたカタログも流し直せば効く。
 *
 * 同じ置き場所の types/host.d.ts (受け皿 `__bh` の型) も写す (`host_types`・`020`)。Capture scripts の source を
 * 読む人に見せる写しで、走るものではない —— 無ければ言って、capture scripts だけを入れる。
 */
interface CatalogEntry {
  id: string;
  phase: ScriptPhase;
  file: string;
  summary: string;
  /** 対象サイト (`021`)。書いていなければ空 (どこでも走る) */
  sites: string[];
  /** 既定に入るか。書いていなければ真。capture-ledger の `enabled` に写す */
  default: boolean;
  /** 読む値の宣言 (`024`)。書いていなければ空 (何も読まない) */
  params: ScriptParam[];
  /** 分類 (`054`。`/7` から)。書いていなければ null (分類なし) */
  category: string | null;
}

/**
 * 読む形。`/7` (t-pj3r) は各項目に分類 (`category`) を足した形、`/6` (capture-scripts v0.13.0) はシークレットの宣言に
 * `archive` (値を BrowserHive WARC に残すか) を足した形。**この 2 つを読み**、それより前は断る —— 宣言 (`params`) を
 * 知らない catalog を読むと、宣言の無い capture scripts として取り込み、変数を渡すクロールが「知らない名前」で止まる。
 * `archive` を知らない形を読んでも、取り込んだ物は隠す側に倒れるが、どちらの形かを黙って取り違えない。
 *
 * `/6` も読み続けるのは、分類は画面の畳み方だけで走る物を変えないから —— capture-ledger を先に上げても、`/6` の catalog の
 * まま取り込める (分類は無し)。`/6` で `category` を書いた項目は断る (どちらの形かを取り違えない)。
 */
const CATALOG_PROFILES = ["capture-scripts/6", "capture-scripts/7"] as const;

/** 分類の id の形。書ける id の集合は capture-scripts が持ち (その repo の tools/check.mjs)、ここは形だけを見る (`054` の CHECK と同じ) */
const CATEGORY = /^[a-z][a-z0-9-]*$/;

/** 読めた catalog か、読めなかった理由。**黙って一部だけ足さない。** */
const readCatalog = async (dir: string): Promise<CatalogEntry[] | string> => {
  const path = join(dir, "catalog.json");
  const raw = await readFile(path, "utf-8").catch(() => undefined);
  if (raw === undefined) return `読めない: ${path}`;

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return `JSON として読めない: ${path}`;
  }
  if (typeof parsed !== "object" || parsed === null) return `形が違う: ${path}`;

  const record = parsed as Record<string, unknown>;
  // profile を見るのは、別の形の catalog.json を黙って読まないため。
  const profile = record["profile"];
  if (!CATALOG_PROFILES.some((known) => known === profile)) {
    return `${path} の profile が ${CATALOG_PROFILES.join(" か ")} ではない (${String(profile)})`;
  }
  const entries = record["scripts"];
  if (!Array.isArray(entries)) return `${path} に scripts の配列が無い`;

  const out: CatalogEntry[] = [];
  for (const entry of entries as Record<string, unknown>[]) {
    const id = entry["id"];
    const phase = entry["phase"];
    const file = entry["file"];
    if (typeof id !== "string" || id === "") return `${path}: id が空の項目がある`;
    // 1 つでも悪ければ何も足さない（下の action）。`inline-` もその 1 つ
    const refused = catalogIdRefusal(id);
    if (refused !== undefined) return `${path}: ${refused}`;
    if (phase !== "behavior" && phase !== "preload") {
      return `${path}: ${id} の phase が behavior でも preload でもない (${String(phase)})`;
    }
    if (typeof file !== "string" || file === "") return `${path}: ${id} に file が無い`;
    const summary = entry["summary"];
    const sites = entry["sites"] ?? [];
    if (!Array.isArray(sites) || !sites.every((site) => typeof site === "string")) {
      return `${path}: ${id} の sites がホスト名の列ではない`;
    }
    const sitesRefused = sitesRefusal(sites);
    if (sitesRefused !== undefined) return `${path}: ${id} の${sitesRefused}`;
    const isDefault = entry["default"] ?? true;
    if (typeof isDefault !== "boolean") return `${path}: ${id} の default が真偽値ではない`;
    // 宣言は capture-scripts の check と同じ決まりで読む。1 つでも悪ければ何も足さない
    const params = readParams(entry["params"] ?? [], { summaryRequired: true });
    if ("refused" in params) return `${path}: ${id} の ${params.refused.text}`;
    // 分類 (`/7` から)。書いていなければ分類なし。`/6` で書いた項目は、どちらの形かを取り違えないよう断る
    const category = entry["category"] ?? null;
    if (category !== null) {
      if (profile !== "capture-scripts/7")
        return `${path}: ${id} の category は capture-scripts/7 から (この catalog は ${String(profile)})`;
      if (typeof category !== "string" || !CATEGORY.test(category)) {
        return `${path}: ${id} の category が英小文字で始まる英小文字・数字・- ではない (${JSON.stringify(category)})`;
      }
    }
    out.push({
      id,
      phase,
      file,
      summary: typeof summary === "string" ? summary : "",
      sites,
      default: isDefault,
      params,
      category,
    });
  }
  return out;
};

program
  .command("import")
  .description("catalog.json を読んで、書かれている capture scripts を全部足す")
  .argument("<dir>", "capture-scripts の置き場所 (例: .upstream/capture-scripts)")
  .addOption(databaseUrlOption)
  .action(async (dir: string, opts: { databaseUrl: string }) => {
    const catalog = await readCatalog(dir);
    if (typeof catalog === "string") return fail(catalog);
    if (catalog.length === 0) return fail(`${dir}/catalog.json に 1 本も書かれていない`);

    // **先に全部読む。** 1 本でも読めなければ、1 本も足さない ——
    // 途中まで入った capture scripts は、入れた人から見ると「入った」と区別が付かない。
    const sources: { entry: CatalogEntry; source: string }[] = [];
    for (const entry of catalog) {
      const source = await readFile(join(dir, entry.file), "utf-8").catch(() => undefined);
      if (source === undefined) return fail(`読めない: ${join(dir, entry.file)}`);
      if (source.trim() === "") return fail(`中身が空: ${join(dir, entry.file)}`);
      sources.push({ entry, source });
    }
    // 受け皿の型も先に読む。無いのは許す (capture scripts だけの置き場所もある) が、空なら何も足さない
    const typesPath = join(dir, "types", "host.d.ts");
    const hostTypes = await readFile(typesPath, "utf-8").catch(() => undefined);
    if (hostTypes?.trim() === "") return fail(`中身が空: ${typesPath}`);

    await withDb(opts.databaseUrl, async (db) => {
      let added = 0;
      for (const { entry, source } of sources) {
        // 対象サイトと宣言は catalog が正なので、必ず意見として渡す (書いていなければ空)
        const result = await addScript(db, {
          id: entry.id,
          phase: entry.phase,
          source,
          sites: entry.sites,
          params: entry.params,
        });
        if (!result.reused) added += 1;
        // 既定に入るかはカタログが正 (上の説明)。外すなら全てのバージョン、入れるなら取り込んだバージョン
        await setScriptEnabled(
          db,
          entry.default
            ? { ids: [entry.id], version: result.version, enabled: true }
            : { ids: [entry.id], enabled: false },
        );
        process.stdout.write(
          `${result.reused ? "=" : "✓"} ${entry.id} v${String(result.version)}  ` +
            `${entry.phase.padEnd(8)}  sha256:${result.sha256.slice(0, 12)}…  ` +
            `${result.reused ? "中身が同じなので、バージョンは増やしていない" : "足した"}` +
            `${entry.category === null ? "" : `  分類 ${entry.category}`}` +
            `${sitesNote(entry.sites)}${paramsNote(entry.params)}${archiveNote(result.archive)}` +
            `${entry.default ? "" : "  既定に入らない (全てのバージョンを無効にした)"}\n`,
        );
      }
      // バージョンが増えなくても書く。並びだけを変えたカタログも、流し直せば効く
      await setScriptPositions(
        db,
        catalog.map((entry) => entry.id),
      );
      // 分類も毎回書く (順と同じ)。書いていない項目 (`/6` の catalog も) は分類なしに戻る
      await setScriptCategories(
        db,
        catalog.map((entry) => ({ id: entry.id, category: entry.category })),
      );
      process.stdout.write(
        `${dir}: ${String(catalog.length)} 本を読み、${String(added)} 本が新しいバージョンになった\n`,
      );
      if (hostTypes === undefined) {
        process.stdout.write(`${typesPath} が無い。受け皿の型は取り込んでいない\n`);
        return;
      }
      const types = await addHostTypes(db, hostTypes);
      process.stdout.write(
        `${types.reused ? "=" : "✓"} host.d.ts v${String(types.version)}  ` +
          `sha256:${types.sha256.slice(0, 12)}…  ` +
          `${types.reused ? "中身が同じなので、バージョンは増やしていない" : "足した"}\n`,
      );
    });
  });

const describeRow = (row: ScriptRow): string =>
  `${row.id} v${String(row.version)}  ${row.phase.padEnd(8)}  ${row.enabled ? "有効" : "無効"}  ` +
  `${String(row.bytes)} B  sha256:${row.sha256.slice(0, 12)}…  ${row.createdAt.toISOString()}` +
  sitesNote(row.sites) +
  archiveNote(row.archive);

program
  .command("list")
  .description("Capture scripts を並べる。既定は各 id の最新バージョンだけ")
  .argument("[id]", "この id だけ (--all と合わせると、その id のバージョンの並び)")
  .option("--all", "全てのバージョン")
  .option("--json", "JSON で出す")
  .option(
    "--seed <url>",
    "この起点で始めるクロールが、scripts を省いたときに走らせる物を並べる (何度でも)",
    collect,
  )
  .addOption(databaseUrlOption)
  .action(
    async (
      rawId: string | undefined,
      opts: { all?: boolean; json?: boolean; seed?: string[]; databaseUrl: string },
    ) => {
      await withDb(opts.databaseUrl, async (db) => {
        if (opts.seed !== undefined) {
          // 起点で選ぶのは各 id の最新バージョンだけなので、id や --all とは一緒に使えない
          if (rawId !== undefined || opts.all === true)
            return fail("--seed は id・--all と一緒に使えない");
          const parsed = opts.seed.map((raw) => parseHttpUrl(raw));
          if (parsed.some((seed) => seed === undefined))
            return fail("--seed は http(s) の URL だけ");
          const hosts = [...new Set(parsed.map((seed) => seed!.hostname))];
          // POST /api/crawls と同じ関数で選ぶ (対象サイトの無い物と、起点に合うサイト用の物)
          const resolved = await resolveScripts(db, undefined, hosts);
          const scripts = resolved.kind === "ok" ? resolved.scripts : [];
          if (opts.json) {
            const shown = scripts.map(({ id, version, phase, sha256, sites }) => ({
              id,
              version,
              phase,
              sha256,
              sites,
            }));
            process.stdout.write(`${JSON.stringify(shown, null, 2)}\n`);
            return;
          }
          for (const script of scripts) {
            process.stdout.write(
              `${script.id} v${String(script.version)}  ${script.phase.padEnd(8)}${sitesNote(script.sites ?? [])}\n`,
            );
          }
          process.stdout.write(
            `${String(scripts.length)} 本。起点 ${hosts.join("・")} のクロールが、scripts を省いたときに走らせる物\n`,
          );
          return;
        }
        const id = rawId === undefined ? undefined : nonEmpty(rawId);
        const rows = await listScripts(db, {
          allVersions: opts.all === true,
          ...(id === undefined ? {} : { id }),
        });
        // 名指しした id が無いのは誤り (show と同じ)。名指ししないときは、capture scripts が無くても 0 行と言う
        if (id !== undefined && rows.length === 0) return fail(`登録されていない: ${id}`);
        if (opts.json) {
          process.stdout.write(`${JSON.stringify(rows, null, 2)}\n`);
          return;
        }
        for (const row of rows) process.stdout.write(`${describeRow(row)}\n`);
        const enabled = rows.filter((row) => row.enabled).length;
        process.stdout.write(
          `${String(rows.length)} 行 (有効 ${String(enabled)}・無効 ${String(rows.length - enabled)})。` +
            "何も指定しないクロールは、有効な各 id の最新バージョンのうち、対象サイトの無い物と、起点に合う物を走らせる " +
            "(--seed で見る)\n",
        );
      });
    },
  );

program
  .command("show")
  .description("source をそのまま出す。バージョンを省くと最新、書けばそのバージョン (無効でも出す)")
  .argument("<id>", "capture script の id")
  .addOption(new Option("--version <n>", "このバージョン").argParser(parseVersion))
  .addOption(databaseUrlOption)
  .action(async (rawId: string, opts: { version?: number; databaseUrl: string }) => {
    await withDb(opts.databaseUrl, async (db) => {
      const id = nonEmpty(rawId);
      // バージョンを省いたときは、名指しの解決と同じ道でバージョンを決める —— 「クロールが送るのはこれ」と
      // 同じものを見せるため。1 本だけ頼むので、重ね (`duplicate`) は起きない。
      const resolved = await resolveScripts(db, [{ catalog: id }]);
      if (resolved.kind !== "ok") return fail(`登録されていない: ${resolved.ids.join(", ")}`);
      const latest = resolved.scripts[0];
      if (latest === undefined) return fail(`登録されていない: ${id}`);
      // 読むのは capture-ledger のエンドポイント (`GET /api/capture-scripts/:id/versions/:version`) と同じ readScript
      const script = await readScript(db, id, opts.version ?? latest.version);
      if (script === undefined) return fail(`${id} に v${String(opts.version)} は無い`);
      process.stdout.write(script.source.endsWith("\n") ? script.source : `${script.source}\n`);
    });
  });

program
  .command("types")
  .description("受け皿 __bh の型 (import が写した、いちばん新しいバージョン) をそのまま出す")
  .addOption(databaseUrlOption)
  .action(async (opts: { databaseUrl: string }) => {
    await withDb(opts.databaseUrl, async (db) => {
      const types = await readHostTypes(db);
      if (types === undefined) {
        return fail(
          "受け皿の型はまだ無い (pnpm run capture-scripts import .upstream/capture-scripts で入る)",
        );
      }
      process.stdout.write(types.source.endsWith("\n") ? types.source : `${types.source}\n`);
    });
  });

const toggle = (name: "enable" | "disable", enabled: boolean): void => {
  program
    .command(name)
    .description(
      enabled
        ? "既定の顔ぶれに戻す (バージョンを省くと、その id の全て)"
        : "既定の顔ぶれから外す (消さない。クロールの scripts で名指しすれば走る)",
    )
    .argument("<id...>", "capture script の id")
    .addOption(
      new Option(
        "--version <n>",
        "このバージョンだけ。**省くと全てのバージョン** —— 最新だけを外すと、古いバージョンが既定に昇格する",
      ).argParser(parseVersion),
    )
    .addOption(databaseUrlOption)
    .action(async (ids: string[], opts: { version?: number; databaseUrl: string }) => {
      await withDb(opts.databaseUrl, async (db) => {
        const result = await setScriptEnabled(db, {
          ids: ids.map(nonEmpty),
          enabled,
          ...(opts.version === undefined ? {} : { version: opts.version }),
        });
        if (result.kind === "missing") {
          return fail(`登録されていない: ${result.ids.join(", ")}。何も変えていない`);
        }
        for (const row of result.changed) {
          process.stdout.write(
            `✓ ${row.id} v${String(row.version)}  ${enabled ? "有効にした" : "無効にした"}\n`,
          );
        }
      });
    });
};
toggle("enable", true);
toggle("disable", false);

program
  .command("rm")
  .description(
    "行を消す。バージョンを省くと、その id の全てを消す。履歴を残したいなら disable する",
  )
  .argument("<id...>", "capture script の id")
  .addOption(new Option("--version <n>", "このバージョンだけ").argParser(parseVersion))
  .addOption(databaseUrlOption)
  .action(async (ids: string[], opts: { version?: number; databaseUrl: string }) => {
    await withDb(opts.databaseUrl, async (db) => {
      const result = await removeScripts(db, {
        ids: ids.map(nonEmpty),
        ...(opts.version === undefined ? {} : { version: opts.version }),
      });
      if (result.kind === "missing") {
        return fail(`登録されていない: ${result.ids.join(", ")}。何も消していない`);
      }
      for (const row of result.changed) {
        process.stdout.write(
          `✓ ${row.id}  ${opts.version === undefined ? "全てのバージョンを" : `v${String(opts.version)} を`}消した\n`,
        );
      }
    });
  });

program
  .command("disclose")
  .description(
    "中身を隠した capture scripts の、ページに置いた JavaScript と乱数を出す。アーカイブを受け取った人が、指紋を確かめるため。出したことは DB に残る",
  )
  .requiredOption("--crawl <id>", "クロールの id")
  .requiredOption("--out <folder>", "出す先 (無ければ作る。空でなければ断る)")
  .requiredOption("--by <name>", "出す人の名前 (記録に残る。確かめはしない)", nonEmpty)
  .addOption(databaseUrlOption)
  .action(async (opts: { crawl: string; out: string; by: string; databaseUrl: string }) => {
    if (!new RegExp(UUID, "u").test(opts.crawl))
      return fail(`クロールの id の形ではない: ${opts.crawl}`);
    // **記録を書く前に、書ける先かを見る。** 前に出した物と混ざると、どれがどのクロールの物か分からなくなる
    await mkdir(opts.out, { recursive: true });
    if ((await readdir(opts.out)).length > 0) return fail(`空の folder ではない: ${opts.out}`);

    await withDb(opts.databaseUrl, async (db) => {
      const result = await discloseHidden(db, { crawlId: opts.crawl, by: opts.by });
      if (result.kind === "missing") return fail(`クロールが無い: ${opts.crawl}`);
      if (result.kind === "nothing") return fail("このクロールに、中身を隠した物は無い");
      if (result.kind === "not-kept") {
        return fail(`原本が届いていない: ${result.aliases.join(", ")}。何も出していない`);
      }
      for (const { alias, source, nonce } of result.scripts) {
        // **改行を足さない。** 指紋は、乱数の字と、走ったバイト列そのものから打ってある
        await writeFile(join(opts.out, `${alias}.js`), source, { flag: "wx" });
        await writeFile(join(opts.out, `${alias}.nonce`), nonce, { flag: "wx" });
      }
      await writeFile(
        join(opts.out, "hidden-scripts.jsonl"),
        result.scripts
          .map(
            ({ alias, id, version, nonce, digest, jsSha256 }) =>
              `${JSON.stringify({ alias, id, version, nonce, digest, jsSha256 })}\n`,
          )
          .join(""),
        { flag: "wx" },
      );
      // **乱数は印字しない。** 端末の記録や shell の履歴に残ると、渡していない人もコードの推し量りを確かめられる
      for (const { alias, id, version, digest } of result.scripts) {
        process.stdout.write(
          `✓ ${alias} = ${id} v${String(version)}  ${digest}\n` +
            `  cat ${alias}.nonce ${alias}.js | shasum -a 256\n`,
        );
      }
      process.stdout.write(
        `${opts.out} に出した。上の命令をその中で打ち、アーカイブの行の digest と見比べる\n`,
      );
    });
  });

program.parseAsync(process.argv).catch(fatal);
