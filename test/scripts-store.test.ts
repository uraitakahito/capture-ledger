import { describe, it, expect } from "vitest";
import type { ScriptParam } from "../src/db/database.js";
import {
  addHostTypes,
  addScript,
  catalogIdRefusal,
  enabledLatest,
  HiddenWithOptions,
  pickable,
  listScripts,
  offsiteScripts,
  onSeed,
  readHostTypes,
  readParams,
  readScript,
  resolveScripts,
  setScriptCategories,
  setScriptPositions,
  sitesRefusal,
} from "../src/scripts/store.js";
import { recordingDb } from "./recording-db.js";

/**
 * Capture scripts を読む芯 (`src/scripts/store.ts`) が、**実際に組む SQL** を見る。
 *
 * 代役は Kysely 本体に SQL を組ませて記録する (`recording-db.ts`)。バージョンの絞り込みを書き忘れれば、
 * SQL の文字列にそれが出る。Postgres で本当に通るかは、CI の `src/tools/scripts-smoke.ts` が見る。
 */
describe("Capture script の 1 つのバージョンを読む", () => {
  it("id とバージョンで絞り、source と渡す値まで 1 行だけ引く", async () => {
    const row = { id: "autoscroll", version: 1, source: "// a\n" };
    const { db, queries } = recordingDb([[row]]);

    const result = await readScript(db, "autoscroll", 1);

    expect(queries).toHaveLength(1);
    expect(queries[0]?.sql).toBe(
      'select "id", "version", "phase", "sha256", "sites", "params", "archive", "enabled", octet_length(source) as "bytes", ' +
        '"created_at", "source", "options" from "capture_scripts" where "id" = $1 and "version" = $2',
    );
    expect(queries[0]?.parameters).toEqual(["autoscroll", 1]);
    expect(result).toEqual(row);
  });

  it("有効かどうかでは絞らない（無効なバージョンも、過去のクロールが走らせた物）", async () => {
    const { db, queries } = recordingDb([[]]);

    const result = await readScript(db, "autofetch", 3);

    expect(queries[0]?.sql).not.toContain('enabled" =');
    expect(queries[0]?.sql).not.toContain("distinct on");
    expect(result).toBeUndefined();
  });

  it("バイト数は octet_length で数える（length は文字数で、日本語のコメントで小さく出る）", async () => {
    const { db, queries } = recordingDb([[]]);

    await readScript(db, "autoscroll", 1);

    expect(queries[0]?.sql).toContain('octet_length(source) as "bytes"');
  });
});

describe("Capture scripts を並べる", () => {
  it("id を渡せば、その id だけに絞る（全てのバージョンなら distinct on を付けない）", async () => {
    const { db, queries } = recordingDb([[]]);

    await listScripts(db, { allVersions: true, id: "autoscroll" });

    expect(queries[0]?.sql).toBe(
      'select "id", "version", "phase", "sha256", "sites", "params", "archive", "enabled", octet_length(source) as "bytes", ' +
        '"created_at" from "capture_scripts" where "id" = $1 order by "id", "version" desc',
    );
    expect(queries[0]?.parameters).toEqual(["autoscroll"]);
  });

  it("id を渡さなければ絞らず、各 id の最新バージョンだけ（いままでどおり）", async () => {
    const { db, queries } = recordingDb([[]]);

    await listScripts(db);

    expect(queries[0]?.sql).toBe(
      'select distinct on ("id") "id", "version", "phase", "sha256", "sites", "params", "archive", "enabled", ' +
        'octet_length(source) as "bytes", "created_at" from "capture_scripts" order by "id", "version" desc',
    );
  });
});

