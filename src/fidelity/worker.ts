/**
 * 再生の確かめ (CAPTURE-512) の周回。30 秒ごとに起き、待っている取り込みを 1 件ずつ capture-fidelity に確かめてもらう。
 *
 * 1. サービスに版と、Chromium に届くかを聞く。答えなければ拾わずに終わる
 * 2. 1 件を拾い (`fidelity/store.ts`)、WACZ の署名つき URL を渡して頼む
 * 3. 判定が返ったら、絵を保管庫に置いてから行を済みにする (行が、無い絵を指さない順)
 *
 * 待ちが在る間は続けて拾う (1 周は 20 件か 5 分まで)。サービスは 1 度に 1 件しか受けないので、並べては頼まない。
 *
 * ## 誤りの扱い
 *
 * | 答え | 扱い |
 * |---|---|
 * | 塞がっている (429)・版が変わった (409) | 数えずに戻し、この周を終える |
 * | 頼みの途中で切れた | 数えてやり直す。サービスが落ちたかもしれないので、この周は終える |
 * | 設定の誤り (token・宛先・外へ出られる形・再生用の待ち受け) | 数えずに 1 分後へ戻し、この周を終え、log に出す |
 * | WACZ が読めない・大きすぎる | やり直しても同じなので、失敗で終える |
 * | そのほか (拾った後の思わぬ例外も) | 数えてやり直す。違う取り込みで 3 件続いたら、環境の誤りと見て、この周を終える |
 *
 * 何回落ちたら失敗にするかは `fidelity/store.ts` の `fail`。サービスが止まっていても、取り込みは今までどおり済む。
 * **log には取り込みの id と訳の語だけを出す** (署名つき URL もページの URL も出さない)。
 */
import type { S3Client } from "@aws-sdk/client-s3";

import { putObject } from "../archive/s3.js";
import { presignArchive } from "../api/presign.js";
import { createChildLogger } from "../logger.js";
import type { CheckOutcome, FidelityAnswer, FidelityClient, FidelityVersion } from "./client.js";
import type { FidelityClaim, FidelityStore } from "./store.js";

const log = createChildLogger({ module: "fidelity" });

export const FIDELITY_TICK_INTERVAL_MS = 30_000;
/** 拾った 1 件を持つ時間。頼みの時間切れ (120 秒) と、絵を置く時間より長く。 */
export const LEASE_MS = 3 * 60_000;
export const MAX_CHECKS_PER_TICK = 20;
export const MAX_TICK_MS = 5 * 60_000;
/** 違う取り込みで、これだけ続けて落ちたら、環境の誤りと見る。 */
export const MAX_FAILURES_IN_A_ROW = 3;
/** 設定の誤りの後に、同じ取り込みで試し直すまでの間。 */
export const MISCONFIGURED_DELAY_MS = 60_000;

export interface FidelityWorkerDeps {
  store: FidelityStore;
  client: FidelityClient;
  /** 絵を置く S3 (capture-ledger から見た宛先)。 */
  s3: S3Client;
  /** 署名つき URL を作る S3 (capture-fidelity から見た宛先)。要求は飛ばさない。 */
  presignS3: S3Client;
  since: Date;
  now: () => Date;
}

/**
 * 1 周の結果。`stopped` は、待ちを残して終えた訳: `unreachable`・`no-chromium`・`limit`・`shutdown`・
 * `failures-in-a-row` か、サービスの答えた誤りの語。
 */
export interface FidelityTick {
  checked: number;
  failed: number;
  stopped?: string;
}

/** 誤りの扱い (頭の表)。 */
export type Treatment = "yield" | "misconfigured" | "terminal" | "count" | "count-and-stop";

