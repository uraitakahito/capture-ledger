/**
 * 再生の確かめの周回 (`src/fidelity/worker.ts`)。store は呼ばれた物を控える偽物、サービスは決めた答えを順に返す偽物。
 * **何回落ちたら失敗にするか・誰が拾えるかは SQL の側** (`fidelity/store.ts`) で、CI の `fidelity-smoke` が本物の
 * Postgres に当てる。
 */
import type { S3Client } from "@aws-sdk/client-s3";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createS3Client } from "../src/archive/s3.js";
import type { CheckOutcome, FidelityAnswer, FidelityStatus } from "../src/fidelity/client.js";
import type { FidelityClaim, FidelityStore } from "../src/fidelity/store.js";
import {
  fidelityClock,
  type FidelityWorkerDeps,
  LEASE_MS,
  MAX_CHECKS_PER_TICK,
  MISCONFIGURED_DELAY_MS,
  tickFidelity,
  treatmentOf,
} from "../src/fidelity/worker.js";

const NOW = new Date("2026-12-31T04:05:00.000Z");
const SINCE = new Date("2026-12-31T00:00:00.000Z");
const VERSION = { viewer: "v0.14.0", judge: 2 };
const READY: FidelityStatus = { version: VERSION, chromium: true };
const PICTURE = Buffer.from("RIFF\0\0\0\0WEBP", "latin1");

const answered = (over: Partial<FidelityAnswer> = {}): CheckOutcome => ({
  kind: "answered",
  answer: {
    verdict: "same",
    reason: null,
    differentPixels: 0,
    comparedRatio: 1,
    differentRatio: 0,
    failedRequests: 0,
    capture: { offset: 1, length: 2 },
    details: {},
    pictures: { replay: PICTURE },
    ...over,
  },
});
const refused = (status: number, error: string): CheckOutcome => ({
  kind: "refused",
  status,
  error,
});

const setup = (
  outcomes: readonly CheckOutcome[],
  opts: {
    status?: FidelityStatus | undefined;
    claims?: number;
    now?: () => Date;
    put?: () => Promise<unknown>;
    lost?: boolean;
  } = {},
) => {
  const calls: { name: string; args: unknown[] }[] = [];
  const order: string[] = [];
  const asked: { waczUrl: string; attemptId: string }[] = [];
  let claimed = 0;
  const store: FidelityStore = {
    claim: (version, since, now, leaseMs) => {
      calls.push({ name: "claim", args: [version, since, now, leaseMs] });
      if (claimed >= (opts.claims ?? outcomes.length)) return Promise.resolve(undefined);
      claimed += 1;
      const n = String(claimed);
      const claim: FidelityClaim = {
        archiveId: `archive-${n}`,
        attemptId: `attempt-${n}`,
        version,
        orgId: "acme",
        bucket: "bucket",
        objectKey: `org/acme/${n}.wacz`,
      };
      return Promise.resolve(claim);
    },
    finish: (claim, result) => {
      order.push("finish");
      calls.push({ name: "finish", args: [claim.archiveId, result] });
      return Promise.resolve(opts.lost !== true);
    },
    release: (claim, next) => {
      calls.push({ name: "release", args: [claim.archiveId, next] });
      return Promise.resolve(true);
    },
    fail: (claim, failure) => {
      calls.push({ name: "fail", args: [claim.archiveId, failure] });
      return Promise.resolve(failure.terminal ? "failed" : "retry");
    },
  };
  const puts: { Bucket: string; Key: string; ContentType: string }[] = [];
  const s3 = {
    send: (command: { input: { Bucket: string; Key: string; ContentType: string } }) => {
      order.push("put");
      puts.push(command.input);
      return opts.put?.() ?? Promise.resolve({});
    },
  } as unknown as S3Client;
  const queue = [...outcomes];
  const deps: FidelityWorkerDeps = {
    store,
    client: {
      status: () => Promise.resolve("status" in opts ? opts.status : READY),
      check: (request) => {
        asked.push(request);
        return Promise.resolve(queue.shift() ?? answered());
      },
    },
    s3,
    presignS3: createS3Client({
      endpoint: "http://store.test:8333",
      region: "us-east-1",
      bucket: "bucket",
      accessKeyId: "id",
      secretAccessKey: "secret",
      forcePathStyle: true,
    }),
    since: SINCE,
    now: opts.now ?? (() => NOW),
  };
  const named = (name: string) => calls.filter((call) => call.name === name).map((c) => c.args);
  return { deps, named, puts, order, asked };
};
const run = (deps: FidelityWorkerDeps) => tickFidelity(deps, new AbortController().signal);

afterEach(() => {
  vi.useRealTimers();
});

