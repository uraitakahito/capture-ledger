/**
 * 再生の確かめ (CAPTURE-512) の結果を読むエンドポイント。確かめる周回は `fidelity/worker.ts`、SQL は `fidelity/reads.ts`。
 *
 * - `GET /api/archives/:id/fidelity`: アーカイブ 1 本の状態・判定・数。確かめない物 (設定の無い配備・決めた時刻より前の物) は
 *   `fidelity` が null
 * - `GET /api/archives/:id/fidelity/:attempt/images/:kind`: 絵 1 枚。試行の id を path に入れるので、確かめ直した後も
 *   同じ URL の絵は変わらない
 * - `GET /api/fidelity/status`: 動いているか・待ちの数。**クロールを頼める人だけ** (組織を跨いだ数なので、クロールの一覧と
 *   同じ線)
 *
 * 前の 2 つに要る権限は WACZ と同じ (`can_view`。強一貫)。閲覧権限がない・無いは、どちらも 404 で区別させない。権限を先に
 * 訊き、通らなければ DB も保管庫も読まない。
 */
import type { S3Client } from "@aws-sdk/client-s3";
import type { OpenFgaClient } from "@openfga/sdk";
import type { FastifyInstance } from "fastify";

import { getObjectBytes } from "../archive/s3.js";
import type { FidelityPicture, FidelityReads, FidelitySummary } from "../fidelity/reads.js";
import type { FidelityClockState } from "../fidelity/worker.js";
import { createChildLogger } from "../logger.js";
import { mayViewArchive } from "./archive-visibility.js";
import { maySubmit, unauthorized } from "./authorization.js";
import type { IdentityResolver } from "./identity.js";
import { sendPicture, sendStagePicture } from "./picture-reply.js";
import { UUID } from "./uuid.js";

const log = createChildLogger({ module: "api" });

/** 比べるのは、読み込みの後の絵 (capture-fidelity が決めている)。 */
const COMPARED_STAGE = "after-load";
const PICTURES: readonly FidelityPicture[] = ["capture", "replay", "diff"];

/** 確かめる配備だけが持つ物。 */
export interface FidelityDeps {
  since: Date;
  reads: FidelityReads;
  /** 周回の今の様子。 */
  state: () => FidelityClockState;
}

export interface FidelityRouteDeps {
  fga: OpenFgaClient;
  s3: S3Client;
  resolveIdentity: IdentityResolver;
  /** 設定の無い配備では無い。 */
  fidelity?: FidelityDeps | undefined;
}

/** 欄はおまけの情報なので、引けなくても一覧は答える (欄は null)。 */
export const withoutFidelity = (err: unknown): undefined => {
  log.warn({ err }, "Replay check results could not be read for a list");
};

/**
 * 一覧の行に `fidelity` の欄を足す。**`rows` は、閲覧権限のある物だけを `visible` に数える** —— 権限の無い行の欄は null。
 */
export const withFidelity = async <T extends object>(
  reads: Pick<FidelityReads, "summaries"> | undefined,
  rows: readonly T[],
  archiveOf: (row: T) => { id: string; capturedAt: Date } | undefined,
): Promise<(T & { fidelity: FidelitySummary | null })[]> => {
  const archives = rows.flatMap((row) => archiveOf(row) ?? []);
  const found =
    reads === undefined || archives.length === 0
      ? undefined
      : await reads.summaries(archives).catch(withoutFidelity);
  return rows.map((row) => ({
    ...row,
    fidelity: found?.get(archiveOf(row)?.id ?? "") ?? null,
  }));
};

export const registerFidelityRoutes = (app: FastifyInstance, deps: FidelityRouteDeps): void => {
  const { fga, s3, resolveIdentity, fidelity } = deps;
  const notFound = { error: "not found" };

  app.get<{ Params: { id: string } }>(
    "/api/archives/:id/fidelity",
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
      if (!(await mayViewArchive(fga, identity, id))) return reply.code(404).send(notFound);
      if (fidelity === undefined) return reply.code(200).send({ fidelity: null });
      const detail = await fidelity.reads.detail(id);
      if (detail === undefined) return reply.code(404).send(notFound);
      return reply.code(200).send({ fidelity: detail });
    },
  );

  app.get<{ Params: { id: string; attempt: string; kind: FidelityPicture } }>(
    "/api/archives/:id/fidelity/:attempt/images/:kind",
    {
      schema: {
        params: {
          type: "object",
          properties: {
            id: { type: "string", pattern: UUID },
            attempt: { type: "string", pattern: UUID },
            kind: { type: "string", enum: PICTURES },
          },
          required: ["id", "attempt", "kind"],
        },
      },
    },
    async (request, reply) => {
      const identity = await resolveIdentity(request);
      if (!identity) return unauthorized(reply);
      const { id, attempt, kind } = request.params;
      if (!(await mayViewArchive(fga, identity, id))) return reply.code(404).send(notFound);
      const place = await fidelity?.reads.picture(id, attempt, kind);
      if (place === undefined) return reply.code(404).send(notFound);
      if (place.kind === "record") {
        return sendStagePicture(reply, s3, id, COMPARED_STAGE, place);
      }
      let picture: Buffer | undefined;
      try {
        picture = await getObjectBytes(s3, place.bucket, place.objectKey);
      } catch (err) {
        log.warn({ err, archiveId: id, kind }, "A replay check picture could not be read");
        return reply.code(502).send({ error: "storage unreachable" });
      }
      if (picture === undefined) return reply.code(404).send(notFound);
      return sendPicture(reply, picture);
    },
  );

  app.get("/api/fidelity/status", async (request, reply) => {
    const identity = await resolveIdentity(request);
    if (!identity) return unauthorized(reply);
    if (!(await maySubmit(fga, identity))) return reply.code(404).send(notFound);
    if (fidelity === undefined) {
      return reply.code(200).send({
        enabled: false,
        since: null,
        version: null,
        reachable: null,
        chromium: null,
        lastRound: null,
        waiting: 0,
        failed: 0,
      });
    }
    const { reachable, chromium, lastRound } = fidelity.state();
    const { version, waiting, failed } = await fidelity.reads.counts();
    return reply.code(200).send({
      enabled: true,
      since: fidelity.since,
      version,
      reachable,
      chromium,
      lastRound,
      waiting,
      failed,
    });
  });
};
