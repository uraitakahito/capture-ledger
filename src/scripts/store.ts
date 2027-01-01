/**
 * ページの中で走らせる capture scripts (`capture_scripts`) を足す・見る・切り替える・消す。
 * `pnpm run capture-scripts` の芯で、クロールを始めるときの解決もここが持つ。
 *
 * **ここは認可を見ない。** DB に直に読み書きする。API の経路 (`api/scripts.ts`・`api/crawls.ts`・`api/schedules.ts`) は、
 * 呼ぶ前に自分で許可を見る。CLI (`scripts/cli.ts`) は開発用の道具で、見ない。
 *
 * ## バージョンは足すもので、書き換えるものではない
 *
 * `addScript` は必ず**次のバージョン**を作る。同じ `id` の同じ中身を 2 度足そうとしたときだけ、
 * 既に在るバージョンをそのまま返す —— 中身が同じなら新しいバージョンを作る意味が無く、バージョンの番号だけが
 * 増えると、どのバージョンが何だったのかが読みにくくなる。
 *
 * ## `enabled` が決めるのは「既定に入るか」だけ
 *
 * 無効なバージョンでも、`POST /api/crawls` の `scripts` で名指しすれば走る。名指しは明示なので、
 * 既定から外したという意思とは別の話になる。消さずに無効にできる形にしてあるのは、バージョンの履歴を
 * 残したまま既定から外せるようにするため。
 *
 * ## このクロール専用の script は登録しない
 *
 * `scripts` の要素には、登録済みの capture script の名指しのほかに、このクロール専用の script（本文に書く TS。`inline`）を置ける。
 * capture-ledger はそれを登録せず、クロールの行の写しにだけ固定する（`inlineScript`）。id は
 * `inline-<name>` で、登録済みの capture script の id には `inline-` を使わせない（`019` の CHECK と CLI）——
 * アーカイブの id だけで、登録済みの capture script か、そのクロール専用の物かが分かるようにするため。
 *
 * ## 対象サイト（`sites`）は起点で効く
 *
 * 対象サイトのある capture script は、クロールの起点のどれかがそのサイトにあるときだけ走る（`021`）。`scripts` を省いた
 * 頼みでは、有効な各 id の最新バージョンを選んでから、対象サイトの無い物と起点に合う物を残す（`resolveScripts`）。
 * 名指しで起点に合わない物を入れるのは、頼む側が断る（`offsiteScripts`）。**最新バージョンを選ぶのが先** ——
 * 対象サイトで絞ってからバージョンを選ぶと、対象サイトの無い古いバージョンが既定に出てくる（開発の Postgres で確かめた）。
 *
 * ## 中身を隠すバージョン (`archive`)
 *
 * `digest` のバージョンは、アーカイブに別名と指紋だけを残す (`051`・`scripts/hidden.ts`)。既定は `source` (今までどおり残す)。
 * **意見を渡さない `add` と `import` は、最新バージョンの物を受け継ぐ** —— 隠していた物を、中身を直しただけで黙って残し始めない。
 *
 * ## 受け皿の型も置く
 *
 * `host_types` (`020`) は、capture scripts の source を読む人に見せる受け皿 `__bh` の型の写し。足し方は capture scripts と
 * 同じで、中身が同じならバージョンを増やさない。走る JS の型を決めるのは ts-compile-service の pin で、ここではない。
 */
import { createHash } from "node:crypto";
import type { Kysely } from "kysely";
import { sql } from "kysely";
import type {
  CrawlScript,
  Database,
  ParamKind,
  ParamSchema,
  ScriptArchive,
  ScriptParam,
  ScriptPhase,
} from "../db/database.js";
import { HOSTNAME } from "../crawl/scope.js";
import { quoted, refusal, type Refused } from "../types/hint.js";
import { HIDDEN_PREFIX } from "./hidden.js";

/** `capture_scripts` の 1 行 (source は含めない —— 一覧で読むものではない)。 */
export interface ScriptRow {
  id: string;
  version: number;
  phase: ScriptPhase;
  sha256: string;
  /** 対象サイト（`021`）。空ならどこでも走る */
  sites: string[];
  /** クロールごとの値の宣言 (`024`)。無ければ空 */
  params: ScriptParam[];
  /** アーカイブに何を残すか (`051`) */
  archive: ScriptArchive;
  enabled: boolean;
  bytes: number;
  /** 取り込んだ時刻。バージョンを並べたときに、どれがいつの物かを言う */
  createdAt: Date;
}

/** Capture script の 1 つのバージョンを丸ごと (`readScript`)。一覧の行に、source と渡す値を足した物。 */
export interface ScriptVersion extends ScriptRow {
  source: string;
  options: Record<string, unknown>;
}

