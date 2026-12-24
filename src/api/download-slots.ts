/**
 * 長く流す答え (合本を 1 つの WACZ に包んで落とす。CAPTURE-33) の同時の数を絞る。撮る仕事 (受け取り先・段の報告・
 * 合本を書く) と同じ process で流すので、全体で `max` 本・1 人 1 本まで。超えた頼みは待たせずに断る (呼ぶ側が 503)。
 */
export interface DownloadSlots {
  /** 枠を取る。取れなければ undefined。取れたら、終わりに必ず呼ぶ解き手を返す (2 度呼んでも 1 度だけ解く)。 */
  acquire: (subject: string) => (() => void) | undefined;
  /** 今流している数 (試験と記録のため)。 */
  inUse: () => number;
}

export const createDownloadSlots = (max: number): DownloadSlots => {
  const holders = new Map<string, number>();
  let used = 0;
  return {
    acquire: (subject) => {
      if (used >= max || (holders.get(subject) ?? 0) >= 1) return undefined;
      used += 1;
      holders.set(subject, (holders.get(subject) ?? 0) + 1);
      let released = false;
      return () => {
        if (released) return;
        released = true;
        used -= 1;
        const left = (holders.get(subject) ?? 1) - 1;
        if (left <= 0) holders.delete(subject);
        else holders.set(subject, left);
      };
    },
    inUse: () => used,
  };
};
