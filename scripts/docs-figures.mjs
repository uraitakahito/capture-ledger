#!/usr/bin/env node
// docs の「データベース」と「アーキテクチャ」の図を Archify (https://github.com/tt-a1i/archify。MIT) で描く・描いた物が元より
// 古くないかを見る。
//
//   元        docs-site/figures/databases.json      表・列・結び・図ごとの置き場。日本語と英語を 1 つの file に持つ
//             docs-site/figures/architecture.json   図ごとの Archify の入力 (spec) と、箱から飛ぶ先。言語の持ち方は同じ
//   描いた物  docs-site/public/figures/databases/index.html・docs-site/public/ja/figures/databases/index.html
//               全部の表と列の図 (Archify の操作できるページ。1 つの file で閉じ、どこへも取りに行かない)
//             docs-site/src/figures/db-<名>.<言語>.svg・docs-site/src/figures/arch-<名>.<言語>.svg
//               ページの中の図。ページの色を読み、表や箱から解説へ飛べる (src/plugins/hast-docs-figure.ts が埋める)
//
//   ARCHIFY=<Archify の bin/archify.mjs の path> node scripts/docs-figures.mjs   描き直す
//   node scripts/docs-figures.mjs --check   描いた物が元と合うか・図の link の先の見出しが在るかを見る (site:check が走らせる。Archify は要らない)
//   node scripts/docs-figures.mjs --built   ビルドしたサイトのページに図が入り、図の link の先が在るかを見る (site:check がビルドの後に走らせる)
//
// 描いた物は repo に入れ、手で直さない。元と、この script (ARCHIFY_VERSION も中に在る) の sha256 を描いた物に書き、
// --check は、その sha256 と今の物を比べる。元の表と列が本物の DB と合うかは src/tools/db-figures-smoke.ts が CI で見る。
// 描き直し方は docs の「開発環境」の「ページの図を描き直す」。
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const ARCHIFY_VERSION = "3.3.5";
const BASE = "/capture-ledger/";
const LANGS = ["en", "ja"];

// ページの中の図は、本文の欄に合わせて縮む (src/styles/figures.css)。読ませる字が、映って MIN_TEXT_PX を割る幅までは
// 縮めない (それより狭い欄では横に送る)。読ませる字は、表の図では列の名と型 (Archify の 10.5px)、DB の全体像では箱の名前
// (figures.css の 12px)、「アーキテクチャ」の図では線の名前 (figures.css の 11px)。
const TEXT_PX = 10.5;
const BOX_TEXT_PX = 12;
const EDGE_TEXT_PX = 11;
const MIN_TEXT_PX = 8.9;
// 広い画面での本文の欄 (Starlight の --sl-content-width の 45rem)。最小の幅がこれを超える図は、どの画面でも右端が切れる。
const COLUMN_PX = 720;

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const SVG_DIR = join(root, "docs-site/src/figures");
const pageOf = (lang) =>
  join(root, "docs-site/public", lang === "en" ? "" : lang, "figures/databases/index.html");
const docsOf = (lang) => join(root, "docs-site/src/content/docs", lang === "en" ? "" : lang);

/** 図の元 1 つと、それから描いた物の頭に書く覚え書き。 */
const readSource = (name) => {
  const file = `docs-site/figures/${name}.json`;
  const bytes = readFileSync(join(root, file));
  const digest = createHash("sha256")
    .update(bytes)
    .update(readFileSync(fileURLToPath(import.meta.url)))
    .digest("hex");
  return {
    json: JSON.parse(bytes.toString("utf8")),
    note: `<!-- ${file} から Archify ${ARCHIFY_VERSION} で描いた物。手で直さない (scripts/docs-figures.mjs)。sha256:${digest} -->`,
  };
};
const { json: source, note: DB_NOTE } = readSource("databases");
const { json: architecture, note: ARCH_NOTE } = readSource("architecture");

const fail = (message) => {
  console.error(`NG: ${message}`);
  process.exit(1);
};

// ─── 元を読む ──────────────────────────────────────────────────────────────

/** 列の 1 行「<名> <型>[?] [pk] [uk] [-> <表>.<列>]…」を読む。`?` は NULL の入る列。 */
const parseColumn = (line) => {
  const [head, ...references] = line.split(" -> ");
  const words = head.split(" ");
  const keys = words.filter((word) => word === "pk" || word === "uk");
  const type = words
    .slice(1)
    .filter((word) => !keys.includes(word))
    .join(" ");
  return { name: words[0], type, keys, references };
};

