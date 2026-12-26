---
title: crawl_robots
description: What a crawl's flow got when it read robots.txt, per level and host, and the lines that disallowed its pages.
---

**One row is one host of one level.** The primary key is the crawl id, the depth and the host (with its port, as in `crawl_pages.host`). The flow in capture-scheduler (the plan step) reads robots.txt once per host per level and reports what it got with the level report (`robots` in `POST /api/crawls/:id/pages`, from v0.136.0). A host whose pages robots.txt did not disallow has a row too: **a host whose robots.txt could not be read is captured as if it had no rules**, and this table is the only place that says so.

```ts file="src/db/migrations/055-create-crawl-robots.ts#crawl-robots-columns"

```

| `outcome`      | Meaning                                                                                           |
| -------------- | ------------------------------------------------------------------------------------------------- |
| `fetched`      | A 2xx; its rules were obeyed                                                                      |
| `missing`      | A 4xx. RFC 9309 reads it as "no rules", and the host was captured without any                     |
| `server-error` | A 5xx. RFC 9309 reads it as "disallow everything"; the flow still captures the host without rules |
| `unreachable`  | No answer (a timeout or a failed connection). Treated as `server-error` is                        |
| `not-read`     | Not read, because the crawl's `respect_robots` is false. `fetched_at` is empty                    |

## The lines that disallowed

`crawl_robots_lines` keeps, per level and host, the lines robots.txt disallowed (or an [exemption](/capture-ledger/databases/robots-exemptions/) lifted) a page with: the line's number, its text, and the `User-agent` lines heading its group. A page row keeps only the number (`crawl_pages.robots_line`), so that a level report does not carry the same text once per page (the report has no room beyond Fastify's 1 MiB).

```ts file="src/db/migrations/055-create-crawl-robots.ts#crawl-robots-lines-columns"

```

The number is robots-parser's: the physical line counted from 1, comments and empty lines included. `-1` on a page row means robots.txt disallowed the page without a line matching it — robots-parser answers so for a URL whose scheme differs from the robots.txt the flow read (http and https mixed on one host; not fixed). An empty `robots_line` is a page from before v0.136.0, or one robots.txt had nothing to do with. How they are read back is in [What the rules decided](/capture-ledger/archive-ledger/#what-the-rules-decided) and [Pages and their capture logs](/capture-ledger/archive-ledger/#pages-and-their-capture-logs).

Reporting the same level again replaces the level's rows: they are deleted and written again, so a host or line the second report no longer has does not stay. A page the second report gives no line loses the one it had. Both tables are deleted with their crawl.

## The body of robots.txt as captured

From v0.137.0, `robots_txt_bodies` keeps the body of robots.txt as the flow judged with it, one row per body, keyed by its sha256 (of the body's text as UTF-8). A `crawl_robots` row points at its body with `body_sha256` (a `fetched` row only; empty when the body could not be kept, and on rows from before v0.137.0), with `body_bytes` (the size before cutting) and `truncated`. The flow reads the body as UTF-8 and cuts it at the last line break within 500 KiB (512,000 bytes; the least RFC 9309 asks a reader to parse) before judging, so the kept text is what was judged and its lines are the numbers above. Bytes that are not UTF-8 became U+FFFD, and the sha256 is of the text, not of the bytes received.

```ts file="src/db/migrations/056-create-robots-txt-bodies.ts#robots-txt-bodies-columns"

```

The flow puts a body with `PUT /api/crawls/:id/robots-txt/:sha256` before the level report, and the report points at it; a report pointing at a body that is not there is refused with a 400. A body outlives its crawls (other crawls point at the same body), so it is not deleted with them, and a body no crawl points at (one whose report never came) stays. The body is in the same database as the record, with no signature or timestamp: it lets the recorded line be checked against the body as captured, and does not by itself show the body was not changed afterwards.
