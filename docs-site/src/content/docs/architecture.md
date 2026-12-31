---
title: Architecture
description: How capture-ledger and the parts around it fit together, and how crawling, recording and reading work.
---

capture-ledger runs web crawls level by level, records what was captured, and hands it only to people who may view it.
BrowserHive captures the pages; capture-ledger does not.

## The whole system

<figure data-docs-figure="arch-overview"></figure>

<p class="sr-only">Figure: capture-ledger (API and schedules) is in the centre. A caller, such as capture-workbench, calls capture-ledger to start a crawl or to read. capture-ledger hands a level to the crawl flow, which runs on Windmill, and the flow reports back. The flow gives URLs to BrowserHive, which captures the pages with Chromium and puts WACZ files in SeaweedFS. capture-ledger reads the results from SeaweedFS. capture-ledger keeps its records in Postgres, checks permissions with OpenFGA, and searches page text in OpenSearch.</p>

Press a box in the figure to jump to what it says about that part.

| Part           | What it does                                                                       |
| -------------- | ---------------------------------------------------------------------------------- |
| capture-ledger | Decides what to capture, records the results, and checks who may read them         |
| Crawl flow     | Asks BrowserHive to capture the URLs of one level, then reports (runs on Windmill) |
| BrowserHive    | Captures pages with Chromium and puts the WACZ and related files in SeaweedFS      |
| SeaweedFS      | Stores what was captured (read and written through the S3 API)                     |
| Postgres       | Holds the [records of crawls and archives](/capture-ledger/databases/)             |
| OpenFGA        | Answers who may view which archive                                                 |
| OpenSearch     | Holds the index used to search the text of archives                                |

**capture-ledger and BrowserHive never talk to each other directly.** The flow is always in between.
No setting of capture-ledger holds an address of BrowserHive.

## A crawl goes round level by level

A crawl moves in levels: the seed URLs are the first level, the links found there are the second, and so on.
Steps 1 to 7 in the figure are one level, and step 7 is step 1 of the next.

<figure data-docs-figure="arch-level"></figure>

<p class="sr-only">Figure: 1. capture-ledger gives the crawl flow the URLs and a level key. 2. The flow asks BrowserHive for one capture per URL. 3. BrowserHive puts the WACZ, the links and the result in SeaweedFS. 4. BrowserHive tells the flow whether the page was captured. 5. The flow reports the level to capture-ledger. 6. capture-ledger reads the results and links from SeaweedFS, records them and picks the next URLs. 7. capture-ledger gives the flow the next level, back to step 1.</p>