describe("受け皿の型を足す", () => {
  it("いちばん新しいバージョンと中身が同じなら、バージョンを増やさない（INSERT を出さない）", async () => {
    const { db, queries } = recordingDb([
      [{ version: 1, source: "declare var __bh: {};\n", sha256: "ab" }],
    ]);

    const result = await addHostTypes(db, "declare var __bh: {};\n");

    expect(queries.map((q) => q.sql.split(" ")[0])).toEqual(["begin", "select", "commit"]);
    expect(queries[1]?.sql).toBe(
      'select "version", "source", "sha256" from "host_types" order by "version" desc limit $1',
    );
    expect(result).toEqual({ version: 1, sha256: "ab", reused: true });
  });

  it("中身が違えば、最新 + 1 のバージョンで足す", async () => {
    const { db, queries } = recordingDb([
      [{ version: 1, source: "declare var __bh: {};\n", sha256: "ab" }],
      [{ version: 2, sha256: "cd" }],
    ]);

    const result = await addHostTypes(db, "declare var __bh: { opts: {} };\n");

    expect(queries.map((q) => q.sql.split(" ")[0])).toEqual([
      "begin",
      "select",
      "insert",
      "commit",
    ]);
    expect(queries[2]?.sql).toBe(
      'insert into "host_types" ("version", "source") values ($1, $2) returning "version", "sha256"',
    );
    expect(queries[2]?.parameters).toEqual([2, "declare var __bh: { opts: {} };\n"]);
    expect(result).toEqual({ version: 2, sha256: "cd", reused: false });
  });

  it("1 度も取り込んでいなければ、v1 で足す", async () => {
    const { db, queries } = recordingDb([[], [{ version: 1, sha256: "ef" }]]);

    const result = await addHostTypes(db, "declare var __bh: {};\n");

    expect(queries[2]?.parameters).toEqual([1, "declare var __bh: {};\n"]);
    expect(result).toEqual({ version: 1, sha256: "ef", reused: false });
  });
});

describe("受け皿の型を読む", () => {
  it("いちばん新しいバージョンを 1 つだけ、バイト数つきで引く", async () => {
    const { db, queries } = recordingDb([[]]);

    const result = await readHostTypes(db);

    expect(queries[0]?.sql).toBe(
      'select "version", "sha256", "created_at", "source", octet_length(source) as "bytes" ' +
        'from "host_types" order by "version" desc limit $1',
    );
    expect(queries[0]?.parameters).toEqual([1]);
    expect(result).toBeUndefined();
  });
});

describe("対象サイトの形（021 の CHECK と capture-scripts の check と同じ式）", () => {
  it("小文字のホスト名・punycode・開発のホスト名は通す", () => {
    expect(
      sitesRefusal(["www.google.com", "xn--wgv71a.jp", "web-fixtures.capture-ledger"]),
    ).toBeUndefined();
  });

  it("大文字・ポート・scheme・空・先頭の - は断り、断った対象サイトを名指す", () => {
    for (const bad of ["Google.com", "google.com:443", "https://google.com", "", "-bad.com"]) {
      expect(sitesRefusal(["www.google.com", bad])).toContain(`: ${bad}`);
    }
  });

  it("同じホスト名を 2 度は断る", () => {
    expect(sitesRefusal(["www.google.com", "www.google.com"])).toBe(
      "対象サイトに同じホスト名が 2 度ある",
    );
  });
});

describe("起点で選べるか", () => {
  it("対象サイトが無ければどの起点でも、対象サイトがあれば起点のホスト名が 1 つ合えば", () => {
    expect(onSeed([], [])).toBe(true);
    expect(onSeed(["www.google.com"], ["site.test", "www.google.com"])).toBe(true);
    expect(onSeed(["www.google.com"], ["google.com"])).toBe(false); // www の有無は別のホスト
    expect(onSeed(["www.google.com"], [])).toBe(false);
  });

  it("名指しで入れたサイト用の capture scripts のうち、起点に合わない物を対象サイトつきで返す（このクロール専用の script は対象サイトを持たない）", () => {
    const script = {
      version: 1,
      phase: "behavior" as const,
      source: "x",
      sha256: "h",
      options: {},
    };
    expect(
      offsiteScripts(
        [
          { ...script, id: "autoscroll", sites: [] },
          { ...script, id: "google-results", sites: ["www.google.com"] },
          { ...script, id: "inline-pad" },
          { ...script, id: "example-title", sites: ["site.test"] },
        ],
        ["site.test"],
      ),
    ).toEqual([{ id: "google-results", sites: ["www.google.com"] }]);
  });
});

