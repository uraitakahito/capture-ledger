/**
 * OpenFGA と成果物ストアに話しかける部分の、環境変数から来る設定。
 *
 * これらは配備の事実であって呼ぶ側の意図ではないので、CLI の旗ではなく環境変数に
 * 置く —— 「配備が決めること」と「呼ぶ側が決めること」の線。
 *
 * どの getter も、値が無ければ既定値に落とさず throw する。store id が黙って既定値に
 * なると、認可を別のデータに対して評価することになる。bucket が黙って既定値になると、
 * 存在しないオブジェクトに対して URL を署名することになる。どちらも、起動時に失敗する
 * よりはるかに悪い。
 */
import { ExplainedError } from "../errors.js";
import { optional, required } from "./read-env.js";

// 環境変数を読む関数は副作用の無い read-env.ts に置き、src にはここから配る (src の import を動かさないため)。
export { optional, required };

/**
 * この repo が読む環境変数の全体。**`guardEnv` の検査対象そのもの** なので、
 * 変数を足したらここにも足すこと —— `src/tools/check-env.ts` が `src/` の実際の
 * 読み取りと突き合わせ、漏れていれば CI が落ちる。
 *
 * required と optional を分けているのは、空文字の扱いが違うから。required の
 * 空は `collectEnv` が「不足」として報告するので、`guardEnv` は見ない。
 * 同じ誤りを 2 か所から報告すると、どちらを直せばよいのか分からなくなる。
 *
 * 道具 (src/tools/) だけが読む変数はここには入らない (`src/tools/env.ts` の SCRIPT_ENV)。
 */
export const REQUIRED_ENV = [
  "CAPTURE_LEDGER_S3_ENDPOINT",
  "CAPTURE_LEDGER_S3_BUCKET",
  "CAPTURE_LEDGER_S3_ACCESS_KEY_ID",
  "CAPTURE_LEDGER_S3_SECRET_ACCESS_KEY",
  "CAPTURE_LEDGER_FGA_STORE_ID",
  "CAPTURE_LEDGER_FGA_MODEL_ID",
  "CAPTURE_LEDGER_OPENSEARCH_URL",
] as const;

/**
 * 必須の変数のうち、**雛形 (.env.example) に値を書けないもの**。OpenFGA に model を
 * デプロイして初めて決まる id で、`pnpm run fga:deploy` が `.env.local` に書く。
 *
 * 足りないときの案内はこれで分ける (`MissingEnvError`)。この 2 つに雛形の写し直しを
 * 勧めてはいけない —— 雛形は id を持たないので、写し直しでは埋まらない。以前の案内は
 * 写し直し (当時の setup.sh) を勧めていて、api → 写し直し → api の輪から出られなくなった
 * (2026-09-19)。**id が消えることはもう無い**: 人が書くのは `.env`、道具が書くのは
 * `.env.local` と分けてあるので、雛形を写し直しても id のほうは残る。
 */
export const FGA_DEPLOY_ENV = [
  "CAPTURE_LEDGER_FGA_STORE_ID",
  "CAPTURE_LEDGER_FGA_MODEL_ID",
] as const satisfies readonly (typeof REQUIRED_ENV)[number][];

/**
 * 必須の変数のうち、**dev では dev:up の段 search が `.env.local` に書くもの**（全文検索の宛先）。
 *
 * 雛形にも値（`http://127.0.0.1:9200`）は在るが、dev の正しい手は写すことではなく OpenSearch を
 * 起こすこと —— 写して起動しても、OpenSearch が答えなければ API は起動の時に止まる。
 */
export const SEARCH_CONNECT_ENV = [
  "CAPTURE_LEDGER_OPENSEARCH_URL",
] as const satisfies readonly (typeof REQUIRED_ENV)[number][];

