---
title: Databases
description: The two Postgres instances behind capture-ledger and OpenFGA, and the tables in them.
---

The capture-ledger dev stack runs **two Postgres instances**. They hold different things
and are different databases.

| Container                   | Holds                                                                                  | Who touches it with SQL |
| --------------------------- | -------------------------------------------------------------------------------------- | ----------------------- |
| `postgres.capture-ledger`   | `crawls` / `archives` / `fga_outbox` and the rest ([below](#capture-ledgers-database)) | capture-ledger          |
| `openfga-db.capture-ledger` | `tuple` / `authorization_model` and the rest ([below](#openfgas-database))             | OpenFGA only            |

No table appears in both. The credentials do not cross either, and `openfga-db`
publishes no port, so reaching it takes `container exec`.

## Why they are separate

Sharing one instance would invite the assumption that a tuple can be written
inside capture-ledger's application transaction. **It cannot** — OpenFGA is written
through its HTTP API, never through SQL, so no transaction spans both.

Keeping them apart removes the room for that assumption. And it is precisely
what makes [`fga_outbox`](/capture-ledger/databases/fga-outbox/) necessary.

## The tables

### capture-ledger's database

| Table                                                                                                     | Role                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| --------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`capture_submissions`](/capture-ledger/databases/capture-submissions/)                                   | What was submitted; the only source of organizations                                                                                                                                                                                                                                                                                                                                                                                                                              |
| [`archives`](/capture-ledger/databases/archives/)                                                         | The ledger — captures that produced an archive                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `archive_pages`                                                                                           | One row per line of an archive's page list (`pages/pages.jsonl`), read once for the crawl's replay bundle                                                                                                                                                                                                                                                                                                                                                                         |
| `archive_screenshots`                                                                                     | Where an archive's stage screenshots (WARC resource records inside the BrowserHive WACZ) are: one row per stage, holding the place inside the WACZ, the reason BrowserHive left the picture out, or the reason the place could not be found. Written when the WACZ is inspected; the picture itself is not copied (`041`)                                                                                                                                                         |
| [`fga_outbox`](/capture-ledger/databases/fga-outbox/)                                                     | Tuples waiting to reach OpenFGA                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `crawls`                                                                                                  | One row per crawl — its policy, state and stop reason, who started it ([below](#the-who-started-it-columns-of-crawls)), its replay bundle and signature ([below](#the-replay-bundle-columns-of-crawls)), its eligibility for exemptions from robots.txt (`exemption_eligibility`; [`robots_exemptions`](/capture-ledger/databases/robots-exemptions/#the-columns-on-the-crawl-side)), and what its failure sentence is made of ([below](#the-failure-sentence-columns-of-crawls)) |
| `crawl_pages`                                                                                             | One row per URL a crawl touched (pending ones too); also the dedup index, the capture log's counts (`log_counts`), the number of the exemption row that exempted it from robots.txt (`robots_exemption_id`), and the line of robots.txt that disallowed it (`robots_line`; `055`)                                                                                                                                                                                                 |
| `crawl_decisions`                                                                                         | What a crawl's rules decided, per depth, rule and host name                                                                                                                                                                                                                                                                                                                                                                                                                       |
| [`crawl_robots`](/capture-ledger/databases/crawl-robots/)                                                 | What reading robots.txt got, per level and host (`055`), with `crawl_robots_lines`: the lines that disallowed a page, with their text and group                                                                                                                                                                                                                                                                                                                                   |
| [`crawl_schedules`](/capture-ledger/databases/crawl-schedules/)                                           | Scheduled crawls — the clock's table; a run is a `crawls` row                                                                                                                                                                                                                                                                                                                                                                                                                     |
| [`crawl_requests`](/capture-ledger/databases/crawl-requests/)                                             | Keys of requests that start a crawl (`Idempotency-Key`); the first answer per organization and key                                                                                                                                                                                                                                                                                                                                                                                |
| [`crawl_levels`](/capture-ledger/databases/crawl-levels/)                                                 | The levels of a crawl; the Windmill job id as the level key, for resending and for telling a second level report                                                                                                                                                                                                                                                                                                                                                                  |
| [`crawl_links`](/capture-ledger/databases/crawl-links/)                                                   | Every link found on a captured page, one row each, with what became of it (entered the next level, cut by the page or depth limit, dropped by a rule)                                                                                                                                                                                                                                                                                                                             |
| [`robots_exemptions`](/capture-ledger/databases/robots-exemptions/)                                       | Exemptions from robots.txt, registered per host and path pattern by someone authzdesk lets edit the organization's exemptions, with a reason, an expiry and the User-Agent to announce (`046`). A crawl looks up the rows in effect each time it starts a level (`047`)                                                                                                                                                                                                           |
| `capture_scripts`                                                                                         | The capture scripts a crawl can name                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| [`hidden_script_sources`](/capture-ledger/databases/hidden-script-sources/)                               | The JavaScript placed in the page for capture scripts whose code was kept out of the archive (`052`)                                                                                                                                                                                                                                                                                                                                                                              |
| [`hidden_script_disclosures`](/capture-ledger/databases/hidden-script-sources/#the-record-of-disclosures) | The record of handing over that JavaScript and its random value: who did it, when, and which one (`053`)                                                                                                                                                                                                                                                                                                                                                                          |
| `host_types`                                                                                              | The receptacle (`__bh`) types, shown to capture script readers                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `derivations`                                                                                             | The derived layer — what Claude made (the fixer's proposals, the summaries of changes since last time), kept apart from the evidence with its model, prompt version and cost. An organization's monthly cap is counted from it                                                                                                                                                                                                                                                    |
| `page_changes`                                                                                            | Changes since last time: one page's diff, only what two WACZ files can rebuild (summaries are in `derivations`)                                                                                                                                                                                                                                                                                                                                                                   |
| `crawl_changes`                                                                                           | Changes since last time: the state of each scheduled run (comparing, unchanged, diffed, summarized, waiting for the budget, failed), made and moved by the worker                                                                                                                                                                                                                                                                                                                 |
| `kysely_migration` / `_lock`                                                                              | Kysely's own bookkeeping (below)                                                                                                                                                                                                                                                                                                                                                                                                                                                  |

### OpenFGA's database

| Table                                       | Role                                               |
| ------------------------------------------- | -------------------------------------------------- |
| [`tuple`](/capture-ledger/databases/tuple/) | The relationships themselves                       |
| `authorization_model`                       | The model — one row per version, immutable (below) |
| `changelog`                                 | History of writes (below)                          |
| `store`                                     | Namespaces; deletion is soft (below)               |
| `assertion`                                 | Unused (below)                                     |
| `goose_db_version`                          | OpenFGA's own schema migrations (below)            |

## The who-started-it columns of crawls

Four columns say who started a crawl and from where. Only `requested_by` is used for authorization;
the other three (`044`) are copies that let the capture-workbench list show a readable "started by".

| Column                   | What it holds                                                                                                                                                                                                                                       |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `requested_by`           | The subject that started it. Under JWT, the token's `sub` (a person's ID from the IdP, or a machine's app client ID). For a scheduled run, the subject who created the schedule. Grants and the `owner` tuple use this value                        |
| `requested_by_name`      | A readable name at the time it started: the token's `username` for a person, the app client's name for a machine. NULL when unknown                                                                                                                 |
| `requested_client`       | Which app client it came from: the name written as `name=ID` in `CAPTURE_LEDGER_OIDC_CLIENT_IDS` (locally `workbench`, `cli`, `windmill`). NULL for a client with no name and for scheduled runs                                                    |
| `requested_session_name` | A session name the caller **declared** in the `X-Capture-ledger-Session-Name` header (an AI member's session name, for example; renamed to this in `050`). **It is not verified** — anyone can write any name — so the screen labels it as declared |

All three are copied onto the row when the crawl starts and are never looked up again by ID. The local
IdP assigns new app client IDs whenever it is recreated, so a lookup would lose the names of older rows.
Rows older than `044` keep NULL.

## The replay bundle columns of crawls

A crawl's [replay bundle](/capture-ledger/archive-ledger/#replay-bundles) is written to the store,
version by version; the `crawls` row keeps what the ledger needs to point at it (`027`) and to say
whether it is signed (`028`).

```ts file="src/db/migrations/027-replay-bundles.ts#crawls-replay-bundle-columns"

```

```ts file="src/db/migrations/028-replay-bundle-signatures.ts#crawls-replay-bundle-signature-columns"

```

| Column                     | What it holds                                                                                                               |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `replay_bundle_next_rev`   | The next version number to hand out (from 1). Taken by a row update, which also locks the row                               |
| `replay_bundle_rev`        | The version the ledger points at — the newest one written. **Only moves forward**                                           |
| `replay_bundle_key`        | That version's `replay.json` key (`org/<orgId>/crawls/<crawlId>/r<rev>/replay.json`)                                        |
| `replay_bundle_pages`      | Lines in its `pages.json`                                                                                                   |
| `replay_bundle_built_at`   | When it was built (the ledger's clock)                                                                                      |
| `replay_bundle_error`      | Why the latest version could not be written; cleared by the next one written                                                |
| `replay_bundle_signed_rev` | The newest **signed** version. Moves forward on its own, apart from `replay_bundle_rev`                                     |
| `replay_bundle_digest_key` | That version's `replay-digest.json` key. Set together with `replay_bundle_signed_rev` (a CHECK keeps both null or both set) |
| `replay_bundle_sign_error` | Why the version the ledger points at was not signed. Null for a running crawl and with no signer configured                 |

`replay_bundle_sign_error` is written by the same update that moves `replay_bundle_rev`, so it
always speaks of the version pointed at. When `replay_bundle_signed_rev = replay_bundle_rev`, that
version is signed.

## The failure sentence columns of crawls

`crawls.error` is text in one language (Japanese). For the sentences the ledger writes itself —
today, the one for a crawl that ended with no page captured — the row also keeps which sentence it
is and the values in it (`048`), so that the sentence can be put together again from a dictionary
(`src/i18n/`).

```ts file="src/db/migrations/048-add-crawls-error-key.ts#crawls-error-key"

```

| Column         | What it holds                                                                                                                      |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `error`        | The sentence as text. Kept for every failed row; the answer for rows without a key                                                 |
| `error_key`    | Which sentence it is (a name in `MESSAGE_KEYS`, `src/i18n/messages.ts`). NULL for every `error` that is not one of those sentences |
| `error_params` | The values in that sentence, name to string or number (a CHECK keeps it an object). Written together with `error_key`              |

A failure the flow reported, a reason a person typed, and the ledger's other fixed sentences
(`Windmill did not take level …`, `could not start: …`) have no key: the row keeps only `error`.
`048` also filled the key and the values of rows that already held one of the ledger's own
sentences, and only where putting them back together gave the stored text character for
character; it did not rewrite `error`.

## Tables without a page of their own

These are **created by tooling and used by tooling**; capture-ledger rarely has to think
about them.

### The tables Kysely creates

`kysely_migration` / `kysely_migration_lock`.

The content is two columns — which migration ran, and when — and the `_lock`
table holds a single row.

### authorization_model

**The model. There is no update and no delete.** Every write mints a new id and
leaves the old rows in place; the whole model is serialized into
`serialized_protobuf`.

A Check that names an id evaluates against that version; omitting it always uses
the newest. **That is why `CAPTURE_LEDGER_FGA_MODEL_ID` is pinned** — without it, editing
the model would change every decision the moment it lands.

### changelog

**`tuple` only holds the current state** — deleted rows are gone. This table
keeps the history. `operation` is `0` for a write and `1` for a delete.

It exists for auditing (when a permission was granted and when it lapsed) and for
the Watch API.

### store

One OpenFGA can hold many stores. Tuples and models are partitioned by store, so
separate projects can share an instance.

:::caution[Deleting a store is a soft delete]
The API sets `deleted_at` and nothing else; `tuple` and `changelog` rows remain
(they just stop being visible through the API). Reclaiming the space takes SQL.
:::

### assertion

Where OpenFGA can store tests attached to a model — **capture-ledger does not use it.**
The tests live in `fga/model.fga.yaml` and run in-process via
`pnpm run fga:test`, with no server, which is why CI can verify them without
bringing the stack up.

### goose_db_version

OpenFGA's own schema migrations, filled by `pnpm run fga:migrate`. It plays the
same role as capture-ledger's `kysely_migration` — **each database tracking its own
migrations** is one more sign that they are separate things.

## Looking inside

### From a database client

The only database a client such as TablePlus or psql can reach is capture-ledger's Postgres, which
publishes its port. Connect from your Mac to `127.0.0.1`.

| Field    | Value                                                                                      |
| -------- | ------------------------------------------------------------------------------------------ |
| host     | `127.0.0.1`                                                                                |
| port     | `5432`                                                                                     |
| database | `capture_ledger`                                                                           |
| user     | `capture_ledger`                                                                           |
| password | `POSTGRES_PASSWORD` of `postgres` in `docker-compose.yml` (see it with the commands below) |

`POSTGRES_PASSWORD` only takes effect when Postgres first creates its data volume. Changing the
value in compose afterwards does not change the database's password. When the two disagree,
`DATABASE_URL` in `.env`, which the API connects with, is the one that matches the database.

The container's name (`postgres.capture-ledger`) and the container's IP do not work. macOS 26
stops apps that Apple has not signed from connecting to the containers' subnet (see the note on
`DATABASE_URL` in `.env.example`). Always connect to the published port on `127.0.0.1`.

The full-text search index (OpenSearch) is not an SQL database, but it can be read at
`http://127.0.0.1:9200`. The dev stack turns the security plugin off, so there is no
authentication.

```sh
curl -s 'http://127.0.0.1:9200/_cat/indices?v'
```

Windmill's Postgres (`windmill-db.capture-scheduler`) belongs to capture-scheduler's stack and is
not covered here.

### With psql inside the container

```sh
# capture-ledger's — the host psql also works (5432 is published)
container exec postgres.capture-ledger psql -U capture_ledger -d capture_ledger -c "\dt"

# OpenFGA's — no published port, so container exec
container exec openfga-db.capture-ledger psql -U openfga -d openfga -c "\d tuple"
```

**Read OpenFGA's database if you like, but do not write to it.** A direct
`INSERT` or `UPDATE` will disagree with its cache and its `changelog`.