describe("走らせるものを決める（scripts を省いた頼み）", () => {
  const row = (id: string, version: number, sites: string[], position = 1000) => ({
    id,
    version,
    phase: "behavior",
    source: `// ${id} v${String(version)}`,
    sha256: "h",
    options: {},
    sites,
    position,
  });

  it("有効な各 id の最新バージョンを引き、対象サイトで絞るのは引いた後（SQL に対象サイトの条件を書かない）", async () => {
    const { db, queries } = recordingDb([[]]);

    await resolveScripts(db, undefined, ["site.test"]);

    expect(queries[0]?.sql).toBe(
      'select distinct on ("id") "id", "version", "phase", "source", "sha256", "options", "sites", "params", "archive", "position" ' +
        'from "capture_scripts" where "enabled" = $1 order by "id", "version" desc',
    );
  });

  it("対象サイトの無い物と、起点に合う物だけを残す（合わない最新バージョンの代わりに古いバージョンを出さない）", async () => {
    // DB が返すのは各 id の最新バージョンだけ。google-results は v2 だけが来る（v1 に対象サイトが無くても出てこない）
    const { db } = recordingDb([
      [
        row("autofetch", 1, []),
        row("example-title", 3, ["site.test"]),
        row("google-results", 2, ["www.google.com"]),
      ],
    ]);

    const result = await resolveScripts(db, undefined, ["site.test"]);

    expect(
      result.kind === "ok" && result.scripts.map((s) => `${s.id}@${String(s.version)}`),
    ).toEqual(["autofetch@1", "example-title@3"]);
  });

  it("起点が無ければ、対象サイトの無い物だけ", async () => {
    const { db } = recordingDb([[row("autofetch", 1, []), row("example-title", 1, ["site.test"])]]);

    const result = await resolveScripts(db);

    expect(result.kind === "ok" && result.scripts.map((s) => s.id)).toEqual(["autofetch"]);
  });

  it("写しに対象サイトを入れる（クロールの詳しい所が返す）", async () => {
    const { db } = recordingDb([[row("example-title", 1, ["site.test"])]]);

    const result = await resolveScripts(db, undefined, ["site.test"]);

    expect(result.kind === "ok" && result.scripts[0]?.sites).toEqual(["site.test"]);
  });

  it("既定の実行順で返す（DB は id の順で返すので、引いた後で position の順に並べる）", async () => {
    const { db } = recordingDb([
      [
        row("autofetch", 2, [], 2),
        row("autoscroll", 2, [], 0),
        row("egov-law-search", 1, ["laws.e-gov.go.jp"], 1),
      ],
    ]);

    const result = await resolveScripts(db, undefined, ["laws.e-gov.go.jp"]);

    expect(result.kind === "ok" && result.scripts.map((s) => s.id)).toEqual([
      "autoscroll",
      "egov-law-search",
      "autofetch",
    ]);
  });

  it("position が同じなら id の順（カタログに無い物は、カタログの後ろに id の順で）", async () => {
    const { db } = recordingDb([
      [row("alpha", 1, []), row("autoscroll", 1, [], 0), row("zeta", 1, [])],
    ]);

    const result = await resolveScripts(db);

    expect(result.kind === "ok" && result.scripts.map((s) => s.id)).toEqual([
      "autoscroll",
      "alpha",
      "zeta",
    ]);
  });

  it("写しに position を入れない（走らせるものの記録に順の値は要らない）", async () => {
    const { db } = recordingDb([[row("autoscroll", 1, [], 0)]]);

    const result = await resolveScripts(db);

    expect(result.kind === "ok" && result.scripts[0]).not.toHaveProperty("position");
  });

  it("名指しの並びは、position に関係なくそのまま", async () => {
    const { db } = recordingDb([[row("autofetch", 1, [], 2), row("autoscroll", 1, [], 0)]]);

    const result = await resolveScripts(db, [{ catalog: "autofetch" }, { catalog: "autoscroll" }]);

    expect(result.kind === "ok" && result.scripts.map((s) => s.id)).toEqual([
      "autofetch",
      "autoscroll",
    ]);
  });
});

