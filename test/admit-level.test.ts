import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * 段の報告から capture-ledger へ載せる経路。
 *
 * いちばん見たいのは **失敗の報告も一度は当たってみること**。報告は flow が BrowserHive の
 * 答えをどう受け取ったかで、正本は BrowserHive が成果物の隣に書く manifest —— 食い違えば
 * manifest を採る。もう 1 つは **取り込みのログの数を、`archives` に入るかどうかと関わらずに返す
 * こと**。時間切れや失敗の取り込みは WACZ を持たずに `archives` から弾かれるが、行を読みたいのは
 * そちらのほう。
 *
 * `getJsonObject` と `admitArchive` を偽物にしてある。この関数の仕事は「報告された鍵で
 * 読み、無いものは飛ばし、入ったものを数えて名前を返す」という段取りのほうなので、
 * S3 と DB の本物は要らない。
 */
vi.mock("../src/archive/s3.js", () => ({ getJsonObject: vi.fn() }));
vi.mock("../src/archive/admit.js", () => ({ admitArchive: vi.fn() }));
vi.mock("../src/fga/outbox-worker.js", () => ({ deliverOutboxRows: vi.fn() }));
// `readManifest` だけを偽物にする。**本物だと `undefined` を渡された時点で投げる**ので、
// 「飛ばした」と「投げて catch された」が同じ結果に見えてしまう (反証で素通りした)。
vi.mock("../src/archive/manifest.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/archive/manifest.js")>()),
  readManifest: vi.fn((raw: unknown) => raw),
}));

const { getJsonObject } = await import("../src/archive/s3.js");
const { admitArchive } = await import("../src/archive/admit.js");
const { readManifest } = await import("../src/archive/manifest.js");
const { deliverOutboxRows } = await import("../src/fga/outbox-worker.js");
const { admitLevel, DELIVER_DEADLINE_MS } = await import("../src/crawl/admit-level.js");

/** 段の報告が運んできたページ。鍵は BrowserHive の答えを模した綴り。 */
const page = (taskId: string, url: string) => ({
  taskId,
  url,
  manifestKey: `${taskId}_c1.result.json`,
});

/** BrowserHive が bucket に書くとおりの `.result.json`。 */
const manifest = (taskId: string) => ({
  taskId,
  url: "https://site.test/",
  labels: [],
  status: "success",
  timestamp: "2026-08-30T00:00:00.000Z",
  captureProcessingTimeMs: 100,
  artifacts: { wacz: `s3://b/${taskId}.wacz` },
});

const options = {
  db: {} as never,
  fga: {} as never,
  s3: {} as never,
  bucket: "b",
  crawlId: "c1",
  orgId: "acme",
  requestedBy: "alice",
};

beforeEach(() => {
  vi.mocked(getJsonObject).mockReset();
  vi.mocked(admitArchive).mockReset();
  vi.mocked(readManifest).mockClear();
  vi.mocked(deliverOutboxRows).mockReset();
  vi.mocked(deliverOutboxRows).mockResolvedValue({ delivered: 0, failed: 0 });
});

