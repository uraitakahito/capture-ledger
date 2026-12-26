---
title: archives
description: The ledger — one row per capture that produced an archive. The absence of an owner column is deliberate.
---

**The ledger: one row per capture that produced an archive.** It records where
each WACZ is, and it is what the signing endpoint looks up.

```ts file="src/db/migrations/002-create-archives.ts#archives-columns"

```

## The absence of an owner column is deliberate

There is no `owner_id` and no `org_id`. **Who may read an archive is a
relationship, and OpenFGA holds it.**

Two places answering the same question will eventually disagree. An `org_id`
here would make it possible to be in a state where the table says one
organization and OpenFGA says another.

Instead, registration queues tuples into
[`fga_outbox`](/capture-ledger/databases/fga-outbox/) and the relationship lives in
OpenFGA.

## Failed captures do not enter

```ts
if (report.status !== "success" || report.artifacts?.wacz === undefined) {
  log.warn(…, "capture produced no archive; not adding to the ledger");
  return { reason: "no-archive" };
}
```

**A failed capture uploaded nothing.** Recording it would have the signing
endpoint hand out URLs for objects that do not exist — authorization working
perfectly against a 404, which is the hardest kind of breakage to notice.

So the row count here will not match
[`capture_submissions`](/capture-ledger/databases/capture-submissions/). **The gap is
correct.**

## Why double registration cannot happen

Two paths fill the ledger.

- **the crawl** — admits what a level captured as soon as the flow reports it (fast)
- **the reconciler** — reads the manifest keys recorded in `capture_submissions` for captures the ledger lacks

**Both can reach the same capture, and either can be re-run.**

```ts
.onConflict((oc) => oc.columns(["bucket", "objectKey"]).doNothing())
```

`(bucket, object_key)` is UNIQUE, so that is a no-op rather than a duplicate. And
when nothing was inserted, no tuples are queued either — if the archive is
already in the ledger, its tuples went out the first time.

## Column notes

| Column                    | Note                                                                                                                                                                                                                                                                |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                      | `gen_random_uuid()`. Becomes `archive:<id>` in OpenFGA                                                                                                                                                                                                              |
| `task_id`                 | BrowserHive's task id                                                                                                                                                                                                                                               |
| `correlation_id`          | The thread tying capture-ledger's log lines to artifact filenames (8 hex digits per submission)                                                                                                                                                                     |
| `bucket` / `object_key`   | **Taken from the server's own report**, not reassembled from a filename                                                                                                                                                                                             |
| `wacz_complete`           | `false` means a body is missing or a target's renderer crashed — see below                                                                                                                                                                                          |
| `captured_at`             | Capture time; listings are ordered by this, descending                                                                                                                                                                                                              |
| `source_url_hash`         | A generated column, `digest(source_url, 'sha256')` (`042`); never written. The key of the index that finds the captures of one URL, newest first (`GET /api/history`). The URL itself is not indexed because a long URL would exceed the size limit of an index row |
| `screenshots_recorded_at` | When the archive was inspected for stage screenshots (`041`). NULL means not yet; `pnpm run screenshots:backfill` picks it up. A WACZ inspected without the screenshots field has this set and no `archive_screenshots` rows                                        |

### When `wacz_complete` is `false`

It is `CaptureResultReport.completeness.complete` verbatim. `false` means **the
archive is missing at least one body, or a part of the page died during the capture**:

- a URL only ever seen as a 304
- a body BrowserHive dropped for exceeding the size cap
- a body that crossed the wire but could not be read as bytes
- a target other than the main page whose renderer crashed, such as a cross-site iframe
  (`completeness.crashedTargets`, from BrowserHive v28.0.0). Its body is not what is missing:
  the capture carried on without it
- a request whose response reached the page but that ended before the body did — cancelled
  by the page or the browser (Chrome cancels video requests), the connection broke, or still
  arriving when recording stopped (`completeness.interruptedUrls`, from BrowserHive v35.3.0).
  **Before v35.3.0, such a capture reported `true`**
- a request BrowserHive stopped tracking before it ended, because more requests were in flight
  than its cap (`--wacz-max-pending-requests`), so the archive holds nothing of its exchange
  (`completeness.evictedUrls`, from BrowserHive v35.4.0). It is listed even when no response had
  arrived, so it can name a request that in fact ended with no body. **Before v35.4.0, such a
  capture reported `true`**
- a request whose response header section BrowserHive's request gate saw but whose exchange its
  recorder did not hear, such as one it began to listen to too late (`completeness.unrecordedUrls`,
  from BrowserHive v35.5.0). From the same version the recorder also records the requests of
  cross-site iframes and dedicated workers. In v35.5.0 and v35.6.0 these were mostly requests that
  reached a service worker or a shared worker, which BrowserHive did not record; from v35.7.0
  BrowserHive records shared workers and the own exchanges of service workers, and does not let a
  service worker answer the page's requests.
  **Before v35.5.0, such a capture reported `true`**

The size cap arrived in BrowserHive v1.11.0. **Before that, a capture that hit the
cap reported `true`.** It is `NULL` for captures from before the field existed,
or ones that were not recorded.

Worth knowing before handing an archive to wacz-validator.

## Indexes

```sql
archives_pkey                    PRIMARY KEY (id)
archives_bucket_object_key_key   UNIQUE (bucket, object_key)   -- blocks double registration
archives_captured_at_idx         (captured_at DESC)            -- newest first
archives_task_id_idx             (task_id)                     -- lookup from a report
archives_unindexed_idx           (id) WHERE indexed_at IS NULL -- rows not yet in the full-text index
archives_crawl_id_idx            (crawl_id)                    -- every archive of one crawl
archives_source_url_hash_captured_at_idx (source_url_hash, captured_at DESC) -- the captures of one URL, newest first
```
