/**
 * 段の報告の robots.txt の欄を確かめて行に組む係 (`crawl/robots-report.ts`・CAPTURE-475)。route がそれを呼んで SQL に
 * 運ぶことは `routes-crawl-robots.test.ts`。
 */
import { describe, expect, it } from "vitest";

import { robotsRowsOf, type RobotsReport } from "../src/crawl/robots-report.js";

const CRAWL = "d272d256-e528-4581-bb4e-8d9477d78196";
const HOST = "site.test:8080";
const HIDDEN = `http://${HOST}/links/hidden`;

const fetched = (overrides: Partial<RobotsReport> = {}): RobotsReport => ({
  host: HOST,
  origin: `http://${HOST}`,
  outcome: "fetched",
  httpStatus: 200,
  fetchedAt: "2026-12-26T10:00:00.000Z",
  userAgent: "Mozilla/5.0 HeadlessChrome",
  token: "*",
  lines: [{ line: 3, rule: "Disallow: /links/hidden", groupLine: 1, agents: "User-agent: *" }],
  ...overrides,
});

describe("robotsRowsOf", () => {
  it("段とホストの行と、当たった行の行を組む", () => {
    const rows = robotsRowsOf(CRAWL, 1, [fetched()], [{ url: HIDDEN, robotsLine: 3 }]);
    expect(rows).toEqual({
      robots: [
        {
          crawlId: CRAWL,
          depth: 1,
          host: HOST,
          origin: `http://${HOST}`,
          outcome: "fetched",
          httpStatus: 200,
          fetchedAt: "2026-12-26T10:00:00.000Z",
          userAgent: "Mozilla/5.0 HeadlessChrome",
          token: "*",
          bodySha256: null,
          bodyBytes: null,
          truncated: null,
        },
      ],
      lines: [
        {
          crawlId: CRAWL,
          depth: 1,
          host: HOST,
          line: 3,
          rule: "Disallow: /links/hidden",
          groupLine: 1,
          agents: "User-agent: *",
        },
      ],
    });
  });

  it("読まなかった・届かなかったホストは、HTTP の状態を持たず、読まなかった時は時刻も持たない", () => {
    const notRead: RobotsReport = {
      host: "a.test",
      origin: "http://a.test",
      outcome: "not-read",
      userAgent: "",
      token: "*",
    };
    const unreachable: RobotsReport = {
      ...notRead,
      host: "b.test",
      outcome: "unreachable",
      fetchedAt: "2026-12-26T10:00:00.000Z",
    };
    const rows = robotsRowsOf(CRAWL, 0, [notRead, unreachable], []);
    expect(
      "robots" in rows && rows.robots.map((row) => [row.outcome, row.httpStatus, row.fetchedAt]),
    ).toEqual([
      ["not-read", null, null],
      ["unreachable", null, "2026-12-26T10:00:00.000Z"],
    ]);
  });

  it("本文の欄（sha256・大きさ・切ったか）を行に運ぶ", () => {
    const sha = "a".repeat(64);
    const rows = robotsRowsOf(
      CRAWL,
      0,
      [fetched({ bodySha256: sha, bodyBytes: 72, truncated: false })],
      [],
    );
    expect("robots" in rows && rows.robots[0]).toMatchObject({
      bodySha256: sha,
      bodyBytes: 72,
      truncated: false,
    });
  });

  it("-1（当たった行が無い）と、欄の無いページは、行を引かない", () => {
    const rows = robotsRowsOf(CRAWL, 0, [], [{ url: HIDDEN, robotsLine: -1 }, { url: HIDDEN }]);
    expect(rows).toEqual({ robots: [], lines: [] });
  });

  it("食い違う報告を断る", () => {
    const cases: [
      string,
      Parameters<typeof robotsRowsOf>[2],
      Parameters<typeof robotsRowsOf>[3],
    ][] = [
      ["robots has the same host twice", [fetched(), fetched()], []],
      ["robots httpStatus does not go with its outcome", [fetched({ outcome: "unreachable" })], []],
      [
        "robots httpStatus does not go with its outcome",
        [fetched({ outcome: "missing", httpStatus: undefined as never })],
        [],
      ],
      [
        "robots fetchedAt does not go with its outcome",
        [fetched({ outcome: "not-read", httpStatus: undefined as never })],
        [],
      ],
      [
        "robots lines has the same line twice",
        [fetched({ lines: [fetched().lines![0]!, fetched().lines![0]!] })],
        [],
      ],
      [
        "robots lines groupLine is not before its line",
        [
          fetched({
            lines: [{ line: 3, rule: "Disallow: /", groupLine: 3, agents: "User-agent: *" }],
          }),
        ],
        [],
      ],
      [
        "robotsLine is not a line in robots of its host",
        [fetched()],
        [{ url: HIDDEN, robotsLine: 4 }],
      ],
      // 行の在るホストでも、ページのホスト (port 付き) が違えば当たらない
      [
        "robotsLine is not a line in robots of its host",
        [fetched()],
        [{ url: "http://site.test/links/hidden", robotsLine: 3 }],
      ],
      // 本文の欄は、取れた robots.txt にだけ付く (`056`)
      [
        "robots body fields go only with a fetched robots.txt",
        [fetched({ outcome: "missing", httpStatus: 404, lines: [], bodyBytes: 0 })],
        [],
      ],
    ];
    for (const [error, robots, results] of cases) {
      const rows = robotsRowsOf(CRAWL, 0, robots, results);
      expect("error" in rows && rows.error, error).toBe(error);
    }
  });
});
