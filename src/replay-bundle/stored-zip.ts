/**
 * 無圧縮 (STORE) の zip を、中身を流しながら書く (CAPTURE-33)。合本を 1 つの WACZ に包む (`replay-bundle/package.ts`) ための
 * 部品で、ほかの zip は書かない。
 *
 * ## 大きさは先に、CRC は後に
 *
 * 中身の大きさは書き始める前に分かっている (保管庫の HEAD)。だから全体の長さも先に出せる (`planStoredZip` の `total`)。
 * 受け手は `Content-Length` と比べて、途中で切れた file を完成した物と取り違えない。CRC-32 は capture-ledger のどこにも
 * 記録が無いので、流しながら計り、entry の後ろの data descriptor に書く (一般目的ビット 3)。中央ディレクトリには
 * 全部の値が並ぶので、読み手 (yauzl・wabac.js・Python の zipfile) は中央ディレクトリから読む。
 *
 * ## ZIP64 は要る時だけ
 *
 * entry の大きさか位置が 0xFFFFFFFF 以上になる entry だけに ZIP64 の欄を付け、entry の数か中央ディレクトリが
 * 32 bit を超える時だけ ZIP64 の終わりの記録を足す。小さな束は、ZIP64 を読めない古い道具でも開ける。
 *
 * ## 同じ入力から同じバイト列
 *
 * 時刻は呼ぶ側が渡す (合本の `builtAt`)。ほかに入力に依らない値は無い。同じバージョンを 2 度落とせば、sha256 が同じ。
 */
import { crc32 } from "node:zlib";

const U32 = 0xffffffff;
const U16 = 0xffff;
/** 一般目的ビット: 3 (data descriptor に CRC と大きさ) と 11 (名は UTF-8)。 */
const FLAGS = 0x0808;

export interface StoredZipEntry {
  /** zip の中の名 (UTF-8)。 */
  name: string;
  /** 中身のバイト数。書く時にこれと違えば投げる。 */
  size: number;
}

interface PlannedEntry {
  name: Buffer;
  size: number;
  offset: number;
  /** この entry の local header と data descriptor に ZIP64 の形を使う。 */
  zip64: boolean;
  crc: number;
}

export interface StoredZipPlan {
  readonly entries: readonly PlannedEntry[];
  readonly centralStart: number;
  readonly centralLength: number;
  readonly zip64End: boolean;
  /** zip 全体のバイト数。 */
  readonly total: number;
  readonly dosTime: number;
  readonly dosDate: number;
}

const u16 = (n: number): Buffer => {
  const b = Buffer.alloc(2);
  b.writeUInt16LE(n);
  return b;
};
const u32 = (n: number): Buffer => {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n >>> 0);
  return b;
};
const u64 = (n: number): Buffer => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(BigInt(n));
  return b;
};

/** MS-DOS の日付と時刻 (UTC で読む。2 秒の刻み)。1980 年より前は 1980-01-01 にする。 */
const dosDateTime = (at: Date): { dosDate: number; dosTime: number } => {
  const year = at.getUTCFullYear();
  if (year < 1980) return { dosDate: (1 << 5) | 1, dosTime: 0 };
  return {
    dosDate: ((year - 1980) << 9) | ((at.getUTCMonth() + 1) << 5) | at.getUTCDate(),
    dosTime: (at.getUTCHours() << 11) | (at.getUTCMinutes() << 5) | (at.getUTCSeconds() >> 1),
  };
};

const localHeader = (e: PlannedEntry, plan: Pick<StoredZipPlan, "dosDate" | "dosTime">): Buffer =>
  Buffer.concat([
    u32(0x04034b50),
    u16(e.zip64 ? 45 : 20),
    u16(FLAGS),
    u16(0), // STORE
    u16(plan.dosTime),
    u16(plan.dosDate),
    u32(0), // CRC は data descriptor に
    u32(e.zip64 ? U32 : 0),
    u32(e.zip64 ? U32 : 0),
    u16(e.name.length),
    u16(e.zip64 ? 20 : 0),
    e.name,
    e.zip64 ? Buffer.concat([u16(1), u16(16), u64(0), u64(0)]) : Buffer.alloc(0),
  ]);

const descriptor = (e: PlannedEntry): Buffer =>
  Buffer.concat([
    u32(0x08074b50),
    u32(e.crc),
    e.zip64 ? u64(e.size) : u32(e.size),
    e.zip64 ? u64(e.size) : u32(e.size),
  ]);