/** 受け皿 `__bh` の型の 1 つのバージョン (`readHostTypes`)。読む人に見せる写し (`020`)。 */
export interface HostTypesRow {
  version: number;
  sha256: string;
  createdAt: Date;
  source: string;
  bytes: number;
}

export interface AddResult {
  kind: "ok";
  id: string;
  version: number;
  sha256: string;
  reused: boolean;
  archive: ScriptArchive;
}

/** 隠すバージョンが渡す値を持つことになるので、足さなかった。文はそのまま人に見せる。 */
export class HiddenWithOptions extends Error {}

export type ChangeResult =
  { kind: "missing"; ids: string[] } | { kind: "ok"; changed: { id: string; version: number }[] };

/** 対象サイトとして断るなら、その文。DB の CHECK (`021`) より先に、読める文で言う。 */
export const sitesRefusal = (sites: readonly string[]): string | undefined => {
  const bad = sites.filter((site) => !HOSTNAME.test(site));
  if (bad.length > 0) {
    return `対象サイトは小文字のホスト名だけ (ポート・scheme・* は書けない): ${bad.join(", ")}`;
  }
  if (new Set(sites).size !== sites.length) return "対象サイトに同じホスト名が 2 度ある";
  return undefined;
};

/**
 * クロールごとの値の名前の形。BrowserHive の契約 (`ValueName`) と同じ —— 英小文字で始め、英小文字・数字・`_`。
 * capture-ledger が断るので、Windmill がハイフンを通しても path に入らない。
 */
export const VALUE_NAME = /^[a-z][a-z0-9_]*$/;
export const VALUE_NAME_MAX = 64;
/** 1 クロールの変数の数と、宣言の数の上限。BrowserHive の map の上限と同じ。 */
export const VALUES_MAX = 32;
/** 値 1 つの長さの上限。BrowserHive の `ValueText` と同じ。 */
export const VALUE_TEXT_MAX = 4096;
const PARAM_KINDS: readonly ParamKind[] = ["variable", "secret"];

const isLength = (value: unknown): boolean =>
  value === undefined || (typeof value === "number" && Number.isInteger(value) && value >= 0);

/**
 * 変数の値の形 (`schema`) を読む。読めれば返し、読めなければその文を組 (`Hint`) で返す。鍵は 4 つだけで、値は文字列だけ ——
 * 正規表現は読まない (利用者の式を capture-ledger で走らせることになる)。
 */
const readSchema = (name: string, raw: unknown): ParamSchema | Refused => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return refusal(
      "params.schemaMissing",
      `params の ${name} の schema が無い (kind: variable は値の形を持つ)`,
      { name },
    );
  }
  const { type, minLength, maxLength, enum: values, ...rest } = raw as Record<string, unknown>;
  const unknown = Object.keys(rest);
  if (unknown.length > 0) {
    return refusal(
      "params.schemaUnknownKeys",
      `params の ${name} の schema に知らない鍵: ${unknown.join(", ")}`,
      { name, keys: unknown },
    );
  }
  if (type !== "string") {
    return refusal(
      "params.schemaTypeNotString",
      `params の ${name} の schema の type は string だけ`,
      { name },
    );
  }
  if (!isLength(minLength) || !isLength(maxLength)) {
    return refusal(
      "params.schemaInvalidLength",
      `params の ${name} の minLength と maxLength は 0 以上の整数`,
      { name },
    );
  }
  if (
    values !== undefined &&
    (!Array.isArray(values) ||
      values.length === 0 ||
      !values.every((value) => typeof value === "string"))
  ) {
    return refusal("params.schemaInvalidEnum", `params の ${name} の enum は文字列の列`, { name });
  }
  return {
    type,
    ...(minLength === undefined ? {} : { minLength: minLength as number }),
    ...(maxLength === undefined ? {} : { maxLength: maxLength as number }),
    ...(values === undefined ? {} : { enum: values }),
  };
};

/**
 * 宣言の列 (`params`) として読めれば返し、読めなければその文を組 (`{ refused: Hint }`) で返す。capture-scripts の tools/check.mjs と
 * 同じ決まり —— 配列・`name` の綴りと長さ・`kind` は variable か secret・`required` は真偽値 (省けば false)・
 * `summary` は空でない・`archive` は kind: secret だけで `"keep"` だけ・名前の重複なし。catalog の `import` と
 * CLI の `--params` と、このクロール専用の script の `params` が同じ関数を通る。`summary` を求めるのは catalog だけ
 * (このクロール専用の script は、人に見せる一覧に並ばない)。
 *
 * **既定値は書けない。** 既定値はソースの中にだけ置く (読む側の `??` が既定値で、宣言は名前と種類だけ)。
 */
