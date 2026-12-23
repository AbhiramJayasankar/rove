import { test, expect, type BrowserContext, type CDPSession, type Page } from "@playwright/test";
import fs from "node:fs";
import { DEEP, LONG, LONG_END, SHORT, launch, rpc, startServer } from "./panel-fixture";

/*
 * How fast Rove's own page is, in the real unpacked extension with the processor slowed down 4x.
 *
 *   npx playwright test -c playwright.perf.config.ts panel.perf
 *   EXT=../old/extension LABEL=before npx playwright test -c playwright.perf.config.ts panel.perf
 *   node tests/perf/compare-panel.mjs before after
 *
 * EXT measures another build. Results go to perf-results/panel-<label>.json, every sample kept.
 * STEPS sets the length of the task in the memory test (one step every 10 s is an hour at 360).
 */
const LABEL = process.env.LABEL || "run";
const SLOWDOWN = Number(process.env.SLOWDOWN || 4);
const ROUNDS = Number(process.env.ROUNDS || 6);
const STEPS = Number(process.env.STEPS || 360);
const results: Record<string, number[]> = {};
const add = (name: string, value: number) => (results[name] ??= []).push(Math.round(value * 10) / 10);

let server: Awaited<ReturnType<typeof startServer>>;
let context: BrowserContext, base: string, probe: Page;

