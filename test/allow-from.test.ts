/**
 * 誰の接続を受けるか (`CAPTURE_LEDGER_API_ALLOW_FROM`)。CAPTURE-523。
 *
 * 見るのは 3 つ: 許した範囲 (コンテナ)・loopback・範囲の外 (同じ LAN の機械)。
 * 最後に、本物の http の server に本物の接続を張り、範囲の外が HTTP を読む前に切られるのを見る。
 */
import { createServer, request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";

import { guardPeers, isAllowedPeer, parseAllowFrom } from "../src/api/allow-from.js";

/** 2026-12-02 の手元: コンテナの gateway は 192.168.64.1、LAN の番地は 192.168.10.115。 */
const CONTAINERS = parseAllowFrom("192.168.64.0/22");

describe("isAllowedPeer", () => {
  it("許した範囲（コンテナのネットワーク）は通す", () => {
    expect(isAllowedPeer(CONTAINERS, "192.168.64.2")).toBe(true);
    // gateway がずれても (2026-11-23 の 192.168.65.x)、範囲の中なら通す
    expect(isAllowedPeer(CONTAINERS, "192.168.65.7")).toBe(true);
    // IPv6 のソケットで受けた IPv4
    expect(isAllowedPeer(CONTAINERS, "::ffff:192.168.64.2")).toBe(true);
  });

  it("loopback は範囲に書かなくても通す", () => {
    expect(isAllowedPeer(CONTAINERS, "127.0.0.1")).toBe(true);
    expect(isAllowedPeer(CONTAINERS, "::1")).toBe(true);
    expect(isAllowedPeer(CONTAINERS, "::ffff:127.0.0.1")).toBe(true);
  });

  it("範囲の外（同じ LAN の機械）は通さない", () => {
    expect(isAllowedPeer(CONTAINERS, "192.168.10.115")).toBe(false);
    expect(isAllowedPeer(CONTAINERS, "::ffff:192.168.10.20")).toBe(false);
    expect(isAllowedPeer(CONTAINERS, "fe80::1")).toBe(false);
    // 番地の分からない接続は受けない
    expect(isAllowedPeer(CONTAINERS, undefined)).toBe(false);
  });

  it("未設定なら誰でも通す（今までの動き）", () => {
    expect(isAllowedPeer(undefined, "192.168.10.115")).toBe(true);
  });
});

describe("parseAllowFrom", () => {
  it("空・未設定は undefined", () => {
    expect(parseAllowFrom(undefined)).toBeUndefined();
    expect(parseAllowFrom(" , ")).toBeUndefined();
  });

  it("カンマで並べた範囲と、/ の無い番地 1 つを読む", () => {
    const allow = parseAllowFrom("192.168.64.0/22, 10.0.0.5");
    expect(allow?.ranges).toEqual(["192.168.64.0/22", "10.0.0.5"]);
    expect(isAllowedPeer(allow, "10.0.0.5")).toBe(true);
    expect(isAllowedPeer(allow, "10.0.0.6")).toBe(false);
  });

  it.each([
    "192.168.64.0/33",
    "192.168.64/22",
    "gateway",
    "192.168.64.0/22/1",
    "10.0.0.1/x",
    // 末尾の切れた貼り付け。数に直すと /0 になり、全てを通してしまう
    "192.168.64.0/",
    "192.168.64.0/ 22",
    "192.168.64.0/0x16",
    "192.168.64.0/1e1",
  ])("書き誤り %s は起動で落とす", (raw) => {
    expect(() => parseAllowFrom(raw)).toThrow(/CAPTURE_LEDGER_API_ALLOW_FROM/);
  });
});

describe("guardPeers", () => {
  let server: Server | undefined;
  afterEach(async () => {
    await new Promise((resolve) => server?.close(resolve) ?? resolve(undefined));
    server = undefined;
  });

  /** 127.0.0.1 で待つ本物の server に、guardPeers を掛けて 1 度 GET する。 */
  const getThrough = async (
    allow: ReturnType<typeof parseAllowFrom>,
    seenAs: (address: string | undefined) => string | undefined,
  ): Promise<{ status?: number; error?: string; refused: (string | undefined)[] }> => {
    const refused: (string | undefined)[] = [];
    const srv = createServer((_req, res) => res.end("ok"));
    server = srv;
    // 試験の接続はみな 127.0.0.1 から来る。範囲の外から来た形を作るため、相手の番地だけを差し替える。
    const disguise = {
      on: (event: "connection", listener: (socket: never) => void) => {
        srv.on(event, (socket) => {
          const remote = seenAs(socket.remoteAddress);
          listener({ remoteAddress: remote, destroy: () => socket.destroy() } as never);
        });
      },
    };
    guardPeers(disguise, allow, (peer) => refused.push(peer));
    await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
    const { port } = srv.address() as AddressInfo;
    return new Promise((resolve) => {
      const req = request({ host: "127.0.0.1", port, path: "/healthz" }, (res) => {
        res.resume();
        resolve({ status: res.statusCode, refused });
      });
      req.on("error", (error) =>
        resolve({ error: (error as NodeJS.ErrnoException).code, refused }),
      );
      req.end();
    });
  };

  it("loopback の接続は通り、応えが返る", async () => {
    const got = await getThrough(CONTAINERS, (address) => address);
    expect(got).toEqual({ status: 200, refused: [] });
  });

  it("許した範囲から来た接続は通る", async () => {
    const got = await getThrough(CONTAINERS, () => "192.168.64.2");
    expect(got).toEqual({ status: 200, refused: [] });
  });

  it("範囲の外から来た接続は、HTTP を読む前に切られ、相手の番地が 1 度だけ log に渡る", async () => {
    const got = await getThrough(CONTAINERS, () => "192.168.10.115");
    expect(got.status).toBeUndefined();
    expect(got.error).toBe("ECONNRESET");
    expect(got.refused).toEqual(["192.168.10.115"]);
  });

  it("未設定なら、見張りを掛けない", () => {
    const on = vi.fn();
    guardPeers({ on }, undefined, () => undefined);
    expect(on).not.toHaveBeenCalled();
  });
});
