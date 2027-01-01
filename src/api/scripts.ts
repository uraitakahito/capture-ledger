/**
 * Capture scripts を読むエンドポイント。**一覧は身元だけ、中身は 1 つのバージョンのエンドポイント。**
 *
 * | エンドポイント | 返すもの |
 * | --- | --- |
 * | `GET /api/capture-scripts` | 有効な各 id の最新バージョンの身元と対象サイトと宣言 (サイト用の capture scripts も。何も指定しないクロールが走らせるのは、対象サイトの無い物と起点に合う物) |
 * | `GET /api/capture-scripts/:id/versions` | 1 つの id のバージョンの並び (新しい順)。**source は返さない** |
 * | `GET /api/capture-scripts/:id/versions/:version` | 1 つのバージョンを丸ごと (source・渡す値・対象サイト・宣言・有効か・取り込んだ時刻) |
 * | `GET /api/host-types` | 受け皿 `__bh` の型のいちばん新しいバージョン (読む人に見せる写し。`020`) |
 * | `POST /api/capture-scripts/check` | 書きかけの TS の変数の宣言と誤り。行を立てない。capture-workbench が欄を作るのに使う |
 *
 * 一覧が身元と対象サイトと宣言と、アーカイブに残す物 (`id` / `version` / `phase` / `sha256` / `sites` / `params` / `archive`) だけなのは、何が走るかを知るのに
 * 要るのが「どれのどのバージョンか」「どの起点で走るか」「どの値を読むか」だから。workbench は `params` で、新しいクロールの
 * 画面に変数の欄を並べる (`024`)。中身は 1 つのバージョンのエンドポイント・`pnpm run capture-scripts show`・アーカイブ (`behaviors/custom.jsonl`。
 * phase が preload の物は `preload/scripts.jsonl`。どちらも変換後の JS) に在る。1 つのバージョンのエンドポイントは**有効かどうかを見ない** —— 無効なバージョンも、過去のクロールが
 * 走らせた物で、読み返す相手になる。
 *
 * ## なぜ顔ぶれのエンドポイントが要るのか
 *
 * 登録済みの capture scripts が無いと、クロールはページの中で何も走らせない —— スクロールも遅延読み込みも
 * 起きないまま、`complete: true` のアーカイブが出る。`POST /api/crawls` はそれを
 * 400 で止めるが、**止まるのは頼んだ後**。capture-scheduler の `doctor` は
 * 「全部 ✓ なら、クロールを始めれば最後まで走る設定になっている」と名乗っているので、
 * 頼む前に空かどうかを言えなければ、その約束が嘘になる。
 *
 * 一覧は `pickable(db)` —— 各 id に 1 行、既定で走るバージョン（有効なバージョンの中の最新）か、無ければ最新バージョンを、
 * サイト用の capture scripts（対象サイトのある物。`021`）も含めて返す。`enabled` が既定に入るかで、既定に入らない物
 * （カタログの `default: false`）も名指しすれば走るので載せる。既定で走るのは `enabled` の物のうち対象サイトの無い物と、
 * 起点に合う物で、選ぶのはクロールを始めるときの `resolveScripts`（起点を見る）。workbench はこの一覧で対象サイトと
 * `enabled` を見せ、新しいクロールの画面で同じ決まりのとおりに選ぶ。`enabled` の物が 1 つも無いときや、対象サイトのある
 * 物しか無いときは、一覧が空でなくても既定が空になる（クロールは 400）—— 頼む前に言えるのは「`enabled` の物が在る」まで。
 *
 * ## 認可
 *
 * 全部 `POST /api/crawls` と同じ `maySubmit` —— **始められる者だけが、何が走るかを見られる。**
 * 許可が無い者には、**何も無い時と同じ答え**を返す (在ることを漏らさない)。名指しの無い一覧 (集まりの頭。
 * `GET /api/capture-scripts`) は 200 の空で、`/api/crawls`・`/api/schedules`・`/api/archives` と同じ。名指す物と、
 * その下の一覧・検査・書き込み (バージョンの並び・1 つのバージョン・受け皿の型・`POST /api/capture-scripts/check`) は 404 で、
 * `GET /api/crawls/:id` とその下と同じ (CAPTURE-524)。
 */
import { createHash } from "node:crypto";

import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { OpenFgaClient } from "@openfga/sdk";
import type { Kysely } from "kysely";
import type { Database } from "../db/database.js";
import type { IdentityResolver } from "./identity.js";
import { maySubmit, unauthorized } from "./authorization.js";
import { listScripts, pickable, readHostTypes, readScript } from "../scripts/store.js";
import { TsCompileUnreachable, type TsCompile } from "../scripts/ts-compile.js";

export interface ScriptsRouteDeps {
  db: Kysely<Database>;
  fga: OpenFgaClient;
  resolveIdentity: IdentityResolver;
  /** 型の検査のクライアント。無ければ `POST /api/capture-scripts/check` を出さない。 */
  tsCompile?: TsCompile;
}

/** 検査のエンドポイントが受ける本文の上限。`POST /api/crawls` の上限と同じ 1 MiB。 */
const CHECK_BODY_LIMIT = 1024 * 1024;

/** 登録済みの capture script の id。綴りは `capture_scripts` の表の CHECK (`017`) が決めるので、ここは空でないことだけを見る */
const ID = { type: "string", minLength: 1 } as const;

/** 書きかけの TS を検める本文。 */
interface CheckBody {
  source: string;
  phase: "preload" | "behavior";
}