describe("既定の実行順を書く（カタログの並び）", () => {
  it("並びの添字を、各 id の全てのバージョンに書く（バージョンを絞らない・1 つのトランザクション）", async () => {
    const { db, queries } = recordingDb([]);

    await setScriptPositions(db, ["autoscroll", "autofetch"]);

    expect(queries.map((q) => q.sql.split(" ")[0])).toEqual([
      "begin",
      "update",
      "update",
      "commit",
    ]);
    expect(queries[1]?.sql).toBe('update "capture_scripts" set "position" = $1 where "id" = $2');
    expect(queries[1]?.parameters).toEqual([0, "autoscroll"]);
    expect(queries[2]?.parameters).toEqual([1, "autofetch"]);
  });
});

describe("分類を書く（catalog の category。054）", () => {
  it("各 id の全てのバージョンに、その値を書く（null は分類なし・バージョンを絞らない・1 つのトランザクション）", async () => {
    const { db, queries } = recordingDb([]);

    await setScriptCategories(db, [
      { id: "autoscroll", category: "load" },
      { id: "egov-law-search", category: null },
    ]);

    expect(queries.map((q) => q.sql.split(" ")[0])).toEqual([
      "begin",
      "update",
      "update",
      "commit",
    ]);
    expect(queries[1]?.sql).toBe('update "capture_scripts" set "category" = $1 where "id" = $2');
    expect(queries[1]?.parameters).toEqual(["load", "autoscroll"]);
    expect(queries[2]?.parameters).toEqual([null, "egov-law-search"]);
  });

  it("新しいバージョンは最新バージョンの分類を受け継ぐ（手で足したバージョンが分類なしに落ちない）", async () => {
    const latest = {
      version: 1,
      source: "old;",
      sha256: "h",
      options: {},
      sites: [],
      params: [],
      position: 2,
      category: "load",
    };
    const { db, queries } = recordingDb([[latest], [{ version: 2, sha256: "h" }]]);

    await addScript(db, { id: "autofetch", phase: "behavior", source: "new;" });

    const insert = queries.find((q) => q.sql.startsWith("insert"));
    expect(insert?.sql).toContain('"category"');
    expect(insert?.parameters).toContain("load");
  });
});

describe("新しいバージョンは順を受け継ぐ", () => {
  const latest = {
    version: 1,
    source: "old;",
    sha256: "h",
    options: {},
    sites: [],
    params: [],
    position: 2,
  };

  it("最新バージョンの position を新しいバージョンに書く（手で足したバージョンが後ろへ飛ばない）", async () => {
    const { db, queries } = recordingDb([[latest], [{ version: 2, sha256: "h" }]]);

    await addScript(db, { id: "autofetch", phase: "behavior", source: "new;" });

    const insert = queries.find((q) => q.sql.startsWith("insert"));
    expect(insert?.sql).toContain('"position"');
    expect(insert?.parameters).toContain(2);
  });

  it("最初のバージョンには書かない（列の既定に任せる）", async () => {
    const { db, queries } = recordingDb([[], [{ version: 1, sha256: "h" }]]);

    await addScript(db, { id: "autofetch", phase: "behavior", source: "new;" });

    expect(queries.find((q) => q.sql.startsWith("insert"))?.sql).not.toContain('"position"');
  });
});

describe("選べる capture scripts（GET /api/capture-scripts）", () => {
  it("各 id に 1 行。有効なバージョンがあればその最新、無ければ最新バージョン（既定に入らない物も載せる）", async () => {
    const { db, queries } = recordingDb([[]]);

    await pickable(db);

    expect(queries[0]?.sql).toBe(
      'select distinct on ("id") "id", "version", "phase", "sha256", "sites", "params", "archive", "enabled", "position", "category" from "capture_scripts" ' +
        'order by "id", "enabled" desc, "version" desc',
    );
  });

  it("既定の実行順で返す（capture-workbench の初めの順になる）", async () => {
    const row = (id: string, position: number) => ({ id, enabled: true, position });
    const { db } = recordingDb([
      [row("autofetch", 2), row("autoscroll", 0), row("egov-law-search", 1)],
    ]);

    const rows = await pickable(db);

    expect(rows.map((script) => script.id)).toEqual(["autoscroll", "egov-law-search", "autofetch"]);
  });
});

