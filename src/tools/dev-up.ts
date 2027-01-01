#!/usr/bin/env node
/**
 * 開発で 1 本撮れるところまでを、順に起こす。
 *
 *   pnpm run dev:up                # 段をぜんぶ
 *   pnpm run dev:up --dry-run      # 何を打つかだけ出す。**何も起こさない**
 *   pnpm run dev:up --from api     # 途中から (失敗したときの続き)
 *   pnpm run dev:up --scheduler ../elsewhere   # capture-scheduler が横に無いとき
 *   pnpm run dev:up --workbench ../elsewhere   # capture-workbench が横に無いとき
 *   pnpm run dev:up --validator ../elsewhere   # wacz-validator が横に無いとき
 *   pnpm run dev:up --deck ../elsewhere        # capture-deck が横に無いとき（binary が無ければ、段を飛ばす）
 *
 * ## 束ねるが、隠さない
 *
 * この形は一度消している。capture-ledger の setup.sh は 2026-09-19 に消した ——
 * 「中身が束で、**名前が中身より大きい**。読んだ人は無い仕事を想像する」。
 * 同じ失敗をしないための条件を、この script の要件にしてある:
 *
 *   1. **打つコマンドを 1 行ずつ印字してから走らせる。** 出力を上から読めば、
 *      手で同じことをする手順書になっている
 *   2. **各段は単独でも打てるまま。** ここに在るのは既存の script の呼び出しだけで、
 *      新しい実装はひとつも無い
 *   3. `--dry-run` が、走らせずに一覧を出す
 *   4. 転んだら「どこで」「ログはどこ」「どう再開するか」の 3 つを出す
 *
 * 司令塔のいちばんの危険は、途中で転んだときに手作業より厄介になること。だから
 * **失敗の報告に、次に打つ 1 行を必ず添える**。
 *
 * ## 相手の repo には書かない
 *
 * capture-scheduler の段は、**向こうのコマンドを向こうで走らせる** だけ。ファイルを
 * 書きに行く段はひとつも無い (4 行の引き渡しは、向こうが自分の中に置き、こちらの
 * `pnpm run connect` が読む)。
 */
