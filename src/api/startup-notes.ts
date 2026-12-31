/**
 * API が起動したときに言うこと。**設定が足りなければ、ここで名指しする。**
 *
 * クロールには、この repo の `.env` に 4 行が要る (capture-scheduler の `windmill:bootstrap` が
 * 出す)。そのうち `CAPTURE_LEDGER_API_HOST=0.0.0.0` と `CAPTURE_LEDGER_OIDC_ISSUER` が欠けても
 * API は普通に起き、以前の起動ログは、欠けていても揃っていても同じ 3 行だった ——
 * `DEV_IDENTITY` の警告は JWT の設定でも出て、listening の行はポートしか書かなかった。
 * 2026-09-19 と 20 に、この 2 行が効いていない API で段の報告が届かず、気づけたのは
 * capture-scheduler の doctor だけだった。
 *
 * だから最後の 1 行で、待ち受け・名乗り方・段の報告を受けられるかを言う
 * (`crawl level reports: ready | blocked | off`)。受けられないなら、その前の warn が
 * 足りない行を名指しする。
 *
 * 待つ住所は並べられる (`127.0.0.1,192.168.67.1`。`listen-hosts.ts`)。並べた住所がまだ Mac に無い間は、
 * 待ち直しの最中と言い、段の報告を `blocked` と言う (CAPTURE-614)。
 *
 * 入出力を持たない。立っているもの (`StartupFacts`) を受け取り、言うこと (`Note`) を返す。
 * log に出すのは `server.ts`。
 */

import { describeListen, isWildcard, RETRY_MS } from "./listen-hosts.js";

export interface StartupFacts {
  /** 待ち受けるアドレス (`CAPTURE_LEDGER_API_HOST`)。カンマで並べた物はそのまま。 */
  host: string;
  /** 並べた住所のうち、まだ待てていない物 (その住所が Mac に無く、待ち直している)。 */
  waiting?: string[] | undefined;
  port: number;
  /** 接続を受ける範囲 (`CAPTURE_LEDGER_API_ALLOW_FROM`)。未設定なら `undefined` (誰でも)。 */
  allowFrom?: string[] | undefined;
  /** `selectIdentity` が選んだ名乗り方。 */
  identity: { mode: "jwt"; issuer: string } | { mode: "header" | "deny" };
  /** `CAPTURE_LEDGER_DEV_IDENTITY=1` が立っているか。JWT の設定では無視される。 */
  devIdentity: boolean;
  /** クロールのエンドポイント (webhook の 2 行) が在るか。 */
  crawls: boolean;
  /** 受け取り先 (sink の 2 行) が在るか。 */
  sink: boolean;
}

export interface Note {
  level: "info" | "warn";
  msg: string;
  /** log の構造化した欄。最後の行だけが持つ。 */
  fields?: Record<string, unknown>;
}

const LOOPBACK = new Set(["127.0.0.1", "localhost", "::1"]);

/** カンマで並べた待ち受けを住所に分ける (検めは `listen-hosts.ts` の `parseListenHosts`)。 */
const hostsOf = (host: string): string[] => {
  const hosts = host
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part !== "");
  return hosts.length === 0 ? [host] : hosts;
};

/**
 * この Mac の中からしか届かないアドレスか。コンテナからは届かない —— コンテナから host の
 * ポートを叩くと、127.0.0.1 で待つプロセスには refused になる (実測)。
 *
 * picker (`picker.ts`) も、この判定で「外に出ている」を画面に出す。起動ログと画面で判定が
 * 割れないように、ここ 1 か所に置く。
 */
export const isLoopback = (host: string): boolean =>
  hostsOf(host).every((one) => LOOPBACK.has(one));

/** 待ち受けを言う字。`127.0.0.1:7070, 192.168.67.1:7070` (住所 1 つなら今までどおり `0.0.0.0:7070`)。 */
export const listenLabel = (host: string, port: number): string =>
  describeListen(hostsOf(host), port);

const DEV_HEADER_TRUSTED =
  "CAPTURE_LEDGER_DEV_IDENTITY=1 — callers are trusted on the X-Capture-ledger-Subject header. " +
  "Never enable this outside local development.";

const identityLabel = (identity: StartupFacts["identity"]): string => {
  if (identity.mode === "jwt") return `JWT (${identity.issuer})`;
  return identity.mode === "header" ? "dev header" : "none";
};

