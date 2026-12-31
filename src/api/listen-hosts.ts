/**
 * どの住所で待つか (`CAPTURE_LEDGER_API_HOST`)。**カンマで並べれば、その住所だけで待つ**
 * (例 `127.0.0.1,192.168.67.1`)。
 *
 * コンテナから届かせるために `0.0.0.0` で待つと、LAN の機械にも開く (CAPTURE-523。範囲の外は
 * `allow-from.ts` が HTTP の前に切るが、繋がり自体は受ける)。コンテナが叩くのは、コンテナから
 * 見た Mac の住所 (network の gateway) 1 つだけなので、loopback とその住所だけで待てば、
 * ほかの住所では繋がりもしない (CAPTURE-614)。
 *
 * **住所がまだ無い時は、待ち続ける。** gateway はコンテナの network の bridge (vmnet) が
 * 起きるまで Mac に無く、その前に listen すると `EADDRNOTAVAIL` で落ちる (前に「gateway で待つ」を
 * 採らなかった訳。`allow-from.ts` の注)。そこで初めの住所 (ふつう 127.0.0.1) は落とさずに待ち、
 * 無い住所だけを間を置いて待ち直す。待てていない間は、起動ログが warn で住所を名指しし、段の報告を
 * `blocked` と言う (`startup-notes.ts`) —— 黙って 127.0.0.1 だけにはならない。ほかの誤り
 * (使われている・権限が無い) は、今までどおり起動で落とす。
 */
import { isIP, createServer, type Server as NetServer, type Socket } from "node:net";

const WILDCARDS = new Set(["0.0.0.0", "::"]);

/**
 * この Mac の中からしか届かない IP の住所か (`127.0.0.0/8`・`::1`)。起動ログと picker の `isLoopback`
 * (`startup-notes.ts`) も、これで見る (並べ替えと「外に出ている」の判じが割れないため)。
 */
export const isLoopbackAddress = (host: string): boolean =>
  host === "::1" || host.startsWith("127.");

/** 全ての住所 (interface) で待つ住所か。 */
export const isWildcard = (host: string): boolean => WILDCARDS.has(host);

/**
 * `CAPTURE_LEDGER_API_HOST` を住所の並びに分ける。1 つだけなら書かれたまま (`localhost` も通す。
 * 今までの動き)。2 つ以上なら、どれも IP の字で、重ならず、全ての住所で待つ物 (`0.0.0.0`・`::`) を含まない
 * こと —— それと並べても、ほかの住所は同じ port を取れずに落ちるだけなので、書き誤りとして
 * 起動で落とす。
 *
 * **loopback を先頭に並べ替える。** 待ち直すのは 2 つ目からの住所だけで、初めの住所は起動で待つ
 * (無ければ落ちる)。`192.168.67.1,127.0.0.1` と書いても、bridge が起きる前に 127.0.0.1 を落とさない。
 * loopback の無い並びでは、書いた順の初めの住所が待ち直されない。
 */
export const parseListenHosts = (raw: string): string[] => {
  const hosts = raw
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part !== "");
  if (hosts.length <= 1) return hosts.length === 0 ? [raw.trim()] : hosts;
  for (const host of hosts) {
    if (isIP(host) === 0 || isWildcard(host)) {
      throw new Error(
        `CAPTURE_LEDGER_API_HOST: "${host}" — when several addresses are listed, each must be an IP ` +
          "address and none may be 0.0.0.0 or :: (e.g. 127.0.0.1,192.168.67.1)",
      );
    }
  }
  const twice = hosts.find((host, index) => hosts.indexOf(host) !== index);
  if (twice !== undefined) {
    throw new Error(`CAPTURE_LEDGER_API_HOST: "${twice}" is listed twice`);
  }
  return [...hosts.filter(isLoopbackAddress), ...hosts.filter((host) => !isLoopbackAddress(host))];
};

/** 待ち受けを人に言う字。`127.0.0.1:7070, 192.168.67.1:7070`。 */
export const describeListen = (hosts: readonly string[], port: number): string =>
  hosts.map((host) => `${isIP(host) === 6 ? `[${host}]` : host}:${String(port)}`).join(", ");

/** 繋がりを渡す先。`http.Server` のうち、ここで使う所だけ。 */
interface ConnectionSink {
  emit(event: "connection", socket: Socket): boolean;
}

export interface ExtraListeners {
  /**
   * どの住所でも待つ。住所が無い (`EADDRNOTAVAIL`) ものは待ち直しに回して、ここでは落とさない。
   * ほかの誤りは投げる (それまでに待てた待ち受けは閉じてから)。
   */
  listen(port: number): Promise<void>;
  /** まだ待てていない住所 (その住所が、この Mac に無い)。 */
  waiting(): string[];
  /**
   * 足した待ち受けと、待ち直しの時計を止める。受け付けはすぐ止まるが、返す Promise が済むのは、
   * 受けた繋がりがみな切れた時 (`net.Server.close` の決まり)。渡した先の HTTP の server が空いた
   * keep-alive の繋がりを閉じるまで済まないので、**待つのは HTTP の server を閉じた後にする**。
   */
  close(): Promise<void>;
}

