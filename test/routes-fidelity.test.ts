/**
 * 再生の確かめの結果を読むエンドポイント (`src/api/fidelity.ts`) と、一覧の行の `fidelity` の欄。
 *
 * 結果を読む所 (`fidelity/reads.ts`) は決めた答えを返す偽物。**SQL は CI の `fidelity-smoke` が本物の Postgres に当てる。**
 * 答えの形は、公開している契約 (`generated/openapi.json`) に照らす。
 */
import { readFileSync } from "node:fs";

import { Ajv2020 } from "ajv/dist/2020.js";
import Fastify from "fastify";
import { describe, expect, it } from "vitest";

import { registerFidelityRoutes, withFidelity, type FidelityDeps } from "../src/api/fidelity.js";
import { locateStageScreenshots } from "../src/archive/stage-screenshots.js";
import type { FidelityDetail, FidelityPicturePlace } from "../src/fidelity/reads.js";
import { screenshotWacz, webpBytes, type Shot } from "./stage-screenshot-wacz.js";

const ARCHIVE = "0f1e2d3c-4b5a-4978-8796-a5b4c3d2e1f0";
const ATTEMPT = "3f1e2d3c-4b5a-4978-8796-a5b4c3d2e1f3";
const SINCE = new Date("2026-12-31T00:00:00.000Z");
const VERSION = { viewer: "v0.14.0", judge: 2 };
const LOADED: Shot = {
  stage: "after-load",
  documentUrl: "http://site.test/a",
  date: "2026-12-31T01:00:00.100Z",
  record: "urn:uuid:11111111-1111-4111-8111-111111111111",
  picture: webpBytes("L"),
};

const DETAIL: FidelityDetail = {
  state: "done",
  current: true,
  version: VERSION,
  attemptId: ATTEMPT,
  attempts: 0,
  error: null,
  verdict: "differs",
  reason: "pixels",
  differentPixels: 9,
  comparedRatio: 0.9,
  differentRatio: 0.1,
  failedRequests: 2,
  details: { thresholds: { tolerance: 64 } },
  checkedAt: new Date("2026-12-31T02:00:00.000Z"),
  pictures: ["capture", "replay", "diff"],
};

const spec = JSON.parse(readFileSync("generated/openapi.json", "utf8")) as {
  paths: Record<
    string,
    Record<string, { responses: Record<string, { content: Record<string, { schema: object }> }> }>
  >;
  components: object;
};
const ajv = new Ajv2020({ strict: false, validateFormats: false });
/** 答えが、契約の 200 の形か。違えば、その訳。 */
const contractProblem = (path: string, body: unknown): string | undefined => {
  const schema = spec.paths[path]!["get"]!.responses["200"]!.content["application/json"]!.schema;
  const validate = ajv.compile({ ...schema, components: spec.components });
  return validate(body) ? undefined : ajv.errorsText(validate.errors);
};

const get = async (
  url: string,
  opts: {
    allowed?: boolean;
    signedIn?: boolean;
    enabled?: boolean;
    detail?: FidelityDetail | null | undefined;
    place?: FidelityPicturePlace;
    store?: Record<string, Buffer | Error>;
  } = {},
) => {
  const read: string[] = [];
  const asked: { relation: string; consistency: unknown }[] = [];
  const fidelity: FidelityDeps = {
    since: SINCE,
    reads: {
      summaries: () => Promise.resolve(new Map()),
      detail: (id) => (read.push(`detail ${id}`), Promise.resolve(opts.detail)),
      picture: (id, attempt, kind) => (
        read.push(`picture ${id} ${attempt} ${kind}`),
        Promise.resolve(opts.place)
      ),
      counts: () => Promise.resolve({ version: VERSION, waiting: 3, failed: 1 }),
    },
    state: () => ({
      version: VERSION,
      reachable: true,
      chromium: true,
      lastRound: { at: SINCE, checked: 2, failed: 0, stopped: null },
    }),
  };
  const app = Fastify({ logger: false });
  registerFidelityRoutes(app, {
    fga: {
      check: (body: { relation: string }, options?: { consistency?: unknown }) => {
        asked.push({ relation: body.relation, consistency: options?.consistency });
        return Promise.resolve({ allowed: opts.allowed ?? true });
      },
    },
    s3: {
      send: ({ input }: { input: { Bucket: string; Key: string; Range?: string } }) => {
        read.push(`store ${input.Bucket}/${input.Key}`);
        const stored = opts.store?.[input.Key];
        if (stored === undefined) {
          return Promise.reject(Object.assign(new Error("no such key"), { name: "NoSuchKey" }));
        }
        if (stored instanceof Error) return Promise.reject(stored);
        const m = /^bytes=(\d+)-(\d+)$/.exec(input.Range ?? "");
        const bytes = m === null ? stored : stored.subarray(Number(m[1]), Number(m[2]) + 1);
        return Promise.resolve({
          ContentLength: bytes.length,
          Body: { transformToByteArray: () => Promise.resolve(new Uint8Array(bytes)) },
        });
      },
    },
    resolveIdentity: () =>
      Promise.resolve(
        opts.signedIn === false ? undefined : { subject: "alice", organizations: ["acme"] },
      ),
    ...(opts.enabled !== false && { fidelity }),
  } as unknown as Parameters<typeof registerFidelityRoutes>[1]);
  const res = await app.inject({ method: "GET", url });
  await app.close();
  return { res, read, asked };
};