export const readParams = (
  raw: unknown,
  { summaryRequired }: { summaryRequired: boolean },
): ScriptParam[] | Refused => {
  if (!Array.isArray(raw)) return refusal("params.notArray", "params は宣言の配列");
  if (raw.length > VALUES_MAX) {
    return refusal("params.tooMany", `params は ${String(VALUES_MAX)} 個まで`, { max: VALUES_MAX });
  }
  const out: ScriptParam[] = [];
  for (const entry of raw as unknown[]) {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
      return refusal(
        "params.entryNotObject",
        "params の要素は { name, kind, required?, summary } の object",
      );
    }
    const { name, kind, required, summary, schema, archive, ...rest } = entry as Record<
      string,
      unknown
    >;
    if (typeof name !== "string" || !VALUE_NAME.test(name) || name.length > VALUE_NAME_MAX) {
      return refusal(
        "params.invalidName",
        `params の name ${JSON.stringify(name)} は ^[a-z][a-z0-9_]*$ で ${String(VALUE_NAME_MAX)} 字まで`,
        { name: quoted(name), max: VALUE_NAME_MAX },
      );
    }
    if (typeof kind !== "string" || !(PARAM_KINDS as readonly string[]).includes(kind)) {
      return refusal(
        "params.invalidKind",
        `params の ${name} の kind は variable か secret (いまは ${String(kind)})`,
        { name, kind: String(kind) },
      );
    }
    if (required !== undefined && typeof required !== "boolean") {
      return refusal(
        "params.requiredNotBoolean",
        `params の ${name} の required は true か false (省けば false)`,
        { name },
      );
    }
    if (summary !== undefined && typeof summary !== "string") {
      return refusal("params.summaryNotString", `params の ${name} の summary は文字列`, { name });
    }
    if (summaryRequired && (summary === undefined || summary === "")) {
      return refusal(
        "params.summaryEmpty",
        `params の ${name} の summary が空 —— 一覧で何の値か分からなくなる`,
        { name },
      );
    }
    const unknown = Object.keys(rest);
    if (unknown.length > 0) {
      return refusal(
        "params.unknownKeys",
        `params の ${name} に知らない鍵: ${unknown.join(", ")}`,
        { name, keys: unknown },
      );
    }
    if (out.some((p) => p.name === name)) {
      return refusal("params.duplicateName", `params に ${name} が 2 度ある`, { name });
    }
    const shape = kind === "variable" ? readSchema(name, schema) : undefined;
    if (shape !== undefined && "refused" in shape) return shape;
    if (kind !== "variable" && schema !== undefined) {
      return refusal(
        "params.schemaOnlyForVariable",
        `params の ${name} に schema を書けるのは kind: variable だけ`,
        { name },
      );
    }
    // シークレットの値を BrowserHive WARC に残すか。省けば BrowserHive が隠す。変数は値が settings.variables に必ず残るので、
    // 選ぶ物が無い。**読んだら写す** —— 写し忘れると、keep と書いた宣言が黙って隠す側に倒れる
    if (archive !== undefined) {
      if (kind !== "secret") {
        return refusal(
          "params.archiveOnlyForSecret",
          `params の ${name} に archive を書けるのは kind: secret だけ`,
          { name },
        );
      }
      if (archive !== "keep") {
        return refusal(
          "params.invalidArchive",
          `params の ${name} の archive は "keep" だけ (省けば BrowserHive WARC から隠す。いまは ${JSON.stringify(archive)})`,
          { name, value: quoted(archive) },
        );
      }
    }
    out.push({
      name,
      kind: kind as ParamKind,
      required: required === true,
      ...(summary === undefined ? {} : { summary }),
      ...(shape === undefined ? {} : { schema: shape }),
      ...(archive === undefined ? {} : { archive: "keep" as const }),
    });
  }
  return out;
};

/** その対象サイトの capture scripts を、この起点で走らせてよいか。対象サイトが無ければどこでも。起点はホスト名 (ポートは見ない) */
export const onSeed = (sites: readonly string[], seedHosts: readonly string[]): boolean =>
  sites.length === 0 || sites.some((site) => seedHosts.includes(site));

/** 起点のどれもそのサイトに無い、サイト用の capture scripts (名指しで入れたもの)。このクロール専用の script は対象サイトを持たない */
export const offsiteScripts = (
  scripts: readonly CrawlScript[],
  seedHosts: readonly string[],
): { id: string; sites: string[] }[] =>
  scripts.flatMap((script) =>
    onSeed(script.sites ?? [], seedHosts) ? [] : [{ id: script.id, sites: script.sites ?? [] }],
  );

/** このクロール専用の script の id の頭。capture-ledger が付け、登録済みの capture script の id には使わせない。 */
export const INLINE_PREFIX = "inline-";

export const isInlineId = (id: string): boolean => id.startsWith(INLINE_PREFIX);

