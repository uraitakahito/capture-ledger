import { readFileSync } from "node:fs";
import { strict as assert } from "node:assert";
import { URL } from "node:url";
const read = (path) => readFileSync("docs-site/dist/" + path, "utf8");
const spec = read("api-reference/capture-ledger.openapi.json");
assert.equal(spec, readFileSync("generated/openapi.json", "utf8"));
const ids = Object.values(JSON.parse(spec).paths)
  .flatMap((methods) => Object.values(methods).map((op) => op.operationId))
  .sort();
assert(ids.length && ids.every(Boolean));
assert.equal(new Set(ids).size, ids.length);
const locales = ["", "ja/"];
for (const locale of locales) {
  const href = "/capture-ledger/" + locale + "api-reference/";
  for (const file of ["index.html", "quickstart/index.html"]) {
    assert(read(locale + file).includes('href="' + href + '"'), locale + file + " → " + href);
  }
  assert(read(locale + "api-reference/index.html").includes('id="redoc-container"'));
}
if (process.argv.includes("--browser")) {
  const { default: puppeteer } = await import("puppeteer");
  const browser = await puppeteer.launch({ headless: true });
  try {
    for (const locale of locales) {
      const page = await browser.newPage();
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      // 静的な成果物のみで動くかを調べる。ブラウザからの HTTP 要求に dist の内容で応答する。
      await page.setRequestInterception(true);
      page.on("request", (req) => {
        const url = new URL(req.url());
        if (url.protocol === "blob:" || url.protocol === "data:") return req.continue();
        if (url.origin !== "https://docs.test" || !url.pathname.startsWith("/capture-ledger/"))
          return req.abort();
        const path = url.pathname.slice("/capture-ledger/".length).replace(/\/$/, "/index.html");
        const type = {
          html: "text/html",
          css: "text/css",
          js: "application/javascript",
          json: "application/json",
        }[path.split(".").pop()];
        if (!type) return req.abort();
        return req.respond({ contentType: type + "; charset=utf-8", body: read(path) });
      });
      await page.goto("https://docs.test/capture-ledger/" + locale + "api-reference/");
      await page.waitForSelector('.api-content [data-section-id*="operation/"]');
      const shown = await page.$$eval('.api-content [data-section-id*="operation/"]', (els) =>
        els.map((el) => el.getAttribute("data-section-id").split("operation/").pop()).sort(),
      );
      assert.deepEqual(errors, []);
      assert.deepEqual([...new Set(shown)], ids);
      console.log(locale || "en", ids.length);
      await page.close();
    }
  } finally {
    await browser.close();
  }
}