/** Runs in Rove's page before anything else: timing helpers that wait for the screen, not the code. */
function instrument() {
  const w = window as any;
  // After the next frame is drawn: requestAnimationFrame runs before drawing, a message right after it.
  const painted = (then: () => void) => requestAnimationFrame(() => {
    const channel = new MessageChannel();
    channel.port1.onmessage = then;
    channel.port2.postMessage(0);
  });
  w.__when = (ready: () => boolean) => new Promise<number>((resolve) => {
    const check = () => {
      if (!ready()) return false;
      watcher.disconnect();
      painted(() => resolve(performance.now()));
      return true;
    };
    const watcher = new MutationObserver(check);
    if (!check()) watcher.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
  });
  w.__blocks = [];
  new PerformanceObserver((list) => { for (const entry of list.getEntries()) w.__blocks.push([entry.startTime, entry.duration]); }).observe({ type: "longtask", buffered: true });
  w.__usable = w.__when(() => {
    const box = document.querySelector<HTMLTextAreaElement>(".task-composer textarea");
    return !!box && !box.readOnly && box.getClientRects().length > 0;
  });
  // Key press to the frame that shows it.
  w.__keys = [];
  addEventListener("keydown", (event) => { const at = event.timeStamp; painted(() => w.__keys.push(performance.now() - at)); }, true);
}
async function slowPage() {
  const page = await context.newPage();
  await page.addInitScript(instrument);
  const cdp = await context.newCDPSession(page);
  await cdp.send("Performance.enable");
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: SLOWDOWN });
  return { page, cdp };
}
const metrics = async (cdp: CDPSession) => Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map(({ name, value }) => [name, value]));
/** Main-thread work in ms while `job` runs. */
async function work(cdp: CDPSession, job: () => Promise<unknown>) {
  const before = await metrics(cdp);
  await job();
  const after = await metrics(cdp);
  const ms = (name: string) => (after[name] - before[name]) * 1000;
  return { all: ms("TaskDuration"), script: ms("ScriptDuration"), layout: ms("LayoutDuration") + ms("RecalcStyleDuration") };
}
/** Waits until nothing has blocked the page for a while. */
async function quiet(page: Page, still = 700) {
  await page.evaluate((still) => new Promise<void>((resolve) => {
    let last = performance.now();
    const watcher = new MutationObserver(() => { last = performance.now(); });
    watcher.observe(document.body, { subtree: true, childList: true, characterData: true });
    const timer = setInterval(() => {
      if (performance.now() - last < still) return;
      clearInterval(timer);
      watcher.disconnect();
      resolve();
    }, 50);
  }), still);
}
async function heap(cdp: CDPSession) {
  await cdp.send("HeapProfiler.enable");
  // Elements taken off the page go a round after what held them.
  for (let i = 0; i < 4; i++) {
    await cdp.send("HeapProfiler.collectGarbage");
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  const { usedSize } = await cdp.send("Runtime.getHeapUsage");
  const { nodes } = await cdp.send("Memory.getDOMCounters");
  return { mb: usedSize / 1048576, nodes };
}
/** Clicks in the page, and resolves with the ms until the expression `ready` is true and on screen.
 *  Sent as text: the extension's own pages may not turn text into code. */
const clickUntil = (page: Page, button: string, ready: string) =>
  page.evaluate<number>(`(async () => {
    const from = performance.now();
    document.querySelector(${JSON.stringify(button)}).click();
    return (await window.__when(() => ${ready})) - from;
  })()`);

test.beforeAll(async () => {
  test.setTimeout(5 * 60_000);
  server = await startServer();
  ({ context, base, probe } = await launch("test-results/panel-perf"));
});
test.afterAll(async () => {
  await context?.close();
  await server?.close();
});
// After each test, so that one that fails does not take the others' numbers with it.
let printed = 0;
test.afterEach(() => {
  fs.mkdirSync("perf-results", { recursive: true });
  fs.writeFileSync(`perf-results/panel-${LABEL}.json`, JSON.stringify(results, null, 1));
  const middle = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
  console.log(Object.entries(results).slice(printed).map(([name, values]) => `[${LABEL}] ${name}: ${middle(values)}  (${values.join(" ")})`).join("\n"));
  printed = Object.keys(results).length;
});

test("opening the panel", async () => {
  const { page } = await slowPage();
  for (let i = -1; i < ROUNDS; i++) {
    await page.goto("about:blank");
    await page.goto(`${base}/index.html`);
    const usable = await page.evaluate(() => (window as any).__usable);
    await quiet(page);
    const first = await page.evaluate(() => performance.getEntriesByName("first-contentful-paint")[0]?.startTime ?? 0);
    // The first load after installing compiles without Chrome's code cache; keep it apart.
    if (i < 0) { add("open, first time after install (ms)", usable); continue; }
    add("open: first paint (ms)", first);
    add("open: prompt box usable (ms)", usable);
  }
  // Straight onto a long chat, as the side panel does on a tab that has one.
  for (let i = 0; i < ROUNDS; i++) {
    await page.goto("about:blank");
    await page.goto(`${base}/index.html?run=${LONG}`);
    add("open on the long chat: newest answer shown (ms)", await page.evaluate((text) => (window as any).__when(() => !!document.querySelector(".activity-scroll")?.textContent?.includes(text)), LONG_END));
    await page.evaluate(() => sessionStorage.clear());
  }
  await page.close();
});

test("switching to a chat with 2,000 events and 150 screenshots", async () => {
  const { page, cdp } = await slowPage();
  await page.goto(`${base}/index.html?run=${SHORT}`);
  await expect(page.locator(".conversation-turn")).toHaveCount(1);
  // As it is done by hand: open the history, then click the chat.
  const go = async (title: string, ready: string) => {
    await page.getByRole("button", { name: "Task history" }).click();
    await quiet(page, 300);
    return clickUntil(page, `.history-item[aria-label^="${title}"]`, ready);
  };
  for (let i = -1; i < ROUNDS; i++) {
    await quiet(page);
    let shown = 0;
    await page.evaluate(() => { (window as any).__blocks.length = 0; });
    const spent = await work(cdp, async () => {
      shown = await go("Research standing desks", `document.querySelector(".activity-scroll").textContent.includes(${JSON.stringify(LONG_END)})`);
      await quiet(page);
    });
    await expect(page.locator(".conversation-turn")).toHaveCount(40);
    await expect(page.locator(".conversation-turn").first()).toContainText("End of answer 1.");
    if (i >= 0) {
      add("switch to the long chat: newest answer shown (ms)", shown);
      add("switch to the long chat: all work (ms)", spent.all);
      add("switch to the long chat: longest freeze (ms)", await page.evaluate(() => Math.max(0, ...(window as any).__blocks.map((block: number[]) => block[1]))));
    }
    await go("What is on this page?", `document.querySelectorAll(".conversation-turn").length === 1`);
  }
  await page.close();
});

test("scrolling a long chat", async () => {
  test.setTimeout(10 * 60_000);
  const { page, cdp } = await slowPage();
  /** Scrolls from the end to the start, 300 px a frame, and records the frames. */
  const scroll = async (name: string) => {
    for (let i = 0; i < 3; i++) {
      await page.evaluate(() => { const box = document.querySelector(".activity-scroll")!; box.scrollTop = box.scrollHeight; });
      await quiet(page);
      let frames: number[] = [];
      const spent = await work(cdp, async () => {
        frames = await page.evaluate(() => new Promise<number[]>((resolve) => {
          const box = document.querySelector(".activity-scroll")!;
          const gaps: number[] = [];
          let last = performance.now();
          const step = () => {
            const now = performance.now();
            gaps.push(now - last);
            last = now;
            if (gaps.length > 200) return resolve(gaps.slice(1));
            if (box.scrollTop <= 0) box.scrollTop = box.scrollHeight;
            box.scrollTop -= 300;
            requestAnimationFrame(step);
          };
          requestAnimationFrame(step);
        }));
      });
      const sorted = [...frames].sort((a, b) => a - b);
      add(`${name}: work per frame (ms)`, spent.all / frames.length);
      add(`${name}: slowest 5% of frames (ms)`, sorted[Math.floor(sorted.length * 0.95)]);
    }
  };
  await page.goto(`${base}/index.html?run=${LONG}`);
  await expect(page.locator(".conversation-turn")).toHaveCount(40);
  await scroll("scroll the long chat");
  // An hour-long task: 340 steps in one answer, with its list of actions open, then its trace.
  await page.evaluate(() => sessionStorage.clear());
  await page.goto(`${base}/index.html?run=${DEEP}`);
  await expect(page.locator(".execution-summary")).toBeVisible();
  await quiet(page);
  for (let i = 0; i < 3; i++) {
    add("open the list of 340 actions: shown (ms)", await clickUntil(page, ".execution-summary", `!!document.querySelector(".execution-step")`));
    await quiet(page);
    if (i < 2) await page.locator(".execution-summary").click();
  }
  await expect(page.locator(".execution-step")).toHaveCount(341);
  await scroll("scroll 340 open actions");
  for (let i = 0; i < 3; i++) {
    add("open the trace of 2,000 events: shown (ms)", await clickUntil(page, `.view-switch button:nth-of-type(3)`, `!!document.querySelector(".trace-event")`));
    await quiet(page);
    if (i < 2) { await page.locator(".view-switch button").nth(1).click(); await quiet(page); }
  }
  await expect(page.locator(".trace-event")).toHaveCount(2000);
  await scroll("scroll the trace");
  await page.close();
});

test("opening Settings", async () => {
  const { page } = await slowPage();
  const settings = `.header-actions button[aria-label="Settings"]`;
  for (let i = -1; i < ROUNDS; i++) {
    await page.goto("about:blank");
    await page.goto(`${base}/index.html`);
    await page.evaluate(() => (window as any).__usable);
    if (i < 0) { await quiet(page); await clickUntil(page, settings, `!!document.querySelector(".settings-groups")`); continue; }
    // Straight after the panel opened, then again later.
    add("open Settings the moment the panel is up (ms)", await clickUntil(page, settings, `!!document.querySelector(".settings-groups")`));
    await quiet(page);
    await page.locator(".back-to-chat").click();
    await quiet(page);
    add("open Settings again (ms)", await clickUntil(page, settings, `!!document.querySelector(".settings-groups")`));
    await quiet(page);
    await page.goto("about:blank");
    await page.goto(`${base}/index.html`);
    await page.evaluate(() => (window as any).__usable);
    await quiet(page, 2000);
    add("open Settings (ms)", await clickUntil(page, settings, `!!document.querySelector(".settings-groups")`));
  }
  await page.close();
});

test("typing while a task streams", async () => {
  test.setTimeout(10 * 60_000);
  const { page, cdp } = await slowPage();
  const type = async (name: string) => {
    const box = page.getByRole("textbox", { name: "Task prompt" });
    await box.click();
    for (let i = 0; i < 3; i++) {
      await page.evaluate(() => { (window as any).__keys.length = 0; });
      const text = "please also check the delivery dates for each shop";
      await page.keyboard.type(text, { delay: 90 });
      await quiet(page, name.includes("streams") ? 0 : 500);
      const keys = await page.evaluate(() => (window as any).__keys as number[]);
      const sorted = [...keys].sort((a, b) => a - b);
      add(`${name}: key to screen, middle (ms)`, sorted[Math.floor(sorted.length / 2)]);
      add(`${name}: key to screen, slowest 5% (ms)`, sorted[Math.floor(sorted.length * 0.95)]);
    }
    await box.fill("");
  };
  await page.goto(`${base}/index.html?run=${LONG}`);
  await expect(page.locator(".conversation-turn")).toHaveCount(40);
  await quiet(page);
  await type("type in the long chat, nothing running");
  // A new message in the long chat, answered by a model that keeps writing.
  await page.getByRole("textbox", { name: "Task prompt" }).fill("Keep going [stream]");
  await page.getByRole("button", { name: "Run task", exact: true }).click();
  await expect(page.locator(".conversation-turn")).toHaveCount(41);
  await expect(page.getByRole("button", { name: "Stop generation" })).toBeVisible();
  await page.waitForTimeout(6000);
  await type("type while a task streams in the long chat");
  const spent = await work(cdp, () => page.waitForTimeout(8000));
  add("a streaming answer: work per second (ms)", spent.all / 8);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "Run task", exact: true })).toBeVisible();
  await page.close();
});

