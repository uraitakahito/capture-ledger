/**
 * クロールで取り込めたページを capture-ledger に載せる。**失敗の報告も一度は当たってみる。**
 *
 * ## なぜ要るのか
 *
 * クロールの経路は **`archives` に 1 行も書いていなかった**。当時 `admitArchive` を
 * 呼んでいたのは畳んだ CLI 経路 (client/run.ts) と `archive/reconcile.ts` だけで、
 * クロールは `crawl_pages` と `capture_submissions` にしか跡を残さない。実測でも、
 * 10 ページ取り込んだクロールに対して `archives` の該当行は 0 件だった。**この file が
 * 3 つ目の呼び出し元**になる。
 *
 * 結果として、クロールしたページは **`reconcile` を走らせるまで存在しない**
 * ことになっていた —— picker にも出ず、索引にも載らない。取り込んだ本人が
 * `archives` を書けるのに、掃除役の巡回を待っていた。
 *
 * ## 報告からは登録できない
 *
 * 段の報告が運ぶのは `taskId` と状態と manifest の置き場所だけで、`admitArchive` が要る
 * `CaptureResultReport` (成果物の在り処、`waczComplete`、署名、取り込み時刻) は
 * 入っていない。だから **S3 の manifest を、報告された鍵で読み直す**。鍵はこちらで
 * 組まない —— 書いた本人が応答で答えた場所を、flow がそのまま運んでくる。
 *
 * 同じ handler が `.links.json` を S3 から読んでいるので、経路は増えない。
 *
 * ## 失敗の報告も渡してよい
 *
 * 渡すのは「`taskId` を持つ全件」で、報告上の状態は問わない。報告は flow が
 * BrowserHive の答えをどう受け取ったかで、正本は BrowserHive 自身が成果物の隣に
 * 書く manifest —— 食い違えば manifest を採る。`failed` と報告されたページに
 * 成功の manifest が在れば、**取り込み自体は成功していて成果物は S3 に在る**。
 *
 * **flow が切った取り込みは、ここに来ない。** flow の deadline (capture-scheduler の `crawl_host`) を
 * 過ぎると、BrowserHive は `cancelled` の manifest を書くが、flow は答えを受け取っていないので、報告に
 * `taskId` も manifest の場所も載らない。`capture_submissions` の行も無く、reconcile も拾えない。
 *
 * 拾えたかどうかは `admittedUrls` が答える。呼ぶ側はそれを見て `crawl_pages` の
 * 状態を上げる —— そこまでやらないと、`archives` には在るのにクロールの記録では
 * 失敗している、という食い違いが残る。
 *
 * ## 取り込みのログの数も、ここで取る
 *
 * manifest を読むのはここなので、`log` の数 (`025`) も同じ所で取る。**`archives` に入るかどうかとは関わらない** ——
 * 時間切れや失敗の取り込みは WACZ を持たず `admitArchive` に弾かれるが、そのページにこそ読みたい行が在る。
 * だから数を取るのは `admitArchive` の前。返した数は、呼ぶ側が `crawl_pages` に書く。
 *
 * ## 入れたら、締める前に通す (CAPTURE-334)
 *
 * `admitArchive` は archive の行と権限の tuple を同じ取引で入れるが、tuple は `fga_outbox` に **積む** だけで、
 * OpenFGA へ届けるのは API のタイマー (5 秒おき) だった。段の報告は同じ要求の中でクロールを締めるので、締まってから
 * 届くまでの数秒、署名付き URL の要求 (`POST /api/archives/:id/url`) は 404 になった —— workbench は締まった直後に
 * 「WACZ」のリンクを出す。だから、この段で積んだ行を **名指して届け終わるまで待ってから** 返す。呼ぶ側は、その後で締める。
 *
 * **届かなくても投げない・待つのは 3 秒まで。** OpenFGA が応えない・遅い時は、行をタイマーに任せて先へ進む
 * (窓が今までの長さに戻るだけ)。届ける手は締め切りの後も裏で走りうるので、その後の誤りも warn で残すよう、
 * 競わせる前に受け手を付ける (`Promise.race` に入れない形に変えると、受け手の無い reject になりうる)。
 *
 * ## 無いものは飛ばす
 *
 * manifest が見つからない `taskId` は黙って飛ばす。BrowserHive が書き終える前に
 * 段が閉じることはありうるし、そのときは `reconcile` が後で拾う ——
 * 畳んだ CLI 経路が "Could not collect this capture; reconcile will retry" と
 * 言っていたのと同じ立場。
 * **ここで投げると、段の報告ごと 500 になって進行が止まる。** 記録が遅れることより
 * クロールが止まることのほうが重い。
 */
import type { Kysely } from "kysely";
import type { S3Client } from "@aws-sdk/client-s3";
import { logCountsOf, readManifest } from "../archive/manifest.js";
import { getJsonObject } from "../archive/s3.js";
import type { OpenFgaClient } from "@openfga/sdk";
import { admitArchive } from "../archive/admit.js";
import { deliverOutboxRows } from "../fga/outbox-worker.js";
import type { Database, LogCounts } from "../db/database.js";
import { createChildLogger } from "../logger.js";

const log = createChildLogger({ module: "crawl-admit-level" });

/** 段の報告のうち、capture-ledger に載せうるもの。 */
export interface CapturedPage {
  taskId: string;
  url: string;
  /**
   * 報告が運んだ manifest の鍵 (bucket を除く)。書けなかった、または capture-ledger に読めない場所
   * だった取り込みには無い (`archive/manifest.ts` の `manifestOutcome`)。
   */
  manifestKey: string | null;
}

