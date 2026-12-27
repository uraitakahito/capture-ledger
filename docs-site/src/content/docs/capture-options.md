---
title: Capture options
description: How this deployment decides what BrowserHive captures — formats and signing come from the environment.
---

capture-ledger does not capture anything itself, and since the CLI was removed it does
not talk to BrowserHive either: the Windmill flow submits. What is left here is
**one decision** — which formats to ask for, and whether to require a signature —
and capture-ledger makes it from the environment, then puts it on every dispatch.

The split is the same one the crawl API draws: **the caller decides _when_,
capture-ledger decides _what_.** Formats are a property of the deployment, not of the
request, so they are deliberately not accepted from a caller.

## Formats

Set by `CAPTURE_LEDGER_CAPTURE_FORMATS`, a comma-separated list. The default is `wacz` —
this pipeline produces replayable archives and the other formats are incidental.

```sh
CAPTURE_LEDGER_CAPTURE_FORMATS=wacz   # webp, html, links, mhtml, wacz
CAPTURE_LEDGER_CAPTURE_SIGNING=1      # require a wacz-auth signature; needs wacz
```

| Value   | `captureFormats` key |
| ------- | -------------------- |
| `webp`  | `webp`               |
| `html`  | `html`               |
| `links` | `links`              |
| `mhtml` | `mhtml`              |
| `wacz`  | `wacz`               |

All keys are sent explicitly on every dispatch — **unset and `false` are not
the same thing** to BrowserHive. At least one must be true, or the server
rejects the request.

