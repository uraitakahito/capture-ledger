# capture-ledger

A capture orchestrator built on [BrowserHive](https://github.com/uraitakahito/browserhive).
It answers one question — **which URLs get captured** — and keeps the ledger of what
came back. Seeds come with the request, from a person on
[capture-workbench](https://github.com/uraitakahito/capture-workbench) or from a schedule
(`crawl_schedules`); capture-ledger decides what is in scope and hands one level at a time to a
Windmill flow ([capture-scheduler](https://github.com/uraitakahito/capture-scheduler)),
which submits to BrowserHive and reports back. What produced an archive goes into an
archive ledger, and callers allowed to read an archive get a short-lived signed URL
for it.

## Documentation

Everything — quickstart, and guides (development environment, schedules, capture
options, archive ledger, architecture) — lives on the docs site:

- **English** — <https://uraitakahito.github.io/capture-ledger/>
- **日本語** — <https://uraitakahito.github.io/capture-ledger/ja/>

Anything about _how_ a page is captured — behaviors, WACZ, storage, the browser —
belongs to BrowserHive. Its docs are not published on the web; build them from the
BrowserHive checkout with `pnpm run docs:local`.

## Related Projects

- [capture-scheduler](https://github.com/uraitakahito/capture-scheduler) — the Windmill flow that submits each level to BrowserHive and reports back.
- [BrowserHive](https://github.com/uraitakahito/browserhive) — the capture server: drives the browser, builds the WACZ, writes to S3.
- [OpenFGA](https://openfga.dev/) — the authorization store behind the archive ledger.

## License

[Unlicense](./LICENSE).

## HTTP API reference

Edit the Smithy files under `model/` alongside the Fastify handlers. Run
`pnpm run smithy:format` and `pnpm run smithy`, then commit
`generated/openapi.json` with the model. The generator uses Bash, curl,
unzip, jq, shasum and Node.js. The pinned Smithy CLI includes Java.
After changing Maven dependencies, run `pnpm run smithy:lock` first and
commit `smithy-lock.json`. The existing `openapi:*` scripts are for BrowserHive.

- `pnpm run smithy:check` verifies formatting and regenerates the spec in a temporary directory.
- `pnpm run smithy:diff` compares against the latest release tag. Fetch tags first.
- `pnpm run site:check` builds the site and verifies the distributed spec and links.
- `pnpm run site:api` checks all operations in both languages after the build.
  Set `PUPPETEER_EXECUTABLE_PATH` to a local Chrome if necessary.

Keep operation IDs stable. Other projects link to
`/capture-ledger/api-reference/#operation/StartCrawl` and its Japanese equivalent
under `/capture-ledger/ja/`. Both pages use the same Japanese descriptions.
