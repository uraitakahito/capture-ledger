---
title: hidden_script_sources
description: The JavaScript placed in the page for capture scripts whose code was kept out of the archive, held so that it can be shown later that this is the code.
---

**One row is the JavaScript placed in the page for a hidden capture script.** The archive holds only a digest ([Keeping the code out of the archive](/capture-ledger/capture-options/#keeping-the-code-out-of-the-archive)), so showing later which code it was takes the very bytes that went into it (`052`).

```ts file="src/db/migrations/052-create-hidden-script-sources.ts#hidden-script-sources-columns"

```

| Column       | What it holds                                                                                                                 |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------- |
| `sha256`     | The SHA-256 of `source` in UTF-8. The primary key, and a generated column: Postgres computes it, so it always fits the source |
| `source`     | The same JavaScript that was sent to BrowserHive. Not the TypeScript, which is in the copy on the crawl row                   |
| `created_at` | When it was first deposited                                                                                                   |

## The same source is one row

Running the same JavaScript again adds no row. Which capture script of which crawl it belongs to is said by `jsSha256` on the entry in the crawl row's `capture_scripts`; the same entry's `hidden` holds the alias and the random value. The random value is not in this table.

## Who writes it

The flow deposits it with `POST /api/crawls/:id/hidden-scripts`, after compiling and before capturing. The API checks that the crawl has the alias and that the source fits `sha256`, then inserts it, and writes `jsSha256` on the crawl row in the same transaction.

## Rows are never deleted

Removing a registered capture script leaves its rows here, because the digests in past archives remain.

## The record of disclosures

Before `pnpm run capture-scripts disclose` hands over the JavaScript and the random values, it writes one row per capture script to `hidden_script_disclosures` (`053`).

```ts file="src/db/migrations/053-create-hidden-script-disclosures.ts#hidden-script-disclosures-columns"

```

`disclosed_by` is what `--by` said, unchecked: the CLI is a tool for people who can already reach the database, and does not go through authorization.