const tables = new Map(
  Object.entries(source.tables).map(([name, table]) => [
    name,
    { ...table, columns: table.columns.map(parseColumn) },
  ]),
);
const groups = new Map(source.groups.map((group) => [group.id, group]));

/** { ja, en } を、その言語の字にする。 */
const localize = (value, lang) => {
  if (Array.isArray(value)) return value.map((item) => localize(item, lang));
  if (value === null || typeof value !== "object") return value;
  if (Object.keys(value).sort().join() === "en,ja") return value[lang];
  return Object.fromEntries(Object.entries(value).map(([key, v]) => [key, localize(v, lang)]));
};

/** 解説の在り処 (docs の中の path と #見出し)。 */
const targetOf = (page, lang) => (typeof page === "string" ? page : page[lang]);
const hrefOf = (page, lang) => `${BASE}${lang === "en" ? "" : `${lang}/`}${targetOf(page, lang)}`;

/** 外部キーを、制約ごとにまとめる (同じ表の別々の列を指す分は 1 つ、同じ列を 2 度指せば 2 つ)。 */
const foreignKeysOf = (name) => {
  const found = [];
  for (const column of tables.get(name).columns) {
    for (const reference of column.references) {
      const [to, toColumn] = reference.split(".");
      let key = found.find((k) => k.to === to && !k.toColumns.includes(toColumn));
      if (key === undefined) found.push((key = { from: name, to, columns: [], toColumns: [] }));
      key.columns.push(column);
      key.toColumns.push(toColumn);
    }
  }
  return found;
};

// ─── Archify の入力を組む ──────────────────────────────────────────────────

const attribute = ({ name, type, keys, references }) => {
  const key = [...keys, ...(references.length > 0 ? ["fk"] : [])];
  return {
    name,
    type,
    ...(key.length > 0 ? { key } : {}),
    ...(references.length > 0 ? { references: references[0] } : {}),
  };
};

/** 実線は外部キー、点線は値だけの結び (外部キーは無い)。図に出ている列の分だけを引く。 */
const relationshipsOf = (shown) => {
  const has = (table, column) => shown.get(table)?.includes(column) ?? false;
  const solid = [...shown.keys()].flatMap((name) =>
    foreignKeysOf(name)
      .filter(({ to, columns }) => to !== name && shown.has(to) && has(name, columns[0].name))
      .map(({ to, columns }) => {
        const primary = tables.get(name).columns.filter((column) => column.keys.includes("pk"));
        const whole =
          primary.length === columns.length && primary.every((column) => columns.includes(column));
        return {
          id: `${to}--${name}--${columns[0].name}`,
          from: to,
          to: name,
          fromCardinality: "one",
          ...(columns.some((column) => column.type.endsWith("?")) ? { fromOptional: true } : {}),
          toCardinality: whole ? "one" : "many",
          toOptional: true,
        };
      }),
  );
  const dashed = source.links.flatMap(([from, to]) => {
    const [fromTable, fromColumn] = from.split(".");
    const [toTable, toColumn] = to.split(".");
    if (!has(fromTable, fromColumn) || !has(toTable, toColumn)) return [];
    return {
      id: `${toTable}--${fromTable}--${fromColumn}`,
      from: toTable,
      to: fromTable,
      fromCardinality: "one",
      fromOptional: true,
      toCardinality: "many",
      toOptional: true,
      identifying: false,
      variant: "dashed",
    };
  });
  return [...solid, ...dashed];
};

const erd = (lang, title, description, entities, relationships, rest) => ({
  schema_version: 1,
  diagram_type: "erd",
  meta: {
    title,
    locale: lang,
    output: "figure.html",
    quality_profile: "standard",
    feedback_links: false,
    translations: {
      "diagram.description.erd": description,
      "node.context.erd": lang === "ja" ? "表" : "Table",
    },
    ...rest.meta,
  },
  layout: { mode: "grid", ...rest.layout },
  entities,
  relationships,
  ...(rest.cards ? { cards: rest.cards } : {}),
});