describe("capture-ledger に載せる", () => {
  it("manifest が在れば載せ、その URL を返す", async () => {
    vi.mocked(getJsonObject).mockResolvedValue(manifest("t1"));
    vi.mocked(admitArchive).mockResolvedValue({ archiveId: 7 } as never);

    const result = await admitLevel([page("t1", "https://site.test/a")], options);

    expect(result.registered).toBe(1);
    expect(result.admittedUrls).toEqual(["https://site.test/a"]);
  });

  /**
   * **これが拾い直しの本体。**
   *
   * 呼ぶ側は報告が `failed` のページも渡してくる。`admitLevel` は状態を見ずに
   * manifest に当たり、成功していれば載せて名前を返す —— 呼ぶ側はそれを見て
   * `crawl_pages` の状態を上げる。
   */
  it("報告の状態を見ない（`failed` として渡されたものも載せる）", async () => {
    vi.mocked(getJsonObject).mockResolvedValue(manifest("t2"));
    vi.mocked(admitArchive).mockResolvedValue({ archiveId: 8 } as never);

    // 呼ぶ側が `failed` と判断したページ。`CapturedPage` に状態の欄は無い ——
    // 状態で絞るのは呼ぶ側の仕事ではない、という形にしてある。
    const result = await admitLevel([page("t2", "https://site.test/b")], options);

    expect(result.admittedUrls).toEqual(["https://site.test/b"]);
  });

  // CAPTURE-506: 本物の照らしに通す。古い取り込みの時点の名 (after-behaviors) で飛ばさない
  it.each(["after-behaviors", "after-capture-scripts"])(
    "screenshots の時点が %s の manifest も、本物の照らしを通って載る",
    async (stage) => {
      const actual = await vi.importActual<typeof import("../src/archive/manifest.js")>(
        "../src/archive/manifest.js",
      );
      vi.mocked(readManifest).mockImplementationOnce(actual.readManifest);
      vi.mocked(getJsonObject).mockResolvedValue({
        ...manifest("t9"),
        screenshots: [
          { stage: "after-load", skipped: "disabled" },
          { stage, skipped: "disabled" },
        ],
      });
      vi.mocked(admitArchive).mockResolvedValue({ archiveId: 9 } as never);

      const result = await admitLevel([page("t9", "https://site.test/z")], options);

      expect(result.registered).toBe(1);
      expect(vi.mocked(admitArchive).mock.calls[0]?.[1]).toMatchObject({
        screenshots: [
          { stage: "after-load", skipped: "disabled" },
          { stage: "after-capture-scripts", skipped: "disabled" },
        ],
      });
    },
  );

  it("manifest がまだ無ければ飛ばす（reconcile が後で拾う）", async () => {
    // BrowserHive が書き終える前に段が閉じることはある。ここで投げると
    // 段の報告ごと 500 になって、クロールの進行が止まる。
    vi.mocked(getJsonObject).mockResolvedValue(undefined);

    const result = await admitLevel([page("t3", "https://site.test/c")], options);

    expect(result.registered).toBe(0);
    expect(result.admittedUrls).toEqual([]);
    // **`readManifest` に `undefined` を渡さないこと**が、この分岐の効き目。
    // 結果だけ見ると「投げて catch された」と区別が付かない。
    expect(readManifest).not.toHaveBeenCalled();
    expect(admitArchive).not.toHaveBeenCalled();
  });

  it("capture-ledger が受け付けなかったものは返さない", async () => {
    // `admitArchive` は成功かつ wacz が在るときだけ行を作る。失敗した取り込みの
    // manifest は在るので、**manifest が在ること自体は成功の証拠にならない**。
    vi.mocked(getJsonObject).mockResolvedValue(manifest("t4"));
    vi.mocked(admitArchive).mockResolvedValue({ archiveId: undefined });

    const result = await admitLevel([page("t4", "https://site.test/d")], options);

    expect(result.registered).toBe(0);
    expect(result.admittedUrls).toEqual([]);
  });

  it("1 件が落ちても残りを進める", async () => {
    // 遅れて拾えるものは遅れてよい。記録が遅れることよりクロールが止まるほうが重い。
    vi.mocked(getJsonObject)
      .mockRejectedValueOnce(new Error("S3 に届かない"))
      .mockResolvedValueOnce(manifest("t6"));
    vi.mocked(admitArchive).mockResolvedValue({ archiveId: 9 } as never);

    const result = await admitLevel(
      [page("t5", "https://site.test/e"), page("t6", "https://site.test/f")],
      options,
    );

    expect(result.admittedUrls).toEqual(["https://site.test/f"]);
  });

  /**
   * **鍵は組み直さない。** 見本は BrowserHive の命名規則では作れない綴り (接頭辞が
   * 違い、空白と `+` を含む) にしてある —— 規則どおりの名前だと、taskId と crawlId から
   * 組み直す実装でも同じ綴りになって緑で通る。
   */
  it("報告された鍵をそのまま読む", async () => {
    vi.mocked(getJsonObject).mockResolvedValue(undefined);
    await admitLevel(
      [{ taskId: "t7", url: "https://site.test/g", manifestKey: "elsewhere/x y+z.result.json" }],
      options,
    );

    expect(vi.mocked(getJsonObject).mock.calls[0]?.[2]).toBe("elsewhere/x y+z.result.json");
  });

  /**
   * どのクロールの取り込みか (`027`) は、報告を受けたクロールの id。manifest の correlationId は申し合わせなので
   * 読まない —— 見本の manifest はわざと別の correlationId を持つ。
   */
  it("登録するとき、報告を受けたクロールの id を渡す（manifest の correlationId ではない）", async () => {
    vi.mocked(getJsonObject).mockResolvedValue({ ...manifest("t9"), correlationId: "other" });
    vi.mocked(admitArchive).mockResolvedValue({ archiveId: 10 } as never);

    await admitLevel([page("t9", "https://site.test/i")], options);

    expect(vi.mocked(admitArchive).mock.calls[0]?.slice(2)).toEqual(["acme", "alice", "c1"]);
  });

  // manifest を書けなかった取り込み。読みに行く先が無いので、S3 に問い合わせもしない。
  it("鍵が無ければ読みに行かない", async () => {
    const result = await admitLevel(
      [{ taskId: "t8", url: "https://site.test/h", manifestKey: null }],
      options,
    );

    expect(getJsonObject).not.toHaveBeenCalled();
    expect(result.registered).toBe(0);
    expect(result.admittedUrls).toEqual([]);
  });
});