const centralHeader = (
  e: PlannedEntry,
  plan: Pick<StoredZipPlan, "dosDate" | "dosTime">,
): Buffer => {
  const bigSize = e.size >= U32;
  const bigOffset = e.offset >= U32;
  const fields: Buffer[] = [];
  if (bigSize) fields.push(u64(e.size), u64(e.size));
  if (bigOffset) fields.push(u64(e.offset));
  const extra =
    fields.length > 0
      ? Buffer.concat([u16(1), u16(fields.length * 8), ...fields])
      : Buffer.alloc(0);
  return Buffer.concat([
    u32(0x02014b50),
    u16(45),
    u16(e.zip64 ? 45 : 20),
    u16(FLAGS),
    u16(0),
    u16(plan.dosTime),
    u16(plan.dosDate),
    u32(e.crc),
    u32(bigSize ? U32 : e.size),
    u32(bigSize ? U32 : e.size),
    u16(e.name.length),
    u16(extra.length),
    u16(0),
    u16(0),
    u16(0),
    u32(0),
    u32(bigOffset ? U32 : e.offset),
    e.name,
    extra,
  ]);
};

/** 書く前に、entry の位置と全体の長さを決める。 */
export const planStoredZip = (
  entries: readonly StoredZipEntry[],
  modifiedAt: Date,
): StoredZipPlan => {
  const { dosDate, dosTime } = dosDateTime(modifiedAt);
  const stamp = { dosDate, dosTime };
  const planned: PlannedEntry[] = [];
  let offset = 0;
  for (const { name, size } of entries) {
    if (!Number.isSafeInteger(size) || size < 0)
      throw new Error(`an entry size must be a whole number of bytes (${name})`);
    const entry: PlannedEntry = {
      name: Buffer.from(name, "utf8"),
      size,
      offset,
      zip64: size >= U32 || offset >= U32,
      crc: 0,
    };
    planned.push(entry);
    offset += localHeader(entry, stamp).length + size + (entry.zip64 ? 24 : 16);
  }
  const centralStart = offset;
  let centralLength = 0;
  for (const entry of planned) centralLength += centralHeader(entry, stamp).length;
  const zip64End = planned.length >= U16 || centralStart >= U32 || centralLength >= U32;
  return {
    entries: planned,
    centralStart,
    centralLength,
    zip64End,
    total: centralStart + centralLength + (zip64End ? 56 + 20 : 0) + 22,
    dosDate,
    dosTime,
  };
};

/**
 * zip を流して書く。`open(i)` は i 番目の中身を返す。中身の長さが計画と違えば投げる —— 呼ぶ側は接続を切り、
 * 壊れた file を完成した物に見せない。
 */
export async function* writeStoredZip(
  plan: StoredZipPlan,
  open: (index: number) => AsyncIterable<Uint8Array>,
): AsyncGenerator<Buffer> {
  for (const [index, entry] of plan.entries.entries()) {
    yield localHeader(entry, plan);
    let crc = 0;
    let length = 0;
    for await (const chunk of open(index)) {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      crc = crc32(bytes, crc);
      length += bytes.length;
      if (length > entry.size)
        throw new Error(
          `entry ${entry.name.toString()} is longer than the ${String(entry.size)} bytes planned`,
        );
      yield bytes;
    }
    if (length !== entry.size) {
      throw new Error(
        `entry ${entry.name.toString()} is ${String(length)} bytes, not the ${String(entry.size)} planned`,
      );
    }
    entry.crc = crc;
    yield descriptor(entry);
  }
  for (const entry of plan.entries) yield centralHeader(entry, plan);
  const count = plan.entries.length;
  if (plan.zip64End) {
    yield Buffer.concat([
      u32(0x06064b50),
      u64(44),
      u16(45),
      u16(45),
      u32(0),
      u32(0),
      u64(count),
      u64(count),
      u64(plan.centralLength),
      u64(plan.centralStart),
    ]);
    yield Buffer.concat([
      u32(0x07064b50),
      u32(0),
      u64(plan.centralStart + plan.centralLength),
      u32(1),
    ]);
  }
  yield Buffer.concat([
    u32(0x06054b50),
    u16(0),
    u16(0),
    u16(Math.min(count, U16)),
    u16(Math.min(count, U16)),
    u32(Math.min(plan.centralLength, U32)),
    u32(Math.min(plan.centralStart, U32)),
    u16(0),
  ]);
}
