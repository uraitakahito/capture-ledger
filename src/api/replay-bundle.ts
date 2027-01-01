/**
 * 合本のエンドポイント。クロールの WACZ を全部並べた `replay.json` と、そのページの行の `pages.json` を、新しいバージョンとして保管庫に書く
 * (`replay-bundle/write.ts`)。replay はそれを 1 つのアーカイブとして開き、どの WACZ のページへもリンクで行ける。
 *
 * 呼ぶのはクロールの flow で、段の報告 (`POST /api/crawls/:id/pages`) の後・索引 (`POST /api/crawls/:id/index`) の
 * 前。作り直しは `pnpm run replay-bundle:rebuild` (同じ関数を DB と保管庫に直に)。
 *
 * ## 答えは 200 だけ (認可と形の誤りを除く)
 *
 * **保管庫に書けなくても 200** で、`error` に理由を入れ、`crawls.replay_bundle_error` にも残す。合本は撮った物から
 * 作る派生物で、flow の段を誤りにするとクロールが failed になり、次の段が既に出ているときに状態が食い違う。
 * 401・404・400 は索引のエンドポイントと同じ (身元が無い・`can_submit` が無い・id や本文の形が違う)。クロールが無ければ 404
 * (置き場の鍵に組織が要る)。DB に届かないときだけ 500。
 *
 * ## 終わったクロールの合本には署名する (CAPTURE-61)
 *
 * 署名の設定が在り (`config/signer.ts`)、クロールが終わっていて、未検めの WACZ が残っていなければ、`replay.json` の
 * sha256 に wacz-signer の署名を貰って検め、同じ置き場に `replay-digest.json` を書く。答えの `signed`・`digestKey`・
 * `signError` がその結末。**署名が付かなくても 200** —— 合本は書き、理由を `signError` と
 * `crawls.replay_bundle_sign_error` に残す (書けない時と同じ考え)。
 *
 * ## 本文は `{depth}` だけ
 *
 * flow の段の深さで、`replay.json` に記録するだけ。**バージョンではない** —— バージョンは作るたびに capture-ledger が払い出す (作り直しで同じ
 * 深さを 2 度書くため)。どの WACZ を入れるかも呼ぶ側に言わせない —— capture-ledger の `archives.crawl_id` が知っている
 * (索引のエンドポイントと同じ線引き)。
 *
 * ## 1 つの WACZ に包んで落とす (CAPTURE-33)
 *
 * `GET /api/crawls/:id/replay-bundle/wacz` は、合本の 1 つのバージョンを 1 つの WACZ (`multi-wacz-package`) に包んで流す
 * (`replay-bundle/package.ts`)。人に渡す file で、今の再生は置き換えない。
 *
 * - **使える人:** `can_submit` に加えて、入る WACZ の**全部**に `can_view` を訊く (`mayViewAllArchives`)。1 本でも
 *   閲覧権限がなければ 404 で、何が足りないか・鍵・数を言わない。
 * - **枠:** 撮る仕事と同じ process なので、同時に流すのは全体で `downloadSlots` 本・1 人 1 本 (超えたら 503)。受け手が
 *   読まずに止まれば (`stallMs`)・保管庫が止まれば (`storeStallMs`)・束の大きさに比べて長く掛かれば (`streamAllowanceMs`)、
 *   接続を切って枠を空ける。HEAD は頭だけを返し、流さない。
 * - **切れた file を完成に見せない:** `Content-Length` を先に出し、途中の誤り (WACZ の hash・長さの違い・保管庫の失敗)
 *   では答えを閉じずに接続を壊す。受け手の download は失敗になる。
 */
import type { FastifyInstance } from "fastify";
import type { Kysely } from "kysely";
import type { S3Client } from "@aws-sdk/client-s3";
import type { OpenFgaClient } from "@openfga/sdk";
import type { Database } from "../db/database.js";
import type { IdentityResolver } from "./identity.js";
import { maySubmit, unauthorized } from "./authorization.js";
import type { UninspectedArchive } from "../replay-bundle/inspect.js";
import type { ReplayBundleSigner } from "../replay-bundle/sign.js";
import { writeReplayBundle } from "../replay-bundle/write.js";
import { planBundlePackage, streamBundlePackage } from "../replay-bundle/package.js";
import { mayViewAllArchives } from "./archive-visibility.js";
import type { DownloadSlots } from "./download-slots.js";
import { UUID } from "./uuid.js";

