/**
 * 並べた住所だけで待つ (CAPTURE-614)。
 *
 * 要になるのは 2 つ: 足した待ち受けに来た繋がりが、初めの住所の HTTP server に届くこと。住所がまだ
 * Mac に無い時に起動を落とさず、待ち直して、現れたら待てること (gateway は network の bridge が
 * 起きるまで無い)。
 */
import { createServer as createHttpServer } from "node:http";
import { createServer, type Server, type Socket } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  describeListen,
  extraListeners,
  parseListenHosts,
  type ExtraListenOptions,
  type ExtraListeners,
} from "../src/api/listen-hosts.js";

/** 使っていない port を 1 つ借りる (借りてすぐ返す)。 */
const freePort = async (): Promise<number> => {
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const { port } = probe.address() as { port: number };
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return port;
};

const missing = (): NodeJS.ErrnoException =>
  Object.assign(new Error("listen EADDRNOTAVAIL"), { code: "EADDRNOTAVAIL" });

const opened: ExtraListeners[] = [];

/**
 * 初めの住所で待つ HTTP の server（server.ts の Fastify の役）。**待たせてから使う** —— Node の
 * http.Server は、空いた繋がりの数え (closeIdleConnections が見る物) を listening の時に立てるので、
 * 待っていない server では keep-alive の繋がりが閉じきれず、足した待ち受けの close が待たされる。
 */
const listeningHttp = async (
  handler?: Parameters<typeof createHttpServer>[1],
): Promise<ReturnType<typeof createHttpServer>> => {
  const http = handler === undefined ? createHttpServer() : createHttpServer(handler);
  servers.push(http);
  await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
  return http;
};

/** 待ち受けを作って待つ。閉じ忘れないよう、afterEach の一覧に積む。 */
const listenOn = async (
  sink: Parameters<typeof extraListeners>[0],
  hosts: string[],
  port: number,
  options?: ExtraListenOptions,
): Promise<ExtraListeners> => {
  const listeners = extraListeners(sink, hosts, options);
  opened.push(listeners);
  await listeners.listen(port);
  return listeners;
};
const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(opened.splice(0).map((listeners) => listeners.close()));
  await Promise.all(
    servers
      .splice(0)
      .map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
  );
});

describe("parseListenHosts", () => {
  it("住所 1 つは書かれたまま受ける（今までの動き。localhost・0.0.0.0 も）", () => {
    expect(parseListenHosts("127.0.0.1")).toEqual(["127.0.0.1"]);
    expect(parseListenHosts("localhost")).toEqual(["localhost"]);
    expect(parseListenHosts("0.0.0.0")).toEqual(["0.0.0.0"]);
  });

  it("カンマで並べた住所を、空白を除いて分ける", () => {
    expect(parseListenHosts("127.0.0.1, 192.168.67.1")).toEqual(["127.0.0.1", "192.168.67.1"]);
    expect(parseListenHosts("127.0.0.1,::1")).toEqual(["127.0.0.1", "::1"]);
  });

  it("loopback を先頭に並べ替える（初めの住所は待ち直さないので、127.0.0.1 を落とさないため）", () => {
    expect(parseListenHosts("192.168.67.1,127.0.0.1")).toEqual(["127.0.0.1", "192.168.67.1"]);
    expect(parseListenHosts("192.168.67.1,::1,10.0.0.1")).toEqual([
      "::1",
      "192.168.67.1",
      "10.0.0.1",
    ]);
    // loopback の無い並びは、書いた順のまま
    expect(parseListenHosts("10.0.0.1,192.168.67.1")).toEqual(["10.0.0.1", "192.168.67.1"]);
  });

  it("並べた中の名前・全ての住所で待つ物・重なりは、書き誤りとして落とす", () => {
    expect(() => parseListenHosts("127.0.0.1,localhost")).toThrow(/"localhost"/);
    expect(() => parseListenHosts("127.0.0.1,0.0.0.0")).toThrow(/"0\.0\.0\.0"/);
    expect(() => parseListenHosts("::,127.0.0.1")).toThrow(/"::"/);
    expect(() => parseListenHosts("127.0.0.1,127.0.0.1")).toThrow(/listed twice/);
  });
});

describe("describeListen", () => {
  it("住所ごとに port を付けて並べ、IPv6 は角かっこで囲む", () => {
    expect(describeListen(["127.0.0.1", "192.168.67.1"], 7070)).toBe(
      "127.0.0.1:7070, 192.168.67.1:7070",
    );
    expect(describeListen(["::1"], 7070)).toBe("[::1]:7070");
  });
});