/**
 * 登録済みの capture script の id の形 (CAPTURE-611)。ts-compile-service の `ScriptId` (`^[a-z][a-z0-9-]*$`・64 字まで) と同じ ——
 * クロールの変換の段 (capture-scheduler の `compile_scripts`) が id ごと送るので、ほかの形の id は登録できても走らない。
 * DB の CHECK (`057`) も同じ形。
 */
export const SCRIPT_ID = /^[a-z][a-z0-9-]*$/;
export const SCRIPT_ID_MAX = 64;

/** 登録済みの capture script の id として断るなら、その文。DB の CHECK (`019`・`051`・`057`) より先に、読める文で言う。 */
export const catalogIdRefusal = (id: string): string | undefined => {
  if (!SCRIPT_ID.test(id) || id.length > SCRIPT_ID_MAX) {
    return `${id}: capture script の id は、英小文字で始まる英小文字・数字・- の ${String(SCRIPT_ID_MAX)} 字まで (ts-compile-service の ScriptId と同じ)`;
  }
  if (isInlineId(id))
    return `${id}: ${INLINE_PREFIX} で始まる id は、このクロール専用の script に取ってある`;
  if (id.startsWith(HIDDEN_PREFIX)) {
    return `${id}: ${HIDDEN_PREFIX} で始まる id は、中身を隠した capture script の別名に取ってある`;
  }
  return undefined;
};

/** このクロール専用の script 1 本 (`POST /api/crawls` の `scripts[].inline`)。 */
export interface InlineScript {
  name: string;
  phase: ScriptPhase;
  source: string;
  /** シークレットの宣言。変数は source の `defineParams` で宣言する (`crawl/values.ts`)。 */
  params?: ScriptParam[];
  /** 中身をアーカイブに残さず、別名と指紋だけを残す。省けば残す。 */
  archive?: "digest";
}

/** 要求の 1 要素。登録済みの capture script の名指しか、このクロール専用の script か —— 鍵はどちらか 1 つだけ (schema が見る)。 */
export type RequestedScript = { catalog: string } | { inline: InlineScript };

/** 登録されていない id と、同じ id の重ねが在れば、名指しで返す。**黙って落とさない。** */
export type ResolveResult =
  | { kind: "missing"; ids: string[] }
  | { kind: "duplicate"; ids: string[] }
  | { kind: "ok"; scripts: CrawlScript[] };

/**
 * 鍵の順に依らない JSON の文字列。jsonb に書いた物を比べるために要る —— **Postgres の jsonb は object の
 * 鍵を並べ替えて持つ** (短い鍵が先、同じ長さなら辞書順) ので、書いた順のまま `JSON.stringify` で比べると、
 * 同じ宣言・同じ options を取り込み直すたびに「違う」と読んでバージョンが増える (CI の smoke で実測: 同じ catalog の
 * 2 度目の import が v2 を足した)。
 */
const stableStringify = (value: unknown): string =>
  JSON.stringify(value, (_key, item: unknown) =>
    typeof item === "object" && item !== null && !Array.isArray(item)
      ? Object.fromEntries(
          Object.entries(item as Record<string, unknown>).sort(([a], [b]) =>
            a < b ? -1 : a > b ? 1 : 0,
          ),
        )
      : item,
  );

/**
 * 1 本足す。**バージョンは自動で採番する** —— 呼ぶ側に決めさせると、飛んだ番号や
 * 同じ番号の取り合いを扱うことになる。
 *
 * 同じ `id` の最新バージョンと `source` が同一なら、新しいバージョンを作らずにそのバージョンを返す
 * (`reused: true`)。
 *
 * **`options` を渡したときだけ、その違いを見る。** 走る中身が同じでも渡す値が違えば
 * ページで起きることは違うので、`options` を明示した呼び出しはバージョンを分ける。一方
 * `options` を省いた呼び出しは「渡す値について意見が無い」であって「`{}` にしろ」では
 * ない —— 区別しないと、`import` が運用側で付けた設定を**黙って捨てた新しいバージョン**を作り、
 * それが既定になる (capture-ledger は id ごとに最新バージョンを選ぶため)。
 *
 * **対象サイト (`sites`) も同じ扱い。** 渡したときだけ最新バージョンと比べ、違えばバージョンを足す。`import` は catalog の対象サイトを
 * 必ず渡す (書いていなければ空) —— catalog が対象サイトの正なので、意見として渡す。
 *
 * **宣言 (`params`) も同じ扱い。** 渡したときだけ比べ、違えばバージョンを足す。`import` は catalog の宣言を必ず渡す。
 *
 * **アーカイブに残す物 (`archive`) は、省けば最新バージョンの物を受け継ぐ。** 渡したときだけ比べるのは同じ。隠すバージョンは渡す値
 * (`options`) を持てない (`051`)。渡した物も、最新バージョンが持つ物も、黙って落とさずに断る。
 */