/** 全部の表と列の図。 */
const wholeErd = (lang) => {
  const { whole } = source;
  const shown = new Map(
    Object.keys(whole.at).map((name) => [name, tables.get(name).columns.map((c) => c.name)]),
  );
  const entities = Object.entries(whole.at).map(([name, [row, col]]) => ({
    id: name,
    label: name,
    tag: groups.get(tables.get(name).group)[lang],
    row,
    col,
    attributes: tables.get(name).columns.map(attribute),
  }));
  const colon = lang === "ja" ? "：" : ": ";
  const cards = [
    ...source.groups.map((group) => ({
      dot: group.dot,
      title: group[lang],
      items: [...tables]
        .filter(([, table]) => table.group === group.id)
        .map(([name, table]) => `[${name}](${name})${colon}${table[lang]}`),
    })),
    ...localize(whole.cards, lang),
  ];
  return erd(lang, whole.title[lang], whole.description[lang], entities, relationshipsOf(shown), {
    cards,
  });
};

/** ページの中の図。出さない列の数は、最後の行に書く。 */
const partErd = (figure, lang) => {
  const shown = new Map(
    Object.entries(figure.tables).map(([name, { columns }]) => [name, columns]),
  );
  const entities = Object.entries(figure.tables).map(([name, { at, columns }]) => {
    const table = tables.get(name);
    const byName = new Map(table.columns.map((column) => [column.name, column]));
    const rest = table.columns.length - columns.length;
    return {
      id: name,
      label: name,
      row: at[0],
      col: at[1],
      attributes: [
        ...columns.map((column) => attribute(byName.get(column))),
        ...(rest > 0 ? [{ name: lang === "ja" ? `ほか ${rest} 列` : `${rest} more` }] : []),
      ],
    };
  });
  return erd(lang, figure.title[lang], figure.title[lang], entities, relationshipsOf(shown), {
    meta: { legend: { mode: "hidden" } },
    layout: source.partLayout,
  });
};

// ─── 描く ──────────────────────────────────────────────────────────────────

const archify = (...args) => {
  const run = spawnSync(process.execPath, [process.env.ARCHIFY, ...args], { encoding: "utf8" });
  if (run.status !== 0) fail(`archify ${args.join(" ")}\n${run.stdout}${run.stderr}`);
};

/** 脇のカードの「[表](表)」を、表の解説への link にする。Archify のカードは字だけなので、描いた後に足す。 */
const linkCards = (html, lang) =>
  html.replaceAll(/\[([a-z_]+)\]\(\1\)/g, (_, name) => {
    const href = hrefOf(tables.get(name).page, lang);
    return `<a href="${href}">${name}</a>`;
  });

const escapeText = (text) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/** 表・箱・囲みと線の収まる範囲。Archify の周りの余白は、ページの中では空きすぎるので切る。 */
const extentOf = (body) => {
  const xs = [];
  const ys = [];
  const number = (tag, key) => Number(new RegExp(` ${key}="([\\d.-]+)"`).exec(tag)[1]);
  for (const [tag] of body.matchAll(/<rect [^>]*class="c-(?:mask|region)[^>]*>/g)) {
    xs.push(number(tag, "x"), number(tag, "x") + number(tag, "width"));
    ys.push(number(tag, "y"), number(tag, "y") + number(tag, "height"));
  }
  for (const [, d] of body.matchAll(/<path [^>]*?d="([^"]*)"[^>]*class="a-/g)) {
    d.match(/-?[\d.]+/g).forEach((value, i) => (i % 2 === 0 ? xs : ys).push(Number(value)));
  }
  const margin = 6;
  const x = Math.floor(Math.min(...xs) - margin);
  const y = Math.floor(Math.min(...ys) - margin);
  return {
    x,
    y,
    width: Math.ceil(Math.max(...xs) + margin) - x,
    height: Math.ceil(Math.max(...ys) + margin) - y,
  };
};

/**
 * Archify の SVG から、ページに埋める分だけを残す。字の font・色・動きの CSS は落とし、色は docs の
 * src/styles/figures.css が class に付ける (明るい・暗いに付いていく)。表は解説への link で包む。
 * 印の id は、1 ページに何枚も埋めても混ざらないように、図の名を頭に付ける。
 */
