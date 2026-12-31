/**
 * 誰の接続を受けるか (`CAPTURE_LEDGER_API_ALLOW_FROM`)。
 *
 * クロールを使う API は `0.0.0.0` で待つ —— 段の報告と受け取り先への PUT はコンテナから来て、
 * コンテナから見た host は loopback ではないから (`startup-notes.ts` の ③)。だが `0.0.0.0` は
 * **同じ LAN の機械にも開く**: 2026-12-02 に、手元の 7070 が LAN の番地から 200 を返した
 * (macOS の firewall は切れていた。CAPTURE-523)。届いてほしいのはコンテナだけ。
 *
 * そこで、**つないだ所で相手の番地を見て、範囲の外なら切る。**
 *
 * 待つ番地を loopback とコンテナの gateway に絞る道も、今は採る (`listen-hosts.ts`。CAPTURE-614) ——
 * 前は、gateway が変わる (2026-11-23 に記録は 192.168.65.1、実際は 192.168.64.1) ことと、そのアドレスが
 * まだ無い時に起こすと listen が落ちることで採らなかった。今は無い住所を待ち直し、gateway は
 * capture-scheduler の bootstrap が起動のたびに読み直す。それでも gateway の住所には、この Mac の
 * ほかのネットワークのコンテナも届くので、範囲はその後ろの守りとして残す。
 *
 * - loopback はいつも通す (この Mac の中の呼び出し元。picker を開く人も、道具も)。
 * - 未設定なら誰でも通す (今までの動き)。起動ログが warn で言う。
 * - 書き誤り (CIDR でない) は起動で落とす。黙って誰でも通す・誰も通さないより、そのほうが早く気づく。
 */
import { BlockList, isIPv4, isIPv6 } from "node:net";

export interface AllowFrom {
  /** 書かれたままの範囲。起動ログに出す。 */
  ranges: string[];
  list: BlockList;
}

/** IPv4 を IPv6 のソケットで受けると `::ffff:192.168.64.2` の形で来る。IPv4 に戻して見る。 */
const MAPPED = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i;

const unmap = (address: string): string => MAPPED.exec(address)?.[1] ?? address;

const LOOPBACK = new BlockList();
LOOPBACK.addSubnet("127.0.0.0", 8, "ipv4");
LOOPBACK.addAddress("::1", "ipv6");

const family = (address: string): "ipv4" | "ipv6" | undefined =>
  isIPv4(address) ? "ipv4" : isIPv6(address) ? "ipv6" : undefined;

/**
 * カンマ区切りの CIDR (`192.168.64.0/22,10.0.0.5`) を読む。`/` の無い番地は 1 つだけを指す。
 * 空・未設定は `undefined` (誰でも通す)。
 */
export const parseAllowFrom = (raw: string | undefined): AllowFrom | undefined => {
  const ranges = (raw ?? "")
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part !== "");
  if (ranges.length === 0) return undefined;
  const list = new BlockList();
  for (const range of ranges) {
    const [address = "", prefixText, ...rest] = range.split("/");
    const kind = family(address);
    // **数字だけを数として読む。** `Number("")` は 0 なので、末尾の切れた `192.168.64.0/` が
    // `/0` (全ての番地) として通り、warn も消えてしまう。` 22`・`0x16`・`1e1` も同じ。
    const prefix =
      prefixText === undefined
        ? undefined
        : /^\d{1,3}$/.test(prefixText)
          ? Number(prefixText)
          : NaN;
    const max = kind === "ipv4" ? 32 : 128;
    if (
      kind === undefined ||
      rest.length > 0 ||
      (prefix !== undefined && (Number.isNaN(prefix) || prefix > max))
    ) {
      throw new Error(
        `CAPTURE_LEDGER_API_ALLOW_FROM: "${range}" is not an address or a CIDR range (e.g. 192.168.64.0/22)`,
      );
    }
    if (prefix === undefined) list.addAddress(address, kind);
    else list.addSubnet(address, prefix, kind);
  }
  return { ranges, list };
};

/** この相手の接続を受けるか。番地の分からない接続 (切れかけ) は受けない。 */
export const isAllowedPeer = (
  allow: AllowFrom | undefined,
  remoteAddress: string | undefined,
): boolean => {
  if (allow === undefined) return true;
  if (remoteAddress === undefined) return false;
  const address = unmap(remoteAddress);
  const kind = family(address);
  if (kind === undefined) return false;
  return LOOPBACK.check(address, kind) || allow.list.check(address, kind);
};

/** 接続 1 本の形。`net.Socket` のうち、ここで使う所だけ。 */
interface Peer {
  remoteAddress?: string | undefined;
  destroy(): void;
}

interface ConnectionSource {
  on(event: "connection", listener: (socket: Peer) => void): unknown;
}

/**
 * 範囲の外の接続を、HTTP を読む前に切る。切ったら相手の番地を 1 行 log に出す
 * (誰が叩きに来たかを、後で辿れるように)。
 */
export const guardPeers = (
  server: ConnectionSource,
  allow: AllowFrom | undefined,
  refused: (remoteAddress: string | undefined) => void,
): void => {
  if (allow === undefined) return;
  server.on("connection", (socket) => {
    if (isAllowedPeer(allow, socket.remoteAddress)) return;
    refused(socket.remoteAddress);
    socket.destroy();
  });
};