export const addScript = async (
  db: Kysely<Database>,
  input: {
    id: string;
    phase: ScriptPhase;
    source: string;
    options?: Record<string, unknown>;
    sites?: readonly string[];
    params?: readonly ScriptParam[];
    archive?: ScriptArchive;
  },
): Promise<AddResult> => {
  const options = input.options ?? {};
  // 渡されなかったのか、`{}` と明示されたのか。前者は「意見が無い」。
  const opinionated = input.options !== undefined;
  return db.transaction().execute(async (trx) => {
    const latest = await trx
      .selectFrom("captureScripts")
      .select([
        "version",
        "source",
        "sha256",
        "options",
        "sites",
        "params",
        "archive",
        "position",
        "category",
      ])
      .where("id", "=", input.id)
      .orderBy("version", "desc")
      .limit(1)
      .executeTakeFirst();
    const archive = input.archive ?? latest?.archive ?? "source";

    if (
      latest?.source === input.source &&
      latest.archive === archive &&
      (!opinionated || stableStringify(latest.options) === stableStringify(options)) &&
      (input.sites === undefined || latest.sites.join(" ") === input.sites.join(" ")) &&
      (input.params === undefined ||
        stableStringify(latest.params) === stableStringify(input.params))
    ) {
      return {
        kind: "ok" as const,
        id: input.id,
        version: latest.version,
        sha256: latest.sha256,
        reused: true,
        archive,
      };
    }

    if (archive === "digest" && Object.keys(input.options ?? latest?.options ?? {}).length > 0) {
      throw new HiddenWithOptions(
        `${input.id}: 中身を隠すバージョンは、渡す値 (options) を持てない (別名で走るので、capture script が値を引けない)。` +
          "クロールごとの変数かシークレットで渡すか、--options '{}' で外す",
      );
    }

    const inserted = await trx
      .insertInto("captureScripts")
      .values({
        id: input.id,
        version: (latest?.version ?? 0) + 1,
        phase: input.phase,
        source: input.source,
        options: JSON.stringify(options),
        sites: [...(input.sites ?? [])],
        params: JSON.stringify(input.params ?? []),
        archive,
        // 順は id の性質。手で足した新しいバージョンが後ろへ飛ばないように、最新バージョンの値を受け継ぐ
        position: latest?.position,
        // 分類も id の性質 (`054`)。同じく最新バージョンの値を受け継ぐ
        category: latest?.category ?? null,
      })
      .returning(["version", "sha256"])
      .executeTakeFirstOrThrow();

    return {
      kind: "ok" as const,
      id: input.id,
      version: inserted.version,
      sha256: inserted.sha256,
      reused: false,
      archive,
    };
  });
};

/**
 * Capture scripts を読む。既定では**各 id の最新バージョンだけ**を返す —— 一覧で知りたいのは
 * 「いま何が走るか」で、バージョンの history はそれを聞いてから読むもの。
 */
export const listScripts = async (
  db: Kysely<Database>,
  input: { allVersions?: boolean; id?: string } = {},
): Promise<ScriptRow[]> => {
  let query = db.selectFrom("captureScripts").select([
    "id",
    "version",
    "phase",
    "sha256",
    "sites",
    "params",
    "archive",
    "enabled",
    // **`length` ではなく `octet_length`。** `length` は文字数を数えるので、
    // 日本語のコメントを持つ capture scripts では「B」と書いた列が実際のバイト数より
    // 小さく出る (autofetch は 3949 B なのに 3093 と出ていた)。
    sql<number>`octet_length(source)`.as("bytes"),
    "createdAt",
  ]);
  if (input.allVersions !== true) {
    query = query.distinctOn("id");
  }
  // 1 つの id のバージョンだけ (`GET /api/capture-scripts/:id/versions` と `list <id>`)
  if (input.id !== undefined) query = query.where("id", "=", input.id);
  return query.orderBy("id").orderBy("version", "desc").execute();
};

/**
 * Capture script の 1 つのバージョンを丸ごと (source を含む)。**有効かどうかは見ない** —— 無効なバージョンも、過去のクロールが
 * 走らせた物。`GET /api/capture-scripts/:id/versions/:version` と `show --version` の芯。
 */
export const readScript = async (
  db: Kysely<Database>,
  id: string,
  version: number,
): Promise<ScriptVersion | undefined> =>
  db
    .selectFrom("captureScripts")
    .select([
      "id",
      "version",
      "phase",
      "sha256",
      "sites",
      "params",
      "archive",
      "enabled",
      sql<number>`octet_length(source)`.as("bytes"), // listScripts と同じく length ではない
      "createdAt",
      "source",
      "options",
    ])
    .where("id", "=", id)
    .where("version", "=", version)
    .executeTakeFirst();