export const treatmentOf = (outcome: Exclude<CheckOutcome, { kind: "answered" }>): Treatment => {
  // 周の頭では答えていた。切れたのは、その WACZ がサービスを落としたためかもしれない (数えないと、列の頭で落とし続ける)
  if (outcome.kind === "no-answer") return outcome.error === "timeout" ? "count" : "count-and-stop";
  if (outcome.status === 429 || outcome.status === 409) return "yield";
  switch (outcome.error) {
    case "unauthorized":
    case "url-not-allowed":
    case "not-isolated":
    case "replay-unreachable":
      return "misconfigured";
    case "wacz-unreadable":
    case "wacz-too-large":
      return "terminal";
    default:
      return "count";
  }
};

/** 絵の置き場。WACZ と同じ bucket の、持ち主を言う鍵の下 (合本の `replayBundleDir` と同じ考え)。 */
export const pictureKey = (claim: FidelityClaim, name: "replay" | "diff"): string =>
  `org/${claim.orgId}/fidelity/${claim.archiveId}/${claim.attemptId}/${name}.webp`;

const putPictures = async (
  s3: S3Client,
  claim: FidelityClaim,
  pictures: FidelityAnswer["pictures"],
): Promise<{ replayKey: string | null; diffKey: string | null }> => {
  const put = async (name: "replay" | "diff", bytes: Buffer | undefined) => {
    if (bytes === undefined) return null;
    const key = pictureKey(claim, name);
    await putObject(s3, claim.bucket, key, bytes, "image/webp");
    return key;
  };
  return {
    replayKey: await put("replay", pictures.replay),
    diffKey: await put("diff", pictures.diff),
  };
};

/** 周回の 1 回。`signal` が切れたら、頼みを切って行を戻す。 */
export const tickFidelity = async (
  deps: FidelityWorkerDeps,
  signal: AbortSignal,
): Promise<FidelityTick> => {
  const { store, client, now } = deps;
  const status = await client.status(signal);
  if (status === undefined) return { checked: 0, failed: 0, stopped: "unreachable" };
  if (!status.chromium) return { checked: 0, failed: 0, stopped: "no-chromium" };

  const until = now().getTime() + MAX_TICK_MS;
  const failing = new Set<string>();
  let checked = 0;
  let failed = 0;
  for (let taken = 0; ; taken += 1) {
    if (signal.aborted) return { checked, failed, stopped: "shutdown" };
    if (taken >= MAX_CHECKS_PER_TICK || now().getTime() >= until) {
      return { checked, failed, stopped: "limit" };
    }
    const claim = await store.claim(status.version, deps.since, now(), LEASE_MS);
    if (claim === undefined) return { checked, failed };

    /** 落ちた 1 件を数える。続きすぎたら、この周を終える訳を返す。 */
    const count = async (error: string, terminal: boolean): Promise<string | undefined> => {
      const state = await store.fail(claim, { error, terminal }, now());
      failed += 1;
      log.warn({ archiveId: claim.archiveId, error, state }, "A replay check failed");
      if (terminal) {
        // サービスは WACZ を読んで答えている。環境の誤りの続きではない
        failing.clear();
        return undefined;
      }
      failing.add(claim.archiveId);
      return failing.size >= MAX_FAILURES_IN_A_ROW ? "failures-in-a-row" : undefined;
    };

    /** 拾った 1 件を確かめる。返す語が在れば、それを訳にこの周を終える。 */
    const checkOne = async (): Promise<string | undefined> => {
      const { url } = await presignArchive(deps.presignS3, claim);
      const outcome = await client.check(
        { waczUrl: url, attemptId: claim.attemptId, version: status.version },
        signal,
      );
      if (outcome.kind === "answered") {
        let keys;
        try {
          keys = await putPictures(deps.s3, claim, outcome.answer.pictures);
        } catch (err) {
          log.warn(
            { err, archiveId: claim.archiveId },
            "The pictures of a replay check were not stored",
          );
          return count("pictures-not-stored", false);
        }
        if (await store.finish(claim, { answer: outcome.answer, ...keys }, now())) {
          checked += 1;
        } else {
          log.warn(
            { archiveId: claim.archiveId },
            "A replay check answered after its lease was taken",
          );
        }
        failing.clear();
        return undefined;
      }
      // 頼みを切ったのは、この process を止めるため。誤りではない
      if (signal.aborted) {
        await store.release(claim, { at: now(), error: null }, now());
        return "shutdown";
      }
      const treatment = treatmentOf(outcome);
      if (treatment === "yield" || treatment === "misconfigured") {
        const wait = treatment === "yield" ? 0 : MISCONFIGURED_DELAY_MS;
        const at = new Date(now().getTime() + wait);
        await store.release(claim, { at, error: outcome.error }, now());
        if (treatment === "misconfigured") {
          log.error(
            { error: outcome.error },
            "capture-fidelity refused to check: fix the settings of the replay check",
          );
        }
        return outcome.error;
      }
      const stopped = await count(outcome.error, treatment === "terminal");
      return treatment === "count-and-stop" ? outcome.error : stopped;
    };

    let stopped;
    try {
      stopped = await checkOne();
    } catch (err) {
      // 誤りの全体は出さない (DB の誤りは、行の中身 = ページの URL を持ちうる)
      log.error(
        { archiveId: claim.archiveId, message: err instanceof Error ? err.message : String(err) },
        "A replay check threw",
      );
      stopped = await count("worker-error", false);
    }
    if (stopped !== undefined) return { checked, failed, stopped };
  }
};