export interface ReplayBundleRouteDeps {
  db: Kysely<Database>;
  fga: OpenFgaClient;
  s3: S3Client;
  /** 合本を書く bucket (設定の物。WACZ と同じ bucket)。 */
  bucket: string;
  resolveIdentity: IdentityResolver;
  /** 差し替える引数。試験は zip を作らずに、数え方と答えの形を見る (capture-ledger に DB の試験は無い)。 */
  inspectOne?: (archive: UninspectedArchive) => Promise<void>;
  now?: () => Date;
  /** 署名のクライアント (`replay-bundle/sign.ts`)。無ければ署名しない (設定の無い配備)。 */
  signer?: ReplayBundleSigner;
  /** 1 つの WACZ に包んで流す枠 (`download-slots.ts`)。 */
  downloadSlots: DownloadSlots;
  /** 1 つにして落とせる WACZ の本数の上限 (既定は `replay-bundle/package.ts` の `DEFAULT_MAX_MEMBERS`)。 */
  maxMembers?: number;
  /** 受け手が読まずに止まってから切るまで (ms)。 */
  stallMs?: number;
  /** 保管庫が次の chunk を返さないまま、切るまで (ms)。 */
  storeStallMs?: number;
}

/** 受け手が読まずに止まってから切るまで (既定)。 */
export const DEFAULT_STALL_MS = 60_000;
/**
 * 1 本の流しに許す長さ。10 分に、束を毎秒 1 MiB で流す時間を足す (10 MB なら約 10 分・4.5 GB なら約 82 分)。
 * 少しずつ読み続ける受け手が、枠を際限なく握らないため。
 */
export const streamAllowanceMs = (totalBytes: number): number =>
  10 * 60_000 + Math.ceil(totalBytes / (1024 * 1024)) * 1000;

