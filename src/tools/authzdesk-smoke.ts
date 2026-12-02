#!/usr/bin/env node
/**
 * capture-ledger の authzdesk のクライアント (`authz/authzdesk.ts` の `authzdeskAt`) を、本物の authzdesk に当てる
 * (CAPTURE-509 段 7a)。
 *
 * 単体の試験 (`test/authzdesk-client.test.ts`・`test/routes-robots-exemptions.test.ts`) の authzdesk は、言われた答えを
 * 返す代役で、**許す・許さないを決めているのは代役のほう** (tasks/lessons.md「偽物で作った制約は、本物の制約の
 * 証拠にならない」)。本物の authzdesk が、登録した管理者に can_edit を許し、ほかの主体に許さないこと、一括の答えの
 * 形 (項目の誤りを含む) をクライアントが読めること、違う鍵 (401) を許すと読まないことを見るのは、ここだけ。
 *
 *   1. 組の管理者 (`user:idp/smoke-manager`) の can_edit (`webcapture/acme/robots-exemptions`) → allowed
 *   2. 組の管理者の can_manage → allowed、登録の無い主体の can_manage → denied (`/api/me` の manage。CAPTURE-522)
 *   3. 登録の無い主体の can_edit → denied
 *   4. 一括 [名に使えない区分・管理者の can_view・よその使い手の区分] → [denied・allowed・error (errors.foreignArea)]。
 *      1 つ目は送らずに denied、3 つ目は authzdesk が項目の誤りで返す。順が保たれること
 *   5. 閉じたポートを指したクライアント → unavailable
 *   6. 違う鍵 → unavailable (401 を許すとは読まない)
 *
 * 宛先と鍵は API と同じ変数 (`CAPTURE_LEDGER_AUTHZDESK_URL`・`CAPTURE_LEDGER_AUTHZDESK_KEY`) で渡す。authzdesk の側の
 * 登録 (`app add webcapture`・`tenant add webcapture/acme`・`area add webcapture/acme/robots-exemptions`・
 * `manager add webcapture/acme user:idp/smoke-manager`・`key issue webcapture`) は済ませておくこと。CI の job
 * `authzdesk` (`.github/workflows/ci.yaml`) が、使い捨ての OpenFGA と authzdesk を起こして登録し、これを走らせる。
 *
 *   CAPTURE_LEDGER_AUTHZDESK_URL=http://127.0.0.1:18855 CAPTURE_LEDGER_AUTHZDESK_KEY=… pnpm run authzdesk:smoke
 *
 * **共有の authzdesk (127.0.0.1:8805) には向けない** —— 上の登録が要るので、使い捨ての物にだけ当てる。
 * 書くものは無い (訊くだけ)。どれか 1 つでも期待と違えば、全部を並べてから終了コード 1。
 */
import {
  authzdeskAt,
  robotsExemptionsArea,
  userSubjectOf,
  type AuthzBatch,
  type AuthzCheck,
} from "../authz/authzdesk.js";
import { optional } from "./env.js";

const base = optional("CAPTURE_LEDGER_AUTHZDESK_URL", "");
const key = optional("CAPTURE_LEDGER_AUTHZDESK_KEY", "");
if (base === "" || key === "") {
  console.error(
    "CAPTURE_LEDGER_AUTHZDESK_URL と CAPTURE_LEDGER_AUTHZDESK_KEY が要る。使い捨ての authzdesk を指して走らせること",
  );
  process.exit(1);
}

const results: { name: string; ok: boolean; detail: string }[] = [];
const check = (name: string, ok: boolean, detail: unknown) => {
  results.push({ name, ok, detail: JSON.stringify(detail) });
};
const same = (actual: AuthzCheck | AuthzBatch, expected: AuthzCheck | AuthzBatch) =>
  JSON.stringify(actual) === JSON.stringify(expected);

const area = robotsExemptionsArea("acme");
const manager = userSubjectOf({ subject: "smoke-manager" });
const stranger = userSubjectOf({ subject: "smoke-stranger" });
const desk = authzdeskAt({ base, key });

const managerEdit = await desk.check({ subject: manager, relation: "can_edit", area });
check(
  "組の管理者は can_edit を許される",
  same(managerEdit, { state: "ok", item: { kind: "allowed" } }),
  managerEdit,
);

// 例外の画面が authzdesk へのリンクを出し分ける問い (`/api/me` の manage。CAPTURE-522)
const managerManage = await desk.check({ subject: manager, relation: "can_manage", area });
check(
  "組の管理者は can_manage を許される",
  same(managerManage, { state: "ok", item: { kind: "allowed" } }),
  managerManage,
);

const strangerManage = await desk.check({ subject: stranger, relation: "can_manage", area });
check(
  "登録の無い主体は can_manage を許されない",
  same(strangerManage, { state: "ok", item: { kind: "denied" } }),
  strangerManage,
);

const strangerEdit = await desk.check({ subject: stranger, relation: "can_edit", area });
check(
  "登録の無い主体は can_edit を許されない",
  same(strangerEdit, { state: "ok", item: { kind: "denied" } }),
  strangerEdit,
);

const batch = await desk.checkBatch([
  // 組の名に空白: authzdesk の pattern に合わないので送らない
  { subject: manager, relation: "can_view", area: robotsExemptionsArea("Acme Corp") },
  { subject: manager, relation: "can_view", area },
  // よその使い手の区分: authzdesk が項目の誤り (errors.foreignArea) で返す
  { subject: manager, relation: "can_view", area: "pagetray/acme/robots-exemptions" },
]);
check(
  "一括は問いの順に答え、名に使えない区分は denied・よその使い手の区分は項目の誤り",
  same(batch, {
    state: "ok",
    items: [{ kind: "denied" }, { kind: "allowed" }, { kind: "error", code: "errors.foreignArea" }],
  }),
  batch,
);

// 1 番は誰も待たないポート (tcpmux)。runner でも手元でも開いていない
const closed = await authzdeskAt({ base: "http://127.0.0.1:1", key }).check({
  subject: manager,
  relation: "can_edit",
  area,
});
check("閉じたポートは unavailable", same(closed, { state: "unavailable" }), closed);

const wrongKey = await authzdeskAt({ base, key: `${key}-wrong` }).check({
  subject: manager,
  relation: "can_edit",
  area,
});
check(
  "違う鍵 (401) は許すと読まず unavailable",
  same(wrongKey, { state: "unavailable" }),
  wrongKey,
);

for (const { name, ok, detail } of results) {
  console.log(`${ok ? "✓" : "✗"} ${name}${ok ? "" : ` —— ${detail}`}`);
}
const failed = results.filter((result) => !result.ok).length;
if (failed > 0) {
  console.error(`\n${String(failed)} 件が期待と違う (${String(results.length)} 件中)`);
  process.exit(1);
}
console.log(`✓ authzdesk smoke: ${String(results.length)} 件とも期待どおり (${base})`);