export const OPTIONAL_ENV = [
  "CAPTURE_LEDGER_S3_REGION",
  "CAPTURE_LEDGER_S3_FORCE_PATH_STYLE",
  "CAPTURE_LEDGER_FGA_API_URL",
  "CAPTURE_LEDGER_FGA_API_TOKEN",
  "CAPTURE_LEDGER_AUTHZDESK_URL",
  "CAPTURE_LEDGER_AUTHZDESK_KEY",
  "CAPTURE_LEDGER_DEV_IDENTITY",
  "CAPTURE_LEDGER_OIDC_ISSUER",
  "CAPTURE_LEDGER_OIDC_CLIENT_IDS",
  "DATABASE_URL",
  "LOG_LEVEL",
  "CAPTURE_LEDGER_SINK_ORIGIN",
  "CAPTURE_LEDGER_SINK_SECRET",
  "REPLAYWEB_PLAYER_ORIGIN",
  "MIGRATION_FOLDER",
  "CAPTURE_LEDGER_API_PORT",
  "CAPTURE_LEDGER_API_HOST",
  "CAPTURE_LEDGER_API_ALLOW_FROM",
  "CAPTURE_LEDGER_CAPTURE_FORMATS",
  "CAPTURE_LEDGER_CAPTURE_SIGNING",
  "CAPTURE_LEDGER_CRAWL_WEBHOOK_URL",
  "CAPTURE_LEDGER_CRAWL_WEBHOOK_TOKEN",
  "CAPTURE_LEDGER_CRAWL_WEBHOOK_TIMEOUT_MS",
  "CAPTURE_LEDGER_DRAIN_INTERVAL_MS",
  "CAPTURE_LEDGER_SCHEDULE_QUIET_MINUTES",
  "CAPTURE_LEDGER_SCHEDULE_MIN_INTERVAL_MINUTES",
  "CAPTURE_LEDGER_OPENSEARCH_INDEX",
  "CAPTURE_LEDGER_TS_COMPILE_URL",
  "CAPTURE_LEDGER_TS_COMPILE_TIMEOUT_MS",
  "CAPTURE_LEDGER_ANTHROPIC_API_KEY",
  "CAPTURE_LEDGER_CLAUDE_BUDGET_USD",
  "CAPTURE_LEDGER_CLAUDE_TIMEOUT_MS",
  "CAPTURE_LEDGER_SIGNER_URL",
  "CAPTURE_LEDGER_SIGNER_TOKEN",
  "CAPTURE_LEDGER_SIGNER_TRUST_ANCHOR",
  "CAPTURE_LEDGER_SIGNER_TIMESTAMP_ANCHOR",
  "CAPTURE_LEDGER_SIGNER_TIMEOUT_MS",
  "CAPTURE_LEDGER_OPENSSL_BIN",
  "CAPTURE_LEDGER_FIDELITY_URL",
  "CAPTURE_LEDGER_FIDELITY_TOKEN",
  "CAPTURE_LEDGER_FIDELITY_S3_ENDPOINT",
  "CAPTURE_LEDGER_FIDELITY_SINCE",
] as const;

/**
 * 「空で設定されている」optional な変数を返す。副作用は持たないので、
 * テストから直接呼べる。
 */
export const blankOptionalEnv = (): string[] =>
  OPTIONAL_ENV.filter((name) => process.env[name] === "");

/**
 * 空で設定されている optional な変数があれば、起動時に落とす。
 *
 * 空文字は無害ではない。`DATABASE_URL=` は commander の
 * `makeOptionMandatory` を **通り**、API は起動し、`/healthz` は 200 を返し、
 * 最初のクエリでようやく SASL のエラーになる —— 変数名がどこにも出ない形で。
 * 行ごと消せば即座に名指しで落ちるので、**空文字は「無い」より悪い**。
 *
 * **module body で呼ぶ。** 読み手の多くは module body で env を読むので、
 * 関数の中から呼ぶ形にすると間に合わない。commander の `.env()` が読むのは
 * `program.parse()` のとき、つまりすべての import の後なので、ここで走れば
 * 確実に先回りできる。
 */
