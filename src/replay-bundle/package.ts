/**
 * 合本の 1 つのバージョンを、1 つの WACZ に包んで流す (CAPTURE-33)。人に渡す file を作る物で、今の再生 (`replay.json` を
 * capture-player が開く) は置き換えない。落とすエンドポイント (`GET /api/crawls/:id/replay-bundle/wacz`) と命令
 * (`replay-bundle:pack`) が同じ物を使う。
 *
 * ## 形
 *
 * 無圧縮 (STORE) の zip (`replay-bundle/stored-zip.ts`)。中身の順:
 *
 * 1. そのバージョンの `replay.json` の `resources` の WACZ を、`resources` の順・`name` の名で、**バイトのまま**。
 * 2. 合本の `replay.json`・`pages.json`・(在れば) `replay-digest.json`。展開すると `replay-bundle:verify --dir` が
 *    そのまま読める並び (`verify.ts` の `dirSource`)。
 * 3. 外の `datapackage.json`。`profile` は `multi-wacz-package` (wabac.js・Browsertrix の Collection の download と同じ)。
 *    `resources` は WACZ だけ —— ビューアは `resources` を全部 WACZ として開こうとするので、合本の 3 つは
 *    `capture-ledger:replayBundle` に載せる。
 *
 * **外は署名しない。** 中の WACZ の署名はバイトのまま効き、合本の署名 (`replay-digest.json`) は中で運ぶ。外の
 * `title`・名は、元の署名を引き継いだように見せない (`.browserhive.wacz` で終えず、`browserhive:capture` も書かない)。
 *
 * ## 流す前に決める・流す間に照らす
 *
 * 大きさは保管庫の HEAD で先に決め、全体の長さ (`Content-Length`) を出す。DB の `archives.wacz_bytes` と違えば、
 * 始める前に断る。流す間は、各 WACZ の sha256 を計って `replay.json` の `hash` と比べ、長さも比べる。違えば投げる ——
 * 呼ぶ側は接続を切り、取り替えられた WACZ や途中で切れた zip を、完成した物に見せない。
 *
 * ## 断る形
 *
 * 入る WACZ の全部に閲覧権限があるか (`authorize`) を、`replay.json` とアーカイブの行を読んだ直後に訊く。それより前の失敗
 * (合本が無い・壊れている・0 本のバージョン・このクロールのアーカイブの行に当たらない WACZ) と、閲覧権限がない時は、無い物と
 * 同じに断る —— 認可の前に、在るか・何本か・保管庫と食い違うかを言わない。本数が上限を超えるバージョン (`maxMembers`。
 * 開くのが重い) と、保管庫と capture-ledger の記録の食い違いは、認可の後に言う。
 */
import { createHash } from "node:crypto";
import type { Kysely } from "kysely";
import type { S3Client } from "@aws-sdk/client-s3";
import type { Database } from "../db/database.js";
import { getObjectBytes, getObjectStream, objectSize } from "../archive/s3.js";
import {
  REPLAY_DIGEST_NAME,
  replayBundleDir,
  sha256Of,
  waczKeyOf,
  type ReplayJson,
} from "./format.js";
import { planStoredZip, writeStoredZip, type StoredZipPlan } from "./stored-zip.js";

/**
 * 1 つにして落とせる WACZ の本数の、既定の上限 (CAPTURE-33 の Product Manager の決め)。ビューアは開く時に中の WACZ を
 * みな開いて索引を読むので、待ちは「本数 × 1 本の索引の重さ」に比例する。索引 300 行の作り物で、300 本の束は 1 つの
 * ページまで約 20 秒だった (計画 plan-2 と確認 confirm-2 の測り)。クロールの既定のページ数 (30) の 10 倍まで入る。
 */
export const DEFAULT_MAX_MEMBERS = 300;

/** HEAD を並べる数。 */
const HEAD_CONCURRENCY = 8;

export interface PackageDeps {
  db: Kysely<Database>;
  s3: S3Client;
  bucket: string;
}

