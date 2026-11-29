/**
 * authzdesk のクライアントを、env から作る。**API の起動時に読む** (`src/api/server.ts`)。クライアントそのものは
 * `src/authz/authzdesk.ts` で、env を読まない。
 *
 * 宛先 (`CAPTURE_LEDGER_AUTHZDESK_URL`) と使い手の鍵 (`CAPTURE_LEDGER_AUTHZDESK_KEY`。authzdesk の
 * `key issue webcapture` が出す) の **2 つで 1 組**。どちらかが無ければ、訊かずに `unconfigured` と答える
 * クライアントを返す —— robots.txt の例外のエンドポイントは 503 で断り、OpenFGA の admin には戻らない
 * (CAPTURE-509 で admin は例外の編集を許さなくなった。戻すと、外したはずの権限が設定の抜けで蘇る)。
 * API そのものは起こす (例外のほかは authzdesk に依らない)。
 */
import { optional } from "./env.js";
import { authzdeskAt, unconfiguredAuthzdesk, type Authzdesk } from "../authz/authzdesk.js";

/** 宛先が http: か https: の URL か。読めない字 (`127.0.0.1:8805` のように scheme が無い物も) は false。 */
const isHttpUrl = (value: string): boolean => {
  try {
    const { protocol } = new URL(value);
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
};

/**
 * 設定の問題。無い変数と、宛先が URL として読めないこと。どれも無ければ空。起動の記録が名指すのに使う。
 * 読めない宛先は、無いのと同じく unconfigured にする (毎回の要求で届かないと言うより、起動で名指すほうが直せる)。
 */
export const authzdeskEnvProblems = (): string[] => {
  const base = optional("CAPTURE_LEDGER_AUTHZDESK_URL", "");
  return [
    base === ""
      ? ["CAPTURE_LEDGER_AUTHZDESK_URL is not set"]
      : isHttpUrl(base)
        ? []
        : ["CAPTURE_LEDGER_AUTHZDESK_URL is not an http(s) URL"],
    optional("CAPTURE_LEDGER_AUTHZDESK_KEY", "") === ""
      ? ["CAPTURE_LEDGER_AUTHZDESK_KEY is not set"]
      : [],
  ].flat();
};

export const createAuthzdesk = (): Authzdesk => {
  if (authzdeskEnvProblems().length > 0) return unconfiguredAuthzdesk;
  return authzdeskAt({
    base: optional("CAPTURE_LEDGER_AUTHZDESK_URL", ""),
    key: optional("CAPTURE_LEDGER_AUTHZDESK_KEY", ""),
  });
};
