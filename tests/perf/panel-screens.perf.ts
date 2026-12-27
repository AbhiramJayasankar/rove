import { test, expect, type BrowserContext, type Page } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { DEEP, LONG, LONG_END, ORIGIN, RICH, SHORT, launch, rpc, startServer } from "./panel-fixture";

/*
 * A picture of every screen of Rove's page, light and dark, narrow and wide, with the scrollbars.
 *
 *   EXT=../old/extension LABEL=before npx playwright test -c playwright.perf.config.ts panel-screens
 *   LABEL=after npx playwright test -c playwright.perf.config.ts panel-screens
 *   node tests/perf/compare-screens.mjs before after
 *
 * LOOK=dark-wide takes one of the four looks only; with a PANEL_PORT and --output of its own, the four can go
 * on at the same time. Pictures go to perf-results/screens/<label>/. Everything on them is fixed, so two builds that look
 * the same give the same pixels.
 */
const LABEL = process.env.LABEL || "run";
const out = path.resolve("perf-results/screens", LABEL);
const LOOKS = (["light", "dark"] as const).flatMap((mode) => [
  { mode, name: `${mode}-narrow`, size: { width: 380, height: 820 } },
  { mode, name: `${mode}-wide`, size: { width: 1240, height: 860 } },
]).filter(({ name }) => !process.env.LOOK || name === process.env.LOOK);
/** Chrome draws in tiles, on several threads and with whatever the processor offers, which moves single
 *  pixels at rounded corners by a shade from one run to the next. These make it draw one way only. */
const STEADY = ["--disable-gpu", "--num-raster-threads=1", "--disable-partial-raster", "--disable-skia-runtime-opts", "--disable-lcd-text", "--font-render-hinting=none", "--force-color-profile=srgb", "--disable-threaded-animation", "--disable-checker-imaging"];
let server: Awaited<ReturnType<typeof startServer>>;
let context: BrowserContext, base: string, probe: Page;
let ui: Page, look = LOOKS[0];

/** Nothing has changed on the page for a moment, its fonts and pictures are in, and it is at rest. */
async function settled() {
  await ui.evaluate(async () => {
    await document.fonts.ready;
    const state = () => {
      const box = document.querySelector(".activity-scroll"), pictures = [...document.images];
      return `${document.body.innerHTML.length} ${box?.scrollHeight} ${box?.scrollTop} ${pictures.length} ${pictures.every((image) => image.complete)} ${document.querySelector(".settings-content")?.scrollHeight}`;
    };
    for (let last = "", same = 0, tries = 0; same < 6 && tries < 200; tries++) {
      const now = state();
      same = now === last && !now.includes("false") ? same + 1 : 0;
      last = now;
      await new Promise((resolve) => setTimeout(resolve, 60));
    }
  });
}
async function shot(name: string, { hover = false } = {}) {
  const began = Date.now();
  // The pointer stays where the last click was, over whatever comes to be there.
  if (!hover) await ui.mouse.move(1, 1);
  await settled();
  // Times that depend on how fast this machine ran, in chats that were made during the test.
  await ui.evaluate(() => {
    if (!(window as any).__live) return;
    for (const item of document.querySelectorAll(".step-heading > span:not(.step-number), .message-speed, .message-meta time")) item.textContent = "-";
  });
  // Chrome now and then hands over a picture of a large window it has only half redrawn: take it until
  // two in a row are the same.
  const take = () => ui.screenshot({ animations: "disabled", caret: "hide" });
  let picture = await take();
  for (let tries = 0; tries < 6; tries++) {
    const again = await take();
    if (again.equals(picture)) break;
    picture = again;
  }
  fs.mkdirSync(path.join(out, look.name), { recursive: true });
  fs.writeFileSync(path.join(out, look.name, `${name}.png`), picture);
  if (process.env.PERF_DEBUG) console.log(`${look.name}/${name} ${Date.now() - began} ms`);
}
const button = (name: string | RegExp) => ui.getByRole("button", { name, exact: true });
/** Opens the page anew, on a chat or on a new one. */
async function open(chat?: string) {
  await ui.evaluate(() => sessionStorage.clear()).catch(() => {});
  await ui.goto("about:blank");
  await ui.goto(`${base}/index.html${chat ? `?run=${chat}` : ""}`);
  await expect(ui.getByRole("textbox", { name: "Task prompt" })).toBeVisible();
  await expect(ui.locator(".target-picker")).toContainText("Page 1");
  if (!chat) return;
  // The first message is there at once; what followed it is read from the database.
  await expect(ui.locator(".execution-summary").last()).toBeVisible();
  if ([LONG, DEEP, RICH, SHORT].includes(chat)) await expect(ui.locator(".assistant-block").first()).toBeVisible();
}
const scrollTo = (selector: string, share: number) =>
  ui.locator(selector).first().evaluate((box, share) => { box.scrollTop = Math.round((box.scrollHeight - box.clientHeight) * share); }, share);
