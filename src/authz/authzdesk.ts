/**
 * authzdesk (権限管理のサービス。別の repo) の判定の API を呼ぶクライアント (CAPTURE-509)。
 *
 * Web Capture は使い手 `webcapture` として、主体 (`user:idp/<sub>`) が区分 (`webcapture/<組織>/<区分>`) に
 * 関係 (`can_view`・`can_edit`・`can_manage`) を持つかを訊く。API の形は authzdesk の repo の
 * `model/model/authzdesk.smithy` と `docs/src/model.md` (「権限の形と API」)。
 *
 * ## 「判定できなかった」を、許す・許さないと分ける
 *
 * authzdesk は OpenFGA が答えない・混んでいる時に 503 を返し、`code` で分ける (`errors.unavailable`・
 * `errors.overloaded`。資格の表を読めなければ `errors.storeUnavailable`)。それは「許さない」(`allowed: false`)
 * ではない。だから答えは 2 段にする:
 *
 *   - 呼び全体: `ok` | `unavailable` | `overloaded` | `unconfigured` (宛先か鍵が無い)
 *   - 項目ごと (`ok` の時だけ): `allowed` | `denied` | `error` (一括の項目の誤り)
 *
 * 503 のほか、届かない・時間切れ・401 (鍵が違う)・403 (よその使い手の区分)・形の違う 200 も `unavailable` にし、
 * 記録に残す。**どれも許すとは読まない。** 401 と 403 は capture-ledger の設定か名の組み立ての誤りで、
 * 呼び手に「権限が無い」と言うと、直す先 (鍵・区分の登録) を隠す。
 *
 * ## 送るのは主体・関係・区分だけ
 *
 * 所属の申告 (contextual tuple) は送らない —— authzdesk の API にその欄は無く、在っても送らない。呼び手の
 * 申告で満たせる検査は検査ではない (tasks/lessons.md「認可の検査は、呼び出し元の申告で満たせてはならない」)。
 * 主体は確かめた身元の `subject` から作る (`userSubjectOf`)。
 *
 * ## 名に使えない字は、訊かずに許さない
 *
 * authzdesk は主体と区分の名を pattern で検め、合わなければ一括の全体を 400 で断る。IdP の組の名は
 * capture-ledger が決められない (空白を含む名もありうる) ので、そのまま送ると、1 つの組のせいで一覧が
 * いつも判定できなくなる。合わない名の区分は authzdesk が持てない = 誰にも許されていないので、その項目は
 * 送らずに `denied` にする (pattern は smithy の `Subject`・`AreaName` の写し。向こうが変えたら直す)。
 *
 * ## 時間切れは 2 秒
 *
 * authzdesk の判定の締め切りは既定 1.5 秒で、それより長く待てば、混んでいる・答えないは 503 の印で知れる
 * (`docs/src/model.md` の「締め切り」は、capture-ledger の時間切れを 2 秒として書いてある)。
 *
 * **env を読まない** (設定からクライアントを作るのは `src/config/authzdesk.ts`)。
 */
import type { Identity } from "../config/identity.js";
import { createChildLogger } from "../logger.js";

const log = createChildLogger({ module: "authzdesk" });

/** authzdesk に登録した、Web Capture の使い手の名。区分の名の頭になる。 */
export const AUTHZDESK_APP = "webcapture";

/** 1 回の呼びを待つ時間。authzdesk の締め切り (既定 1.5 秒) より長くする。 */
export const AUTHZDESK_TIMEOUT_MS = 2_000;

/** 一括の上限 (smithy の `CheckItems` の `@length(max: 50)`)。越える分は分けて送る。 */
const BATCH_MAX = 50;

/** 訊いてよい関係 (区分の計算した関係だけ)。 */
export type AuthzRelation = "can_view" | "can_edit" | "can_manage";

/** 問い 1 つ。authzdesk の `CheckItem` そのもの。 */
export interface AuthzQuestion {
  subject: string;
  relation: AuthzRelation;
  area: string;
}

/** 項目 1 つの答え。`error` は一括の項目の誤り (`code` は authzdesk の字の鍵)。 */
export type AuthzItem = { kind: "allowed" } | { kind: "denied" } | { kind: "error"; code: string };

/** 判定できなかった呼び全体。 */
export type AuthzUndecided =
  { state: "unavailable" } | { state: "overloaded" } | { state: "unconfigured" };

export type AuthzCheck = { state: "ok"; item: AuthzItem } | AuthzUndecided;
export type AuthzBatch = { state: "ok"; items: AuthzItem[] } | AuthzUndecided;

export interface Authzdesk {
  check(question: AuthzQuestion): Promise<AuthzCheck>;
  /** 答えは問いと同じ順。問いが無ければ訊かずに空。 */
  checkBatch(questions: readonly AuthzQuestion[]): Promise<AuthzBatch>;
}

/** 確かめた身元の主体。ヘッダの名乗りも同じ形になるので、書き込みはヘッダの経路を route が先に断る。 */
export const userSubjectOf = (identity: Pick<Identity, "subject">): string =>
  `user:idp/${identity.subject}`;

/** robots.txt の例外の区分。authzdesk に `area add webcapture/<組織>/robots-exemptions` で登録する。 */
export const robotsExemptionsArea = (orgId: string): string =>
  `${AUTHZDESK_APP}/${orgId}/robots-exemptions`;

