#!/usr/bin/env node
/**
 * 共有の IdP（Floci の `idp.box`。Cognito の代役）の共有のプールに、capture-ledger の物を足す。**本番には無い**
 * （本番の Cognito のプールは AWS の側で作る）。
 *
 *   pnpm run idp:bootstrap
 *
 * **足すのは自分の物だけ**（CAPTURE-618。在れば使い回し、設定が違えば直す。何度打っても同じ形になる）:
 *
 *   - resource server `capture-ledger` と scope `crawl`・`crawl.start`（在る resource server に足りなければ足す）
 *   - app client 5 つ（名は頭に `capture-ledger-` を付ける。共有のプールでほかの製品の client と取り違えないため）
 *       workbench  public。authorization code と PKCE（戻り先は 7080 の /callback、サインアウトの後の戻り先は
 *                  7080 の /login。在る client の設定が違えば直す —— t-6nje）
 *       deck       public。workbench と同じ形で、戻り先は 7090（capture-deck。CAPTURE-607）
 *       cli        public。パスワードの流れ。`pnpm run idp:token` と picker に貼るトークン用
 *       windmill   secret つき。client credentials（M2M）。scope `crawl`（どの route も通る）
 *       ai         secret つき。client credentials。scope `crawl.start` だけ（始める・読む）・token の期限 10 分。
 *                  AI の担当がクロールを始める CLI 用（CAPTURE-450）
 *
 * **作らない物**（共通の DevOps が作る。無ければ止まり、頼む 1 行を出す）: プール `shared-dev`・群 `acme`・
 * 人の利用者 `$(whoami)` とそのパスワード。人の利用者は `sub` を読むだけ。
 *
 * 書く物:
 *
 *   - `.env.local` に `CAPTURE_LEDGER_OIDC_ISSUER` と `CAPTURE_LEDGER_OIDC_CLIENT_IDS`（API が読む）
 *   - `.dev/idp.env`（引き渡しファイル）に、client の ID・Windmill の secret・人の利用者の名と `sub`。
 *     **人のパスワードは書かない**（置き場は共有の秘密の file。`idp.ts` の `passwordFileOf`）
 *   - `.dev/idp-ai.env`（AI の担当の引き渡しファイル）に、ai の client の ID と secret だけ
 *
 * プールは共有の IdP が保存の形で持つので、dev の作り直しでは替わらない（前は compose の Floci がメモリに持ち、
 * `stack:up` のたびに消えていた）。
 */
import { userInfo } from "node:os";

import { guardEnv, upsertEnvLocal } from "./env.js";
import {
  AI_CLIENT,
  CLIENT_NAME_PREFIX,
  CRAWL_SCOPE,
  CognitoError,
  DECK_CLIENT,
  DEV_ORGANIZATION,
  IDP_CONTAINER_ENDPOINT,
  IDP_ENDPOINT,
  IDP_AI_HANDOFF,
  IDP_HANDOFF,
  RESOURCE_SERVER,
  START_SCOPE,
  TOKEN_PATH,
  WORKBENCH_CLIENT,
  cognito,
  findPool,
  listAll,
  requireGroup,
  subOf,
  syncClient,
  writeHandoff,
  type AppClient,
} from "./idp.js";

guardEnv();

interface ClientSummary {
  ClientId: string;
  ClientName: string;
}
type Client = AppClient;

/** resource server の scope。`CRAWL_SCOPE`・`START_SCOPE` の、頭の `capture-ledger/` を除いた所。 */
const SCOPES = [
  { ScopeName: "crawl", ScopeDescription: "クロールを始め、段を報告する（どの route も通る）" },
  { ScopeName: "crawl.start", ScopeDescription: "クロールを始め、読む（AI の担当）" },
];

/**
 * resource server を用意する。在って scope が足りなければ足す（作り直さずに、前の bootstrap のプールを揃える）。
 * UpdateResourceServer は scope の並びを丸ごと置き換えるので、在る scope に足りない物を足した並びを渡す
 * （手で足した scope を消さない）。
 */
const ensureResourceServer = async (pool: string) => {
  let have: { ScopeName: string; ScopeDescription?: string }[];
  try {
    const { ResourceServer } = await cognito<{
      ResourceServer: { Scopes?: { ScopeName: string; ScopeDescription?: string }[] };
    }>("DescribeResourceServer", { UserPoolId: pool, Identifier: RESOURCE_SERVER });
    have = ResourceServer.Scopes ?? [];
  } catch (err) {
    if (!(err instanceof CognitoError) || err.type !== "ResourceNotFoundException") throw err;
    await cognito("CreateResourceServer", {
      UserPoolId: pool,
      Identifier: RESOURCE_SERVER,
      Name: RESOURCE_SERVER,
      Scopes: SCOPES,
    });
    return;
  }
  const names = new Set(have.map((scope) => scope.ScopeName));
  const missing = SCOPES.filter((scope) => !names.has(scope.ScopeName));
  if (missing.length === 0) return;
  await cognito("UpdateResourceServer", {
    UserPoolId: pool,
    Identifier: RESOURCE_SERVER,
    Name: RESOURCE_SERVER,
    Scopes: [...have, ...missing],
  });
};

/**
 * app client を名で探し、無ければ作る。名は頭に `CLIENT_NAME_PREFIX` を付けて探す・作る（ほかの製品の client を
 * 取り違えない）。同じ名が 2 つ在れば止まる（どちらを使うか決められない）。
 */
