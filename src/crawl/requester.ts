/**
 * クロールを頼んだ者を、名乗りと見出しから組む (CAPTURE-450)。
 *
 * 行に残すのは 4 つ。主体の ID (`requested_by`) は認可の物で、今までどおり。残りの 3 つ
 * (`requested_by_name`・`requested_client`・`requested_session_name`) は、capture-workbench の一覧で
 * 「誰が・どこから始めたか」を読めるようにするための写し (`044`・`050`)。
 *
 * ## 申告の名前は確かめない
 *
 * `X-Capture-ledger-Session-Name` は、呼び手が自分で書く名前 (AI のメンバーのセッションの名前など)。1 つの app client を
 * いくつものセッションが使うので、どのセッションかはトークンから分からない。**誰でも好きな名前を書けるので、認可には
 * 使わない** —— 画面も「申告」と書いて出す。字の種類と長さだけを限る (行に写して画面に出すため)。
 *
 * ## 古い見出し `X-Capture-ledger-Actor` (v0.127.0 で消す)
 *
 * v0.126.0 から v0.127.0 までは、古い見出しも同じ決まりで読む (CAPTURE-525。古い crawl CLI がまだ送るため)。
 * 2 つを**それぞれ読んでから**比べ、両方に名が在って違えば 400 (どちらを残したか分からなくなる)。
 */
import type { Identity } from "../config/identity.js";
import type { CrawlRequester } from "./prepare.js";

/** 見出しの名前 (Fastify は小文字で持つ)。 */
export const SESSION_NAME_HEADER = "x-capture-ledger-session-name";

/** 古い見出しの名前。v0.127.0 で消す。 */
export const OLD_ACTOR_HEADER = "x-capture-ledger-actor";

/** 申告の名前の字。英数字で始まる、英数字と `.`・`_`・`-` の 1〜64 字 (`capture-450-swe.1` が入る)。 */
const SESSION_NAME_SHAPE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** 申告の名前の字の形に合うか。CLI (`src/tools/crawl.ts`) が、castlist から引いた名前を送る前に見る。 */
export const isSessionName = (value: string): boolean => SESSION_NAME_SHAPE.test(value);

/** 見出しの形が違うときの 400 の本文。 */
export const INVALID_SESSION_NAME = {
  error:
    "X-Capture-ledger-Session-Name must be 1 to 64 characters: letters, digits, '.', '_' or '-', starting with a letter or digit",
};

/** 新しい見出しと古い見出しの名が違うときの 400 の本文。 */
export const CONFLICTING_SESSION_NAME = {
  error:
    "X-Capture-ledger-Session-Name and the old X-Capture-ledger-Actor name different sessions; send the same name or only X-Capture-ledger-Session-Name",
};

/**
 * 見出し 1 つから申告の名前を読む。無ければ undefined、2 つ在る・形が違うなら null (400)。
 *
 * **空の見出しは「無い」と同じ** (申告なし)。道具が「名前が分からなければ空」で見出しをいつも送っても、
 * クロールは始まる。前後の空白は HTTP の決まりで値に入らないので、落として読む。
 */
export const sessionNameOf = (header: string | string[] | undefined): string | undefined | null => {
  if (header === undefined) return undefined;
  if (typeof header !== "string") return null;
  const value = header.trim();
  if (value === "") return undefined;
  return SESSION_NAME_SHAPE.test(value) ? value : null;
};

/**
 * 新しい見出しと古い見出しから、申告の名前を 1 つ決める。2 つをそれぞれ `sessionNameOf` で読んでから比べる
 * (生の値では比べない —— 片方が空でも、今までどおり始まる)。
 */
export const declaredSessionNameOf = (
  header: string | string[] | undefined,
  oldHeader: string | string[] | undefined,
): { name: string | undefined } | { error: { error: string } } => {
  const name = sessionNameOf(header);
  const oldName = sessionNameOf(oldHeader);
  if (name === null || oldName === null) return { error: INVALID_SESSION_NAME };
  if (name !== undefined && oldName !== undefined && name !== oldName) {
    return { error: CONFLICTING_SESSION_NAME };
  }
  return { name: name ?? oldName };
};

/**
 * 名乗りから、行に残す形を組む。組織は呼び出し元の 1 つ目 —— `maySubmit` はどれか 1 つで
 * 許されていれば通すので、許しをくれた組織とは限らない。
 */
export const requesterOf = (identity: Identity, sessionName?: string): CrawlRequester => ({
  orgId: identity.organizations[0] ?? "",
  subject: identity.subject,
  ...(identity.name !== undefined && { name: identity.name }),
  ...(identity.client !== undefined && { client: identity.client }),
  ...(sessionName !== undefined && { sessionName }),
});