/** The whole page at once: a window tall enough to need no scrolling. */
async function tall(name: string, height: number) {
  await ui.setViewportSize({ width: look.size.width, height });
  // Chrome may still be drawing a window this much larger when the page has long been laid out.
  await ui.waitForTimeout(400);
  await shot(name);
  await ui.setViewportSize(look.size);
}

test.beforeAll(async () => {
  test.setTimeout(5 * 60_000);
  for (const { name } of LOOKS) fs.rmSync(path.join(out, name), { recursive: true, force: true });
  server = await startServer();
  ({ context, base, probe } = await launch("test-results/panel-screens", { args: STEADY, scrollbars: true, viewport: LOOKS[0].size }));
  // A page for Rove to work on: the tab picker names it.
  const site = await context.newPage();
  await site.goto(`${ORIGIN}/page/1`);
  await expect.poll(async () => (await rpc(probe, "/api/tabs")).some((tab: any) => tab.title === "Page 1")).toBe(true);
  ui = await context.newPage();
  ui.setDefaultTimeout(20_000);
  // Dates are read against this day; timers run as usual.
  await ui.clock.setFixedTime(new Date("2026-02-03T10:00:00.000Z"));
  await rpc(probe, "/api/schedules", "PUT", { name: "Morning check", prompt: "Open the dashboard and tell me what changed.", repeat: { kind: "days", time: "09:00", days: [1, 2, 3, 4, 5] }, enabled: false });
  await rpc(probe, "/api/schedules", "PUT", { name: "", prompt: "Check the price of the desk", repeat: { kind: "hours", hours: 6, start: Date.parse("2026-01-01T06:00:00.000Z") }, enabled: false });
});
test.afterAll(async () => {
  await context?.close();
  await server?.close();
});