const ensureClient = async (pool: string, role: string, settings: object): Promise<Client> => {
  const name = `${CLIENT_NAME_PREFIX}${role}`;
  const clients = await listAll<ClientSummary>(
    "ListUserPoolClients",
    { UserPoolId: pool },
    "UserPoolClients",
  );
  const same = clients.filter((client) => client.ClientName === name);
  if (same.length > 1) {
    throw new Error(
      `共有のプールに app client ${name} が ${String(same.length)} つある（1 つのはず）`,
    );
  }
  const found = same[0];
  if (found !== undefined) {
    const { UserPoolClient } = await cognito<{ UserPoolClient: Client }>("DescribeUserPoolClient", {
      UserPoolId: pool,
      ClientId: found.ClientId,
    });
    return UserPoolClient;
  }
  const { UserPoolClient } = await cognito<{ UserPoolClient: Client }>("CreateUserPoolClient", {
    UserPoolId: pool,
    ClientName: name,
    ...settings,
  });
  return UserPoolClient;
};

const main = async () => {
  const pool = await findPool();
  await ensureResourceServer(pool);
  // 在る client にも設定を合わせる (前の bootstrap が作った client に、サインアウトの後の戻り先を足す —— t-6nje)
  const workbench = await syncClient(
    pool,
    await ensureClient(pool, "workbench", WORKBENCH_CLIENT),
    WORKBENCH_CLIENT,
  );
  const deck = await syncClient(pool, await ensureClient(pool, "deck", DECK_CLIENT), DECK_CLIENT);
  const cli = await ensureClient(pool, "cli", {
    ExplicitAuthFlows: ["ALLOW_USER_PASSWORD_AUTH", "ALLOW_REFRESH_TOKEN_AUTH"],
  });
  const windmill = await ensureClient(pool, "windmill", {
    GenerateSecret: true,
    AllowedOAuthFlows: ["client_credentials"],
    AllowedOAuthScopes: [CRAWL_SCOPE],
    AllowedOAuthFlowsUserPoolClient: true,
  });
  if (windmill.ClientSecret === undefined) throw new Error("windmill の client に secret が無い");
  const ai = await syncClient(pool, await ensureClient(pool, "ai", AI_CLIENT), AI_CLIENT);
  if (ai.ClientSecret === undefined) throw new Error("ai の client に secret が無い");
  // 人の利用者は読むだけ（作るのも、群に入れるのも、パスワードを置くのも共通の DevOps）
  const user = userInfo().username;
  const sub = await subOf(pool, user);
  await requireGroup(pool, user, DEV_ORGANIZATION);

  const issuer = `${IDP_ENDPOINT}/${pool}`;
  // `名前=ID`。API は名前を、その client から来たクロールの行に残す (src/config/identity.ts の clientsFromList)
  const clientIds = [
    `workbench=${workbench.ClientId}`,
    `deck=${deck.ClientId}`,
    `cli=${cli.ClientId}`,
    `windmill=${windmill.ClientId}`,
    `ai=${ai.ClientId}`,
  ];
  const env = upsertEnvLocal({
    CAPTURE_LEDGER_OIDC_ISSUER: issuer,
    CAPTURE_LEDGER_OIDC_CLIENT_IDS: clientIds.join(","),
  });
  const handoff = writeHandoff({
    IDP_ISSUER: issuer,
    IDP_TOKEN_ENDPOINT: `${IDP_ENDPOINT}${TOKEN_PATH}`,
    IDP_CONTAINER_TOKEN_ENDPOINT: `${IDP_CONTAINER_ENDPOINT}${TOKEN_PATH}`,
    IDP_WORKBENCH_CLIENT_ID: workbench.ClientId,
    IDP_DECK_CLIENT_ID: deck.ClientId,
    IDP_CLI_CLIENT_ID: cli.ClientId,
    IDP_WINDMILL_CLIENT_ID: windmill.ClientId,
    IDP_WINDMILL_CLIENT_SECRET: windmill.ClientSecret,
    IDP_WINDMILL_SCOPE: CRAWL_SCOPE,
    // AI の担当の client の ID (許可を付ける idp:grant が読む)。secret は別のファイルに置く
    IDP_AI_CLIENT_ID: ai.ClientId,
    IDP_ORGANIZATION: DEV_ORGANIZATION,
    IDP_USER: user,
    IDP_USER_SUB: sub,
  });
  // AI の担当の引き渡し。クロールを始める CLI が読む。人のパスワードと Windmill の secret は入れない
  const aiHandoff = writeHandoff(
    {
      IDP_TOKEN_ENDPOINT: `${IDP_ENDPOINT}${TOKEN_PATH}`,
      IDP_AI_CLIENT_ID: ai.ClientId,
      IDP_AI_CLIENT_SECRET: ai.ClientSecret,
      IDP_AI_SCOPE: START_SCOPE,
    },
    IDP_AI_HANDOFF,
  );

  process.stdout.write(
    `プール ${pool}（iss ${issuer}）\n` +
      `  client: workbench ${workbench.ClientId} / deck ${deck.ClientId} / cli ${cli.ClientId} / windmill ${windmill.ClientId} / ai ${ai.ClientId}\n` +
      `  利用者 ${user}（群 ${DEV_ORGANIZATION}・sub ${sub}）\n` +
      `${env.path} に CAPTURE_LEDGER_OIDC_ISSUER・CAPTURE_LEDGER_OIDC_CLIENT_IDS を書いた\n` +
      `${handoff} に client の ID と secret を書いた（${IDP_HANDOFF}。値は印字しない。人のパスワードは書かない）\n` +
      `${aiHandoff} に ai の client の secret を書いた（${IDP_AI_HANDOFF}。値は印字しない）\n`,
  );
};

main().catch((err: unknown) => {
  process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
