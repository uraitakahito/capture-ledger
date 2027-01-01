/**
 * 手元の Cognito の代役（Floci）と話す道具の共通部分。**本番には無い。**
 *
 * ## なぜ Floci か
 *
 * 本番の IdP は Amazon Cognito。capture-ledger はトークンを Cognito の形で確かめる
 * (`src/api/identity.ts`: 署名・`iss`・`exp`・`token_use`・`client_id`)。手元でも同じ形の
 * トークンを出す物が要るので、Cognito を真似る Floci を使う (CAPTURE-185)。プールや利用者を作るのは
 * Cognito の管理の API で、本番では AWS の側で作る。
 *
 * ## 共有の IdP（CAPTURE-618）
 *
 * Floci は capture-ledger の compose に置かない。共有の環境の container `idp.box`（持ち主は engineering、
 * 手は共通の DevOps）が、保存の形（persistent）で 1 つのプール `shared-dev` を持つ。authzdesk・glossary-server も
 * 同じプールで人を名乗らせるので、人の `sub` は製品の間で同じ。**この repo の道具が作るのは、自分の物だけ**:
 * resource server `capture-ledger` と、名が `capture-ledger-` で始まる app client。プール・人・群・試験の利用者は
 * 共通の DevOps が作り、道具は読むだけ（無ければ止まり、頼む 1 行を出す）。取り決めと DevOps の手は docs の
 * 「共有の IdP」のページ。
 *
 * ## SDK を使わない
 *
 * 呼ぶのは Cognito の JSON の API の数個だけで、相手は手元の Floci だけ。Floci は既定で
 * 署名を確かめないので、`x-amz-target` と JSON で足りる。AWS の SDK（依存が数十）を
 * 道具のためだけに入れない。署名の見出しは形だけ付ける（`test` は Floci の既定の鍵）。
 *
 * ## 届く範囲
 *
 * Floci の管理の API は、既定の鍵 `test`/`test` を条件なしに通す（2026-11-11 に Floci 2.4.0 の
 * ソースで確かめた）。container の default の network と host の loopback から届く物は、誰でも利用者や
 * トークンを作れる。開発用の手元の心配として受け入れた（CAPTURE-185 の段 0）。ホストへは `127.0.0.1` にだけ出す。
 * 上の取り決めは API が守る物でなく、道具と人が守る物。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, resolve } from "node:path";

import { optional } from "./env.js";
import { START_SCOPE } from "../api/scope.js";
import { ROOT } from "./root.js";

/** ホストから共有の IdP に届く先。`idp.box` の `127.0.0.1:8814` → 中の 4566。 */
export const IDP_ENDPOINT = optional("CAPTURE_LEDGER_IDP_ENDPOINT", "http://127.0.0.1:8814");

/**
 * コンテナ（Windmill の flow）から共有の IdP に届く先。container の名 `idp.box`（DNS の domain `box`）と、中の 4566。
 * **トークンの `iss` はこちらにならない** —— Floci は `FLOCI_BASE_URL` から `iss` を作るので、どこから取っても
 * `http://127.0.0.1:8814/<プール>` のまま（CAPTURE-618 の段 0 で、使い捨ての container から名で取って確かめた）。
 */
export const IDP_CONTAINER_ENDPOINT = optional(
  "CAPTURE_LEDGER_IDP_CONTAINER_ENDPOINT",
  "http://idp.box:4566",
);

/**
 * Floci が答えるか。起きていれば、ready の前でも 200 を返す（Floci 2.4.0 の `EmulatorInfoController`）。共有の
 * IdP は起きてから ready まで 1 秒ほど（CAPTURE-618 の段 0 で測った）で、道具は答えた後に管理の API を呼ぶだけなので、
 * 答えるかだけを見る。
 */
export const IDP_READY_URL = `${IDP_ENDPOINT}/_floci/init`;

/** 共有のプールの名。全ての製品で 1 つ。作るのは共通の DevOps（この道具は探すだけ）。 */
export const IDP_POOL_NAME = optional("CAPTURE_LEDGER_IDP_POOL", "shared-dev");

