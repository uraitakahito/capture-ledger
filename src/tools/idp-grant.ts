#!/usr/bin/env node
/**
 * 共有の IdP（Floci の `idp.box`）の主体に、組織のクロールの許可を与える。
 *
 *   pnpm run idp:grant                  # 人の利用者と Windmill の client と AI の担当の client と、
 *                                       # プールに在れば試験の利用者 capture-scheduler-e2e
 *   pnpm run idp:grant --user <名前>    # 共有のプールの利用者 <名前> も
 *
 * 利用者は作らず、群にも入れない（CAPTURE-618。共通の DevOps が作る）。`--user` の利用者が居なければ止まる。
 * 試験の利用者を既定に入れるのは、dev の作り直しで capture-ledger の OpenFGA の tuple が消えても、段 grant が
 * 付け直すため（前は、作り直すたびに人が `--user e2e` を打っていた）。
 *
 * 許可（OpenFGA の `submitter`）は **名前ではなく `sub`** に付く。Cognito（と代役の Floci）の
 * `sub` は、人なら Floci が付けた ID、機械（client credentials）なら app client の ID。
 * だから値を知っている引き渡しファイルと Floci に訊いて、`fga:grant` を打つ。
 */
import { spawnSync } from "node:child_process";

import { CognitoError, DEV_ORGANIZATION, E2E_USER, cognito, readHandoff, subOf } from "./idp.js";
import { ROOT } from "./root.js";

const handoff = readHandoff();
const org = handoff["IDP_ORGANIZATION"] ?? DEV_ORGANIZATION;
const issuer = handoff["IDP_ISSUER"];
const defaults = [handoff["IDP_WINDMILL_CLIENT_ID"], handoff["IDP_USER_SUB"]];
if (issuer === undefined || defaults.some((subject) => subject === undefined || subject === "")) {
  process.stderr.write("引き渡しファイルが無い。先に pnpm run idp:bootstrap (dev:up が打つ)\n");
  process.exit(1);
}
// AI の担当の client (CAPTURE-450)。前のバージョンの bootstrap が書いた引き渡しには無いので、在る時だけ
const aiClient = handoff["IDP_AI_CLIENT_ID"];
if (aiClient !== undefined && aiClient !== "") defaults.push(aiClient);
const pool = issuer.slice(issuer.lastIndexOf("/") + 1);

/** `--user <名前>` (繰り返せる)。commander を使わないのは、ほかに旗が無いから。 */
const users: string[] = [];
const argv = process.argv.slice(2);
for (let at = 0; at < argv.length; at++) {
  if (argv[at] === "--user" && argv[at + 1] !== undefined) users.push(String(argv[++at]));
  else {
    process.stderr.write(`知らない引数: ${String(argv[at])}（使えるのは --user <名前>）\n`);
    process.exit(1);
  }
}

/** 試験の利用者の `sub`。プールに居なければ飛ばす（居ない dev もある）。 */
const e2eSub = async (): Promise<string | undefined> => {
  try {
    const { UserAttributes } = await cognito<{ UserAttributes: { Name: string; Value: string }[] }>(
      "AdminGetUser",
      { UserPoolId: pool, Username: E2E_USER },
    );
    return UserAttributes.find((attr) => attr.Name === "sub")?.Value;
  } catch (err) {
    if (err instanceof CognitoError && err.type === "UserNotFoundException") {
      process.stdout.write(`試験の利用者 ${E2E_USER} は共有のプールに居ないので飛ばす\n`);
      return undefined;
    }
    throw err;
  }
};

const main = async () => {
  const e2e = users.includes(E2E_USER) ? undefined : await e2eSub();
  const subjects = [
    ...(defaults as string[]),
    ...(e2e === undefined ? [] : [e2e]),
    ...(await Promise.all(users.map((name) => subOf(pool, name)))),
  ];
  for (const subject of subjects) {
    const result = spawnSync("pnpm", ["run", "--silent", "fga:grant", "submitter", subject, org], {
      cwd: ROOT,
      stdio: "inherit",
    });
    if (result.status !== 0) process.exit(result.status ?? 1);
  }
};

main().catch((err: unknown) => {
  process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
