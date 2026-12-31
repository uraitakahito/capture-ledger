/**
 * 再生の確かめ (CAPTURE-512) の設定を、env から読んで確かめる。**API が起動で読む** (`api/server.ts`)。
 *
 * ## 4 つで 1 組
 *
 * - `CAPTURE_LEDGER_FIDELITY_URL` —— capture-fidelity の、頼みを受ける宛先 (`http://host:port`)
 * - `CAPTURE_LEDGER_FIDELITY_TOKEN` —— 頼みに付ける Bearer。capture-fidelity の `FIDELITY_TOKEN` と同じ値
 * - `CAPTURE_LEDGER_FIDELITY_S3_ENDPOINT` —— **capture-fidelity から見た**保管庫の宛先。WACZ の署名つき URL を作るのに
 *   だけ使う。capture-ledger から見た宛先 (`CAPTURE_LEDGER_S3_ENDPOINT`) と違いうる (capture-fidelity が container の中に
 *   居る時など)。capture-fidelity の `FIDELITY_WACZ_ORIGIN` と同じ値
 * - `CAPTURE_LEDGER_FIDELITY_SINCE` —— この時刻から後に撮り終えた取り込みだけを確かめる (UTC。`2026-12-31T00:00:00Z`)
 *
 * 揃えば確かめる。どれも無ければ確かめない。**一部だけなら起動で止める** —— 確かめるつもりの設定が黙って効かない形を
 * 作らないため (合本の署名の `config/signer.ts` と同じ考え)。
 *
 * capture-fidelity が動いていなくても、起動は止めない。確かめは取り込みの後の仕事で、止まっていても取り込みは済む。
 */
import { optional } from "./env.js";

const URL_ENV = "CAPTURE_LEDGER_FIDELITY_URL";
const TOKEN_ENV = "CAPTURE_LEDGER_FIDELITY_TOKEN";
const S3_ENDPOINT_ENV = "CAPTURE_LEDGER_FIDELITY_S3_ENDPOINT";
const SINCE_ENV = "CAPTURE_LEDGER_FIDELITY_SINCE";

export interface FidelityConfig {
  /** 終わりに `/` の無い origin。 */
  url: string;
  token: string;
  s3Endpoint: string;
  since: Date;
}

/** capture-fidelity が起動で確かめるのと同じ形 (空白の無い ASCII で 32 字以上)。値は誤りの文に出さない。 */
const tokenOf = (value: string): string => {
  if (!/^[\x21-\x7e]{32,}$/.test(value)) {
    throw new Error(`${TOKEN_ENV} must be at least 32 printable ASCII characters without spaces`);
  }
  return value;
};

/** `http://host:port` の形か。path・query・名乗りが付いていたら投げる (名乗りを log に残さないよう、値は出さない)。 */
const originOf = (name: string, value: string): string => {
  let url: URL | undefined;
  try {
    url = new URL(value);
  } catch {
    url = undefined;
  }
  if (
    url === undefined ||
    !/^https?:$/.test(url.protocol) ||
    url.origin !== value.replace(/\/$/, "")
  ) {
    throw new Error(`${name} must be http://host:port, without a path or credentials`);
  }
  return url.origin;
};

const sinceOf = (value: string): Date => {
  const date = new Date(value);
  if (
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{1,3})?Z$/.test(value) ||
    Number.isNaN(date.getTime())
  ) {
    throw new Error(`${SINCE_ENV} must be a UTC time like 2026-12-31T00:00:00Z, not "${value}"`);
  }
  return date;
};

/** 設定を読む。どれも無ければ `undefined` (確かめない配備)。一部だけ・形が違う、のどちらでも投げる。 */
export const fidelityFromEnv = (): FidelityConfig | undefined => {
  const url = optional("CAPTURE_LEDGER_FIDELITY_URL", "");
  const token = optional("CAPTURE_LEDGER_FIDELITY_TOKEN", "");
  const s3Endpoint = optional("CAPTURE_LEDGER_FIDELITY_S3_ENDPOINT", "");
  const since = optional("CAPTURE_LEDGER_FIDELITY_SINCE", "");
  const given: [string, string][] = [
    [URL_ENV, url],
    [TOKEN_ENV, token],
    [S3_ENDPOINT_ENV, s3Endpoint],
    [SINCE_ENV, since],
  ];
  const missing = given.filter(([, value]) => value === "").map(([name]) => name);
  if (missing.length === given.length) return undefined;
  if (missing.length > 0) {
    throw new Error(`the replay check takes 4 settings together; missing: ${missing.join(", ")}`);
  }
  return {
    url: originOf(URL_ENV, url),
    token: tokenOf(token),
    s3Endpoint: originOf(S3_ENDPOINT_ENV, s3Endpoint),
    since: sinceOf(since),
  };
};