const embeddable = (svg, name, { note, title, own, links, textPx = TEXT_PX }) => {
  let body = svg
    .replaceAll(/<style[\s\S]*?<\/style>/g, "")
    .replaceAll(/<metadata[\s\S]*?<\/metadata>/g, "")
    .replaceAll(/<!--[\s\S]*?-->/g, "")
    .replace(/^[\s\S]*?<svg[^>]*>/, "")
    .replace(/<\/svg>\s*$/, "")
    .replaceAll(/<(title|desc) id="archify[^>]*>[\s\S]*?<\/\1>/g, "")
    .replaceAll(/<rect width="100%"[^>]*\/>/g, "")
    .replaceAll(/<rect class="archify-bake-background"[^>]*\/>/g, "")
    .replaceAll('fill="none" stroke="#ffffff"', 'class="fig-halo"')
    .replaceAll(/<pattern[\s\S]*?<\/pattern>/g, "")
    .replaceAll(/ (?:data-(?!node-id|er-badge)[a-z-]+|aria-[a-z]+|tabindex|role)="[^"]*"/g, "")
    .replaceAll(/ style="[^"]*"/g, "");
  // 使っていない印を落とす
  body = body.replaceAll(/<marker id="([^"]+)"[\s\S]*?<\/marker>/g, (marker, id) =>
    body.includes(`url(#${id})`) ? marker : "",
  );
  body = body
    .replaceAll(/<marker id="/g, `<marker id="${name}-`)
    .replaceAll("url(#", `url(#${name}-`);
  // class は、表の図の節には在り、全体像の図の節には無い
  body = body.replaceAll(
    /<g id="node-[^"]*" data-node-id="([^"]+)"(?: class="([^"]*)")?>([\s\S]*?)<\/title>/g,
    (_, id, classes = "") => {
      const link = links(id);
      if (link === undefined) fail(`${name}: ${id} の解説の在り処が無い`);
      const guest = own(id) ? "" : " fig-guest";
      return `<g data-node-id="${id}" class="${`fig-node${guest} ${classes}`.trim()}"><title>${escapeText(link.title)}</title>`;
    },
  );
  const left = /<g id="node-[^>]*>/.exec(body);
  if (left !== null) fail(`${name}: link で包めない節が残っている (${left[0]})`);
  // 節の <g> … </g> を <a> で包む。中の <g> の入れ子を数えて閉じる所を見つける
  let out = "";
  let rest = body;
  for (;;) {
    const at = rest.search(/<g data-node-id="/);
    if (at < 0) break;
    const id = /data-node-id="([^"]+)"/.exec(rest.slice(at))[1];
    const tag = /<g\b|<\/g>/g;
    tag.lastIndex = at;
    let depth = 0;
    let end;
    for (let m = tag.exec(rest); m !== null; m = tag.exec(rest)) {
      depth += m[0] === "</g>" ? -1 : 1;
      if (depth === 0) {
        end = m.index + 4;
        break;
      }
    }
    const node = rest.slice(at, end).replace(/ data-node-id="[^"]*"/, "");
    out += `${rest.slice(0, at)}<a href="${links(id).href}">${node}</a>`;
    rest = rest.slice(end);
  }
  out = (out + rest)
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "")
    .join("\n");
  const color = /="#[0-9a-f]{3,8}"/.exec(out);
  if (color !== null) fail(`${name}: 色が残っている (${color[0]})`);
  const { x, y, width, height } = extentOf(out);
  const minWidth = Math.ceil((width * MIN_TEXT_PX) / textPx);
  if (minWidth > COLUMN_PX) {
    fail(
      `${name}: 最小の幅 ${minWidth}px が、本文の欄 ${COLUMN_PX}px に収まらない (図を狭く組み直す)`,
    );
  }
  return [
    note,
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${x} ${y} ${width} ${height}" width="${width}" height="${height}" style="min-width:${minWidth}px" class="${name.slice(0, -3)}" role="group" aria-label="${escapeText(title)}">`,
    out,
    "</svg>",
    "",
  ].join("\n");
};