/** 待ち直しの間。住所が現れてから、コンテナが届くようになるまでの遅れの上限になる。 */
export const RETRY_MS = 5_000;

type Listen = (server: NetServer, host: string, port: number) => Promise<void>;

export interface ExtraListenOptions {
  /** 待ち直しの末に、その住所で待てた時。 */
  bound?: (host: string) => void;
  /**
   * 待ち直しで、住所が無い (`EADDRNOTAVAIL`) のほかの誤りに当たった時 (使われている・権限が無い)。
   * 同じ住所で同じ code が続く間は 1 度だけ呼ぶ。待ち直しは続ける (塞いでいる物が退けば待てる)。
   */
  failed?: (host: string, code: string) => void;
  /** 待ち直しの間 (既定 `RETRY_MS`)。 */
  retryMs?: number;
  /**
   * 1 つの住所で待つ手。試験だけが差し替える —— 「住所が後から現れる」は、手元の Mac で
   * 住所を足さずには作れない (127.0.0.2 も macOS には無い)。
   */
  listen?: Listen;
}

const listenOnce: Listen = (server: NetServer, host: string, port: number): Promise<void> =>
  new Promise((resolve, reject) => {
    const onError = (err: Error) => {
      server.off("listening", onListening);
      reject(err);
    };
    const onListening = () => {
      server.off("error", onError);
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(port, host);
  });

const isMissingAddress = (err: unknown): boolean =>
  (err as NodeJS.ErrnoException | undefined)?.code === "EADDRNOTAVAIL";

const closeServer = (server: NetServer): Promise<void> =>
  new Promise((resolve) => {
    if (!server.listening) {
      resolve();
      return;
    }
    server.close(() => {
      resolve();
    });
  });

/**
 * 2 つ目からの住所の待ち受けを作る。受けた繋がりは `sink` (初めの住所で待つ HTTP の server) に渡す ——
 * 渡した繋がりにも、`sink` の `connection` に掛けた守り (`guardPeers`) がそのまま効く。
 *
 * 作るだけでは待たない (`listen` で待つ)。先に作るのは、待つ前に shutdown へ閉じ方を渡すため。
 */
export const extraListeners = (
  sink: ConnectionSink,
  hosts: readonly string[],
  options: ExtraListenOptions = {},
): ExtraListeners => {
  const { bound, failed, retryMs = RETRY_MS, listen = listenOnce } = options;
  const servers = new Map(
    hosts.map((host) => [
      host,
      // 初めの住所で待つ http.Server と同じ設定にする (Node の http は noDelay と allowHalfOpen を
      // 立てる)。同じ HTTP の server に、待ち受けによって違う設定の繋がりが入らないため。
      createServer({ noDelay: true, allowHalfOpen: true }, (socket) => {
        sink.emit("connection", socket);
      }),
    ]),
  );
  const waiting = new Set<string>();
  /** 住所ごとに、最後に言った誤りの code (同じ物を言い直さないため)。 */
  const lastFailure = new Map<string, string>();
  let timer: NodeJS.Timeout | undefined;
  let retrying = false;
  let closed = false;

  const stopTimer = () => {
    if (timer !== undefined) clearInterval(timer);
    timer = undefined;
  };

  const closeAll = async () => {
    stopTimer();
    await Promise.all([...servers.values()].map(closeServer));
  };

  const retry = async (port: number) => {
    if (retrying || closed) return;
    retrying = true;
    try {
      for (const host of [...waiting]) {
        const server = servers.get(host);
        if (server === undefined || closed) continue;
        try {
          await listen(server, host, port);
        } catch (err) {
          // 次の回に待ち直す —— 起きた後の誤りで process を落とさない。住所が無いのは、起動の時に
          // 言ってある。ほかの誤りは、黙らずに code を名指す (住所が現れた後に別の物が塞いだ時など)。
          if (!isMissingAddress(err)) {
            const code = (err as NodeJS.ErrnoException | undefined)?.code ?? String(err);
            if (lastFailure.get(host) !== code) failed?.(host, code);
            lastFailure.set(host, code);
          } else {
            lastFailure.delete(host);
          }
          continue;
        }
        // 待ち直しの最中に閉じられていたら、今待てた待ち受けも閉じる。
        if (closed) {
          await closeServer(server);
          continue;
        }
        waiting.delete(host);
        bound?.(host);
      }
      if (waiting.size === 0) stopTimer();
    } finally {
      retrying = false;
    }
  };

  return {
    listen: async (port) => {
      for (const [host, server] of servers) {
        try {
          await listen(server, host, port);
        } catch (err) {
          if (!isMissingAddress(err)) {
            await closeAll();
            throw err;
          }
          waiting.add(host);
        }
      }
      if (waiting.size > 0 && !closed) {
        timer = setInterval(() => void retry(port), retryMs);
        // 待ち直しのためだけに event loop を開いたままにしない。
        timer.unref();
      }
    },
    waiting: () => [...waiting],
    close: async () => {
      closed = true;
      await closeAll();
    },
  };
};
