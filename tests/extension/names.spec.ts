import { test, expect, type Browser, type Page } from "@playwright/test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { compare, KEPT, type Difference } from "./reading/chrome";
import { CASES, HIDDEN_APP, MODAL } from "./reading/cases";
import { generate, mutate } from "./reading/generated";
import { launch, openWorld, readers } from "./reading/harness";
import kept from "./reading/kept.json" with { type: "json" };
import { SAMPLES } from "./reading/pages";

// Names, roles and states against Chrome's own accessibility tree. WPT=<folder> reads every accname and
// html-aam page of a web-platform-tests checkout instead of the 13 kept in reading/wpt (see its README).
const WPT = process.env.WPT || path.resolve("tests/extension/reading/wpt");
const pagesIn = (folder: string): string[] => readdirSync(path.join(WPT, folder), { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? pagesIn(`${folder}/${entry.name}`) : entry.name.endsWith(".html") ? [`${folder}/${entry.name}`] : []));

let browser: Browser, page: Page, reader: string, html = "";
test.beforeAll(async () => {
  reader = (await readers()).after;
  browser = await launch();
  page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await page.route("https://site.example/**", (route) => route.fulfill({ contentType: "text/html", body: html }));
  await page.route("https://wpt.example/**", (route) => {
    const file = path.join(WPT, new URL(route.request().url()).pathname);
    return file.endsWith(".html") && existsSync(file) ? route.fulfill({ contentType: "text/html", body: readFileSync(file) }) : route.fulfill({ status: 404, body: "" });
  });
});
test.afterAll(async () => { await browser?.close(); });

async function open(body: string) { html = body; await page.goto("https://site.example/here"); }
async function look(then?: string) {
  const world = await openWorld(page, "rove", reader);
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))); // Parts with content-visibility: auto get their size with the first frame.
  if (then) { await world.read(); await page.evaluate(then); }
  return compare(page, world, await world.read({ elementLimit: 100_000 }));
}
const describe = (where: string, { pair, what }: Difference) => `${where}: ${what}\n    ${pair.facts?.html ?? ""}\n    in ${pair.facts?.inside ?? "?"}`;
const count = (differences: Difference[]) => {
  const out: Record<string, number> = {};
  for (const reason of Object.keys(KEPT)) { const times = differences.filter(({ kind }) => kind === reason).length; if (times) out[reason] = times; }
  return out;
};

async function check(set: "sites" | "standards", pages: [string, () => Promise<unknown>, string?][]) {
  const found: Record<string, Record<string, number>> = {}, wrong: string[] = [], totals: Record<string, number> = {};
  let controls = 0, expected = 0, asExpected = 0, chromeAsExpected = 0;
  for (const [name, go, then] of pages) {
    await go();
    const result = await look(then);
    controls += result.pairs.length;
    for (const { facts, rove, chrome } of result.pairs) if (rove && facts?.expected !== undefined) { expected++; if (rove.name === facts.expected.trim()) asExpected++; if (chrome?.name === facts.expected.trim()) chromeAsExpected++; }
    wrong.push(...result.wrong.map((one) => describe(name, one)));
    const counts = count(result.kept);
    if (Object.keys(counts).length) found[name] = counts;
    for (const [reason, times] of Object.entries(counts)) totals[reason] = (totals[reason] || 0) + times;
  }
  console.log(`${set}: ${controls} controls on ${pages.length} pages, ${wrong.length} new differences, kept on purpose:`, totals, expected ? `named as the standard's test expects: Rove ${asExpected}, Chrome ${chromeAsExpected} of ${expected}` : "");
  // A new difference: fix the reader, or add the reason for keeping it to KEPT in reading/chrome.ts.
  expect(wrong).toEqual([]);
  if (process.env.WPT) return;
  // More or fewer of a kind that is kept: look at why. If it is right, this is the new content for reading/kept.json.
  if (JSON.stringify(found) !== JSON.stringify((kept as any)[set])) console.log(`"${set}": ${JSON.stringify(found, null, 1).replace(/\n {2}/g, " ").replace(/\n }/g, " }")}`);
  expect(found).toEqual((kept as any)[set]);
}

test("on pages like real ones, every difference from Chrome's accessibility tree is a known one", async () => {
  test.setTimeout(120_000);
  await check("sites", [
    ...SAMPLES.map(({ name, html, then }): [string, () => Promise<unknown>, string?] => [name, () => open(html), then]),
    ["less usual controls", () => open(CASES)], ["modal dialog", () => open(MODAL)], ["app hidden behind its dialog", () => open(HIDDEN_APP)],
  ]);
});

test("on the web standards' own naming tests, every difference from Chrome's accessibility tree is a known one", async () => {
  test.setTimeout(240_000);
  await check("standards", ["accname", "html-aam"].flatMap(pagesIn).sort().map((file) => [file, () => page.goto(`https://wpt.example/${file}`)]));
});

// The generator also puts any role on any element, which says little about real pages: here only plain links, buttons and fields count.
const PLAIN = /^(a|button|input|select|textarea|summary)$/;
const ODD = /<(canvas|object|embed|iframe|video|math|map|mn)\b|aria-disabled="mixed"|#math|<select[^>]* placeholder|<label[^>]* (role|contenteditable)=/;
test("on many generated pages, plain links, buttons and fields are what Chrome's accessibility tree says", async () => {
  test.setTimeout(240_000);
  const wrong: string[] = [], totals: Record<string, number> = {};
  let controls = 0;
  for (let seed = 1; seed <= 60; seed++) {
    await page.goto("about:blank");
    await page.evaluate(generate, seed);
    for (let round = 0; round < 2; round++) {
      if (round) await page.evaluate(mutate, seed * 10 + round);
      const result = await look();
      const plain = ({ facts }: Difference["pair"]) => !!facts && PLAIN.test(facts.tag) && !facts.attributes.role && !ODD.test(facts.html + facts.inside);
      controls += result.pairs.filter(plain).length;
      wrong.push(...result.wrong.filter(({ pair }) => plain(pair)).map((one) => describe(`seed ${seed}, round ${round}`, one)));
      for (const [reason, times] of Object.entries(count(result.kept.filter(({ pair }) => plain(pair))))) totals[reason] = (totals[reason] || 0) + times;
    }
  }
  console.log(`generated: ${controls} controls, ${wrong.length} new differences, kept on purpose:`, totals);
  expect(wrong).toEqual([]);
  expect(controls).toBeGreaterThan(1000);
});