describe("再生の確かめの周回", () => {
  it("待ちが無くなるまで続けて拾い、絵を置いてから行を済みにする", async () => {
    const { deps, named, puts, order, asked } = setup([
      answered(),
      answered({
        verdict: "differs",
        reason: "pixels",
        pictures: { replay: PICTURE, diff: PICTURE },
      }),
    ]);
    await expect(run(deps)).resolves.toEqual({ checked: 2, failed: 0 });

    expect(named("claim")[0]).toEqual([VERSION, SINCE, NOW, LEASE_MS]);
    expect(order).toEqual(["put", "finish", "put", "put", "finish"]);
    expect(puts.map((put) => [put.Bucket, put.Key, put.ContentType])).toEqual([
      ["bucket", "org/acme/fidelity/archive-1/attempt-1/replay.webp", "image/webp"],
      ["bucket", "org/acme/fidelity/archive-2/attempt-2/replay.webp", "image/webp"],
      ["bucket", "org/acme/fidelity/archive-2/attempt-2/diff.webp", "image/webp"],
    ]);
    expect(named("finish").map(([, result]) => result)).toMatchObject([
      { replayKey: "org/acme/fidelity/archive-1/attempt-1/replay.webp", diffKey: null },
      { diffKey: "org/acme/fidelity/archive-2/attempt-2/diff.webp" },
    ]);
    // WACZ の URL は、capture-fidelity から見た宛先で署名した物
    expect(asked[0]?.waczUrl).toMatch(
      /^http:\/\/store\.test:8333\/bucket\/org\/acme\/1\.wacz\?.*X-Amz-Signature=/,
    );
  });

  it.each([
    ["unreachable", undefined],
    ["no-chromium", { version: VERSION, chromium: false }],
  ])("サービスが使えなければ、拾わない: %s", async (stopped, status) => {
    const { deps, named } = setup([answered()], { status });
    await expect(run(deps)).resolves.toEqual({ checked: 0, failed: 0, stopped });
    expect(named("claim")).toEqual([]);
  });

  it.each([
    ["塞がっている", refused(429, "busy"), "busy", 0],
    ["バージョンが変わった", refused(409, "version-mismatch"), "version-mismatch", 0],
    ["token が違う", refused(401, "unauthorized"), "unauthorized", MISCONFIGURED_DELAY_MS],
    ["宛先が違う", refused(400, "url-not-allowed"), "url-not-allowed", MISCONFIGURED_DELAY_MS],
    ["外へ出られる形", refused(503, "not-isolated"), "not-isolated", MISCONFIGURED_DELAY_MS],
  ])("%s 時は、数えずに戻し、この周を終える", async (_name, outcome, error, wait) => {
    const { deps, named } = setup([outcome, answered()]);
    await expect(run(deps)).resolves.toEqual({ checked: 0, failed: 0, stopped: error });
    expect(named("release")).toEqual([
      ["archive-1", { at: new Date(NOW.getTime() + wait), error }],
    ]);
    expect(named("fail")).toEqual([]);
  });

  it("その WACZ の誤りは、やり直さずに失敗で終え、次へ進む", async () => {
    const { deps, named } = setup([
      refused(422, "wacz-unreadable"),
      refused(422, "wacz-too-large"),
      answered(),
    ]);
    await expect(run(deps)).resolves.toEqual({ checked: 1, failed: 2 });
    expect(named("fail").map(([, failure]) => failure)).toEqual([
      { error: "wacz-unreadable", terminal: true },
      { error: "wacz-too-large", terminal: true },
    ]);
  });

  it("読めない WACZ も 3 件続いたら終える（宛先が違う所を指していると、全てがこうなる）", async () => {
    const bad = refused(422, "wacz-unreadable");
    const { deps, named } = setup([bad, bad, bad, bad]);
    await expect(run(deps)).resolves.toEqual({
      checked: 0,
      failed: 3,
      stopped: "failures-in-a-row",
    });
    expect(named("claim")).toHaveLength(3);
  });

  it("ほかの誤りは数えて次へ進み、3 件続いたら環境の誤りと見て終える", async () => {
    const down = refused(502, "wacz-forbidden");
    const { deps, named } = setup([down, down, answered(), down, down, down, answered()]);
    await expect(run(deps)).resolves.toEqual({
      checked: 1,
      failed: 5,
      stopped: "failures-in-a-row",
    });
    expect(named("fail").every(([, f]) => !(f as { terminal: boolean }).terminal)).toBe(true);
    expect(named("claim")).toHaveLength(6);
  });

  it("絵を置けなければ、行を済みにせず、落ちた回に数える", async () => {
    const { deps, named } = setup([answered()], {
      put: () => Promise.reject(new Error("store is down")),
    });
    await expect(run(deps)).resolves.toEqual({ checked: 0, failed: 1 });
    expect(named("finish")).toEqual([]);
    expect(named("fail")).toEqual([
      ["archive-1", { error: "pictures-not-stored", terminal: false }],
    ]);
  });

  it("頼みの途中で切れたら、サービスを落とす WACZ かもしれないので数え、この周は終える", async () => {
    const { deps, named } = setup([{ kind: "no-answer", error: "unreachable" }, answered()]);
    await expect(run(deps)).resolves.toEqual({ checked: 0, failed: 1, stopped: "unreachable" });
    expect(named("fail")).toEqual([["archive-1", { error: "unreachable", terminal: false }]]);
    expect(named("release")).toEqual([]);
  });

  it("拾った後の思わぬ例外も数えて、次へ進む", async () => {
    const { deps, named } = setup([answered(), answered()]);
    const finish = deps.store.finish.bind(deps.store);
    let first = true;
    deps.store.finish = (...args) => {
      if (!first) return finish(...args);
      first = false;
      return Promise.reject(new Error("DB が断った"));
    };
    await expect(run(deps)).resolves.toEqual({ checked: 1, failed: 1 });
    expect(named("fail")).toEqual([["archive-1", { error: "worker-error", terminal: false }]]);
  });

  it("今の試行でなくなった答えは、済んだ数に入れない", async () => {
    const { deps } = setup([answered()], { lost: true });
    await expect(run(deps)).resolves.toEqual({ checked: 0, failed: 0 });
  });

  it("1 周は件数か時間で終える", async () => {
    const many = setup([], { claims: 100 });
    await expect(run(many.deps)).resolves.toEqual({
      checked: MAX_CHECKS_PER_TICK,
      failed: 0,
      stopped: "limit",
    });

    let minutes = 0;
    const slow = setup([], {
      claims: 100,
      now: () => new Date(NOW.getTime() + (minutes += 0.5) * 60_000),
    });
    const tick = await run(slow.deps);
    expect(tick.stopped).toBe("limit");
    expect(tick.checked).toBeLessThan(MAX_CHECKS_PER_TICK);
  });

  it("止める時は、頼みを切り、数えずに行を戻す", async () => {
    vi.useFakeTimers();
    const { deps, named } = setup([], { claims: 100 });
    let cut = false;
    const clock = fidelityClock(
      {
        ...deps,
        client: {
          ...deps.client,
          check: (_request, signal) =>
            new Promise((resolve) => {
              signal.addEventListener("abort", () => {
                cut = true;
                resolve({ kind: "no-answer", error: "unreachable" });
              });
            }),
        },
      },
      1_000,
    );
    clock.start();
    await vi.advanceTimersByTimeAsync(3_500);
    // 前の周が終わらない間は、次を始めない
    expect(named("claim")).toHaveLength(1);
    await clock.stop();
    expect(cut).toBe(true);
    expect(named("release")).toEqual([["archive-1", { at: NOW, error: null }]]);
    expect(named("fail")).toEqual([]);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(named("claim")).toHaveLength(1);
  });

  it("時計は、サービスのバージョンと最後の周の様子を言う。届かなくなっても、バージョンは残る", async () => {
    vi.useFakeTimers();
    const { deps } = setup([answered()]);
    let up = true;
    const clock = fidelityClock(
      {
        ...deps,
        client: { ...deps.client, status: () => Promise.resolve(up ? READY : undefined) },
      },
      1_000,
    );
    const lastRound = { at: NOW, checked: 1, failed: 0, stopped: null };
    expect(clock.state()).toEqual({
      ...{ version: null, reachable: null, chromium: null },
      lastRound: null,
    });
    clock.start();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(clock.state()).toEqual({ version: VERSION, reachable: true, chromium: true, lastRound });
    up = false;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(clock.state()).toEqual({
      ...{ version: VERSION, reachable: false, chromium: null },
      lastRound: { ...lastRound, checked: 0, stopped: "unreachable" },
    });
    await clock.stop();
  });

  it("周回の例外は外へ出さず、次の周は回る", async () => {
    vi.useFakeTimers();
    const { deps } = setup([]);
    let asked = 0;
    const clock = fidelityClock(
      {
        ...deps,
        client: {
          ...deps.client,
          status: () => ((asked += 1), Promise.reject(new Error("思わぬ誤り"))),
        },
      },
      1_000,
    );
    clock.start();
    await vi.advanceTimersByTimeAsync(2_500);
    expect(asked).toBe(2);
    await clock.stop();
  });
});

describe("誤りの扱い", () => {
  it("知らない誤り・時間切れ・サービスの不具合は、数えてやり直す", () => {
    const counted: Exclude<CheckOutcome, { kind: "answered" }>[] = [
      { kind: "no-answer", error: "timeout" },
      { kind: "refused", status: 200, error: "bad-answer" },
      { kind: "refused", status: 400, error: "bad-request" },
      { kind: "refused", status: 422, error: "wacz-not-found" },
      { kind: "refused", status: 500, error: "internal" },
      { kind: "refused", status: 503, error: "chromium-unavailable" },
      { kind: "refused", status: 418, error: "http-418" },
    ];
    expect(counted.map(treatmentOf)).toEqual(counted.map(() => "count"));
  });
});
