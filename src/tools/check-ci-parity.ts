/**
 * CI の本体 job が走らせる検査と、`package.json` の `check` が束ねる検査が、
 * **顔ぶれも並びも一致している**ことを確かめる。
 *
 * ## なぜ要るのか
 *
 * 「commit 前に走らせるもの」の一覧が 2 か所に書かれている —— `check` と workflow。
 * どちらかを直してもう片方を忘れると、片側でしか走らない検査ができる。
 * 2026-09-11 に 2 通りの形で踏んだ:
 *
 *   - `--` の綴りを見る検査が **workflow の inline shell にしか無かった**。
 *     手元では走らせようが無く、CI に指摘されて初めて気づいた
 *   - browserhive で `check` の**並びが CI と違っていた**。`typecheck` が `build` より
 *     先に並んでおり、`dist` が空のまっさらな clone だけが `TS6305` で落ちた ——
 *     CI は build を先に走らせるので緑のまま
 *
 * ## なぜ `pnpm run check` の 1 行に畳まないのか
 *
 * 畳めば一覧は 1 本になるが、**どれが落ちたかが GitHub の UI で分からなくなる**
 * (最初に落ちた 1 つの後ろが全部見えない)。capture-scheduler の ci.yaml がその理由で個別に
 * 並べる形を選んでいる。**並べたままずれを禁じる**のがこの検査器の役目。
 *
 * ## 見るもの
 *
 *   1. 顔ぶれ —— 片方にしか無い検査があれば落ちる
 *   2. 並び   —— 順序が違えば落ちる
 *   3. 素性   —— `pnpm run <script>` でない `run:` step は、下の表に無ければ落ちる
 *
 * ## push の前の確かめとも揃える (t-fcp8)
 *
 * `.claude/roles/config.jsonc` の `push.checks` (roster push が push の前に流す一覧) の顔ぶれも
 * `check` と突き合わせ、`NOT_IN_PUSH` に理由つきで書いた物のほかは両方に在ることを求める。
 * 並びは見ない —— push の一覧は check と別の順に並べてある。
 *
 * ## 例外表は両方向で検める
 *
 * 「書いたのに実在しない例外」も落とす。片方向だけの検査は、**消したものが表に
 * 残っていても通る** —— browserhive の script 参照の検査器で実際に踏んだ形。
 *
 * ## 見ないもの —— 見られないもの
 *
 *   - `uses:` の step。checkout や setup-node は検査ではなく runner の支度で、
 *     `check` に対応するものが無い
 *   - **`check` が足りているかどうか。** どちらにも書かれていない検査は、ここからは
 *     見えない。守れるのは「二度書いたものがずれないこと」だけで、それ以上を名乗らない
 *   - `ONLY_IN_CHECK` に書いた「別 job が持っている」が本当かどうか。job 名は
 *     書き写しているだけ
 *
 *   pnpm run check:ci-parity        # check から自動で走る
 *
 * 見つかれば終了コード 1。効いていることを見たいなら、workflow の step を 2 つ
 * 入れ替えて走らせ直すこと。
 */
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

import ts from "typescript";

const WORKFLOW = ".github/workflows/ci.yaml";
const JOB = "check";
const CONFIG = ".claude/roles/config.jsonc";

/**
 * `check` に入れられない `run:` step。**名前で引く。**
 *
 * ここに書いたものだけが「script でない step」として許される。書いたのに実在
 * しなければ、それも落とす。
 */
