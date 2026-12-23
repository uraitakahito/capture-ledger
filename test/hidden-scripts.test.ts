/**
 * 中身をアーカイブに残さない capture scripts (CAPTURE-74)。
 *
 * 見ているのは、隠した物が漏れないこと: 別名と乱数が付くのは隠す本だけで、flow の `scripts` にも変換サービスにも API の
 * 答えにも乱数が出ず、段の控えにも残らない。預かる route は、中身の合わない物と隠していない物を断る。
 *
 * 表の CHECK と生成列は代役では見えない。CI の `src/tools/scripts-smoke.ts` が本物の Postgres で見る。
 */
import { createHash } from "node:crypto";

import Fastify, { type FastifyInstance } from "fastify";
import { describe, expect, it } from "vitest";

import { registerCrawlRoutes, type CrawlRouteDeps } from "../src/api/crawls.js";
import { parseCaptureFormats } from "../src/config/capture-formats.js";
import { flowArgs } from "../src/crawl/dispatch.js";
import {
  insertLevel,
  levelDispatcher,
  scriptsForFlow,
  toDispatched,
  type DispatchedCrawl,
} from "../src/crawl/launch.js";
import type { CrawlScript } from "../src/db/database.js";
import { discloseHidden } from "../src/scripts/disclose.js";
import {
  bothHiddenAndShown,
  digestOf,
  hiddenWithOptions,
  markHidden,
} from "../src/scripts/hidden.js";
import { recordingDb } from "./recording-db.js";

const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");
const script = (id: string, extra: Partial<CrawlScript> = {}): CrawlScript => ({
  id,
  version: 1,
  phase: "behavior",
  source: `// ${id}\n`,
  sha256: sha256(`// ${id}\n`),
  options: {},
  ...extra,
});
const NONCE = "5f1c2d3e4a5b6c7d8e9f00112233445566778899aabbccddeeff0123456789ab";
const CRAWL_ID = "456a75bf-7082-49a7-86ce-e2fb24e879da";
/** 隠さない本を挟んだ並び。別名の番号と位置が別の物であることを見る */
const MIXED = [
  script("inline-secret-steps", { archive: "digest" }),
  script("autoscroll", { options: { maxSteps: 60 } }),
  script("members-only", { archive: "digest", phase: "preload" }),
];

describe("別名と乱数を付ける", () => {
  it("隠す本にだけ、並びの順に hidden-1 から付ける。隠さない本は変えない", () => {
    const marked = markHidden(MIXED, () => NONCE);
    expect(marked.map((s) => s.hidden?.alias)).toEqual(["hidden-1", undefined, "hidden-2"]);
    expect(marked[1]).toBe(MIXED[1]);
  });

  it("乱数は 64 字の 16 進で、本ごと・呼ぶたびに違う", () => {
    const nonces = [...markHidden(MIXED), ...markHidden(MIXED)].flatMap(
      (s) => s.hidden?.nonce ?? [],
    );
    expect(nonces).toHaveLength(4);
    expect(new Set(nonces).size).toBe(4);
    for (const nonce of nonces) expect(nonce).toMatch(/^[0-9a-f]{64}$/);
  });

  it("指紋は、仕様の見本と同じ値になる", () => {
    expect(digestOf(NONCE, 'document.title = "x";')).toBe(
      "sha256:84a728d86d57dc3ba3f7ff356192c49a7a4389342bffdc279031cf712ffaf032",
    );
  });
});

describe("flow へ送る形に分ける", () => {
  it("隠す本は hiddenScripts に、元の並びの中の位置つきで分け、scripts には残さない", () => {
    const sent = scriptsForFlow(markHidden(MIXED, () => NONCE));
    expect(sent.scripts.map((s) => s.id)).toEqual(["autoscroll"]);
    expect(sent.hiddenScripts).toEqual([
      { ...toDispatched(MIXED[0]!), position: 0, alias: "hidden-1", nonce: NONCE },
      { ...toDispatched(MIXED[2]!), position: 2, alias: "hidden-2", nonce: NONCE },
    ]);
    expect(JSON.stringify(sent.scripts)).not.toContain("secret-steps");
  });

  it("別名の無い隠す本は投げる —— 隠さない本として送らない", () => {
    expect(() => scriptsForFlow(MIXED)).toThrow();
  });

  it("webhook の本文では hidden_scripts に載る。無くても空の並びを鍵ごと送る", () => {
    const level = { hiddenScripts: [] } as unknown as DispatchedCrawl;
    expect(flowArgs(level)).toEqual({ hidden_scripts: [] });
  });

  it("変換サービスへ渡す形には、乱数も別名も隠す印も載らない", () => {
    const [hidden] = markHidden(MIXED, () => NONCE);
    expect(Object.keys(toDispatched(hidden!)).sort()).toEqual(
      Object.keys(toDispatched(MIXED[1]!)).sort(),
    );
    expect(JSON.stringify(toDispatched(hidden!))).not.toContain(NONCE);
  });
});