const guardEnv = (): void => {
  const blank = blankOptionalEnv();
  if (blank.length === 0) return;
  process.stderr.write(
    `空で設定されている環境変数:\n${blank.map((name) => `  - ${name}`).join("\n")}\n\n` +
      "  値を書くか、行ごと消すこと。空文字は既定値を潰します。\n" +
      "  .env.example では、生の空行を書いてよいのは必須の変数だけです。\n",
  );
  process.exit(1);
};

guardEnv();

/**
 * 足りない変数を、**値の出どころ** ごとに分けて案内する。
 *
 * 名前を並べるだけでは何を入れればよいか分からない。しかも出どころによって正しい手が
 * 逆になる: 雛形に在るものは写せば埋まるが、`FGA_DEPLOY_ENV` は写しても空のまま ——
 * あちらを埋めるのは人ではなく道具で、書く先も `.env` ではない。
 */
const explainMissing = (names: string[]): string => {
  const fromDeploy = names.filter((name) => (FGA_DEPLOY_ENV as readonly string[]).includes(name));
  const fromSearch = names.filter((name) =>
    (SEARCH_CONNECT_ENV as readonly string[]).includes(name),
  );
  const fromTemplate = names.filter(
    (name) => !fromDeploy.includes(name) && !fromSearch.includes(name),
  );
  const list = (group: string[]): string => group.map((name) => `    - ${name}`).join("\n");
  const sections: string[] = [];
  if (fromTemplate.length > 0) {
    sections.push(
      `  .env.example に値があるもの:\n${list(fromTemplate)}\n` +
        "    .env が無ければ cp -n .env.example .env で作る。在るなら .env.example から\n" +
        "    該当の行を写すこと (丸ごと写し直すと、他の手直しも一緒に消える)。",
    );
  }
  if (fromDeploy.length > 0) {
    sections.push(
      `  OpenFGA へのデプロイで決まるもの:\n${list(fromDeploy)}\n` +
        "    pnpm run fga:deploy を走らせること。id は .env.local に書き込まれる\n" +
        "    ので、書き写す作業は無い (OpenFGA が初めてなら、先に pnpm run fga:migrate)。",
    );
  }
  if (fromSearch.length > 0) {
    sections.push(
      `  全文検索 (OpenSearch) の宛先 —— 検索は必須:\n${list(fromSearch)}\n` +
        "    dev では pnpm run dev:up の段 search が OpenSearch を起こし、段 search-connect が\n" +
        "    .env.local に書く (途中から続けるなら pnpm run dev:up --from search)。dev の外では、\n" +
        "    動いている OpenSearch の URL を .env に書く。",
    );
  }
  return `環境変数が足りない:\n\n${sections.join("\n\n")}`;
};

/**
 * 足りない環境変数を **まとめて** 報告するための、`required` の収集版。
 *
 * `required` は最初の 1 個で throw するので、4 つ欠けていれば 4 回起動し直す
 * ことになる。1 往復は 1 秒なので遅さは問題ではない —— 問題は **あと何個
 * あるのかが最後まで分からない** こと。3 個目を直したとき、それが最後なのかを
 * 判断する材料が無い。
 *
 * 文は `explainMissing` が出どころごとに組む。`names` は集めた順のまま持つ。
 */
export class MissingEnvError extends ExplainedError {
  constructor(readonly names: string[]) {
    super(explainMissing(names));
    this.name = "MissingEnvError";
  }
}

export type Need = (name: string) => string;

/**
 * `build` が要求した環境変数のうち欠けているものを集め、1 度だけ投げる。
 *
 * 収集の範囲を module 変数ではなく builder の引数で配るのは意図的。
 * 「いま収集中」を module に持つと、範囲が呼び出しの形から消えるうえ、
 * テストの並行実行も壊れる。
 *
 * **範囲は起動 1 回であって factory 1 つではない。** `api/server.ts` は S3 と
 * OpenFGA の設定を続けて建てるので、factory ごとに集めると 1 つ目で投げて
 * 2 つ目は評価されず、往復が 2 回残る。呼ぶ側が 1 つの `collectEnv` の中で
 * 両方を建てること。
 */