export const startupNotes = (facts: StartupFacts): Note[] => {
  const { host, port, identity } = facts;
  const loopback = isLoopback(host);
  const at = listenLabel(host, port);
  const wildcard = hostsOf(host).some(isWildcard);
  const waiting = facts.waiting ?? [];
  const notes: Note[] = [];

  // ① 名乗り方。ヘッダの警告は、ヘッダが実際に効いているときだけ出す。
  if (identity.mode === "header") notes.push({ level: "warn", msg: DEV_HEADER_TRUSTED });
  if (identity.mode === "deny") {
    notes.push({
      level: "warn",
      msg:
        "No identity is configured — every request is refused (401). " +
        "Set CAPTURE_LEDGER_OIDC_ISSUER (JWT) or CAPTURE_LEDGER_DEV_IDENTITY=1 (dev header)",
    });
  }
  if (identity.mode === "jwt" && facts.devIdentity) {
    notes.push({
      level: "info",
      msg: "CAPTURE_LEDGER_DEV_IDENTITY=1 is ignored — CAPTURE_LEDGER_OIDC_ISSUER takes precedence",
    });
  }

  // ② ヘッダを信じる API を、外に出していないか。OIDC の行だけを外してヘッダに切り替えると、
  //    クロール用の CAPTURE_LEDGER_API_HOST=0.0.0.0 が残る。picker はトークンを受けるので、
  //    picker のために切り替える必要は無い。
  if (identity.mode === "header" && !loopback) {
    notes.push({
      level: "warn",
      msg:
        `The dev header is trusted on ${at} — anyone who can reach this port ` +
        "can act as any user. Set CAPTURE_LEDGER_API_HOST=127.0.0.1, or keep " +
        "CAPTURE_LEDGER_OIDC_ISSUER (the picker takes a token)",
    });
  }

  // ②' 外に出したポートを、誰にでも開いていないか。コンテナのために 0.0.0.0 で待つと、同じ LAN の
  //    機械にも届く (CAPTURE-523)。gateway の住所だけで待っても、その住所に届く相手 (ほかの
  //    network のコンテナ) は誰でも繋がる。範囲を書けば、その外の接続は切る (`allow-from.ts`)。
  if (!loopback && facts.allowFrom === undefined) {
    notes.push({
      level: "warn",
      msg:
        `This API listens on ${at} and accepts connections from any address` +
        (wildcard ? ", including other machines on the network" : " that can reach it") +
        ". Set CAPTURE_LEDGER_API_ALLOW_FROM to the container network (e.g. 192.168.64.0/22); " +
        "loopback is always allowed",
    });
  }

  // ③ コンテナから届くか。段の報告も、受け取り先への PUT も、コンテナから来る。
  const fromContainers = [
    ...(facts.crawls ? ["crawl level reports"] : []),
    ...(facts.sink ? ["artifact uploads (sink)"] : []),
  ];
  const unreachable = fromContainers.length > 0 && loopback;
  if (unreachable) {
    notes.push({
      level: "warn",
      msg:
        `Containers cannot reach this API: it listens on ${host}, and ` +
        `${fromContainers.join(" and ")} come from containers. Add the address containers use ` +
        "to reach this Mac (their network gateway) to CAPTURE_LEDGER_API_HOST " +
        "(e.g. 127.0.0.1,192.168.67.1)",
    });
  }

  // ③' 並べた住所が、まだ Mac に無い (コンテナの network の bridge が起きる前に起こした)。初めの住所では
  //    待っていて、無い住所だけを待ち直している。黙って 127.0.0.1 だけにならないよう、ここで言う。
  const stalled = fromContainers.length > 0 && waiting.length > 0;
  if (waiting.length > 0) {
    notes.push({
      level: "warn",
      msg:
        `Not listening on ${describeListen(waiting, port)} yet: the address does not exist on this Mac ` +
        `(retrying every ${String(RETRY_MS / 1000)} s). Containers that reach this API through it ` +
        "cannot connect until it appears",
    });
  }

  // ④ 段の報告を受けるか。flow は Bearer の JWT で報告する。
  const refused = facts.crawls && identity.mode !== "jwt";
  if (refused) {
    notes.push({
      level: "warn",
      msg:
        "Crawl level reports will be refused (401): the flow reports with a Bearer JWT, " +
        `but identity is ${identityLabel(identity)}. Set CAPTURE_LEDGER_OIDC_ISSUER`,
    });
  }

  // ⑤ 最後の 1 行。docs と capture-ledger の外の道具は、この行の ready / blocked を目印にする。
  const reports = !facts.crawls ? "off" : unreachable || refused || stalled ? "blocked" : "ready";
  notes.push({
    level: "info",
    msg:
      `Archive API listening on ${at} — identity: ${identityLabel(identity)}; ` +
      `crawl level reports: ${reports}`,
    fields: {
      host,
      port,
      identity: identity.mode,
      ...(identity.mode === "jwt" && { issuer: identity.issuer }),
      ...(waiting.length > 0 && { waiting }),
      ...(facts.allowFrom !== undefined && { allowFrom: facts.allowFrom }),
      crawls: facts.crawls,
      sink: facts.sink,
      crawlLevelReports: reports,
    },
  });
  return notes;
};
