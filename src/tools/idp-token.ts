#!/usr/bin/env node
/**
 * 共有の IdP（Floci の `idp.box`）の利用者で、access token を 1 本取る。**本番には無い。**
 *
 *   pnpm run --silent idp:token                                      # 人の利用者 $(whoami)
 *   pnpm run --silent idp:token --user capture-scheduler-e2e --org acme
 *
 * picker（7070 の画面）に貼るトークンと、curl で capture-ledger を叩くときに使う。人の名乗りなので `sub` は Floci が
 * 付けた ID になる —— クロールを始めるには `pnpm run idp:grant --user <名前>` が要る（その `sub` に許可を与える）。
 *
 * **利用者も群も作らず、群に入れない**（CAPTURE-618。共有のプールの利用者と群は共通の DevOps が作る）。居ない・
 * `--org` の群に居なければ止まる。パスワードは:
 *
 *   - 人の利用者（`--user` を付けない時）: 共有の秘密の file（`idp.ts` の `passwordFileOf`）から読む。置き直さない。
 *   - 試験の利用者（`idp.ts` の `TEST_USERS`）: でたらめの字を決めて置き直す（今までどおり。どこにも残さない）。
 *   - ほかの利用者: 止まる（ほかの製品の利用者と人のパスワードを置き直さない）。
 *
 * 機械（Windmill）のトークンは client credentials で取る物で、これとは別（capture-scheduler）。
 */
import { randomBytes } from "node:crypto";

import { Command, Option } from "commander";

import {
  TEST_USERS,
  cognito,
  passwordFileOf,
  passwordSource,
  readHandoff,
  readPasswordFile,
  requireGroup,
  subOf,
} from "./idp.js";

interface TokenOptions {
  user?: string;
  org: string[];
}

const program = new Command()
  .name("capture-ledger idp:token")
  .description("共有の IdP の利用者で access token を 1 本取る")
  .option("--user <name>", "利用者の名前 (既定は人の利用者。idp:bootstrap が引き渡しに書いた名)")
  .addOption(
    new Option("--org <group...>", "居るはずの群 (= 組織)。居なければ止まる。繰り返せる").default(
      [] as string[],
    ),
  );

const main = async () => {
  const opts = program.parse(process.argv).opts<TokenOptions>();
  const handoff = readHandoff();
  const issuer = handoff["IDP_ISSUER"];
  const cli = handoff["IDP_CLI_CLIENT_ID"];
  if (issuer === undefined || cli === undefined) {
    throw new Error("引き渡しファイルが無い。先に pnpm run idp:bootstrap (dev:up が打つ)");
  }
  const pool = issuer.slice(issuer.lastIndexOf("/") + 1);
  const user = opts.user ?? handoff["IDP_USER"];
  if (user === undefined || user === "") throw new Error("--user を渡す");

  // 居なければ止まる（作らない）。群も見るだけ
  await subOf(pool, user);
  for (const group of opts.org) await requireGroup(pool, user, group);
  let password: string;
  const source = passwordSource(user, handoff["IDP_USER"]);
  if (source === "file") {
    const file = passwordFileOf(user);
    const read = readPasswordFile(file);
    if (read === undefined || read === "") {
      throw new Error(
        `人の利用者 ${user} のパスワードの file（${file}）が無い。置くのは共通の DevOps（roster ask devops）`,
      );
    }
    password = read;
  } else if (source === "reset") {
    // 決めたパスワードはどこにも残さない。次に取るときも決め直す。
    password = `Dev-${randomBytes(12).toString("base64url")}9a!`;
    await cognito("AdminSetUserPassword", {
      UserPoolId: pool,
      Username: user,
      Password: password,
      Permanent: true,
    });
  } else {
    throw new Error(
      `${user} は人の利用者でも試験の利用者（${TEST_USERS.join("・")}）でもない。` +
        "ほかの製品の利用者のパスワードは置き直さない",
    );
  }
  const { AuthenticationResult } = await cognito<{
    AuthenticationResult: { AccessToken: string };
  }>("InitiateAuth", {
    ClientId: cli,
    AuthFlow: "USER_PASSWORD_AUTH",
    AuthParameters: { USERNAME: user, PASSWORD: password },
  });
  const token = AuthenticationResult.AccessToken;
  const claims = JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString()) as {
    sub?: string;
    "cognito:groups"?: string[];
  };
  process.stdout.write(`${token}\n`);
  process.stderr.write(
    `利用者 ${user}・sub ${claims.sub ?? "?"}・群 ${(claims["cognito:groups"] ?? []).join(",") || "(なし)"}\n`,
  );
};

main().catch((err: unknown) => {
  process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
