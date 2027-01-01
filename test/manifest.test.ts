import { describe, expect, it } from "vitest";
import openapi from "../src/rpc/generated/browserhive/openapi.json" with { type: "json" };
import { failureScreenshotKey, readManifest } from "../src/archive/manifest.js";

/**
 * BrowserHive v12 が書くとおりの `.result.json`: `POST /captures` の応答の `report` を
 * そのまま JSON にした物で、enum は契約 (OpenAPI) の綴り。手で書いている ——
 * 生成物から作ると、生成物が自分自身と一致することしか証明しないので。
 */
const v12Manifest = {
  taskId: "01J8Z0",
  correlationId: "ab12cd34",
  url: "https://site.test/",
  labels: ["news"],
  status: "success",
  timestamp: "2026-08-19T00:00:00.000Z",
  captureProcessingTimeMs: 4210,
  artifacts: { wacz: "s3://archives/01J8Z0.wacz" },
  completeness: { complete: true, bodylessUrls: [], truncatedUrls: [] },
};

describe("readManifest", () => {
  it("v12 の manifest (HTTP の応答の report と同じ JSON) を読む", () => {
    const report = readManifest(v12Manifest);

    expect(report.status).toBe("success");
    expect(report.taskId).toBe("01J8Z0");
    expect(report.artifacts?.wacz).toBe("s3://archives/01J8Z0.wacz");
    expect(report.completeness?.complete).toBe(true);
    expect(report.labels).toEqual(["news"]);
  });

  /**
   * v3〜v11 の manifest は protobuf JSON で、status を `"CAPTURE_STATUS_SUCCESS"` と綴っていた。
   * 契約に無い綴りなので断る —— reconcile は理解できていない値の上にアーカイブを登録するの
   * ではなく、飛ばしてそう言う。v11 までの server が bucket に残した物は登録されないままになる。
   * それは転送方式を変えたことの意図した代償であって、見落としではない。
   */
  it("v11 までの protobuf JSON (CAPTURE_STATUS_SUCCESS) は、status の綴りを挙げて断る", () => {
    expect(() => readManifest({ ...v12Manifest, status: "CAPTURE_STATUS_SUCCESS" })).toThrow(
      /CaptureResultReport: data\/status must be equal to one of the allowed values/,
    );
  });

  /**
   * 契約の既定値は、欠けていれば既定値として読む。BrowserHive v12.2.0 で
   * `waczStats.totalSkippedUrlPolicy` が required（既定 0）になり、それより前の server が
   * 書いた manifest はこの欄を持たない（2026-09-26 に共有の保管庫で数えると、1677 本のうち
   * 384 本）。Smithy の `@default(0)` は「無ければ 0」なので、照らす前に既定値を補う。
   */
  it("v12.2.0 より前の manifest（totalSkippedUrlPolicy が無い）も読み、既定の 0 とする", () => {
    const report = readManifest({
      ...v12Manifest,
      waczStats: {
        totalRecorded: 2,
        totalBlocked: 0,
        totalDenied: 0,
        totalSkippedContentType: 0,
        totalTruncatedTooLarge: 0,
        totalTruncatedTaskCap: 0,
        totalFailed: 0,
        totalIncomplete: 0,
        totalBodyBytes: 187,
      },
    });
    expect(report.waczStats?.totalSkippedUrlPolicy).toBe(0);
  });

  /**
   * v20.0.0 で `waczStats.totalNotIntercepted`（本文をバイト列で読めなかった応答の数）が required
   * （既定 0）になった。それより前の server の manifest は持たないので、既定の 0 として読む。
   * `completeness.uninterceptedUrls` は任意の欄なので、無くても通る。
   */
  /** v12.2.0〜v19 の server が書いた `waczStats`。`totalNotIntercepted` を持たない。 */
  const v19Stats = {
    totalRecorded: 2,
    totalBlocked: 0,
    totalDenied: 0,
    totalSkippedContentType: 0,
    totalSkippedUrlPolicy: 0,
    totalTruncatedTooLarge: 0,
    totalTruncatedTaskCap: 0,
    totalFailed: 0,
    totalIncomplete: 0,
    totalBodyBytes: 187,
  };

  it("v20.0.0 より前の manifest（totalNotIntercepted も uninterceptedUrls も無い）を読み、数は既定の 0 とする", () => {
    const report = readManifest({ ...v12Manifest, waczStats: v19Stats });
    expect(report.waczStats?.totalNotIntercepted).toBe(0);
    expect(report.completeness?.uninterceptedUrls).toBeUndefined();
  });

  it("v20.0.0 の manifest（読めなかった本文が在る）を読む", () => {
    const report = readManifest({
      ...v12Manifest,
      waczStats: { ...v19Stats, totalNotIntercepted: 1 },
      completeness: {
        complete: false,
        bodylessUrls: [],
        truncatedUrls: [],
        uninterceptedUrls: ["https://site.test/feed"],
      },
    });
    expect(report.waczStats?.totalNotIntercepted).toBe(1);
    expect(report.completeness?.uninterceptedUrls).toEqual(["https://site.test/feed"]);
  });

  /** v35.3.0 は、見出しの後に途中で終わった応答の一覧を足した（WACZ Profile 1.34.0）。写しの契約に在るので、そのまま読む。 */
  it("v35.3.0 の manifest（completeness.interruptedUrls を持つ）を読み、一覧をそのまま持つ", () => {
    const report = readManifest({
      ...v12Manifest,
      completeness: {
        complete: false,
        bodylessUrls: [],
        truncatedUrls: [],
        uninterceptedUrls: [],
        interruptedUrls: ["https://site.test/media/v.mp4"],
        crashedTargets: [],
      },
    });
    expect(report.completeness?.interruptedUrls).toEqual(["https://site.test/media/v.mp4"]);
    expect(report.completeness?.complete).toBe(false);
  });

  /** v35.4.0 は、追い出した要求の一覧を足した（WACZ Profile 1.35.0）。写しの契約に在るので、そのまま読む。 */
  it("v35.4.0 の manifest（completeness.evictedUrls を持つ）を読み、一覧をそのまま持つ", () => {
    const report = readManifest({
      ...v12Manifest,
      completeness: {
        complete: false,
        bodylessUrls: [],
        truncatedUrls: [],
        uninterceptedUrls: [],
        interruptedUrls: [],
        evictedUrls: ["https://site.test/api/feed"],
        crashedTargets: [],
      },
    });
    expect(report.completeness?.evictedUrls).toEqual(["https://site.test/api/feed"]);
    expect(report.completeness?.complete).toBe(false);
  });

  /** v35.5.0 は、記録しなかった要求の一覧を足した（WACZ Profile 1.36.0）。写しの契約に在るので、そのまま読む。 */
  it("v35.5.0 の manifest（completeness.unrecordedUrls を持つ）を読み、一覧をそのまま持つ", () => {
    const report = readManifest({
      ...v12Manifest,
      completeness: {
        complete: false,
        bodylessUrls: [],
        truncatedUrls: [],
        uninterceptedUrls: [],
        interruptedUrls: [],
        evictedUrls: [],
        unrecordedUrls: ["https://site.test/shared-worker.js"],
        crashedTargets: [],
      },
    });
    expect(report.completeness?.unrecordedUrls).toEqual(["https://site.test/shared-worker.js"]);
    expect(report.completeness?.complete).toBe(false);
  });

  /** v17 はページから作るものを撮った文書を名乗る。形式を伏せた取り込みも success のまま。 */
  it("v17 の manifest（形式を伏せ、document が理由を名乗る）を読む", () => {
    const report = readManifest({
      ...v12Manifest,
      document: { url: "https://site.test/private/", withheld: "no-archive" },
    });
    expect(report.document).toEqual({
      url: "https://site.test/private/",
      withheld: "no-archive",
    });
  });

  /**
   * v18 は、要求したページを deny が止めた取り込みを success で返す。成果物は 1 つも無く、
   * httpStatusCode も無い。document は止めた URL と withheld: "deny" を名乗る。
   */
  it("v18 の manifest（要求したページを deny が止め、成果物が無い）を読む", () => {
    const report = readManifest({
      taskId: "01J8Z1",
      url: "https://site.test/private",
      labels: [],
      status: "success",
      timestamp: "2026-09-30T00:00:00.000Z",
      captureProcessingTimeMs: 120,
      artifacts: {},
      document: { url: "https://site.test/private", withheld: "deny" },
    });
    expect(report.status).toBe("success");
    expect(report.httpStatusCode).toBeUndefined();
    expect(report.document).toEqual({ url: "https://site.test/private", withheld: "deny" });
  });

  /** v18 は、方針を守れなかった取り込み（deny に当たる WebSocket を開いた、など）を policy で失敗にする。 */
  it("v18 の manifest（errorDetails.type が policy）を読む", () => {
    const report = readManifest({
      ...v12Manifest,
      status: "failed",
      errorDetails: {
        type: "policy",
        message: "ws://site.test/socket: deny に当たる WebSocket を開いた",
      },
    });
    expect(report.errorDetails?.type).toBe("policy");
  });

  /** v28 は、主のページの renderer が落ちた取り込みを renderer_crashed で失敗にし、落ち方を rendererStatus で言う。 */
  it("v28 の manifest（errorDetails.type が renderer_crashed）を読む", () => {
    const report = readManifest({
      ...v12Manifest,
      status: "failed",
      artifacts: {},
      completeness: undefined,
      errorDetails: {
        type: "renderer_crashed",
        message: "Renderer crashed (killed) — in load-pages (behaviors, dpr=1) for 12s",
        step: "load-pages",
        rendererStatus: "killed",
      },
    });
    expect(report.errorDetails).toMatchObject({
      type: "renderer_crashed",
      rendererStatus: "killed",
      step: "load-pages",
    });
  });

  /** v28 は、別サイトの iframe の renderer だけが落ちた取り込みを success のまま返し、一覧に載せる。 */
  it("v28 の manifest（completeness.crashedTargets）を読む。方針で伏せた行は url を持たない", () => {
    const report = readManifest({
      ...v12Manifest,
      completeness: {
        complete: false,
        bodylessUrls: [],
        truncatedUrls: [],
        uninterceptedUrls: [],
        crashedTargets: [
          { type: "iframe", status: "killed" },
          { type: "iframe", url: "https://ads.test/frame", status: "crashed" },
        ],
      },
    });
    expect(report.status).toBe("success");
    expect(report.completeness?.complete).toBe(false);
    expect(report.completeness?.crashedTargets).toHaveLength(2);
  });

  it("document の withheld が契約に無い綴りなら断る", () => {
    expect(() =>
      readManifest({
        ...v12Manifest,
        document: { url: "https://site.test/", withheld: "denied" },
      }),
    ).toThrow(/document\/withheld must be equal to one of the allowed values/);
  });

  it("必須の項目が無ければ、その名前を挙げて断る", () => {
    expect(() => readManifest({ ...v12Manifest, taskId: undefined })).toThrow(
      /must have required property 'taskId'/,
    );
  });

  it("入れ子の型違いも、場所を挙げて断る", () => {
    expect(() => readManifest({ ...v12Manifest, completeness: { complete: "yes" } })).toThrow(
      /data\/completeness\/complete must be boolean/,
    );
  });

  /**
   * v24.0.0 から、答えと manifest に取り込みのログ (`log`) が載る。任意の欄で既定値も無いので、照らしても
   * 足されも削られもしない —— 1 ページのログのエンドポイントは、読んだ物をそのまま返す。時刻は String、数は Integer で、
   * Ajv の知らない format (date-time・double) を持たない (持てば、この file の import の時点で落ちる)。
   */
  const v24Log = {
    lines: [
      {
        at: "2026-11-04T05:12:04.551Z",
        ms: 4522,
        dpr: 1,
        source: "script",
        script: "egov-law-search",
        level: "info",
        msg: "検索語を入れて押した",
        data: { query: "個人情報", nested: { values: [1, "二", null] } },
      },
      {
        at: "2026-11-04T05:12:14.873Z",
        ms: 14873,
        source: "page",
        level: "error",
        msg: "Uncaught",
      },
      {
        at: "2026-11-04T05:12:15.000Z",
        ms: 15000,
        source: "browserhive",
        level: "warn",
        msg: "dropped 3 lines to stay within the capture's log limits",
        data: '{"dropped":3',
        truncated: true,
      },
    ],
    counts: { debug: 0, info: 1, warn: 1, error: 1 },
    dropped: 3,
  };

  it("v24.0.0 の manifest（log が在る）を読み、log は書かれたまま", () => {
    const report = readManifest({ ...v12Manifest, log: structuredClone(v24Log) });
    expect(report.log).toEqual(v24Log);
  });

  it("v24.0.0 より前の manifest（log が無い）も読み、log は無いまま（既定で補わない）", () => {
    const report = readManifest(structuredClone(v12Manifest));
    expect("log" in report).toBe(false);
  });

  it("log の行の level が契約に無い綴りなら、場所を挙げて断る", () => {
    const line = { ...v24Log.lines[1], level: "trace" };
    expect(() => readManifest({ ...v12Manifest, log: { ...v24Log, lines: [line] } })).toThrow(
      /data\/log\/lines\/0\/level must be equal to one of the allowed values/,
    );
  });

  it("log の counts に欠けた level があれば断る（数は 4 つとも必ず在る）", () => {
    const three = { debug: 0, info: 1, warn: 1 };
    expect(() => readManifest({ ...v12Manifest, log: { ...v24Log, counts: three } })).toThrow(
      /data\/log\/counts must have required property 'error'/,
    );
  });

  /** BrowserHive v30.0.0 の `trace`。読み終えた行と、方針で残さなかった行（応答の事実を持たない）。 */
  const v30Trace = {
    lines: [
      {
        kind: "request",
        id: "3246.2",
        hop: 0,
        dpr: 1,
        url: "https://site.test/app.js",
        method: "GET",
        resourceType: "Script",
        initiator: { type: "parser", url: "https://site.test/", line: 4 },
        startedAt: "2026-11-13T07:33:10.457Z",
        ms: 670,
        response: { status: 200, protocol: "h2" },
        timing: { dnsMs: 0, connectMs: 0, tlsMs: 0, sendMs: 0, waitMs: 46, receiveMs: 1 },
        durationMs: 97,
        encodedBytes: 185,
        outcome: "finished",
        record: "urn:uuid:172f0c84-7c13-431e-92a7-2151d4525de2",
      },
      {
        kind: "request",
        id: "3246.5",
        hop: 0,
        url: "https://ads.test/pixel.gif",
        method: "GET",
        startedAt: "2026-11-13T07:33:10.900Z",
        ms: 1113,
        outcome: "not-archived",
      },
    ],
    counts: {
      finished: 1,
      redirected: 0,
      failed: 0,
      pending: 0,
      notArchived: 1,
      denied: 0,
      evicted: 0,
    },
    dropped: 0,
  };

  it("v30.0.0 の manifest（trace が在る）を読み、trace は書かれたまま", () => {
    const report = readManifest({ ...v12Manifest, trace: structuredClone(v30Trace) });
    expect(report.trace).toEqual(v30Trace);
  });

  it("v30.0.0 より前の manifest（trace が無い）も読み、trace は無いまま（既定で補わない）", () => {
    const report = readManifest(structuredClone(v12Manifest));
    expect("trace" in report).toBe(false);
  });

  it("trace の行の outcome が契約に無い綴りなら、場所を挙げて断る", () => {
    const line = { ...v30Trace.lines[0], outcome: "half-done" };
    expect(() => readManifest({ ...v12Manifest, trace: { ...v30Trace, lines: [line] } })).toThrow(
      /data\/trace\/lines\/0\/outcome must be equal to one of the allowed values/,
    );
  });

  it("trace の counts に欠けた結末があれば断る（数は 7 つとも必ず在る）", () => {
    const six = { finished: 1, redirected: 0, failed: 0, pending: 0, notArchived: 1, denied: 0 };
    expect(() => readManifest({ ...v12Manifest, trace: { ...v30Trace, counts: six } })).toThrow(
      /data\/trace\/counts must have required property 'evicted'/,
    );
  });

  /** BrowserHive v30.2.0 の `screenshots`。絵を残した時点と、残さなかった時点（理由だけを持つ）。 */
  const v30Screenshots = [
    {
      stage: "after-load",
      url: "urn:browserhive:screenshot:after-load:https://site.test/",
      date: "2026-11-13T07:33:14.120Z",
      record: "urn:uuid:5b0c3f0e-2f0f-4a43-9d58-5c2f4c1f7a10",
      bytes: 48213,
    },
    { stage: "after-behaviors", skipped: "task-budget" },
  ];
  /** 同じ物を、capture scripts の後の時点の名で (CAPTURE-506 の後の BrowserHive)。 */
  const renamedScreenshots = v30Screenshots.map((shot) =>
    shot.stage === "after-behaviors" ? { ...shot, stage: "after-capture-scripts" } : shot,
  );

  it("v30.2.0 の manifest（screenshots が在る）を読み、時点の名だけを after-capture-scripts に寄せる", () => {
    const raw = { ...v12Manifest, screenshots: structuredClone(v30Screenshots) };
    const report = readManifest(raw);
    expect(report.screenshots).toEqual(renamedScreenshots);
    // 読んだ物は書き換えない (寄せるのは写し)
    expect(raw.screenshots).toEqual(v30Screenshots);
  });

  it("時点を after-capture-scripts と書いた manifest も通り、同じ答えになる", () => {
    const report = readManifest({
      ...v12Manifest,
      screenshots: structuredClone(renamedScreenshots),
    });
    expect(report.screenshots).toEqual(renamedScreenshots);
  });

  it("契約は寄せた後の名を知り、古い名を知らない（readManifest は寄せた物をそのまま照らす。古い名へ戻す道は無い）", () => {
    const stages: readonly string[] = openapi.components.schemas.ScreenshotStage.enum;
    expect(stages).toContain("after-capture-scripts");
    expect(stages).not.toContain("after-behaviors");
  });

  it("古い名で撮った絵は、時点の名だけを寄せ、記録の URI は古い名のまま返す", () => {
    const shot = {
      stage: "after-behaviors",
      url: "urn:browserhive:screenshot:after-behaviors:https://site.test/",
      date: "2026-11-13T07:33:20.000Z",
      record: "urn:uuid:0f0e1d2c-3b4a-4958-8776-655443322110",
      bytes: 51200,
    };
    const report = readManifest({ ...v12Manifest, screenshots: [structuredClone(shot)] });
    expect(report.screenshots).toEqual([{ ...shot, stage: "after-capture-scripts" }]);
  });

  it("v30.2.0 より前の manifest（screenshots も failureScreenshot も無い）も読み、どちらも無いまま（既定で補わない）", () => {
    const report = readManifest(structuredClone(v12Manifest));
    expect("screenshots" in report).toBe(false);
    expect("failureScreenshot" in report).toBe(false);
  });

  it("screenshots の stage と skipped が契約に無い綴りなら、場所を挙げて断る", () => {
    expect(() =>
      readManifest({ ...v12Manifest, screenshots: [{ stage: "after-load", skipped: "blurred" }] }),
    ).toThrow(/data\/screenshots\/0\/skipped must be equal to one of the allowed values/);
    expect(() =>
      readManifest({
        ...v12Manifest,
        screenshots: [{ stage: "before-load", skipped: "disabled" }],
      }),
    ).toThrow(/data\/screenshots\/0\/stage must be equal to one of the allowed values/);
  });

  it.each([
    [{ recorded: true, documents: 2, draws: 731, truncated: false }],
    [{ recorded: false, skipped: "not-requested" }],
    [{ recorded: false, skipped: "withheld" }],
    [{ recorded: false, skipped: "failed" }],
  ])(
    "v31.1.0 の manifest（乱数の記録の要約 random が在る）を読み、random は書かれたまま: %o",
    (random) => {
      const report = readManifest({ ...v12Manifest, random: structuredClone(random) });
      expect(report.random).toEqual(random);
    },
  );

  it("v31.1.0 より前の manifest（random が無い）も読み、無いまま（既定で補わない）", () => {
    expect("random" in readManifest(structuredClone(v12Manifest))).toBe(false);
  });

  it("random の skipped が契約に無い綴りなら、場所を挙げて断る", () => {
    expect(() =>
      readManifest({ ...v12Manifest, random: { recorded: false, skipped: "blurred" } }),
    ).toThrow(/data\/random\/skipped must be equal to one of the allowed values/);
  });

  it("v30.2.0 の manifest（失敗した取り込みが、失敗の時点の絵の場所を言う）を読む", () => {
    const report = readManifest({
      taskId: "01J8Z0",
      url: "https://site.test/missing",
      status: "http_error",
      timestamp: "2026-11-13T07:33:14.000Z",
      captureProcessingTimeMs: 2710,
      httpStatusCode: 404,
      errorDetails: { type: "http", message: "HTTP 404 Not Found", httpStatusCode: 404 },
      failureScreenshot: "s3://archives/01J8Z0.failure.webp",
    });
    expect(report.failureScreenshot).toBe("s3://archives/01J8Z0.failure.webp");
  });

  /**
   * v35.0.0 で頼める形式から png が消え、契約の `CaptureArtifacts` も `png` を持たなくなった。それより前に
   * png を頼んで撮った manifest は保管庫に残っていて、書き直さない。読めなくなると、もう在る記録が
   * `manifest-invalid` になる。
   */
  it("v35.0.0 より前の manifest（artifacts.png が在る）も読み、artifacts は書かれたまま", () => {
    const artifacts = { png: "s3://archives/01J8Z0.png", wacz: "s3://archives/01J8Z0.wacz" };
    // 前提: いまの契約は png を知らない（知っていれば、この試験は何も見ていない）。
    expect(Object.keys(openapi.components.schemas.CaptureArtifacts.properties)).not.toContain(
      "png",
    );
    expect(readManifest({ ...v12Manifest, artifacts }).artifacts).toEqual(artifacts);
  });

  /** BrowserHive が項目を足すバージョンを出しても、capture-ledger が止まらないため。 */
  it("契約に無い項目は通す", () => {
    expect(readManifest({ ...v12Manifest, addedInV13: 1 }).taskId).toBe("01J8Z0");
  });
});

describe("failureScreenshotKey", () => {
  it("設定の bucket の中の場所なら、bucket を外した残りをそのまま鍵にする（組み直さない）", () => {
    expect(
      failureScreenshotKey(
        { failureScreenshot: "s3://archives/org/acme/2026-11/x y+z.failure.webp" },
        "archives",
      ),
    ).toBe("org/acme/2026-11/x y+z.failure.webp");
  });

  it("欄が無い・別の bucket・s3:// でない場所は null（読みに行く先を、.result.json に選ばせない）", () => {
    expect(failureScreenshotKey({}, "archives")).toBeNull();
    for (const location of [
      "s3://elsewhere/01J8Z0.failure.webp",
      "https://store.test/archives/01J8Z0.failure.webp",
      "s3://archives",
      "",
    ]) {
      expect(
        failureScreenshotKey({ failureScreenshot: location }, "archives"),
        location,
      ).toBeNull();
    }
  });
});