describe("段の控え", () => {
  const marked = markHidden(MIXED, () => NONCE);
  const LEVEL = {
    crawlId: CRAWL_ID,
    depth: 0,
    levelKey: "7a1c0f00-5d2e-4b6a-9c3d-0000000000c1",
    ...scriptsForFlow(marked),
  } as unknown as DispatchedCrawl;

  it("隠す本は控えに残さない —— 乱数の置き場をクロールの行の 1 か所にする", async () => {
    const { db, queries } = recordingDb();
    await insertLevel(db, LEVEL);
    const written = JSON.stringify(queries);
    expect(written).toContain("autoscroll");
    expect(written).not.toContain(NONCE);
    expect(written).not.toContain("secret-steps");
  });

  it("送り直すときは、クロールの行から同じ別名と乱数で作り直して載せる", async () => {
    const args: Partial<DispatchedCrawl> = { ...LEVEL };
    delete args.hiddenScripts;
    const { db } = recordingDb([
      [],
      [
        {
          crawlId: CRAWL_ID,
          depth: 0,
          args,
          attempts: 1,
          lastError: null,
          createdAt: new Date(),
          crawlState: "running",
          captureScripts: marked,
        },
      ],
    ]);
    const sent: DispatchedCrawl[] = [];
    await levelDispatcher({
      db,
      dispatch: (level) => {
        sent.push(level);
        return Promise.resolve(undefined);
      },
      writeReplayBundle: () => Promise.resolve(undefined),
    }).tick();
    expect(sent).toEqual([LEVEL]);
  });
});

describe("始める前に断る組", () => {
  it("渡す値を持つ隠す本を名指す。隠さない本の渡す値は見ない", () => {
    expect(
      hiddenWithOptions([...MIXED, script("x", { archive: "digest", options: { a: 1 } })]),
    ).toEqual(["x"]);
  });

  it("同じ中身を隠す・隠さないの両方で頼めば、両方の id を名指す", () => {
    const same = { source: "void 0;", sha256: sha256("void 0;") };
    expect(
      bothHiddenAndShown([
        script("a", { ...same, archive: "digest" }),
        script("b", same),
        ...MIXED,
      ]),
    ).toEqual(["a", "b"]);
    expect(bothHiddenAndShown(MIXED)).toEqual([]);
  });
});

