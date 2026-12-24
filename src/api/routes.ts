/**
 * Policy Enforcement Point —— 認可を実際に強制する 1 点。
 *
 * S3 は署名しか見ないので、URL に署名した瞬間に判断は済んでいて、取り消せない。
 * つまり `presignArchive` の直前の 1 行が、認可を強制できる唯一の場所になる ——
 * 他の検査はすべて助言でしかない。ここでは、直前に Check を置かずに URL を配って
 * はならない。
 */
import type { FastifyInstance } from "fastify";
import type { S3Client } from "@aws-sdk/client-s3";
import type { OpenFgaClient } from "@openfga/sdk";
import type { Kysely } from "kysely";
import type { Database } from "../db/database.js";
import type { IdentityResolver } from "./identity.js";
import { DEFAULT_EXPIRES_IN_SECONDS, presignArchive } from "./presign.js";
import { maySubmit, unauthorized } from "./authorization.js";
import { mayViewArchive, viewableArchiveIds } from "./archive-visibility.js";
import { screenshotOf } from "./stage-screenshot.js";
import {
  ARCHIVE_LIST_QUERYSTRING,
  archiveListQuery,
  archiveRowsQuery,
  asksFiltered,
  pageOf,
  type ArchiveListQuery,
} from "./archive-list.js";
import { getObjectRange } from "../archive/s3.js";
import { CAPTURE_SCRIPTS_STAGE } from "../archive/stage-name.js";
import { pictureOf, ScreenshotRecordError } from "../archive/stage-screenshots.js";
import { PICTURE_MAX_BYTES } from "../archive/webp.js";
import { createChildLogger } from "../logger.js";
import { UUID } from "./uuid.js";

const log = createChildLogger({ module: "api" });

export interface RouteDeps {
  db: Kysely<Database>;
  fga: OpenFgaClient;
  s3: S3Client;
  resolveIdentity: IdentityResolver;
}

/** 返せる時点 (BrowserHive WACZ Profile の `#screenshots`)。 */
const SCREENSHOT_STAGES = ["after-load", CAPTURE_SCRIPTS_STAGE];

/** 絵のレコード (gzip の member) の長さの上限。絵の上限に、WARC の見出しと gzip のぶんを足す。 */
const SCREENSHOT_MEMBER_MAX_BYTES = PICTURE_MAX_BYTES + 64 * 1024;

/**
 * 絵をブラウザに覚えさせる長さ。署名付き URL の寿命 (`api/presign.ts`) と同じ —— 閲覧権限を外した後も、
 * この秒数だけはブラウザに残る。WACZ は書き換わらないので、同じ URL の絵は変わらない (`immutable`)。
 */
const SCREENSHOT_CACHE_SECONDS = DEFAULT_EXPIRES_IN_SECONDS;

/** 一覧と 1 本の GET の行の形。 */
const listedArchiveOf = (
  a: {
    id: string;
    taskId: string;
    sourceUrl: string;
    labels: string[];
    waczComplete: boolean | null;
    capturedAt: Date;
    objectKey: string;
  } & Parameters<typeof screenshotOf>[0],
) => ({
  id: a.id,
  taskId: a.taskId,
  sourceUrl: a.sourceUrl,
  labels: a.labels,
  waczComplete: a.waczComplete,
  capturedAt: a.capturedAt,
  objectKey: a.objectKey,
  screenshot: screenshotOf(a),
});

