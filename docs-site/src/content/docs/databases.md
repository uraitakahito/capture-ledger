---
title: Databases
description: The two Postgres instances behind capture-ledger and OpenFGA, and the tables in them.
---

The capture-ledger dev stack runs **two Postgres instances**. They hold different things
and are different databases.

<figure data-docs-figure="db-overview"></figure>

<p class="sr-only">Figure: capture-ledger reads and writes its own Postgres (postgres) with SQL. The tables there fall into six groups: captures and archives, crawling, robots.txt, capture scripts, changes since last time, and the bookkeeping of Kysely. capture-ledger writes to OpenFGA over its HTTP API, and only OpenFGA reads and writes its own Postgres (openfga-db) with SQL.</p>

Press a box in the figure to jump to that group. The figure that leaves out no column is
[every table and column](/capture-ledger/figures/databases/), which you can zoom, search and save as a picture.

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

Every figure here reads the same way.

- **Columns**: a figure shows only the main columns, and the last line of a table says how many more there are. A `?` after the type marks a column that can be NULL.
- **Keys**: PK is a primary key, FK a foreign key, UK a unique key.
- **Lines**: a solid line is a foreign key; a dashed line joins by value only, with no foreign key. The forked end is "many", and a circle means "possibly none".
- **Colours**: a grey heading marks a table of another group.
- **Links**: press a table to jump to its explanation.

### capture-ledger's database

#### Captures and archives

From the record of what was submitted, to the record of the WACZ that came out and the tuples waiting to reach OpenFGA.

<figure data-docs-figure="db-captures"></figure>

<p class="sr-only">Figure: rows of archive_pages, archive_screenshots and archive_fidelity_checks hang from one archives row by foreign key. archives points at crawls by crawl_id, and joins capture_submissions by the value of task_id. fga_outbox points at archives by a value inside payload.</p>

