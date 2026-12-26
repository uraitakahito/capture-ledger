#!/usr/bin/env node
/**
 * 段の報告の「ページを閉じる」と「帰属を書く」が 1 つのトランザクションであることを、本物の Postgres と本物の
 * route (`registerCrawlRoutes`) に当てる (t-e5bz)。
 *
 * 試験 (`test/routes-crawl-levels.test.ts`) は SQL を組むだけで流さないので、begin と commit の並びまでしか見られない。
 * **Postgres が本当に両方を戻すか**と、同じ段の鍵で報告し直すと通るかを見るのは、ここだけ。
 *
 *   1. 帰属の INSERT が落ちる (自分の組織の行だけで例外を投げる trigger を一時に張る) → 500。ページは閉じておらず
 *      task_id も無い・帰属の行も無い (両方とも残らない)・段の期限は手放されている
 *   2. trigger を外し、同じ鍵で同じ報告をもう 1 度 → 200。ページは閉じ、帰属の行が在る
 *   3. もう 1 度 → 最初の答えが返り、帰属の行は増えない
 *   1〜3 の報告は robots.txt の読みと当たった行 (CAPTURE-475・`055`) も運ぶ。1 の 500 では `crawl_robots`・
 *      `crawl_robots_lines` も残らず (ページを閉じるのと同じ取引)、2 で書かれ、判断のエンドポイント (`decisions`) とページのエンドポイント (`pages`)
 *      が本物の SQL で読み戻す (ホスト名の port を外す・段とホストで引く)。例外の行で外したページ (撮れた 1・撮れなかった 1) の
 *      束も当たった行で分け、行の `pages` の和が束の `pages + failed` と合う (例外の番号を字で比べて分ける)。最後にクロールを
 *      消すと、2 つの表も cascade で消える
 *   報告の前に、撮った時の robots.txt の本文 (`056`) を `PUT …/robots-txt/:sha256` で置き (2 度置いても 1 行)、報告の読みが
 *      その sha256 を指す。2 の後、本文を読むエンドポイントが同じ字を返し、ほかのクロールの id では 404。判断のエンドポイントの
 *      読みも sha256 と大きさを返す
 *   4. クロールの一覧の `scriptIds` (t-pj3r)。同じクロールの行の `capture_scripts` を `inline-close`・`autoscroll`・`autofetch`
 *      の順にして → `["autoscroll", "autofetch"]` (走った順のまま、このクロール専用の script を除く)。空の列 → `[]`。
 *      一覧は `capture_scripts` から SQL で id だけを取る副問い合わせで、試験 (`test/routes-crawls.test.ts`) の偽 DB は流さない
 *
 * 1 つ目が通らない (ページだけ閉じて task_id が残る) なら、2 つの書き込みが別々に戻っている。
 *
 * CI の check job が、migration を当てた後に走らせる (`.github/workflows/ci.yaml`)。手元でも走る:
 *
 *   pnpm run build:tools && DATABASE_URL=postgres://… node dist/tools/level-report-smoke.js
 *
 * 向ける DB は使い捨ての物にすること。走行中のクロールは 1 本しか置けない (`crawls_single_active_idx`) ので、
 * 走っているクロールの在る DB では最初の INSERT で止まる。自分の組織 (`smoke-<pid>`) の、クロール 1 本とその
 * ページ・段・帰属だけを足して、最後に消す (trigger と関数も)。どれか 1 つでも期待と違えば、全部を並べてから
 * 終了コード 1。
 */
import { createHash, randomUUID } from "node:crypto";

import Fastify from "fastify";
import { sql } from "kysely";

import { registerCrawlRoutes, type CrawlRouteDeps } from "../api/crawls.js";
import { parseCaptureFormats } from "../config/capture-formats.js";
import { createKyselyClient } from "../db/kysely.js";

const databaseUrl = process.env["DATABASE_URL"];
if (!databaseUrl) {
  console.error("DATABASE_URL が無い。使い捨ての DB を指して走らせること");
  process.exit(1);
}

