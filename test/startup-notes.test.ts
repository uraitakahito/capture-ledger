/**
 * API が起動したときに言うこと。
 *
 * 要になるのは、2026-09-20 00:12:55 にユーザーが起こした API と同じ形 —— webhook の 2 行だけが
 * 効き、`CAPTURE_LEDGER_API_HOST=0.0.0.0` と `CAPTURE_LEDGER_OIDC_ISSUER` が効いていなかった。
 * そのときの起動ログは、2 行が揃った API と同じ 3 行だった。いまは、足りない 2 行を warn で
 * 名指しし、最後の行が `blocked` になる。
 */
import { describe, expect, it } from "vitest";

import { startupNotes, type Note, type StartupFacts } from "../src/api/startup-notes.js";

/** 9/20 にユーザーが起こした API: 開発用ヘッダ・127.0.0.1・webhook あり。 */
const USER_0920: StartupFacts = {
  host: "127.0.0.1",
  port: 7070,
  identity: { mode: "header" },
  devIdentity: true,
  crawls: true,
  sink: false,
};

/** capture-scheduler の `windmill:bootstrap` が出す 4 行を貼った API。`.env.example` の DEV_IDENTITY=1 も残っている。 */
const FOUR_LINES: StartupFacts = {
  ...USER_0920,
  host: "0.0.0.0",
  identity: { mode: "jwt", issuer: "http://127.0.0.1:4566/us-east-1_example" },
};

/** 上に、受ける範囲を足した形（CAPTURE-523）。LAN の機械はつないだ所で切られる。 */
const CONTAINERS_ONLY: StartupFacts = { ...FOUR_LINES, allowFrom: ["192.168.64.0/22"] };

/** loopback と worker の gateway だけで待ち、範囲を worker の network に絞った形（CAPTURE-614）。 */
const GATEWAY_ONLY: StartupFacts = {
  ...FOUR_LINES,
  host: "127.0.0.1,192.168.67.1",
  allowFrom: ["192.168.67.0/24"],
};

const warnings = (facts: StartupFacts): string[] =>
  startupNotes(facts)
    .filter((note) => note.level === "warn")
    .map((note) => note.msg);

const lastLine = (facts: StartupFacts): Note | undefined => startupNotes(facts).at(-1);