describe("extraListeners", () => {
  it("足した待ち受けに来た繋がりを、HTTP server に渡して答えさせる", async () => {
    const http = await listeningHttp((_request, response) => {
      response.end("from the first server");
    });
    const seen: string[] = [];
    // `guardPeers` が掛ける所と同じ。渡した繋がりにも効くことを見る。
    http.on("connection", (socket: Socket) => {
      seen.push(socket.remoteAddress ?? "");
    });
    const port = await freePort();
    const listeners = await listenOn(http, ["127.0.0.1"], port);

    const response = await fetch(`http://127.0.0.1:${String(port)}/`);
    expect(await response.text()).toBe("from the first server");
    expect(seen).toHaveLength(1);
    expect(listeners.waiting()).toEqual([]);
    http.closeAllConnections();
  });

  it("閉じた後は、足した待ち受けが残らない", async () => {
    const http = await listeningHttp((_request, response) => response.end("ok"));
    const port = await freePort();
    const listeners = await listenOn(http, ["127.0.0.1"], port);
    http.closeAllConnections();
    await listeners.close();

    // 同じ住所と port で、もう 1 度待てる = 前の待ち受けは閉じている。
    const again = createServer();
    servers.push(again);
    await new Promise<void>((resolve, reject) => {
      again.once("error", reject);
      again.listen(port, "127.0.0.1", resolve);
    });
  });

  it("住所が Mac に無ければ、落とさずに待ち直しに回す（本物の listen。192.0.2.1 は試験用の番地）", async () => {
    const http = createHttpServer();
    const listeners = await listenOn(http, ["192.0.2.1"], await freePort());
    expect(listeners.waiting()).toEqual(["192.0.2.1"]);
  });

  it("待ち直しの末に住所が現れたら、そこで待ち、bound で言う", async () => {
    const http = createHttpServer();
    let calls = 0;
    const listen = vi.fn(() => {
      calls += 1;
      return calls === 1 ? Promise.reject(missing()) : Promise.resolve();
    });
    const bound = vi.fn();
    const listeners = await listenOn(http, ["192.168.67.1"], 7070, { bound, retryMs: 5, listen });
    expect(listeners.waiting()).toEqual(["192.168.67.1"]);

    await vi.waitFor(() => {
      expect(bound).toHaveBeenCalledWith("192.168.67.1");
    });
    expect(listeners.waiting()).toEqual([]);
    // 待てた後は、もう待ち直さない。
    const after = listen.mock.calls.length;
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(listen.mock.calls.length).toBe(after);
  });

  it("待ち直しで住所が無いのほかの誤りに当たったら、code を名指して言う（同じ code が続く間は 1 度だけ）", async () => {
    const http = createHttpServer();
    const codes = ["EADDRNOTAVAIL", "EADDRINUSE", "EADDRINUSE", "EADDRNOTAVAIL", "EADDRINUSE"];
    let calls = 0;
    const listen = vi.fn(() => {
      const code = codes[calls] ?? "EADDRINUSE";
      calls += 1;
      return Promise.reject(Object.assign(new Error(`listen ${code}`), { code }));
    });
    const failed = vi.fn();
    const listeners = await listenOn(http, ["192.168.67.1"], 7070, { failed, retryMs: 5, listen });

    await vi.waitFor(() => {
      expect(listen.mock.calls.length).toBeGreaterThanOrEqual(codes.length);
    });
    // 2 回目・3 回目の EADDRINUSE で 1 度、住所が無いを挟んだ 5 回目でもう 1 度
    expect(failed.mock.calls).toEqual([
      ["192.168.67.1", "EADDRINUSE"],
      ["192.168.67.1", "EADDRINUSE"],
    ]);
    expect(listeners.waiting()).toEqual(["192.168.67.1"]);
  });

  it("keep-alive の繋がりが残っていても、HTTP の server を閉じれば、足した待ち受けもすぐ閉じ終わる", async () => {
    // server.ts と同じく、HTTP の server は初めの住所で待っている (`listeningHttp` の注)。
    const http = await listeningHttp((_request, response) => response.end("ok"));
    // 閉じる順を間違えると、この長さまで止まる（Fastify の既定は 72 秒）
    http.keepAliveTimeout = 10_000;
    const port = await freePort();
    const listeners = extraListeners(http, ["127.0.0.1"], {});
    await listeners.listen(port);
    const response = await fetch(`http://127.0.0.1:${String(port)}/`);
    expect(await response.text()).toBe("ok");

    const started = Date.now();
    // server.ts の shutdown と同じ順: 足した待ち受けの受け付けを止め、HTTP の server を閉じてから待つ
    const extraClosed = listeners.close();
    await new Promise<void>((resolve) => http.close(() => resolve()));
    servers.splice(servers.indexOf(http), 1);
    await extraClosed;
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it("閉じたら、待ち直しも止める", async () => {
    const http = createHttpServer();
    const listen = vi.fn(() => Promise.reject(missing()));
    const listeners = await listenOn(http, ["192.168.67.1"], 7070, { retryMs: 5, listen });
    await listeners.close();
    const after = listen.mock.calls.length;
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(listen.mock.calls.length).toBe(after);
  });

  it("住所が無い以外の誤り（使われている port）は投げ、それまでに待てた待ち受けを閉じる", async () => {
    const http = createHttpServer();
    const started: Server[] = [];
    // 1 つ目の住所は本当に待つ（127.0.0.1 の空いた port）。2 つ目は、使われている port に当たった形。
    const listen = vi.fn(async (server: Server, host: string) => {
      if (host === "192.168.67.2") {
        throw Object.assign(new Error("listen EADDRINUSE"), { code: "EADDRINUSE" });
      }
      started.push(server);
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    });
    await expect(
      listenOn(http, ["192.168.67.1", "192.168.67.2"], 7070, { listen }),
    ).rejects.toMatchObject({ code: "EADDRINUSE" });
    expect(started).toHaveLength(1);
    expect(started[0]?.listening).toBe(false);
  });
});