const detailUrl = `/api/archives/${ARCHIVE}/fidelity`;
const imageUrl = (kind: string, attempt = ATTEMPT) => `${detailUrl}/${attempt}/images/${kind}`;

describe("アーカイブ 1 本の結果", () => {
  it("閲覧権限を強一貫で訊き、結果を契約どおりの形で返す", async () => {
    const { res, asked } = await get(detailUrl, { detail: DETAIL });
    expect(res.statusCode).toBe(200);
    expect(asked).toEqual([{ relation: "can_view", consistency: "HIGHER_CONSISTENCY" }]);
    expect(res.json()).toEqual({ fidelity: { ...DETAIL, checkedAt: "2026-12-31T02:00:00.000Z" } });
    expect(contractProblem("/api/archives/{id}/fidelity", res.json())).toBeUndefined();
  });

  it("まだの物・確かめない物も、契約どおりの形で返す", async () => {
    const waiting: FidelityDetail = {
      ...DETAIL,
      ...{ state: "waiting", version: null, attemptId: null, verdict: null, reason: null },
      ...{ differentPixels: null, comparedRatio: null, differentRatio: null, failedRequests: null },
      ...{ details: null, checkedAt: null, pictures: [] },
    };
    for (const detail of [waiting, null]) {
      const { res } = await get(detailUrl, { detail });
      expect(res.statusCode).toBe(200);
      expect(contractProblem("/api/archives/{id}/fidelity", res.json())).toBeUndefined();
    }
  });

  it("設定の無い配備では null", async () => {
    const { res, read } = await get(detailUrl, { enabled: false });
    expect(res.json()).toEqual({ fidelity: null });
    expect(read).toEqual([]);
  });

  it("閲覧権限が無い・アーカイブが無い、はどちらも同じ 404。権限が無ければ何も読まない", async () => {
    const denied = await get(detailUrl, { allowed: false, detail: DETAIL });
    const missing = await get(detailUrl, { detail: undefined });
    expect([denied.res.statusCode, denied.res.body]).toEqual([404, missing.res.body]);
    expect(missing.res.statusCode).toBe(404);
    expect(denied.read).toEqual([]);
  });

  it("名乗らなければ 401、id が UUID でなければ 400", async () => {
    expect((await get(detailUrl, { signedIn: false })).res.statusCode).toBe(401);
    expect((await get("/api/archives/x/fidelity")).res.statusCode).toBe(400);
  });
});