export const registerRoutes = (app: FastifyInstance, deps: RouteDeps): void => {
  const { db, fga, s3, resolveIdentity } = deps;

  /**
   * アーカイブ 1 本に対して署名付き URL を発行する。
   *
   * 拒否は 403 ではなく 404 で答える。403 は「この id は実在するアーカイブを
   * 指している」ことを確認してしまい、それはまさに列挙を試みる側が欲しい情報 ——
   * OWASP API1:2023 (Broken Object Level Authorization) が警告している漏れ。
   * 「閲覧権限がない」と「存在しない」は区別が付いてはならない。
   */
  app.post<{ Params: { id: string } }>(
    "/api/archives/:id/url",
    {
      // 形式の検査は認可より前。UUID でない id は FGA が結果的に弾いていたが、
      // それは認可の副作用であって入力の検査ではない —— モデルを変えれば消える。
      schema: {
        params: {
          type: "object",
          properties: { id: { type: "string", pattern: UUID } },
          required: ["id"],
        },
      },
    },
    async (request, reply) => {
      const identity = await resolveIdentity(request);
      if (!identity) return unauthorized(reply);

      const { id } = request.params;

      // **強一貫で訊く。** ここで配る URL は寿命の間ずっと有効なので、古い許可を
      // 使ってはいけない。理由は `archive-visibility.ts` に書いてある。
      if (!(await mayViewArchive(fga, identity, id))) {
        log.info({ subject: identity.subject, archiveId: id }, "Denied");
        return reply.code(404).send({ error: "not found" });
      }

      const location = await db
        .selectFrom("archives")
        .select(["bucket", "objectKey"])
        .where("id", "=", id)
        .executeTakeFirst();

      // モデル上は許されているが capture-ledger に無い: tuple がアーカイブより長生きした場合。
      // 同じ 404 —— 署名する相手が無い。
      if (!location) {
        log.warn({ archiveId: id }, "Check allowed an archive that is not in the ledger");
        return reply.code(404).send({ error: "not found" });
      }

      const signed = await presignArchive(s3, location);
      log.info({ subject: identity.subject, archiveId: id }, "Signed URL issued");
      return reply.code(200).send(signed);
    },
  );

  /**
   * この呼び出し元に閲覧権限のあるアーカイブを、新しい順に並べる。
   *
   * SQL でページを切ってから、そのページについて訊く。`ListObjects` なら同じ問いに
   * 1 回で答えられるが、上限があり (既定で 1,000 件)、蓄積が増えるほど高くつく。
   * こちらはページの大きさに比例したままでいられる。
   *
   * 一貫性は既定のまま —— ここではキャッシュで構わない。一覧に出ることは何も
   * 与えない: どれかを取りに行くには、上の強一貫な Check を通る必要がある。
   *
   * 絞り (`url`・`since`・`until`・`complete`) と続きの印 (`next`・`beforeId`) は、クロールを頼める人だけ
   * (CAPTURE-25。訳は `archive-list.ts` の頭)。頼めない人が絞りを渡したら、DB を読まずに空で答える。
   */
  app.get<{ Querystring: ArchiveListQuery }>(
    "/api/archives",
    { schema: { querystring: ARCHIVE_LIST_QUERYSTRING } },
    async (request, reply) => {
      const identity = await resolveIdentity(request);
      if (!identity) return unauthorized(reply);

      const filtered = await maySubmit(fga, identity);
      if (!filtered && asksFiltered(request.query)) {
        return reply.code(200).send({ archives: [], next: null });
      }
      const found = await archiveListQuery(db, request.query, filtered).execute();
      const { rows: page, next } = pageOf(found, filtered);

      if (page.length === 0) return reply.code(200).send({ archives: [], next });

      const allowed = await viewableArchiveIds(
        fga,
        identity,
        page.map((archive) => archive.id),
      );
      return reply.code(200).send({
        archives: page.filter((a) => allowed.has(a.id)).map(listedArchiveOf),
        next,
      });
    },
  );

  /**
   * アーカイブ 1 本の欄 (一覧の 1 行と同じ形を `archive` に。CAPTURE-25)。一覧に無い古いアーカイブを、検証や中身の画面で URL から
   * 開くため。要る権限は WACZ の鍵と同じ (`can_view`。強一貫)。閲覧権限がない・行が無いは、どちらも 404 で区別させない
   * (上の `POST /api/archives/:id/url` と同じ)。権限を先に訊き、通らなければ DB を読まない。
   */
  app.get<{ Params: { id: string } }>(
    "/api/archives/:id",
    {
      schema: {
        params: {
          type: "object",
          properties: { id: { type: "string", pattern: UUID } },
          required: ["id"],
        },
      },
    },
    async (request, reply) => {
      const identity = await resolveIdentity(request);
      if (!identity) return unauthorized(reply);

      const { id } = request.params;
      if (!(await mayViewArchive(fga, identity, id))) {
        log.info({ subject: identity.subject, archiveId: id }, "Denied");
        return reply.code(404).send({ error: "not found" });
      }
      const row = await archiveRowsQuery(db).where("archives.id", "=", id).executeTakeFirst();
      if (row === undefined) return reply.code(404).send({ error: "not found" });
      return reply.code(200).send({ archive: listedArchiveOf(row) });
    },
  );

  /**
   * アーカイブ 1 本の、節目のスクリーンショット 1 枚 (CAPTURE-432)。絵は BrowserHive WACZ の中の WARC の resource で、
   * 在り処は WACZ を検めた時に `archive_screenshots` (`041`) に覚えてある。**保管庫への Range の読み 1 本**で取り、
   * gzip を 1 つ解いて、名指しの絵か (Record-ID・時点・`image/webp`・大きさ・WebP の頭) を確かめてから返す
   * (`archive/stage-screenshots.ts` の `pictureOf`)。
   *
   * 要る権限は WACZ と同じ (`can_view`。強一貫)。断る理由は分けず 404 —— 閲覧権限がない・行が無い・残さなかった
   * 時点・位置を引けなかった時点・WACZ が保管庫に無い。前の 4 つは保管庫を読まない。読んだ物が名指しの絵でなければ 502。
   */
  app.get<{ Params: { id: string; stage: string } }>(
    "/api/archives/:id/screenshots/:stage",
    {
      schema: {
        params: {
          type: "object",
          properties: {
            id: { type: "string", pattern: UUID },
            stage: { type: "string", enum: SCREENSHOT_STAGES },
          },
          required: ["id", "stage"],
        },
      },
    },
    async (request, reply) => {
      const identity = await resolveIdentity(request);
      if (!identity) return unauthorized(reply);

      const { id, stage } = request.params;
      if (!(await mayViewArchive(fga, identity, id))) {
        log.info({ subject: identity.subject, archiveId: id }, "Denied");
        return reply.code(404).send({ error: "not found" });
      }

      const row = await db
        .selectFrom("archiveScreenshots as sh")
        .innerJoin("archives as a", "a.id", "sh.archiveId")
        .select([
          "a.bucket",
          "a.objectKey",
          "sh.waczOffset",
          "sh.waczLength",
          "sh.bytes",
          "sh.recordId",
        ])
        .where("sh.archiveId", "=", id)
        .where("sh.stage", "=", stage)
        .executeTakeFirst();
      // 行が無い・残さなかった時点・位置を引けなかった時点は、保管庫を読まずに 404
      if (row?.waczOffset == null || row.waczLength === null || row.recordId === null) {
        return reply.code(404).send({ error: "not found" });
      }
      if (
        row.waczLength > SCREENSHOT_MEMBER_MAX_BYTES ||
        (row.bytes !== null && row.bytes > PICTURE_MAX_BYTES)
      ) {
        log.warn(
          { archiveId: id, stage, length: row.waczLength },
          "Screenshot is larger than the cap",
        );
        return reply.code(502).send({ error: "screenshot too large" });
      }

      let member: Buffer | undefined;
      try {
        member = await getObjectRange(
          s3,
          row.bucket,
          row.objectKey,
          Number(row.waczOffset),
          row.waczLength,
        );
      } catch (err) {
        log.warn({ err, archiveId: id, stage }, "Screenshot could not be read from the store");
        return reply.code(502).send({ error: "storage unreachable" });
      }
      if (member === undefined) {
        log.warn({ archiveId: id, key: row.objectKey }, "The WACZ is not in the store");
        return reply.code(404).send({ error: "not found" });
      }

      let picture: Buffer;
      try {
        picture = pictureOf(member, {
          stage,
          recordId: row.recordId,
          bytes: row.bytes ?? undefined,
        });
      } catch (err) {
        if (!(err instanceof ScreenshotRecordError)) throw err;
        log.warn({ err, archiveId: id, stage }, "The recorded place does not hold the screenshot");
        return reply.code(502).send({ error: "screenshot record unreadable" });
      }
      return reply
        .code(200)
        .header("x-content-type-options", "nosniff")
        .header("content-security-policy", "sandbox")
        .header("cache-control", `private, max-age=${String(SCREENSHOT_CACHE_SECONDS)}, immutable`)
        .type("image/webp")
        .send(picture);
    },
  );

  app.get("/healthz", (_request, reply) => reply.code(200).send({ status: "ok" }));
};