const ONLY_IN_CI = {
  "Install dependencies": "依存の導入。検査ではない",
  "Apply migrations": "postgres の service と DATABASE_URL が要る",
  "Migration round-trip (down then up)": "同上。手元の `check` が DB を要求しないため",
  "Scripts CLI against Postgres":
    "同上。Capture scripts の CLI と、capture scripts を読むエンドポイントの関数を本物の DB に当てる (src/tools/scripts-smoke.ts)",
  "Schedules against Postgres":
    "同上。予定の store と周回を本物の DB に当てる (src/tools/schedules-smoke.ts)",
  "Changes against Postgres":
    "同上。前回からの変化の store と読む SQL を本物の DB に当てる (src/tools/changes-smoke.ts)",
  "Replay checks against Postgres":
    "同上。再生の確かめの store と周回 (取り合い・遅れて届いた試行・失敗の決まり) を本物の DB に当てる (src/tools/fidelity-smoke.ts)",
  "Links against Postgres":
    "同上。リンクを 1 本ずつ残す表の置き換え・生成列・CHECK を本物の DB に当てる (src/tools/links-smoke.ts)",
  "Capture scripts rename against Postgres":
    "同上。`049` を外して古い名の行を足し、当てて、表・列・制約と索引の名と 3 表の時点の値を本物の DB で見る (src/tools/capture-scripts-rename-smoke.ts)",
  "Screenshots against Postgres":
    "同上。節目のスクリーンショットの在り処の表の CHECK・印・確かめの SQL を本物の DB に当てる (src/tools/screenshots-smoke.ts)",
  "History against Postgres":
    "同上。同じ URL の取り込みの一覧の SQL・`042` の生成列と索引を本物の DB に当てる (src/tools/history-smoke.ts)",
  "Archives against Postgres":
    "同上。アーカイブの一覧の絞りと続きの SQL・撮った時刻の索引を本物の DB に当てる (src/tools/archives-smoke.ts)",
  "Level report against Postgres":
    "同上。段の報告のページを閉じる書き込みと帰属の書き込みが 1 つのトランザクションかを本物の DB に当てる (src/tools/level-report-smoke.ts)",
  "Robots exemptions against Postgres":
    "同上。robots.txt の例外の表の CHECK・同時の登録が 1 本だけ通ること・`047` の列と枚数を数える SQL を本物の DB に当てる (src/tools/robots-exemptions-smoke.ts)",
  "Database figures against Postgres":
    "同上。docs の図の元の表と列を、migration を当てた DB と比べる (src/tools/db-figures-smoke.ts)",
  "Install OpenFGA CLI": "runner にバイナリを置く step。script には畳めない",
};

/** 別の job / workflow が持っている `check` の構成要素。 */
const ONLY_IN_CHECK = {
  audit: "audit.yaml。PR と push に加えて毎日走る (勧告は PR の合間にも公開される)",
  "openapi:diff": "contract-sync job。submodule の認証を全検査に背負わせないため",
  "check:store-name":
    "contract-sync job。検査の実体 (check-store-name.sh) が submodule の中にあり、submodule を取る job がそこだけ",
  "site:check": "site.yaml。submodule とタグの取得が要る",
};

/**
 * `check` に在るのに、push の前に流さない script。**ここに書いた物だけが** push の一覧から
 * 外れてよい。書いたのに `check` に無ければ、それも落とす。
 */
export const NOT_IN_PUSH: Record<string, string> = {
  audit: "通信に依る（registry に訊く）",
};

interface RosterConfig {
  push?: { checks?: { name?: string; run?: string[] }[] };
}

/**
 * roster の設定の `push.checks` を、script の名前に直す。`pnpm run X` は X、`pnpm test` は test。
 * それ以外の形は problem にする。一覧が読めなければ `push` は null。
 */
const pushMembers = (configText: string): { push: string[] | null; problems: string[] } => {
  const parsed = ts.parseConfigFileTextToJson(CONFIG, configText);
  if (parsed.error !== undefined) {
    const why = ts.flattenDiagnosticMessageText(parsed.error.messageText, " ");
    return { push: null, problems: [`  ${CONFIG} が読めない: ${why}`] };
  }
  const checks = (parsed.config as RosterConfig | undefined)?.push?.checks;
  if (!Array.isArray(checks)) {
    return { push: null, problems: [`  ${CONFIG} に push.checks の一覧が無い`] };
  }
  const push: string[] = [];
  const problems: string[] = [];
  for (const { name, run = [] } of checks) {
    const [tool, verb, script, ...rest] = run;
    if (tool === "pnpm" && verb === "run" && script !== undefined && rest.length === 0) {
      push.push(script);
    } else if (tool === "pnpm" && verb === "test" && run.length === 2) {
      push.push("test");
    } else {
      problems.push(
        `  ${CONFIG} の push の "${name ?? "(名前なし)"}" は pnpm の script ではない: ${run.join(" ")}`,
      );
    }
  }
  return { push, problems };
};