const db = createKyselyClient(databaseUrl);
const org = `smoke-${String(process.pid)}`;
const crawlId = randomUUID();
const levelKey = randomUUID();
const taskId = randomUUID();
const seed = "https://site.test/hub";
// robots.txt が断ったページ (`055`)。当たった行は 3 行目、組の頭は 1 行目
const hidden = "https://site.test/hidden";
// 撮った時の robots.txt の本文 (`056`)。走らせるたびに字を替え (pid)、ほかの走りの本文の行に触らない。3 行目と 4 行目が断る
const robotsBody = `User-agent: *\n# level-report-smoke ${String(process.pid)}\nDisallow: /hidden\nDisallow: /exempt/\n`;
const robotsSha = createHash("sha256").update(Buffer.from(robotsBody, "utf8")).digest("hex");
// robots.txt が断ったが、例外の行で外したページ。撮れた 1 本と撮れなかった 1 本。当たった行は 4 行目
const exemptCaptured = "https://site.test/exempt/a";
const exemptFailed = "https://site.test/exempt/b";
let exemptionId = "";
const fetchedAt = "2026-12-26T10:00:00.000Z";
// 識別子に使うので pid だけを足す (数字)
const fn = sql.raw(`level_report_smoke_fail_${String(process.pid)}`);
const trigger = sql.raw(`level_report_smoke_fail_${String(process.pid)}`);

const results: { name: string; ok: boolean; detail: string }[] = [];
const check = (name: string, ok: boolean, detail = "") => {
  results.push({ name, ok, detail });
};

const app = Fastify({ logger: false, ajv: { customOptions: { removeAdditional: false } } });
registerCrawlRoutes(app, {
  db,
  fga: { check: () => Promise.resolve({ allowed: true }) },
  resolveIdentity: () => Promise.resolve({ subject: "smoke", organizations: [org] }),
  dispatch: () => Promise.resolve(undefined),
  // 深さ 0 で終わるクロールなので次の段は無い。締めた後の合本も書かない
  levels: { bundleAfterClose: () => Promise.resolve(), dispatchLevel: () => undefined },
  // 報告は manifest を書けなかったと言うので、保管庫は読まない
  s3: {},
  bucket: "smoke",
  capture: parseCaptureFormats("wacz", false),
  writeReplayBundle: () => Promise.resolve(undefined),
} as unknown as CrawlRouteDeps);
await app.ready();

const report = () =>
  app.inject({
    method: "POST",
    url: `/api/crawls/${crawlId}/pages`,
    headers: { "idempotency-key": levelKey },
    payload: {
      depth: 0,
      compiled: { typescript: "6.0.3", hostTypes: "v0.2.0", scripts: [] },
      results: [
        {
          url: seed,
          status: "captured",
          taskId,
          manifestError: "level-report-smoke: no manifest",
        },
        { url: hidden, status: "skipped", skipReason: "robots", robotsLine: 3 },
        { url: exemptCaptured, status: "captured", robotsExemptionId: exemptionId, robotsLine: 4 },
        {
          url: exemptFailed,
          status: "failed",
          skipReason: "timeout",
          robotsExemptionId: exemptionId,
          robotsLine: 4,
        },
      ],
      robots: [
        {
          host: "site.test",
          origin: "https://site.test",
          outcome: "fetched",
          httpStatus: 200,
          fetchedAt,
          userAgent: "level-report-smoke",
          token: "*",
          bodySha256: robotsSha,
          bodyBytes: Buffer.byteLength(robotsBody),
          truncated: false,
          lines: [
            { line: 3, rule: "Disallow: /hidden", groupLine: 1, agents: "User-agent: *" },
            { line: 4, rule: "Disallow: /exempt/", groupLine: 1, agents: "User-agent: *" },
          ],
        },
      ],
    },
  });
const robotsCounts = async () =>
  (
    await sql<{ reads: number; lines: number }>`
      select (select count(*)::int from crawl_robots where crawl_id = ${crawlId}) as reads,
             (select count(*)::int from crawl_robots_lines where crawl_id = ${crawlId}) as lines`.execute(
      db,
    )
  ).rows[0];

const page = async () =>
  (
    await sql<{ state: string; taskId: string | null }>`
      select state, task_id from crawl_pages where crawl_id = ${crawlId} and url = ${seed}`.execute(
      db,
    )
  ).rows[0];
const submissions = async () =>
  (
    await sql<{ n: number }>`
      select count(*)::int as n from capture_submissions where task_id = ${taskId}`.execute(db)
  ).rows[0]?.n;