import { spawn } from "node:child_process";
import { createWriteStream, existsSync, mkdirSync, readFileSync } from "node:fs";
import { connect } from "node:net";
import { relative, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { ROOT } from "./root.js";
import type { HostProcess } from "./daemons.js";
import {
  DECK_SESSIONS,
  IDP_READY_URL,
  WORKBENCH_SESSIONS,
  passwordFileOf,
  readHandoff,
} from "./idp.js";
import { DECK_BINARY, HOST_PROCESSES, inspect, runningBuild, stop } from "./daemons.js";

const argv = process.argv.slice(2);
/** 旗の値を 1 つ取る。commander を使わないのは、この script が build を要らないため。 */
const flag = (name: string) => {
  const at = argv.indexOf(name);
  return at === -1 ? undefined : argv[at + 1];
};

/** 隣の repo。**読むだけ・向こうのコマンドを打つだけ** で、書きには行かない。 */
const SCHEDULER = resolve(ROOT, flag("--scheduler") ?? "../capture-scheduler");
/** capture-scheduler の `.env.example` の既定と同じ。あちらで変えているなら、そちらが正。 */
const WINDMILL = "http://127.0.0.1:8000";
const LOGS = resolve(ROOT, ".dev/logs");

/**
 * 隣の repo で走るもの。**読むだけ・向こうのコマンドを打つだけ** で、書きには行かない。
 * 場所を渡せるようにしてあるのは、横に並べていない clone のためと、
 * 「無いときに名指しで止まる」を確かめられるようにするため。
 *
 * **並びではなく名前で引く。** 分割代入だと `HOST_PROCESSES` に 1 本足した日に
 * 黙ってずれる —— 実際、validator を足した瞬間に workbench の段が validator の
 * コマンドを打ち始めた (--dry-run で気づいた)。
 */
const spec = (name: string) => {
  const found = HOST_PROCESSES.find((one) => one.name === name);
  if (found === undefined) throw new Error(`unknown host process: ${name}`);
  return found;
};
const api = spec("api");
const validator = {
  ...spec("validator"),
  root: resolve(ROOT, flag("--validator") ?? "../wacz-validator"),
};
const workbench = {
  ...spec("workbench"),
  root: resolve(ROOT, flag("--workbench") ?? "../capture-workbench"),
};
const deck = {
  ...spec("deck"),
  root: resolve(ROOT, flag("--deck") ?? "../capture-deck"),
};

// `port` か `url` のどちらか一方。もう片方を `?: undefined` にしておくと、probe が
// `url` を見ただけで `port` を number に絞れる。
type Target = { port: number; url?: undefined } | { url: string; port?: undefined };

// 段は 2 種類。どちらの段でも読む鍵は、持たない側にも `?: undefined` と書く ——
// 読めるうえに、`step.daemon === undefined` で段の種類が絞れる。
interface ShellStep {
  id: string;
  run: string;
  cwd?: string;
  skipIf?: Target & { label: string };
  waitFor?: Target & { label: string; timeoutMs?: number };
  daemon?: undefined;
  optional?: undefined;
}
interface DaemonStep {
  id: string;
  daemon: HostProcess;
  /**
   * 起こすときに足す環境変数。**起こす直前に** 決める —— 値は前の段（idp）が書いた
   * 引き渡しファイルから来るので、段の表を組む時点ではまだ無い。
   */
  env?: () => Record<string, string>;
  ready: string;
  /**
   * 在れば、この段は無くてもよい: daemon の根の下の `file` が無い時は、止まらずに飛ばす。`hint` は、作り方の 1 行。
   * 起こすのに、この道具が作らない物 (人が建てる binary) が要る段に付ける。
   */
  optional?: { file: string; hint: string };
  cwd?: undefined;
  skipIf?: undefined;
  waitFor?: undefined;
}
type Step = ShellStep | DaemonStep;

/**
 * 段の表。**この表がそのまま手順書。**
 *
 * `cwd` が SCHEDULER の段は、向こうの repo で向こうのコマンドを打つ。`waitFor` は
 * 「前の段のコンテナが港を開けるまで」を待つ —— `stack:up` はコンテナを作るところまでで、
 * postgres が接続を受けるところまでは待たない。
 */
const STEPS: Step[] = [
  {
    id: "store",
    run: "sh .upstream/seaweedfs/scripts/stack.sh up",
    // **共有 store は、動いているなら触らない。** Web Capture で 1 つしかなく、他の repo も
    // 使っている —— `up` は動いているコンテナも作り直すので、隣の作業を落としうる。
    skipIf: { label: "seaweedfs", port: 8333 },
  },
  { id: "stack", run: "pnpm run stack:up" },
  // 全文検索 (CAPTURE-53。capture-ledger の API は検索が無いと起動しない)。**サービス名を付けて** profile search の
  // opensearch だけを起こす —— 名前を付け忘れると stack の全部のコンテナが作り直される (2026-11-01 に
  // host の API が DB の切断で落ちた)。答えているなら作り直さない: volume を持たないので、作り直すと
  // 索引が空になる (戻すのは pnpm run search:reindex)。
  {
    id: "search",
    run: "pnpm run stack:up --profile search opensearch",
    skipIf: { label: "opensearch", url: "http://127.0.0.1:9200" },
  },
  // OpenSearch が答える (health が yellow 以上) のを待ち、宛先を .env.local に書く。
  { id: "search-connect", run: "pnpm run search:connect" },
  {
    id: "db",
    run: "pnpm run db:migrate",
    waitFor: { label: "postgres", port: 5432 },
  },
  { id: "catalog", run: "pnpm run capture-scripts import .upstream/capture-scripts" },
  {
    id: "fga",
    run: "pnpm run fga:migrate && pnpm run fga:deploy",
    waitFor: { label: "openfga", port: 8090 },
  },
  {
    id: "windmill",
    run: "container-compose up -d",
    cwd: SCHEDULER,
    // **答えているなら作り直さない。** `up -d` は動いているコンテナも止めて作り直し、
    // windmill が windmill-db を追い抜いて死ぬ (実測: 2 度目の dev:up で windmill と
    // windmill-worker だけが消え、8000 が 5 分待っても答えなかった)。
    skipIf: { label: "windmill", url: `${WINDMILL}/api/version` },
  },
  {
    id: "bootstrap",
    run: "pnpm run windmill:bootstrap",
    cwd: SCHEDULER,
    // **冷えた Windmill は 60 秒では足りない。** 冷えるのは、上の段が `container-compose up -d` を
    // 打った回 (既に答えていれば `skipIf` で飛ばすので、2 度目の dev:up では冷えない)。
    // bootstrap 自身の待ちは 60 秒で切れるため、ここで先に待つ。
    waitFor: { label: "windmill", url: `${WINDMILL}/api/version`, timeoutMs: 300_000 },
  },
  { id: "connect", run: `pnpm run connect ${relative(ROOT, SCHEDULER)}` },
  { id: "flow", run: "pnpm run windmill:push", cwd: SCHEDULER },
  // 共有の IdP (idp.box の Floci。CAPTURE-618) の共有のプールに、この repo の resource server と client を足し、
  // iss と client の ID を .env.local に書く。**connect の後に置く** —— 向こうの引き渡しが
  // 古い CAPTURE_LEDGER_OIDC_ISSUER を持っていても、こちらが後に書くので勝つ。api より前
  // (API は起動のときに .env.local を読む)。共有の IdP は dev:up が起こす物でないので、長く待たない
  // (答えなければ止まり、起こすのは共通の DevOps)。
  {
    id: "idp",
    run: "pnpm run idp:bootstrap",
    waitFor: {
      label: "共有の IdP (idp.box。起こすのは共通の DevOps。roster ask devops)",
      url: IDP_READY_URL,
      timeoutMs: 10_000,
    },
  },
  // 再生の確かめ (CAPTURE-512) のサービスと、再生に使う専用の Chromium。**api より前** —— API は、この段が .env.local に
  // 書く設定 4 つを起動の時に読む。pin のバージョンで動いていれば、起こし直さない (道具が自分で見る)。
  { id: "fidelity", run: "pnpm run fidelity:up" },
  { id: "api", daemon: api, ready: "http://127.0.0.1:7070/healthz" },
  // flow が名乗る app client と、picker・workbench を開く人。**両方に要る** —— 前者が無いと
  // クロールを始められず、後者が無いと画面が空。許可は名前でなく sub に付く (idp:grant が読む)。
  { id: "grant", run: "pnpm run idp:grant" },
  // 向こうの道具が、こちらの引き渡しファイル (.dev/idp.env) を読みに来る。場所を渡すのは、
  // worktree のように横並びでない置き方でも届くようにするため。
  {
    id: "token",
    run: `pnpm run windmill:capture-ledger-token ${relative(SCHEDULER, ROOT)}`,
    cwd: SCHEDULER,
  },
  { id: "doctor", run: "pnpm run doctor", cwd: SCHEDULER },
  // **検証の daemon は workbench より前。** 先に workbench が立つと、「検証」を押した人が
  // daemon の不在を踏む。
  {
    id: "validator",
    daemon: validator,
    ready: `http://127.0.0.1:${String(validator.port)}/healthz`,
  },
  // **workbench は最後。** API が答えるより先に開いても、何も見えない。
  {
    id: "workbench",
    daemon: workbench,
    // 人の名乗りは Floci のサインイン。プールの ID が iss に入るので、起こす直前に読む。
    // セッションの file は、7080 を起こし直してもサインインが切れないように（CAPTURE-604）。workbench は issuer が
    // loopback の時だけ使う。cookie の値と token が載るので、git に入らない .dev/ に置き、名を .env で終える
    // （開かない決まりと Read の deny が当たる）。dev:down は消さない —— プールが替われば workbench が自分で捨てる。
    env: () => {
      const handoff = readHandoff();
      return {
        WORKBENCH_OIDC_ISSUER: handoff["IDP_ISSUER"] ?? "",
        WORKBENCH_OIDC_CLIENT_ID: handoff["IDP_WORKBENCH_CLIENT_ID"] ?? "",
        WORKBENCH_SESSION_FILE: resolve(ROOT, WORKBENCH_SESSIONS),
      };
    },
    ready: `http://127.0.0.1:${String(workbench.port)}/healthz`,
  },
  // capture-deck (もう 1 つの画面。CAPTURE-607)。workbench と同じく、Floci のサインインの発行元と、自分の client の ID を
  // 起こす直前に読んで渡す (client は workbench と別。idp.ts の `DECK_CLIENT`)。**binary が無ければ飛ばす** ——
  // この道具は Rust の build を流さない (daemons.ts の `DECK_BINARY` の注)。workbench と同じく、セッションの file の場所も
  // 渡す (起こし直しても、サインインが切れない。capture-deck は、絶対の path だけを受ける)。この変数を知らない古い binary は、
  // 読まないだけで、メモリだけで動く。
  {
    id: "deck",
    daemon: deck,
    optional: {
      file: DECK_BINARY,
      hint: "建てるなら (capture-deck の根で): ci/build-web.sh && cargo build --release --locked -p capture-deck",
    },
    env: () => {
      const handoff = readHandoff();
      const issuer = handoff["IDP_ISSUER"] ?? "";
      const clientId = handoff["IDP_DECK_CLIENT_ID"] ?? "";
      const env: Record<string, string> = {
        DECK_OIDC_ISSUER: issuer,
        DECK_OIDC_CLIENT_ID: clientId,
      };
      // file の場所は、サインインの値が両方在る時だけ渡す。capture-deck は、サインインの設定が無いのに file の場所が在ると、
      // 起きない (workbench は、メモリだけで起きる)。値が無い時は、今までどおり、サインイン無しで起こす。
      if (issuer !== "" && clientId !== "") env["DECK_SESSION_FILE"] = resolve(ROOT, DECK_SESSIONS);
      return env;
    },
    ready: `http://127.0.0.1:${String(deck.port)}/healthz`,
  },
];

// ── 旗 ──────────────────────────────────────────────────────────────
const dryRun = argv.includes("--dry-run");
const from = flag("--from");
if (argv.includes("--from") && STEPS.every((step) => step.id !== from)) {
  process.stderr.write(
    `--from に渡せるのは段の名前です: ${STEPS.map((s) => s.id).join(" ")}\n` +
      `  受け取ったのは: ${from ?? "(無し)"}\n`,
  );
  process.exit(1);
}
const startAt = from === undefined ? 0 : STEPS.findIndex((step) => step.id === from);

/** 打つときと同じ形で出す。**別の repo で走るものは `cd` から書く。** */
const shown = (step: Step) => {
  const where = step.cwd ?? step.daemon?.root;
  const cd = where === undefined || where === ROOT ? "" : `cd ${relative(ROOT, where)} && `;
  if (step.daemon === undefined) return `${cd}${step.run}`;
  const skipped = step.optional === undefined ? "" : `・${step.optional.file} が無ければ飛ばす`;
  return `${cd}${step.daemon.run}   （背景・.dev/logs/${step.id}.log${skipped}）`;
};

if (dryRun) {
  process.stdout.write(`${String(STEPS.length)} 段。何も起こしません。\n\n`);
  for (const [index, step] of STEPS.entries()) {
    process.stdout.write(
      `[${String(index + 1).padStart(2)}/${String(STEPS.length)}] ${step.id}\n        $ ${shown(step)}\n`,
    );
  }
  process.exit(0);
}

// ── 道具 ────────────────────────────────────────────────────────────
const seconds = (ms: number) => `${(ms / 1000).toFixed(1)}s`;

/**
 * 1 回だけ訊く。**loopback にしか訊かない** —— コンテナの名前は node から届かない
 * (macOS 26 は Apple 署名でないバイナリをコンテナの subnet へ通さない)。
 */
const probe = async ({ port, url }: Target) => {
  if (url !== undefined) {
    try {
      return (await fetch(url)).ok;
    } catch {
      return false;
    }
  }
  return new Promise<boolean>((done) => {
    const socket = connect({ host: "127.0.0.1", port });
    socket.setTimeout(1000);
    socket.on("connect", () => {
      socket.destroy();
      done(true);
    });
    const fail = () => {
      socket.destroy();
      done(false);
    };
    socket.on("error", fail);
    socket.on("timeout", fail);
  });
};

/** 答えるまで待つ。**時間切れも答え** なので、投げずに false を返す。 */
const waitFor = async (target: Target, timeoutMs: number) => {
  const deadline = Date.now() + timeoutMs;
  do {
    if (await probe(target)) return true;
    await sleep(500);
  } while (Date.now() < deadline);
  return false;
};

const runShell = (step: ShellStep) =>
  new Promise<number>((done) => {
    const child = spawn("/bin/sh", ["-c", step.run], {
      cwd: step.cwd ?? ROOT,
      stdio: "inherit",
    });
    child.on("close", (code) => done(code ?? 1));
  });

/**
 * 背景のプロセスを起こす。
 *
 * **既に動いているなら、自分のものでも起こし直す。** 設定を読むのは起動のとき 1 度
 * だけなので、`connect` や `fga:deploy` の後に古いプロセスが残っていると、
 * 「値は入っているのに効かない」になる。
 */
const startDaemon = async (step: DaemonStep) => {
  mkdirSync(LOGS, { recursive: true });
  const logPath = resolve(LOGS, `${step.id}.log`);

  for (const proc of inspect(step.daemon)) {
    if (!proc.ours) {
      process.stdout.write(
        `        :${String(step.daemon.port)} は別のものが握っています (pid ${String(proc.pid)})\n` +
          `        ${proc.command}\n`,
      );
      return 1;
    }
    process.stdout.write(`        既に動いていたので起こし直します (pid ${String(proc.pid)})\n`);
    await stop(proc.pid);
  }

  const log = createWriteStream(logPath, { flags: "a" });
  await new Promise((done) => log.on("open", done));
  // **その daemon の根で起こす。** workbench は隣の repo に在るので、この repo の
  // 根で起こすと `Missing script` になる。
  const child = spawn("/bin/sh", ["-c", step.daemon.run], {
    cwd: step.daemon.root,
    env: { ...process.env, ...step.env?.() },
    detached: true,
    stdio: ["ignore", log, log],
  });
  child.unref();

  if (await waitFor({ url: step.ready }, 60_000)) {
    const found = inspect(step.daemon).find((proc) => proc.ours);
    // 名乗るエンドポイントを持つものは、**何が起きたか** も書く。後で dev:status が checkout と比べる。
    const build = await runningBuild(step.daemon);
    const named = build === undefined ? "" : `  ${build.version} (${build.gitSha})`;
    process.stdout.write(
      `        pid ${String(found?.pid ?? child.pid)}  :${String(step.daemon.port)}${named}\n`,
    );
    return 0;
  }
  process.stdout.write(`        ${step.ready} が答えないまま時間切れ\n`);
  const tail = existsSync(logPath)
    ? readFileSync(logPath, "utf8").trimEnd().split("\n").slice(-5)
    : [];
  for (const line of tail) process.stdout.write(`        | ${line}\n`);
  return 1;
};

// ── 走らせる ────────────────────────────────────────────────────────
for (const [index, step] of STEPS.entries()) {
  const counter = `[${String(index + 1).padStart(2)}/${String(STEPS.length)}]`;
  if (index < startAt) {
    process.stdout.write(`${counter} ${step.id}   （--from ${from} なので飛ばす）\n`);
    continue;
  }
  process.stdout.write(`\n${counter} ${step.id}\n$ ${shown(step)}\n`);

  const started = Date.now();
  // 無くてもよい段は、要る物が無ければ飛ばす (根が無い時も)。
  if (step.optional !== undefined && !existsSync(resolve(step.daemon.root, step.optional.file))) {
    process.stdout.write(
      `– ${resolve(step.daemon.root, step.optional.file)} が無いので飛ばす\n  ${step.optional.hint}\n`,
    );
    continue;
  }
  // 相手の repo が無い形で走らせると、spawn は ENOENT を投げる。**走らせてから
  // 気づかない** よう、名指しで止まる。daemon も同じ (根が隣の repo のことがある)。
  const needs = step.cwd ?? step.daemon?.root;
  if (needs !== undefined && !existsSync(needs)) {
    process.stdout.write(`✗ ${needs} がありません (Web Capture の repo を横に clone すること)\n`);
    process.stdout.write(`\n直したら: pnpm run dev:up --from ${step.id}\n`);
    process.exit(1);
  }
  if (step.skipIf !== undefined && (await probe(step.skipIf))) {
    process.stdout.write(`✓ ${step.skipIf.label} は既に答えている (作り直さない)\n`);
    continue;
  }
  if (step.waitFor !== undefined) {
    const { label, port, url, timeoutMs } = step.waitFor;
    const where = url ?? `127.0.0.1:${String(port)}`;
    process.stdout.write(`⏳ ${label} (${where}) が答えるのを待っています\n`);
    if (!(await waitFor(step.waitFor, timeoutMs ?? 90_000))) {
      process.stdout.write(`✗ ${label} (${where}) が答えないまま時間切れ\n`);
      process.stdout.write(`\n直したら: pnpm run dev:up --from ${step.id}\n`);
      process.exit(1);
    }
  }

  const code = step.daemon === undefined ? await runShell(step) : await startDaemon(step);
  if (code !== 0) {
    process.stdout.write(`✗ ${step.id} で止まりました (${seconds(Date.now() - started)})\n`);
    if (step.daemon !== undefined) {
      process.stdout.write(`  ログ: .dev/logs/${step.id}.log\n`);
    }
    process.stdout.write(`\n直したら: pnpm run dev:up --from ${step.id}\n`);
    process.exit(1);
  }
  process.stdout.write(`✓ ${seconds(Date.now() - started)}\n`);
}

process.stdout.write(
  `\n全段おわり。workbench: http://127.0.0.1:${String(workbench.port)}/\n` +
    `capture-deck（binary が在って起こした時）: http://127.0.0.1:${String(deck.port)}/\n` +
    "\n撮ってみるなら:\n" +
    "  cd ../capture-scheduler && pnpm run smoke\n" +
    "\nいま何が立っているか: pnpm run dev:status   ／   片付け: pnpm run dev:down\n" +
    `\nworkbench・capture-deck のサインインの利用者は .dev/idp.env の IDP_USER、パスワードは ${passwordFileOf("<利用者>")}。\n` +
    "ほかの利用者にクロールを始めさせるなら: pnpm run idp:grant --user <名前>\n",
);
