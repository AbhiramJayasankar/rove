import { test, expect, type Browser, type Page } from "@playwright/test";
import { bigPage } from "./reading/big";
import { generate, mutate } from "./reading/generated";
import { launch, median, openWorld, readers, type Options } from "./reading/harness";

// The page reader against the one in 2.15.0 (reading/snapshot-2.15.0.js), each in its own isolated world
// of the same page, so both see exactly the same document.
let browser: Browser, page: Page, source: { before: string; after: string };
test.beforeAll(async () => {
  source = await readers();
  browser = await launch();
  page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
});
test.afterAll(async () => { await browser?.close(); });
async function worlds() {
  await page.goto("about:blank");
  return { before: await openWorld(page, "before", source.before), after: await openWorld(page, "after", source.after) };
}

test("a read gives exactly what 2.15.0 gave, on many generated pages", async () => {
  test.setTimeout(240_000);
  const reads: Options[] = [
    {}, { elementLimit: 200, textLimit: 18000 }, { elementLimit: 15, elementOffset: 10, textLimit: 300, textOffset: 100 },
    { query: "save", elementLimit: 200 }, { query: "a /a", elementLimit: 200 }, { query: "ΣΑΣ" }, { viewportOnly: true, elementLimit: 200 }, { elementLimit: 0 },
  ];
  const used: Record<string, number> = {};
  let elements = 0, listed = 0;
  for (let seed = 1; seed <= 150; seed++) {
    const { before, after } = await worlds();
    const made = await page.evaluate(generate, seed);
    elements += made.elements;
    for (const [what, times] of Object.entries(made.used)) used[what] = (used[what] || 0) + times;
    for (let round = 0; round < 3; round++) {
      if (round) await page.evaluate(mutate, seed * 10 + round);
      for (const options of reads) {
        // An empty image or object can resize a moment later; a real difference is still there then.
        let old: any, now: any;
        for (let look = 0; look < 5; look++) {
          if (look) await page.waitForTimeout(100);
          old = await before.readAll(options); now = await after.readAll(options);
          if (JSON.stringify(old) === JSON.stringify(now)) break;
        }
        listed += old.page.elements.length;
        expect(now, `seed ${seed}, round ${round}, ${JSON.stringify(options)}`).toEqual(old);
      }
    }
  }
  console.log(`compared 150 generated pages, ${elements} elements, ${listed} listed controls`, used);
  // Not a comparison of empty pages: every part the generator can make was really there.
  expect(listed).toBeGreaterThan(20_000);
  for (const what of ["shadow root", "inert", "hidden", "wrapping label", "label for", "labelledby", "select", "editable", "rows"]) expect(used[what], what).toBeGreaterThan(50);
});

test("big pages read much faster than in 2.15.0", async () => {
  test.setTimeout(240_000);
  const rows: Record<string, unknown>[] = [];
  for (const [elements, kind, options] of [
    [12_000, "page", {}], [12_000, "controls", {}], [12_000, "shadow", {}], [12_000, "page", { query: "number 7" }], [40_000, "page", {}],
  ] as [number, "page" | "controls" | "shadow", Options][]) {
    const { before, after } = await worlds();
    const total = await page.evaluate(bigPage, { elements, kind });
    const times = { before: [] as number[], after: [] as number[] };
    // One unmeasured read each (first layout, warm-up), then in turns, so a slow moment hits both.
    await before.time(options); await after.time(options);
    for (let i = 0; i < 15; i++) { times.before.push(await before.time(options)); times.after.push(await after.time(options)); }
    const was = median(times.before), now = median(times.after);
    rows.push({ page: kind, elements: total, read: JSON.stringify(options), "2.15.0 ms": +was.toFixed(1), "now ms": +now.toFixed(1), faster: `${(was / now).toFixed(1)}x` });
  }
  console.table(rows);
  // The aim is 3x and the table shows it; the line held here leaves room for a busy test machine.
  for (const row of rows) expect(Number.parseFloat(String(row.faster)), JSON.stringify(row)).toBeGreaterThan(2);
});
