import type { OpenFgaClient } from "@openfga/sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { deliverOutboxRows, drainOutbox } from "../src/fga/outbox-worker.js";
import { recordingDb } from "./recording-db.js";

/**
 * OpenFGA に届かないときは、最初の 1 行で掃き出しを止める。
 *
 * 見ているのは「届かない」と「届いたが断られた」の違いだけ —— 前者で残りの行を試しても
 * 同じ誤りが並ぶだけなので止め、後者は 1 行の失敗で batch を落とさない (既存の約束) ので
 * 最後まで試す。この 2 つを同じ行の並びで比べる。
 */
const rows = [
  {
    id: 1,
    payload: { writes: [{ user: "user:a", relation: "owner", object: "archive:1" }] },
    attempts: 0,
  },
  {
    id: 2,
    payload: { writes: [{ user: "user:b", relation: "owner", object: "archive:2" }] },
    attempts: 0,
  },
];

const failingFga = (message: string) => {
  const write = vi.fn(() => Promise.reject(new Error(message)));
  return { fga: { write } as unknown as OpenFgaClient, write };
};

const updates = (queries: { sql: string }[]) =>
  queries.filter((query) => query.sql.startsWith('update "fga_outbox"'));

describe("drainOutbox", () => {
  it("届かなければ最初の 1 行で止め、その文を返す", async () => {
    const { db, queries } = recordingDb([rows]);
    const refused = "FGA Error: connect ECONNREFUSED ::1:8090; connect ECONNREFUSED 127.0.0.1:8090";
    const { fga, write } = failingFga(refused);

    const result = await drainOutbox(db, fga);

    expect(result).toEqual({ delivered: 0, failed: 1, unreachable: refused });
    expect(write).toHaveBeenCalledTimes(1);
    // 試した 1 行だけ attempts を増やし、止めた後ろの行には触らない。
    expect(updates(queries)).toHaveLength(1);
    expect(queries.at(-1)?.sql).toBe("commit");
  });

  it("届いたが断られたなら、残りの行も試す（1 行の失敗で batch を落とさない）", async () => {
    const { db, queries } = recordingDb([rows]);
    const { fga, write } = failingFga("FGA API Internal Error: post write : boom");

    const result = await drainOutbox(db, fga);

    expect(result).toEqual({ delivered: 0, failed: 2 });
    expect(write).toHaveBeenCalledTimes(2);
    expect(updates(queries)).toHaveLength(2);
  });
});

/**
 * 段の報告が、その段で積んだ行を名指して届ける道 (CAPTURE-334)。
 *
 * 見るのは 3 つ: **錠を待つ形で取る** (SKIP LOCKED を付けない —— 付けるとタイマーが掴んだ行を飛ばし、届く前に
 * 締めうる)・**やり直さない**・**締め切りを行ごとに見る** (過ぎたら残りを試さない)。錠を本当に待つかは
 * Postgres の振る舞いで、ここでは言えない (PR に、本物の Postgres に当てた記録を貼った)。
 */
describe("deliverOutboxRows", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  const later = () => Date.now() + 60_000;

  it("名指した行だけを、錠を待つ形で取り、やり直さずに届ける", async () => {
    const { db, queries } = recordingDb([[], rows]);
    const write = vi.fn(() => Promise.resolve({}));
    const fga = { write } as unknown as OpenFgaClient;

    const result = await deliverOutboxRows(db, fga, ["1", "2"], later());

    expect(result).toEqual({ delivered: 2, failed: 0 });
    const sqls = queries.map((query) => query.sql);
    expect(sqls[0]).toBe("begin");
    expect(sqls[1]).toBe("set local lock_timeout = '2s'");
    expect(sqls[2]).toBe(
      'select "id", "payload", "attempts" from "fga_outbox" where "id" in ($1, $2) and "processed_at" is null order by "id" for update',
    );
    expect(queries[2]?.parameters).toEqual(["1", "2"]);
    expect(sqls.join("\n")).not.toContain("skip locked");
    expect(updates(queries)).toHaveLength(2);
    expect(sqls.at(-1)).toBe("commit");
    expect(write).toHaveBeenCalledWith(rows[0]?.payload, { retryParams: { maxRetry: 0 } });
  });

  it("空なら DB にも OpenFGA にも触れない", async () => {
    const { db, queries } = recordingDb();
    const write = vi.fn();

    const result = await deliverOutboxRows(db, { write } as unknown as OpenFgaClient, [], later());

    expect(result).toEqual({ delivered: 0, failed: 0 });
    expect(queries).toHaveLength(0);
    expect(write).not.toHaveBeenCalled();
  });

  it("締め切りを過ぎたら、残りの行を試さずに止める（attempts も増やさない）", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-26T00:00:00.000Z"));
    const until = Date.now() + 3_000;
    const { db, queries } = recordingDb([[], rows]);
    // 1 行目を書く間に締め切りを過ぎる
    const write = vi.fn(() => {
      vi.setSystemTime(until + 1);
      return Promise.resolve({});
    });

    const result = await deliverOutboxRows(
      db,
      { write } as unknown as OpenFgaClient,
      ["1", "2"],
      until,
    );

    expect(result).toEqual({ delivered: 1, failed: 0, outOfTime: true });
    expect(write).toHaveBeenCalledTimes(1);
    expect(updates(queries)).toHaveLength(1);
    expect(queries.at(-1)?.sql).toBe("commit");
  });

  it("1 tuple ずつの送り直しの途中でも、締め切りを見る", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-26T00:00:00.000Z"));
    const until = Date.now() + 3_000;
    const twoTuples = [
      {
        id: 1,
        payload: {
          writes: [
            { user: "user:a", relation: "owner", object: "capture_job:1" },
            { user: "capture_job:1", relation: "parent", object: "archive:1" },
          ],
        },
        attempts: 0,
      },
    ];
    const { db, queries } = recordingDb([[], twoTuples]);
    // batch は「既に在る」で断られ、1 tuple ずつに移る。1 本目を書く間に締め切りを過ぎる
    const already = Object.assign(new Error("cannot write a tuple which already exists"), {
      responseData: { code: "write_failed_due_to_invalid_input" },
    });
    const write = vi
      .fn()
      .mockRejectedValueOnce(already)
      .mockImplementationOnce(() => {
        vi.setSystemTime(until + 1);
        return Promise.resolve({});
      });

    const result = await deliverOutboxRows(db, { write } as unknown as OpenFgaClient, ["1"], until);

    expect(result).toEqual({ delivered: 0, failed: 0, outOfTime: true });
    // batch の 1 回と、1 tuple 目の 1 回。2 tuple 目は試さない
    expect(write).toHaveBeenCalledTimes(2);
    // 届いていない物として残す: processed_at も attempts も書かない
    expect(updates(queries)).toHaveLength(0);
  });
});
