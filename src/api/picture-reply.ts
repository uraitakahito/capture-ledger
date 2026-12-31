/**
 * 絵を 1 枚返す。節目のスクリーンショット (`api/routes.ts`) と、再生の確かめの絵 (`api/fidelity.ts`) が同じ見出しで返す。
 */
import type { S3Client } from "@aws-sdk/client-s3";
import type { FastifyReply } from "fastify";

import { getObjectRange } from "../archive/s3.js";
import { pictureOf, ScreenshotRecordError } from "../archive/stage-screenshots.js";
import { PICTURE_MAX_BYTES } from "../archive/webp.js";
import { createChildLogger } from "../logger.js";
import { DEFAULT_EXPIRES_IN_SECONDS } from "./presign.js";

const log = createChildLogger({ module: "api" });

/** 絵のレコード (gzip の member) の長さの上限。絵の上限に、WARC の見出しと gzip のぶんを足す。 */
const SCREENSHOT_MEMBER_MAX_BYTES = PICTURE_MAX_BYTES + 64 * 1024;

/**
 * 絵をブラウザに覚えさせる長さ。署名付き URL の寿命 (`api/presign.ts`) と同じ —— 閲覧権限を外した後も、
 * この秒数だけはブラウザに残る。WACZ は書き換わらないので、同じ URL の絵は変わらない (`immutable`)。
 */
const SCREENSHOT_CACHE_SECONDS = DEFAULT_EXPIRES_IN_SECONDS;

export const sendPicture = (reply: FastifyReply, picture: Buffer): FastifyReply =>
  reply
    .code(200)
    .header("x-content-type-options", "nosniff")
    .header("content-security-policy", "sandbox")
    .header("cache-control", `private, max-age=${String(SCREENSHOT_CACHE_SECONDS)}, immutable`)
    .type("image/webp")
    .send(picture);

/** WACZ の中の、絵のレコード 1 つの在り処。 */
export interface StagePicturePlace {
  bucket: string;
  objectKey: string;
  waczOffset: number;
  waczLength: number;
  recordId: string;
  bytes: number | null;
}

/**
 * WACZ の中の絵を、**保管庫への Range の読み 1 本**で取り、gzip を 1 つ解いて、名指しの絵か (Record-ID・時点・
 * `image/webp`・大きさ・WebP の頭) を確かめてから返す (`archive/stage-screenshots.ts` の `pictureOf`)。
 * WACZ が保管庫に無ければ 404、読めない・名指しの絵でなければ 502。
 */
export const sendStagePicture = async (
  reply: FastifyReply,
  s3: S3Client,
  archiveId: string,
  stage: string,
  place: StagePicturePlace,
): Promise<FastifyReply> => {
  if (
    place.waczLength > SCREENSHOT_MEMBER_MAX_BYTES ||
    (place.bytes !== null && place.bytes > PICTURE_MAX_BYTES)
  ) {
    log.warn({ archiveId, stage, length: place.waczLength }, "Screenshot is larger than the cap");
    return reply.code(502).send({ error: "screenshot too large" });
  }

  let member: Buffer | undefined;
  try {
    member = await getObjectRange(
      s3,
      place.bucket,
      place.objectKey,
      place.waczOffset,
      place.waczLength,
    );
  } catch (err) {
    log.warn({ err, archiveId, stage }, "Screenshot could not be read from the store");
    return reply.code(502).send({ error: "storage unreachable" });
  }
  if (member === undefined) {
    log.warn({ archiveId, key: place.objectKey }, "The WACZ is not in the store");
    return reply.code(404).send({ error: "not found" });
  }

  let picture: Buffer;
  try {
    picture = pictureOf(member, {
      stage,
      recordId: place.recordId,
      bytes: place.bytes ?? undefined,
    });
  } catch (err) {
    if (!(err instanceof ScreenshotRecordError)) throw err;
    log.warn({ err, archiveId, stage }, "The recorded place does not hold the screenshot");
    return reply.code(502).send({ error: "screenshot record unreadable" });
  }
  return sendPicture(reply, picture);
};