describe("有効な各 id の最新バージョン（既定が空のときの 400 が使う）", () => {
  it("対象サイトつきで、サイト用の capture scripts も入れる（source は引かない）", async () => {
    const { db, queries } = recordingDb([[]]);

    await enabledLatest(db);

    expect(queries[0]?.sql).toBe(
      'select distinct on ("id") "id", "version", "phase", "sha256", "sites" from "capture_scripts" ' +
        'where "enabled" = $1 order by "id", "version" desc',
    );
  });
});

describe("宣言の形（capture-scripts の check と同じ決まり）", () => {
  /** 断りの文 (`refused.text`)。読めたなら undefined */
  const refusedText = (result: ReturnType<typeof readParams>): string | undefined =>
    "refused" in result ? result.refused.text : undefined;

  it("name の綴りと長さ・kind・required の既定・summary を読み、required を埋めて返す", () => {
    expect(
      readParams(
        [
          { name: "query", kind: "variable", summary: "検索語", schema: { type: "string" } },
          { name: "api_token", kind: "secret", required: true, summary: "鍵" },
        ],
        { summaryRequired: true },
      ),
    ).toEqual([
      {
        name: "query",
        kind: "variable",
        required: false,
        summary: "検索語",
        schema: { type: "string" },
      },
      { name: "api_token", kind: "secret", required: true, summary: "鍵" },
    ]);
  });

  it("配列でない・name の綴り・kind・required・知らない鍵・重複は、その文で断る", () => {
    const bad = (raw: unknown) => refusedText(readParams(raw, { summaryRequired: false }));
    expect(bad({ name: "x" })).toContain("配列");
    expect(bad([{ name: "Query", kind: "variable" }])).toContain('"Query"');
    expect(bad([{ name: "a-b", kind: "variable" }])).toContain('"a-b"');
    expect(bad([{ name: "a".repeat(65), kind: "variable" }])).toContain("64 字まで");
    expect(bad([{ name: "q", kind: "token" }])).toContain("kind は variable か secret");
    expect(bad([{ name: "q", kind: "variable", required: "yes" }])).toContain("required は");
    expect(bad([{ name: "q", kind: "variable", default: "x" }])).toContain("知らない鍵: default");
    expect(
      bad([
        { name: "q", kind: "variable", schema: { type: "string" } },
        { name: "q", kind: "secret" },
      ]),
    ).toContain("q が 2 度ある");
    expect(
      bad(Array.from({ length: 33 }, (_, i) => ({ name: `p${String(i)}`, kind: "variable" }))),
    ).toContain("32 個まで");
  });

  it("summary は catalog では空にできず、このクロール専用の script では省ける", () => {
    expect(
      refusedText(readParams([{ name: "q", kind: "variable" }], { summaryRequired: true })),
    ).toContain("summary が空");
    expect(
      readParams([{ name: "q", kind: "variable", schema: { type: "string" } }], {
        summaryRequired: false,
      }),
    ).toEqual([{ name: "q", kind: "variable", required: false, schema: { type: "string" } }]);
  });

  it("変数の値の形 (schema) は鍵 4 つだけを読み、シークレットには書けない", () => {
    const one = (schema: unknown, kind = "variable") =>
      readParams([{ name: "q", kind, schema }], { summaryRequired: false });
    expect(one({ type: "string", minLength: 1, maxLength: 9 })).toEqual([
      {
        name: "q",
        kind: "variable",
        required: false,
        schema: { type: "string", minLength: 1, maxLength: 9 },
      },
    ]);
    expect(one({ type: "string", enum: ["a", "b"] })).toEqual([
      {
        name: "q",
        kind: "variable",
        required: false,
        schema: { type: "string", enum: ["a", "b"] },
      },
    ]);
    const refused = (schema: unknown, kind?: string) => refusedText(one(schema, kind));
    expect(refused(undefined)).toContain("schema が無い");
    expect(refused({ type: "number" })).toContain("type は string だけ");
    expect(refused({ type: "string", pattern: "x" })).toContain("知らない鍵: pattern");
    expect(refused({ type: "string", minLength: -1 })).toContain("0 以上の整数");
    expect(refused({ type: "string", maxLength: 1.5 })).toContain("0 以上の整数");
    expect(refused({ type: "string", enum: [] })).toContain("enum は文字列の列");
    expect(refused({ type: "string", enum: [1] })).toContain("enum は文字列の列");
    expect(refused({ type: "string" }, "secret")).toContain("kind: variable だけ");
  });

  it("archive は kind: secret の宣言だけが持ち、keep なら写す（写さないと、残すつもりの値が黙って隠れる）", () => {
    expect(
      readParams(
        [
          { name: "note", kind: "secret", required: true, summary: "メモ", archive: "keep" },
          { name: "password", kind: "secret", summary: "鍵" },
        ],
        { summaryRequired: true },
      ),
    ).toEqual([
      { name: "note", kind: "secret", required: true, summary: "メモ", archive: "keep" },
      { name: "password", kind: "secret", required: false, summary: "鍵" },
    ]);
  });

  it("archive の値は keep だけ、変数には書けない。どちらもその文で断る", () => {
    const one = (entry: Record<string, unknown>) =>
      refusedText(readParams([{ name: "q", ...entry }], { summaryRequired: false }));
    expect(one({ kind: "secret", archive: "hide" })).toContain('archive は "keep" だけ');
    expect(one({ kind: "secret", archive: "hide" })).toContain('"hide"');
    expect(one({ kind: "secret", archive: true })).toContain('archive は "keep" だけ');
    expect(one({ kind: "variable", schema: { type: "string" }, archive: "keep" })).toContain(
      "archive を書けるのは kind: secret だけ",
    );
  });
});