test("every screen", async () => {
  test.setTimeout(40 * 60_000);
  for (look of LOOKS) {
    await ui.setViewportSize(look.size);
    await ui.goto(`${base}/index.html`);
    await ui.evaluate((mode) => localStorage.setItem("relay.theme", mode), look.mode);

    // A new chat, and the menus around the prompt box.
    await open();
    await shot("new-chat");
    await ui.getByRole("textbox", { name: "Task prompt" }).fill("/");
    await shot("new-chat-saved-prompts");
    await ui.getByRole("textbox", { name: "Task prompt" }).fill("A longer request that runs over several lines.\nCompare every desk under $400.\nKeep the table short.\n\nThen tell me which one to buy.");
    await ui.locator('input[type="file"]').setInputFiles([
      { name: "notes for the desk.txt", mimeType: "text/plain", buffer: Buffer.from("120 x 60 cm") },
      { name: "dot.png", mimeType: "image/png", buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64") },
    ]);
    await expect(ui.locator(".attachment-chip")).toHaveCount(2);
    await shot("new-chat-draft-with-attachments");
    await open();
    for (const [name, trigger] of [["models", button("Choose model")], ["reasoning", ui.getByRole("combobox", { name: "Reasoning level" })], ["approval", ui.locator(".task-composer").getByRole("combobox", { name: "Approval mode" })], ["usage", button("Chat usage")], ["attach", ui.locator(".attach-button")]] as const) {
      await trigger.click();
      await expect(ui.locator(".anchored-popover")).toBeVisible();
      if (name === "models") await expect(ui.locator(".catalogue-row")).toHaveCount(25);
      await shot(`menu-${name}`);
      await ui.keyboard.press("Escape");
      await expect(ui.locator(".anchored-popover")).toHaveCount(0);
    }
    await ui.getByRole("combobox", { name: "Chrome tab" }).click();
    await shot("menu-tabs");
    await ui.keyboard.press("Escape");
    await button("Task history").click();
    await shot("history");
    await ui.getByRole("textbox", { name: "Search tasks" }).fill("task 1");
    await shot("history-search");
    await ui.getByRole("textbox", { name: "Search tasks" }).fill("nothing like this");
    await shot("history-no-match");
    await ui.keyboard.press("Escape");

    // Chats.
    await open(SHORT);
    await shot("short-chat");
    await ui.locator(".message-row").hover();
    await shot("short-chat-hover", { hover: true });
    await button("Edit message").click();
    await shot("short-chat-edit");
    await button("Cancel edit").click();
    await button("Browser preview").click();
    await expect(ui.locator(".browser-viewport img")).toBeVisible();
    await shot("short-chat-preview");
    await open(RICH);
    await expect(ui.locator(".sent-attachments img")).toHaveCount(1);
    await shot("rich-chat-end");
    await button("Chat usage").click();
    await shot("rich-chat-usage");
    await ui.keyboard.press("Escape");
    await ui.getByRole("textbox", { name: "Task prompt" }).fill("/com");
    await shot("rich-chat-commands");
    await ui.getByRole("textbox", { name: "Task prompt" }).fill("");
    await tall("rich-chat-whole", 6500);
    for (const summary of await ui.locator(".execution-summary").all()) await summary.click();
    await ui.locator(".compaction-divider summary").click();
    for (const block of await ui.locator(".reasoning-block summary").all()) await block.click();
    for (const tool of (await ui.locator(".tool-activity-summary").all()).slice(0, 3)) await tool.click();
    await ui.setViewportSize({ width: look.size.width, height: 3000 });
    await ui.waitForTimeout(800);
    for (const share of [0, 0.25, 0.5, 0.75, 1]) {
      await scrollTo(".activity-scroll", share);
      await shot(`rich-chat-everything-open-${share * 100}`);
    }
    await ui.setViewportSize(look.size);
    await button("Trace").click();
    await expect(ui.locator(".trace-event").first()).toBeVisible();
    await tall("rich-chat-trace", 5000);
    await ui.locator(".trace-event", { hasText: "Picture of" }).first().locator("summary").click();
    await expect(ui.locator(".trace-screenshot")).toBeVisible();
    await ui.locator(".trace-event", { has: ui.locator(".tool-name") }).first().locator("summary").click();
    await tall("rich-chat-trace-open", 6500);
    await ui.getByRole("textbox", { name: "Search trace" }).fill("desk");
    await shot("rich-chat-trace-filter");
    await open(LONG);
    await expect(ui.locator(".conversation-turn")).toHaveCount(40);
    await expect(ui.locator(".activity-scroll")).toContainText(LONG_END);
    await shot("long-chat-end");
    for (const share of [0.75, 0.5, 0.21, 0]) {
      await scrollTo(".activity-scroll", share);
      await shot(`long-chat-at-${share * 100}`);
    }
    await tall("long-chat-first-turns", 9000);
    await open(DEEP);
    await ui.locator(".execution-summary").click();
    await expect(ui.locator(".execution-step")).toHaveCount(341);
    for (const share of [0, 0.5, 1]) {
      await scrollTo(".activity-scroll", share);
      await shot(`actions-at-${share * 100}`);
    }
    await button("Trace").click();
    await expect(ui.locator(".trace-event")).toHaveCount(2000);
    for (const share of [0, 0.5, 1]) {
      await scrollTo(".activity-scroll", share);
      await shot(`trace-at-${share * 100}`);
    }

    // Scheduled tasks.
    await open();
    await button("Scheduled tasks").click();
    await expect(ui.locator(".schedule-card")).toHaveCount(2);
    await shot("schedules");
    await button("New schedule").click();
    await shot("schedules-new");
    await ui.getByRole("radio", { name: "Every few hours" }).click();
    await shot("schedules-new-hours");
    await ui.getByRole("radio", { name: "Once" }).click();
    await shot("schedules-new-once");

    // Settings: the overview, then each section whole.
    await open();
    await button("Settings").click();
    await expect(ui.locator(".settings-groups")).toBeVisible();
    await shot("settings");
    await button("What's new").click();
    await expect(ui.locator(".changelog-body")).toContainText("2.15.0");
    await shot("settings-whats-new");
    await scrollTo(".changelog-dialog", 0.4);
    await shot("settings-whats-new-further");
    await tall("settings-whats-new-tall", 4000);
    await button("Close what's new").click();
    for (const name of ["Model", "Instructions", "Browsing", "Tools and sites", "Search and voice", "Connected apps", "Appearance", "Backup"]) {
      const rail = ui.locator(".settings-rail"), slug = name.toLowerCase().replaceAll(" ", "-");
      if (await rail.isVisible()) await rail.getByRole("button", { name, exact: true }).click();
      else {
        const back = button("All settings");
        if (await back.isVisible()) await back.click();
        await ui.locator(".settings-groups").getByRole("button", { name, exact: true }).click();
      }
      await expect(ui.locator(".settings-view h1")).toHaveText(name);
      if (name === "Model") await expect(ui.locator(".model-inspect")).toBeVisible();
      await shot(`settings-${slug}`);
      await tall(`settings-${slug}-whole`, 3600);
      if (name === "Tools and sites") {
        await ui.locator(".tool-definition summary").first().click();
        await ui.locator(".tooltip-trigger").nth(3).click();
        await shot("settings-tool-open");
        await ui.keyboard.press("Escape");
      }
    }
    // An edit that is not saved yet: the footer, and the question on leaving.
    await open();
    await button("Settings").click();
    const rail = ui.locator(".settings-rail");
    if (await rail.isVisible()) await rail.getByRole("button", { name: "Browsing", exact: true }).click();
    else await ui.locator(".settings-groups").getByRole("button", { name: "Browsing", exact: true }).click();
    // Clicked from the page: Playwright's own click may scroll the button about first.
    await button("Fewer steps").evaluate((element: HTMLElement) => element.click());
    expect(await ui.locator(".settings-content").evaluate((box) => box.scrollTop)).toBe(0);
    await shot("settings-unsaved");
    await button("Back to chat").click();
    await expect(ui.getByRole("dialog", { name: "Unsaved changes" })).toBeVisible();
    await shot("settings-leave-question");
    await button("Discard").click();

    // The two translations, on the screens with the most text.
    for (const language of ["zh-CN", "zh-TW"]) {
      await ui.evaluate((language) => localStorage.setItem("rove.language", language), language);
      await ui.goto("about:blank");
      await ui.goto(`${base}/index.html`);
      await expect(ui.locator(".task-composer textarea")).toBeVisible();
      await shot(`${language}-new-chat`);
      await ui.locator(".header-actions button").last().click();
      await expect(ui.locator(".settings-groups")).toBeVisible();
      await shot(`${language}-settings`);
      await ui.goto(`${base}/index.html?run=${RICH}`);
      await expect(ui.locator(".conversation-turn")).toHaveCount(4);
      await expect(ui.locator(".sent-attachments img")).toHaveCount(1);
      await settled();
      await scrollTo(".activity-scroll", 1);
      await shot(`${language}-rich-chat`);
      await ui.evaluate(() => { localStorage.removeItem("rove.language"); sessionStorage.clear(); });
    }
  }

  // No model yet: the only screen that needs other settings.
  const saved = (await rpc(probe, "/api/state")).settings;
  await rpc(probe, "/api/settings", "PUT", { ...saved, model: "" });
  for (look of LOOKS) {
    await ui.setViewportSize(look.size);
    await ui.evaluate((mode) => localStorage.setItem("relay.theme", mode), look.mode);
    await open();
    await expect(ui.locator(".setup-model")).toBeVisible();
    await shot("no-model");
  }
  await rpc(probe, "/api/settings", "PUT", { ...saved, approvalMode: "risky" });

  // Three tasks at work: writing its answer, waiting for a yes, waiting for a reply.
  const start = async (prompt: string) => (await rpc(probe, "/api/runs", "POST", { prompt, tabId: null })).id as string;
  const reached = (id: string, type: string) => expect.poll(async () => (await rpc(probe, `/api/runs/${id}`)).events.some((event: any) => event.type === type && (type !== "model_delta" || String(event.data.content).includes("and so on"))), { timeout: 20_000 }).toBe(true);
  const writing = await start("Write up what you found [hold]");
  await reached(writing, "model_delta");
  const asking = await start("Order the desk [approve]");
  await reached(asking, "approval_required");
  const waiting = await start("Choose a size for me [ask]");
  await reached(waiting, "user_question");
  await ui.addInitScript(() => { (window as any).__live = true; });
  for (look of LOOKS) {
    await ui.setViewportSize(look.size);
    await ui.evaluate((mode) => localStorage.setItem("relay.theme", mode), look.mode);
    await open(writing);
    await expect(ui.locator(".session")).toHaveCount(3);
    await shot("task-writing");
    await ui.locator(".execution-summary").click();
    await expect(ui.locator(".execution-step .markdown table")).toBeVisible();
    await shot("task-writing-open");
    await open(asking);
    await expect(ui.locator(".decision-panel")).toBeVisible();
    await ui.locator(".decision-panel summary").click();
    await shot("task-asks-approval");
    await open(waiting);
    await expect(ui.locator(".question-reply")).toBeVisible();
    await shot("task-asks-question");
    await button("Settings").click();
    await expect(ui.locator(".settings-groups")).toBeVisible();
    await shot("settings-while-tasks-run");
    await open();
    await shot("new-chat-while-tasks-run");
  }
});
