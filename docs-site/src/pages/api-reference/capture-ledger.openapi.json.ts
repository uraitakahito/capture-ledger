// API リファレンス (docs-site/public/api-reference/) の Redoc が描く OpenAPI を、
// /api-reference/capture-ledger.openapi.json として配る。中身は generated/openapi.json そのもので、写しは commit しない ——
// smithy:check が model との一致を守っている生成物を、build のたびにそのまま読む (site:dev でも同じ道で配る)。
// build の出力が generated/openapi.json と同じかは scripts/check-api-docs.mjs が見る。
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { APIRoute } from "astro";

// astro は docs-site を cwd にして走る (site:build・site:dev は pnpm --filter capture-ledger-docs-site)。
// import.meta.url から辿らないのは、build の中ではこのファイルが別の場所へ束ねられて、相対の道がずれるため。
const OPENAPI = resolve(process.cwd(), "../generated/openapi.json");

export const GET: APIRoute = () =>
  new Response(readFileSync(OPENAPI, "utf8"), {
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
