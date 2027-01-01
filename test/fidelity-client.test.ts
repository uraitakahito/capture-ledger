/** capture-fidelity に話しかける所 (`src/fidelity/client.ts`)。相手は、手元に立てた作り物の HTTP のサーバー。 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

import { afterEach, describe, expect, it } from "vitest";

import { answerOf, createFidelityClient } from "../src/fidelity/client.js";

const VERSION = { viewer: "v0.14.0", judge: 2 };
const ASKED = {
  waczUrl: "http://store.test/a.wacz?sig=x",
  attemptId: "attempt-1",
  version: VERSION,
};
const WEBP = Buffer.from("RIFF\0\0\0\0WEBPVP8L", "latin1");

const ANSWER = {
  attemptId: "attempt-1",
  version: VERSION,
  verdict: { verdict: "differs", reason: "pixels" },
  thresholds: { tolerance: 64, maxDifferentRatio: 0.0003, minComparedRatio: 0.5 },
  page: { url: "http://site.test/", date: "2026-12-31T00:00:00.000Z" },
  browser: { captured: "Chrome/156", replayed: "Chrome/156" },
  numbers: { total: 100, compared: 90, different: 9, comparedRatio: 0.9, differentRatio: 0.1 },
  replay: { settle: {}, requests: { total: 5, failedCount: 2, failed: [] } },
  attempts: [
    { verdict: { verdict: "differs", reason: "pixels" }, differentRatio: 0.35 },
    { verdict: { verdict: "differs", reason: "pixels" }, differentRatio: 0.1 },
  ],
  capturedPicture: { recordId: "urn:uuid:1", bytes: 10, waczOffset: 1234, waczLength: 56 },
  pictures: { replayed: WEBP.toString("base64"), diff: WEBP.toString("base64") },
  elapsedMs: 3210,
};

let server: Server | undefined;
afterEach(async () => {
  server?.closeAllConnections();
  await new Promise((resolve) => (server ? server.close(resolve) : resolve(undefined)));
  server = undefined;
});

const serve = async (
  handler: (req: IncomingMessage, res: ServerResponse) => void,
): Promise<string> => {
  const started = createServer(handler);
  server = started;
  await new Promise<void>((resolve) => started.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${String((started.address() as AddressInfo).port)}`;
};
const json = (res: ServerResponse, status: number, body: unknown): void => {
  res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
};
const signal = () => new AbortController().signal;

describe("バージョンを聞く", () => {
  it("バージョンと、Chromium に届くかを読む", async () => {
    let chromium: string | null = "Chrome/156";
    const url = await serve((_req, res) => {
      json(res, 200, { name: "capture-fidelity", fidelity: VERSION, chromium });
    });
    const client = createFidelityClient({ url, token: "t" });
    await expect(client.status(signal())).resolves.toEqual({ version: VERSION, chromium: true });
    chromium = null;
    await expect(client.status(signal())).resolves.toEqual({ version: VERSION, chromium: false });
  });

  it("答えない・誤り・バージョンの無い答えは undefined", async () => {
    const url = await serve((req, res) => {
      if (req.url === "/__version") json(res, 200, { name: "別のサービス" });
    });
    await expect(
      createFidelityClient({ url, token: "t" }).status(signal()),
    ).resolves.toBeUndefined();
    await expect(
      createFidelityClient({ url: "http://127.0.0.1:9", token: "t" }).status(signal()),
    ).resolves.toBeUndefined();
  });
});

describe("1 件を頼む", () => {
  it("token を付けて頼み、判定を読む", async () => {
    let seen: { authorization: string | undefined; body: unknown } | undefined;
    const url = await serve((req, res) => {
      let text = "";
      req.on("data", (chunk: Buffer) => (text += chunk.toString()));
      req.on("end", () => {
        seen = { authorization: req.headers.authorization, body: JSON.parse(text) };
        json(res, 200, ANSWER);
      });
    });
    const outcome = await createFidelityClient({ url, token: "secret" }).check(ASKED, signal());
    expect(seen).toEqual({ authorization: "Bearer secret", body: ASKED });
    expect(outcome).toMatchObject({
      kind: "answered",
      answer: {
        verdict: "differs",
        reason: "pixels",
        differentPixels: 9,
        comparedRatio: 0.9,
        differentRatio: 0.1,
        failedRequests: 2,
        capture: { offset: 1234, length: 56 },
        pictures: { replay: WEBP, diff: WEBP },
      },
    });
    expect(outcome.kind === "answered" && outcome.answer.details["capturedPicture"]).toEqual({
      recordId: "urn:uuid:1",
      bytes: 10,
    });
    expect(outcome.kind === "answered" && outcome.answer.details["attempts"]).toEqual(
      ANSWER.attempts,
    );
    // 行に残す物に、絵の base64 とページの URL を入れない
    const details = outcome.kind === "answered" ? JSON.stringify(outcome.answer.details) : "";
    expect(details).not.toContain(WEBP.toString("base64"));
    expect(details).not.toContain("site.test");
  });

  it("誤りの答えは、状態と訳の語で返す。語でない訳は、状態の番号に替える", async () => {
    const answers: [number, unknown][] = [
      [429, { error: "busy" }],
      [500, { error: "http://store.test/a.wacz?sig=x で落ちた" }],
      [502, "<html>"],
    ];
    const url = await serve((_req, res) => {
      const [status, body] = answers.shift() ?? [500, {}];
      json(res, status, body);
    });
    const client = createFidelityClient({ url, token: "t" });
    const refused = (status: number, error: string) => ({ kind: "refused", status, error });
    await expect(client.check(ASKED, signal())).resolves.toEqual(refused(429, "busy"));
    await expect(client.check(ASKED, signal())).resolves.toEqual(refused(500, "http-500"));
    await expect(client.check(ASKED, signal())).resolves.toEqual(refused(502, "http-502"));
  });

  it("届かない・時間切れを分ける", async () => {
    const url = await serve(() => undefined);
    await expect(
      createFidelityClient({ url, token: "t" }, { statusMs: 50, checkMs: 50 }).check(
        ASKED,
        signal(),
      ),
    ).resolves.toEqual({ kind: "no-answer", error: "timeout" });
    await expect(
      createFidelityClient({ url: "http://127.0.0.1:9", token: "t" }).check(ASKED, signal()),
    ).resolves.toEqual({ kind: "no-answer", error: "unreachable" });
  });

  it("読めない 200 は、判定にせず bad-answer", async () => {
    const url = await serve((_req, res) => {
      json(res, 200, { ...ANSWER, attemptId: "別の試行" });
    });
    await expect(createFidelityClient({ url, token: "t" }).check(ASKED, signal())).resolves.toEqual(
      { kind: "refused", status: 200, error: "bad-answer" },
    );
  });
});

describe("答えを読む", () => {
  it.each([
    ["別の試行", { attemptId: "other" }],
    ["別のビューアのバージョン", { version: { viewer: "v0.15.0", judge: 2 } }],
    ["別の判定のバージョン", { version: { viewer: "v0.14.0", judge: 3 } }],
    ["知らない判定", { verdict: { verdict: "maybe", reason: "x" } }],
    ["訳の無い違い", { verdict: { verdict: "differs" } }],
    ["WebP でない絵", { pictures: { replayed: Buffer.from("<svg>").toString("base64") } }],
  ])("%s なら読まない", (_name, over) => {
    expect(answerOf({ ...ANSWER, ...over }, ASKED)).toBeUndefined();
  });

  it("再生しなかった答え (絵が無い取り込み) は、数も絵も無い", () => {
    const { attemptId, version, thresholds, page, browser, elapsedMs } = ANSWER;
    expect(
      answerOf(
        {
          ...{ attemptId, version, thresholds, page, browser, elapsedMs },
          verdict: { verdict: "undetermined", reason: "no-picture" },
          pictures: {},
        },
        ASKED,
      ),
    ).toMatchObject({
      verdict: "undetermined",
      reason: "no-picture",
      differentPixels: null,
      failedRequests: null,
      capture: null,
      details: { attempts: null },
      pictures: {},
    });
  });
});