/**
 * この repo の app client の名の頭。共有のプールでは、ほかの製品も client を作るので、名で探す時に取り違えない
 * ように頭を付ける（`capture-ledger-workbench` など）。`.env.local` の `CAPTURE_LEDGER_OIDC_CLIENT_IDS` に書く
 * 名（`workbench=…`。クロールの行に残る名）は、頭を付けない短い名のまま。
 */
export const CLIENT_NAME_PREFIX = "capture-ledger-";

/** `idp:grant` が、プールに在れば既定で許可を付ける試験の利用者（capture-scheduler の e2e の主体）。 */
export const E2E_USER = "capture-scheduler-e2e";

/**
 * `idp:token` がパスワードを置き直してよい試験の利用者（CAPTURE-618。作るのは共通の DevOps）。名の頭で広く決めず、
 * 一覧で決める —— 共有のプールには、ほかの製品の試験の利用者も居るので、その人たちのパスワードを置き直さない。
 * ほかの製品が capture-ledger の `idp:token` を使う時に足す。
 */
export const TEST_USERS: readonly string[] = [E2E_USER, "capture-scheduler-exemptions-check"];

/**
 * `idp:token` が、利用者のパスワードをどこから得るか。人の利用者は共有の秘密の file から読む（置き直さない）、
 * 試験の利用者は置き直す、ほかは断る。
 */
export const passwordSource = (
  user: string,
  humanUser: string | undefined,
): "file" | "reset" | "refuse" => {
  if (user === humanUser) return "file";
  if (TEST_USERS.includes(user)) return "reset";
  return "refuse";
};

/** この repo の app client の、共有のプールの中の名（`CLIENT_NAME_PREFIX` を付ける）。 */
export const clientNameOf = (role: string): string => `${CLIENT_NAME_PREFIX}${role}`;

/**
 * 一覧から、名が `name` の app client を 1 つ選ぶ。無ければ undefined、同じ名が 2 つ以上なら止まる（どちらを使うか
 * 決められない）。ほかの製品の client（頭の違う名）は選ばない。
 */
export const pickClient = <C extends { ClientName: string }>(
  clients: C[],
  name: string,
): C | undefined => {
  const same = clients.filter((client) => client.ClientName === name);
  if (same.length > 1) {
    throw new Error(
      `共有のプールに app client ${name} が ${String(same.length)} つある（1 つのはず）`,
    );
  }
  return same[0];
};

/**
 * 人の利用者のパスワードの file（共有の秘密の置き場。共通の DevOps が書く。folder は 700・file は 600）。
 * `idp:token` が人のトークンを取る時にだけ読む。**終わりの改行は落として読む**（`readPasswordFile`）。
 */
export const passwordFileOf = (user: string): string =>
  optional(
    "CAPTURE_LEDGER_IDP_PASSWORD_FILE",
    resolve(homedir(), ".config", "idp", `${user}.password`),
  );

/** パスワードの file を読む。終わりの改行（1 つか、CRLF）を落とす。無ければ undefined。 */
export const readPasswordFile = (path: string): string | undefined => {
  if (!existsSync(path)) return undefined;
  return readFileSync(path, "utf8").replace(/\r?\n$/, "");
};

/** 共通の DevOps に頼む 1 行（道具が、共有の物が無くて止まる時に添える）。 */
export const ASK_DEVOPS =
  "共有の IdP（idp.box）の物は共通の DevOps が作る。roster ask devops で頼む（docs の「共有の IdP」のページ）";

/** token endpoint の path。本物の Cognito は `https://<ドメイン>/oauth2/token`。 */
export const TOKEN_PATH = "/cognito-idp/oauth2/token";

/**
 * 引き渡しファイル。**この repo の道具が書き、隣の repo（capture-scheduler）が読みに来る。**
 * capture-scheduler の windmill:capture-ledger-token (scripts の capture-ledger-token.ts) が同じ綴りで読む。
 */
export const IDP_HANDOFF = ".dev/idp.env";

/** 群の名前が組織の名前（`cognito:groups`）。手元の既定の組織。 */
export const DEV_ORGANIZATION = "acme";

/**
 * resource server と scope (CAPTURE-450)。綴りは API の門 (`src/api/scope.ts`) の 1 か所が持つ。
 * Windmill の flow は `CRAWL_SCOPE`、AI の担当の app client は `START_SCOPE` でトークンを取る。
 */