interface PackedMember {
  /** zip の中の名 (`replay.json` の `resources[].name`)。 */
  name: string;
  key: string;
  size: number;
  /** `sha256:<hex>`。 */
  hash: string;
}

interface PackedFile {
  name: string;
  bytes: Buffer;
}

export interface BundlePackage {
  crawlId: string;
  rev: number;
  /** 落とす file の名。 */
  filename: string;
  /** 入れる WACZ のアーカイブの id (認可で全部を訊く)。 */
  archiveIds: string[];
  members: PackedMember[];
  files: PackedFile[];
  zip: StoredZipPlan;
  /** zip 全体のバイト数 (`Content-Length`)。 */
  total: number;
}

export type PlanResult =
  | { kind: "ok"; bundle: BundlePackage }
  /**
   * クロール・バージョン・合本が無い、0 本のバージョン、閲覧権限のない WACZ を含むバージョン、または認可の前に分かった食い違い
   * (認可の前は、在るか・何本かを言わない)。`detail` は log に書くだけ。
   */
  | { kind: "not-found"; detail?: string }
  | { kind: "too-many"; members: number; limit: number }
  /** 保管庫と capture-ledger の記録が食い違う (大きさ・鍵・アーカイブの行)。 */
  | { kind: "mismatch"; detail: string };

/** 落とす file の名。元の WACZ と取り違えない名にする (`.browserhive.wacz` で終えない)。 */
export const packageFilename = (crawlId: string, rev: number): string =>
  `crawl-${crawlId}-r${String(rev)}.multi.wacz`;

const isReplayJson = (value: unknown): value is ReplayJson => {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Partial<ReplayJson>;
  return (
    Array.isArray(v.resources) && typeof v.replayBundle === "object" && v.replayBundle !== null
  );
};