try {
  await sql`
    insert into crawls (id, seeds, rules, max_depth, max_pages, per_host_delay_ms, host_parallelism, org_id,
      requested_by, state, started_at)
    values (${crawlId}, ${[seed]}, '[{"follow":"same-origin"}]', 0, 1, 0, 1, ${org}, 'smoke',
      'running', now())`.execute(db);
  await sql`
    insert into crawl_pages (crawl_id, url, depth, host, state)
    values (${crawlId}, ${seed}, 0, 'site.test', 'pending'), (${crawlId}, ${hidden}, 0, 'site.test', 'pending'),
      (${crawlId}, ${exemptCaptured}, 0, 'site.test', 'pending'),
      (${crawlId}, ${exemptFailed}, 0, 'site.test', 'pending')`.execute(db);
  exemptionId =
    (
      await sql<{ id: string }>`
        insert into robots_exemptions (org_id, host, path_pattern, scope, user_agent, reason, created_by, expires_at)
        values (${org}, 'site.test', '/exempt/', 'links', 'BrowserHive/1.0 (+https://site.test/bot)',
          'level-report-smoke', 'smoke', now() + interval '1 day')
        returning id::text`.execute(db)
    ).rows[0]?.id ?? "";
  await sql`
    insert into crawl_levels (crawl_id, depth, job_id, state, args)
    values (${crawlId}, 0, ${levelKey}, 'accepted', '{}')`.execute(db);

  // ── 0. 撮った時の robots.txt の本文を置く (`056`)。2 度置いても 1 行 ────────────────
  const putBody = () =>
    app.inject({
      method: "PUT",
      url: `/api/crawls/${crawlId}/robots-txt/${robotsSha}`,
      headers: { "content-type": "text/plain; charset=utf-8" },
      payload: robotsBody,
    });
  const firstPut = await putBody();
  const secondPut = await putBody();
  const storedBodies = (
    await sql<{
      n: number;
    }>`select count(*)::int as n from robots_txt_bodies where sha256 = ${robotsSha}`.execute(db)
  ).rows[0]?.n;
  check(
    "robots.txt の本文を置ける。2 度置いても 1 行",
    firstPut.statusCode === 200 && secondPut.statusCode === 200 && storedBodies === 1,
    `${String(firstPut.statusCode)} ${String(secondPut.statusCode)} ${String(storedBodies)}`,
  );

  // ── 1. 帰属の INSERT を落とす ───────────────────────────────────────────
  await sql`
    create function ${fn}() returns trigger language plpgsql as $$
    begin
      -- ページの行がもう閉じて見える時だけ落とす。同じトランザクションの中で先に閉じていれば見え、その後の
      -- rollback でページが pending に戻る。帰属を先に別の文で書く形 (ページを閉じる前) では投げないので、場面 1 は赤くなる
      if new.org_id = ${sql.lit(org)}
         and exists (select 1 from crawl_pages where task_id = new.task_id and state <> 'pending') then
        raise exception 'level-report-smoke: the attribution insert fails';
      end if;
      return new;
    end $$`.execute(db);
  try {
    await sql`
      create trigger ${trigger} before insert on capture_submissions
      for each row execute function ${fn}()`.execute(db);
    const failed = await report();
    check("帰属を書けなければ 500", failed.statusCode === 500, String(failed.statusCode));
  } finally {
    await sql`drop trigger if exists ${trigger} on capture_submissions`.execute(db);
  }
  const afterFail = await page();
  check(
    "ページは閉じておらず、task_id も残らない (帰属と一緒に戻った)",
    afterFail?.state === "pending" && afterFail.taskId === null,
    JSON.stringify(afterFail),
  );
  check("帰属の行も無い", (await submissions()) === 0);
  const robotsAfterFail = await robotsCounts();
  check(
    "robots.txt の読みと当たった行も残らない (ページを閉じるのと同じ取引)",
    robotsAfterFail?.reads === 0 && robotsAfterFail.lines === 0,
    JSON.stringify(robotsAfterFail),
  );
  // 期限は route が Node の時計で書き、ここは Postgres の時計で比べる。2 つがずれても (Apple Container の VM の
  // 時計など) 読み違えないよう、手放した (今) と 2 分の期限を見分けられる幅 (1 分) で見る
  const lease = (
    await sql<{ state: string; released: boolean }>`
      select state, lease_until < now() + interval '1 minute' as released from crawl_levels
       where crawl_id = ${crawlId} and depth = 0`.execute(db)
  ).rows[0];
  check(
    "段は報告中のまま、期限は手放されている (再試行が 2 分を待たずに取り直せる)",
    lease?.state === "reporting" && lease.released,
    JSON.stringify(lease),
  );

  // ── 2. 同じ鍵で報告し直す ────────────────────────────────────────────
  const retried = await report();
  check(
    "同じ鍵の再試行は 200",
    retried.statusCode === 200,
    `${String(retried.statusCode)} ${retried.body}`,
  );
  const afterRetry = await page();
  check(
    "再試行でページが閉じ、task_id が書かれる",
    afterRetry?.state === "captured" && afterRetry.taskId === taskId,
    JSON.stringify(afterRetry),
  );
  const attributed = (
    await sql<{ orgId: string; submittedBy: string; manifestError: string | null }>`
      select org_id, submitted_by, manifest_error from capture_submissions where task_id = ${taskId}`.execute(
      db,
    )
  ).rows[0];
  check(
    "再試行で帰属の行が書かれる (組織・依頼者はクロールの行から)",
    attributed?.orgId === org && attributed.submittedBy === "smoke",
    JSON.stringify(attributed),
  );
  const robotsAfterRetry = await robotsCounts();
  check(
    "再試行で robots.txt の読みが 1 行、当たった行が 2 行書かれる",
    robotsAfterRetry?.reads === 1 && robotsAfterRetry.lines === 2,
    JSON.stringify(robotsAfterRetry),
  );

  // 判断のエンドポイント: 見送りの束に当たった行、段とホストの読み (ホスト名は port を外す)
  const decided = (
    await app.inject({ method: "GET", url: `/api/crawls/${crawlId}/decisions` })
  ).json<{
    robots: { hostname: string; pages: number; lines: Record<string, unknown>[] }[];
    robotsFetches: Record<string, unknown>[];
  }>();
  const line = decided.robots[0]?.lines[0];
  check(
    "判断のエンドポイントが、見送りの束に当たった行を返す",
    decided.robots.length === 1 &&
      decided.robots[0]?.pages === 1 &&
      JSON.stringify(line) ===
        JSON.stringify({
          line: 3,
          rule: "Disallow: /hidden",
          groupLine: 1,
          agents: "User-agent: *",
          token: "*",
          bodySha256: robotsSha,
          pages: 1,
          samples: [hidden],
        }),
    JSON.stringify(decided.robots),
  );
  // 本文を読むエンドポイント: そのクロールの読みが指す本文を字のまま返し、ほかのクロールの id では 404
  const readBody = await app.inject({
    method: "GET",
    url: `/api/crawls/${crawlId}/robots-txt/${robotsSha}`,
  });
  const otherCrawl = await app.inject({
    method: "GET",
    url: `/api/crawls/${randomUUID()}/robots-txt/${robotsSha}`,
  });
  check(
    "本文を読むエンドポイントが、置いた本文を字のまま返し、ほかのクロールの id では 404",
    readBody.statusCode === 200 && readBody.body === robotsBody && otherCrawl.statusCode === 404,
    `${String(readBody.statusCode)} ${String(otherCrawl.statusCode)}`,
  );

  // 例外の束: 撮れた 1・撮れなかった 1 を、外した行 (4 行目) の 1 つにまとめる。行の pages の和は pages + failed
  const overriddenOf = (
    await app.inject({ method: "GET", url: `/api/crawls/${crawlId}/decisions` })
  ).json<{
    robotsOverridden: {
      exemptionId: string;
      pages: number;
      failed: number;
      lines: { line: number | null; pages: number }[];
    }[];
  }>().robotsOverridden;
  const lifted = overriddenOf[0];
  check(
    "判断のエンドポイントが、例外の束を外した行で分け、行の pages の和が pages + failed と合う",
    overriddenOf.length === 1 &&
      lifted?.exemptionId === exemptionId &&
      lifted.pages === 1 &&
      lifted.failed === 1 &&
      lifted.lines.length === 1 &&
      lifted.lines[0]?.line === 4 &&
      lifted.lines[0].pages === 2,
    JSON.stringify(overriddenOf),
  );
  const read = decided.robotsFetches[0];
  check(
    "判断のエンドポイントが、段とホストの読みを返す",
    decided.robotsFetches.length === 1 &&
      read?.["hostname"] === "site.test" &&
      read["outcome"] === "fetched" &&
      read["httpStatus"] === 200 &&
      read["bodySha256"] === robotsSha &&
      read["bodyBytes"] === Buffer.byteLength(robotsBody) &&
      read["truncated"] === false &&
      new Date(String(read["fetchedAt"])).toISOString() === fetchedAt,
    JSON.stringify(decided.robotsFetches),
  );

  // ページのエンドポイント: 見送ったページの当たった行。撮ったページは null
  const listedPages = (
    await app.inject({ method: "GET", url: `/api/crawls/${crawlId}/pages` })
  ).json<{
    pages: { url: string; robotsMatch: unknown }[];
  }>().pages;
  const matchOf = (url: string) => listedPages.find((p) => p.url === url)?.robotsMatch;
  check(
    "ページのエンドポイントが、見送ったページの当たった行を返し、撮ったページは null",
    JSON.stringify(matchOf(hidden)) ===
      JSON.stringify({
        line: 3,
        rule: "Disallow: /hidden",
        groupLine: 1,
        agents: "User-agent: *",
        token: "*",
        bodySha256: robotsSha,
      }) && matchOf(seed) === null,
    JSON.stringify(listedPages),
  );

  // ── 3. もう 1 度 ─────────────────────────────────────────────────────
  const again = await report();
  check(
    "3 回目は最初の答えを返す",
    again.statusCode === 200 && again.body === retried.body,
    `${String(again.statusCode)} ${again.body}`,
  );
  check("帰属の行は増えない", (await submissions()) === 1);
  const robotsAgain = await robotsCounts();
  check(
    "robots.txt の読みと当たった行も増えない",
    robotsAgain?.reads === 1 && robotsAgain.lines === 2,
    JSON.stringify(robotsAgain),
  );

  // ── 4. クロールの一覧の scriptIds ───────────────────────────────────────
  const listed = async () =>
    (await app.inject({ method: "GET", url: "/api/crawls" }))
      .json<{ crawls: { crawlId: string; scriptIds: string[] }[] }>()
      .crawls.find((crawl) => crawl.crawlId === crawlId)?.scriptIds;
  const ran = [
    { id: "inline-close", version: 1, source: "document.querySelector('.banner')?.remove();" },
    { id: "autoscroll", version: 4, source: "/* autoscroll */" },
    { id: "autofetch", version: 3, source: "/* autofetch */" },
  ];
  await sql`update crawls set capture_scripts = ${JSON.stringify(ran)}::jsonb where id = ${crawlId}`.execute(
    db,
  );
  const ids = await listed();
  check(
    "一覧の scriptIds は走った順のまま、このクロール専用の script を除く",
    JSON.stringify(ids) === JSON.stringify(["autoscroll", "autofetch"]),
    JSON.stringify(ids),
  );
  await sql`update crawls set capture_scripts = '[]'::jsonb where id = ${crawlId}`.execute(db);
  const none = await listed();
  check("空の列の scriptIds は []", JSON.stringify(none) === "[]", JSON.stringify(none));
} finally {
  await app.close();
  await sql`drop trigger if exists ${trigger} on capture_submissions`.execute(db);
  await sql`drop function if exists ${fn}()`.execute(db);
  await sql`delete from capture_submissions where org_id = ${org}`.execute(db);
  await sql`delete from crawls where org_id = ${org}`.execute(db);
  // 例外の行はページが指している間は消せないので、クロールの後に消す
  await sql`delete from robots_exemptions where org_id = ${org}`.execute(db);
  // 本文はクロールより長く残す (cascade にしない) ので、この走りの本文を手で消す
  await sql`delete from robots_txt_bodies where sha256 = ${robotsSha}`.execute(db);
  // クロールを消すと、robots.txt の 2 つの表も消える (`055` の cascade。無いと上の delete が外部の鍵の違反で落ちる)
  const robotsAfterDelete = await robotsCounts();
  check(
    "クロールを消すと、robots.txt の読みと当たった行も消える",
    robotsAfterDelete?.reads === 0 && robotsAfterDelete.lines === 0,
    JSON.stringify(robotsAfterDelete),
  );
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
  `✓ level report smoke: ${String(results.length)} 件とも期待どおり (組織 ${org} の行は消した)`,
);
