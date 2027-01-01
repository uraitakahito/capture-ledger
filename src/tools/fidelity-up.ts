#!/usr/bin/env node
/**
 * 再生の確かめ (CAPTURE-512) のサービスと、再生に使う専用の Chromium を起こし、設定を `.env.local` に書く
 * (dev:up の段 fidelity)。
 *
 * 1. submodule `.upstream/capture-fidelity` (タグに固定) を建てる。image はバージョンごとに 1 度だけ
 * 2. あちらの `scripts/stack.sh up` を呼ぶ。外へ出られない network・Chromium の旗と policy は、あちらが決める
 * 3. `CAPTURE_LEDGER_FIDELITY_*` の 4 つを `.env.local` に書く (API は起動の時に読む)
 *
 * **pin のバージョンで動いていて、この `.env.local` の token を受け、Chromium が撮る側と同じバージョンで、設定も揃っているなら、起こし
 * 直さない。** `stack.sh up` は初めに落とすので、確かめの途中の 1 件を切ってしまう。撮る側が答えない時は、バージョンを比べない。
 *
 * token は初めの 1 度だけ作り、値は印字しない。`_SINCE` も、初めに書いた時刻から変えない —— 変えると、確かめる取り込みの
 * 範囲が変わる。
 */
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { relative } from "node:path";

import {
  FIDELITY_ROOT,
  capturingChromium,
  fidelityAccepts,
  fidelityPin,
  fidelityRunning,
} from "./fidelity-stack.js";
import { optional, upsertEnvLocal } from "./env.js";

/** BrowserHive が撮るのに使うのと同じ image (compose の chromium-1)。違うと、バージョンが合わず、判じられない。 */
const CHROMIUM_IMAGE = "chromium-1:latest";
/** 共有の保管庫 (`seaweedfs.crawler-storage`) の居る network と、そこから見た宛先。 */
const STORE_NETWORK = "default";
const STORE_ORIGIN = "http://seaweedfs.crawler-storage:8333";

const fail = (message: string): never => {
  process.stderr.write(`${message}\n`);
  process.exit(1);
};
const run = (command: string, args: string[], env: Record<string, string> = {}): void => {
  process.stdout.write(`$ ${command} ${args.join(" ")}\n`);
  const result = spawnSync(command, args, {
    cwd: FIDELITY_ROOT,
    env: { ...process.env, ...env },
    stdio: "inherit",
  });
  if (result.status !== 0) fail(`${command} ${args.join(" ")} が落ちた`);
};

const pin =
  fidelityPin() ??
  fail(
    ".upstream/capture-fidelity が無いか、タグの上に無い: git submodule update --init .upstream/capture-fidelity",
  );

const url = optional("CAPTURE_LEDGER_FIDELITY_URL", "http://127.0.0.1:18500");
const written = {
  CAPTURE_LEDGER_FIDELITY_TOKEN: optional("CAPTURE_LEDGER_FIDELITY_TOKEN", ""),
  CAPTURE_LEDGER_FIDELITY_S3_ENDPOINT: optional("CAPTURE_LEDGER_FIDELITY_S3_ENDPOINT", ""),
  CAPTURE_LEDGER_FIDELITY_SINCE: optional("CAPTURE_LEDGER_FIDELITY_SINCE", ""),
};
const settings = {
  CAPTURE_LEDGER_FIDELITY_URL: url,
  CAPTURE_LEDGER_FIDELITY_TOKEN:
    written.CAPTURE_LEDGER_FIDELITY_TOKEN || randomBytes(32).toString("hex"),
  CAPTURE_LEDGER_FIDELITY_S3_ENDPOINT: written.CAPTURE_LEDGER_FIDELITY_S3_ENDPOINT || STORE_ORIGIN,
  CAPTURE_LEDGER_FIDELITY_SINCE: written.CAPTURE_LEDGER_FIDELITY_SINCE || new Date().toISOString(),
};
const write = (): void => {
  const { path, added, updated } = upsertEnvLocal(settings);
  const changed = [...added, ...updated];
  process.stdout.write(
    `設定 4 つを ${relative(process.cwd(), path)} に書いた` +
      ` (${changed.length > 0 ? `${changed.join(", ")} が変わった` : "変わっていない"})。` +
      `${settings.CAPTURE_LEDGER_FIDELITY_SINCE} から後に撮り終えた取り込みを確かめる\n`,
  );
};

const [running, capturing] = await Promise.all([fidelityRunning(url), capturingChromium()]);
if (
  running?.tag === pin &&
  running.chromium !== null &&
  (capturing === undefined || running.chromium === capturing) &&
  Object.values(written).every((value) => value !== "") &&
  (await fidelityAccepts(url, settings.CAPTURE_LEDGER_FIDELITY_TOKEN)) === true
) {
  process.stdout.write(`capture-fidelity ${pin} は ${url} で動いている (起こし直さない)\n`);
  write();
  process.exit(0);
}

const env = {
  FIDELITY_IMAGE: `fidelity-service:${pin}`,
  FIDELITY_CHROMIUM_IMAGE: CHROMIUM_IMAGE,
  FIDELITY_STORE_NETWORK: STORE_NETWORK,
  FIDELITY_WACZ_ORIGIN: settings.CAPTURE_LEDGER_FIDELITY_S3_ENDPOINT,
  FIDELITY_TOKEN: settings.CAPTURE_LEDGER_FIDELITY_TOKEN,
  FIDELITY_CONTROL_PORT: new URL(url).port,
};

// stack.sh は、Chromium の旗と policy を、あちらの dist から読む
run("pnpm", ["install", "--frozen-lockfile"]);
run("pnpm", ["run", "build"]);
if (spawnSync("container", ["image", "inspect", env.FIDELITY_IMAGE]).status !== 0) {
  run("scripts/stack.sh", ["build"], env);
}
run("scripts/stack.sh", ["up"], env);
write();