/**
 * 受け皿の型を 1 つ足す。**いちばん新しいバージョンと中身が同じなら、バージョンを増やさない** (`addScript` と同じ)
 * —— `import` を何度流しても、型が変わらなければ何も起きない。
 */
export const addHostTypes = async (
  db: Kysely<Database>,
  source: string,
): Promise<{ version: number; sha256: string; reused: boolean }> =>
  db.transaction().execute(async (trx) => {
    const latest = await trx
      .selectFrom("hostTypes")
      .select(["version", "source", "sha256"])
      .orderBy("version", "desc")
      .limit(1)
      .executeTakeFirst();
    if (latest?.source === source) {
      return { version: latest.version, sha256: latest.sha256, reused: true };
    }
    const inserted = await trx
      .insertInto("hostTypes")
      .values({ version: (latest?.version ?? 0) + 1, source })
      .returning(["version", "sha256"])
      .executeTakeFirstOrThrow();
    return { ...inserted, reused: false };
  });

/** いちばん新しい受け皿の型。1 度も取り込んでいなければ undefined。 */
export const readHostTypes = async (db: Kysely<Database>): Promise<HostTypesRow | undefined> =>
  db
    .selectFrom("hostTypes")
    .select([
      "version",
      "sha256",
      "createdAt",
      "source",
      sql<number>`octet_length(source)`.as("bytes"),
    ])
    .orderBy("version", "desc")
    .limit(1)
    .executeTakeFirst();

/**
 * 既定の顔ぶれに入れる / 外す。
 *
 * **バージョンを指定しなければ、その id の全てのバージョンに効く。** 既定の顔ぶれの単位は id であって
 * バージョンではない —— 最新バージョンだけを無効にすると、解決は「有効な中での最新バージョン」を選ぶので、
 * **古いバージョンが黙って昇格する**。運用する人が `disable autoscroll` と打ったとき、
 * 起きてほしいのは「autoscroll が走らなくなる」であって「1 つ前の autoscroll が走る」
 * ではない (2026-09-20 に実機で踏んだ: v2 を無効にしたら v1 が既定になった)。
 *
 * バージョンを指定したときだけ、その 1 つに効く —— 「v3 が悪かったので v2 に戻す」はこちら。
 *
 * **消さずに外せること**が要点。消すと、過去のクロールが何を走らせたのかを
 * capture-ledger の側から辿れなくなる。
 */
export const setScriptEnabled = async (
  db: Kysely<Database>,
  input: { ids: readonly string[]; version?: number; enabled: boolean },
): Promise<ChangeResult> => {
  return db.transaction().execute(async (trx) => {
    const targets = await resolveVersions(trx, input.ids, input.version);
    if (targets.kind === "missing") return targets;

    for (const target of targets.rows) {
      let query = trx
        .updateTable("captureScripts")
        .set({ enabled: input.enabled })
        .where("id", "=", target.id);
      // バージョンを名指ししたときだけ絞る。省いたら id の全てのバージョン。
      if (input.version !== undefined) query = query.where("version", "=", input.version);
      await query.execute();
    }
    return { kind: "ok" as const, changed: targets.rows };
  });
};

/**
 * 既定の実行順を書く。`ids` の並び (catalog.json の並び) の添字を、各 id の**全てのバージョン**に。順はバージョンではなく
 * id の性質なので、`distinct on` がどのバージョンの行を選んでも同じ値になるようにする。
 */
export const setScriptPositions = async (
  db: Kysely<Database>,
  ids: readonly string[],
): Promise<void> => {
  await db.transaction().execute(async (trx) => {
    for (const [position, id] of ids.entries()) {
      await trx.updateTable("captureScripts").set({ position }).where("id", "=", id).execute();
    }
  });
};

/**
 * 分類を書く (`054`。t-pj3r)。`entries` の各 id の**全てのバージョン**に、その値を (null なら分類なし)。分類はバージョンではなく id の性質なので、
 * `distinct on` がどのバージョンの行を選んでも同じ値になるようにする (`setScriptPositions` と同じ)。`import` が catalog の項目ごとに
 * 毎回書くので、分類を書いていない項目 (`/6` の catalog も) は null に戻る。
 */
export const setScriptCategories = async (
  db: Kysely<Database>,
  entries: readonly { id: string; category: string | null }[],
): Promise<void> => {
  await db.transaction().execute(async (trx) => {
    for (const { id, category } of entries) {
      await trx.updateTable("captureScripts").set({ category }).where("id", "=", id).execute();
    }
  });
};

