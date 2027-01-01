import { afterEach, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import http from "node:http";
import { Readable } from "node:stream";
import Fastify, { type FastifyError, type FastifyInstance } from "fastify";
import { fromBuffer } from "yauzl-promise";
import {
  registerReplayBundleRoutes,
  type ReplayBundleRouteDeps,
} from "../src/api/replay-bundle.js";
import { createDownloadSlots, type DownloadSlots } from "../src/api/download-slots.js";
import { planStoredZip } from "../src/replay-bundle/stored-zip.js";
import { streamAllowanceMs } from "../src/api/replay-bundle.js";
import { recordingDb } from "./recording-db.js";

/**
 * 合本を 1 つの WACZ に包んで落とすエンドポイント (`GET /api/crawls/:id/replay-bundle/wacz`。CAPTURE-33)。
 *
 * 答えは本物の HTTP で受ける (流す・切る・止まるを見るため、`inject` でなく `listen`)。DB は SQL を記録する代役、
 * 保管庫は鍵からバイト列を返す代役、OpenFGA は `can_submit` と archive ごとの `can_view` を返す代役。認可の**式**
 * (model) は変えないので、ここで見るのは経路 (全部を訊く・1 本でも偽なら断る・強い一貫性で訊く)。
 */

const CRAWL = "3f2a1b2c-0000-4000-8000-000000000033";
const BUILT_AT = "2026-11-05T03:30:00.000Z";
const sha = (b: Buffer): string => `sha256:${createHash("sha256").update(b).digest("hex")}`;

interface Fixture {
  members: { id: string; name: string; key: string; bytes: Buffer }[];
  replay: Buffer;
  pages: Buffer;
  digest?: Buffer;
}

const fixture = (count: number, opts: { size?: number } = {}): Fixture => {
  const members = Array.from({ length: count }, (_, i) => {
    const id = `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
    const name = `${id}_${CRAWL}.browserhive.wacz`;
    const bytes =
      opts.size === undefined
        ? Buffer.from(`作り物の WACZ ${String(i)}`.repeat(50 + i))
        : Buffer.alloc(opts.size, i + 1);
    return { id, name, key: name, bytes };
  });
  const replay = Buffer.from(
    JSON.stringify({
      title: "クロール 3f2a1b2c の合本 r2",
      resources: members.map((m) => ({
        name: m.name,
        path: `/wacz/${m.key}`,
        hash: sha(m.bytes),
        crawlId: CRAWL,
      })),
      pagesQueryUrl: `/q/org/acme/crawls/${CRAWL}/r2/pages`,
      initialPages: [],
      totalPages: count,
      replayBundle: {
        version: 1,
        crawlId: CRAWL,
        rev: 2,
        depth: 1,
        builtAt: BUILT_AT,
        members: count,
      },
    }),
  );
  return {
    members,
    replay,
    pages: Buffer.from(JSON.stringify({ version: 1, crawlId: CRAWL, rev: 2, pages: [] })),
  };
};

interface Built {
  base: string;
  app: FastifyInstance;
  slots: DownloadSlots;
  batchChecks: { objects: string[]; consistency: unknown }[];
  /** 保管庫から本文を読んだ鍵 (HEAD は数えない)。 */
  reads: string[];
}

let opened: FastifyInstance[] = [];
afterEach(async () => {
  await Promise.all(opened.map((app) => app.close()));
  opened = [];
});

const build = async (
  fx: Fixture,
  opts: {
    /** 閲覧権限のない archive の id。 */
    hidden?: string[];
    /** archives の行を返さない id。 */
    noRow?: string[];
    /** 保管庫が返すバイト列を替える鍵。 */
    swapped?: Record<string, Buffer>;
    /** 保管庫が本文の初めの chunk だけを返して止まる鍵。 */
    hang?: string[];
    /** 保管庫が大きさを違えて答える鍵。 */
    wrongSize?: string[];
    storeStallMs?: number;
    /** 保管庫の HEAD を、この ms 待たせる。 */
    headDelayMs?: number;
    submit?: boolean;
    slots?: DownloadSlots;
    maxMembers?: number;
    stallMs?: number;
    crawlRow?: object | null;
  } = {},
): Promise<Built> => {
  const store = new Map<string, Buffer>();
  for (const m of fx.members) store.set(m.key, m.bytes);
  const dir = `org/acme/crawls/${CRAWL}/r2`;
  store.set(`${dir}/replay.json`, fx.replay);
  store.set(`${dir}/pages.json`, fx.pages);
  if (fx.digest) store.set(`${dir}/replay-digest.json`, fx.digest);
  const rows = fx.members
    .filter((m) => !(opts.noRow ?? []).includes(m.id))
    .map((m) => ({
      id: m.id,
      objectKey: m.key,
      waczBytes: String(m.bytes.length),
      waczSha256: sha(m.bytes).slice(7),
    }));
  const { db } = recordingDb([
    opts.crawlRow === null ? [] : [opts.crawlRow ?? { orgId: "acme", replayBundleRev: 2 }],
    rows,
  ]);
  const reads: string[] = [];
  const s3 = {
    send: (command: { constructor: { name: string }; input: { Key: string } }) => {
      const key = command.input.Key;
      const bytes = opts.swapped?.[key] ?? store.get(key);
      if (bytes === undefined)
        return Promise.reject(Object.assign(new Error("no such key"), { name: "NoSuchKey" }));
      if (command.constructor.name === "HeadObjectCommand")
        return new Promise((r) => setTimeout(r, opts.headDelayMs ?? 0)).then(() => ({
          ContentLength:
            (store.get(key)?.length ?? 0) + ((opts.wrongSize ?? []).includes(key) ? 1 : 0),
        }));
      reads.push(key);
      if ((opts.hang ?? []).includes(key)) {
        const body = new Readable({ read: () => undefined });
        body.push(bytes.subarray(0, 10));
        return Promise.resolve({ Body: body, ContentLength: bytes.length });
      }
      const body = Object.assign(Readable.from([bytes]), {
        transformToByteArray: () => Promise.resolve(new Uint8Array(bytes)),
      });
      return Promise.resolve({ Body: body, ContentLength: bytes.length });
    },
  };
  const batchChecks: Built["batchChecks"] = [];
  const fga = {
    check: () => Promise.resolve({ allowed: opts.submit ?? true }),
    batchCheck: (body: { checks: { object: string }[] }, options: { consistency?: unknown }) => {
      batchChecks.push({
        objects: body.checks.map((c) => c.object),
        consistency: options.consistency,
      });
      return Promise.resolve({
        result: body.checks.map((c) => ({
          allowed: !(opts.hidden ?? []).includes(c.object.replace(/^archive:/, "")),
          request: { object: c.object },
        })),
      });
    },
  };
  const slots = opts.slots ?? createDownloadSlots(2);
  const app = Fastify({ logger: false, ajv: { customOptions: { removeAdditional: false } } });
  app.setErrorHandler((error: FastifyError, _request, reply) => {
    if (error.statusCode !== undefined && error.statusCode < 500) return reply.send(error);
    return reply.code(500).send({ error: "internal error", message: error.message });
  });
  registerReplayBundleRoutes(app, {
    db,
    fga,
    s3,
    bucket: "browserhive",
    resolveIdentity: () => Promise.resolve({ subject: "alice", organizations: ["acme"] }),
    downloadSlots: slots,
    ...(opts.maxMembers === undefined ? {} : { maxMembers: opts.maxMembers }),
    ...(opts.stallMs === undefined ? {} : { stallMs: opts.stallMs }),
    ...(opts.storeStallMs === undefined ? {} : { storeStallMs: opts.storeStallMs }),
  } as unknown as ReplayBundleRouteDeps);
  const address = await app.listen({ host: "127.0.0.1", port: 0 });
  opened.push(app);
  return { base: address, app, slots, batchChecks, reads };
};

/** 取った・解いたを数える枠 (見回りの間に流しが終わっても、取ったことを見逃さない)。 */
const countedSlots = (max = 2): DownloadSlots & { acquired: () => number } => {
  const inner = createDownloadSlots(max);
  let acquired = 0;
  return {
    acquire: (subject) => {
      const release = inner.acquire(subject);
      if (release !== undefined) acquired += 1;
      return release;
    },
    inUse: () => inner.inUse(),
    acquired: () => acquired,
  };
};

/** 枠が取られ、解かれるまで待つ (`limitMs` を過ぎたら、その時の数を返す)。 */
const releasedWithin = async (
  slots: ReturnType<typeof countedSlots>,
  limitMs: number,
): Promise<{ acquired: number; inUse: number }> => {
  const deadline = Date.now() + limitMs;
  while (Date.now() < deadline && !(slots.acquired() > 0 && slots.inUse() === 0)) {
    await new Promise((r) => setTimeout(r, 10));
  }
  return { acquired: slots.acquired(), inUse: slots.inUse() };
};

const url = (b: Built, query = ""): string =>
  `${b.base}/api/crawls/${CRAWL}/replay-bundle/wacz${query}`;

/** 答えを受け切る。接続が途中で切れたら、受けた分と誤りを返す。 */
const receive = (
  target: string,
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer; cut: boolean }> =>
  new Promise((resolve) => {
    http.get(target, (res) => {
      const parts: Buffer[] = [];
      let cut = false;
      res.on("data", (c: Buffer) => parts.push(c));
      res.on("aborted", () => (cut = true));
      res.on("error", () => (cut = true));
      res.on("close", () =>
        resolve({
          status: res.statusCode ?? 0,
          headers: res.headers,
          body: Buffer.concat(parts),
          cut: cut || !res.complete,
        }),
      );
    });
  });

describe("GET /api/crawls/:id/replay-bundle/wacz", () => {
  it("合本の WACZ をバイトのまま無圧縮の zip に包み、合本の file と外の datapackage.json を足す", async () => {
    const fx = fixture(3);
    const b = await build(fx);
    const res = await receive(url(b));
    expect(res.status).toBe(200);
    expect(res.cut).toBe(false);
    expect(Number(res.headers["content-length"])).toBe(res.body.length);
    expect(res.headers["content-type"]).toBe("application/wacz+zip");
    expect(res.headers["content-disposition"]).toBe(
      `attachment; filename="crawl-${CRAWL}-r2.multi.wacz"`,
    );

    const zip = await fromBuffer(res.body);
    const entries: { name: string; method: number; bytes: Buffer }[] = [];
    for await (const entry of zip) {
      const stream = await entry.openReadStream();
      const parts: Buffer[] = [];
      for await (const c of stream) parts.push(c as Buffer);
      entries.push({
        name: entry.filename,
        method: entry.compressionMethod,
        bytes: Buffer.concat(parts),
      });
    }
    await zip.close();
    expect(entries.map((e) => e.name)).toEqual([
      ...fx.members.map((m) => m.name),
      "replay.json",
      "pages.json",
      "datapackage.json",
    ]);
    expect(entries.every((e) => e.method === 0)).toBe(true);
    for (const [i, m] of fx.members.entries()) expect(entries[i]?.bytes.equals(m.bytes)).toBe(true);
    expect(entries[3]?.bytes.equals(fx.replay)).toBe(true);

    const dp = JSON.parse((entries[5]?.bytes ?? Buffer.alloc(0)).toString("utf8")) as Record<
      string,
      unknown
    >;
    expect(dp["profile"]).toBe("multi-wacz-package");
    expect(dp["created"]).toBe(BUILT_AT);
    expect(dp["browserhive:capture"]).toBeUndefined();
    expect(String(dp["title"])).toContain("外は署名なし");
    expect(dp["resources"]).toEqual(
      fx.members.map((m) => ({
        name: m.name,
        path: m.name,
        hash: sha(m.bytes),
        bytes: m.bytes.length,
      })),
    );
    expect(dp["capture-ledger:replayBundle"]).toEqual({
      crawlId: CRAWL,
      rev: 2,
      files: [
        { path: "replay.json", hash: sha(fx.replay), bytes: fx.replay.length },
        { path: "pages.json", hash: sha(fx.pages), bytes: fx.pages.length },
      ],
    });
    // 入る WACZ を全部、古い答えを許さずに訊く
    expect(b.batchChecks).toEqual([
      { objects: fx.members.map((m) => `archive:${m.id}`), consistency: "HIGHER_CONSISTENCY" },
    ]);
    expect(b.slots.inUse()).toBe(0);
  });

  it("署名したバージョンは replay-digest.json も入れる", async () => {
    const fx = { ...fixture(1), digest: Buffer.from('{"path":"replay.json"}') };
    const res = await receive(url(await build(fx)));
    const zip = await fromBuffer(res.body);
    const names: string[] = [];
    for await (const entry of zip) names.push(entry.filename);
    await zip.close();
    expect(names).toEqual([
      fx.members[0]?.name,
      "replay.json",
      "pages.json",
      "replay-digest.json",
      "datapackage.json",
    ]);
  });

  it("同じバージョンを 2 度落とすと、同じバイト列になる", async () => {
    const fx = fixture(2);
    const one = await receive(url(await build(fx)));
    const two = await receive(url(await build(fx)));
    expect(sha(one.body)).toBe(sha(two.body));
  });

  it("閲覧権限のない WACZ が 1 本でも在れば 404 で、名も鍵も数も言わない", async () => {
    const fx = fixture(3);
    const res = await receive(url(await build(fx, { hidden: [fx.members[1]?.id ?? ""] })));
    expect(res.status).toBe(404);
    expect(JSON.parse(res.body.toString("utf8"))).toEqual({ error: "not found" });
    expect(res.headers["content-disposition"]).toBeUndefined();
  });

  it("このクロールのアーカイブの行に当たらない WACZ を含むバージョンは 404", async () => {
    const fx = fixture(2);
    const b = await build(fx, { noRow: [fx.members[0]?.id ?? ""] });
    const res = await receive(url(b));
    expect(res.status).toBe(404);
    expect(b.batchChecks).toEqual([]);
  });

  it("WACZ が 0 本のバージョンは 404 (訊く物が無いのに中身を渡さない)", async () => {
    const b = await build(fixture(0));
    expect((await receive(url(b))).status).toBe(404);
    expect(b.batchChecks).toEqual([]);
  });

  it("can_submit の無い人・合本のバージョンの無いクロールは 404", async () => {
    expect((await receive(url(await build(fixture(1), { submit: false })))).status).toBe(404);
    expect(
      (
        await receive(
          url(await build(fixture(1), { crawlRow: { orgId: "acme", replayBundleRev: null } })),
        )
      ).status,
    ).toBe(404);
    expect((await receive(url(await build(fixture(1)), "?rev=9"))).status).toBe(404);
  });

  it("既定の上限は 300 本 (300 本は落とせ、301 本のバージョンは 413)", async () => {
    expect((await receive(url(await build(fixture(300))))).status).toBe(200);
    const res = await receive(url(await build(fixture(301))));
    expect(res.status).toBe(413);
    expect(JSON.parse(res.body.toString("utf8"))).toMatchObject({ error: "too many WACZ" });
  });

  it("本数が上限を超えるバージョンは 413", async () => {
    const res = await receive(url(await build(fixture(3), { maxMembers: 2 })));
    expect(res.status).toBe(413);
    expect(JSON.parse(res.body.toString("utf8"))).toMatchObject({ error: "too many WACZ" });
  });

  it("保管庫の WACZ が replay.json の hash と違えば、途中で接続を壊し、受け手は Content-Length より短い物しか受けない", async () => {
    const fx = fixture(2);
    const victim = fx.members[1];
    if (victim === undefined) throw new Error("見本が無い");
    const b = await build(fx, {
      swapped: { [victim.key]: Buffer.alloc(victim.bytes.length, 0x41) },
    });
    const res = await receive(url(b));
    expect(res.status).toBe(200);
    expect(res.cut).toBe(true);
    expect(res.body.length).toBeLessThan(Number(res.headers["content-length"]));
    await new Promise((r) => setTimeout(r, 20));
    expect(b.slots.inUse()).toBe(0);
  });

  it("枠が埋まっていれば 503 と Retry-After を返し、同じ人の 2 本目も断る", async () => {
    const slots = createDownloadSlots(2);
    const held = slots.acquire("alice");
    const res = await receive(url(await build(fixture(1), { slots })));
    expect(res.status).toBe(503);
    expect(res.headers["retry-after"]).toBe("30");
    held?.();
    const other = createDownloadSlots(1);
    other.acquire("bob");
    expect((await receive(url(await build(fixture(1), { slots: other })))).status).toBe(503);
  });

  it("受け手が読まずに止まれば、接続を切って枠を空ける", async () => {
    const fx = fixture(1, { size: 32 * 1024 * 1024 });
    const slots = countedSlots();
    const b = await build(fx, { stallMs: 200, slots });
    // 止まった受け手は読まないので、自分の側では切れたことに気づかない。枠が空いたかを capture-ledger の側で見る
    const req = http.get(url(b), (res) => res.pause());
    req.on("error", () => undefined);
    const seen = await releasedWithin(slots, 5000);
    req.destroy();
    expect(seen).toEqual({ acquired: 1, inUse: 0 });
  });

  it("閲覧権限のない人には、上限を超えるバージョンも・保管庫と食い違うバージョンも 404 で、本数も言わない", async () => {
    const fx = fixture(3);
    const hidden = [fx.members[0]?.id ?? ""];
    const tooMany = await receive(url(await build(fx, { hidden, maxMembers: 2 })));
    expect(tooMany.status).toBe(404);
    expect(tooMany.body.toString("utf8")).not.toContain("3");
    const b = await build(fx, { hidden, wrongSize: [fx.members[1]?.key ?? ""] });
    expect((await receive(url(b))).status).toBe(404);
    expect(b.reads.filter((k) => k.endsWith(".wacz"))).toEqual([]);
  });

  it("HEAD は頭だけを返し、WACZ を読まず、枠を空ける", async () => {
    const fx = fixture(2);
    const full = await receive(url(await build(fx)));
    const b = await build(fx);
    const head = await new Promise<{ status: number; length: string | undefined; body: number }>(
      (resolve) => {
        const req = http.request(url(b), { method: "HEAD" }, (res) => {
          let n = 0;
          res.on("data", (c: Buffer) => (n += c.length));
          res.on("end", () =>
            resolve({
              status: res.statusCode ?? 0,
              length: res.headers["content-length"],
              body: n,
            }),
          );
        });
        req.end();
      },
    );
    expect(head).toEqual({ status: 200, length: String(full.body.length), body: 0 });
    expect(b.reads.filter((k) => k.endsWith(".wacz"))).toEqual([]);
    expect(b.slots.inUse()).toBe(0);
  });

  it("保管庫が本文の途中で止まれば、切って枠を空ける", async () => {
    const fx = fixture(2);
    const b = await build(fx, { hang: [fx.members[1]?.key ?? ""], storeStallMs: 100 });
    const res = await receive(url(b));
    expect(res.cut).toBe(true);
    expect(res.body.length).toBeLessThan(Number(res.headers["content-length"]));
    await new Promise((r) => setTimeout(r, 20));
    expect(b.slots.inUse()).toBe(0);
  });

  it("受け手が先に切れれば、止まりの時計を待たずに枠を空ける", async () => {
    // 受け手が切れる前に流し終わらないよう、溜まりより十分大きい WACZ にする
    const fx = fixture(1, { size: 64 * 1024 * 1024 });
    const slots = countedSlots();
    const b = await build(fx, { stallMs: 60_000, slots });
    const req = http.get(url(b), (res) => {
      res.once("data", () => req.destroy());
    });
    req.on("error", () => undefined);
    // 止まりの時計 (60 秒) よりずっと早く空く
    expect(await releasedWithin(slots, 5000)).toEqual({ acquired: 1, inUse: 0 });
  });
});

describe("計画の間に切れた受け手", () => {
  it("HEAD を打つ間に受け手が切れても、止まりの時計を待たずに枠を空ける", async () => {
    const fx = fixture(1, { size: 4 * 1024 * 1024 });
    const slots = countedSlots();
    const b = await build(fx, { stallMs: 60_000, headDelayMs: 500, slots });
    const req = http.get(url(b));
    req.on("error", () => undefined);
    // 枠を取って、HEAD を待っている間に切る
    for (let i = 0; i < 200 && slots.acquired() === 0; i++)
      await new Promise((r) => setTimeout(r, 5));
    expect(slots.acquired()).toBe(1);
    req.destroy();
    expect(await releasedWithin(slots, 5000)).toEqual({ acquired: 1, inUse: 0 });
  });
});

describe("streamAllowanceMs", () => {
  it("10 分に、毎秒 1 MiB で流す時間を足す", () => {
    expect(streamAllowanceMs(0)).toBe(600_000);
    expect(streamAllowanceMs(10 * 1024 * 1024)).toBe(610_000);
    expect(streamAllowanceMs(4_500_000_000)).toBe(
      600_000 + Math.ceil(4_500_000_000 / 1048576) * 1000,
    );
  });
});

describe("planStoredZip", () => {
  it("4 GiB を超える entry と、その後ろの entry に ZIP64 の欄を付け、終わりに ZIP64 の記録を足す", () => {
    const big = 5_000_000_000;
    const plan = planStoredZip(
      [
        { name: "small.wacz", size: 10 },
        { name: "big.wacz", size: big },
        { name: "after.wacz", size: 10 },
      ],
      new Date(BUILT_AT),
    );
    expect(plan.entries.map((e) => e.zip64)).toEqual([false, true, true]);
    expect(plan.zip64End).toBe(true);
    // 小さい entry: 見出し 30 + 名 + 中身 + data descriptor 16。ZIP64 の entry: 見出し 30 + 名 + 欄 20 + 中身 + 24
    const first = 30 + "small.wacz".length + 10 + 16;
    const second = 30 + "big.wacz".length + 20 + big + 24;
    expect(plan.entries[2]?.offset).toBe(first + second);
    expect(plan.total).toBe(plan.centralStart + plan.centralLength + 56 + 20 + 22);
  });

  it("小さな zip には ZIP64 の欄を付けない (古い道具でも開ける)", () => {
    const plan = planStoredZip([{ name: "a.wacz", size: 100 }], new Date(BUILT_AT));
    expect(plan.entries[0]?.zip64).toBe(false);
    expect(plan.zip64End).toBe(false);
  });
});