test("memory with a long chat open, and after an hour-long task", async () => {
  test.setTimeout(30 * 60_000);
  // Rove's pages share one heap, which also holds on to parts of closed ones that were being measured:
  // a Chrome of its own, where this is the only one.
  await context.close();
  ({ context, base, probe } = await launch("test-results/panel-memory"));
  const { page, cdp } = await slowPage();
  // The task is played back as fast as it goes; the slow processor would only make it longer.
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
  await page.goto(`${base}/index.html`);
  await page.evaluate(() => (window as any).__usable);
  await quiet(page);
  add("memory with an empty chat (MB)", (await heap(cdp)).mb);
  const before = await rpc(probe, "/api/state");
  const known = new Set(before.runs.map((run: any) => run.id));
  let id = "";
  const spent = await work(cdp, async () => {
    await page.getByRole("textbox", { name: "Task prompt" }).fill(`Go through the pages [work ${STEPS}]`);
    await page.getByRole("button", { name: "Run task", exact: true }).click();
    await expect.poll(async () => (id = (await rpc(probe, "/api/state")).runs.find((run: any) => !known.has(run.id))?.id ?? ""), { timeout: 20_000 }).not.toBe("");
    const status = async () => (await rpc(probe, "/api/state")).runs.find((run: any) => run.id === id).status as string;
    await expect.poll(status, { timeout: 20 * 60_000, intervals: [2000] }).not.toBe("running");
    const ended = await status();
    if (ended !== "completed") {
      const events: any[] = (await rpc(probe, `/api/runs/${id}?compact=1`)).events;
      throw new Error(`The task ${ended} after ${events.length} events: ${JSON.stringify(events.slice(-3)).slice(0, 1500)}`);
    }
  });
  await quiet(page);
  const used = await heap(cdp);
  add(`memory after the task of ${STEPS} steps (MB)`, used.mb);
  add(`page elements after the task`, used.nodes);
  add(`panel work during the task (ms)`, spent.all);
  // What the page holds, and what it was sent, for the record.
  const record = await rpc(probe, `/api/runs/${id}?compact=1`);
  add("events of the task", record.events.length);
  add("pictures of the task", record.events.filter((event: any) => event.type === "screenshot").length);
  // The same page, moved to the long chat.
  await page.getByRole("button", { name: "Task history" }).click();
  await page.locator(`.history-item[aria-label^="Research standing desks"]`).click();
  await expect(page.locator(".conversation-turn")).toHaveCount(40);
  await quiet(page);
  const long = await heap(cdp);
  add("memory with the long chat open (MB)", long.mb);
  add("page elements with the long chat open", long.nodes);
  await page.close();
});