/**
 * 既定の実行順に並べる。`position` が小さい順で、同じなら id の順 (id は一意)。
 *
 * **SQL では並べない。** `distinct on ("id")` は `order by` の先頭が id でないと Postgres が断る。
 */
const inRunOrder = <Row extends { id: string; position: number }>(rows: readonly Row[]): Row[] =>
  [...rows].sort((a, b) => a.position - b.position || (a.id < b.id ? -1 : 1));

/**
 * 行を消す。バージョンを指定しなければ**その id の全てのバージョン**が消える。
 *
 * `crawls.capture_scripts` は解決済みの写しを持つので、消しても過去のクロールの記録は
 * 壊れない (`018` を見ること)。それでも既定から外すだけで済むなら
 * `setScriptEnabled` のほうがよい。
 */
export const removeScripts = async (
  db: Kysely<Database>,
  input: { ids: readonly string[]; version?: number },
): Promise<ChangeResult> => {
  return db.transaction().execute(async (trx) => {
    const targets = await resolveVersions(trx, input.ids, input.version);
    if (targets.kind === "missing") return targets;

    for (const target of targets.rows) {
      let query = trx.deleteFrom("captureScripts").where("id", "=", target.id);
      if (input.version !== undefined) query = query.where("version", "=", input.version);
      await query.execute();
    }
    return { kind: "ok" as const, changed: targets.rows };
  });
};

/**
 * 有効な各 id の最新バージョンを、対象サイトつきで。**サイト用の capture scripts も入れる**。既定で走るのは、この中の対象サイトの無い物と
 * 起点に合う物。`POST /api/crawls` が、既定が空のときに「capture scripts はあるが起点に合わない」を言うのに使う。
 */
export const enabledLatest = async (
  db: Kysely<Database>,
): Promise<
  { id: string; version: number; phase: ScriptPhase; sha256: string; sites: string[] }[]
> =>
  db
    .selectFrom("captureScripts")
    .select(["id", "version", "phase", "sha256", "sites"])
    .distinctOn("id")
    .where("enabled", "=", true)
    .orderBy("id")
    .orderBy("version", "desc")
    .execute();

/**
 * 選べる capture scripts (`GET /api/capture-scripts`)。各 id に 1 行で、**既定で走るバージョンがあればそれ** (有効なバージョンの中の最新)、
 * 無ければ最新バージョンを `enabled: false` で返す。既定に入らない capture scripts (カタログの `default: false`) も、
 * 名指しすれば走るので見せる —— capture-workbench はこれで新しいクロールの画面のチェックを並べ、`enabled` で
 * 初めのチェックを決める。並べ替えの `enabled desc` が「有効なバージョンを先に」で、`distinct on` がその先頭を取る。
 * 答えは既定の実行順 (`inRunOrder`) —— workbench の初めの順がこれになる。
 */
export const pickable = async (
  db: Kysely<Database>,
): Promise<
  {
    id: string;
    version: number;
    phase: ScriptPhase;
    sha256: string;
    sites: string[];
    params: ScriptParam[];
    archive: ScriptArchive;
    enabled: boolean;
    position: number;
    category: string | null;
  }[]
> =>
  inRunOrder(
    await db
      .selectFrom("captureScripts")
      .select([
        "id",
        "version",
        "phase",
        "sha256",
        "sites",
        "params",
        "archive",
        "enabled",
        "position",
        "category",
      ])
      .distinctOn("id")
      .orderBy("id")
      .orderBy("enabled", "desc")
      .orderBy("version", "desc")
      .execute(),
  );

/**
 * クロールが走らせるものを決める。
 *
 * - `requested` を渡したら**その並びのまま**写しを返す。登録済みの capture script の名指しは各 id の最新バージョン
 *   (無効なバージョンでも名指しは通る)、このクロール専用の script は登録済みの capture scripts を引かずに写す (`inlineScript`)。
 * - 渡さなければ **有効な各 id の最新バージョン**のうち、対象サイトの無い物と、対象サイトのどれかが起点のホストにある物を
 *   既定の実行順 (`inRunOrder`) で返す。**最新バージョンを選んでから対象サイトで絞る** —— SQL で対象サイトを絞ってから `distinct on` すると、
 *   対象サイトの合わない最新バージョンの代わりに、対象サイトの無い古いバージョンが出てくる。絞るのは引いた後で、JS で。
 *
 * 名指しの対象サイトが起点に合うかは、ここでは見ない (`offsiteScripts`)。
 *
 * 登録されていない id が 1 つでも在れば、名指しで返して何も返さない —— 黙って落とすと、頼んだ側は
 * 全部走ったつもりで結果を読むことになる (読めない起点の URL を 400 で断るのと同じ判断)。
 * 同じ id を 2 度頼んだときも名指しで返す —— 報告 (`id@バージョン`) でも変換 (`/src/<id>.ts`) でも、
 * 2 本目が 1 本目に黙って畳まれる。
 */
