/**
 * capture-fidelity (再生の確かめのサービス) に話しかける。1 度の頼みで WACZ 1 本を確かめてもらい、判定を受け取る。
 *
 * サービスは鍵を持たないので、WACZ は署名つきの URL で渡す。**その URL を log にも誤りの文にも出さない** (期限の内は、
 * 持つ者は誰でも WACZ を読める)。答えの形は、使う所だけを確かめる —— バージョンの違うサービスの答えを、判定として残さないため。
 */
import type { FidelityVerdict } from "../db/database.js";

/** 確かめのバージョン。この組が変わると、結果が変わりうる。 */
export interface FidelityVersion {
  /** ビューア (capture-player) の tag。 */
  viewer: string;
  /** 判定の決まりのバージョン。 */
  judge: number;
}

export interface FidelityStatus {
  version: FidelityVersion;
  /** サービスが Chromium に届いているか。届かない間は、頼んでも確かめられない。 */
  chromium: boolean;
}

/** 判定が出た時の答え。 */
export interface FidelityAnswer {
  verdict: FidelityVerdict;
  /** 「同じ」の時だけ無い。 */
  reason: string | null;
  differentPixels: number | null;
  comparedRatio: number | null;
  differentRatio: number | null;
  /** 再生で誤りになった要求の数。再生しなかった時は無い。 */
  failedRequests: number | null;
  /** 撮った時の絵のレコードの、WACZ の中の位置と長さ。位置で読めない時は無い。 */
  capture: { offset: number; length: number } | null;
  /** 一覧に出さない物。そのまま残す。 */
  details: Record<string, unknown>;
  /** WebP。 */
  pictures: { replay?: Buffer; diff?: Buffer };
}

export type CheckOutcome =
  | { kind: "answered"; answer: FidelityAnswer }
  /** サービスが誤りを答えた。 */
  | { kind: "refused"; status: number; error: string }
  /** 答えが来なかった (届かない・時間切れ・途中で切れた)。 */
  | { kind: "no-answer"; error: "unreachable" | "timeout" };

export interface FidelityClient {
  /** バージョンと、Chromium に届くか。サービスが答えなければ `undefined`。 */
  status(signal: AbortSignal): Promise<FidelityStatus | undefined>;
  check(
    request: { waczUrl: string; attemptId: string; version: FidelityVersion },
    signal: AbortSignal,
  ): Promise<CheckOutcome>;
}

const STATUS_TIMEOUT_MS = 10_000;
/** 1 件の時間切れ。サービスの側の、WACZ を取る・再生する時間切れの合計より長く取る (答えが届く前に切らないため)。 */
export const CHECK_TIMEOUT_MS = 120_000;

const VERDICTS: readonly string[] = ["same", "differs", "undetermined"] satisfies FidelityVerdict[];

const record = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
const finite = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;
const whole = (value: unknown, max = Number.MAX_SAFE_INTEGER): number | undefined =>
  Number.isSafeInteger(value) && (value as number) >= 0 && (value as number) <= max
    ? (value as number)
    : undefined;
/** Postgres の `integer` の列に入る上限。越える数は、読めない数と同じに扱う。 */
const INT4_MAX = 2_147_483_647;

const versionOf = (value: unknown): FidelityVersion | undefined => {
  const version = record(value);
  const viewer = version?.["viewer"];
  const judge = whole(version?.["judge"], INT4_MAX);
  return typeof viewer === "string" && viewer !== "" && judge !== undefined
    ? { viewer, judge }
    : undefined;
};

/** RIFF の入れ物の WebP か (保管庫に置いて、画面に絵として出す物なので、ほかの形は受けない)。 */
const webp = (value: unknown): Buffer | undefined => {
  if (typeof value !== "string") return undefined;
  const bytes = Buffer.from(value, "base64");
  return bytes.toString("latin1", 0, 4) === "RIFF" && bytes.toString("latin1", 8, 12) === "WEBP"
    ? bytes
    : undefined;
};

