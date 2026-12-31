/**
 * WACZ を選ぶための 1 ページ。
 *
 * これまで、アーカイブを開くには鍵を自分で調べて URL を組み立てる必要があった:
 *
 *   aws s3 ls s3://browserhive/ | grep wacz
 *   open "http://127.0.0.1:8899/?source=/wacz/<key>"
 *
 * capture-ledger (archives) には既に必要なものが揃っている —— source_url / labels /
 * captured_at / wacz_complete、そして replayweb-player へ渡す object_key。`GET /api/archives`
 * は OpenFGA で 1 件ずつ絞り込んだ結果を返すので、ここは **それを並べるだけ**。
 *
 * @fastify/static を入れず route から HTML を返すのは、依存を増やさないため。
 * 分割したくなるほど育ったら、そのとき入れる。
 *
 * ## 画面は API の名乗り方に合わせる
 *
 * 名乗り方 (`selectIdentity`) は 3 通りあり、以前の画面はどれでも同じだった —— 開発用ヘッダの
 * 2 欄を出し、401 には「subject が空か、DEV_IDENTITY=1 になっていない」とだけ言った。JWT の
 * 設定の API では何を入れても 401 になり、その文は原因を言わなかった (2026-09-20 に実際に
 * 止まった)。ブラウザの側では「subject が空」と「JWT の設定」を見分けられない —— どちらも
 * 401 の `{"error":"unauthenticated"}` —— ので、**名乗り方を知っている API が、HTML を出す
 * 時点で決める** (`pickerView`)。画面の script には推測させない。
 *
 * **開発用ヘッダの設定では、この画面は誰も認証しない。** resolver が `X-Capture-ledger-Subject`
 * を信じるので、subject は入力欄から来る —— 「そのポートに届く者は誰にでもなれる」という
 * 性質をそのまま映している。**画面がそれ以上に安全に見えてはいけない**ので、そう書いてある。
 *
 * 読みの経路には認可が無いことにも注意。picker が絞るのは「一覧に出すかどうか」
 * だけで、`/wacz/<key>` は鍵を知っていれば誰でも読める。閉じるなら署名付き URL
 * (`POST /api/archives/:id/url`) と CORS へ進むことになる。
 */
import type { FastifyInstance } from "fastify";
import { optional } from "../config/env.js";
import { isLoopback, listenLabel, type StartupFacts } from "./startup-notes.js";

/**
 * replayweb-player の場所。picker が組み立てるのは replayweb-player 内の相対パスなので、
 * bucket も資格情報もここには要らない —— 渡すのは object_key 1 つ。
 *
 * env にしてあるのは、replayweb-player を別の場所で動かす自由を残すため。replayweb-player は
 * ledger 専用ではない。
 */
export const replaywebPlayerOriginFromEnv = (): string =>
  optional("REPLAYWEB_PLAYER_ORIGIN", "http://127.0.0.1:8899");

/**
 * 行のリンク。object_key で WACZ を開き、取り込んだ URL を撮った時刻で直に開く（`#view=replay&url=…&ts=…`。
 * ts は UTC の 14 桁）。replay（ReplayWeb.page）は mainPageURL を読まず、`?source=` だけではページ一覧を
 * 新しい順に出す —— 取り込んだ文書の行（BrowserHive WACZ Profile 1.18.0 の 1 行目）は、いちばん下になる。
 *
 * url は capture-ledger の sourceUrl のまま渡す。replay は、path が空の URL（末尾の `/` が無い）も断片の付いた URL も、
 * 記録した文書に当てる（2026-11-04 に replaywebpage 2.5.0 で確かめた）。URL か時刻が無ければ、一覧を開く形のまま。
 *
 * `source` の値は、`/wacz/` ＋ 鍵を区切り（`/`）ごとに符号にした path を、もう 1 度 query の値として符号にした物。
 * replayweb-player（v0.3.0 から Node の server）は `/wacz/` の後ろを区切りごとに 1 度だけ解くので、`%XX` を含む鍵
 * （BrowserHive はラベルの空白や `_`・`.`・`:`・`/` などを符号で鍵に入れる。日本語はそのまま）も元の鍵で
 * 保管庫に届く。鍵を 1 度だけ符号にすると、replay の画面が source を解いた時点で生の鍵に戻り、server が
 * もう 1 度解いて別の鍵を引く。
 *
 * 画面の script に `toString()` で埋め込むので、外の名前を使わない（ブラウザの組み込みだけを使う）。
 */