| Table                                                                   | Role                                                                                                                                                |
| ----------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`capture_submissions`](/capture-ledger/databases/capture-submissions/) | What was submitted; the only source of organizations. A crawl's pages are submitted too, so the figures count it in the [Crawling](#crawling) group |
| [`archives`](/capture-ledger/databases/archives/)                       | The ledger — captures that produced an archive                                                                                                      |
| [`archive_pages`](#archive_pages)                                       | A copy of the page list inside the WACZ                                                                                                             |
| [`archive_screenshots`](#archive_screenshots)                           | Where the stage screenshots are inside the WACZ                                                                                                     |
| [`archive_fidelity_checks`](#archive_fidelity_checks)                   | Whether the archive replays the way it was captured                                                                                                 |
| [`fga_outbox`](/capture-ledger/databases/fga-outbox/)                   | Tuples waiting to reach OpenFGA                                                                                                                     |

#### Crawling

One `crawls` row is one crawl. Its levels, pages, links and what its rules decided hang from it.

<figure data-docs-figure="db-crawls"></figure>

<p class="sr-only">Figure: rows of crawl_levels, crawl_pages, crawl_links, crawl_decisions and crawl_requests hang from one crawls row by foreign key. crawls points at crawl_schedules by schedule_id. crawl_links points at crawl_pages by from_page. crawl_pages joins capture_submissions by the value of task_id.</p>

| Table                                                                   | Role                                                                                                                                                  |
| ----------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`crawls`](#crawls)                                                     | One row per crawl — its policy, state and stop reason, and who started it                                                                             |
| [`crawl_schedules`](/capture-ledger/databases/crawl-schedules/)         | Scheduled crawls — the clock's table; a run is a `crawls` row                                                                                         |
| [`crawl_requests`](/capture-ledger/databases/crawl-requests/)           | Keys of requests that start a crawl (`Idempotency-Key`); the first answer per organization and key                                                    |
| [`crawl_levels`](/capture-ledger/databases/crawl-levels/)               | The levels of a crawl; the Windmill job id as the level key, for resending and for telling a second level report                                      |
| [`crawl_pages`](#crawl_pages)                                           | One row per URL a crawl touched (pending ones too)                                                                                                    |
| [`crawl_links`](/capture-ledger/databases/crawl-links/)                 | Every link found on a captured page, one row each, with what became of it (entered the next level, cut by the page or depth limit, dropped by a rule) |
| [`crawl_decisions`](#crawl_decisions)                                   | What a crawl's rules decided, per depth, rule and host name                                                                                           |
| [`capture_submissions`](/capture-ledger/databases/capture-submissions/) | The record of the capture submitted for each page                                                                                                     |

#### robots.txt

What reading robots.txt got each time a level started, and the exemptions that allow a capture anyway.

<figure data-docs-figure="db-robots"></figure>

<p class="sr-only">Figure: rows of crawl_robots hang from one crawls row, and rows of crawl_robots_lines from one of those. crawl_robots points at robots_txt_bodies by body_sha256. crawl_pages points at robots_exemptions by robots_exemption_id.</p>

| Table                                                                                            | Role                                                                                                                                                                                                                                                                    |
| ------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`crawl_robots`](/capture-ledger/databases/crawl-robots/)                                        | What reading robots.txt got, per level and host (`055`)                                                                                                                                                                                                                 |
| [`crawl_robots_lines`](/capture-ledger/databases/crawl-robots/#the-lines-that-disallowed)        | The lines that disallowed a page, with their text and group (`055`)                                                                                                                                                                                                     |
| [`robots_txt_bodies`](/capture-ledger/databases/crawl-robots/#the-body-of-robotstxt-as-captured) | The body of robots.txt as captured; the same body is one row (`056`)                                                                                                                                                                                                    |
| [`robots_exemptions`](/capture-ledger/databases/robots-exemptions/)                              | Exemptions from robots.txt, registered per host and path pattern by someone authzdesk lets edit the organization's exemptions, with a reason, an expiry and the User-Agent to announce (`046`). A crawl looks up the rows in effect each time it starts a level (`047`) |

#### Capture scripts

The capture scripts a crawl can name, and what is kept about the ones whose code was hidden.

<figure data-docs-figure="db-scripts"></figure>

<p class="sr-only">Figure: crawls points at versions of capture_scripts and at hidden_script_sources by values inside its capture_scripts column. hidden_script_disclosures hangs from crawls by the foreign key crawl_id. host_types is joined to no table.</p>

| Table                                                                                                     | Role                                                                                                     |
| --------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| [`capture_scripts`](#capture_scripts)                                                                     | The capture scripts a crawl can name                                                                     |
| [`host_types`](#host_types)                                                                               | The receptacle (`__bh`) types, shown to capture script readers                                           |
| [`hidden_script_sources`](/capture-ledger/databases/hidden-script-sources/)                               | The JavaScript placed in the page for capture scripts whose code was kept out of the archive (`052`)     |
| [`hidden_script_disclosures`](/capture-ledger/databases/hidden-script-sources/#the-record-of-disclosures) | The record of handing over that JavaScript and its random value: who did it, when, and which one (`053`) |

#### Changes since last time

What came of comparing the runs of a schedule. A diff can be rebuilt from the WACZ files; a row of `derivations` is something Claude made. The two are kept in separate tables.

<figure data-docs-figure="db-changes"></figure>

<p class="sr-only">Figure: crawl_changes points at crawls by crawl_id and at derivations by derivation_id. page_changes points at crawls by crawl_id and at archives by archive_id. derivations points at archives by archive_id.</p>

| Table                             | Role                                                                                                                                                 |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`crawl_changes`](#crawl_changes) | The state of each scheduled run (comparing, unchanged, diffed, summarized, waiting for the budget, failed), made and moved by the worker             |
| [`page_changes`](#page_changes)   | One page's diff, only what two WACZ files can rebuild                                                                                                |
| [`derivations`](#derivations)     | The derived layer — what Claude made (the fixer's proposals, the summaries of changes since last time), kept with its model, prompt version and cost |

Besides these there are Kysely's two bookkeeping tables, `kysely_migration` and `kysely_migration_lock` ([below](#the-tables-kysely-creates)).

### OpenFGA's database

The tables OpenFGA creates for itself. No foreign key joins them; the value of `store` partitions them all.

<figure data-docs-figure="db-openfga"></figure>

<p class="sr-only">Figure: authorization_model, tuple, changelog and assertion join a store row by the value of their store column, with no foreign key. goose_db_version is joined to no table.</p>

| Table                                         | Role                                       |
| --------------------------------------------- | ------------------------------------------ |
| [`tuple`](/capture-ledger/databases/tuple/)   | The relationships themselves               |
| [`authorization_model`](#authorization_model) | The model — one row per version, immutable |
| [`changelog`](#changelog)                     | History of writes                          |
| [`store`](#store)                             | Namespaces; deletion is soft               |
| [`assertion`](#assertion)                     | Unused                                     |
| [`goose_db_version`](#goose_db_version)       | OpenFGA's own schema migrations            |

## The who-started-it columns of crawls

Four columns say who started a crawl and from where. Only `requested_by` is used for authorization;
the other three (`044`) are copies that let the capture-workbench list show a readable "started by".

| Column                   | What it holds                                                                                                                                                                                                                                       |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `requested_by`           | The subject that started it. Under JWT, the token's `sub` (a person's ID from the IdP, or a machine's app client ID). For a scheduled run, the subject who created the schedule. Grants and the `owner` tuple use this value                        |
| `requested_by_name`      | A readable name at the time it started: the token's `username` for a person, the app client's name for a machine. NULL when unknown                                                                                                                 |
| `requested_client`       | Which app client it came from: the name written as `name=ID` in `CAPTURE_LEDGER_OIDC_CLIENT_IDS` (locally `workbench`, `cli`, `windmill`). NULL for a client with no name and for scheduled runs                                                    |
| `requested_session_name` | A session name the caller **declared** in the `X-Capture-ledger-Session-Name` header (an AI member's session name, for example; renamed to this in `050`). **It is not verified** — anyone can write any name — so the screen labels it as declared |

All three are copied onto the row when the crawl starts and are never looked up again by ID. App client IDs
change when a client is made again (the local IdP made new ones every time the stack was recreated, until
CAPTURE-618 moved it to the shared IdP), so a lookup would lose the names of older rows.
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

These tables are explained only here. The ones of Kysely and OpenFGA, at the end, are
**created by tooling and used by tooling**; capture-ledger rarely has to think about them.

### archive_pages

One line of an archive's page list (`pages/pages.jsonl` inside the WACZ) is one row. The primary key is
`archive_id` and the order of the line (`ordinal`). The list is read once, for the crawl's replay bundle, and a
version's `pages.json` is built from this table (`027`).

`text_sha256` is the digest of the page's text and `text_chars` its length (`035`). When the digest is the same as last
time, "unchanged" can be said without opening the WACZ. The text itself is not kept.

### archive_screenshots

Where an archive's stage screenshots (WARC resource records inside the BrowserHive WACZ) are. There is one row per
stage (`stage`), in exactly one of these shapes (a CHECK in `041`).

| Shape                            | Columns                                               | Meaning                                                      |
| -------------------------------- | ----------------------------------------------------- | ------------------------------------------------------------ |
| The place                        | `wacz_offset` / `wacz_length` / `bytes` / `record_id` | The position inside the WACZ; the picture is read from there |
| The reason it was left out       | `skipped`                                             | Why BrowserHive kept no picture of that stage                |
| The reason it could not be found | `problem`                                             | Why the place could not be found                             |

Rows are written when the WACZ is inspected, and the picture itself is not copied. `archives.screenshots_recorded_at`
tells an archive not inspected yet from one with no pictures.

### archive_fidelity_checks

The work and the result of [checking replays](/capture-ledger/archive-ledger/#checking-replays) (`058`). There is one row
per archive and version of the check: the viewer's tag (`viewer`) and the version of the rules that judge (`judge`). When
either goes up, archives are checked again into new rows, and the old rows stay.

| `state`    | Meaning                                                                                             |
| ---------- | --------------------------------------------------------------------------------------------------- |
| `checking` | Being checked. Past `lease_until`, the next round counts it as failed once and puts it back         |
| `retry`    | Failed or put back; taken again at `next_attempt_at`. `error` says why                              |
| `done`     | Judged: `verdict` is `same`, `differs` or `undetermined`, and `reason` says why unless it is `same` |
| `failed`   | Could not be judged; `error` says why. `pnpm run fidelity:retry` puts it back                       |

An archive with no row has not been taken yet. `attempt_id` changes every time a row is taken, and every write is
addressed to the current one, so an answer that arrives late cannot overwrite a newer attempt.

A page that comes out as `differs` is replayed once more, and is `differs` only when both replays are. A replay that ran
late does not count and is done over, up to four replays in all; if those do not settle it, the row is `undetermined`
with the reason `replay-late`. `details.attempts` keeps the result of each replay.

The picture taken at capture time is not copied: `capture_offset` / `capture_length` say where it is inside the WACZ. The
replayed picture and the picture of the differences are objects in the archive's bucket (`replay_key` / `diff_key`).

### crawls

One row per crawl. It has many columns, so here are the main ones, by what they are for.

| For                        | Main columns                                        | What they say                                                                                                                                   |
| -------------------------- | --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Who started it             | `requested_by` and three more                       | [Section below](#the-who-started-it-columns-of-crawls)                                                                                          |
| What to capture, and how   | `seeds` / `rules` / `capture_scripts` / `variables` | Decided when the crawl starts and never changed. Rules are read from the top, and the first one that matches decides                            |
| Where it stands            | `state` / `stop_reason`                             | `state` is running, succeeded or failed. `stop_reason` says why it stopped: no more links to follow, the depth or page limit reached, and so on |
| Which run of a schedule    | `schedule_id` / `scheduled_for`                     | Both NULL for a crawl started by hand; only `scheduled_for` is NULL when a schedule is run "now"                                                |
| What it is compared by     | `recipe_sha256`                                     | The digest of how it captures. Only runs of the same schedule with the same value are compared                                                  |
| Exemptions from robots.txt | `exemption_eligibility`                             | Whether it may use exemptions ([`robots_exemptions`](/capture-ledger/databases/robots-exemptions/#the-columns-on-the-crawl-side))               |
| The replay bundle          | `replay_bundle_rev` and more                        | [Section below](#the-replay-bundle-columns-of-crawls)                                                                                           |
| The failure sentence       | `error` / `error_key` / `error_params`              | [Section below](#the-failure-sentence-columns-of-crawls)                                                                                        |

For a secret, the row keeps only the path that was used and when it was last edited, never the value.

### crawl_pages

One row per URL a crawl touched (`008`). URLs not captured yet are here too, as `pending`.

- **It is also the dedup index.** The unique key on `crawl_id` and `url_hash` is the only thing that keeps one URL from being captured twice.
- **`discovered_from`** points at the row of the page the URL was found on: a branch of the crawl's tree.
- **`submitted_at` / `finished_at`** are the evidence that the crawl did not press the site too hard.
- **`log_counts`** holds the capture log's counts (`025`).
- **`robots_exemption_id`** is the exemption that exempted the page from robots.txt (`047`), and **`robots_line`** the number of the robots.txt line that disallowed it (`055`).

### crawl_decisions

What the crawl's rules decided about links, counted in one row per depth, rule and host name (`023`). `rule` 0 is a link no
rule matched. `links` counts distinct URLs, and `samples` keeps a few of them. When a level is reported again, its rows
are replaced.

### capture_scripts

The capture scripts a crawl can name (`017`). The primary key is `id` and `version`: every edit adds a version, and the
earlier ones are never overwritten. A crawl's row keeps a copy of the versions it started with in
`crawls.capture_scripts`, so a version added later changes nothing about a crawl that already ran. The database computes
`sha256` itself.

### host_types

A copy of the receptacle (`__bh`) types (`020`), there so that a reader of a capture script's source can see what
`globalThis.__bh` is in the same place. A version is added only when the content changes, and the newest one is shown.

### crawl_changes

The state of each scheduled run's comparison with last time (`036`). One row per run, made and moved by the worker.

| `state`       | Meaning                                                                         |
| ------------- | ------------------------------------------------------------------------------- |
| `comparing`   | Being compared                                                                  |
| `no_previous` | No earlier run of the same schedule with the same way of capturing              |
| `unchanged`   | No page differs. Claude is not called                                           |
| `diffed`      | The diffs are in `page_changes`. It ends here when summaries are not configured |
| `summarizing` | Waiting for Claude's answer                                                     |
| `summarized`  | The summary is in `derivations`                                                 |
| `budget_wait` | Waiting, because the organization's monthly cap was reached                     |
| `failed`      | Claude gave no answer three times in a row, or refused                          |

`significance` and `headline` are copies of the summary, for lists. The `derivations` row is the authoritative one.

### page_changes

Changes since last time: one page's diff (`035`). The primary key is `crawl_id` and `url`. It holds only what two WACZ
files can rebuild; Claude's summaries are not in it.

### derivations

The derived layer (`026`). What Claude made (the fixer's proposals and the summaries of changes since last time) is kept
apart from the evidence, with its model, prompt version and cost (`usd`). Attempts that did not pass are kept too, because
a call to Claude costs money whatever the answer. An organization's monthly cap is counted by adding up `usd` here.

`crawl_id` is deliberately not a foreign key, so that a row still reads as a record of cost when the crawl is gone.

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