export { CRAWL_SCOPE, RESOURCE_SERVER, START_SCOPE } from "../api/scope.js";

/**
 * AI の担当の引き渡しファイル (CAPTURE-450)。AI の担当の app client の ID と secret だけを置く ——
 * `.dev/idp.env` (人のパスワードと Windmill の secret) とは分け、クロールを始める CLI はこちらだけを読む。
 */
export const IDP_AI_HANDOFF = ".dev/idp-ai.env";

/** Cognito の JSON の API の失敗。`__type` を名前に持つ。 */
export class CognitoError extends Error {
  constructor(
    readonly type: string,
    message: string,
  ) {
    super(`${type}: ${message}`);
  }
}

/** Cognito の管理の API を 1 回呼ぶ。 */
export const cognito = async <T>(action: string, body: object): Promise<T> => {
  let res: Response;
  try {
    res = await fetch(`${IDP_ENDPOINT}/`, {
      method: "POST",
      headers: {
        "x-amz-target": `AWSCognitoIdentityProviderService.${action}`,
        "content-type": "application/x-amz-json-1.1",
        authorization:
          "AWS4-HMAC-SHA256 Credential=test/20260101/us-east-1/cognito-idp/aws4_request, SignedHeaders=host, Signature=0",
      },
      body: JSON.stringify(body),
    });
  } catch (err) {
    throw new Error(
      `${IDP_ENDPOINT} に届かない (${err instanceof Error ? err.message : String(err)})。` +
        `共有の IdP（idp.box）は起きているか? 起こすのは共通の DevOps（${ASK_DEVOPS}）`,
      { cause: err },
    );
  }
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const text = (value: unknown) => (typeof value === "string" ? value : "");
    throw new CognitoError(
      text(json["__type"]) || String(res.status),
      text(json["message"]) || text(json["Message"]),
    );
  }
  return json as T;
};

/** app client。`ClientSecret` は secret つきの client だけが持つ。 */
export interface AppClient {
  ClientId: string;
  ClientName: string;
  ClientSecret?: string;
}

/** workbench の戻り先。capture-workbench の既定の 7080 と `/callback`。 */
export const WORKBENCH_CALLBACK = "http://127.0.0.1:7080/callback";

/**
 * workbench のサインアウトの後の戻り先 (t-6nje)。workbench は「サインアウト」で IdP の logout のエンドポイント
 * (`…/logout?client_id=…&logout_uri=…`) へ回し、IdP は自分のサインイン (cookie) を消して、ここへ戻す ——
 * `/login` がいつものサインインを 1 から始めるので、人はサインインのフォームに着く。**IdP は、登録した物と
 * 1 字でも違う戻り先を断る** (query を足しても 400。Floci 2.4.0 で実測) ので、workbench が作る値と揃える。
 */
export const WORKBENCH_SIGNED_OUT = "http://127.0.0.1:7080/login";

/**
 * workbench の app client の設定。public (secret を持たない)・authorization code と PKCE。
 * 本番の Cognito の app client にも、同じ戻り先 (`CallbackURLs`) とサインアウトの後の戻り先 (`LogoutURLs`) を登録する。
 */
export const WORKBENCH_CLIENT = {
  AllowedOAuthFlows: ["code"],
  AllowedOAuthScopes: ["openid"],
  AllowedOAuthFlowsUserPoolClient: true,
  CallbackURLs: [WORKBENCH_CALLBACK],
  LogoutURLs: [WORKBENCH_SIGNED_OUT],
  ExplicitAuthFlows: ["ALLOW_REFRESH_TOKEN_AUTH"],
};

/** capture-deck の戻り先。capture-deck の既定の 7090 と `/callback`。 */
export const DECK_CALLBACK = "http://127.0.0.1:7090/callback";

/** capture-deck のサインアウトの後の戻り先。workbench の `WORKBENCH_SIGNED_OUT` と同じ決まり (1 字でも違えば IdP が断る)。 */
export const DECK_SIGNED_OUT = "http://127.0.0.1:7090/login";