export const replaywebHref = (
  replaywebPlayerOrigin: string,
  archive: { objectKey: string; sourceUrl?: unknown; capturedAt?: unknown },
): string => {
  const path = "/wacz/" + archive.objectKey.split("/").map(encodeURIComponent).join("/");
  const base = replaywebPlayerOrigin + "/?source=" + encodeURIComponent(path);
  if (typeof archive.sourceUrl !== "string" || archive.sourceUrl === "") return base;
  if (typeof archive.capturedAt !== "string") return base;
  // new Date("") は Invalid Date で、ここで落とせる。
  const when = new Date(archive.capturedAt);
  if (Number.isNaN(when.getTime())) return base;
  const ts = when.toISOString().replace(/[-:T]/g, "").slice(0, 14);
  return (
    base + "#" + new URLSearchParams({ view: "replay", url: archive.sourceUrl, ts }).toString()
  );
};

/**
 * この画面の使い方のページ (公開中の docs)。
 *
 * 画面に置くのは、**迷う人が居るのは docs の上ではなく、この画面の上だから**。2 つの入力欄に
 * 何を入れるかは画面を見ても分からず、docs に書いても、ここから行く道が無ければ同じ所で止まる
 * (2026-09-19 に実際に止まった)。
 *
 * 宛先のページが在ることは `src/tools/check-doc-refs.ts` が見ている —— ページの名前を変えたら、
 * ここも直さないと CI が落ちる。
 */
export const PICKER_DOCS_URL = "https://uraitakahito.github.io/capture-ledger/ja/picker/";

export interface PickerOptions {
  /** replay の場所 (`replaywebPlayerOriginFromEnv`)。 */
  replaywebPlayerOrigin: string;
  /** API が選んだ名乗り方 (`selectIdentity`)。起動ログ (`startup-notes.ts`) と同じもの。 */
  identity: StartupFacts["identity"];
  /** API が待ち受けるアドレス。ヘッダの設定で外に出ていれば、画面の上でそう言う。 */
  listen: { host: string; port: number };
}

/** 画面に何を出すか。名乗り方と待ち受けだけで決まる。 */
export interface PickerView {
  /** 入力欄の形。`none` は欄を出さない —— 押しても必ず 401 になる欄は、出すだけ紛らわしい。 */
  form: "names" | "token" | "none";
  /** 画面の上に出す注意。 */
  notice?: { level: "warn" | "info"; text: string };
  /** 401 が返ったときの文。名乗り方ごとに、本当の原因を言う。 */
  unauthorized: string;
}

const NO_IDENTITY =
  "この API には名乗りの設定が無く、誰の一覧も出せない（全員 401）—— .env に " +
  "CAPTURE_LEDGER_OIDC_ISSUER か CAPTURE_LEDGER_DEV_IDENTITY=1 を書いて、API を起こし直す";

/** 何を出すかを決める。入出力を持たない —— HTML に組むのは `html`。 */
export const pickerView = (
  identity: PickerOptions["identity"],
  listen: PickerOptions["listen"],
): PickerView => {
  if (identity.mode === "deny") {
    return {
      form: "none",
      notice: { level: "warn", text: NO_IDENTITY },
      unauthorized: NO_IDENTITY,
    };
  }
  if (identity.mode === "jwt") {
    return {
      form: "token",
      notice: {
        level: "info",
        text: `この API は JWT で名乗る設定（${identity.issuer}）。そのプールの access token を貼る`,
      },
      unauthorized:
        "401 — このトークンは通らない（期限切れ・ID token・受けない client・プールを作り直す前のもの）。取り直して貼る",
    };
  }
  return {
    form: "names",
    // 起動ログの warn と同じ判定 (isLoopback)。画面を開いた人は、起動ログを見ていないことがある。
    ...(!isLoopback(listen.host) && {
      notice: {
        level: "warn",
        text:
          `この API は ${listenLabel(listen.host, listen.port)} で待ちながら、名乗りをそのまま信じる —— ` +
          "同じネットワークの誰もが、誰にでもなれる。127.0.0.1 で待たせる（CAPTURE_LEDGER_API_HOST=127.0.0.1）か、" +
          "JWT の設定（CAPTURE_LEDGER_OIDC_ISSUER）に戻す",
      },
    }),
    unauthorized: "401 — subject が空（この API は開発用ヘッダで名乗る設定）",
  };
};

