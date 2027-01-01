/**
 * 合本の 1 つのバージョンを 1 つの WACZ に包んで、手元の file に書く (CAPTURE-33)。
 *
 *   pnpm run replay-bundle:pack --crawl <id> [--rev <n>] --out <file>
 *
 * 落とすエンドポイント (`GET /api/crawls/:id/replay-bundle/wacz`) と同じ物 (`replay-bundle/package.ts`) を、API を通らずに
 * capture-ledger (Postgres) と保管庫 (S3) に直に当てる。アクセストークンは使わず、認可も通らない (`replay-bundle:verify` と
 * 同じ) —— AI の担当は、狭い scope で断られるエンドポイントの代わりにこれを打つ。
 *
 * **書きかけの file を残さない。** `<出力>.part` に書き、予め計った長さと同じになってから名を替える。途中で落ちたら
 * `.part` を消して終了コード 1。中の WACZ はバイトのまま入っているので、途中で切れた file は、ほかの道具 (Python の
 * zipfile など) に中の 1 本として開かれうる。書き終えたら、長さと sha256 を出す (受け取った人が照らす元)。
 */
import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { rename, rm } from "node:fs/promises";
import { once } from "node:events";
import { Command, InvalidArgumentError, Option } from "commander";
import { databaseUrlOption } from "../cli/database-url-option.js";
import { collectEnv, storageFrom } from "../config/env.js";
import { createKyselyClient } from "../db/kysely.js";
import { createS3Client } from "../archive/s3.js";
import { fatal } from "../logger.js";
import { planBundlePackage, streamBundlePackage } from "./package.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const crawlId = (raw: string): string => {
  if (!UUID.test(raw)) throw new InvalidArgumentError("クロールの id (UUID) を渡す");
  return raw;
};

const revision = (raw: string): number => {
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n < 1)
    throw new InvalidArgumentError("バージョンは 1 以上の整数");
  return n;
};

const pack = async (opts: {
  databaseUrl: string;
  crawl: string;
  rev?: number;
  out: string;
}): Promise<void> => {
  const { storage } = collectEnv((need) => ({ storage: storageFrom(need) }));
  const s3 = createS3Client(storage);
  const db = createKyselyClient(opts.databaseUrl);
  const deps = { db, s3, bucket: storage.bucket };
  try {
    const planned = await planBundlePackage(deps, opts.crawl, opts.rev);
    if (planned.kind === "not-found") {
      process.stderr.write(
        `クロール ${opts.crawl} の合本${opts.rev === undefined ? "" : ` r${String(opts.rev)}`} は無い (WACZ の無いバージョンも無い物とする)\n`,
      );
      process.exitCode = 1;
      return;
    }
    if (planned.kind === "too-many") {
      process.stderr.write(
        `合本は WACZ ${String(planned.members)} 本で、1 つにできるのは ${String(planned.limit)} 本まで (開くのが重いため)\n`,
      );
      process.exitCode = 1;
      return;
    }
    if (planned.kind === "mismatch") {
      process.stderr.write(`包めない: ${planned.detail}\n`);
      process.exitCode = 1;
      return;
    }
    const bundle = planned.bundle;
    const part = `${opts.out}.part`;
    const out = createWriteStream(part);
    const hash = createHash("sha256");
    let written = 0;
    try {
      for await (const chunk of streamBundlePackage(deps, bundle)) {
        hash.update(chunk);
        written += chunk.length;
        if (!out.write(chunk)) await once(out, "drain");
      }
      out.end();
      await once(out, "finish");
      if (written !== bundle.total)
        throw new Error(`wrote ${String(written)} bytes, not the ${String(bundle.total)} planned`);
      await rename(part, opts.out);
    } catch (cause) {
      out.destroy();
      await rm(part, { force: true });
      throw cause;
    }
    process.stdout.write(
      `書いた: ${opts.out} (クロール ${bundle.crawlId} の合本 r${String(bundle.rev)}・WACZ ${String(bundle.members.length)} 本)\n` +
        `大きさ ${String(bundle.total)} バイト・sha256 ${hash.digest("hex")}\n`,
    );
  } finally {
    await db.destroy();
  }
};

const program = new Command()
  .name("replay-bundle:pack")
  .description(
    "クロールの合本の 1 つのバージョンを、1 つの WACZ (multi-wacz-package・元の WACZ をバイトのまま) に包んで file に書く (capture-ledger の DB と保管庫を直に読む)",
  )
  .addOption(
    new Option("--crawl <id>", "このクロールの合本").argParser(crawlId).makeOptionMandatory(true),
  )
  .addOption(
    new Option("--rev <n>", "このバージョン (省けば capture-ledger が今指すバージョン)").argParser(
      revision,
    ),
  )
  .addOption(
    new Option("--out <file>", "書く file (.multi.wacz を勧める)").makeOptionMandatory(true),
  )
  .addOption(databaseUrlOption)
  .action(pack)
  .showHelpAfterError(true);

program.parseAsync(process.argv).catch(fatal);