/**
 * capture-deck (もう 1 つの画面。7090) の app client の設定 (CAPTURE-607)。workbench の client と同じ形
 * (public・authorization code と PKCE) で、戻り先だけが違う。**workbench の client の戻り先に足さず、別の client に
 * する** —— 同じ client だと、クロールの行に残る名前 (`crawls.requested_client`) で、どちらの画面から始めたかを
 * 見分けられない。
 */
export const DECK_CLIENT = {
  AllowedOAuthFlows: ["code"],
  AllowedOAuthScopes: ["openid"],
  AllowedOAuthFlowsUserPoolClient: true,
  CallbackURLs: [DECK_CALLBACK],
  LogoutURLs: [DECK_SIGNED_OUT],
  ExplicitAuthFlows: ["ALLOW_REFRESH_TOKEN_AUTH"],
};

/**
 * AI の担当の app client の設定 (CAPTURE-450)。狭い scope だけを許し、token の期限を短くする —— 出た token は
 * 期限まで止められないので (Cognito の決まり)、漏れた時の害を期限で小さくする。
 */
export const AI_CLIENT = {
  GenerateSecret: true,
  AllowedOAuthFlows: ["client_credentials"],
  AllowedOAuthScopes: [START_SCOPE],
  AllowedOAuthFlowsUserPoolClient: true,
  AccessTokenValidity: 10,
  TokenValidityUnits: { AccessToken: "minutes" },
};

/**
 * 在る値が、設定に書いた値に合うか。配列は並びごと (無い欄は空の配列と同じ)、入れ子は**設定に書いた欄だけ**
 * (`TokenValidityUnits` は、書いていない単位を IdP が既定で埋める)、ほかは同じ値か。
 */
const settled = (have: unknown, want: unknown): boolean => {
  if (Array.isArray(want)) return JSON.stringify(have ?? []) === JSON.stringify(want);
  if (typeof want === "object" && want !== null) {
    const held = typeof have === "object" && have !== null ? (have as Record<string, unknown>) : {};
    return Object.entries(want).every(([name, value]) => settled(held[name], value));
  }
  return have === want;
};

/**
 * 在る client の設定が `settings` と違えば、直す (同じなら何も呼ばない —— `dev:up` のたびに書き直さない)。
 * 比べるのは `settings` に書いた欄だけ。UpdateUserPoolClient は渡さない欄を既定に戻すので、`settings` を
 * みな渡す。作る時だけの欄 (`GenerateSecret`) は比べず、渡さない —— 在る client の secret は作り直さない。
 * client の ID は変わらず、出ているトークンと IdP のサインインもそのまま (Floci 2.4.0 で実測)。
 */
export const syncClient = async <C extends AppClient>(
  pool: string,
  client: C,
  settings: Record<string, unknown>,
): Promise<C> => {
  const rest = Object.fromEntries(
    Object.entries(settings).filter(([name]) => name !== "GenerateSecret"),
  );
  if (settled(client, rest)) return client;
  const { UserPoolClient } = await cognito<{ UserPoolClient: C }>("UpdateUserPoolClient", {
    UserPoolId: pool,
    ClientId: client.ClientId,
    ClientName: client.ClientName,
    ...rest,
  });
  return { ...UserPoolClient, ClientSecret: UserPoolClient.ClientSecret ?? client.ClientSecret };
};

/**
 * 名の一覧を、`NextToken` を終わりまで追って集める（ListUserPools・ListUserPoolClients）。共有のプールでは
 * client が増え、共有の IdP にはプールが増えうるので、1 ページ（60 件）で止めない。
 */
export const listAll = async <T>(
  action: string,
  body: Record<string, unknown>,
  key: string,
  pageSize: "MaxResults" | "Limit" = "MaxResults",
): Promise<T[]> => {
  const all: T[] = [];
  let next: string | undefined;
  do {
    const page = await cognito<Record<string, unknown>>(action, {
      ...body,
      [pageSize]: 60,
      ...(next === undefined ? {} : { NextToken: next }),
    });
    all.push(...((page[key] as T[] | undefined) ?? []));
    next =
      typeof page["NextToken"] === "string" && page["NextToken"] !== ""
        ? page["NextToken"]
        : undefined;
  } while (next !== undefined);
  return all;
};