const escapeHtml = (text: string): string =>
  text.replace(
    /[&<>"]/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] ?? c,
  );

const noticeHtml = (notice: PickerView["notice"]): string =>
  notice === undefined
    ? ""
    : `<p class="notice ${notice.level}" id="notice">${escapeHtml(notice.text)}</p>`;

/**
 * 名乗りの欄。開発用ヘッダの設定は 2 欄 (そのまま信じられる名前)、JWT の設定はトークン 1 欄。
 *
 * トークンの取り方を画面に出すのは、ここで止まる人が docs を開いていないから。コマンドは
 * 手元の Floci (Cognito の代役) のもの —— 本番の Cognito なら、そのアクセストークンを貼る。
 * **picker 自身はトークンを取らない。** Floci の管理の API は既定の鍵で誰でも利用者を作れるので、
 * 0.0.0.0 で開ける画面が代わりに取れば、同じネットワークの誰もが誰にでもなれてしまう。
 */
const WHO: Record<Exclude<PickerView["form"], "none">, string> = {
  names: `<div class="who">
    <label>subject <input id="subject" size="16" placeholder="alice"></label>
    <label>organizations <input id="orgs" size="20" placeholder="acme,beta"></label>
    <button id="reload" type="button">読み込む</button>
    <p class="why">
      この画面は誰も認証しない。開発用の resolver が <code>X-Capture-ledger-Subject</code> を
      そのまま信じるので、ここに入れた名前で見えるものが変わる ——
      <b>そのポートに届く者は、誰にでもなれる</b>。
    </p>
  </div>`,
  token: `<div class="who">
    <label>トークン <input id="token" size="44" placeholder="eyJhbGciOi…" autocomplete="off" spellcheck="false"></label>
    <button id="reload" type="button">読み込む</button>
    <p class="how">取り方（capture-ledger で。手元の Floci のとき）:</p>
    <pre class="cmd">pnpm run --silent idp:token | pbcopy</pre>
    <p class="how">1 時間で切れる。貼ったトークンは、このタブを閉じると消える。</p>
  </div>
  <p class="whoami" id="whoami" hidden></p>`,
};

/** 一覧の置き場に最初に出す文。 */
const PROMPT: Record<Exclude<PickerView["form"], "none">, string> = {
  names: "subject を入れて「読み込む」",
  token: "トークンを貼って「読み込む」",
};

/** 欄を出さない画面 (`none`) は、一覧の置き場も script も持たない。 */
const formHtml = (view: PickerView): string => {
  if (view.form === "none") return "";
  return `${WHO[view.form]}

  <div id="out"><p class="empty">${PROMPT[view.form]}</p></div>
  <p style="text-align:center"><button id="more" type="button" hidden>さらに読む</button></p>`;
};

const script = (replaywebPlayerOrigin: string, view: PickerView): string => {
  if (view.form === "none") return "";
  return `<script>
const MODE = ${JSON.stringify(view.form)};
const REPLAYWEB_PLAYER_ORIGIN = ${JSON.stringify(replaywebPlayerOrigin)};
const replaywebHref = ${replaywebHref.toString()};
const UNAUTHORIZED = ${JSON.stringify(view.unauthorized)};
const PROMPT = ${JSON.stringify(PROMPT[view.form])};
const $ = (id) => document.getElementById(id);
let cursor = null;

// 誰として見るかは覚えておく。毎回打ち直させると、使う気が失せる。ただしトークンはそれ自体が
// 鍵なので、タブを閉じれば消える sessionStorage に置く (localStorage は閉じても残る)。
const FIELDS = MODE === "token" ? ["token"] : ["subject", "orgs"];
const store = MODE === "token" ? sessionStorage : localStorage;
for (const key of FIELDS) {
  $(key).value = store.getItem("capture-ui." + key) ?? "";
  $(key).addEventListener("change", () => store.setItem("capture-ui." + key, $(key).value));
}

const headers = () =>
  MODE === "token"
    ? { Authorization: "Bearer " + $("token").value.trim() }
    : {
        "X-Capture-ledger-Subject": $("subject").value.trim(),
        "X-Capture-ledger-Organizations": $("orgs").value.trim(),
      };

// 誰として見ているかは API に訊く。ブラウザで JWT を解かない —— 名前を検めたのは API で、
// 解いただけの名前は、署名の通らないトークンでも出てしまう。
const showWho = async () => {
  const res = await fetch("/api/me", { headers: headers() });
  if (!res.ok) return;
  const me = await res.json();
  const orgs = me.organizations.length > 0 ? me.organizations.join(", ") : "組織なし";
  $("whoami").textContent = me.subject + "（" + orgs + "）として見ている";
  $("whoami").hidden = false;
};

/** 一覧の代わりに 1 行の文を出す。文は textContent で入れる。 */
const say = (className, text) => {
  const p = document.createElement("p");
  p.className = className;
  p.textContent = text;
  $("out").replaceChildren(p);
};

const fmt = (iso) => new Date(iso).toLocaleString();

const rowHtml = (a) => {
  // replayweb-player へ渡すのは object_key と、直に開く URL と時刻。bucket も資格情報も要らない ——
  // 読みは replayweb-player 自身の上流設定を通る。属性に入れるので & は文字参照にする。
  const href = replaywebHref(REPLAYWEB_PLAYER_ORIGIN, a).replace(/&/g, "&amp;");
  const labels = (a.labels ?? []).map((l) => '<span class="label">' + l + "</span>").join("");
  // 完全でない archive は開く前に分かるようにする。開いてから「本文が無い」と
  // 気づくのでは遅い。
  const complete = a.waczComplete === false ? '<span class="incomplete">欠けあり</span>' : "";
  return (
    '<tr class="row" data-href="' + href + '">' +
    '<td class="url">' + a.sourceUrl + "</td>" +
    "<td>" + fmt(a.capturedAt) + "</td>" +
    "<td>" + labels + "</td>" +
    "<td>" + complete + "</td>" +
    "</tr>"
  );
};

const render = (archives, append) => {
  if (!append && archives.length === 0) {
    say("empty", "見えるアーカイブが無い");
    return;
  }
  const rows = archives.map(rowHtml).join("");
  if (append) {
    $("out").querySelector("tbody").insertAdjacentHTML("beforeend", rows);
  } else {
    $("out").innerHTML =
      "<table><thead><tr><th>取り込んだ URL</th><th>いつ</th><th>ラベル</th><th></th></tr></thead>" +
      "<tbody>" + rows + "</tbody></table>";
  }
  for (const tr of $("out").querySelectorAll("tr.row")) {
    tr.onclick = () => window.open(tr.dataset.href, "_blank", "noopener");
  }
};

const load = async (append) => {
  if (MODE === "token" && $("token").value.trim() === "") {
    say("empty", PROMPT);
    return;
  }
  const query = append && cursor ? "?before=" + encodeURIComponent(cursor) : "";
  const res = await fetch("/api/archives" + query, { headers: headers() });
  if (res.status === 401) {
    // 何が足りないかは、API の名乗り方で決まる。文はサーバが決めて埋め込んである。
    say("error", UNAUTHORIZED);
    $("more").hidden = true;
    if (MODE === "token") $("whoami").hidden = true;
    return;
  }
  if (!res.ok) {
    say("error", res.status + " — 一覧を取れなかった");
    return;
  }
  const { archives } = await res.json();
  render(archives, append);
  if (MODE === "token" && !append) void showWho();
  // 次のページの手掛かりは、いま出した最後の行の時刻。API の契約に合わせている。
  cursor = archives.length > 0 ? archives[archives.length - 1].capturedAt : null;
  $("more").hidden = archives.length === 0;
};

$("reload").onclick = () => { cursor = null; void load(false); };
$("more").onclick = () => void load(true);
if ($(FIELDS[0]).value !== "") void load(false);
</script>`;
};

const html = (replaywebPlayerOrigin: string, view: PickerView): string => `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>ledger — アーカイブ</title>
<style>
  :root { color-scheme: light dark; }
  body { margin: 0; font: 15px/1.7 -apple-system, BlinkMacSystemFont, "Hiragino Sans", sans-serif;
         background: #f6f7fb; color: #1f2330; }
  header { background: #1aa179; color: #fff; padding: 18px 24px; }
  header h1 { margin: 0; font-size: 18px; }
  header p { margin: 6px 0 0; font-size: 12.5px; opacity: .95; }
  header a { color: #fff; margin-left: 10px; }
  main { max-width: 1000px; margin: 0 auto; padding: 20px; }
  .notice { border-radius: 10px; padding: 10px 16px; margin: 0 0 14px; font-size: 13.5px; }
  .notice.warn { background: #fdecef; border: 1px solid #f1b8c6; color: #8e1f3c; }
  .notice.info { background: #e8f2fc; border: 1px solid #b7d6f3; color: #0a4f88; }
  .who { background: #fffdf6; border: 1px solid #e8ce8f; border-radius: 10px;
         padding: 12px 16px; margin-bottom: 18px; font-size: 13.5px; }
  .who label { display: inline-block; margin-right: 14px; }
  .who input { font: inherit; padding: 3px 7px; border: 1px solid #d6d9e4; border-radius: 5px; }
  .who .why { margin: 8px 0 0; color: #8a6d1f; }
  .who .how { margin: 8px 0 0; color: #5b6172; }
  .who .cmd { margin: 4px 0 0; padding: 6px 10px; background: #fff; border: 1px solid #e3e6ef;
              border-radius: 6px; font: 12.5px/1.6 ui-monospace, Menlo, monospace; overflow-x: auto;
              user-select: all; }
  .whoami { margin: -6px 0 14px; color: #137a5c; font-size: 13.5px; font-weight: 600; }
  table { width: 100%; border-collapse: collapse; background: #fff; font-size: 14px; }
  th, td { border: 1px solid #e3e6ef; padding: 8px 11px; text-align: left; vertical-align: top; }
  th { background: #f0f2f9; font-weight: 600; }
  tr.row:hover { background: #f5fdfa; cursor: pointer; }
  .url { font-family: ui-monospace, Menlo, monospace; font-size: 12.5px; word-break: break-all; }
  .label { display: inline-block; background: #eef0f7; border-radius: 20px;
           padding: 1px 8px; font-size: 11.5px; margin-right: 4px; }
  .incomplete { color: #b82c4c; font-weight: 600; }
  .empty, .error { padding: 30px; text-align: center; color: #5b6172; }
  .error { color: #b82c4c; }
  button { font: inherit; padding: 6px 14px; border: 1px solid #1aa179; background: #fff;
           color: #0f7a5c; border-radius: 6px; cursor: pointer; }
  button:disabled { opacity: .45; cursor: default; }
  footer { max-width: 1000px; margin: 0 auto; padding: 0 20px 40px; color: #5b6172; font-size: 12.5px; }
</style>
</head>
<body>
<header>
  <h1>アーカイブ</h1>
  <p>行をクリックすると replay で開く。新しい順・1 ページ 50 件。<a href="${PICKER_DOCS_URL}" target="_blank" rel="noopener">使い方</a></p>
</header>

<main>
  ${noticeHtml(view.notice)}
  ${formHtml(view)}
</main>

<footer>
  一覧は capture-ledger (<code>archives</code>) から来ていて、OpenFGA の <code>can_view</code> で
  絞り込まれている。ただし<b>絞っているのは一覧に出すかどうかだけ</b>で、
  <code>/wacz/&lt;key&gt;</code> を読む経路に認可は無い。
</footer>

${script(replaywebPlayerOrigin, view)}
</body>
</html>
`;

export const registerPicker = (app: FastifyInstance, options: PickerOptions): void => {
  // 名乗り方も待ち受けも起動の後は変わらないので、HTML は 1 回だけ組む。
  const page = html(options.replaywebPlayerOrigin, pickerView(options.identity, options.listen));
  app.get("/", (_request, reply) => reply.type("text/html; charset=utf-8").send(page));
};
