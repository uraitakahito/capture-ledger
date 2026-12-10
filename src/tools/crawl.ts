#!/usr/bin/env node
/**
 * AI の担当がクロールを始める・様子を見る CLI (CAPTURE-450)。AI の担当の app client (`ai`。scope `crawl.start`) で
 * token を取り、capture-ledger を叩く。**止める命令は無い** —— `ai` の scope は始める・読むだけ。
 *
 *   pnpm run crawl start https://site.test/            # 始めて、クロールの id を出す
 *   pnpm run crawl start https://site.test/ --depth 0 --wait
 *   pnpm run crawl show <crawlId>
 *
 * client の ID と secret は `.dev/idp-ai.env` (`idp:bootstrap` が書く) から読む。**secret と token は出さない** ——
 * 打つ人 (AI の担当) は file を開かずに、この命令だけを使う。セッションの名前は `--session-name`・
 * `CAPTURE_LEDGER_SESSION_NAME`・castlist の順に決め、見出し `X-Capture-ledger-Session-Name` で申告する
 * (`crawl-cli.ts` の `sessionNameFrom`)。古い旗 `--actor` と `CAPTURE_LEDGER_ACTOR` も v0.127.0 まで読み (警告を出す)、
 * 古い見出し `X-Capture-ledger-Actor` も同じ値で送る (v0.126.0 より前の capture-ledger が読む)。
 */
import { randomUUID } from "node:crypto";

import { Command, InvalidArgumentError, Option } from "commander";

import {
  aiClientOf,
  castlistQueryOf,
  heldTokenOf,
  isLang,
  langHeader,
  oldNameWarnings,
  refusalText,
  sessionNameFrom,
  sessionNameFromCastlist,
  startBody,
  summaryOf,
  tokenRequest,
  tokenStillGood,
  unreachableText,
  type AiClient,
  type HeldToken,
} from "./crawl-cli.js";
import { LOCALES } from "../i18n/messages.js";
import { guardEnv, optional } from "./env.js";
import { IDP_AI_HANDOFF, readEnvFile } from "./idp.js";
import { ROOT } from "./root.js";
import { resolve } from "node:path";

guardEnv();

const API = `http://127.0.0.1:${optional("CAPTURE_LEDGER_API_PORT", "7070")}`;
/** 終わりを待つ間の、引き直しの間 (ms)。 */
const POLL_MS = 5_000;

class Refused extends Error {}

/** fetch して、繋がらなければ、どこに届かないかを言う断りにする (素の `fetch failed` を出さない)。 */
const reach = async (where: "idp" | "api", url: string, init?: RequestInit) => {
  try {
    return await fetch(url, init);
  } catch {
    throw new Refused(unreachableText(where, url));
  }
};

const clientOrFail = (): AiClient => {
  const client = aiClientOf(readEnvFile(resolve(ROOT, IDP_AI_HANDOFF)));
  if ("error" in client) throw new Refused(client.error);
  return client;
};

/** token を 1 本取り、期限まで使い回す。 */
const tokens = (client: AiClient) => {
  let held: HeldToken | undefined;
  return async (): Promise<string> => {
    if (tokenStillGood(held, Date.now())) return held.value;
    const { headers, body } = tokenRequest(client);
    const res = await reach("idp", client.tokenEndpoint, { method: "POST", headers, body });
    const answer = heldTokenOf(res.status, await res.json().catch(() => ({})), Date.now());
    if ("error" in answer) throw new Refused(answer.error);
    held = answer;
    return answer.value;
  };
};

/** castlist に、この session のセッションの名前を訊く。届かなければ undefined (申告なし)。 */
const lookUpSessionName = async (): Promise<string | undefined> => {
  const url = castlistQueryOf(
    optional("CAPTURE_LEDGER_CASTLIST_URL", ""),
    process.env["CLAUDE_CODE_SESSION_ID"],
  );
  if (url === undefined) return undefined;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(3_000) });
    return res.ok ? sessionNameFromCastlist(await res.json()) : undefined;
  } catch {
    return undefined;
  }
};

const call = async (
  token: () => Promise<string>,
  method: string,
  path: string,
  init: { headers?: Record<string, string>; body?: unknown } = {},
) => {
  const res = await reach("api", `${API}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${await token()}`,
      ...(init.body !== undefined && { "content-type": "application/json" }),
      ...init.headers,
    },
    ...(init.body !== undefined && { body: JSON.stringify(init.body) }),
  });
  const body: unknown = await res.json().catch(() => ({}));
  if (!res.ok) throw new Refused(refusalText(res.status, body, method === "GET"));
  return body as Record<string, unknown>;
};

/**
 * 1 本を読む。`lang` を渡せば、capture-ledger が自分で書く文 (失敗の `error`) をその言語で受ける
 * (`Accept-Language`)。渡さなければ capture-ledger の既定 (英語)。
 */