/** 共有のプールの ID を名で探す。無ければ止まる（作らない）。 */
export const findPool = async (): Promise<string> => {
  const pools = await listAll<{ Id: string; Name: string }>("ListUserPools", {}, "UserPools");
  const found = pools.filter((pool) => pool.Name === IDP_POOL_NAME);
  if (found.length === 1 && found[0] !== undefined) return found[0].Id;
  throw new Error(
    found.length === 0
      ? `共有の IdP（${IDP_ENDPOINT}）にプール ${IDP_POOL_NAME} が無い。${ASK_DEVOPS}`
      : `共有の IdP に、名が ${IDP_POOL_NAME} のプールが ${String(found.length)} つある（1 つのはず）。${ASK_DEVOPS}`,
  );
};

/** 利用者の `sub` を引く。居なければ止まる（作らない）。 */
export const subOf = async (pool: string, user: string): Promise<string> => {
  let attributes: { Name: string; Value: string }[];
  try {
    ({ UserAttributes: attributes } = await cognito<{
      UserAttributes: { Name: string; Value: string }[];
    }>("AdminGetUser", { UserPoolId: pool, Username: user }));
  } catch (err) {
    if (err instanceof CognitoError && err.type === "UserNotFoundException") {
      throw new Error(`共有のプールに利用者 ${user} が居ない。${ASK_DEVOPS}`, { cause: err });
    }
    throw err;
  }
  const sub = attributes.find((attr) => attr.Name === "sub")?.Value;
  if (sub === undefined) throw new Error(`利用者 ${user} の sub が読めない`);
  return sub;
};

/**
 * 利用者が群に居るかを見る。居なければ止まる（群に入れるのは共通の DevOps）。群は `AdminGetUser` に載らないので、
 * `AdminListGroupsForUser` で見る。
 */
export const requireGroup = async (pool: string, user: string, group: string): Promise<void> => {
  const groups = await listAll<{ GroupName: string }>(
    "AdminListGroupsForUser",
    { UserPoolId: pool, Username: user },
    "Groups",
    "Limit",
  );
  if (!groups.some((found) => found.GroupName === group)) {
    throw new Error(`利用者 ${user} が群 ${group} に居ない。${ASK_DEVOPS}`);
  }
};

/**
 * capture-workbench（7080）のセッションの file。`dev:up` が `WORKBENCH_SESSION_FILE` で渡し、workbench が書く
 * （CAPTURE-604）。cookie の値と token が入るので、引き渡しファイルと同じく開かない。
 */
export const WORKBENCH_SESSIONS = ".dev/workbench-sessions.env";

/**
 * capture-deck（7090）のセッションの file。`dev:up` が `DECK_SESSION_FILE` で渡し、capture-deck が書く（CAPTURE-607）。
 * workbench の物と同じく、cookie の値と token が入るので、開かない。
 */
export const DECK_SESSIONS = ".dev/deck-sessions.env";

/** `名前=値` の行のファイルを読む。無ければ空。 */
export const readEnvFile = (path: string): Record<string, string> => {
  if (!existsSync(path)) return {};
  const values: Record<string, string> = {};
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const at = line.indexOf("=");
    if (line.startsWith("#") || at <= 0) continue;
    values[line.slice(0, at)] = line.slice(at + 1);
  }
  return values;
};

/** 引き渡しファイルを読む。`root` は capture-ledger の根（既定はこの repo）。 */
export const readHandoff = (root: string = ROOT) => readEnvFile(resolve(root, IDP_HANDOFF));

/** 引き渡しファイルを書く（全部を置き換える）。値は印字しない —— secret が混じる。 */
export const writeHandoff = (values: Record<string, string>, file: string = IDP_HANDOFF) => {
  const path = resolve(ROOT, file);
  mkdirSync(dirname(path), { recursive: true });
  const header =
    "# capture-ledger の pnpm run idp:bootstrap が書くファイル。**手で書かない**。\n" +
    "# 手元の Floci（Cognito の代役）のプール・client・利用者。secret とパスワードが入る。\n";
  const body = Object.entries(values)
    .map(([name, value]) => {
      if (/[\r\n]/.test(value)) throw new Error(`${name} の値に改行が入っている`);
      return `${name}=${value}`;
    })
    .join("\n");
  writeFileSync(path, `${header}${body}\n`, { mode: 0o600 });
  return path;
};