const mapLimit = async <T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> => {
  const out: R[] = new Array<R>(items.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
};

export interface PlanOptions {
  maxMembers?: number;
  /**
   * 入る WACZ のアーカイブの全部に閲覧権限があるか (渡すのは id)。`replay.json` とアーカイブの行を読んだ直後・本数の上限と保管庫への
   * HEAD の前に呼ぶ —— 閲覧権限のない人には、上限を超えるバージョンも・食い違うバージョンも、無い物と同じに見せる。命令 (認可を通らない)
   * は渡さない。
   */
  authorize?: (archiveIds: readonly string[]) => Promise<boolean>;
}

/** 合本の 1 つのバージョンを包む計画を立てる。`rev` を省けば capture-ledger が今指すバージョン。 */
export const planBundlePackage = async (
  deps: PackageDeps,
  crawlId: string,
  rev: number | undefined,
  options: PlanOptions = {},
): Promise<PlanResult> => {
  const { db, s3, bucket } = deps;
  const limit = options.maxMembers ?? DEFAULT_MAX_MEMBERS;
  const crawl = await db
    .selectFrom("crawls")
    .select(["orgId", "replayBundleRev"])
    .where("id", "=", crawlId)
    .executeTakeFirst();
  if (crawl === undefined) return { kind: "not-found" };
  const chosen = rev ?? crawl.replayBundleRev;
  if (chosen === null) return { kind: "not-found" };

  const dir = replayBundleDir(crawl.orgId, crawlId, chosen);
  const replayBytes = await getObjectBytes(s3, bucket, `${dir}/replay.json`);
  if (replayBytes === undefined) return { kind: "not-found" };
  let replay: unknown;
  try {
    replay = JSON.parse(replayBytes.toString("utf8"));
  } catch {
    return { kind: "not-found", detail: `${dir}/replay.json is not JSON` };
  }
  if (!isReplayJson(replay))
    return { kind: "not-found", detail: `${dir}/replay.json is not a replay bundle` };
  if (replay.replayBundle.crawlId !== crawlId || replay.replayBundle.rev !== chosen) {
    return { kind: "not-found", detail: `${dir}/replay.json names another crawl or revision` };
  }
  const resources = replay.resources;
  if (resources.length === 0) return { kind: "not-found", detail: "the revision holds no WACZ" };

  const keys: string[] = [];
  for (const resource of resources) {
    const key = waczKeyOf(resource.path);
    if (key === undefined || resource.crawlId !== crawlId) {
      return { kind: "not-found", detail: `resource ${resource.name} is not a WACZ of this crawl` };
    }
    keys.push(key);
  }
  if (
    new Set(keys).size !== keys.length ||
    new Set(resources.map((r) => r.name)).size !== resources.length
  ) {
    return { kind: "not-found", detail: "a WACZ appears twice in replay.json" };
  }

  // 鍵の 1 本ずつが、このクロールのアーカイブの行に当たること。当たらない WACZ は誰の物か分からないので包まない
  const rows = await db
    .selectFrom("archives")
    .select(["id", "objectKey", "waczBytes", "waczSha256"])
    .where("crawlId", "=", crawlId)
    .where("objectKey", "in", keys)
    .execute();
  const byKey = new Map(rows.map((row) => [row.objectKey, row]));
  const archiveIds: string[] = [];
  for (const [i, resource] of resources.entries()) {
    const row = byKey.get(keys[i]!);
    // このクロールのアーカイブの行が無い WACZ は、誰の物か分からない。閲覧権限のない物と同じに、無い物として断る
    if (row === undefined)
      return { kind: "not-found", detail: `no archive of this crawl holds ${resource.name}` };
    archiveIds.push(row.id);
  }
  // 中身を読み・数を言う前に、入る WACZ の全部に閲覧権限があるか
  if (options.authorize !== undefined && !(await options.authorize(archiveIds))) {
    return { kind: "not-found" };
  }
  if (resources.length > limit) return { kind: "too-many", members: resources.length, limit };

  const pagesBytes = await getObjectBytes(s3, bucket, `${dir}/pages.json`);
  if (pagesBytes === undefined) return { kind: "mismatch", detail: `${dir}/pages.json is missing` };
  const digestBytes = await getObjectBytes(s3, bucket, `${dir}/${REPLAY_DIGEST_NAME}`);

  const sizes = await mapLimit(keys, HEAD_CONCURRENCY, (key) => objectSize(s3, bucket, key));
  const members: PackedMember[] = [];
  for (const [i, resource] of resources.entries()) {
    const key = keys[i]!;
    const row = byKey.get(key)!;
    const size = sizes[i];
    if (size === undefined)
      return { kind: "mismatch", detail: `the store has no ${resource.name}` };
    // 古い行は大きさを持たない (null)。その時は保管庫の値を使う
    if (row.waczBytes !== null && Number(row.waczBytes) !== size) {
      return {
        kind: "mismatch",
        detail: `the store holds ${String(size)} bytes of ${resource.name}, the ledger ${row.waczBytes}`,
      };
    }
    if (row.waczSha256 !== null && `sha256:${row.waczSha256}` !== resource.hash) {
      return {
        kind: "mismatch",
        detail: `replay.json and the ledger disagree on the hash of ${resource.name}`,
      };
    }
    members.push({ name: resource.name, key, size, hash: resource.hash });
  }

  const files: PackedFile[] = [
    { name: "replay.json", bytes: replayBytes },
    { name: "pages.json", bytes: pagesBytes },
    ...(digestBytes === undefined ? [] : [{ name: REPLAY_DIGEST_NAME, bytes: digestBytes }]),
  ];
  const builtAt = new Date(replay.replayBundle.builtAt);
  const modifiedAt = Number.isNaN(builtAt.getTime()) ? new Date(0) : builtAt;
  const datapackage = Buffer.from(
    `${JSON.stringify(
      {
        profile: "multi-wacz-package",
        wacz_version: "1.1.1",
        title: `クロール ${crawlId.slice(0, 8)} の合本 r${String(chosen)} を包んだ物（元の WACZ ${String(members.length)} 本・外は署名なし）`,
        software: "capture-ledger",
        created: modifiedAt.toISOString(),
        resources: members.map((m) => ({
          name: m.name,
          path: m.name,
          hash: m.hash,
          bytes: m.size,
        })),
        "capture-ledger:replayBundle": {
          crawlId,
          rev: chosen,
          files: files.map((f) => ({
            path: f.name,
            hash: sha256Of(f.bytes),
            bytes: f.bytes.length,
          })),
        },
      },
      null,
      2,
    )}\n`,
  );
  files.push({ name: "datapackage.json", bytes: datapackage });

  const zip = planStoredZip(
    [
      ...members.map((m) => ({ name: m.name, size: m.size })),
      ...files.map((f) => ({ name: f.name, size: f.bytes.length })),
    ],
    modifiedAt,
  );
  return {
    kind: "ok",
    bundle: {
      crawlId,
      rev: chosen,
      filename: packageFilename(crawlId, chosen),
      archiveIds,
      members,
      files,
      zip,
      total: zip.total,
    },
  };
};

/**
 * 計画どおりに zip を流す。WACZ の sha256 か長さが計画と違えば投げる (呼ぶ側は接続を切る・書きかけの file を消す)。
 */
export interface StreamOptions {
  /** 止めの合図。保管庫からの読みに渡す (切った後に、読みを残さない)。 */
  signal?: AbortSignal;
  /** 保管庫が次の chunk を返さないまま、この ms を過ぎたら投げる。 */
  storeStallMs?: number;
}

/** 保管庫が次の chunk を返すまで待つ。`ms` を過ぎたら・止めの合図が来たら投げる。 */
const nextWithin = async <T>(
  iterator: AsyncIterator<T>,
  ms: number,
  signal: AbortSignal | undefined,
): Promise<IteratorResult<T>> => {
  let timer: NodeJS.Timeout | undefined;
  let onAbort: (() => void) | undefined;
  try {
    return await Promise.race([
      iterator.next(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`the store sent nothing for ${String(ms)} ms`));
        }, ms);
        if (signal !== undefined) {
          onAbort = () => {
            reject(signal.reason instanceof Error ? signal.reason : new Error("aborted"));
          };
          if (signal.aborted) onAbort();
          else signal.addEventListener("abort", onAbort, { once: true });
        }
      }),
    ]);
  } finally {
    clearTimeout(timer);
    if (onAbort !== undefined) signal?.removeEventListener("abort", onAbort);
  }
};