const show = async (token: () => Promise<string>, crawlId: string, lang?: string) =>
  summaryOf(
    await call(token, "GET", `/api/crawls/${encodeURIComponent(crawlId)}`, {
      headers: langHeader(lang),
    }),
  );

const waitFor = async (
  token: () => Promise<string>,
  crawlId: string,
  timeoutS: number,
  lang?: string,
) => {
  const until = Date.now() + timeoutS * 1000;
  for (;;) {
    const one = await show(token, crawlId, lang);
    if (one.state !== "running") return one;
    if (Date.now() > until)
      throw new Refused(`${String(timeoutS)} 秒待っても終わらない (crawl ${crawlId})`);
    await new Promise((done) => setTimeout(done, POLL_MS));
  }
};

const langOf = (value: string) => {
  if (!isLang(value)) throw new InvalidArgumentError(LOCALES.join(" か "));
  return value;
};

const LANG_OPTION = [
  "--lang <lang>",
  `失敗の文 (error) を受ける言語 (${LOCALES.join("・")})。付けなければ capture-ledger の既定 (英語)`,
  langOf,
] as const;

const depthOf = (value: string) => {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0) throw new InvalidArgumentError("0 以上の整数");
  return n;
};

const program = new Command()
  .name("capture-ledger crawl")
  .description("AI の担当の app client でクロールを始める・様子を見る");

program
  .command("start")
  .description("クロールを始める")
  .argument("<url...>", "起点の URL")
  .option("--depth <n>", "リンクを辿る深さ (0 はそのページだけ)", depthOf)
  .option(
    "--session-name <name>",
    "申告するセッションの名前 (既定は CAPTURE_LEDGER_SESSION_NAME か castlist)",
  )
  // 古い名前。v0.127.0 で消す (CAPTURE-525)。help には出さない
  .addOption(new Option("--actor <name>").hideHelp())
  .option("--wait", "終わるまで待って、結果を出す")
  .option("--timeout <s>", "--wait の上限 (秒)", depthOf, 1800)
  .option(...LANG_OPTION)
  .action(
    async (
      urls: string[],
      opts: {
        depth?: number;
        sessionName?: string;
        actor?: string;
        wait?: boolean;
        timeout: number;
        lang?: string;
      },
    ) => {
      // 待たない時は結果 (error) を出さないので、言語は効かない。黙って捨てずに断る
      if (opts.lang !== undefined && !opts.wait)
        throw new Refused("--lang は --wait と一緒に使う (待たない時は、結果を出さない)");
      const token = tokens(clientOrFail());
      // castlist は、旗と環境変数で決まらない時だけ訊く (遅い・届かない時に待たない。要らない時に session の ID を送らない)
      const oldEnv = optional("CAPTURE_LEDGER_ACTOR", "");
      for (const warning of oldNameWarnings(opts.actor, oldEnv))
        process.stderr.write(`${warning}\n`);
      const sessionName =
        sessionNameFrom(
          opts.sessionName,
          opts.actor,
          optional("CAPTURE_LEDGER_SESSION_NAME", ""),
          oldEnv,
        ) ?? sessionNameFrom(await lookUpSessionName());
      const answer = await call(token, "POST", "/api/crawls", {
        headers: {
          "idempotency-key": randomUUID(),
          // 古い見出しも同じ値で送る (v0.126.0 より前の capture-ledger が読む。v0.127.0 で消す)
          ...(sessionName !== undefined && {
            "x-capture-ledger-session-name": sessionName,
            "x-capture-ledger-actor": sessionName,
          }),
        },
        body: startBody(urls, opts.depth),
      });
      const crawlId = String(answer["crawlId"]);
      // 知らせの行は stderr に (--wait の JSON を jq に渡せるように)。待たない時は、id だけを stdout に
      process.stderr.write(
        `始めた: ${crawlId}${sessionName === undefined ? "（申告なし）" : `（セッション名 ${sessionName}）`}\n`,
      );
      if (!opts.wait) process.stdout.write(`${crawlId}\n`);
      if (opts.wait)
        process.stdout.write(
          `${JSON.stringify(await waitFor(token, crawlId, opts.timeout, opts.lang), null, 2)}\n`,
        );
    },
  );

program
  .command("show")
  .description("クロール 1 本の様子")
  .argument("<crawlId>")
  .option(...LANG_OPTION)
  .action(async (crawlId: string, opts: { lang?: string }) => {
    process.stdout.write(
      `${JSON.stringify(await show(tokens(clientOrFail()), crawlId, opts.lang), null, 2)}\n`,
    );
  });

program.parseAsync(process.argv).catch((err: unknown) => {
  // 断りの文は自前の物だけを出す。予期しない誤りは種類と文だけ (要求の見出しや token は誤りに載らない)
  process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
