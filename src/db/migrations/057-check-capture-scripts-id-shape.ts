/**
 * 057-check-capture-scripts-id-shape
 *
 * 登録済みの capture script の id を、ts-compile-service の `ScriptId` と同じ形 (英小文字で始まる英小文字・数字・`-`・
 * 64 字まで) に縛る (CAPTURE-611)。
 *
 * ## なぜ
 *
 * `017` の CHECK は「空でなく、前後に空白が無い」だけで、字を縛らなかった。クロールの変換の段 (capture-scheduler の
 * `compile_scripts`) は capture scripts を id ごと ts-compile-service へ送り、ts-compile-service は形の外の id を断る。
 * 形の外の id は登録できても走らず、`scripts` を書かずに始めたクロールは有効な id をみな走らせるので、1 つで
 * そのクロールがみな変換の段で落ちる。ASCII の外の id は、capture-workbench と capture-deck の読む画面でも読めない。
 * 登録の CLI (`catalogIdRefusal`) が DB に届く前に読める文で断り、これは手の INSERT にも効く最後の守り。
 *
 * `017` の CHECK はそのまま残す (この形に含まれるが、名の付いた制約を消すと戻しの手が増える)。
 *
 * ## 形の外の行が在れば止まる
 *
 * 在る行を黙って書き換えると、クロールの行の写し (`crawls.capture_scripts`) とアーカイブの id から辿れなくなる。
 * `NOT VALID` で足して在る行を残すと、Postgres は在る行の UPDATE にも制約を当てるので、その行は `disable` も
 * `import` の書き換えも落ち、外す手が塞がる。なので `043` と同じく、数と先頭の id を出して投げ、何も変えない
 * (Kysely は Postgres では migrate の 1 回をまるごと transaction の中で流す)。
 *
 * ## 鍵
 *
 * 先に ACCESS EXCLUSIVE を取ってから数える (CHECK を足すのにも同じ鍵が要る)。数えた後に形の外の id を書く隙を
 * 作らない。長く走る問い合わせが表を読んでいたら、5 秒で諦めて落ちる。落ちても何も変わらないので、待って打ち直す。
 */
import type { Kysely } from "kysely";
import { sql } from "kysely";

/** 鍵を取り、鍵の待ちを既定に戻す (`043` と同じ。`set local` が後に続く migration に効かないように)。 */
const lockCaptureScripts = async (db: Kysely<unknown>): Promise<void> => {
  await sql`set local lock_timeout = '5s'`.execute(db);
  await sql`lock table capture_scripts in access exclusive mode`.execute(db);
  await sql`set local lock_timeout to default`.execute(db);
};

export const up = async (db: Kysely<unknown>): Promise<void> => {
  await lockCaptureScripts(db);

  const { rows } = await sql<{ bad: string; ids: string[] | null }>`
    select count(distinct id)::text as bad,
           (array_agg(distinct id order by id))[1:5]::text[] as ids
      from capture_scripts
     where id !~ '^[a-z][a-z0-9-]*$' or length(id) > 64`.execute(db);
  const bad = Number(rows[0]?.bad ?? "0");
  if (bad > 0) {
    throw new Error(
      `capture_scripts has ${String(bad)} id(s) outside ^[a-z][a-z0-9-]*$ (64 characters at most) ` +
        `(first ids: ${(rows[0]?.ids ?? []).join(", ")}). Nothing was changed. ` +
        `Decide what to do with these capture scripts before migrating.`,
    );
  }

  await sql`alter table capture_scripts add constraint capture_scripts_id_shape
    check (id ~ '^[a-z][a-z0-9-]*$' and length(id) <= 64)`.execute(db);
};

export const down = async (db: Kysely<unknown>): Promise<void> => {
  await sql`alter table capture_scripts drop constraint capture_scripts_id_shape`.execute(db);
};