const draw = () => {
  if (!process.env.ARCHIFY) fail("ARCHIFY に Archify の bin/archify.mjs の path を入れる");
  const { version } = JSON.parse(
    readFileSync(join(dirname(process.env.ARCHIFY), "../package.json"), "utf8"),
  );
  if (version !== ARCHIFY_VERSION) {
    fail(
      `Archify のバージョンが ${version} (${ARCHIFY_VERSION} で描く。上げる時は、この script の ARCHIFY_VERSION を直して全部描き直す)`,
    );
  }
  const work = mkdtempSync(join(tmpdir(), "docs-figures-"));
  const put = (file, text) => {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
    console.log(`描いた: ${relative(root, file)}`);
  };
  /** 入力を書き、Archify に渡す file の名を返す。 */
  const input = (name, spec) => {
    const file = join(work, `${name}.json`);
    writeFileSync(file, JSON.stringify(spec, null, 2));
    return file;
  };
  const svgOf = (type, name, spec) => {
    archify("export-svg", type, input(name, spec), join(work, `${name}.svg`), "--theme", "light");
    return readFileSync(join(work, `${name}.svg`), "utf8");
  };

  /** 元が Archify の入力 (spec) をそのまま持つ図。表の図と違い、箱ごとに飛ぶ先 (links) を持つ。 */
  const putSpec = (note, name, figure, lang, textPx) => {
    const spec = localize(figure.spec, lang);
    put(
      join(SVG_DIR, `${name}.${lang}.svg`),
      embeddable(svgOf(spec.diagram_type, `${name}.${lang}`, spec), `${name}-${lang}`, {
        note,
        title: figure.title[lang],
        textPx,
        own: () => true,
        links: (id) => {
          const link = figure.links[id];
          return link && { href: hrefOf(link.page, lang), title: link.title[lang] };
        },
      }),
    );
  };

  rmSync(SVG_DIR, { recursive: true, force: true });
  for (const lang of LANGS) {
    const html = join(work, `whole.${lang}.html`);
    archify("render", "erd", input(`whole.${lang}`, wholeErd(lang)), html, "--quality", "standard");
    const page = linkCards(readFileSync(html, "utf8"), lang);
    put(pageOf(lang), page.replace("\n", `\n${DB_NOTE}\n`));

    putSpec(DB_NOTE, "db-overview", source.overview, lang, BOX_TEXT_PX);
    for (const figure of architecture.figures) {
      putSpec(ARCH_NOTE, `arch-${figure.id}`, figure, lang, EDGE_TEXT_PX);
    }
    for (const figure of source.figures) {
      put(
        join(SVG_DIR, `db-${figure.id}.${lang}.svg`),
        embeddable(
          svgOf("erd", `${figure.id}.${lang}`, partErd(figure, lang)),
          `db-${figure.id}-${lang}`,
          {
            note: DB_NOTE,
            title: figure.title[lang],
            own: (id) => tables.get(id).group === figure.id,
            links: (id) => ({
              href: hrefOf(tables.get(id).page, lang),
              title: `${id} — ${tables.get(id)[lang]}`,
            }),
          },
        ),
      );
    }
  }
  rmSync(work, { recursive: true });
};

// ─── 見る ──────────────────────────────────────────────────────────────────

/** Starlight (github-slugger) が見出しに付ける id。docs の見出しに出る字の分だけ。 */
const slug = (heading) =>
  heading
    .replaceAll("`", "")
    .trim()
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{M}\p{N}\p{Pc}\- ]/gu, "")
    .replaceAll(" ", "-");