describe("startupNotes", () => {
  it("9/20 に踏んだ形（ヘッダ・127.0.0.1・webhook あり）は、届かない・401 を名指しし、最後の行は blocked", () => {
    const warned = warnings(USER_0920);
    expect(warned).toContainEqual(
      expect.stringMatching(
        /^Containers cannot reach this API: it listens on 127\.0\.0\.1.*CAPTURE_LEDGER_API_HOST \(e\.g\. 127\.0\.0\.1,192\.168\.67\.1\)$/,
      ),
    );
    expect(warned).toContainEqual(
      expect.stringMatching(
        /^Crawl level reports will be refused \(401\).*CAPTURE_LEDGER_OIDC_ISSUER$/,
      ),
    );
    expect(lastLine(USER_0920)?.msg).toBe(
      "Archive API listening on 127.0.0.1:7070 — identity: dev header; crawl level reports: blocked",
    );
  });

  it("4 行を貼った形（JWT・0.0.0.0・webhook あり）は、LAN にも開いていることだけを言い、最後の行は ready", () => {
    expect(warnings(FOUR_LINES)).toEqual([
      "This API listens on 0.0.0.0:7070 and accepts connections from any address, including other " +
        "machines on the network. Set CAPTURE_LEDGER_API_ALLOW_FROM to the container network " +
        "(e.g. 192.168.64.0/22); loopback is always allowed",
    ]);
    expect(lastLine(FOUR_LINES)?.msg).toBe(
      "Archive API listening on 0.0.0.0:7070 — identity: JWT (http://127.0.0.1:4566/us-east-1_example); crawl level reports: ready",
    );
  });

  it("JWT と DEV_IDENTITY=1 が両方なら、ヘッダの警告は出さず、無視されると info で言う", () => {
    const notes = startupNotes(FOUR_LINES);
    expect(notes.map((note) => note.msg).join("\n")).not.toMatch(/callers are trusted/);
    expect(notes).toContainEqual({
      level: "info",
      msg: "CAPTURE_LEDGER_DEV_IDENTITY=1 is ignored — CAPTURE_LEDGER_OIDC_ISSUER takes precedence",
    });
  });

  it("ヘッダの設定なら、ヘッダを信じるという警告を出す", () => {
    expect(warnings(USER_0920)).toContainEqual(expect.stringMatching(/callers are trusted/));
  });

  it("webhook が無ければ段の報告は off で、127.0.0.1 でも届かないとは言わない", () => {
    const picker: StartupFacts = { ...USER_0920, crawls: false };
    expect(warnings(picker)).toEqual([expect.stringMatching(/callers are trusted/)]);
    expect(lastLine(picker)?.msg).toMatch(/crawl level reports: off$/);
  });

  it("受け取り先だけでも、127.0.0.1 ならコンテナから届かないと言う", () => {
    const sinkOnly: StartupFacts = { ...FOUR_LINES, host: "127.0.0.1", crawls: false, sink: true };
    expect(warnings(sinkOnly)).toEqual([
      "Containers cannot reach this API: it listens on 127.0.0.1, and artifact uploads (sink) " +
        "come from containers. Add the address containers use to reach this Mac (their network " +
        "gateway) to CAPTURE_LEDGER_API_HOST (e.g. 127.0.0.1,192.168.67.1)",
    ]);
  });

  it("名乗りの設定が無ければ、全員 401 だと言う", () => {
    const nobody: StartupFacts = { ...FOUR_LINES, identity: { mode: "deny" }, devIdentity: false };
    expect(warnings(nobody)).toContainEqual(expect.stringMatching(/^No identity is configured/));
    expect(lastLine(nobody)?.msg).toMatch(/identity: none; crawl level reports: blocked$/);
  });

  it("ヘッダを信じる API を 0.0.0.0 で待たせると、誰にでもなれると言う（OIDC の行だけを外した形）", () => {
    const headerOnLan: StartupFacts = { ...FOUR_LINES, identity: { mode: "header" } };
    expect(warnings(headerOnLan)).toContainEqual(
      "The dev header is trusted on 0.0.0.0:7070 — anyone who can reach this port can act as any user. " +
        "Set CAPTURE_LEDGER_API_HOST=127.0.0.1, or keep CAPTURE_LEDGER_OIDC_ISSUER (the picker takes a token)",
    );
  });

  it("受ける範囲（CAPTURE_LEDGER_API_ALLOW_FROM）を書けば、warn を出さない（CAPTURE-523）", () => {
    expect(warnings(CONTAINERS_ONLY)).toEqual([]);
    expect(lastLine(CONTAINERS_ONLY)?.fields).toMatchObject({ allowFrom: ["192.168.64.0/22"] });
  });

  it("127.0.0.1 で待つなら、範囲が無くても LAN の warn は出さない", () => {
    expect(warnings({ ...FOUR_LINES, host: "127.0.0.1" })).not.toContainEqual(
      expect.stringMatching(/accepts connections from any address/),
    );
  });

  it.each(["localhost", "::1"])("%s も、コンテナから届かないアドレスと見る", (host) => {
    expect(warnings({ ...FOUR_LINES, host })).toContainEqual(
      expect.stringMatching(/^Containers cannot reach this API/),
    );
  });

  it("loopback と gateway だけで待つ形は、warn を出さず、両方の住所を言い、最後の行は ready（CAPTURE-614）", () => {
    expect(warnings(GATEWAY_ONLY)).toEqual([]);
    expect(lastLine(GATEWAY_ONLY)?.msg).toBe(
      "Archive API listening on 127.0.0.1:7070, 192.168.67.1:7070 — identity: JWT " +
        "(http://127.0.0.1:4566/us-east-1_example); crawl level reports: ready",
    );
    expect(lastLine(GATEWAY_ONLY)?.fields).toMatchObject({ host: "127.0.0.1,192.168.67.1" });
  });

  it("gateway がまだ Mac に無ければ、待ち直しの最中と名指しし、最後の行は blocked（黙って 127.0.0.1 だけにならない）", () => {
    const stalled: StartupFacts = { ...GATEWAY_ONLY, waiting: ["192.168.67.1"] };
    expect(warnings(stalled)).toEqual([
      "Not listening on 192.168.67.1:7070 yet: the address does not exist on this Mac " +
        "(retrying every 5 s). Containers that reach this API through it cannot connect until it appears",
    ]);
    expect(lastLine(stalled)?.msg).toMatch(/crawl level reports: blocked$/);
    expect(lastLine(stalled)?.fields).toMatchObject({ waiting: ["192.168.67.1"] });
  });

  it("並べた住所が loopback だけなら、コンテナから届かないと言う", () => {
    expect(warnings({ ...FOUR_LINES, host: "127.0.0.1,::1" })).toContainEqual(
      expect.stringMatching(/^Containers cannot reach this API/),
    );
  });

  it("gateway だけで待つのに範囲が無ければ、届く相手は誰でも繋がると言う（LAN とは言わない）", () => {
    expect(warnings({ ...GATEWAY_ONLY, allowFrom: undefined })).toEqual([
      "This API listens on 127.0.0.1:7070, 192.168.67.1:7070 and accepts connections from any " +
        "address that can reach it. Set CAPTURE_LEDGER_API_ALLOW_FROM to the container network " +
        "(e.g. 192.168.64.0/22); loopback is always allowed",
    ]);
  });

  it("最後の行は、待ち受け・名乗り方・段の報告を欄にも持つ", () => {
    expect(lastLine(FOUR_LINES)?.fields).toEqual({
      host: "0.0.0.0",
      port: 7070,
      identity: "jwt",
      issuer: "http://127.0.0.1:4566/us-east-1_example",
      crawls: true,
      sink: false,
      crawlLevelReports: "ready",
    });
  });
});