describe("原本を預かるエンドポイント", () => {
  const JS = "(() => {\n  /* 走る JavaScript */\n})();\n";
  const row = (extra: Partial<CrawlScript> = {}) => {
    const [hidden, ...rest] = markHidden(MIXED, () => NONCE);
    return { captureScripts: [{ ...hidden!, ...extra }, ...rest] };
  };
  const send = async (
    rows: readonly object[],
    body: Record<string, unknown> = {},
    opts: { allowed?: boolean; identity?: boolean } = {},
  ) => {
    const { db, queries } = recordingDb([rows]);
    // server.ts と同じ ajv 設定 —— 知らない鍵を落とさずに拒む
    const app: FastifyInstance = Fastify({ ajv: { customOptions: { removeAdditional: false } } });
    registerCrawlRoutes(app, {
      db,
      fga: { check: () => Promise.resolve({ allowed: opts.allowed ?? true }) },
      resolveIdentity: () =>
        Promise.resolve(
          opts.identity === false ? undefined : { subject: "flow", organizations: ["acme"] },
        ),
      dispatch: () => Promise.resolve(undefined),
      capture: parseCaptureFormats("wacz", false),
    } as unknown as CrawlRouteDeps);
    const res = await app.inject({
      method: "POST",
      url: `/api/crawls/${CRAWL_ID}/hidden-scripts`,
      payload: { alias: "hidden-1", sha256: sha256(JS), source: JS, ...body },
    });
    await app.close();
    return { res, sqls: queries.map((q) => q.sql), queries };
  };

  it("行を締めて (for update) 読み、原本を入れ、その 1 本にだけ JS の SHA-256 を写す", async () => {
    const { res, sqls, queries } = await send([row()]);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ alias: "hidden-1", sha256: sha256(JS) });
    expect(sqls.map((q) => q.split(" ").slice(0, 3).join(" "))).toEqual([
      "begin",
      'select "capture_scripts" from',
      'insert into "hidden_script_sources"',
      'update "crawls" set',
      "commit",
    ]);
    expect(sqls[1]).toMatch(/for update$/);
    // 終わったクロールは引けず、404 になる
    expect(sqls[1]).toContain('"state" = ');
    expect(queries[1]?.parameters).toEqual([CRAWL_ID, "running"]);
    expect(sqls[2]).toContain('on conflict ("sha256") do nothing');
    const written = JSON.parse(queries[3]?.parameters[0] as string) as CrawlScript[];
    expect(written.map((s) => s.jsSha256)).toEqual([sha256(JS), undefined, undefined]);
    expect(res.body).not.toContain(NONCE);
  });

  it("同じ物の 2 度目 (次の段) は、行を書き替えずに 200", async () => {
    const { res, sqls } = await send([row({ jsSha256: sha256(JS) })]);
    expect(res.statusCode).toBe(200);
    expect(sqls.some((q) => q.startsWith("update"))).toBe(false);
  });

  it("前と違う中身なら 409 で、何も書かない", async () => {
    const { res, sqls } = await send([row({ jsSha256: "0".repeat(64) })]);
    expect(res.statusCode).toBe(409);
    expect(sqls.some((q) => /^(insert|update)/.test(q))).toBe(false);
  });

  it("SHA-256 が中身と合わなければ 400 で、DB を引かない", async () => {
    const { res, sqls } = await send([row()], { sha256: "0".repeat(64) });
    expect(res.statusCode).toBe(400);
    expect(sqls).toEqual([]);
  });

  it("無いクロールも、そのクロールに無い別名も 404 で、何も書かない", async () => {
    for (const [rows, body] of [
      [[], {}],
      [[row()], { alias: "hidden-9" }],
    ] as const) {
      const { res, sqls } = await send(rows, body);
      expect(res.statusCode).toBe(404);
      expect(sqls.some((q) => /^(insert|update)/.test(q))).toBe(false);
    }
  });

  it("元の名前では預けられない。知らない鍵も 400", async () => {
    expect((await send([row()], { alias: "autoscroll" })).res.statusCode).toBe(400);
    expect((await send([row()], { nonce: NONCE })).res.statusCode).toBe(400);
  });

  it("名乗らなければ 401、許可が無ければ 404 で、DB を引かない", async () => {
    const stranger = await send([row()], {}, { identity: false });
    expect(stranger.res.statusCode).toBe(401);
    const refused = await send([row()], {}, { allowed: false });
    expect(refused.res.statusCode).toBe(404);
    expect([...stranger.sqls, ...refused.sqls]).toEqual([]);
  });
});

describe("原本と乱数を出す", () => {
  const JS = 'document.title = "x";';
  const marked = markHidden(MIXED, () => NONCE);
  const kept = marked.map((s) => (s.hidden ? { ...s, jsSha256: sha256(JS) } : s));
  const disclose = async (...results: (readonly object[])[]) => {
    const { db, queries } = recordingDb(results);
    const result = await discloseHidden(db, { crawlId: CRAWL_ID, by: "alice" });
    return { result, queries, sqls: queries.map((q) => q.sql) };
  };

  it("別名ごとに、元の名前・乱数・原本と、アーカイブの行と同じ指紋を返し、出したことを記録する", async () => {
    const { result, queries, sqls } = await disclose(
      [{ captureScripts: kept }],
      [{ sha256: sha256(JS), source: JS }],
    );
    expect(result).toMatchObject({
      kind: "ok",
      scripts: [
        { alias: "hidden-1", id: "inline-secret-steps", nonce: NONCE, source: JS },
        { alias: "hidden-2", id: "members-only", nonce: NONCE, source: JS },
      ],
    });
    expect(result.kind === "ok" && result.scripts[0]?.digest).toBe(
      "sha256:84a728d86d57dc3ba3f7ff356192c49a7a4389342bffdc279031cf712ffaf032",
    );
    const at = sqls.findIndex((q) => q.startsWith('insert into "hidden_script_disclosures"'));
    expect(at).toBeGreaterThan(-1);
    expect(queries[at]?.parameters).toEqual([
      CRAWL_ID,
      "hidden-1",
      "alice",
      CRAWL_ID,
      "hidden-2",
      "alice",
    ]);
  });

  it("原本が 1 本でも届いていなければ、何も出さず、記録も書かない", async () => {
    const { result, sqls } = await disclose(
      [{ captureScripts: [kept[0], kept[1], marked[2]] }],
      [{ sha256: sha256(JS), source: JS }],
    );
    expect(result).toEqual({ kind: "not-kept", aliases: ["hidden-2"] });
    expect(sqls.some((q) => q.startsWith("insert"))).toBe(false);
  });

  it("クロールが無い・隠した物が無いを、分けて言う", async () => {
    expect((await disclose([])).result).toEqual({ kind: "missing" });
    expect((await disclose([{ captureScripts: [MIXED[1]] }])).result).toEqual({ kind: "nothing" });
  });
});
