#!/usr/bin/env node
/**
 * 再生の確かめ (CAPTURE-512) の store と周回を、本物の Postgres に当てる (CI の check の job)。
 *
 * `for update skip locked`・2 つの process が同じ取り込みを選んだ時の `on conflict`・試行の id を照らす書き込み・
 * 「ほかが済んでいる時だけ失敗にする」決まり・表の CHECK は、試験の記録する DB では確かめられない。サービスと保管庫は
 * 作り物で、時計は進めて使う。自分の組織 (smoke-<pid>) のアーカイブだけを足して、最後に消す。
 * **使い捨ての DB を指して走らせること** —— 拾う SQL はほかの組織の取り込みも拾う。
 */
import { randomUUID } from "node:crypto";

import type { S3Client } from "@aws-sdk/client-s3";
import { sql } from "kysely";

import { createS3Client } from "../archive/s3.js";
import { createKyselyClient } from "../db/kysely.js";
import type { CheckOutcome, FidelityAnswer } from "../fidelity/client.js";
import { fidelityReadsOf } from "../fidelity/reads.js";
import { failedByError, fidelityStoreOf, newestVersion, reopenFailed } from "../fidelity/store.js";
import { tickFidelity, type FidelityTick } from "../fidelity/worker.js";

const databaseUrl = process.env["DATABASE_URL"];
if (!databaseUrl) {
  console.error("DATABASE_URL が無い。使い捨ての DB を指して走らせること");
  process.exit(1);
}

const db = createKyselyClient(databaseUrl);
const store = fidelityStoreOf(db);
const org = `smoke-${String(process.pid)}`;
const results: { name: string; ok: boolean; detail: string }[] = [];
const check = (name: string, ok: boolean, detail: unknown = "") => {
  results.push({ name, ok, detail: typeof detail === "string" ? detail : JSON.stringify(detail) });
};

// 本物の取り込みと混ざらないように、ずっと先の時刻を使う
const BASE = new Date("2999-01-01T00:00:00.000Z").getTime();
const at = (seconds: number) => new Date(BASE + seconds * 1000);
const SINCE = at(0);
const LEASE = 180_000;
/** バージョンごとに場面を分ける (前の場面の行が、次の場面に混ざらない)。 */
const versionOf = (scene: string) => ({ viewer: `${org}-${scene}`, judge: 1 });

const insertArchive = async (capturedAt: Date): Promise<string> => {
  const id = randomUUID();
  const taskId = randomUUID();
  await sql`
    insert into capture_submissions (task_id, org_id, submitted_by) values (${taskId}, ${org}, 'smoke')`.execute(
    db,
  );
  await sql`
    insert into archives (id, task_id, bucket, object_key, source_url, captured_at)
    values (${id}, ${taskId}, 'smoke', ${`${org}/${id}.wacz`}, 'https://site.test/', ${capturedAt.toISOString()})`.execute(
    db,
  );
  return id;
};
const rowOf = async (archiveId: string, viewer: string) =>
  db
    .selectFrom("archiveFidelityChecks")
    .selectAll()
    .where("archiveId", "=", archiveId)
    .where("viewer", "=", viewer)
    .executeTakeFirst();

const answer = (over: Partial<FidelityAnswer> = {}): FidelityAnswer => ({
  verdict: "same",
  reason: null,
  differentPixels: 0,
  comparedRatio: 0.98,
  differentRatio: 0,
  failedRequests: 1,
  capture: { offset: 5_000_000_000, length: 42 },
  details: { browser: { captured: "Chrome/156", replayed: "Chrome/156" } },
  pictures: {},
  ...over,
});
const finished = { answer: answer(), replayKey: "k", diffKey: null };