/** 保管庫が止まったとみなすまで (既定)。 */
export const DEFAULT_STORE_STALL_MS = 60_000;

export async function* streamBundlePackage(
  deps: PackageDeps,
  bundle: BundlePackage,
  options: StreamOptions = {},
): AsyncGenerator<Buffer> {
  const { s3, bucket } = deps;
  const storeStallMs = options.storeStallMs ?? DEFAULT_STORE_STALL_MS;
  const open = async function* (index: number): AsyncGenerator<Uint8Array> {
    const member = bundle.members[index];
    if (member === undefined) {
      const file = bundle.files[index - bundle.members.length];
      if (file === undefined) throw new Error(`no entry ${String(index)}`);
      yield file.bytes;
      return;
    }
    const body = await getObjectStream(s3, bucket, member.key, options.signal);
    if (body === undefined) throw new Error(`the store lost ${member.name} while packing`);
    const hash = createHash("sha256");
    const iterator = body[Symbol.asyncIterator]() as AsyncIterator<Buffer>;
    try {
      for (;;) {
        const next = await nextWithin(iterator, storeStallMs, options.signal);
        if (next.done === true) break;
        hash.update(next.value);
        yield next.value;
      }
    } finally {
      body.destroy();
    }
    if (`sha256:${hash.digest("hex")}` !== member.hash) {
      throw new Error(`${member.name} in the store is not the WACZ replay.json names`);
    }
  };
  yield* writeStoredZip(bundle.zip, open);
}