describe("比べた絵", () => {
  const object = {
    kind: "object",
    bucket: "b",
    objectKey: "org/acme/fidelity/replay.webp",
  } as const;

  it("再生した絵は、保管庫の物をそのまま、撮った時の絵と同じ見出しで返す", async () => {
    const { res, read } = await get(imageUrl("replay"), {
      place: object,
      store: { [object.objectKey]: webpBytes("R") },
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers).toMatchObject({
      "content-type": "image/webp",
      "x-content-type-options": "nosniff",
      "content-security-policy": "sandbox",
      "cache-control": "private, max-age=300, immutable",
    });
    expect(res.rawPayload.equals(webpBytes("R"))).toBe(true);
    expect(read).toEqual([`picture ${ARCHIVE} ${ATTEMPT} replay`, `store b/${object.objectKey}`]);
  });

  it("撮った時の絵は、WACZ の中の位置から読み、名指しのレコードかを確かめる", async () => {
    const wacz = screenshotWacz([LOADED]);
    const located = (await locateStageScreenshots(wacz))?.[0];
    if (located?.kind !== "located") throw new Error("not located");
    const place = {
      kind: "record",
      bucket: "b",
      objectKey: "a.wacz",
      waczOffset: located.waczOffset,
      waczLength: located.waczLength,
      recordId: LOADED.record,
      bytes: LOADED.picture.length,
    } as const;
    const store = { "a.wacz": wacz };
    const { res } = await get(imageUrl("capture"), { place, store });
    expect(res.statusCode).toBe(200);
    expect(res.rawPayload.equals(LOADED.picture)).toBe(true);
    const other = { ...place, recordId: "urn:uuid:99999999-9999-4999-8999-999999999999" };
    expect((await get(imageUrl("capture"), { place: other, store })).res.statusCode).toBe(502);
  });

  it("閲覧権限が無い・絵が無い・保管庫に無い、は 404。保管庫が誤れば 502", async () => {
    const denied = await get(imageUrl("diff"), { allowed: false, place: object });
    expect(denied.res.statusCode).toBe(404);
    expect(denied.read).toEqual([]);
    expect((await get(imageUrl("diff"))).res.statusCode).toBe(404);
    expect((await get(imageUrl("diff"), { enabled: false })).res.statusCode).toBe(404);
    expect((await get(imageUrl("diff"), { place: object })).res.statusCode).toBe(404);
    const down = { [object.objectKey]: new Error("down") };
    expect((await get(imageUrl("diff"), { place: object, store: down })).res.statusCode).toBe(502);
  });

  it("知らない種類・UUID でない試行は 400", async () => {
    expect((await get(imageUrl("page"))).res.statusCode).toBe(400);
    expect((await get(imageUrl("diff", "latest"))).res.statusCode).toBe(400);
  });
});

describe("動いているか", () => {
  const path = "/api/fidelity/status";

  it("クロールを頼める人に、様子と数を契約どおりの形で返す", async () => {
    const { res, asked } = await get(path);
    expect(asked[0]?.relation).toBe("can_submit");
    expect(res.json()).toEqual({
      enabled: true,
      since: "2026-12-31T00:00:00.000Z",
      version: VERSION,
      reachable: true,
      chromium: true,
      lastRound: { at: "2026-12-31T00:00:00.000Z", checked: 2, failed: 0, stopped: null },
      waiting: 3,
      failed: 1,
    });
    expect(contractProblem(path, res.json())).toBeUndefined();
  });

  it("設定の無い配備でも答える。頼めない人には 404", async () => {
    const off = await get(path, { enabled: false });
    expect(off.res.json()).toMatchObject({ enabled: false, waiting: 0 });
    expect(contractProblem(path, off.res.json())).toBeUndefined();
    expect((await get(path, { allowed: false })).res.statusCode).toBe(404);
  });
});

describe("一覧の行の欄", () => {
  const rows = [
    { id: "a", capturedAt: SINCE },
    { id: "b", capturedAt: SINCE },
  ];

  it("渡してよい行だけを訊き、ほかは null", async () => {
    const asked: string[][] = [];
    const reads = {
      summaries: (archives: readonly { id: string }[]) => {
        asked.push(archives.map((archive) => archive.id));
        return Promise.resolve(new Map([["a", { state: "done", verdict: "same" } as const]]));
      },
    };
    const found = await withFidelity(reads, rows, (row) => (row.id === "a" ? row : undefined));
    expect(asked).toEqual([["a"]]);
    expect(found.map((row) => row.fidelity)).toEqual([{ state: "done", verdict: "same" }, null]);
  });

  it("結果を引けなくても、一覧は答える（欄は null）", async () => {
    const down = { summaries: () => Promise.reject(new Error("DB が答えない")) };
    expect((await withFidelity(down, rows, (row) => row)).map((r) => r.fidelity)).toEqual([
      null,
      null,
    ]);
  });

  it("設定の無い配備・見せてよい行が無い時は、訊かずに null", async () => {
    let asked = 0;
    const never = { summaries: () => ((asked += 1), Promise.resolve(new Map())) };
    expect((await withFidelity(undefined, rows, (row) => row)).map((r) => r.fidelity)).toEqual([
      null,
      null,
    ]);
    expect((await withFidelity(never, rows, () => undefined)).map((r) => r.fidelity)).toEqual([
      null,
      null,
    ]);
    expect(asked).toBe(0);
  });
});
