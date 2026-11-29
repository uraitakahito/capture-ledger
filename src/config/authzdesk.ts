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

/** 足りない変数の名。両方あれば空。起動の記録が名指すのに使う。 */
export const missingAuthzdeskEnv = (): string[] =>
  [
    optional("CAPTURE_LEDGER_AUTHZDESK_URL", "") === "" ? ["CAPTURE_LEDGER_AUTHZDESK_URL"] : [],
    optional("CAPTURE_LEDGER_AUTHZDESK_KEY", "") === "" ? ["CAPTURE_LEDGER_AUTHZDESK_KEY"] : [],
  ].flat();

export const createAuthzdesk = (): Authzdesk => {
  const base = optional("CAPTURE_LEDGER_AUTHZDESK_URL", "");
  const key = optional("CAPTURE_LEDGER_AUTHZDESK_KEY", "");
  if (base === "" || key === "") return unconfiguredAuthzdesk;
  return authzdeskAt({ base, key });
};
