/**
 * 呼び出し元が、capture-ledger からどう見えているか。
 *
 * 名前と組織は、トークン (かヘッダ) から解いたそのもの。`canSubmit` は `maySubmit`
 * そのもので、クロールのエンドポイントが訊くのと同じ問いを同じ関数で訊く —— 写しを作らない
 * (`authorization.ts` の注記)。
 *
 * ## なぜ要るのか
 *
 * クロールのエンドポイントは、許されていない呼び出し元に 404 を返す。在るかどうかを漏らさないための
 * 正しい設計だが、その 404 からは「許可が無い」のか「エンドポイントが無い」のかが読めない。
 * capture-scheduler の `doctor` は、flow が使うのと同じトークンでここを訊き、
 * 足りない許可を、ここが返した名前で名指しする。
 *
 * **新しく漏らすものは無い。** 答えるのは呼び出し元自身のことだけ。許可の有無も、
 * クロールのエンドポイントが出ていれば既に分かる (`POST /api/crawls/<無い id>/failed` は、許されて
 * いれば 200、いなければ 404)。
 *
 * クロールのエンドポイントと違い、webhook が無くても出す。名前と組織は、どの配備でも名乗りの
 * 食い違いを調べる手がかりになる。
 *
 * ## robots.txt の例外の権限 (`robotsExemptions`。CAPTURE-509)
 *
 * 名乗りの組織ごとに、例外を見られるか (`view`) と登録・取り消しできるか (`edit`)。例外のエンドポイント
 * (`api/robots-exemptions.ts`) と同じ問い (`can_view`・`can_edit` を `webcapture/<組織>/robots-exemptions` に) を、
 * authzdesk に 1 度の一括で訊く。画面が、押せないボタンを先に隠すため。
 *
 * 同じ一括で、区分の `can_manage` も訊く (`manage`。CAPTURE-522)。authzdesk の区分の画面 (`/area?name=<区分>`) を
 * 開けるか —— あちらは同じ問いで 403 を決める —— で、画面が authzdesk へのリンクを出し分ける。今の authzdesk の
 * model では `can_manage` は組の管理者 (`manager from tenant`) そのもの。区分の名 (`area`) は判定に依らない字で、
 * どの組の項にもいつも添える (名の組み立てを画面に写さないため)。
 *
 * 判定できなければ、権限が無いとは言わずに `{ state: "unavailable" | "overloaded" | "unconfigured" }` だけを返す
 * (組織の 1 つでも項目の誤りなら unavailable)。それでも `/api/me` は 200 —— ほかの欄は authzdesk に依らない。
 * 機械の主体は訊かずに、どの組織も `view`・`edit`・`manage` とも false (authzdesk に機械の主体の型が無い)。
 * 書き込みはヘッダの経路を route が先に断るので、ここで `edit: true` でも、その経路では登録できない。
 */
import type { FastifyInstance } from "fastify";
import type { OpenFgaClient } from "@openfga/sdk";
import type { Identity, IdentityResolver } from "./identity.js";
import { maySubmit, unauthorized } from "./authorization.js";
import {
  robotsExemptionsArea,
  userSubjectOf,
  type Authzdesk,
  type AuthzRelation,
} from "../authz/authzdesk.js";

export interface MeRouteDeps {
  fga: OpenFgaClient;
  /** robots.txt の例外の権限を訊く先 (`config/authzdesk.ts`)。 */
  authzdesk: Authzdesk;
  resolveIdentity: IdentityResolver;
}

type RobotsExemptionsAccess =
  | { state: "ok"; organizations: Record<string, OrganizationAccess> }
  | { state: "unavailable" | "overloaded" | "unconfigured" };

/** 組 1 つの答え。`area` は authzdesk の区分の名 (`robotsExemptionsArea`)。 */
interface OrganizationAccess {
  view: boolean;
  edit: boolean;
  manage: boolean;
  area: string;
}

/** 組ごとに訊く関係。答えはこの順に並ぶ。 */
const RELATIONS = [
  "can_view",
  "can_edit",
  "can_manage",
] as const satisfies readonly AuthzRelation[];

const nobody = (org: string): OrganizationAccess => ({
  view: false,
  edit: false,
  manage: false,
  area: robotsExemptionsArea(org),
});

/** 名乗りの組織ごとの、例外の閲覧・編集・管理と、区分の名。組織が無ければ訊かずに空。 */
const robotsExemptionsAccess = async (
  authzdesk: Authzdesk,
  identity: Identity,
): Promise<RobotsExemptionsAccess> => {
  // 機械の主体は訊かない (authzdesk に機械の主体の型が無い。`api/robots-exemptions.ts` の一覧と同じ)
  if (identity.machine === true) {
    return {
      state: "ok",
      organizations: Object.fromEntries(identity.organizations.map((org) => [org, nobody(org)])),
    };
  }
  if (identity.organizations.length === 0) return { state: "ok", organizations: {} };
  const subject = userSubjectOf(identity);
  const answer = await authzdesk.checkBatch(
    identity.organizations.flatMap((org) =>
      RELATIONS.map((relation) => ({ subject, relation, area: robotsExemptionsArea(org) })),
    ),
  );
  if (answer.state !== "ok") return { state: answer.state };
  if (answer.items.some((item) => item.kind === "error")) return { state: "unavailable" };
  const allowed = (org: number, relation: number) =>
    answer.items[org * RELATIONS.length + relation]?.kind === "allowed";
  return {
    state: "ok",
    organizations: Object.fromEntries(
      identity.organizations.map((org, index) => [
        org,
        {
          ...nobody(org),
          view: allowed(index, 0),
          edit: allowed(index, 1),
          manage: allowed(index, 2),
        },
      ]),
    ),
  };
};

export const registerMeRoute = (app: FastifyInstance, deps: MeRouteDeps): void => {
  const { fga, authzdesk, resolveIdentity } = deps;

  app.get("/api/me", async (request, reply) => {
    const identity = await resolveIdentity(request);
    if (!identity) return unauthorized(reply);
    return reply.code(200).send({
      subject: identity.subject,
      organizations: identity.organizations,
      canSubmit: await maySubmit(fga, identity),
      // 読める名前・どの app client から来たか・機械か (CAPTURE-450)。クロールの行に残るのと同じ物。分からなければ null
      name: identity.name ?? null,
      client: identity.client ?? null,
      machine: identity.machine === true,
      robotsExemptions: await robotsExemptionsAccess(authzdesk, identity),
    });
  });
};