/**
 * 取り込みのログの数 (`025`)。数を取るのは `readManifest` の後・`admitArchive` の前で、`archives` に入るかどうかとは
 * 関わらない。返した数を `crawl_pages` に書くのは呼ぶ側 (`api/crawls.ts`)。
 */
describe("取り込みのログの数を返す", () => {
  const log = {
    lines: [],
    counts: { debug: 0, info: 2, warn: 1, error: 1 },
    dropped: 3,
  };
  /** 時間切れで WACZ の無い取り込み。BrowserHive は失敗の答えにも log を付ける。 */
  const timedOut = (taskId: string) => ({
    ...manifest(taskId),
    status: "timeout",
    artifacts: {},
    errorDetails: { type: "timeout", message: "capture exceeded its budget" },
    log,
  });

  it("WACZ が無く `archives` に入らなくても、数は返る（数を取るのは admitArchive の前）", async () => {
    vi.mocked(getJsonObject).mockResolvedValue(timedOut("t9"));
    vi.mocked(admitArchive).mockResolvedValue({ reason: "no-archive" });

    const result = await admitLevel([page("t9", "https://site.test/slow")], options);

    expect(result.registered).toBe(0);
    expect([...result.logCounts]).toEqual([
      ["t9", { debug: 0, info: 2, warn: 1, error: 1, dropped: 3 }],
    ]);
  });

  it("readManifest が投げたら、数は返らない", async () => {
    vi.mocked(getJsonObject).mockResolvedValue(timedOut("t10"));
    vi.mocked(readManifest).mockImplementationOnce(() => {
      throw new Error("manifest is not a BrowserHive CaptureResultReport: data/status …");
    });

    const result = await admitLevel([page("t10", "https://site.test/x")], options);

    expect(result.logCounts.size).toBe(0);
    expect(admitArchive).not.toHaveBeenCalled();
  });

  it("manifest が無ければ、数は返らない", async () => {
    vi.mocked(getJsonObject).mockResolvedValue(undefined);

    const result = await admitLevel([page("t11", "https://site.test/y")], options);

    expect(result.logCounts.size).toBe(0);
  });

  // 0 は「行が無かった」で、「読む物が無かった」とは別。列は NULL (読んでいない) のまま残す
  it("log の無い manifest（BrowserHive v24.0.0 より前）は数を返さない（0 で埋めない）", async () => {
    vi.mocked(getJsonObject).mockResolvedValue(manifest("t12"));
    vi.mocked(admitArchive).mockResolvedValue({ archiveId: 12 } as never);

    const result = await admitLevel([page("t12", "https://site.test/z")], options);

    expect(result.registered).toBe(1);
    expect(result.logCounts.size).toBe(0);
  });
});

/**
 * 入れた物の権限を、締める前に OpenFGA へ届ける (CAPTURE-334)。
 *
 * 呼ぶ側 (段の報告) は、`admitLevel` が返った後でクロールを締める。だから見るのは **待ってから返ること** —— 待たずに
 * 投げると、締めと競って、締まった直後の署名付き URL が 404 になる窓が残る。届かない・遅い時は、投げずに進む
 * (行はタイマーが届ける)。
 */