export const resolveScripts = async (
  db: Kysely<Database>,
  requested?: readonly RequestedScript[],
  seedHosts: readonly string[] = [],
): Promise<ResolveResult> => {
  const columns = [
    "id",
    "version",
    "phase",
    "source",
    "sha256",
    "options",
    "sites",
    "params",
    "archive",
  ] as const;

  if (requested === undefined) {
    const rows = await db
      .selectFrom("captureScripts")
      .select([...columns, "position"])
      .distinctOn("id")
      .where("enabled", "=", true)
      .orderBy("id")
      .orderBy("version", "desc")
      .execute();
    return {
      kind: "ok",
      scripts: inRunOrder(rows)
        .filter((row) => onSeed(row.sites, seedHosts))
        .map(toScript),
    };
  }

  const ids = requested.map(idOf);
  const twice = ids.filter((id, i) => ids.indexOf(id) !== i);
  if (twice.length > 0) return { kind: "duplicate", ids: [...new Set(twice)] };

  // **登録済みの capture scripts を引くのは名指しがあるときだけ。** 空の配列は Kysely が `in ()` に組み、Postgres は
  // 構文エラーで断る —— このクロール専用の script だけのクロールが 500 になる。
  const named = requested.flatMap((r) => ("catalog" in r ? [r.catalog] : []));
  const rows =
    named.length === 0
      ? []
      : await db
          .selectFrom("captureScripts")
          .select(columns)
          .distinctOn("id")
          .where("id", "in", named)
          .orderBy("id")
          .orderBy("version", "desc")
          .execute();

  const byId = new Map(rows.map((row) => [row.id, row]));
  const missing = named.filter((id) => !byId.has(id));
  if (missing.length > 0) return { kind: "missing", ids: [...new Set(missing)] };

  // **頼まれた並びのまま**返す。behavior は書かれた順に走るので、並びは意味を持つ。
  return {
    kind: "ok",
    scripts: requested.map((r) =>
      "catalog" in r ? toScript(byId.get(r.catalog)!) : inlineScript(r.inline),
    ),
  };
};

const idOf = (r: RequestedScript): string =>
  "catalog" in r ? r.catalog : INLINE_PREFIX + r.inline.name;

/**
 * このクロール専用の script の写し。**形は登録済みの capture scripts の写しと同じ** —— 段の先 (flow・変換・BrowserHive) は、
 * 登録済みの capture scripts と区別しない。バージョンは 1、options は空。sha256 は capture-ledger が source から打つ (`capture_scripts` の生成列
 * `encode(digest(source, 'sha256'), 'hex')` と同じ値)。宣言 (`params`) は添えられたときだけ写す ——
 * 添えなかった物と空の宣言は別 (`crawl/values.ts`)。
 */
const inlineScript = ({ name, phase, source, params, archive }: InlineScript): CrawlScript => ({
  id: INLINE_PREFIX + name,
  version: 1,
  phase,
  source,
  sha256: createHash("sha256").update(source, "utf8").digest("hex"),
  options: {},
  ...(params === undefined ? {} : { params }),
  ...(archive === undefined ? {} : { archive }),
});

const toScript = (row: {
  id: string;
  version: number;
  phase: ScriptPhase;
  source: string;
  sha256: string;
  options: Record<string, unknown>;
  sites: string[];
  params: ScriptParam[];
  archive: ScriptArchive;
}): CrawlScript => ({
  id: row.id,
  version: row.version,
  phase: row.phase,
  source: row.source,
  sha256: row.sha256,
  options: row.options,
  sites: row.sites,
  params: row.params,
  // 残すバージョンには付けない (今までのクロールの行と同じ形)
  ...(row.archive === "digest" && { archive: "digest" as const }),
});

/** 指定されたバージョン (無ければ最新バージョン) を id ごとに 1 つ引く。見つからない id は名指しで返す。 */
const resolveVersions = async (
  trx: Kysely<Database>,
  ids: readonly string[],
  version?: number,
): Promise<
  { kind: "missing"; ids: string[] } | { kind: "ok"; rows: { id: string; version: number }[] }
> => {
  if (ids.length === 0) return { kind: "ok", rows: [] };

  let query = trx
    .selectFrom("captureScripts")
    .select(["id", "version"])
    .where("id", "in", [...ids]);
  query = version === undefined ? query.distinctOn("id") : query.where("version", "=", version);

  const rows = await query.orderBy("id").orderBy("version", "desc").execute();
  const found = new Set(rows.map((row) => row.id));
  const missing = ids.filter((id) => !found.has(id));
  if (missing.length > 0) return { kind: "missing", ids: [...new Set(missing)] };
  return { kind: "ok", rows };
};