export const registerReplayBundleRoutes = (
  app: FastifyInstance,
  deps: ReplayBundleRouteDeps,
): void => {
  const { db, fga, s3, bucket, resolveIdentity } = deps;

  /**
   * クロール 1 本の合本を書く。認可は段の報告・索引と同じ (`can_submit`) —— 呼ぶのは同じ flow で、書く中身は
   * 既に capture-ledger と保管庫に在る。
   */
  app.post<{ Params: { id: string }; Body: { depth: number } }>(
    "/api/crawls/:id/replay-bundle",
    {
      schema: {
        params: {
          type: "object",
          properties: { id: { type: "string", pattern: UUID } },
          required: ["id"],
        },
        body: {
          type: "object",
          additionalProperties: false,
          required: ["depth"],
          properties: { depth: { type: "integer", minimum: 0 } },
        },
      },
    },
    async (request, reply) => {
      const identity = await resolveIdentity(request);
      if (!identity) return unauthorized(reply);
      if (!(await maySubmit(fga, identity))) {
        return reply.code(404).send({ error: "not found" });
      }

      const result = await writeReplayBundle(request.params.id, request.body.depth, {
        db,
        s3,
        bucket,
        ...(deps.inspectOne && { inspectOne: deps.inspectOne }),
        ...(deps.now && { now: deps.now }),
        ...(deps.signer && { signer: deps.signer }),
      });
      if (result === undefined) return reply.code(404).send({ error: "not found" });
      return reply.code(200).send(result);
    },
  );

  /**
   * 合本の 1 つのバージョンを 1 つの WACZ に包んで流す (CAPTURE-33)。`rev` を省けば capture-ledger が今指すバージョン。
   */
  app.get<{ Params: { id: string }; Querystring: { rev?: number } }>(
    "/api/crawls/:id/replay-bundle/wacz",
    {
      schema: {
        params: {
          type: "object",
          properties: { id: { type: "string", pattern: UUID } },
          required: ["id"],
        },
        querystring: {
          type: "object",
          additionalProperties: false,
          properties: { rev: { type: "integer", minimum: 1 } },
        },
      },
    },
    async (request, reply) => {
      const identity = await resolveIdentity(request);
      if (!identity) return unauthorized(reply);
      if (!(await maySubmit(fga, identity))) {
        return reply.code(404).send({ error: "not found" });
      }
      const release = deps.downloadSlots.acquire(identity.subject);
      if (release === undefined) {
        return reply.code(503).header("retry-after", "30").send({
          error: "busy",
          message: "another download of a crawl as one WACZ is still running",
          hint: "wait for it to finish, then try again",
        });
      }
      let handedOver = false;
      try {
        const planned = await planBundlePackage(
          { db, s3, bucket },
          request.params.id,
          request.query.rev,
          {
            ...(deps.maxMembers === undefined ? {} : { maxMembers: deps.maxMembers }),
            // 本数・大きさ・保管庫との食い違いを言う前に、入る WACZ の全部に閲覧権限があるか
            authorize: (archiveIds) => mayViewAllArchives(fga, identity, archiveIds),
          },
        );
        if (planned.kind === "not-found") {
          if (planned.detail !== undefined) {
            request.log.warn(
              { crawlId: request.params.id, detail: planned.detail },
              "replay bundle cannot be packed",
            );
          }
          return await reply.code(404).send({ error: "not found" });
        }
        if (planned.kind === "too-many") {
          return await reply.code(413).send({
            error: "too many WACZ",
            message: `the bundle holds ${String(planned.members)} WACZ; one file holds at most ${String(planned.limit)}`,
            hint: "a viewer opens every WACZ of the file up front, so a larger file is too slow to open",
          });
        }
        if (planned.kind === "mismatch") {
          request.log.warn(
            { crawlId: request.params.id, detail: planned.detail },
            "replay bundle cannot be packed",
          );
          return await reply.code(502).send({
            error: "store and ledger disagree",
            message: "the store does not hold the WACZ the bundle names",
            hint: "rebuild the bundle (pnpm run replay-bundle:rebuild) and try again",
          });
        }
        const bundle = planned.bundle;
        const headers = {
          "content-type": "application/wacz+zip",
          "content-length": String(bundle.total),
          "content-disposition": `attachment; filename="${bundle.filename}"`,
          "cache-control": "no-store",
        };
        // HEAD は頭だけ。流すと、受け手が何も受けないまま保管庫を読み切り、枠を握る。Fastify に任せると空の答えの
        // Content-Length を 0 に書き替えるので、素の答えに頭を書く
        if (request.method === "HEAD") {
          reply.hijack();
          reply.raw.writeHead(200, headers);
          reply.raw.end();
          return reply;
        }

        reply.hijack();
        handedOver = true;
        const raw = reply.raw;
        raw.writeHead(200, headers);
        const stallMs = deps.stallMs ?? DEFAULT_STALL_MS;
        const stop = new AbortController();
        const allowance = setTimeout(() => {
          stop.abort(new Error("the download took longer than its size allows"));
        }, streamAllowanceMs(bundle.total));
        const onClose = (): void => {
          stop.abort(new Error("the receiver went away"));
        };
        raw.once("close", onClose);
        // 計画の間 (HEAD を打つ間) に受け手が切れていれば、close はもう出た後で、来ない
        if (raw.destroyed || request.raw.destroyed || raw.socket?.destroyed !== false) onClose();
        void (async () => {
          try {
            for await (const chunk of streamBundlePackage({ db, s3, bucket }, bundle, {
              signal: stop.signal,
              ...(deps.storeStallMs === undefined ? {} : { storeStallMs: deps.storeStallMs }),
            })) {
              stop.signal.throwIfAborted();
              if (!raw.write(chunk)) await drained(raw, stallMs, stop.signal);
            }
            raw.end();
          } catch (cause) {
            request.log.warn(
              { crawlId: bundle.crawlId, rev: bundle.rev, err: (cause as Error).message },
              "download of a crawl as one WACZ was cut",
            );
            // 答えを閉じずに壊す: 受け手は Content-Length より短い物を、完成した file にしない
            raw.destroy();
          } finally {
            clearTimeout(allowance);
            raw.removeListener("close", onClose);
            stop.abort(new Error("done"));
            release();
          }
        })();
        return reply;
      } finally {
        if (!handedOver) release();
      }
    },
  );
};

/** 書き手の溜まりが捌けるのを待つ。`stallMs` 捌けなければ・止めの合図が来れば (接続が切れたも) 投げる。 */
const drained = (raw: NodeJS.WritableStream, stallMs: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    // 受け手が先に切れていれば、close はもう出た後で、来ない
    if (signal.aborted) {
      reject(signal.reason instanceof Error ? signal.reason : new Error("aborted"));
      return;
    }
    const done = (error?: Error): void => {
      clearTimeout(timer);
      raw.removeListener("drain", onDrain);
      signal.removeEventListener("abort", onAbort);
      if (error) reject(error);
      else resolve();
    };
    const onDrain = (): void => {
      done();
    };
    const onAbort = (): void => {
      done(signal.reason instanceof Error ? signal.reason : new Error("aborted"));
    };
    const timer = setTimeout(() => {
      done(new Error(`the receiver read nothing for ${String(stallMs)} ms`));
    }, stallMs);
    raw.once("drain", onDrain);
    signal.addEventListener("abort", onAbort, { once: true });
  });