`webp`, `html` and `mhtml` keep what the page drew or its text as it was, so a secret's value
cannot be replaced in them. A deployment that asks for any of them cannot run a crawl that sends a
secret to be hidden: `POST /api/crawls` refuses it with `400 formats that cannot hide secrets`
([per-crawl values](#per-crawl-values)), because BrowserHive would refuse every capture of that crawl.

## Read once, at startup

`CAPTURE_LEDGER_CAPTURE_FORMATS` is parsed when the API starts, not per crawl. A
misspelling stops the server with the bad value named. Parsed per crawl instead,
`waxz` would surface as a scheduled crawl failing at 3am with "no capture format
enabled" — a message that never mentions the setting that caused it.

## `links` is always requested

Every level of every crawl gets `links: true` whatever the environment says (writing
`links` there changes nothing). Without it the links cannot be counted, and "not counted"
looks as though the page had no links at all — a configuration mistake made
indistinguishable from a fact about the site.

A depth-0 crawl gets it too: it does not follow the links, but it counts them. Reading the
already loaded DOM adds no requests to the other end. The cost is one small JSON per page
in the bucket.

## Signing fails the capture rather than dropping the signature

`CAPTURE_LEDGER_CAPTURE_SIGNING=1` requires `wacz` in the format list, and capture-ledger refuses
to start on the combination rather than letting BrowserHive answer
with a 400 later.

**If the server cannot obtain a signature, the capture fails.** BrowserHive
throws before it writes the zip, so an unsigned archive is never produced in
place of a signed one. That is the intended behaviour, and it has an operational
consequence worth stating plainly: turning signing on at a deployment with no
signing service configured makes **every** capture fail.

Leaving it off leaves the decision to the server's `--signing-policy`. A
deployment running `required` signs everything without capture-ledger saying anything.

The ledger records the outcome. `archives.signed` is `true` when a signature was
obtained, `null` when none was asked for — so "did this crawl produce
evidence-grade archives" is answerable without opening a single zip.

## What runs inside the page

From BrowserHive v11.0.0 the server has **no roster of its own**: there are no
built-in behaviors and no site-specific ones. Send nothing and nothing runs inside
the page — not even the receptacle. A capture still succeeds and still produces an
archive; it just never scrolled and never triggered lazy loading. The one thing BrowserHive
puts in on its own is its recorder of random values, and only for a crawl that asks for it
([`recordRandom`](#recording-random-values)): it goes in before the page's JS.

**That is why the capture scripts live here.** The only place that can hold a default is
the side that decides what a crawl runs, so capture-ledger keeps a `capture_scripts` table
and pins its resolution onto the crawl.

The sources come from [capture-scripts](https://github.com/uraitakahito/capture-scripts),
pinned here as the `.upstream/capture-scripts` submodule. Its `catalog.json` carries what a
source cannot say about itself — the `id`, the `phase`, for a site capture script its `sites`, and whether it
runs by default (`default`). The order of its entries is the default run order.

```sh
# Import the capture scripts (catalog.json) and the receptacle's types. Idempotent: same bytes, same version.
pnpm run capture-scripts import .upstream/capture-scripts
pnpm run capture-scripts list                     # the newest version of each id, with its sites
pnpm run capture-scripts list --seed https://laws.e-gov.go.jp/   # what a crawl from that seed runs by default (egov-law-search from capture-scripts included)
pnpm run capture-scripts list autoscroll --all    # every version of one id
pnpm run capture-scripts show autoscroll --version 1   # one version's source, disabled or not
pnpm run capture-scripts types                    # the receptacle's (__bh) types, as imported

# One-offs and tuning still go in by hand.
pnpm run capture-scripts add autoscroll --file ./autoscroll.ts --options '{"maxSteps":60}'
pnpm run capture-scripts add my-search --file ./my-search.ts --site www.example.com   # a site capture script
pnpm run capture-scripts add my-search --file ./my-search.ts --archive digest   # keep its code out of the archive (below)
pnpm run capture-scripts disable autoscroll       # out of the default set, still nameable (the next import restores the catalog)
```

**An id has a fixed shape**: a lowercase letter, then lowercase letters, digits and `-`, 64
characters at most (the same as ts-compile-service's `ScriptId`; the crawl's compile step sends
each capture script with its id, so an id of another shape can be added but never runs). Ids
starting with `inline-` or `hidden-` are reserved. `add` and `import` refuse before reaching the
database, and its CHECK (`057`) refuses the same shapes.

`import` has **no opinion about options**, so it never replaces a version you tuned by
hand: same source, whatever the options, is the same version. Passing `--options` is an
opinion, and that does make a new version.

**Whether a capture script runs by default is the catalog’s call.** An entry with `"default": false` is
kept out of the default set: `import` disables every version of that id, so an older version cannot
step in as the default. An entry without `default` (or with `true`) has the imported version enabled.
`enable` and `disable` by hand last until the next `import`. Which entries are out of the default set
is written in capture-scripts’ `catalog.json`; after an `import`, `pnpm run capture-scripts list` shows them as
無効 (disabled). Name one in `scripts` to run it.

`import` also copies `types/host.d.ts` from the same directory — the types of the receptacle
`__bh` — into `host_types`, which likewise adds a version only when the bytes change. It is a copy
for people reading the capture scripts; the types a crawl compiles against are ts-compile-service's own
pin, reported as `compiledWith.hostTypes`. A directory without the file is imported without
types, and `import` says so.

`sha256` is a **generated column**: Postgres computes it from `source` and the
column cannot be written by hand. ts-compile-service checks the two against each other
and refuses a mismatch with a 409, so that check can never be
answering for capture-ledger's own arithmetic. What reaches BrowserHive is the compiled JavaScript and
its SHA-256; BrowserHive checks those two as well, and refuses a mismatch with a 400.

`phase` says which of BrowserHive's two injection points to use. `behavior` runs
after load, in the main frame, once; through the receptacle it can write lines to the
capture's log (`__bh.log`) and state its result once (`__bh.report`, one argument since
capture-scripts v0.7.0). `preload` runs **before navigation**, in every frame including
iframes, on every navigation, and **can neither write to the log nor report**. Reading
the lines back is covered in [Pages and their capture logs](/capture-ledger/archive-ledger/#pages-and-their-capture-logs).

### Site capture scripts (`sites`)

A capture script can carry `sites`: lowercase hostnames, IDN in punycode, with no port, scheme
or `*`. A capture script with `sites` is a **site capture script**, and a crawl runs it only when one of the
crawl's seeds is on one of those hosts. The seed's hostname is compared exactly and its port is
ignored, so `example.com` and `www.example.com` are different hosts. A capture script without `sites`
runs anywhere, as before. `sites` is part of a version, like `options`: changing it adds a
version. The `catalog.json` formats `import` reads are `capture-scripts/7` (capture-scripts v0.15.0, which
added `category`) and `capture-scripts/6` (capture-scripts v0.13.0, which added `archive`, whether a secret's
value stays in the BrowserHive WARC, to the declaration of [per-crawl values](#per-crawl-values)); `import`
refuses older formats, and refuses a malformed hostname or declaration before touching the database.

`category` is the group the capture-workbench new crawl view folds a capture script into (capture-scripts keeps
the ids that may be written; the ledger checks only the shape, a lowercase letter then lowercase letters, digits
and `-`). Like the run order, it belongs to the id, not to a version: `import` writes it to every version of the
id each time, so an entry without one (and any `/6` catalog) goes back to none, and a version added by hand
keeps the newest version's. A `/6` catalog that writes `category` is refused.

The example site capture script in capture-scripts is `egov-law-search`, for `laws.e-gov.go.jp` (from v0.4.0). On
[e-Gov Law Search](https://laws.e-gov.go.jp/) it searches law titles for the word in the required variable
`query` within the page and reports how many laws it found and their titles. Only a crawl seeded on e-Gov Law
Search runs it by default (without `query`, the request is a 400).

The rule is decided per crawl, from its seeds. A site capture script still runs on every page of a crawl
it was chosen for, including pages on other hosts the crawl reaches by following links. So a site
capture script checks `location.hostname` itself and does nothing elsewhere. In capture-scripts you write
`if (!onSite()) return;`, and `pnpm run build` writes the `sites` from `catalog.json` into that
comparison. A capture script you add with `capture-scripts add` writes the comparison itself.

### What a crawl pins

`POST /api/crawls` resolves the capture scripts **once**, when the crawl starts, and stores
the result — id, version, phase, source, sha256, options, sites, params, and what the archive keeps — on the crawl row. Later
levels reuse that; the registered capture scripts are never consulted again. Adding a version halfway
through a long crawl therefore cannot change what its later pages run. The crawl pins its
[per-crawl values](#per-crawl-values) the same way: `variables` with their values, `secrets` with the
Windmill variable each name was bound to and whether its value stays in the BrowserHive WARC.

| `scripts`                                                                            | What runs                                                                                                                                     |
| ------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------- |
| omitted                                                                              | The newest version of every **enabled** id, in catalog order, keeping those without `sites` and those whose `sites` include a seed's hostname |
| `[{"catalog": "b"}, {"catalog": "a"}]`                                               | Exactly those, **in that order** — order is the instruction                                                                                   |
| `[{"inline": {"name": "x", "phase": "behavior", "source": "…"}}]`                    | The capture script you wrote, as `inline-x` version 1; never registered (below)                                                               |
| `[]`                                                                                 | Nothing. "Use the default" and "run nothing" are different intents                                                                            |
| an unknown id, or the same id twice                                                  | **400**, naming them (`ids`); no crawl is started                                                                                             |
| a site capture script whose `sites` include no seed's hostname                       | **400** `site scripts need a seed on their site`, naming them (`ids`, with their sites in `hint` and `hints`); no crawl is started            |
| a set that cannot be hidden ([below](#keeping-the-code-out-of-the-archive))          | **400**, naming them (`ids`); no crawl is started                                                                                             |
| omitted, while every enabled capture script is a site capture script for other hosts | **400** `no default scripts for these seeds` (`hint` and `hints` list them), not `no scripts are registered`                                  |

Each element is an object with exactly one key, `catalog` or `inline`.

For registered capture scripts, `GET /api/crawls/:id` reports the identity — id, version, phase,
sha256 — the `sites`, and what the archive keeps (`archive` and `alias`,
[below](#keeping-the-code-out-of-the-archive)), and never the source. What ran in bytes is in the archive
(`behaviors/custom.jsonl` and `preload/scripts.jsonl`) and in the ledger
([Reading a version](#reading-a-version)). An inline entry
also carries `inline` (`name`, `phase` and the source's size in UTF-8 `bytes`), still without
the source: [capture-workbench](https://github.com/uraitakahito/capture-workbench) polls a running crawl every few seconds, and the source can be up to a
mebibyte. The source itself comes from `GET /api/crawls/:id/inline/:name`, as
`{ name, phase, source, sha256 }`. It is never registered, and the archive holds the compiled
JavaScript, so that route is the one place to get back what you wrote. Registered capture scripts answer 404
there.

When a crawl failed the type check, `GET /api/crawls/:id/diagnostics` re-reads its errors. The ledger
sends the capture scripts pinned on the crawl to ts-compile-service again, in the shape the webhook carried,
so the service checks the same set the flow's compile step did and returns the same errors — all of
them, by line and column, as `{ typescript, diagnostics: [{ script, line, col, code, message }] }`
(an error outside the capture scripts, in a type library, keeps its `file` instead of a `script`). A set that
type-checks answers with an empty `diagnostics` and the `hostTypes` it was checked against. The route
needs `CAPTURE_LEDGER_TS_COMPILE_URL` — capture-scheduler's compose publishes ts-compile on the host at
`127.0.0.1:28080` — and is not served without it. It changes nothing and calls only ts-compile-service,
so it is a GET with the same permission as the crawl's other routes; an unreachable service is a 503.

`POST /api/crawls/:id/inline/:name/fix` (body `{}`) asks Claude how to fix the inline capture script's type
errors, and **returns only a fix that passes the same check**. The ledger re-checks the crawl's capture scripts
first, then sends Claude the inline capture script with line numbers, the capture scripts that run with it (to read,
not to change), the errors and the host types (`host_types`), and asks for line-range replacements
and a one-line reason per error. Of the capture scripts that run with it, the
[hidden ones](#keeping-the-code-out-of-the-archive) are not sent, nor are their errors: Claude is told only how many there
are. The inline capture script being fixed is sent even when it is a hidden one. It applies the replacements, refuses any that add
`// @ts-nocheck`, `@ts-ignore`, `@ts-expect-error`, `as any` or `: any`, add `import` or `export`
(the capture script would become a module and silently not run), or replace more than half the lines (three
are always allowed) — and checks the result with ts-compile-service together with the other scripts.
A failed check goes back to Claude once more (two rounds at most), appended to the same conversation.
Nothing else is sent: no page text, no variable values, no secrets. Only types are checked; whether the
capture script still does what it did is for you to read in the diff.

| Answer                                                  | When                                                                                              | Claude called |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | ------------- |
| 200 `{ rounds, source, edits, notes, compiled, usage }` | a fix passed the check (`edits` holds each replaced range, `before` and `after`)                  | yes           |
| 409 `scripts compile`                                   | the capture scripts type-check now — nothing to fix                                               | no            |
| 422 `no errors in this inline script`                   | the errors are elsewhere (another capture script or a lib file)                                   | no            |
| 429 `claude budget exhausted`                           | the organization reached this month's limit                                                       | no            |
| 422 `no fix passed the checks`                          | two rounds did not pass (with the last errors, and the refusals in `refusals` and `refusalHints`) | yes           |
| 422 `claude refused`                                    | the request was declined for safety reasons                                                       | yes           |
| 502 `claude failed` / 503 `ts-compile unreachable`      | the API or ts-compile-service did not answer                                                      | maybe         |

Each request that called Claude leaves one row in the `derivations` table (input digest, model, prompt
version, effort, rounds, output, usage and cost), never in the WACZ. The monthly limit per organization
adds those costs up (`CAPTURE_LEDGER_CLAUDE_BUDGET_USD`, 5 by default), and is shared with the summaries of
changes since last time on scheduled runs ([scheduled crawls](/capture-ledger/schedules/); those do send the
diff of a page's text) and with the summaries of the difference between any two captures
(`POST /api/archives/:id/changes/summary`, which sends the diff as well). The route exists only when
`CAPTURE_LEDGER_ANTHROPIC_API_KEY` is set, and the API refuses to start with the key but without
`CAPTURE_LEDGER_TS_COMPILE_URL`. `usage` in the answer carries the tokens and the cost (`usd`).

Once the first level has been reported, each entry also carries `jsSha256` and
`compiledWith` (`{ typescript, hostTypes }`): the hash of the JavaScript that level ran,
and what produced it, as ts-compile-service answered and the flow reported
(`POST /api/crawls/:id/pages`, `compiled`). A registered capture script's `sha256` is over the
TypeScript; the archive holds JavaScript; this is the link between them, written by the
ledger from the report. Every level must report the same hashes — a different one is
answered with 409, because it means the compiler changed underneath a running crawl.
Before the first report both are `null`.

### Reading a version

The registered capture scripts' sources can be read over HTTP by whoever may start a crawl:

| Route                                            | Answers                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/capture-scripts`                       | One row per id, site capture scripts and non-default capture scripts included: the version that runs by default (the newest enabled one), or else the newest version with `enabled: false`. `id`, `version`, `phase`, `sha256`, `sites`, `params`, `archive`, `enabled`, `category` (null when none). A crawl with no `scripts` runs the `enabled` ones without `sites` and those on its seeds' hosts. Rows come in the default run order: catalog order, then anything not in the catalog by `id` |
| `GET /api/capture-scripts/:id/versions`          | Every version of one id, newest first: `version`, `phase`, `sha256`, `sites`, `params`, `archive`, `enabled`, `bytes`, `createdAt`. No source                                                                                                                                                                                                                                                                                                                                                      |
| `GET /api/capture-scripts/:id/versions/:version` | One version whole: the above plus `id`, `source` and `options`. Disabled versions too, since a past crawl may have run them                                                                                                                                                                                                                                                                                                                                                                        |
| `GET /api/host-types`                            | The newest receptacle types `import` copied: `version`, `sha256`, `createdAt`, `source`, `bytes`                                                                                                                                                                                                                                                                                                                                                                                                   |
| `POST /api/capture-scripts/check`                | The variable declarations and errors of a capture script still being written: `params`, `diagnostics` ([per-crawl values](#per-crawl-values)). Absent where no ts-compile-service address is set                                                                                                                                                                                                                                                                                                   |

All of them ask the crawl route's question (`can_submit` on one of the caller's organizations). No
identity is a 401. Without the permission, each route answers as if nothing were there: the list that
names nothing (`GET /api/capture-scripts`) is a 200 with an empty `scripts`, like the crawl, schedule and
archive lists; a route that names something, and the lists, checks and writes under it (the versions,
one version, the receptacle types, `POST /api/capture-scripts/check`), is a 404, the same answer as an id
or version that does not exist.
A version that is not an integer of 1 or more is a 400 before anything else. `bytes` is the size in
UTF-8. `pnpm run capture-scripts show --version` reads through the same function as the one-version route.

**Version numbers are reused.** `add` takes the newest version plus one, so removing the newest
version and adding again gives the same number to different bytes; capture-scheduler's e2e does
exactly that on every run. To tell whether a version is the one a crawl ran, compare its `sha256`
with the one on the crawl.

### Inline capture scripts

Besides naming registered capture scripts, a `scripts` element can carry a capture script written on the spot:

```json
{ "inline": { "name": "close-banner", "phase": "behavior", "source": "(() => {\n  …\n})();\n" } }
```

- **It is never registered.** The ledger pins it on the crawl row only, as
  `inline-<name>`, version 1, empty options, with a `sha256` the ledger computes from `source`
  (the same value the `capture_scripts` table's generated column would hold). The copy has the same shape as a
  registered one, so the flow, the compiler and BrowserHive cannot tell them apart.
- **`inline-` is reserved for these.** Registered ids may not start with it: the CLI's `add` and
  `import` refuse it, and a database CHECK refuses it last. The archive keeps only the id and the
  JavaScript, so the prefix is what says whether a capture script was registered or written on the spot.
- **`name` matches `^[a-z][a-z0-9-]*$`, at most 64 characters with the prefix**, which is the id
  rule of ts-compile-service. Anything else is a 400 from `POST`.
- **It must type-check as strict TypeScript.** Each level starts with ts-compile-service checking it
  together with the registered capture scripts, and a single error fails the level (the first diagnostics end up in
  `error`, cut to the ledger's 2,000 characters; `GET /api/crawls/:id/diagnostics` re-reads them all). Wrap it in an IIFE: capture scripts of one level are checked as one program, so top-level names
  clash with each other and with DOM globals such as `name`. An `export` fails the level with `BH0006`,
  because it would be a syntax error in the page, where nothing then runs. To skip the type check,
  start with `// @ts-nocheck` (syntax is still checked).
- **It can read [Zod](https://zod.dev/).** Start with `import { z } from "zod"` or
  `import * as z from "zod/mini"`. ts-compile-service bundles only the names in use into the
  JavaScript, which adds about 85 KB per capture script (15 KB for `zod/mini`), and `behaviors/custom.jsonl`
  in the BrowserHive WACZ keeps it at that size. A crawl still succeeds when a value has the wrong shape, so use
  `safeParse` and `__bh.log.error` rather than `parse`. `preload` cannot use it (`BH0004`).
  capture-scripts' README has the details under "Zod".
- **The whole `POST /api/crawls` body is at most 1 MiB.** A larger one is a 413 before
  anything is checked.
- **`preload` has no host object (`__bh`).** The types show it; the page does not have it.

### Keeping the code out of the archive

An archive (WACZ) holds the JavaScript placed in the page, as it was (`behaviors/custom.jsonl` and `preload/scripts.jsonl`).
When the people you hand an archive to should not see a capture script's code or name, ask for it to be left out, one
capture script at a time. Its line then holds an alias (`hidden-1` onwards, in run order) instead of the name, and a
digest (`digest`) instead of the JavaScript. Capture scripts you do not ask this for are kept as before.

| For                         | How                                                                                                                                                                           |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| a registered capture script | Decided when it is registered: `pnpm run capture-scripts add <id> --file <file> --archive digest`. It is a property of the version, and cannot be changed when a crawl starts |
| an inline capture script    | Add `"archive": "digest"` to `inline`                                                                                                                                         |

`add` without `--archive`, and `import`, carry over what the newest version says, so editing a hidden capture script keeps
it hidden. To keep the code in the archive again, say `--archive source` (this adds a version).

**It is hidden from the people who receive the archive, and no further.** The code and the name are still in the ledger's
database and API and in Windmill's run records, and whoever may start a crawl can read registered versions and inline
capture scripts as before. `GET /api/crawls/:id` returns `archive` (`source` or `digest`) and `alias` (`null` when not
hidden) on each entry of `scripts`. The lines in [Pages and their capture logs](/capture-ledger/archive-ledger/#pages-and-their-capture-logs)
carry the alias; this is how to get back to the name.

**What the capture script itself writes is not hidden.** Text given to `__bh.log` and `__bh.report`, elements it adds to the
page and requests it sends all stay in the archive. Only the code and the name are hidden. Parts of the code can still
show: the message of a syntax error may quote a name in it, and the trace (`trace/events.jsonl`) has the line numbers that made
requests. The rules for leaving the code out are in the
[BrowserHive WACZ Profile](https://uraitakahito.github.io/browserhive-specs/wacz-profile/1.32.0/#withheld-sources).

These are refused with a 400 before the crawl starts:

- A hidden capture script with `options` (`hidden scripts cannot have options`). `options` are looked up by name, and an alias
  does not find them. Use [per-crawl values](#per-crawl-values). The CLI's `add` refuses it for the same reason.
- The same source asked for both hidden and not hidden (`the same source is both hidden and not hidden`). The line of the one
  not hidden would hold the code.

#### Keeping what was placed in the page

The digest is made from the JavaScript placed in the page and a random value (64 hexadecimal characters) that differs per crawl and
per capture script. The same code gives a different digest each time, so neither comparing archives nor trying candidate code
tells which code it was. The random value is on the crawl row only, and no API returns it.

After compiling and before capturing, the flow deposits the JavaScript it is about to run with
`POST /api/crawls/:id/hidden-scripts` (`{ alias, sha256, source }`). The ledger checks the source against `sha256` and puts it
in [`hidden_script_sources`](/capture-ledger/databases/hidden-script-sources/). **No capture starts until the ledger says it has
it.** The same deposit always gets the same answer; a different source for the same alias is a 409, and a crawl that has ended is a 404.

The input this takes (`hidden_scripts`) is known to the flow from capture-scheduler v0.46.0. An older flow does not run the
hidden capture scripts; its report then lacks them, the ledger refuses the report with a 400 and the crawl ends `failed`. The
archives captured by then do not contain the hidden code. On the archive side it takes BrowserHive v35.1.0.

#### Showing it later

```sh
pnpm run capture-scripts disclose --crawl <crawl id> --out ./disclosed --by "<your name>"
```

For each capture script this writes the JavaScript placed in the page (`hidden-1.js`) and the random value (`hidden-1.nonce`) into
an empty folder, with `hidden-scripts.jsonl`, one line each of alias, name, version, random value, digest and the SHA-256 of
the JavaScript alone. Hand the recipient the first two. Keep `hidden-scripts.jsonl` to yourself and off the screen: it holds
the random value of every capture script. It prints the command the recipient checks with, and never the random value itself:

```sh
cat hidden-1.nonce hidden-1.js | shasum -a 256
```

If the result equals what follows `sha256:` in the archive's `digest`, that is the code this crawl placed in the page. For a
signed archive, verifying the signature also shows that the `digest` was not changed after the capture. It does not show two
things:

- That the code ran to its end. One that never ran because of a syntax error leaves a digest too; the page's capture log
  says what ran.
- That the name is right. Only the random value and the code go into the digest.

If any source is missing, nothing is written. Who
disclosed what, and when, is kept in
[`hidden_script_disclosures`](/capture-ledger/databases/hidden-script-sources/#the-record-of-disclosures). `--by` is taken at
its word.

**It can be shown only for as long as the ledger's database survives.** Only the database keeps both the JavaScript and the random values. Windmill's run
records hold them too, but how long they stay is a Windmill setting, so do not rely on them. **Anyone who can see the runs in
Windmill can read both the JavaScript and the random values**, so limit who can to the people who may read the database.
Backing up the database is the operator's responsibility. The ledger keeps both without a time limit and does not delete
them.

#### When an archive holds code it should not

The code cannot be taken out of an archive afterwards: the signature and the digests would no longer match. If you have not
handed it over yet, register the capture script again with `--archive digest`, crawl again, and delete the earlier crawl's
WACZ files and replay bundle from the store. Their keys are in `archives.object_key` and `crawls.replay_bundle_key`.

### Per-crawl values

A capture script can read values that differ from crawl to crawl — a search term, an account's token. A variable
is declared inside the capture script; a secret is declared in `params`.

**Variables** are declared with `defineParams` in the source. A name without `.optional()` is required.

```ts
import { z } from "zod";

const { query } = defineParams(z.object({ query: z.string().min(1).describe("法令名の検索語") }));
```

They are passed in the `POST /api/crawls` body as `variables` (name → string) and **are recorded**: pinned
on the crawl row, sent with every level, written by BrowserHive into the archive's `settings.variables`, and
returned by `GET /api/crawls/:id`.

**The ledger asks ts-compile-service before it creates the row.** It sends the capture scripts and the names of the
variables given (not the values) to `/compile`, and pins the declarations in the answer on the row. A missing
required name is a `400 missing variables`, with no row and no run; that decision is made in one place,
ts-compile-service (`BH0001`). A name nothing declares, and a value that does not fit the declaration (`.min`,
`.max`, `.length`, `z.enum`), are a 400 too. An ordinary type error is not refused here: the row is created
and the flow's compile step fails it, because a failed row is where the fix is asked for. A capture script whose
declaration cannot be read (`BH0002`) also gets a row, so the same step can say why. The forms a declaration
may take are under "Per-crawl values" in capture-scripts' README.

A registered capture script's variables are copied into `params` in `catalog.json` as well (`GET /api/capture-scripts` returns
them as `params`), and the workbench builds its fields from them:

```json
{
  "name": "query",
  "kind": "variable",
  "required": true,
  "summary": "法令名の検索語",
  "schema": { "type": "string", "minLength": 1 }
}
```

`POST /api/capture-scripts/check` (`{ source, phase }` → `{ params, diagnostics }`) reads the declaration of a capture script
still being written. It creates no row and takes no values. `BH0001` is left out of the errors: not having
passed a value yet is not a mistake while you are still writing.

**Secrets** (`kind: "secret"`) are declared in `params`, in `catalog.json` or alongside an inline capture script
(variables cannot be written there). They have no field in the body. The declaration binds the name to the Windmill
secret variable `f/waggle_secrets/<name>`, which someone puts there beforehand
(`wmill variable add <value> f/waggle_secrets/<name> --secret`; capture-scheduler's docs cover where and
how). When the crawl starts, the ledger asks Windmill — over the same URL and token as the webhook —
whether the variable exists and is a secret, **without reading the value** (`variables/get` with
`decrypt_secret=false`), and pins `{ path, editedAt }` on the row, with the declaration's `archive`. The value
is read only by the flow's `crawl_host`, right before the capture; it is never in the ledger, the webhook body
or `GET /api/crawls/:id`, and the archive's `settings.secrets` holds names only. A capture script that writes the value
into the capture's log (`__bh.log`, `__bh.report`, an exception's message) does not leak it either: BrowserHive
replaces it with `***` **whatever its length** before keeping the line, so it is not in the `.result.json`
or the log route for the page. Only the records are covered — the page's own JavaScript can read the value,
and the site that receives it has it. Before each later level the ledger re-reads `editedAt`; a change does not
stop the crawl, but is recorded as `rotated` (the depth that noticed it and the new time).

**In the BrowserHive WARC the value is hidden by default** (BrowserHive v29.0.0). When a capture script sends it over the network
(in a URL, a header, a body) or the site sends it back, BrowserHive replaces it with `***` in the WARC records
and outside them (the document URL, the page's text and title, the snapshots, the tree, `.links.json`). It
replaces the value and its encoded forms only, not anything derived from it (a hash, a ciphertext). A
declaration that should keep the value in the BrowserHive WARC says so:

```json
{
  "name": "api_token",
  "kind": "secret",
  "required": true,
  "summary": "サイトの API の鍵",
  "archive": "keep"
}
```

`archive` is written only on a secret, and `"keep"` is its only value; left out, the value is hidden. The
ledger copies it onto the row (`crawls.secrets[<name>].archive`) and sends, with every level, the names whose
value stays as `secret_archive` (name → `"keep"`, `{}` when none), which `crawl_host` passes to BrowserHive as
`secretArchive`. **Only names the crawl actually sends are in it**: a secret that is not `required` and is
missing from Windmill is not sent, and neither is its `keep` (BrowserHive refuses a `secretArchive` name that
`secrets` lacks, which would fail every capture of the crawl). `crawl_host` keeps only the names it resolved,
too. The archive records which secrets stayed (`settings.secretArchive`).

BrowserHive refuses the capture before taking it when a hidden secret breaks one of its rules, and names the
secret, never the value. The ledger does not see the values, so two of them surface only on the crawl's pages
(each page fails with BrowserHive's 400): a hidden value must be at least 8 characters long (UTF-16 code
units), and the URL to capture (a seed, for one) must not contain it. Keep a short value with `"keep"`, or
make it longer. The third rule the ledger checks first: a deployment whose `CAPTURE_LEDGER_CAPTURE_FORMATS`
has `webp`, `html` or `mhtml` gets `400 formats that cannot hide secrets` for a crawl that would send a
hidden secret (a `keep` one is fine). BrowserHive also refuses web storage values (`storageValues`) with a
hidden secret; capture-ledger never asks for them and BrowserHive's default is off, but a BrowserHive deployment
that turns them on (`BROWSERHIVE_STORAGE_VALUES`) fails every page of such a crawl.

Names match `^[a-z][a-z0-9_]*$` and are at most 64 characters; a crawl takes at most 32 variables; a value
is a string of at most 4,096 characters. A declaration never carries a default: an optional variable or a
secret is `undefined` when nothing was passed, and the capture script falls back in its own source.

| Answer                                                                           | When                                                                                                                                               |
| -------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `400 missing variables` (`names`, `diagnostics`)                                 | A required variable was not passed (`diagnostics` holds the `BH0001` lines and columns)                                                            |
| `400 invalid variables` (`names`, `hint`, `hints`)                               | A value does not fit the declaration (too short for `.min`, not in `z.enum`, and so on)                                                            |
| `400 unknown variables` (`names`)                                                | A passed name that no capture script declares (not checked while a capture script whose declaration cannot be read is in the list)                 |
| `400 secrets cannot be passed as variables` (`names`)                            | A passed name is declared as a secret — it would end up in the archive                                                                             |
| `400 conflicting params` (`names`)                                               | Two capture scripts declare the same name as different kinds or different shapes, or one keeps a secret's value (`archive`) and the other hides it |
| `400 invalid params` (`script`, `hint`, `hints`)                                 | An inline capture script's `params` break the declaration rules (the same rules `import` applies); variables cannot be written there               |
| `503 ts-compile unreachable`                                                     | ts-compile-service could not be asked (its 400 and 409 count too; the log has the body, which shows a version mismatch). Nothing is started        |
| `400 unknown secrets` (`secrets: [{ name, path, declaredBy }]`, `hint`, `hints`) | A `required` secret is not in Windmill. A non-required one that is missing is simply not passed                                                    |
| `400 not a secret variable` (`secrets`)                                          | The Windmill variable exists but is not marked secret                                                                                              |
| `400 secrets need the windmill webhook` (`names`)                                | A capture script declares a secret but this deployment's webhook URL is not a flow webhook                                                         |
| `503 windmill unreachable`                                                       | Windmill could not be asked; nothing is started                                                                                                    |
| `400 formats that cannot hide secrets` (`formats`, `names`, `hint`, `hints`)     | A secret the crawl would send is hidden, and this deployment's formats include `webp`, `html` or `mhtml`                                           |

None of these starts a crawl. `GET /api/crawls/:id` returns `variables` (with values) and `secrets`
(`[{ name, path, editedAt, rotated, archive }]`, in name order; `archive` is `"keep"` when the value stays in
the BrowserHive WARC and `null` when it is hidden).

### A refusal's sentence, for people and for programs (`hint`, `hints`)

A refusal that has a `hint` has `hints` as well. `hint` is the sentence to show a person, in Japanese, and
it is the same string it has always been. `hints` holds the same content one sentence at a time, as
`[{ key, params, text }]`, so that a client (capture-workbench, for one) can write the sentence in its own
language instead of recognizing the Japanese text.

| Field    | What it holds                                                                                                                                                                                                                     |
| -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `text`   | The sentence as it appears in `hint`. Where `hint` joins several with `/`, each one has its own entry                                                                                                                             |
| `key`    | The kind of sentence, as `<group>.<meaning>` (`params.duplicateName`, `variables.tooShort`). Absent when the entry is not a sentence to translate: a command to run, a capture script id with its sites, a message from a library |
| `params` | Every value written into the sentence, by name: strings, numbers and arrays of strings (a value the sentence shows in quotes is the quoted string). Absent when the sentence has none                                             |

```json
{
  "error": "invalid variables",
  "names": ["query"],
  "hint": "query は 1 字以上",
  "hints": [
    {
      "key": "variables.tooShort",
      "params": { "name": "query", "min": 1 },
      "text": "query は 1 字以上"
    }
  ]
}
```

The keys, and the value names each key takes, are one table in the code: `HINT_KEYS` in `src/types/hint.ts`.
They are a promise to whoever reads them — a published key and its value names do not change, while the
wording of `text` may. The fix route's 422 `no fix passed the checks` gives its reasons the same way:
`refusals` holds the sentences and `refusalHints` the same entries, in the same order.

## What capture-ledger still does not decide

The old CLI mapped a flag onto every field of BrowserHive's `CaptureRequest`:
`--device-pixel-ratios`, `--operation-delay-ms`, `--dismiss-banners`,
`--accept-language`, `--session`. **None of those exist any more.** Beyond
`captureFormats`, `signing`, the capture scripts above with their per-crawl values
(`variables` and declared secrets), `userAgent` and `recordRandom`, capture-ledger sends nothing
about how a page is rendered — everything unsent falls to whatever that BrowserHive
server is configured to do, which is what BrowserHive's own documentation describes.

## What a caller can still set, per crawl

Pacing and reach, in the `POST /api/crawls` body — see
[Archive ledger](/capture-ledger/archive-ledger/#following-links):

| Field             | Default                                                                               | Meaning                                                                           |
| ----------------- | ------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| `rules`           | `[{ "follow": "same-origin" }]`                                                       | Which links to follow, capture or skip                                            |
| `maxDepth`        | 2                                                                                     | How far to follow                                                                 |
| `maxPages`        | 30, never below the number of seeds                                                   | Total pages                                                                       |
| `perHostDelayMs`  | 2000                                                                                  | Gap between pages on one host                                                     |
| `hostParallelism` | 4                                                                                     | Distinct hosts touched at once                                                    |
| `scripts`         | every enabled id, newest version, unless it is a site capture script for another host | What runs in the page (above)                                                     |
| `variables`       | none                                                                                  | Per-crawl values the chosen capture scripts declared ([above](#per-crawl-values)) |
| `userAgent`       | none (the browser's own value)                                                        | The `User-Agent` to send ([below](#per-crawl-user-agent))                         |
| `recordRandom`    | `false`                                                                               | Keep the random values the page's JS received ([below](#recording-random-values)) |

An unknown key is **400**, not silently dropped.

### Per-crawl User-Agent

`userAgent` is the `User-Agent` the crawl sends. Left out, or only spaces, the browser's own value goes out
(with `HeadlessChrome`, which some sites refuse). `{chrome}` stands for the browser's own value without Headless, so
`{chrome} BrowserHive` keeps working when the browser is upgraded; BrowserHive resolves it, and the ledger keeps the
text as typed. `GET /api/crawls/:id` returns that text (`null` when none was asked for), and the value actually sent
is in the archive's `settings.userAgent`.

The form is the same as BrowserHive's contract: anything else is refused with `400 userAgent must be printable ASCII, at most 512 characters`. What the text says is up to whoever asks for it.

The word `BrowserHive` changes two things. A site can only tell that BrowserHive took the page when the text has it: `{chrome}` alone reads like an ordinary Chrome. It also decides how robots.txt is read: under `BrowserHive` (its group first, then `*`) when present as a word (`NotBrowserHiveAtAll` does not count), and under `*` otherwise.

### Recording random values

`recordRandom: true` asks BrowserHive to note the random values the page's JS received (`Math.random`,
`crypto.getRandomValues` and `crypto.randomUUID`) without changing them, and to keep them in the BrowserHive WACZ as
`random/values.jsonl` ([BrowserHive WACZ Profile](https://uraitakahito.github.io/browserhive-specs/wacz-profile/1.26.0/) 1.26.0).
Left out, it is `false`, and BrowserHive puts nothing for it in the page. With it, BrowserHive puts its recorder in
before the page's JS, and before the capture scripts above.

The notes go only into the BrowserHive WACZ, so a deployment whose `CAPTURE_LEDGER_CAPTURE_FORMATS` has no `wacz` refuses it
with `400 recordRandom needs wacz in CAPTURE_LEDGER_CAPTURE_FORMATS`, before any row is made. The crawl row keeps it
(`crawls.record_random`), `GET /api/crawls/:id` returns it, and a schedule keeps it with the rest of what it pinned (a
schedule made before it existed reads as `false`). How many values each capture kept is in that capture's trace
(`capture.random`, see [Archive ledger](/capture-ledger/archive-ledger/#one-captures-trace)).

It reaches BrowserHive through the flow's `record_random` input, which capture-scheduler reads from v0.41.0. An older flow
drops it without a word and the pages are captured without recording.

It does not change the recipe digest that pairs the runs of a schedule for change detection: recording leaves the page
as it was, so the first run that records is still compared with the run before.