/** 作り物のサービスと時計で、周回を回す。`reply` が、取り込みの id から答えを決める。 */
const worker = (scene: string, reply: (archiveId: string) => CheckOutcome) => {
  let clock = 0;
  const deps = {
    store,
    client: {
      status: () => Promise.resolve({ version: versionOf(scene), chromium: true }),
      check: ({ waczUrl }: { waczUrl: string }) => {
        clock += 5;
        return Promise.resolve(reply(/([0-9a-f-]{36})\.wacz/.exec(waczUrl)?.[1] ?? ""));
      },
    },
    s3: { send: () => Promise.resolve({}) } as unknown as S3Client,
    presignS3: createS3Client({
      endpoint: "http://store.test:8333",
      region: "us-east-1",
      bucket: "smoke",
      accessKeyId: "id",
      secretAccessKey: "secret",
      forcePathStyle: true,
    }),
    since: SINCE,
    now: () => at(1000 + clock),
  };
  return {
    /** 30 秒おきに `rounds` 周。 */
    run: async (rounds: number): Promise<FidelityTick[]> => {
      const ticks: FidelityTick[] = [];
      for (let i = 0; i < rounds; i++) {
        ticks.push(await tickFidelity(deps, new AbortController().signal));
        clock += 30;
      }
      return ticks;
    },
  };
};
const down: CheckOutcome = { kind: "refused", status: 502, error: "wacz-forbidden" };