/** 答えの JSON を読む。頼んだ試行とバージョンの物でない・判定が読めない、なら `undefined`。 */
export const answerOf = (
  body: unknown,
  asked: { attemptId: string; version: FidelityVersion },
): FidelityAnswer | undefined => {
  const answer = record(body) ?? {};
  const version = versionOf(answer["version"]);
  if (
    answer["attemptId"] !== asked.attemptId ||
    version?.viewer !== asked.version.viewer ||
    version.judge !== asked.version.judge
  ) {
    return undefined;
  }
  const judged = record(answer["verdict"]);
  const verdict = judged?.["verdict"];
  const reason = judged?.["reason"];
  if (typeof verdict !== "string" || !VERDICTS.includes(verdict)) return undefined;
  if (verdict !== "same" && (typeof reason !== "string" || reason === "")) return undefined;

  const given = record(answer["pictures"]) ?? {};
  const pictures: FidelityAnswer["pictures"] = {};
  if (given["replayed"] !== undefined) {
    const replay = webp(given["replayed"]);
    if (replay === undefined) return undefined;
    pictures.replay = replay;
  }
  if (given["diff"] !== undefined) {
    const diff = webp(given["diff"]);
    if (diff === undefined) return undefined;
    pictures.diff = diff;
  }

  const numbers = record(answer["numbers"]);
  const replay = record(answer["replay"]);
  const captured = record(answer["capturedPicture"]);
  const offset = whole(captured?.["waczOffset"]);
  const length = whole(captured?.["waczLength"], INT4_MAX);
  return {
    verdict: verdict as FidelityVerdict,
    reason: verdict === "same" ? null : (reason as string),
    differentPixels: whole(numbers?.["different"], INT4_MAX) ?? null,
    comparedRatio: finite(numbers?.["comparedRatio"]) ?? null,
    differentRatio: finite(numbers?.["differentRatio"]) ?? null,
    failedRequests: whole(record(replay?.["requests"])?.["failedCount"], INT4_MAX) ?? null,
    capture: offset !== undefined && length !== undefined ? { offset, length } : null,
    details: {
      ...(judged?.["detail"] !== undefined && { detail: judged["detail"] }),
      thresholds: answer["thresholds"] ?? null,
      browser: answer["browser"] ?? null,
      numbers: numbers ?? null,
      replay: replay ?? null,
      // 再生した回ごとの判定と数。「違いあり」は 2 度再生して決めるので、1 度目が違った事が、ここに残る
      attempts: Array.isArray(answer["attempts"]) ? answer["attempts"] : null,
      // 撮った時の絵を WACZ から読む時に、名指しのレコードかを確かめる (`fidelity/reads.ts`)
      capturedPicture:
        captured === undefined
          ? null
          : { recordId: captured["recordId"] ?? null, bytes: captured["bytes"] ?? null },
      elapsedMs: finite(answer["elapsedMs"]) ?? null,
    },
    pictures,
  };
};

export const createFidelityClient = (
  config: { url: string; token: string },
  timeouts: { statusMs: number; checkMs: number } = {
    statusMs: STATUS_TIMEOUT_MS,
    checkMs: CHECK_TIMEOUT_MS,
  },
): FidelityClient => ({
  async status(signal) {
    try {
      const response = await fetch(`${config.url}/__version`, {
        redirect: "error",
        signal: AbortSignal.any([signal, AbortSignal.timeout(timeouts.statusMs)]),
      });
      if (!response.ok) return undefined;
      const body = record(await response.json());
      const version = versionOf(body?.["fidelity"]);
      return version === undefined
        ? undefined
        : { version, chromium: typeof body?.["chromium"] === "string" };
    } catch {
      return undefined;
    }
  },

  async check(request, signal) {
    const timeout = AbortSignal.timeout(timeouts.checkMs);
    try {
      const response = await fetch(`${config.url}/checks`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${config.token}` },
        body: JSON.stringify(request),
        redirect: "error",
        signal: AbortSignal.any([signal, timeout]),
      });
      const text = await response.text();
      let body: unknown;
      try {
        body = JSON.parse(text);
      } catch {
        body = undefined;
      }
      if (response.status === 200) {
        const answer = answerOf(body, request);
        return answer === undefined
          ? { kind: "refused", status: 200, error: "bad-answer" }
          : { kind: "answered", answer };
      }
      const error = record(body)?.["error"];
      return {
        kind: "refused",
        status: response.status,
        // 語の形の物だけを残す (この字は DB と log に入る)
        error:
          typeof error === "string" && /^[a-z][a-z-]{0,63}$/.test(error)
            ? error
            : `http-${String(response.status)}`,
      };
    } catch {
      return { kind: "no-answer", error: timeout.aborted ? "timeout" : "unreachable" };
    }
  },
});