/**
 * 入れた行を届ける手を待つ長さ。タイマーの間隔 (5 秒) より短く —— それより長く待つなら、待つ値打ちが無い。
 * 錠を待つ長さ (`outbox-worker.ts` の 2 秒) より長く。
 */
export const DELIVER_DEADLINE_MS = 3_000;

export interface AdmitLevelOptions {
  db: Kysely<Database>;
  fga: OpenFgaClient;
  s3: S3Client;
  bucket: string;
  crawlId: string;
  orgId: string;
  requestedBy: string;
}

export interface AdmitLevelResult {
  /** capture-ledger に入った件数。 */
  registered: number;
  /**
   * **実際に成功していたと分かった URL。** 報告が `failed` でも、manifest が
   * 成功を語っていればここに入る。呼ぶ側はこれを見て記録を直す。
   */
  admittedUrls: string[];
  /**
   * 取り込みのログの数 (`025`)。taskId ごとに、manifest を読めて契約に照らせ、`log` を持っていた取り込みだけ。
   * **`archives` に入らなかった取り込みのぶんも在る** —— 数を取るのは `admitArchive` の前なので、WACZ の無い取り込み
   * (時間切れ・失敗・WACZ を頼まれていない) も数が残る。行が要るのは、むしろそちらのほう。
   * 呼ぶ側はこれを `crawl_pages.log_counts` に書く。
   */
  logCounts: Map<string, LogCounts>;
}

/**
 * 渡されたページを順に capture-ledger へ。
 *
 * `admitArchive` は `(bucket, object_key)` の unique で冪等なので、同じ段が
 * 二度報告されても増えない。**逐次で回す** —— 段あたり高々ホスト数ぶんで、
 * 並列にする理由が無い。
 */
export const admitLevel = async (
  pages: CapturedPage[],
  options: AdmitLevelOptions,
): Promise<AdmitLevelResult> => {
  let registered = 0;
  const admittedUrls: string[] = [];
  const queued: string[] = [];
  const logCounts = new Map<string, LogCounts>();
  for (const page of pages) {
    // **鍵は報告が運んだもの。** 書けなかった取り込みには、読みに行く先が無い。
    if (page.manifestKey === null) continue;
    const key = page.manifestKey;
    try {
      const raw = await getJsonObject(options.s3, options.bucket, key);
      if (raw === undefined) {
        log.debug({ taskId: page.taskId, key }, "no manifest yet; leaving it to reconcile");
        continue;
      }
      const report = readManifest(raw);
      // 数は `archives` に入るかどうかと関わらない。`admitArchive` が WACZ の無い取り込みを弾く前に取る
      const counts = logCountsOf(report);
      if (counts !== undefined) logCounts.set(page.taskId, counts);
      // **クロールの id は報告を受けたエンドポイントの物** (`027`)。BrowserHive の correlationId も crawl id だが、あちらは
      // 申し合わせで、こちらは段の報告そのものが言っている
      const result = await admitArchive(
        options.db,
        report,
        options.orgId,
        options.requestedBy,
        options.crawlId,
      );
      if (result.archiveId !== undefined) {
        registered += 1;
        if (result.outboxId !== undefined) queued.push(result.outboxId);
        admittedUrls.push(page.url);
      } else if (result.reason === "already-known") {
        // **既に `archives` に在る取り込みも、拾えた物に数える** (CAPTURE-180)。数えないと、同じ段の報告を
        // やり直したとき (前の試みが入れた後)、失敗と報告されて拾い直したページが失敗に戻る
        admittedUrls.push(page.url);
      }
    } catch (err) {
      // 1 件の失敗で段を落とさない。上の docstring のとおり、遅れて拾えるものは遅れてよい。
      log.warn(
        { err, taskId: page.taskId, key },
        "could not register this page; reconcile will retry",
      );
    }
  }
  await deliverNow(options, queued);
  log.info(
    { crawlId: options.crawlId, reported: pages.length, registered, counted: logCounts.size },
    "level registered",
  );
  return { registered, admittedUrls, logCounts };
};

/**
 * 積んだ行を、締め切りまで待って届ける。**投げない** —— 届かなかった行はタイマーが届ける (上の docstring)。
 */
const deliverNow = async (options: AdmitLevelOptions, ids: readonly string[]): Promise<void> => {
  if (ids.length === 0) return;
  const context = { crawlId: options.crawlId, rows: ids.length };
  const until = Date.now() + DELIVER_DEADLINE_MS;
  // 受け手は競わせる **前に** 付ける。締め切りに負けた後の誤りも、ここで warn に残す
  const delivering = deliverOutboxRows(options.db, options.fga, ids, until).then(
    (result) => {
      if (result.failed > 0 || result.outOfTime || result.unreachable !== undefined) {
        log.warn(
          { ...context, ...result },
          "could not deliver every tuple before closing; the drain timer will",
        );
      }
      return "settled" as const;
    },
    (err: unknown) => {
      log.warn({ ...context, err }, "could not deliver the tuples now; the drain timer will");
      return "settled" as const;
    },
  );
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<"late">((resolve) => {
    timer = setTimeout(() => {
      resolve("late");
    }, DELIVER_DEADLINE_MS);
  });
  const outcome = await Promise.race([delivering, late]);
  clearTimeout(timer);
  if (outcome === "late") {
    log.warn(
      { ...context, deadlineMs: DELIVER_DEADLINE_MS },
      "delivering the tuples took too long; going on, the drain timer will deliver them",
    );
  }
};