describe("入れた物の権限を、締める前に届ける", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("この段で積んだ outbox の行を、名指して届ける", async () => {
    vi.mocked(getJsonObject).mockImplementation((_s3, _bucket, key: string) =>
      Promise.resolve(manifest(key.split("_")[0] ?? "")),
    );
    vi.mocked(admitArchive)
      .mockResolvedValueOnce({ archiveId: "a1", outboxId: "11" })
      .mockResolvedValueOnce({ reason: "already-known" })
      .mockResolvedValueOnce({ archiveId: "a3", outboxId: "13" });

    await admitLevel(
      [
        page("t1", "https://site.test/a"),
        page("t2", "https://site.test/b"),
        page("t3", "https://site.test/c"),
      ],
      options,
    );

    expect(deliverOutboxRows).toHaveBeenCalledTimes(1);
    const [db, fga, ids, until] = vi.mocked(deliverOutboxRows).mock.calls[0] ?? [];
    expect(db).toBe(options.db);
    expect(fga).toBe(options.fga);
    // 既に在った取り込みは、最初の時に積んでいる。ここでは積んでいないので名指さない
    expect(ids).toEqual(["11", "13"]);
    expect(typeof until).toBe("number");
  });

  it("何も入らなかった段では、届ける手を呼ばない", async () => {
    vi.mocked(getJsonObject).mockResolvedValue(manifest("t1"));
    vi.mocked(admitArchive).mockResolvedValue({ reason: "already-known" });

    await admitLevel([page("t1", "https://site.test/a")], options);

    expect(deliverOutboxRows).not.toHaveBeenCalled();
  });

  it("届ける手が投げても、段は進む（数も URL も変わらない）", async () => {
    vi.mocked(getJsonObject).mockResolvedValue(manifest("t1"));
    vi.mocked(admitArchive).mockResolvedValue({ archiveId: "a1", outboxId: "11" });
    vi.mocked(deliverOutboxRows).mockRejectedValue(
      Object.assign(new Error("canceling statement due to lock timeout"), { code: "55P03" }),
    );

    const result = await admitLevel([page("t1", "https://site.test/a")], options);

    expect(result.registered).toBe(1);
    expect(result.admittedUrls).toEqual(["https://site.test/a"]);
  });

  it("届け終わるのを待ってから返る", async () => {
    vi.mocked(getJsonObject).mockResolvedValue(manifest("t1"));
    vi.mocked(admitArchive).mockResolvedValue({ archiveId: "a1", outboxId: "11" });
    let finish: (() => void) | undefined;
    vi.mocked(deliverOutboxRows).mockReturnValue(
      new Promise((resolve) => {
        finish = () => {
          resolve({ delivered: 1, failed: 0 });
        };
      }),
    );

    let returned = false;
    const admitting = admitLevel([page("t1", "https://site.test/a")], options).then((result) => {
      returned = true;
      return result;
    });
    // 届ける手が呼ばれるところまで進める
    await vi.waitFor(() => {
      expect(deliverOutboxRows).toHaveBeenCalled();
    });
    await new Promise((settle) => setImmediate(settle));
    expect(returned).toBe(false);

    finish?.();
    await admitting;
    expect(returned).toBe(true);
  });

  it("締め切りを過ぎたら待たずに返り、その後の誤りも受ける", async () => {
    vi.useFakeTimers();
    vi.mocked(getJsonObject).mockResolvedValue(manifest("t1"));
    vi.mocked(admitArchive).mockResolvedValue({ archiveId: "a1", outboxId: "11" });
    let fail: ((err: Error) => void) | undefined;
    vi.mocked(deliverOutboxRows).mockReturnValue(
      new Promise((_resolve, reject) => {
        fail = reject;
      }),
    );

    let returned = false;
    const admitting = admitLevel([page("t1", "https://site.test/a")], options).then((result) => {
      returned = true;
      return result;
    });
    await vi.advanceTimersByTimeAsync(DELIVER_DEADLINE_MS - 1);
    expect(returned).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const result = await admitting;
    expect(result.registered).toBe(1);

    // 締め切りに負けた後の誤り。受け手が無いと unhandled rejection になり、vitest がこの file を落とす
    fail?.(new Error("FGA Error: timeout of 10000ms exceeded"));
    await vi.advanceTimersByTimeAsync(0);
  });
});