/**
 * ⑤〜⑧ —— `check` の顔ぶれ (`members`) と push の一覧の突き合わせ。**並びは見ない。**
 */
export const pushProblems = ({
  members,
  configText,
}: {
  members: readonly string[];
  configText: string;
}): { push: string[]; problems: string[] } => {
  const { push, problems } = pushMembers(configText);
  // 読めない一覧と比べると、check の全部が「push に無い」と出て、読めないことが埋もれる
  if (push === null) return { push: [], problems };
  for (const [script, why] of Object.entries(NOT_IN_PUSH)) {
    // ⑤ 書いたのに check に無い例外
    if (!members.includes(script)) {
      problems.push(`  NOT_IN_PUSH の "${script}" が check に無い（表が腐っている: ${why}）`);
    }
    // ⑥ 外すと書いたのに push に在る
    if (push.includes(script)) {
      problems.push(`  "${script}" は ${CONFIG} の push に在る。push か NOT_IN_PUSH から外すこと`);
    }
  }
  // ⑦ check に在って push に無い
  for (const script of members) {
    if (!(script in NOT_IN_PUSH) && !push.includes(script)) {
      problems.push(
        `  check の "${script}" が ${CONFIG} の push に無い（入れないなら NOT_IN_PUSH に理由つきで書くこと）`,
      );
    }
  }
  // ⑧ push に在って check に無い
  for (const script of push) {
    if (!members.includes(script)) {
      problems.push(
        `  ${CONFIG} の push の "${script}" が check に無い（CI に無い検査を push だけで走らせない）`,
      );
    }
  }
  return { push, problems };
};

interface PackageJson {
  scripts?: { check?: string };
}

/** `check` が束ねる script を、書かれた順に。 */
const checkMembers = (): string[] => {
  const pkg = JSON.parse(readFileSync("package.json", "utf8")) as PackageJson;
  const chain = pkg.scripts?.check ?? "";
  // 当たるたびに、2 つの組のどちらか一方が必ず埋まる。`?? []` は型を絞るためで、そこへは来ない
  return [...chain.matchAll(/pnpm run ([a-z][a-z0-9:._-]*)|pnpm (test)\b/g)].flatMap(
    (m) => m[1] ?? m[2] ?? [],
  );
};

interface Step {
  name: string | null;
  run: string;
}

/**
 * workflow から本体 job の `run:` step を、順番どおりに取り出す。
 *
 * job の境目は「2 空白のキー」。`steps:` 以下だけを見る。YAML の parser は使わない
 * —— この repo 群の検査器は workflow や compose をテキストとして読む
 * (browserhive の stack コマンドの検査器が先例)。依存を増やさないためでもある。
 */
const ciSteps = (): Step[] => {
  const lines = readFileSync(WORKFLOW, "utf8").split("\n");
  const start = lines.findIndex((l) => l === `  ${JOB}:`);
  if (start < 0) throw new Error(`${WORKFLOW} に job "${JOB}" が無い`);
  const next = lines.findIndex((l, i) => i > start && /^ {2}[a-z][a-z0-9-]*:/.test(l));
  const end = next < 0 ? lines.length : next;

  const steps: Step[] = [];
  let name: string | null = null;
  for (const line of lines.slice(start, end)) {
    const named = /^\s+- name:\s*(.+?)\s*$/.exec(line)?.[1];
    if (named !== undefined) {
      name = named;
      continue;
    }
    if (/^\s+- uses:/.test(line)) {
      name = null;
      continue;
    }
    // `- run: cmd` と、`- name:` に続く `run: cmd` の両方。**書き方は repo ごとに違う**
    // —— browserhive は名前を付けず `- run:` だけを並べる。
    const run = /^\s+-?\s*run:\s*(.*)$/.exec(line)?.[1];
    if (run !== undefined) steps.push({ name, run: run.trim() });
    if (run !== undefined) name = null;
  }
  return steps;
};