/** 周回の今の様子 (`GET /api/fidelity/status`)。まだ聞いていない間は null。 */
export interface FidelityClockState {
  /** サービスが最後に名乗った版。届かなくなっても残す。 */
  version: FidelityVersion | null;
  /** 最後に聞いた時、サービスが答えたか・Chromium に届いていたか。 */
  reachable: boolean | null;
  chromium: boolean | null;
  lastRound: { at: Date; checked: number; failed: number; stopped: string | null } | null;
}

export interface FidelityClock {
  start(): void;
  state(): FidelityClockState;
  /** 走っている確かめを切り、行を戻すまで待つ。 */
  stop(): Promise<void>;
}

export const fidelityClock = (
  deps: FidelityWorkerDeps,
  intervalMs = FIDELITY_TICK_INTERVAL_MS,
): FidelityClock => {
  const stopping = new AbortController();
  const state: FidelityClockState = {
    version: null,
    reachable: null,
    chromium: null,
    lastRound: null,
  };
  const client: FidelityClient = {
    ...deps.client,
    async status(signal) {
      const status = await deps.client.status(signal);
      state.reachable = status !== undefined;
      state.chromium = status?.chromium ?? null;
      if (status !== undefined) state.version = status.version;
      return status;
    },
  };
  let timer: NodeJS.Timeout | undefined;
  let running: Promise<void> | undefined;
  /** 同じ訳で止まり続ける間は、1 度だけ log に出す (30 秒ごとに同じ行を出さない)。 */
  let lastStopped: string | undefined;
  const run = (): void => {
    if (running !== undefined || stopping.signal.aborted) return;
    running = tickFidelity({ ...deps, client }, stopping.signal)
      .then(
        (tick) => {
          if (tick.checked > 0 || tick.failed > 0 || tick.stopped !== lastStopped) {
            log.info(tick, "Replay check worker finished a round");
          }
          lastStopped = tick.stopped;
          state.lastRound = { at: deps.now(), ...tick, stopped: tick.stopped ?? null };
        },
        // **周回の例外で API を落とさない。** 期限の切れた行は、後の周回が数えて戻す
        (err: unknown) => {
          log.error({ err }, "Replay check worker tick failed");
        },
      )
      .finally(() => {
        running = undefined;
      });
  };
  return {
    start() {
      timer = setInterval(run, intervalMs);
      timer.unref();
    },
    state: () => state,
    async stop() {
      clearInterval(timer);
      stopping.abort();
      await running;
    },
  };
};