- **Start**: a crawl starts on `POST /api/crawls`, or when a [schedule](/capture-ledger/schedules/) is due. [One crawl runs at a time](/capture-ledger/archive-ledger/#one-crawl-at-a-time).
- **Next URLs**: capture-ledger applies the [rules](/capture-ledger/archive-ledger/#what-gets-followed) and the limits to the links it found. With no next level, the crawl ends there.
- **Level key**: each level gets one key, which becomes the id of the Windmill job. Sending the same level again still runs the flow only once ([level keys](/capture-ledger/archive-ledger/#level-keys)).
- **When a level cannot be handed over**: capture-ledger tries 3 times on the spot, then every 30 seconds. After 10 minutes it ends the crawl as `failed`.

After it reports a level, the flow asks for two more things: to build the [replay bundle](/capture-ledger/archive-ledger/#replay-bundles),
and to add the text to the index for [full-text search](/capture-ledger/archive-ledger/#full-text-search).

## Recording what was captured

The flow's report does not say where the WACZ is. It says where BrowserHive wrote the file with the result (the manifest).
capture-ledger reads that file and, if there is a WACZ, writes one row to `archives`.

<figure data-docs-figure="arch-record"></figure>

<p class="sr-only">Figure: 1. The crawl flow reports the level, and capture-ledger writes crawl_pages and capture_submissions in one transaction. 2. It reads the manifest (.result.json) from SeaweedFS. 3. If there is a WACZ, it writes archives and fga_outbox in one transaction. 4. It sends the rows of fga_outbox to OpenFGA until they are accepted. On a second path, a command called reconcile picks up keys with no record from capture_submissions and does the same steps 2 and 3.</p>

- **Dashed frame**: one transaction. Either both tables inside it are written, or neither is.
- **`fga_outbox`**: OpenFGA is a separate service, so it cannot join a Postgres transaction. capture-ledger writes "to be sent to OpenFGA" together with the record, and keeps sending until OpenFGA accepts it ([why the outbox exists](/capture-ledger/archive-ledger/#why-the-outbox-exists)).
- **`reconcile`**: a command you run by hand (`pnpm run fga:reconcile`) that picks up records that stopped halfway. Passing the same WACZ through twice adds no second row ([filling the ledger](/capture-ledger/archive-ledger/#filling-the-ledger)).

`reconcile` cannot pick up a capture whose report never arrived, because capture-ledger does not know where its manifest is.

## Every read asks for permission first

<figure data-docs-figure="arch-read"></figure>

<p class="sr-only">Figure: 1. The caller asks capture-ledger for a WACZ. 2. capture-ledger asks OpenFGA whether this person may view it. 3. OpenFGA says yes. 4. capture-ledger returns a signed URL that works for 300 seconds. 5. The caller reads straight from SeaweedFS with that URL.</p>

- **Refusal**: without permission the answer is `404`, the same as for an archive that does not exist. It does not reveal that the archive is there.
- **Organizations**: which organizations a person belongs to is read from the token every time. Neither capture-ledger nor OpenFGA stores it ([identity](/capture-ledger/archive-ledger/#identity)).
- **Search**: capture-ledger also asks OpenFGA about what OpenSearch finds before it returns anything. [The index holds no permissions](/capture-ledger/archive-ledger/#the-index-does-not-know-who-may-see-what).

## Module layout

capture-ledger is one Node.js process. The same process serves the API and does the work that runs at fixed intervals.

| Place                                 | What it does                                                    |
| ------------------------------------- | --------------------------------------------------------------- |
| `src/api/`                            | The HTTP API; `src/api/server.ts` is the entry point            |
| `src/crawl/`                          | Link rules, limits, and handing levels over                     |
| `src/schedules/`                      | Schedules                                                       |
| `src/archive/`                        | Reading manifests, recording archives, `reconcile`              |
| `src/fga/`                            | Asking OpenFGA, and delivering `fga_outbox`                     |
| `src/search/`                         | The full-text index                                             |
| `src/replay-bundle/`, `src/fidelity/` | Replay bundles, and checking replays                            |
| `src/changes/`, `src/claude/`         | Changes since last time, and their summaries                    |
| `src/exemptions/`, `src/authz/`       | Exemptions from robots.txt, and checking who may register them  |
| `src/scripts/`                        | Storing capture scripts and their versions                      |
| `src/db/`                             | The Postgres connection and migrations                          |
| `src/rpc/`                            | Types of the BrowserHive API (do not edit `generated/` by hand) |

### Work at fixed intervals

| Interval   | Work                                                                                             |
| ---------- | ------------------------------------------------------------------------------------------------ |
| 5 seconds  | Send `fga_outbox` to OpenFGA                                                                     |
| 30 seconds | Start the [schedules](/capture-ledger/schedules/#one-tick) that are due                          |
| 30 seconds | Send levels that were not handed over to the flow again                                          |
| 30 seconds | Work out the [changes since last time](/capture-ledger/schedules/#changes-since-last-time)       |
| 30 seconds | Ask for [replay checks](/capture-ledger/archive-ledger/#checking-replays) (only when configured) |

### What it needs, and what you can add

capture-ledger needs Postgres, SeaweedFS, OpenFGA and OpenSearch to start. To run crawls it also needs the Windmill webhook and
ts-compile-service, the service that type-checks capture scripts. It uses the following only when you configure them.

| Service          | What it adds                                                                                                             |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------ |
| capture-fidelity | [Checking replays](/capture-ledger/archive-ledger/#checking-replays)                                                     |
| wacz-signer      | [Signing replay bundles](/capture-ledger/archive-ledger/#signing-a-replay-bundle)                                        |
| authzdesk        | Registering [exemptions from robots.txt](/capture-ledger/archive-ledger/#exemptions-from-robotstxt)                      |
| Claude           | Summaries of [changes since last time](/capture-ledger/schedules/#changes-since-last-time), and fixes to capture scripts |

If you do not want to give BrowserHive the keys to the store, capture-ledger can receive what was captured and store it itself
([sending artifacts through the sink](/capture-ledger/development-environment/#sending-artifacts-through-the-sink)).

### Unexpected failures

A `500` always says only `{ "error": "internal error" }`. Errors from Postgres and others can hold internal types and values, so they are not sent out.
A `4xx` keeps its message, which tells the caller what to fix.

## Addresses in development

Containers call each other as `<service>.capture-ledger`.
capture-ledger runs on the host and uses the host ports on `127.0.0.1`.

| Service               | Container port | Host port    | Started with           |
| --------------------- | -------------- | ------------ | ---------------------- |
| `capture-ledger`      | none           | 7070         | runs on the host       |
| `postgres`            | 5432           | 5432         |                        |
| `openfga`             | 8080           | 8090         |                        |
| `opensearch`          | 9200           | 9200         | profile `search`       |
| `idp`                 | 4566           | 4566         |                        |
| `browserhive-1`, `-2` | 50051          | 50051, 50052 |                        |
| `chromium-1`, `-2`    | 9222           | 9222, 9223   |                        |
| `replayweb-player`    | 8080           | 8899         |                        |
| `capture-player`      | 8080           | 8897         |                        |
| `wacz-signer`         | 8080           | 18091        | profile `signing`      |
| `web-fixtures`        | 8080           | 18085        | profile `web-fixtures` |

**SeaweedFS is not part of this stack.** It is one store shared by the [Web Capture](/capture-ledger/#web-capture) repositories, at
`seaweedfs.crawler-storage:8333`. Start it with `scripts/stack.sh up` in [seaweedfs](https://github.com/uraitakahito/seaweedfs).

[Development environment](/capture-ledger/development-environment/) says how to start the stack, and
[Upgrading BrowserHive](/capture-ledger/upgrading-browserhive/) how to move to a newer version.