export const collectEnv = <T>(build: (need: Need) => T): T => {
  const missing: string[] = [];
  const need: Need = (name) => {
    const value = process.env[name];
    if (value === undefined || value === "") {
      missing.push(name);
      // 空文字を返して **建てるのは続ける**。ここで throw すると、この関数の
      // 存在意義である「残りも数える」が消える。
      return "";
    }
    return value;
  };
  const built = build(need);
  if (missing.length > 0) {
    throw new MissingEnvError(missing);
  }
  return built;
};

export interface FgaConfig {
  apiUrl: string;
  storeId: string;
  /**
   * 意図して固定している。認可モデルは不変で、書き込むたびに新しい id が生まれる。
   * 省くと「そのとき最も新しいもの」に対して評価するので、モデルを編集した瞬間に
   * すべての判断が変わってしまう。この変数を上げることが、その切り替えを別個の
   * 意図的な行為にしている。
   */
  modelId: string;
  apiToken: string;
}

/**
 * 単体で呼ぶときは `fgaConfig()`。他の設定と一緒に建てるなら、呼ぶ側の
 * `collectEnv` にこれを渡して欠落をまとめる。
 */
export const fgaFrom = (need: Need): FgaConfig => ({
  apiUrl: optional("CAPTURE_LEDGER_FGA_API_URL", "http://localhost:8090"),
  storeId: need("CAPTURE_LEDGER_FGA_STORE_ID"),
  modelId: need("CAPTURE_LEDGER_FGA_MODEL_ID"),
  apiToken: optional("CAPTURE_LEDGER_FGA_API_TOKEN", "dev-key"),
});

export const fgaConfig = (): FgaConfig => collectEnv(fgaFrom);

export interface StorageConfig {
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  /**
   * 同梱の SeaweedFS は bucket の subdomain 用のワイルドカード DNS を持たないので、
   * virtual-hosted 形式の宛先は当たらない。BrowserHive 自身の
   * `BROWSERHIVE_S3_FORCE_PATH_STYLE` と対になっている。
   */
  forcePathStyle: boolean;
}

export const storageFrom = (need: Need): StorageConfig => ({
  endpoint: need("CAPTURE_LEDGER_S3_ENDPOINT"),
  region: optional("CAPTURE_LEDGER_S3_REGION", "us-east-1"),
  bucket: need("CAPTURE_LEDGER_S3_BUCKET"),
  accessKeyId: need("CAPTURE_LEDGER_S3_ACCESS_KEY_ID"),
  secretAccessKey: need("CAPTURE_LEDGER_S3_SECRET_ACCESS_KEY"),
  forcePathStyle: optional("CAPTURE_LEDGER_S3_FORCE_PATH_STYLE", "false") === "true",
});

export const storageConfig = (): StorageConfig => collectEnv(storageFrom);

export interface SearchConfig {
  url: string;
  index: string;
}

/**
 * 全文検索の宛先。**必須** (CAPTURE-53)。
 *
 * 以前は、無ければ検索と索引のエンドポイントを出さない形だった。すると flow の索引の段は 404 を
 * 「飛ばした」として緑で終わり、検索が無いことに誰も気づかなかった (dev:up は OpenSearch を
 * 起こしていなかった)。いまは無ければ起動しない。呼ぶ側の `collectEnv` に渡して、他の設定と
 * 欠落をまとめる (API も search:reindex も S3 と一緒に建てる)。
 */
export const searchFrom = (need: Need): SearchConfig => ({
  url: need("CAPTURE_LEDGER_OPENSEARCH_URL"),
  index: optional("CAPTURE_LEDGER_OPENSEARCH_INDEX", "capture-pages"),
});