const main = (): void => {
  const problems: string[] = [];
  const steps = ciSteps();

  // ① CI の step を、検査 (script) と それ以外 に仕分ける
  const ciMembers: string[] = [];
  const seenExceptions = new Set<string>();
  for (const step of steps) {
    const m = /^pnpm run ([a-z][a-z0-9:._-]*)$|^pnpm (test)$/.exec(step.run);
    const script = m?.[1] ?? m?.[2];
    if (script !== undefined) {
      ciMembers.push(script);
      continue;
    }
    // 名前で引き、無ければ実行文字列で引く。名前を付けない repo があるため。
    const key = step.name !== null && step.name in ONLY_IN_CI ? step.name : step.run;
    if (key in ONLY_IN_CI) {
      seenExceptions.add(key);
      continue;
    }
    problems.push(
      `  ${WORKFLOW} の "${step.name ?? "(名前なし)"}" は script ではない: ${step.run.slice(0, 48)}\n` +
        `      script にするか、ONLY_IN_CI に理由つきで書くこと`,
    );
  }

  // ② 書いたのに実在しない例外 —— 表が腐る穴
  for (const name of Object.keys(ONLY_IN_CI)) {
    if (!seenExceptions.has(name)) {
      problems.push(`  ONLY_IN_CI の "${name}" が ${WORKFLOW} に無い（表が腐っている）`);
    }
  }

  // ③ 別 job が持つと宣言したものが、本当に check に在り、本体 job に無いか
  const members = checkMembers();
  for (const [script, why] of Object.entries(ONLY_IN_CHECK)) {
    if (!members.includes(script)) {
      problems.push(`  ONLY_IN_CHECK の "${script}" が check に無い（表が腐っている: ${why}）`);
    }
    if (ciMembers.includes(script)) {
      problems.push(`  "${script}" は本体 job にも在る。ONLY_IN_CHECK から外すこと`);
    }
  }

  // ④ 顔ぶれと並び
  const expected = members.filter((s) => !(s in ONLY_IN_CHECK));
  if (expected.join(" → ") !== ciMembers.join(" → ")) {
    problems.push(
      `  本体 job と check の一覧が違う\n` +
        `      check : ${expected.join(" → ")}\n` +
        `      CI    : ${ciMembers.join(" → ")}`,
    );
  }

  // ⑤〜⑧ push の一覧
  const { push, problems: pushFound } = pushProblems({
    members,
    configText: readFileSync(CONFIG, "utf8"),
  });
  problems.push(...pushFound);

  if (problems.length > 0) {
    console.error(
      `${WORKFLOW} の ${JOB}・package.json の check・${CONFIG} の push がずれている:\n`,
    );
    for (const p of problems) console.error(p);
    console.error(
      `\n── ${String(problems.length)} 件。二度書いた一覧は、片方だけ直すと必ずずれる。`,
    );
    process.exit(1);
  }

  console.log(
    `✓ ci-parity: ${WORKFLOW} の ${JOB} job と package.json の check が一致、${CONFIG} の push も揃う ` +
      `(検査 ${String(ciMembers.length)} 本、` +
      `CI のみ ${String(Object.keys(ONLY_IN_CI).length)} 本、別 job ${String(Object.keys(ONLY_IN_CHECK).length)} 本、` +
      `push ${String(push.length)} 本、push に入れない ${String(Object.keys(NOT_IN_PUSH).length)} 本)`,
  );
};

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main();