try {
  // 決めた時刻の直前・同時・直後。後ろの 2 つだけを拾う
  const old = await insertArchive(at(-0.001));
  const first = await insertArchive(at(0));
  const second = await insertArchive(at(1));
  const third = await insertArchive(at(2));

  // ── 拾う順と範囲 ───────────────────────────────────────
  {
    const version = versionOf("order");
    const claims = [];
    for (let i = 0; i < 4; i++) claims.push(await store.claim(version, SINCE, at(10), LEASE));
    check(
      "決めた時刻から後の取り込みを、撮り終えた順に 1 件ずつ拾う",
      JSON.stringify(claims.map((claim) => claim?.archiveId)) ===
        JSON.stringify([first, second, third, undefined]),
      claims,
    );
    check(
      "拾った 1 件は、組織と WACZ の在り処を持つ",
      claims[0]?.orgId === org &&
        claims[0].bucket === "smoke" &&
        claims[0].objectKey === `${org}/${first}.wacz`,
      claims[0],
    );
    check(
      "期限の内は、同じ物を拾わない。過ぎれば、落ちた回に数え、1 分後に拾い直す",
      (await store.claim(version, SINCE, at(10 + 179), LEASE)) === undefined &&
        (await store.claim(version, SINCE, at(10 + 181), LEASE)) === undefined &&
        (await store.claim(version, SINCE, at(10 + 181 + 60), LEASE))?.archiveId === first &&
        (await rowOf(first, version.viewer))?.attempts === 1,
    );
    const next = versionOf("order-next");
    check(
      "バージョンが上がると、済んでいない前のバージョンの行ではなく、今のバージョンで初めから拾う",
      (await store.claim(next, SINCE, at(500), LEASE))?.version.viewer === next.viewer,
    );
  }

  // ── 2 つの process ───────────────────────────────────────
  {
    const version = versionOf("race");
    const other = createKyselyClient(databaseUrl);
    try {
      const stores = [store, fidelityStoreOf(other), store, fidelityStoreOf(other)];
      const claims = await Promise.all(stores.map((s) => s.claim(version, SINCE, at(10), LEASE)));
      const ids = claims.flatMap((claim) => (claim === undefined ? [] : [claim.archiveId]));
      check(
        "同じ時に拾っても、同じ取り込みを 2 重に拾わず、負けた方は次を拾う",
        ids.length === 3 && new Set(ids).size === 3,
        ids,
      );
      // 期限が切れた物を、同じ時に拾い直す
      const again = [];
      for (const seconds of [500, 560]) {
        again.push(
          ...(await Promise.all(stores.map((s) => s.claim(version, SINCE, at(seconds), LEASE)))),
        );
      }
      const reclaimed = again.flatMap((claim) => (claim === undefined ? [] : [claim.archiveId]));
      const rows = await Promise.all([first, second, third].map((id) => rowOf(id, version.viewer)));
      check(
        "期限の切れた行も、2 重に数えず、2 重に拾わない",
        new Set(reclaimed).size === reclaimed.length &&
          reclaimed.length > 0 &&
          rows.every((row) => row?.attempts === 1),
        { reclaimed, attempts: rows.map((row) => row?.attempts) },
      );
    } finally {
      await other.destroy();
    }
  }

  // ── 遅れて届いた前の試行 ───────────────────────────────────────
  {
    const version = versionOf("late");
    const old = await store.claim(version, SINCE, at(10), LEASE);
    // 期限が切れた所で数えられ (ここでは次の取り込みが拾われる)、1 分後に拾い直される
    await store.claim(version, SINCE, at(200), LEASE);
    const now = await store.claim(version, SINCE, at(260), LEASE);
    if (old === undefined || now === undefined) throw new Error("拾えなかった");
    check("期限が切れると、同じ取り込みを別の試行で拾う", old.archiveId === now.archiveId);
    const late = [
      await store.finish(old, finished, at(261)),
      await store.release(old, { at: at(261), error: null }, at(261)),
      await store.fail(old, { error: "late", terminal: true }, at(261)),
    ];
    const row = await rowOf(now.archiveId, version.viewer);
    check(
      "前の試行の済み・戻し・失敗は、どれも後の試行を書き換えない",
      JSON.stringify(late) === JSON.stringify([false, false, "lost"]) &&
        row?.state === "checking" &&
        row.attemptId === now.attemptId &&
        row.attempts === 1,
      { late, row },
    );
    const done = await store.finish(now, finished, at(262));
    const afterDone = await store.fail(now, { error: "late", terminal: true }, at(263));
    const kept = await rowOf(now.archiveId, version.viewer);
    check(
      "今の試行は済みにできる。済んだ後の失敗は当たらない",
      done && afterDone === "lost" && kept?.state === "done" && kept.verdict === "same",
      { done, afterDone, kept },
    );
    check(
      "判定・数・絵の在り処が、そのまま読める",
      kept?.captureOffset === "5000000000" &&
        kept.captureLength === 42 &&
        kept.comparedRatio === 0.98 &&
        kept.failedRequests === 1 &&
        kept.replayKey === "k" &&
        kept.diffKey === null &&
        kept.checkedAt?.getTime() === at(262).getTime() &&
        JSON.stringify(kept.details) === JSON.stringify(finished.answer.details),
      kept,
    );
  }

  // ── 1 件だけが落ち続ける ───────────────────────────────────────
  {
    const { viewer } = versionOf("one-bad");
    const ticks = await worker("one-bad", (id) =>
      id === first ? down : { kind: "answered", answer: answer() },
    ).run(90);
    const bad = await rowOf(first, viewer);
    check(
      "1 件だけが落ち続けると、後ろは初めの周で済み、その 1 件は 3 回で失敗になる",
      ticks[0]?.checked === 2 &&
        bad?.state === "failed" &&
        bad.attempts === 3 &&
        bad.error === "wacz-forbidden" &&
        (await rowOf(third, viewer))?.state === "done",
      { tick: ticks[0], bad },
    );
  }

  // ── サービスを落とす 1 件 ───────────────────────────────────────
  {
    const { viewer } = versionOf("crasher");
    const ticks = await worker("crasher", (id) =>
      id === first
        ? { kind: "no-answer", error: "unreachable" }
        : { kind: "answered", answer: answer() },
    ).run(90);
    const bad = await rowOf(first, viewer);
    check(
      "頼みの途中でサービスを落とす 1 件も、ほかが済む間に 3 回で失敗になる",
      ticks[0]?.stopped === "unreachable" &&
        ticks[1]?.checked === 2 &&
        bad?.state === "failed" &&
        bad.attempts === 3 &&
        bad.error === "unreachable",
      { ticks: ticks.slice(0, 2), bad },
    );
  }

  // ── この process ごと落とす 1 件 (答えを書けずに、期限が切れ続ける) ──────────────────
  {
    const version = versionOf("lost");
    const take = async (seconds: number) =>
      (await store.claim(version, SINCE, at(seconds), LEASE)) ?? { archiveId: undefined };
    const taken = [];
    /** 拾っただけで、何も書かない (first)。ほかは済みにする。 */
    for (const seconds of [10, 200, 261, 450, 751, 940]) {
      const claim = await take(seconds);
      taken.push(claim.archiveId);
      if (claim.archiveId === undefined || claim.archiveId === first) continue;
      await store.finish(claim, finished, at(seconds + 1));
    }
    const bad = await rowOf(first, version.viewer);
    check(
      "期限が切れ続ける 1 件も、ほかが済んでいれば 3 回で失敗になる",
      JSON.stringify(taken) === JSON.stringify([first, second, first, third, first, undefined]) &&
        bad?.state === "failed" &&
        bad.attempts === 3 &&
        bad.error === "lease-expired",
      { taken, bad },
    );
  }

  // ── 全部が落ち続ける ───────────────────────────────────────
  {
    const { viewer } = versionOf("outage");
    let broken = true;
    const service = worker("outage", () =>
      broken ? down : { kind: "answered", answer: answer() },
    );
    const ticks = await service.run(400);
    const during = await Promise.all([first, second, third].map((id) => rowOf(id, viewer)));
    check(
      "全部が落ち続ける間は、何回落ちても失敗にせず、続けて落ちた所で周を終える",
      during.every((row) => row?.state === "retry" && row.attempts > 3) &&
        ticks[0]?.stopped === "failures-in-a-row",
      { tick: ticks[0], during },
    );
    broken = false;
    await service.run(70);
    const after = await Promise.all([first, second, third].map((id) => rowOf(id, viewer)));
    check(
      "直れば、待ちの上限 (30 分) の内に全部が済む",
      after.every((row) => row?.state === "done" && row.error === null),
      after,
    );
  }

  // ── 失敗を戻す ───────────────────────────────────────
  {
    const version = versionOf("one-bad");
    const counted = (await failedByError(db)).filter((row) => row.viewer === version.viewer);
    check(
      "失敗を訳の語ごとに数える",
      counted.length === 1 && counted[0]?.count === 1 && counted[0].error === "wacz-forbidden",
      counted,
    );
    const none = await reopenFailed(db, version, ["wacz-not-found"], at(9_000));
    const otherVersion = await reopenFailed(db, versionOf("order"), ["wacz-forbidden"], at(9_000));
    const reopened = await reopenFailed(db, version, ["wacz-forbidden"], at(9_000));
    const row = await rowOf(first, version.viewer);
    check(
      "名指したバージョンと訳の失敗だけを、落ちた回数 0 で待ちへ戻す",
      none === 0 &&
        otherVersion === 0 &&
        reopened === 1 &&
        row?.state === "retry" &&
        row.attempts === 0,
      { none, otherVersion, reopened, row },
    );
    check(
      "最も新しいバージョンは、最も新しく作られた行のバージョン",
      (await newestVersion(db))?.viewer === versionOf("outage").viewer,
      await newestVersion(db),
    );
  }

  // ── 読む側 ───────────────────────────────────────
  {
    const before = versionOf("read-1");
    const after = versionOf("read-2");
    const taken = await store.claim(before, SINCE, at(10), LEASE);
    if (taken?.archiveId !== first) throw new Error("初めの 1 件を拾えなかった");
    await store.finish(
      taken,
      {
        answer: answer({
          verdict: "differs",
          reason: "pixels",
          details: { capturedPicture: { recordId: "<urn:uuid:1>", bytes: 9 } },
        }),
        replayKey: "r",
        diffKey: "d",
      },
      // ほかの場面の結果より後 (前のバージョンの内で、最も新しい物が出る)
      at(1_000_000),
    );
    const readsOf = (version: typeof before) =>
      fidelityReadsOf(db, { since: SINCE, version: () => version });
    const archives = [
      { id: old, capturedAt: at(-0.001) },
      { id: first, capturedAt: at(0) },
      { id: second, capturedAt: at(1) },
    ];
    const summaries = await readsOf(before).summaries([archives[0]!, archives[1]!]);
    check(
      "一覧の欄: 決めた時刻より前の物は入らず、済んだ物は判定を言う",
      summaries.size === 1 &&
        JSON.stringify(summaries.get(first)) ===
          JSON.stringify({ state: "done", verdict: "differs" }),
      [...summaries],
    );
    const current = await readsOf(before).detail(first);
    const stale = await readsOf(after).detail(first);
    check(
      "バージョンが上がると、確かめ直すまで前のバージョンの結果を current: false で言う",
      current?.current === true &&
        stale?.current === false &&
        stale.state === "done" &&
        stale.version?.viewer === before.viewer &&
        JSON.stringify(stale.pictures) === JSON.stringify(["capture", "replay", "diff"]),
      { current, stale },
    );
    const again = await store.claim(after, SINCE, at(20), LEASE);
    if (again?.archiveId !== first) throw new Error("今のバージョンで拾い直せなかった");
    await store.fail(again, { error: "wacz-unreadable", terminal: true }, at(21));
    const failedNow = await readsOf(after).detail(first);
    check(
      "今のバージョンで失敗すれば、前のバージョンの結果より先に、その失敗を言う",
      failedNow?.state === "failed" &&
        failedNow.current &&
        failedNow.error === "wacz-unreadable" &&
        failedNow.verdict === null &&
        (await readsOf(before).detail(first))?.state === "done",
      failedNow,
    );
    check(
      "無いアーカイブは undefined、決めた時刻より前の物は null",
      (await readsOf(after).detail(randomUUID())) === undefined &&
        (await readsOf(after).detail(old)) === null,
    );
    // 頼んだ記録の無いアーカイブは、周回が拾わない。「まだ」と言い続けない
    const orphan = await insertArchive(at(3));
    await sql`delete from capture_submissions where task_id = (select task_id from archives where id = ${orphan})`.execute(
      db,
    );
    check(
      "頼んだ記録の無いアーカイブは、確かめない物として null",
      (await readsOf(after).detail(orphan)) === null &&
        (await readsOf(after).summaries([{ id: orphan, capturedAt: at(3) }])).size === 0,
    );
    await sql`delete from archives where id = ${orphan}`.execute(db);
    const place = await readsOf(after).picture(first, taken.attemptId, "capture");
    check(
      "絵の在り処は、判定の出た試行の物だけ",
      place?.kind === "record" &&
        place.waczOffset === 5_000_000_000 &&
        place.recordId === "urn:uuid:1" &&
        (await readsOf(after).picture(first, taken.attemptId, "diff"))?.objectKey === "d" &&
        (await readsOf(after).picture(first, again.attemptId, "diff")) === undefined &&
        (await readsOf(after).picture(second, taken.attemptId, "diff")) === undefined,
      place,
    );
    const counts = await readsOf(after).counts();
    check(
      "待ちと失敗を、今のバージョンで数える",
      counts.waiting === 2 && counts.failed === 1,
      counts,
    );
    const unknown = await fidelityReadsOf(db, { since: SINCE, version: () => undefined }).detail(
      first,
    );
    check(
      "サービスに聞けていない間は、最も新しく作られた行のバージョンで答える",
      unknown?.state === "failed" && unknown.version?.viewer === after.viewer,
      unknown,
    );
  }

  // ── 取り込みと一緒に消える ───────────────────────────────────────
  await sql`delete from archives where id = ${third}`.execute(db);
  check(
    "取り込みを消すと、確かめの行も消える",
    (await rowOf(third, versionOf("late").viewer)) === undefined &&
      (await rowOf(third, versionOf("outage").viewer)) === undefined,
  );
} finally {
  // アーカイブを消すと、確かめの行も消える
  await sql`delete from archives where task_id in (select task_id from capture_submissions where org_id = ${org})`.execute(
    db,
  );
  await sql`delete from capture_submissions where org_id = ${org}`.execute(db);
  await db.destroy();
}

for (const { name, ok, detail } of results) {
  console.log(`${ok ? "✓" : "✗"} ${name}${ok ? "" : ` —— ${detail}`}`);
}
const failed = results.filter((result) => !result.ok).length;
if (failed > 0) {
  console.error(`\n${String(failed)} 件が期待と違う (${String(results.length)} 件中)`);
  process.exit(1);
}
console.log(
  `✓ fidelity smoke: ${String(results.length)} 件とも期待どおり (組織 ${org} の行は消した)`,
);