describe("宣言を足す（対象サイトと同じ扱い）", () => {
  const declared: ScriptParam[] = [
    { name: "query", kind: "variable", required: false, summary: "検索語" },
  ];
  const latest = {
    version: 1,
    source: "x;",
    sha256: "h",
    options: {},
    sites: [],
    params: declared,
    archive: "source",
  };

  it("jsonb の中の鍵は camelCase に写さない（宣言の名前 api_token はそのまま読める）", async () => {
    // 本物と同じ plugin (`columnNamePlugin`)。既定の CamelCasePlugin は入れ子の鍵まで直すので、
    // api_token が apiToken に化けて、capture scripts が読む名前と食い違う
    const row = {
      id: "members-only",
      version: 1,
      params: [{ name: "api_token", kind: "secret", required: true, summary: "鍵" }],
      options: { max_steps: 60 },
    };
    const { db } = recordingDb([[row]]);

    const result = await readScript(db, "members-only", 1);

    expect(result).toEqual(row);
  });

  it("宣言を渡さなければ、中身が同じならバージョンを増やさない（意見が無い）", async () => {
    const { db, queries } = recordingDb([[latest]]);

    const result = await addScript(db, { id: "egov-law-search", phase: "behavior", source: "x;" });

    expect(queries.map((q) => q.sql.split(" ")[0])).toEqual(["begin", "select", "commit"]);
    expect(result.reused).toBe(true);
  });

  it("違う宣言を渡せば、中身が同じでもバージョンを足し、宣言を JSON で書く", async () => {
    const { db, queries } = recordingDb([[latest], [{ version: 2, sha256: "h" }]]);
    const params = [
      { name: "query", kind: "variable" as const, required: true, summary: "検索語" },
    ];

    const result = await addScript(db, {
      id: "egov-law-search",
      phase: "behavior",
      source: "x;",
      params,
    });

    expect(queries[2]?.sql).toContain('insert into "capture_scripts"');
    expect(queries[2]?.sql).toContain('"params"');
    expect(queries[2]?.parameters).toContainEqual(JSON.stringify(params));
    expect(result.version).toBe(2);
  });

  it("同じ宣言を渡せば、バージョンを増やさない", async () => {
    const { db, queries } = recordingDb([[latest]]);

    await addScript(db, {
      id: "egov-law-search",
      phase: "behavior",
      source: "x;",
      params: latest.params,
    });

    expect(queries.map((q) => q.sql.split(" ")[0])).toEqual(["begin", "select", "commit"]);
  });

  it("jsonb が鍵の順を並べ替えて返しても、同じ宣言・同じ options と見なす（バージョンを増やさない）", async () => {
    // Postgres の jsonb は短い鍵を先に並べる。書いた順 (name, kind, required, summary) のまま文字列で比べると、
    // 2 度目の import が毎回新しいバージョンを足す (CI の smoke で実測)
    const fromJsonb = {
      ...latest,
      params: [{ kind: "variable", name: "query", summary: "検索語", required: false }],
      options: { b: 1, a: "x" },
    };
    const { db, queries } = recordingDb([[fromJsonb]]);

    const result = await addScript(db, {
      id: "egov-law-search",
      phase: "behavior",
      source: "x;",
      options: { a: "x", b: 1 },
      params: declared,
    });

    expect(queries.map((q) => q.sql.split(" ")[0])).toEqual(["begin", "select", "commit"]);
    expect(result.reused).toBe(true);
  });
});

