---
title: Development environment
description: Prerequisites, daily commands, running without Compose, and troubleshooting.
---

## Prerequisites

- **Node.js 26** (the version in `.nvmrc`). `nvm use` if you have nvm.
- **pnpm 11** — the version pinned by `packageManager`. Node 25 stopped shipping corepack, so `npm i -g corepack` first, then `corepack enable` installs it.
- **[Apple Container](https://github.com/apple/container)** and
  **container-compose** (both via Homebrew) — required for the stack, not for
  host-only development. macOS only.
- **`curl`** and **`git`** on PATH.
- A **Postgres** at `DATABASE_URL`. The Compose stack brings one up.
- For an end-to-end capture, a **BrowserHive** and the Windmill flow that drives
  it. capture-ledger no longer holds a BrowserHive address — it dispatches to
  `CAPTURE_LEDGER_CRAWL_WEBHOOK_URL` instead, and the flow lives in
  [capture-scheduler](https://github.com/uraitakahito/capture-scheduler). The stack still builds
  BrowserHive because the flow needs one; see
  [Upgrading BrowserHive](/capture-ledger/upgrading-browserhive/) for the pinned version.

## First-time setup

```sh
git clone https://github.com/<you>/capture-ledger.git
cd capture-ledger
nvm use
pnpm install
sudo container system dns create capture-ledger   # once per machine
git submodule update --init --recursive           # upstream sources into .upstream/
cp -n .env.example .env                           # the settings template, verbatim
pnpm run check       # every check to run before pushing (the list is package.json's check)
```

Start the stack with `pnpm run stack:up`, never with `container-compose`
directly: before starting anything it checks whether the shared store is up, the toolchain, the
`capture-ledger` DNS domain and the `.upstream/` submodules that every build
context points at, and stops, naming whatever is missing. When you name only services that do
not use the store (`pnpm run stack:up postgres`, say), it does not look at the store (it prints
`store: 見ていない`). Whether a service uses the store is read from `docker-compose.yml`; any flag or
service name it does not know makes it look.

The artifact store (SeaweedFS) is not part of this stack. It is one store shared by the
[Web Capture](https://uraitakahito.github.io/capture-ledger/#web-capture) repos (`seaweedfs.crawler-storage`), started from the submodule:

```sh
sudo container system dns create crawler-storage   # once per machine
sh .upstream/seaweedfs/scripts/stack.sh up
```

Emptying it, looking inside, and recreating it are documented in one place,
[seaweedfs's Operations page](https://uraitakahito.github.io/seaweedfs/operations/)
(`pnpm run store:wipe` empties this repo's bucket).

### Environment variables

The code reads them through three different mechanisms:
`required()`/`optional()` in `src/config/`, commander's `.env()` (so they also
show up in `--help`), and plain `process.env[…]` — the last of which reaches
into `scripts/` too. `pnpm run check-env` counts them; the mandatory ones are
`REQUIRED_ENV` in `src/config/env.ts`.

`.env.example` is the single list, and `.env` is a verbatim copy of it
(`cp -n .env.example .env`); nothing generates `.env`, because a second list
drifts from the first. The two OpenFGA ids do not exist until something has run,
so the template carries only their names — `pnpm run fga:deploy` writes them into
`.env.local`; see [Archive ledger](/capture-ledger/archive-ledger/#setup).

`src/tools/check-env.ts` (part of `pnpm run check`, and a step of its own in CI)
compares the names the code reads against the names `.env.example` declares, in
both directions. A stale template is worse than no template: it gets trusted,
so when something is missing there is nothing left to suspect.

### Two settings files

Every runnable script hands node `.env` and then `.env.local` (two
`--env-file-if-exists` flags). **The later one wins**, so a name present in both
takes its value from `.env.local`.

| File         | Owner     | What is in it                                                 |
| ------------ | --------- | ------------------------------------------------------------- |
| `.env`       | you       | a copy of `.env.example`. **The only one you edit by hand**   |
| `.env.local` | the tools | values that only exist once something has run; git ignores it |

The tools that write it are `pnpm run fga:deploy` (the OpenFGA store and model ids),
`pnpm run connect` (the lines capture-scheduler hands over — quickstart §7),
`pnpm run idp:bootstrap` (the issuer and client IDs of the local IdP, identity provider — quickstart §7),
`pnpm run search:connect` (the OpenSearch URL, once OpenSearch answers — quickstart §3) and
`pnpm run fidelity:up` (the four settings for checking replays — the step `fidelity` below).
They are split because they have different owners: when a tool reorders or drops
a line a person wrote, nobody can tell afterwards what happened.

**The first line of the API's startup log says which one is winning:**

```text
config: .env (16 names), .env.local (6 names) — .env.local wins for CAPTURE_LEDGER_FGA_STORE_ID, … (a value set in the shell beats the files)
```

When "I edited `.env` and nothing changed", look for the name on that line: if it
is there, `.env.local` is winning. When you suspect a stale `.env.local`, the
fastest fix is to **regenerate it** — `fga:deploy`, `connect` and `search:connect` are all
safe to repeat.

The line prints **names only, never values**: tokens are among them, and the
explanation of where a value came from does not need the value. A value set in
the shell beats both files.

### An empty value is not the same as no value

`FOO=` in a `.env` file sets `FOO` to the empty string; omitting the line leaves
it unset. Those are different states, and POSIX gives them different syntax —
`${FOO:-default}` falls back on either, `${FOO-default}` only on unset.

This repo picks the first meaning everywhere: **empty means absent**. Read env
through `optional()` (or `need()`), never through `process.env[…] ?? default`,
which is the second meaning and would keep the empty string.

Because a variable that is _set to empty_ is almost always a typo rather than an
intent, the startup guard in `src/config/env.ts` **refuses to run** and names it,
rather than quietly falling back. That is worth doing: an empty value used to be
strictly worse than a missing one — `DATABASE_URL=` passed commander's mandatory
check, the API started, `/healthz` answered 200, and the first query failed with
a SASL error that never mentioned `DATABASE_URL`.

So `.env.example` has only three kinds of line:

```sh
NAME=value     # pass a value
#NAME=value    # show the default; uncomment and edit to use it
#NAME=         # no value until something has run (a tool writes it to .env.local)
```

A bare `NAME=` is allowed **only for the required variables** (`REQUIRED_ENV`), whose
emptiness is reported as "missing" by `collectEnv`. `src/tools/check-env.ts` enforces
that rule too.

## Daily commands

| Command                                   | What it does                                                                                                                                                                             |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm run dev:up`                         | The startup steps, in order. `--dry-run` lists them; `--from <step>` resumes.                                                                                                            |
| `pnpm run dev:status`                     | What is up right now. **Changes nothing.**                                                                                                                                               |
| `pnpm run dev:down`                       | What runs on the host, then the containers of both repos (OpenSearch included) and of capture-fidelity. Never the shared store.                                                          |
| `pnpm run api`                            | Build, then run the API (`tsc` then `node dist/api/server.js`).                                                                                                                          |
| `pnpm run build`                          | Emit JS/d.ts to `dist/` via `tsconfig.build.json`. Clears the old output first, except `dist/tools/`.                                                                                    |
| `pnpm run typecheck`                      | `tsc --noEmit`, including tests and `*.config.ts`.                                                                                                                                       |
| `pnpm run lint` / `lint:fix`              | ESLint flat config (typescript-eslint recommendedTypeChecked).                                                                                                                           |
| `pnpm run format` / `format:check`        | Prettier. `.prettierignore` skips `dist/` and `src/rpc/generated/`.                                                                                                                      |
| `pnpm test` / `test:watch`                | Vitest unit tests under `test/`.                                                                                                                                                         |
| `pnpm run audit`                          | Known vulnerabilities in `pnpm-lock.yaml`. CI also runs it daily.                                                                                                                        |
| `pnpm run check`                          | Every check to run before pushing. The list and order are package.json's `check` (CI's check job runs the rest; the checks other jobs own are listed in `src/tools/check-ci-parity.ts`). |
| `pnpm run db:migrate` / `db:migrate:down` | Kysely migrations against `DATABASE_URL`.                                                                                                                                                |
| `pnpm run capture-scripts`                | Import, add, list, show, disable or remove the in-page capture scripts (`capture_scripts`), and show the receptacle types (`host_types`). Writes to the database directly.               |
| `pnpm run openapi:generate`               | Re-copy BrowserHive's `openapi.json` from the pinned submodule and regenerate its types (openapi-typescript).                                                                            |
| `pnpm run openapi:check`                  | Regenerate the types, then `git diff --exit-code` (CI drift gate).                                                                                                                       |
| `pnpm run openapi:sync`                   | Re-copy the `openapi.json` from the pinned submodule only.                                                                                                                               |
| `pnpm run site:dev` / `site:build`        | This documentation site.                                                                                                                                                                 |
| `pnpm run site:check`                     | Build the site and verify its references.                                                                                                                                                |
| `pnpm run docs:shots`                     | Retake the screenshots the docs embed (no stack needed).                                                                                                                                 |
| `pnpm run docs:figures`                   | Redraw the figures on the docs pages (needs Archify, no stack).                                                                                                                          |

### What runs on the host, not in the stack

**`pnpm run api` (7070),
[wacz-validator](https://github.com/uraitakahito/wacz-validator)'s daemon (7180),
[capture-workbench](https://github.com/uraitakahito/capture-workbench)'s `pnpm run dev` (7080) and
[capture-deck](https://github.com/uraitakahito/capture-deck)'s server (7090) are host
processes**, not containers.

The validator daemon is given **no store credentials**: all it reads are URLs the ledger
signed, so it needs none — and handing it some would undo the point of choosing that route.
Its default port is `0` (whatever the OS picks), so it is pinned with `--port 7180`; without
that the two tools below could not find it, since both look an owner up by port.

The daemon **does not rebuild itself**. Releasing wacz-validator leaves 7180 running the build
it was started from (on 2026-09-26 it was still v0.28.1 after two days, and none of the rules
from v0.29.0 or v0.30.0, both released in the meantime, had reached the workbench).
`pnpm run dev:status` compares the running build — the commit `/healthz` names — with the HEAD
of the wacz-validator checkout. When they differ, it says whether the checkout has moved on past
the running build (an old build) or not (a different one), and prints the line that restarts it.

The workbench is on **7080 rather than 7000** because macOS's ControlCenter (AirPlay Receiver)
holds `*:7000` (measured). Binding `127.0.0.1:7000` still succeeds, which is what makes it
easy to miss — but the tools below, which look up an owner by port, would then say "something
else holds it" on every run.

Which means **`container-compose down` does not stop them**. That is what caused
`EADDRINUSE: address already in use 127.0.0.1:9099` on 2026-09-20: the development issuer, which
ran on the host back then, had been started the day before in another terminal and was still
holding the port. It shows up as "I took the stack down and the port is still busy".

```sh
pnpm run dev:status   # pid, start time, port; for the validator, the build it runs. Changes nothing
pnpm run dev:down     # what runs on the host, then the containers (both repos and capture-fidelity)
```

`dev:down` first checks whether **whoever holds the port is ours**: the command line has to be
running this repo's entry, and the process's cwd has to be this repo's root. Anything else it
**names instead of stopping** — pids get recycled, so a pid looked up from a port must never be
killed on sight.

`dev:up` also passes the workbench where to keep its sessions, `WORKBENCH_SESSION_FILE`
(`.dev/workbench-sessions.env`). The workbench writes its sessions there and reads them back when it
starts, so **restarting 7080 does not sign you out** (CAPTURE-604; only with a loopback issuer, and
not after the pool was made again — then it sends you to sign in). The file holds cookie values and
tokens. **Do not open it** (treat it like `.dev/idp.env`). `dev:down` leaves it in place.

The step `fidelity` starts what [checks replays](/capture-ledger/archive-ledger/#checking-replays): the
service and a Chromium of its own, from the submodule `.upstream/capture-fidelity`. It builds the
image once per version, then writes the four `CAPTURE_LEDGER_FIDELITY_*` settings to `.env.local`,
which is why it runs before `api`. The token is made once and never printed. Only archives captured
after the first run are checked: that time is `CAPTURE_LEDGER_FIDELITY_SINCE`, and later runs keep it
(deleting `.env.local` starts it again from now). When the pinned version is already running, with the same Chromium version that captures use, the step
does not restart it, so it does not cut a check in progress. (With a different Chromium version nothing
can be judged, so raising BrowserHive's Chromium restarts it.) There is one stack per machine, while the token lives
in each checkout's `.env.local`: `dev:up` from another worktree restarts the stack with that worktree's token, and
the API of the first one is refused until its own `dev:up` runs again (`dev:status` says so). By itself it is `pnpm run fidelity:up`.
`dev:down` stops both containers, and `dev:status` says which version runs. To stop checking for now, run
`scripts/stack.sh down` in the submodule, delete the four lines from `.env.local` and restart the API;
captures work the same without it. That lasts until the next `dev:up` that reaches this step: it starts the two again, with
a new token and a new `CAPTURE_LEDGER_FIDELITY_SINCE`, so what was captured in between is not checked.

capture-deck (a second screen, with a Rust server) is started by `dev:up` **only when its built
binary is there**. `dev:up` does not run a Rust build (a release build keeps the CPU busy for a long
time). Without `../capture-deck/target/release/capture-deck-server`, the step `deck` prints the one
line that builds it and is skipped. With it, `dev:up` passes the IdP issuer and the ID of the app
client `deck`, starts the server and waits for `/healthz`. `dev:up` also passes capture-deck where to
keep its sessions, `DECK_SESSION_FILE` (`.dev/deck-sessions.env`). capture-deck writes its sessions
there and reads them back when it starts, so **restarting 7090 does not sign you out** (not after the
pool was made again — then it sends you to sign in; an older binary that does not know the variable
keeps its sessions in memory only and signs you out on restart). This file holds cookie values and
tokens too. **Do not open it**. `dev:down` leaves it in place.

## Working against the stack

```sh
pnpm run stack:up
# GET /status (BrowserHive's HTTP API) is the readiness probe.
# browserhive-2 is the same on localhost:50052.
until curl -fsS http://localhost:50051/status >/dev/null 2>&1; do sleep 1; done
```

You run capture-ledger's commands from this repo's terminal. capture-ledger runs on the
host and reaches the containerised stack through the ports the stack publishes on
`127.0.0.1`. The connection string comes with the template, so the copied `.env`
already has it:

```sh
DATABASE_URL=postgres://capture_ledger:capture_ledger@127.0.0.1:5432/capture_ledger
```

:::danger[Do not use the container name from the host]
The platform DNS does resolve `<service>.capture-ledger` from the host — but **resolving is
not reaching**. macOS 26 stops binaries that Apple did not sign (that includes `node`) from
opening TCP connections to the container subnet, so the name resolves and the connection
then fails with `EHOSTUNREACH`. `/usr/bin/curl` **is** signed by Apple and gets through,
which makes this easy to misdiagnose: the same URL answers for `curl` and fails for `node`.
There is no switch for this in System Settings — `node` is not even listed.

Code that runs **inside** a container (BrowserHive, for one) keeps using the names;
container-to-container traffic is not affected.
:::

There is no BrowserHive address here any more. The two HTTP endpoints the stack
publishes, `localhost:50051` and `localhost:50052` — one BrowserHive per Chromium —
are for curl and for the flow, not for capture-ledger.

capture-ledger does call **ts-compile-service**, which is not in this stack: capture-scheduler's compose
runs it and publishes it on `127.0.0.1:28080` (from capture-scheduler v0.28.0). capture-scheduler's
`windmill:bootstrap` hands the address over with the other lines (from capture-scheduler v0.30.0), and
`pnpm run connect` — a step of `dev:up` — writes `CAPTURE_LEDGER_TS_COMPILE_URL=http://127.0.0.1:28080` into
`.env.local`, which serves `GET /api/crawls/:id/diagnostics`. Write it yourself only when you start the API
without `dev:up`. capture-scheduler's `pnpm run doctor` checks the port (`host→ts-compile`).

Asking Claude for fixes (`POST /api/crawls/:id/inline/:name/fix`) also needs an Anthropic Console API key
in `CAPTURE_LEDGER_ANTHROPIC_API_KEY`. Put it in `.env` only and never commit it; the SDK's own
`ANTHROPIC_API_KEY` is not read. With the key but without the ts-compile address the API refuses to start,
so start it through `dev:up` (or write the address too).

[Exemptions from robots.txt](/capture-ledger/archive-ledger/#who-may-register) ask **authzdesk** (a separate repository;
in dev it runs on the host at `127.0.0.1:8805`) who may view and edit them. Write its address in
`CAPTURE_LEDGER_AUTHZDESK_URL` and the app key of `webcapture` (authzdesk's `key issue webcapture`) in
`CAPTURE_LEDGER_AUTHZDESK_KEY` — the key in `.env` only, never committed. Without either the API still starts, and
the exemption routes answer 503 (`authzUnconfigured`). `pnpm run fix:eval` measures the fixer on a fixed set of broken samples
against the real ts-compile-service and Claude — **it spends money** (it prints the cost of each sample
and the total) and CI never runs it. `pnpm run change:eval` measures the summaries of changes since last
time on sample diffs (made-up text and a few lines of the Prime Minister's Office top page) — two Claude
calls, also paid, also not in CI.

The `pnpm run` scripts read that `.env` themselves
(`node --env-file-if-exists=.env`) — no shell `export` needed. **Variables
already in the environment win**, so `DATABASE_URL=... pnpm run db:migrate`
points one run at a different database. Invoking `node dist/...` directly does
not load it; pass what you need yourself there.

Postgres is also published on `127.0.0.1:5432`, so `localhost` works too.

Coming from Docker Compose, the everyday commands map like this:

| Docker Compose                      | In this stack                                 |
| ----------------------------------- | --------------------------------------------- |
| `docker compose up -d --build`      | `pnpm run stack:up`                           |
| `docker compose down`               | `pnpm run stack:down`                         |
| `docker compose ps`                 | `container ls`                                |
| `docker compose logs browserhive-1` | `container logs browserhive-1.capture-ledger` |
| `docker compose exec <svc> sh`      | `container exec -it <svc>.capture-ledger sh`  |
| `docker compose run --rm <svc> …`   | `container run --rm <image> …`                |

Starting and stopping are the two that are not `container-compose`, because `scripts/stack.sh`
passes three things along: the signing profile and its env file as a pair, the submodule versions
(an image built without them is one BrowserHive refuses to start), and the checks it runs first.

Both Chromiums are **headless**. To watch one render, open
`chrome://inspect` in a local Chrome, add `localhost:9222` and `localhost:9223`
under _Configure…_, and inspect the target.

## The production image

`Dockerfile` builds the image of the API. CI builds it on every change and starts it once: given only
`DATABASE_URL`, it has to stop at the message that names the missing variables, which shows the image
boots into the application.

The image listens on every interface (`ENV CAPTURE_LEDGER_API_HOST=0.0.0.0`): inside a container,
`127.0.0.1` is the container's own loopback, and a published port never reaches it. Who can reach the
API is decided by the publish instead — `-p 127.0.0.1:7070:7070` keeps it on the host's loopback. The startup log
still warns that the API accepts any address, because inside the container it cannot see the publish; to narrow it
from inside as well, set `CAPTURE_LEDGER_API_ALLOW_FROM` to the container network.

`dev:up` does not use this image, because it runs the API on the host. The path a capture takes is
proved by `pnpm run dev:up` and capture-scheduler's `pnpm run smoke` and `pnpm run test:e2e`.

## Working against an external Postgres

```sh
DATABASE_URL=postgres://user:pass@db.host:5432/capture_ledger \
  pnpm run db:migrate

DATABASE_URL=postgres://user:pass@db.host:5432/capture_ledger \
CAPTURE_LEDGER_CRAWL_WEBHOOK_URL=https://windmill.example/api/w/…/jobs/run/f/f/waggle/crawl_level \
CAPTURE_LEDGER_CRAWL_WEBHOOK_TOKEN=… \
  pnpm run api
```

The `…` in the webhook URL is the Windmill workspace id (`crawler` in the
bundled setup). The tail, `f/waggle/crawl_level`, is the path of the flow, and
capture-scheduler is what decides it. **A wrong name does not stop the API from
starting, and `POST /api/crawls` still answers `202`.** It only shows afterwards:
the crawl ends as `failed`, and the API log carries
`crawl webhook → 404 Not found: flow not found`.

For Postgres TLS, encode the parameters in `DATABASE_URL` (e.g.
`?sslmode=require`).

**BrowserHive's TLS is not configured here any more.** The flow holds that
channel, so its CA lives on the Windmill side — the variable
`u/admin/browserhive_tls_ca`, where an empty string means plaintext.

## Migrations

Migration files live under `src/db/migrations/<NNN>-<description>.ts` and export
`up(db)` / `down(db)`. The runner is a thin wrapper around Kysely's `Migrator`
with `FileMigrationProvider`; applied IDs are tracked in the `kysely_migration`
table (`kysely_migration_lock` guards concurrent runs), so re-running
`pnpm run db:migrate` is a no-op once current.

```sh
pnpm run db:migrate       # apply
pnpm run db:migrate:down  # revert the last one
```

To add one:

1. Take the next ordinal after the last file in the folder, e.g. `<NNN>-add-priority.ts`.
2. Implement `up` and `down` with the schema builder, or ``sql`…`.execute(db)``
   for what it does not cover — extensions, generated columns, `CHECK`
   expressions referencing other columns.
3. Round-trip locally: `pnpm run db:migrate && pnpm run db:migrate:down && pnpm run db:migrate`.
   CI runs the same round trip.
4. Commit the migration and the code that depends on it together.

An old migration stays even when what it made is gone: on a database that has applied it, deleting
the file stops Kysely with `corrupted migrations`. To remove a table, add a migration that drops it.

`042` adds a stored generated column to `archives`, so Postgres rewrites the table (on a database with many rows that takes time, and the table cannot be written to meanwhile).

`043` changes `crawl_pages.task_id` from text to uuid, so Postgres rewrites `crawl_pages` and rebuilds its indexes; the table cannot be read or written meanwhile. It waits at most 5 seconds for the lock and otherwise fails without changing anything (run it again once the long query has finished). It needs PostgreSQL 16 or later (it uses `pg_input_is_valid`; compose and CI run 17). If any `task_id` is not uuid-shaped it stops without changing anything and names the rows; empty strings become NULL. **Apply it together with the code of the same release** — the code before it joins `uuid::text = text`, the code after it `uuid = uuid`, and each fails against the other column type with `operator does not exist`. Roll back the same way: `db:migrate:down` while still on the release that added it, then the older code.

## Setting up an identity locally

There is one entry point for identity — the API — and it **denies everyone by
default.**

| Path                 | Default | Dev header                      | JWT                          |
| -------------------- | ------- | ------------------------------- | ---------------------------- |
| API (`/api`, picker) | deny    | `CAPTURE_LEDGER_DEV_IDENTITY=1` | `CAPTURE_LEDGER_OIDC_ISSUER` |

There used to be a second row for the CLI, reading `CAPTURE_LEDGER_DEV_SUBJECT` and
`CAPTURE_LEDGER_OIDC_TOKEN` from the environment. Both went with it, and are no longer
declared in `.env.example` — **claiming a subject is the caller's job now.**

**The JWT path wins over the dev header.** When both are set, an environment must not
fall back to the weaker one, where anyone who reaches the port can be anyone. The picker
changes its fields to match whichever one the API started with — two name fields under the dev
header, a token field under JWT ([Browsing archives](/capture-ledger/picker/)).

### The dev IdP (Floci)

Setting `CAPTURE_LEDGER_OIDC_ISSUER` makes the API run **the same verification code
production will run** — signature, `iss`, expiry and the JWKS (JSON Web Key Set, the issuer's
public keys at `<iss>/.well-known/jwks.json`) fetch, then two checks of its own: `token_use` must
be `access` (ID tokens are refused), and `client_id` must be one of
`CAPTURE_LEDGER_OIDC_CLIENT_IDS`. There is no `aud` check: Cognito's access tokens carry no `aud`,
and M2M (machine-to-machine, client credentials) tokens cannot have one. With the issuer set and
the client IDs empty, the API refuses to start.

Each item in the list is `name=ID` or a bare `ID`, separated by commas. With a name, crawls that come
from that app client keep the name on their row
([Recording who started it, and from where](/capture-ledger/archive-ledger/#recording-who-started-it-and-from-where)).
Tokens carry no app client name, so this setting is the only place a name can live. A bare ID still
works; it just leaves no name. A name takes lowercase letters, digits and `-`, starts with a letter
or digit, and is at most 32 characters (`ai`, `windmill`; not `AI` or `ai_cli`). A malformed item (a
name that breaks the rule, an empty ID, two `=`, or one ID under two names) stops the API from starting.

The production IdP is Amazon Cognito. Locally,
[Floci](https://github.com/floci-io/floci), a Cognito emulator, stands in for it: the **shared IdP**
`idp.box`, published on `127.0.0.1:8814` (`http://idp.box:4566` from containers). It is not part of this
stack: the shared environment keeps it, with its pool on disk, for every product that signs people in
(capture-ledger, authzdesk, glossary-server), and the common DevOps runs it
([The shared IdP](/capture-ledger/shared-idp/)). `pnpm run dev:up` adds this repository's app clients to it in its
`idp` and `grant` steps; by hand it is:

```bash
pnpm run idp:bootstrap                 # this repo's resource server and app clients; writes .env.local
pnpm run idp:grant                     # submitter on acme for the windmill client and your user
pnpm run api                           # restart it: it reads .env.local once, at startup
TOKEN=$(pnpm run --silent idp:token)   # a person. An AI agent uses pnpm run crawl (see the caution below)
curl -H "authorization: Bearer $TOKEN" http://127.0.0.1:7070/api/crawls
```

:::caution[An AI agent starts crawls with its own app client]
With no flags, `idp:token` gets a token for the human user. An AI agent (a tool such as Claude Code) uses
`pnpm run crawl start <URL>`, the CLI that starts crawls with the AI agent's app client `ai`.
The reason and the steps are in [the quickstart, "Start one"](/capture-ledger/quickstart/#start-one).
:::

`idp:bootstrap` adds **only this repository's things** to the shared pool `shared-dev`: the resource server
`capture-ledger` with the scopes `crawl` and `crawl.start`, and these app clients (their names in the pool start with
`capture-ledger-`, such as `capture-ledger-workbench`, so they are not mistaken for another product's clients). It does not
create the pool, the group `acme` (the group's name is the organization's name) or your user named after `$(whoami)`; the
common DevOps does, and `idp:bootstrap` stops with a line to ask them if one is missing.

| App client  | Kind   | Used by                                                                                                                                                                                                                                 |
| ----------- | ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `workbench` | public | capture-workbench: authorization code with PKCE (Proof Key for Code Exchange), callback `http://127.0.0.1:7080/callback`, sign-out URL `http://127.0.0.1:7080/login`                                                                    |
| `deck`      | public | capture-deck: the same shape as `workbench`, callback `http://127.0.0.1:7090/callback`, sign-out URL `http://127.0.0.1:7090/login`. It is a separate client so that the client name kept on a crawl's row tells which screen started it |
| `cli`       | public | `pnpm run idp:token` (password flow) — the token you paste into the picker or `curl`                                                                                                                                                    |
| `windmill`  | secret | The crawl flow in capture-scheduler (client credentials). Scope `crawl` (every route)                                                                                                                                                   |
| `ai`        | secret | The tool an AI agent uses to start crawls (client credentials). Scope `crawl.start` only (start and read); 10-minute tokens                                                                                                             |

It writes `CAPTURE_LEDGER_OIDC_ISSUER` (`http://127.0.0.1:8814/<poolId>`) and
`CAPTURE_LEDGER_OIDC_CLIENT_IDS` to `.env.local` — **do not write them by hand**; the pool ID is
part of `iss` — and a handoff file, `.dev/idp.env` (the client IDs, the windmill secret, your
user's name and `sub`; not your password), which capture-scheduler's `windmill:capture-ledger-token` reads, plus
the AI agent's handoff file, `.dev/idp-ai.env` (only the `ai` client's ID and secret).
Running it again reuses what is already there.

The token does not belong in `.env` — the API is what reads it, and the caller
is what puts it in the `Authorization` header.

**Subjects are `sub` values, not names.** A person's `sub` is an ID Floci generates (Cognito does
the same); a machine's `sub` is its app client ID. OpenFGA grants and the `owner` tuple use that
value, which is why `idp:grant` reads the handoff file (and asks Floci) instead of granting a name.
`idp:token` prints the user, `sub` and groups on stderr. It reads your password from the file the common DevOps
keeps, `~/.config/idp/<user>.password` (`CAPTURE_LEDGER_IDP_PASSWORD_FILE` points elsewhere). `pnpm run --silent idp:token --user NAME --org GROUP`
gets a token for one of the test users `capture-scheduler-e2e` and `capture-scheduler-exemptions-check`, setting a fresh
password each time; it stops for a user that is missing or not in the group, and for anyone else's user. For a user to
start crawls, run `pnpm run idp:grant --user NAME` (it grants the user's `sub`; it does not create the user). The
`grant` step also grants the test user `capture-scheduler-e2e` when the pool has it.

Organizations come from the `cognito:groups` claim. **Machine tokens carry no groups**, so for a
token whose `sub` is its `client_id` the API takes the organizations where that subject has
`can_submit` in OpenFGA (`submitterOrganizations` in `src/api/authorization.ts`). A crawl started
with the windmill client's token is owned by `user:<windmill client ID>`, and no person can delete the archive — you can
walk into that authorization gap here.

:::caution[Development only]
Floci's admin API accepts its default key (`test`/`test`) unconditionally, so anything that can
reach it can create users and get tokens for them. That is accepted for the local stack only; the
host publish is on `127.0.0.1` alone.

The shared IdP keeps its pool **on disk** (CAPTURE-618), so recreating this stack no longer changes `iss`, the
client IDs or anyone's `sub`. `stack:up` does not touch it. `pnpm run dev:status` says on its IdP row whether the
shared IdP answers and whether the pool in `.env.local` still exists. If the shared IdP does not answer, ask the
common DevOps (`roster ask devops`); `dev:up` does not start it. Test tools must not point at it to create pools:
run `test/idp-floci.test.ts` against a throwaway Floci.
:::

### Scopes, and the AI agent's app client

The resource server `capture-ledger` has two scopes. The API uses them to narrow which routes a
machine token (client credentials) may reach (`src/api/scope.ts`; person tokens and the header path
are not checked).

| Scope                        | App client | Routes it reaches                                                                                           |
| ---------------------------- | ---------- | ----------------------------------------------------------------------------------------------------------- |
| `capture-ledger/crawl`       | `windmill` | Every route (level reports, closing a row, schedules included)                                              |
| `capture-ledger/crawl.start` | `ai`       | Starting a crawl (`POST /api/crawls`) and reading (every `GET` route and `POST /api/archives/:id/url`) only |

A request without the scope it needs is refused with **403**
`{"error":"insufficient_scope","scope":"<scope needed>"}` before its body is read. The writing routes the
narrow scope reaches are a list, and **a new writing route does not reach `ai` until it is added to the list**
(`test/scope.test.ts` sorts every writing route in src into one side or the other). Every `GET` route
reaches it (the organization's permission narrows those). If you add a `GET` route that writes or costs
something, revisit the gate (`src/api/scope.ts`). A machine token is obtained by asking for `crawl` or
`crawl.start`; a token with neither gets 403 even on `GET`. `POST /api/crawls/:id/failed`
only closes the row — it does not stop the crawl, and the flow keeps running — so `ai` does not get it.
Registering and revoking [exemptions from robots.txt](/capture-ledger/archive-ledger/#exemptions-from-robotstxt)
(`POST /api/robots-exemptions` and `POST /api/robots-exemptions/:id/revoke`) are not open to `ai` either. A machine token
with the wide scope (`crawl`) passes the gate, but the route refuses a machine identity with 403 (only a person whom authzdesk lets edit registers and revokes).

**Stopping it takes three steps.** Cognito has no way to stop a machine token before it expires.

1. The `ai` tokens are short-lived (10 minutes), so a leaked one dies within 10 minutes.
2. Deleting the app client or replacing its secret stops new tokens.
3. Removing `ai=…` from `CAPTURE_LEDGER_OIDC_CLIENT_IDS` and restarting the API makes tokens already
   issued answer 401 too. Locally, the next `dev:up` (anyone's) adds `ai` back, so revert the change
   to keep it stopped.

### Moving to production Cognito

Only the values of `CAPTURE_LEDGER_OIDC_ISSUER`
(`https://cognito-idp.<region>.amazonaws.com/<poolId>`) and `CAPTURE_LEDGER_OIDC_CLIENT_IDS`
change. `jwtIdentityResolver` does not change at all. The pool, app clients and groups are made on
the AWS side; `idp:bootstrap`, `idp:token` and `idp:grant` are for Floci only.

`idp:bootstrap` also brings an existing app client in line when its settings differ (it does not
recreate the pool; the client ID and the tokens already issued stay as they are). A `workbench`
client made by an earlier version has no sign-out URL, so if **Sign out** in capture-workbench stops
at the IdP with `logout_uri is not registered for this client` (400), run `pnpm run idp:bootstrap`
again.

On the AWS side, register on capture-workbench's app client both the callback (allowed callback
URL) `http://127.0.0.1:<WORKBENCH_PORT>/callback` and the sign-out URL (allowed sign-out URL)
`http://127.0.0.1:<WORKBENCH_PORT>/login`, the same way `idp:bootstrap` does locally. From the version after v0.62.0,
capture-workbench sends **Sign out** to the IdP's logout endpoint, and the IdP refuses a sign-out URL that differs
from the registered one by even one character — **without the sign-out URL, signing out stops at the
IdP's error page**.

The app client `deck` (for capture-deck) is local only. capture-deck accepts only an http issuer on
this machine and does not talk to the production Cognito; do not list it in the production
`CAPTURE_LEDGER_OIDC_CLIENT_IDS`.

Create the AI agent's app client on the AWS side the same way `idp:bootstrap` does locally:

1. Add the scope `crawl.start` to the resource server `capture-ledger`.
2. Create the app client `ai`: with a secret, client credentials only, the scope
   `capture-ledger/crawl.start` only, and 10-minute access tokens.
3. Add `ai=<client ID>` to `CAPTURE_LEDGER_OIDC_CLIENT_IDS`, and grant it the right to start crawls
   with `pnpm run fga:grant submitter <client ID> <organization>`.
4. Put the secret in a file on the machine the AI agent runs on, readable only by its owner. Never
   paste it into a conversation, a chat or the issue tracker.

Note that **the JWKS-over-HTTP path cannot be covered by unit tests**. Swapping
`createRemoteJWKSet` for a local key leaves the suite green. So the CI job `idp` starts Floci and
checks tokens Floci actually issued, with keys fetched the way production fetches them
(`test/idp-floci.test.ts`). A round trip against real Cognito happens once before production.

The organizations claim is spelled `cognito:groups`, by Cognito and Floci alike. It lives in one
place: `ORGANIZATIONS_CLAIM` in `src/config/identity.ts`, which the API reads through
`identityFromClaims`.

### Check the startup log

When the API starts, its **last line** says where it listens, how callers identify themselves, and
whether crawl level reports can get through (`src/api/startup-notes.ts`).

```text
Archive API listening on 127.0.0.1:7070, 192.168.67.1:7070 — identity: JWT (http://127.0.0.1:8814/us-east-1_example); crawl level reports: ready
```

| `crawl level reports` | Meaning                                                                                                                                                                                                                        |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `ready`               | Level reports get through — the API listens where containers can reach it, and accepts JWTs                                                                                                                                    |
| `blocked`             | They do not. The warnings above it name what is missing (the containers' address in `CAPTURE_LEDGER_API_HOST`, a listed address that does not exist on the Mac yet, `CAPTURE_LEDGER_OIDC_ISSUER`); crawls would stay `running` |
| `off`                 | There is no crawl route (the two webhook lines are missing)                                                                                                                                                                    |

More warnings exist: no identity is configured at all (every request is `401`), the API
trusts the dev header while listening beyond `127.0.0.1` (anyone who can reach the port can act as
anyone; the picker makes the same call and shows a red notice at the top), the API listens beyond
`127.0.0.1` without `CAPTURE_LEDGER_API_ALLOW_FROM` (it accepts every address —
[Who can reach port 7070](#who-can-reach-port-7070)), and a sink is configured while the API listens on `127.0.0.1` (BrowserHive's containers
cannot `PUT`). The `CAPTURE_LEDGER_DEV_IDENTITY=1` warning appears only when the header is actually
in effect — with a JWT setup it says, at info level, that the variable is ignored.

### Who can reach port 7070

With crawls on, the API listens on `127.0.0.1` and on the address Windmill's worker uses to reach this
Mac — the gateway of the worker's network, for example `192.168.67.1` (the line `connect` copies,
[Quickstart §7](/capture-ledger/quickstart/#once-connect-capture-scheduler)). The worker runs in a container
and reports each level to 7070, and a container cannot reach the host's `127.0.0.1`. A comma-separated
`CAPTURE_LEDGER_API_HOST` makes the API listen on exactly those addresses (`src/api/listen-hosts.ts`), so
`lsof -nP -iTCP:7070 -sTCP:LISTEN` shows `127.0.0.1:7070` and `192.168.67.1:7070` and no `*:7070`, and a call
to the Mac's LAN address is refused before any connection is made (CAPTURE-614). Handoffs from capture-scheduler
before v0.49.0 write `CAPTURE_LEDGER_API_HOST=0.0.0.0` instead: then `lsof` shows `*:7070`, and only the range
below keeps other machines out.

Any container on this Mac that can route to the gateway can still connect to it, so
`CAPTURE_LEDGER_API_ALLOW_FROM` stays: a connection from outside its ranges is closed before any HTTP is read
(`src/api/allow-from.ts`); loopback is always allowed. The handoff sets it to the worker's own network
(for example `192.168.67.0/24`), read from the worker's address.

If a listed address does not exist yet when the API starts — the containers' network is not up — the API
still listens on `127.0.0.1` and tries the missing address again every 5 seconds. Meanwhile the startup log
warns `Not listening on 192.168.67.1:7070 yet …` and its last line ends in `crawl level reports: blocked`;
when the address appears, the log says `Now listening on 192.168.67.1 …` and repeats the last line with
`ready`. Any other failure to listen (the port is taken, an address in the list is not an IP address)
stops the API at startup.

To check what is in effect:

1. `lsof -nP -iTCP:7070 -sTCP:LISTEN` lists `127.0.0.1:7070` and the gateway, and no `*:7070`.
2. The last line of the startup log (`.dev/logs/api.log` when `dev:up` started the API) has a field
   `allowFrom` listing the ranges. No such field, with the warning `… accepts connections from any address …`
   above it, means anyone who can reach the port gets through.
3. Call the API at the Mac's own LAN address, not at `127.0.0.1`:

   ```sh
   curl -sS "http://$(ipconfig getifaddr "$(route -n get default | awk '/interface:/ {print $2}')"):7070/healthz"
   # curl: (7) Failed to connect to … port 7070 … Connection refused
   ```

   On a VPN the default route can go through `utun…`, which has no such address, and the URL ends up as
   `http://:7070/healthz`; then name the LAN interface yourself (`ipconfig getifaddr en0`, or `en1`).
   An API listening on `0.0.0.0` (an older handoff) answers `curl: (56) Recv failure: Connection reset by peer`
   instead, and the log has `Refused a connection from outside CAPTURE_LEDGER_API_ALLOW_FROM` with the caller in
   `peer`. This call does not leave the Mac, so it does not show what another machine sees.

What this does not cover:

- **Without the range line, anyone who can reach the gateway gets through** — containers on other networks of
  this Mac, and with `0.0.0.0` other machines too. Only the startup warning says so; crawls run as usual. Run
  capture-scheduler's `pnpm run windmill:bootstrap` again, then `connect`, then restart the API.
- **The range is a block of addresses, not "containers".** With `192.168.67.0/24`, every container on the
  worker's network gets through — including the pages that BrowserHive's browsers open. Past the range, what
  stands is the API's own check of who is calling.
- **The gateway can change.** When Apple Container's `default` network is recreated on another subnet, the
  worker gets a new gateway, while the API still listens on the old address: the worker's reports are refused,
  crawls stay `running`, and capture-scheduler's `pnpm run doctor` marks container→api ✗. Read the worker's gateway:

  ```sh
  container inspect windmill-worker.capture-scheduler | jq -r '.[0].status.networks[].ipv4Gateway'
  ```

  To follow it, run `pnpm run dev:up` (it runs capture-scheduler's `windmill:bootstrap`, `connect`, the API and
  `windmill:capture-ledger-token` in that order), or the same four by hand. Before CAPTURE-614 a change inside
  `192.168.64.0/22` needed only `windmill:capture-ledger-token`; now every change needs the API restarted.

- **Whether a bound address survives its network going away and coming back** (Apple Container's system
  restarted while the API runs) has not been checked. If container→api turns ✗ afterwards, restart the API.

## Troubleshooting

- **A container will not come up** — `container ls` shows what is running and
  `container logs <svc>.capture-ledger` shows why. For Chromium,
  `curl http://localhost:9222/json/version` tells you whether CDP is answering.
- **Names do not resolve** — check that `container system dns ls` lists
  `capture-ledger`, and that no service in `docker-compose.yml` has a `container_name:`
  key (it suppresses the DNS naming).
- **BrowserHive exits at boot** — its startup `HeadBucket` is fatal. Check that
  `WAIT_FOR_S3` is set on the service and that SeaweedFS logged
  `Bucket browserhive ready.`
- **`/api/crawls` answers 404 to everyone** — either the caller lacks
  `can_submit`, or the route was never registered because
  `CAPTURE_LEDGER_CRAWL_WEBHOOK_URL` is unset. The startup log says which
  (`… is not set — /api/crawls is not served`).
- **Crawls stay `running` (level reports do not arrive, or get `401`)** — if the last line of
  the API's startup log says `crawl level reports: blocked`, the warnings above it name the
  missing lines ([Check the startup log](#check-the-startup-log)). A stale token gets `401` even
  when the last log line says `crawl level reports: ready`.
- **The docs build cannot read the BrowserHive pin** — run
  `git submodule update --init --recursive`.

### Crawling something you control

The stack ships a fixture origin — [web-fixtures](https://github.com/uraitakahito/web-fixtures) —
behind a profile, so a crawl can be exercised without pointing it at a stranger's
site:

```sh
pnpm run stack:up --profile web-fixtures web-fixtures
```

The previous command `pnpm run stack:up --profile capture-fixtures capture-fixtures` also works. Starting this service separately keeps saved URLs on `capture-fixtures.capture-ledger:8080` pointing to the same server as the new name.

Name the service: without it, `stack:up` recreates every container in the stack.

It has two addresses. Containers — BrowserHive, which does the capturing — use the name
`web-fixtures.capture-ledger:8080`, and seed URLs are written with it. The host gets
`127.0.0.1:18085`, published for it: macOS 26 stops binaries Apple did not sign (`node` among them)
from connecting into the container subnet, so the host's tools (e2e, doctor) cannot reach it by
name (see [working against the stack](#working-against-the-stack)). `/links/hub` is the seed to
use — every `/links/*` page is that page with exactly one thing changed, which is what lets a
crawler applying the wrong rule be told apart from one that is simply broken.

web-fixtures also keeps a request log, and that is the point of using it:

```sh
curl -s http://127.0.0.1:18085/__request-counts
```

`crawl_pages` says what capture-ledger _recorded_; the log says what the fixture was
_actually asked for_. "The crawler honoured robots" is a claim only the second one
can settle — a page missing from the ledger might never have been fetched, or might
have been fetched and dropped.

web-fixtures is vendored directly at `.upstream/web-fixtures` rather than through
`.upstream/browserhive`, which carries its own copy. The two pins move for different reasons — a
page the ledger's tests need (`/links/*` and the like) is not always in BrowserHive's pin, and going
through it would mean waiting for a BrowserHive release — so neither waits on the other.

### Signing an archive

Signing needs two things at once: `wacz-signer` and `tsa` running, and BrowserHive
knowing where to ask. **One line turns on both.**

```sh
# .env
CAPTURE_LEDGER_CAPTURE_SIGNING=1
```

`pnpm run stack:up` reads that line and adds `--profile signing` (which starts
`wacz-signer` and `tsa`) together with `--env-file signing.env` (which tells
BrowserHive where to ask). It prints what it added, so the reason `wacz-signer` is
running is never a mystery.

**There is no way to pass one without the other**, and that is the point. The
settings used to live in three places that did not know about each other — the
`.env` flag, the profile, and four `BROWSERHIVE_SIGNING_*` entries hardcoded into
`docker-compose.yml`. Turning signing on without starting the profile made every
capture fail with `ENOTFOUND wacz-signer.capture-ledger`, which reads like a DNS fault and is
not one: the name is correct, the service simply was not running.

The signing settings cannot go back into `docker-compose.yml`, not even blanked
out. This is [the empty-value trap](#an-empty-value-is-not-the-same-as-no-value)
again, one level out: BrowserHive branches on `signing.url === undefined`, but
commander decides with `envVar in process.env`, so `- BROWSERHIVE_SIGNING_URL=`
counts as _set_. The result is `fetch("")` and `TypeError: Failed to parse URL
from ` — an error that never names the variable, exactly like the `DATABASE_URL=`
story above. With the entry genuinely absent, BrowserHive says `no signing
service is configured on this server`.

Signing is fail-closed: a capture that asked for a signature and could not get
one fails rather than producing an unsigned archive.

**The same line also asks the ledger to sign its replay bundles**
([signing a replay bundle](/capture-ledger/archive-ledger/#signing-a-replay-bundle)). With
`CAPTURE_LEDGER_CAPTURE_SIGNING=1`, the API and `pnpm run replay-bundle:rebuild` refuse to start
without the four signer settings (`CAPTURE_LEDGER_SIGNER_URL`, `CAPTURE_LEDGER_SIGNER_TOKEN`,
`CAPTURE_LEDGER_SIGNER_TRUST_ANCHOR`, `CAPTURE_LEDGER_SIGNER_TIMESTAMP_ANCHOR`). The dev values are
in `.env.example` (copy them into `.env`, or pass them from the shell). The ledger runs on the host
and reaches wacz-signer at `127.0.0.1:18091` — BrowserHive's own stack publishes its wacz-signer
on 18090 and signs with the same dev CA, so without separate numbers a mix-up would still sign.

To start only the signer and the TSA, name the services (without names, every container is
recreated). With `CAPTURE_LEDGER_CAPTURE_SIGNING=1` in `.env`, `stack:up` adds `--profile signing`
itself.

```sh
pnpm run stack:up --profile signing wacz-signer tsa
```

When the four are not in `.env`, pass them from the shell and start the API.

```sh
CAPTURE_LEDGER_SIGNER_URL=http://127.0.0.1:18091/sign \
CAPTURE_LEDGER_SIGNER_TOKEN=dev-token \
CAPTURE_LEDGER_SIGNER_TRUST_ANCHOR=.upstream/browserhive/dev-stack/signing-ca/insecure-dev-ca.crt \
CAPTURE_LEDGER_SIGNER_TIMESTAMP_ANCHOR=.upstream/browserhive/dev-stack/signing-ca/insecure-dev-tsa-ca.crt \
pnpm run api
```

When the startup log says `Replay bundles of finished crawls are signed`, finished crawls get
signed bundles. Once a crawl is over, `replayBundle.signedRev` in `GET /api/crawls/:id` equals
`rev`, and its place holds a `replay-digest.json`; `pnpm run replay-bundle:verify --crawl <id>`
exiting 0 means the signature and the contents agree. Startup checks that openssl has
`ts -attime`, so when the first openssl on `PATH` is macOS's `/usr/bin/openssl` (LibreSSL), point
`CAPTURE_LEDGER_OPENSSL_BIN` at Homebrew's.

### Sending artifacts through the sink

By default BrowserHive writes each artifact into its own bucket. The sink is the
other path: capture-ledger hands every crawl a one-off URL and token, and BrowserHive
`PUT`s each artifact to capture-ledger instead (`src/api/sink.ts`), so BrowserHive
never holds a key that can write for every tenant. Two variables turn it on, **and
only together** — with just one of them set, the API refuses to start:

```sh
CAPTURE_LEDGER_API_HOST=0.0.0.0 \
CAPTURE_LEDGER_SINK_ORIGIN=http://$(container inspect browserhive-1.capture-ledger | jq -r '.[0].status.networks[0].ipv4Gateway'):7070 \
CAPTURE_LEDGER_SINK_SECRET=$(openssl rand -hex 32) \
  pnpm run api
```

Setting them on the command line leaves `.env` alone: Node's `--env-file-if-exists`
does not override a variable the shell has already set.

The origin is **the address BrowserHive's containers reach the API at**, not the one
you use. On the dev stack that is the host as seen from the container network — the
gateway a BrowserHive container actually has, which the command above reads (`192.168.64.1`
on the machine this was written on; it can change, so do not copy it). The record of the
`default` network (`container network inspect default`) is not read: it can disagree with
the addresses actually handed out (on 2026-11-23 it said `192.168.65.1` while containers got
`192.168.64.1`) — and the API has to listen on `0.0.0.0`: bound to loopback, it refuses the
containers. A wrong origin fails captures with an error that starts with
the sink URL (`http://…/api/sink/…: …`).

**Then check where the artifacts landed**, because this path can also be skipped
without a sound. A crawl started with the sink on records
`crawls.artifact_key_prefix` (`org/<orgId>/<YYYY-MM>/`), and the `object_key` of
each of its archives must start with it. A flat `<taskId>_<crawlId>.browserhive.wacz` (plain `.wacz` up to BrowserHive v30) means
BrowserHive wrote into its own bucket: the crawl still succeeds, and nothing else
says so. That is how the sink went unused from the day it was added — the webhook
body in `src/crawl/dispatch.ts` was written out by hand and never carried
`artifact_sink`. It is now built from a mapping the type checker keeps complete, and
capture-scheduler's end-to-end test asks the API whether it serves the sink (an
unauthenticated `PUT` answers 401 if it does, 404 if not) and, when it does, requires
every archive of its crawl to sit under the prefix.

## Retaking the screenshots

The pictures in [Browsing archives](/capture-ledger/picker/) are generated by
`src/tools/docs-shots/docs-shots.ts`. None was taken by hand: a screenshot is a copy of the screen, and a copy is
out of date from the day the screen changes.

```sh
./node_modules/.bin/puppeteer browsers install chrome   # first time only (fetches the Chrome it drives)
pnpm run docs:shots
```

No stack is needed. The script starts only the real screen (`src/api/picker.ts`) and a stand-in API
that returns sample data (`/api/archives` and `/api/me`). The screen changes with the way the API
identifies callers, so it starts one pair per way — dev header, JWT, none configured, and the dev
header listening on `0.0.0.0`. The colour scheme (light), language, time zone and the sample timestamps
are fixed, so the pictures come out the same on any machine, and retaking them without changing
anything produces no diff.

**Retake them whenever `src/api/picker.ts` changes.** The sha256 of the source at the time of shooting
is recorded in `docs-site/src/assets/picker/shots-manifest.json`, and `pnpm run site:check` fails when
it differs from the current source — a comment-only change included. The script writes the manifest;
do not edit it by hand.

## Redrawing the figures on the docs pages

The figures on [Architecture](/capture-ledger/architecture/) and [Databases](/capture-ledger/databases/) are drawn by
[Archify](https://github.com/tt-a1i/archify). The SVG and HTML it draws are committed, so building the site does not
need Archify. What you edit is the source of each page.

- **Architecture**: `docs-site/figures/architecture.json` holds the parts, arrows and positions of each figure, in
  Archify's own format. Text is written in both Japanese and English.
- **Databases**: `docs-site/figures/databases.json` holds the tables, columns, keys and links, and says which table goes
  in which figure.

```sh
git clone --depth 1 --branch v3.3.5 https://github.com/tt-a1i/archify ../archify   # first time only
ARCHIFY=../archify/archify/bin/archify.mjs pnpm run docs:figures
```

**When you add a migration that changes a table or a column, edit `databases.json` and redraw.** CI fails if you forget.
Two things are checked. Nothing compares `architecture.json` with the code, so when you change how the parts talk to each
other, check that page by eye.

- **The figures against their source**: `pnpm run site:check` compares the sha256 of the source and the script at the
  time of drawing with the current ones. It also checks that the headings the figures link to exist on both the English
  and the Japanese page.
- **`databases.json` against Postgres**: CI compares tables, columns, types, NULLs, primary keys, unique keys and foreign keys
  with a Postgres that ran every migration (`src/tools/db-figures-smoke.ts`). The tables of OpenFGA are not compared,
  because OpenFGA creates them.

## Repo conventions

- Source under `src/`, tests under `test/`, one concern per module.
- `src/rpc/generated/` is generated and committed; never edit it by hand.
- Prettier and ESLint are authoritative — run `pnpm run check` before pushing.
- Documentation lives in `docs-site/`, in English and Japanese. Adding an
  English page without its Japanese counterpart fails `pnpm run site:check`.