const check = () => {
  const problems = [];
  const expected = new Map(
    LANGS.flatMap((lang) => [
      [pageOf(lang), DB_NOTE],
      ...["overview", ...source.figures.map((figure) => figure.id)].map((name) => [
        join(SVG_DIR, `db-${name}.${lang}.svg`),
        DB_NOTE,
      ]),
      ...architecture.figures.map((figure) => [
        join(SVG_DIR, `arch-${figure.id}.${lang}.svg`),
        ARCH_NOTE,
      ]),
    ]),
  );
  for (const [file, note] of expected) {
    const name = relative(root, file);
    if (!existsSync(file)) problems.push(`${name} が無い`);
    else if (!readFileSync(file, "utf8").slice(0, 1000).includes(note)) {
      problems.push(`${name} が、元か描く script の今の中身で描いた物でない`);
    }
  }
  for (const name of existsSync(SVG_DIR) ? readdirSync(SVG_DIR) : []) {
    const file = join(SVG_DIR, name);
    if (!expected.has(file)) problems.push(`${relative(root, file)} は、元に無い図`);
  }

  const pages = [
    ...[...tables.values()].map((table) => table.page),
    ...[source.overview, ...architecture.figures].flatMap(({ links }) =>
      Object.values(links).map((link) => link.page),
    ),
  ];
  for (const lang of LANGS) {
    for (const destination of pages) {
      const target = targetOf(destination, lang);
      const [path, anchor] = target.split("#");
      const page = join(docsOf(lang), path.replace(/\/$/, ""));
      const file = [`${page}.md`, `${page}.mdx`].find((name) => existsSync(name));
      const headings = file
        ? [...readFileSync(file, "utf8").matchAll(/^#{2,6} (.+)$/gm)].map((m) => slug(m[1]))
        : undefined;
      if (headings === undefined || (anchor !== undefined && !headings.includes(anchor))) {
        problems.push(`図の link の先が無い (${lang}): ${target}`);
      }
    }
  }
  for (const [name, table] of tables) {
    if (!(name in source.whole.at)) problems.push(`${name} が、全部の表の図 (whole.at) に無い`);
    if (!groups.has(table.group)) problems.push(`${name} の group ${table.group} が無い`);
  }
  // 全体像の箱の「N 表」は元に手で書くので、まとまりの表の数と照らす。箱 openfga は OpenFGA その物で、その DB の表の箱は relations
  for (const group of groups.keys()) {
    const count = [...tables.values()].filter((table) => table.group === group).length;
    const id = group === "openfga" ? "relations" : group;
    const box = source.overview.spec.components.find((component) => component.id === id);
    if (box?.sublabel.ja !== `${count} 表` || box.sublabel.en !== `${count} tables`) {
      problems.push(`全体像の箱 ${id} の数が、まとまりの表の数 (${count}) と違う`);
    }
  }
  for (const figure of source.figures) {
    for (const [name, { columns }] of Object.entries(figure.tables)) {
      const known = tables.get(name)?.columns.map((column) => column.name) ?? [];
      for (const column of columns.filter((c) => !known.includes(c))) {
        problems.push(`図 ${figure.id} の ${name}.${column} が、表に無い`);
      }
    }
  }

  if (problems.length > 0) {
    for (const problem of new Set(problems)) console.error(`NG: ${problem}`);
    console.error("描き直しは scripts/docs-figures.mjs (元と一緒に commit する)");
    process.exit(1);
  }
  console.log(`docs の図は元と合う (${expected.size} 個の file)`);
};

/**
 * ビルドしたサイト (docs-site/dist) を見る。図の印が差し替わらなくてもビルドは通り、空の <figure> が出るだけなので、
 * 出来たページで数える。link の先の id も、Starlight が本当に付けた物と照らす。
 */
const checkBuilt = () => {
  const dist = join(root, "docs-site/dist");
  const pages = [
    { page: "databases/", count: 1 + source.figures.length },
    { page: "architecture/", count: architecture.figures.length },
  ];
  const problems = [];
  let links = 0;
  for (const lang of LANGS) {
    const at = lang === "en" ? "" : `${lang}/`;
    const figures = pages.flatMap(({ page, count }) => {
      const html = readFileSync(join(dist, at, page, "index.html"), "utf8");
      const found = [
        ...html.matchAll(/<figure class="docs-figure not-content"><svg[\s\S]*?<\/figure>/g),
      ].map((m) => m[0]);
      if (found.length !== count || html.includes("data-docs-figure")) {
        problems.push(`${at}${page} の図が ${count} 枚でない (${found.length} 枚)`);
      }
      found.forEach((svg, i) => {
        if (!svg.includes("<a ")) problems.push(`${at}${page} の ${i + 1} 枚目の図に link が無い`);
      });
      return found;
    });
    const hrefs = figures.flatMap((svg) => [...svg.matchAll(/ href="([^"]+)"/g)].map((m) => m[1]));
    for (const href of new Set(hrefs)) {
      links += 1;
      const [path, anchor] = href.slice(BASE.length).split("#");
      const file = join(dist, path, "index.html");
      if (!href.startsWith(BASE) || !existsSync(file))
        problems.push(`図の link の先が無い: ${href}`);
      else if (anchor && !readFileSync(file, "utf8").includes(`id="${anchor}"`)) {
        problems.push(`図の link の先の見出しが無い: ${href}`);
      }
    }
    if (!existsSync(join(dist, at, "figures/databases/index.html"))) {
      problems.push(`${at}figures/databases/ (全部の表と列の図) が無い`);
    }
  }
  if (problems.length > 0) fail(problems.join("\nNG: "));
  console.log(
    `ビルドしたサイトに図が入っている (${pages.reduce((sum, { count }) => sum + count, 0)} 枚 × ${LANGS.length} 言語・link ${links} 本)`,
  );
};

if (process.argv[2] === "--check") check();
else if (process.argv[2] === "--built") checkBuilt();
else if (process.argv[2] === undefined) draw();
else fail("使い方: node scripts/docs-figures.mjs [--check | --built]");