// smithy の `Subject` と `AreaName` の pattern (アクターの主体は Web Capture では使わないので写さない)
const SUBJECT = /^user:idp\/[A-Za-z0-9._@+-]{1,255}$/;
const AREA =
  /^[a-z0-9][a-z0-9-]{0,62}\/[A-Za-z0-9-][A-Za-z0-9._-]{0,122}\/[a-z0-9][a-z0-9-]{0,62}$/;

const nameable = ({ subject, area }: AuthzQuestion): boolean =>
  SUBJECT.test(subject) && AREA.test(area);

/** 送る形。3 つの欄だけを写す (呼び手の物に余計な欄が在っても送らない)。 */
const wire = ({ subject, relation, area }: AuthzQuestion): AuthzQuestion => ({
  subject,
  relation,
  area,
});

/**
 * 設定の無い配備のクライアント。訊かずに `unconfigured` と答える (OpenFGA の admin に戻らない)。
 * 問いの無い一括は、設定の有る物と同じく空で答える (`Authzdesk` の注)。
 */
export const unconfiguredAuthzdesk: Authzdesk = {
  check: () => Promise.resolve({ state: "unconfigured" }),
  checkBatch: (questions) =>
    Promise.resolve(
      questions.length === 0 ? { state: "ok", items: [] } : { state: "unconfigured" },
    ),
};

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** 一括の項目 1 つを読む。`{allowed}` か `{error: {code, message}}` のどちらか 1 つだけ。読めなければ undefined。 */
const readItem = (raw: unknown): AuthzItem | undefined => {
  if (!isRecord(raw)) return undefined;
  const { allowed, error } = raw;
  if (typeof allowed === "boolean" && error === undefined) {
    return { kind: allowed ? "allowed" : "denied" };
  }
  if (allowed === undefined && isRecord(error) && typeof error["code"] === "string") {
    return { kind: "error", code: error["code"] };
  }
  return undefined;
};

/** 503 の `code` を読む。overloaded のほか (印の無い 503 も) は unavailable。 */
const undecidedOf = (body: unknown): AuthzUndecided =>
  isRecord(body) && body["code"] === "errors.overloaded"
    ? { state: "overloaded" }
    : { state: "unavailable" };

const parse = (text: string): unknown => {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
};

/** 宛先と鍵を直に渡してクライアントを作る。`createAuthzdesk` と試験が使う。 */
export const authzdeskAt = ({
  base,
  key,
  timeoutMs = AUTHZDESK_TIMEOUT_MS,
}: {
  base: string;
  key: string;
  timeoutMs?: number;
}): Authzdesk => {
  const root = base.replace(/\/+$/, "");

  /** 1 回 POST し、200 の本文か、判定できなかった印を返す。 */
  const post = async (
    path: "/api/check" | "/api/check-batch",
    body: unknown,
  ): Promise<{ ok: true; body: unknown } | { ok: false; undecided: AuthzUndecided }> => {
    const url = `${root}${path}`;
    let res: Response;
    let text: string;
    try {
      res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
      text = await res.text();
    } catch (err) {
      log.warn(
        { url, err: err instanceof Error ? err.message : String(err) },
        "authzdesk did not answer — treated as unavailable",
      );
      return { ok: false, undecided: { state: "unavailable" } };
    }
    const parsed = parse(text);
    if (res.status === 200) return { ok: true, body: parsed };
    if (res.status === 503) {
      const undecided = undecidedOf(parsed);
      log.warn(
        { url, status: res.status, code: isRecord(parsed) ? parsed["code"] : undefined },
        `authzdesk could not decide — ${undecided.state}`,
      );
      return { ok: false, undecided };
    }
    // 401 (鍵) と 403 (よその使い手の区分) は capture-ledger の設定の誤り。鍵は記録に出さない
    log.error(
      { url, status: res.status, body: text.slice(0, 200) },
      "authzdesk answered unexpectedly — treated as unavailable",
    );
    return { ok: false, undecided: { state: "unavailable" } };
  };

  /** 名に使える問いだけを送り、合わない名の項目は送らずに denied で埋める。 */
  const checkBatch = async (questions: readonly AuthzQuestion[]): Promise<AuthzBatch> => {
    const sendable = questions.filter(nameable);
    const answered: AuthzItem[] = [];
    for (let start = 0; start < sendable.length; start += BATCH_MAX) {
      const checks = sendable.slice(start, start + BATCH_MAX).map(wire);
      const sent = await post("/api/check-batch", { checks });
      if (!sent.ok) return sent.undecided;
      const results = isRecord(sent.body) ? sent.body["results"] : undefined;
      const items = Array.isArray(results) ? results.map(readItem) : [];
      // 数が合わない答えは、どの問いの答えか分からない
      if (items.length !== checks.length || items.some((item) => item === undefined)) {
        log.error({ asked: checks.length }, "authzdesk batch answer has the wrong shape");
        return { state: "unavailable" };
      }
      answered.push(...(items as AuthzItem[]));
    }
    let next = 0;
    return {
      state: "ok",
      items: questions.map((question) =>
        nameable(question) ? answered[next++]! : { kind: "denied" },
      ),
    };
  };

  const check = async (question: AuthzQuestion): Promise<AuthzCheck> => {
    if (!nameable(question)) return { state: "ok", item: { kind: "denied" } };
    const sent = await post("/api/check", wire(question));
    if (!sent.ok) return sent.undecided;
    const allowed = isRecord(sent.body) ? sent.body["allowed"] : undefined;
    if (typeof allowed !== "boolean") {
      log.error("authzdesk check answer has the wrong shape");
      return { state: "unavailable" };
    }
    return { state: "ok", item: { kind: allowed ? "allowed" : "denied" } };
  };

  return { check, checkBatch };
};