export const registerScriptsRoute = (app: FastifyInstance, deps: ScriptsRouteDeps): void => {
  const { db, fga, resolveIdentity, tsCompile } = deps;

  /** 名乗りが無ければ 401、始められなければ `refuse` (既定は 404。何も無い時と同じ答え) を返して false。 */
  const allowed = async (
    request: FastifyRequest,
    reply: FastifyReply,
    refuse: (reply: FastifyReply) => FastifyReply = (r) => r.code(404).send({ error: "not found" }),
  ): Promise<boolean> => {
    const identity = await resolveIdentity(request);
    if (!identity) {
      await unauthorized(reply);
      return false;
    }
    if (!(await maySubmit(fga, identity))) {
      await refuse(reply);
      return false;
    }
    return true;
  };

  app.get("/api/capture-scripts", async (request, reply) => {
    // 始められなければ、登録が無い時と同じ 200 の空 (ほかの一覧と同じ)
    if (!(await allowed(request, reply, (r) => r.code(200).send({ scripts: [] })))) return reply;

    // 各 id に 1 行 (サイト用の capture scripts も、既定に入らない物も)。既定で走るのは enabled の物のうち、対象サイトの無い物と起点に合う物
    const scripts = await pickable(db);
    return reply.code(200).send({
      scripts: scripts.map(
        ({ id, version, phase, sha256, sites, params, archive, enabled, category }) => ({
          id,
          version,
          phase,
          sha256,
          sites,
          params,
          archive,
          enabled,
          // 分類 (`054`。t-pj3r)。無ければ null (分類なし)。workbench が「ほかから選ぶ」をこれで畳む
          category,
        }),
      ),
    });
  });

  /** 1 つの id のバージョン。新しい順。**source は返さない**（読むのは 1 つのバージョンのエンドポイント）。無い id は 404。 */
  app.get<{ Params: { id: string } }>(
    "/api/capture-scripts/:id/versions",
    {
      schema: {
        params: { type: "object", properties: { id: ID }, required: ["id"] },
      },
    },
    async (request, reply) => {
      if (!(await allowed(request, reply))) return reply;

      const rows = await listScripts(db, { allVersions: true, id: request.params.id });
      if (rows.length === 0) return reply.code(404).send({ error: "not found" });
      return reply.code(200).send({
        id: request.params.id,
        versions: rows.map(
          ({ version, phase, sha256, sites, params, archive, enabled, bytes, createdAt }) => ({
            version,
            phase,
            sha256,
            sites,
            params,
            archive,
            enabled,
            bytes,
            createdAt,
          }),
        ),
      });
    },
  );

  /**
   * 1 つのバージョンを丸ごと。**有効かどうかは見ない**（`readScript`）。バージョンは 1 以上の整数で、数でなければ
   * 許可を見る前に 400。
   */
  app.get<{ Params: { id: string; version: number } }>(
    "/api/capture-scripts/:id/versions/:version",
    {
      schema: {
        params: {
          type: "object",
          properties: { id: ID, version: { type: "integer", minimum: 1 } },
          required: ["id", "version"],
        },
      },
    },
    async (request, reply) => {
      if (!(await allowed(request, reply))) return reply;

      const script = await readScript(db, request.params.id, request.params.version);
      if (script === undefined) return reply.code(404).send({ error: "not found" });
      return reply.code(200).send(script);
    },
  );

  /** いちばん新しい受け皿の型。`capture-scripts import` が 1 度も型を読んでいなければ 404。 */
  app.get("/api/host-types", async (request, reply) => {
    if (!(await allowed(request, reply))) return reply;

    const types = await readHostTypes(db);
    if (types === undefined) return reply.code(404).send({ error: "not found" });
    return reply.code(200).send(types);
  });

  /**
   * 書きかけの TS を読む。**行を立てず、値も受けない。** 名前を渡さずに検査するので、必須の変数の誤り (`BH0001`) は
   * 答えから除く —— 書いている最中の「まだ渡していない」は誤りではない。workbench はこの宣言から欄を作る。
   */
  if (tsCompile !== undefined) {
    const checkOptions = {
      bodyLimit: CHECK_BODY_LIMIT,
      schema: {
        body: {
          type: "object",
          properties: {
            source: { type: "string" },
            phase: { type: "string", enum: ["preload", "behavior"] },
          },
          required: ["source", "phase"],
          additionalProperties: false,
        },
      },
    };
    const check = async (
      request: FastifyRequest<{ Body: CheckBody }>,
      reply: FastifyReply,
    ): Promise<FastifyReply> => {
      if (!(await allowed(request, reply))) return reply;
      const { source, phase } = request.body;
      const id = "inline-check";
      const sha256 = createHash("sha256").update(source, "utf8").digest("hex");
      let answer;
      try {
        answer = await tsCompile.compile(
          [{ id, version: 1, phase, source, sha256, options: {} }],
          [],
        );
      } catch (err) {
        if (!(err instanceof TsCompileUnreachable)) throw err;
        request.log.warn({ err }, "ts-compile-service did not answer");
        return reply.code(503).send({ error: "ts-compile unreachable" });
      }
      return reply.code(200).send({
        params: answer.declarations[0]?.params ?? [],
        diagnostics: answer.ok ? [] : answer.diagnostics.filter((d) => d.code !== "BH0001"),
      });
    };
    // 書き込みの route は、path を字で書く (test/scope.test.ts が字で拾い、狭い scope の門の一覧と突き合わせる)
    app.post<{ Body: CheckBody }>("/api/capture-scripts/check", checkOptions, check);
  }
};