describe("アーカイブに残す物を足す", () => {
  const latest = {
    version: 3,
    source: "x;",
    sha256: "h",
    options: {},
    sites: [],
    params: [],
    archive: "digest",
  };
  const add = async (row: object, input: Partial<Parameters<typeof addScript>[1]> = {}) => {
    const { db, queries } = recordingDb([[row], [{ version: 4, sha256: "h" }]]);
    const result = await addScript(db, { id: "a", phase: "behavior", source: "x;", ...input });
    return { result, insert: queries.find((q) => q.sql.startsWith("insert")) };
  };

  it("省けば最新バージョンの物を受け継ぐ —— 隠していた物を、中身を直しただけで残し始めない", async () => {
    const { result, insert } = await add(latest, { source: "y;" });
    expect(result).toMatchObject({ version: 4, archive: "digest" });
    expect(insert?.parameters).toContain("digest");
  });

  it("違う物を渡せば、中身が同じでもバージョンを足す。同じ物なら足さない", async () => {
    expect((await add(latest, { archive: "source" })).result).toMatchObject({
      version: 4,
      archive: "source",
    });
    expect((await add(latest, { archive: "digest" })).result.reused).toBe(true);
  });

  it("隠すバージョンが渡す値を持つことになるなら、足さずに断る。最新バージョンが持つ値も、黙って落とさない", async () => {
    const tuned = { ...latest, archive: "source", options: { n: 1 } };
    for (const [row, input] of [
      [latest, { options: { n: 1 } }],
      [tuned, { archive: "digest" }],
    ] as const) {
      await expect(add(row, input)).rejects.toBeInstanceOf(HiddenWithOptions);
    }
    const { result } = await add(tuned, { archive: "digest", options: {} });
    expect(result.archive).toBe("digest");
  });

  it("hidden- で始まる id は、別名と見分けられないので登録させない", () => {
    expect(catalogIdRefusal("hidden-1")).toContain("別名");
    expect(catalogIdRefusal("hide-webdriver")).toBeUndefined();
  });
});

describe("対象サイトを足す（options と同じ扱い）", () => {
  const latest = {
    version: 1,
    source: "x;",
    sha256: "h",
    options: {},
    sites: ["site.test"],
    params: [],
    archive: "source",
  };

  it("対象サイトを渡さなければ、中身が同じならバージョンを増やさない（意見が無い）", async () => {
    const { db, queries } = recordingDb([[latest]]);

    const result = await addScript(db, { id: "example-title", phase: "behavior", source: "x;" });

    expect(queries.map((q) => q.sql.split(" ")[0])).toEqual(["begin", "select", "commit"]);
    expect(result.reused).toBe(true);
  });

  it("違う対象サイトを渡せば、中身が同じでもバージョンを足す", async () => {
    const { db, queries } = recordingDb([[latest], [{ version: 2, sha256: "h" }]]);

    const result = await addScript(db, {
      id: "example-title",
      phase: "behavior",
      source: "x;",
      sites: ["www.site.test"],
    });

    expect(queries[2]?.sql).toContain('insert into "capture_scripts"');
    expect(queries[2]?.parameters).toContainEqual(["www.site.test"]);
    expect(result.version).toBe(2);
  });

  it("同じ対象サイトを渡せば、バージョンを増やさない", async () => {
    const { db, queries } = recordingDb([[latest]]);

    await addScript(db, {
      id: "example-title",
      phase: "behavior",
      source: "x;",
      sites: ["site.test"],
    });

    expect(queries.map((q) => q.sql.split(" ")[0])).toEqual(["begin", "select", "commit"]);
  });
});
