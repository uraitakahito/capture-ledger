/**
 * `pnpm run fidelity:retry` (CAPTURE-512)。再生の確かめで失敗に終わった取り込みを、待ちへ戻す。
 *
 * 訳の語を名指す (`--error wacz-not-found`。いくつも書ける)。何も名指さなければ、失敗の数を訳の語ごとに出すだけで、
 * 何も変えない。戻すのは最も新しい確かめのバージョンの行だけで、落ちた回数を 0 から数え直す。capture-ledger の DB を直に読み書きする。
 */
import { Command } from "commander";

import { databaseUrlOption } from "../cli/database-url-option.js";
import { createKyselyClient } from "../db/kysely.js";
import { fatal } from "../logger.js";
import { failedByError, newestVersion, reopenFailed } from "./store.js";

const retry = async (opts: { databaseUrl: string; error: string[] }): Promise<void> => {
  const db = createKyselyClient(opts.databaseUrl);
  try {
    if (opts.error.length === 0) {
      const rows = await failedByError(db);
      if (rows.length === 0) console.log("失敗に終わった確かめは無い");
      for (const row of rows) {
        console.log(
          `${String(row.count)} 件: ${row.error ?? "(訳なし)"} (ビューア ${row.viewer}・判定のバージョン ${String(row.judge)})`,
        );
      }
      return;
    }
    const version = await newestVersion(db);
    if (version === undefined) {
      console.log("確かめの記録が無い");
      return;
    }
    const reopened = await reopenFailed(db, version, opts.error, new Date());
    console.log(
      `${String(reopened)} 件を待ちへ戻した (ビューア ${version.viewer}・判定のバージョン ${String(version.judge)})`,
    );
  } finally {
    await db.destroy();
  }
};

const collect = (value: string, previous: string[]): string[] => [...previous, value];

const program = new Command()
  .name("fidelity:retry")
  .description(
    "失敗に終わった再生の確かめを、訳の語を名指して待ちへ戻す (capture-ledger の DB を直に読み書きする)",
  )
  .addOption(databaseUrlOption)
  .option("--error <語>", "戻す失敗の訳の語 (何度でも)。無ければ数を出すだけ", collect, [])
  .action(retry)
  .showHelpAfterError(true);

program.parseAsync(process.argv).catch(fatal);
