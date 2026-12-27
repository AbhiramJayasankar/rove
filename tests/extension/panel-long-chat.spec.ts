import { test, expect, type BrowserContext, type Page } from "@playwright/test";
import { DEEP, LONG, LONG_END, ORIGIN, SHORT, chat, launch, rpc, savedChats, startServer } from "../perf/panel-fixture";
import { joinEnd, shareTools } from "../../src/events";
import { lazy } from "../../src/lazy";
import { EventFacts, eventTitle } from "../../src/eventTitles";

// Long chats and traces are put on the page a part at a time (src/Conversation.tsx, src/ExecutionLog.tsx).
// These check that the parts add up: everything is there, in order, and the view stays where it was.
let server: Awaited<ReturnType<typeof startServer>>;
let context: BrowserContext, base: string, probe: Page, ui: Page;
const errors: string[] = [];
const TINY = "tiny-turns";

test.beforeAll(async () => {
  test.setTimeout(3 * 60_000);
  server = await startServer();
  // The long, deep, rich and short chats, and one of many turns that are a line each.
  ({ context, base, probe } = await launch("test-results/panel-long-chat", {
    chats: [...savedChats().slice(-4), chat(TINY, { turns: 180, steps: 0, shots: 0, start: "2026-01-10T09:00:00.000Z", title: "Count with me", answers: (turn) => `Answer number ${turn}.` })],
  }));
  ui = await context.newPage();
  ui.on("pageerror", (error) => errors.push(error.message));
});
test.afterAll(async () => {
  await context?.close();
  await server?.close();
});
test.afterEach(() => expect(errors).toEqual([]));

const open = async (id: string) => {
  await ui.goto("about:blank");
  await ui.goto(`${base}/index.html?run=${id}`);
  await expect(ui.locator(".conversation-turn").first()).toBeVisible();
};
const distanceFromEnd = () => ui.locator(".activity-scroll").evaluate((box) => Math.round(box.scrollHeight - box.clientHeight - box.scrollTop));

test("a long chat opens at its end and then holds every turn, in order", async () => {
  await open(LONG);
  await expect(ui.locator(".conversation-turn").last()).toContainText(LONG_END);
  expect(await distanceFromEnd()).toBeLessThan(2);
  await expect(ui.locator(".conversation-turn")).toHaveCount(40);
  expect(await distanceFromEnd()).toBeLessThan(2);
  const ends = await ui.locator(".conversation-turn").evaluateAll((turns) => turns.map((turn) => /End of answer (\d+)\./.exec(turn.textContent!)?.[1]));
  expect(ends).toEqual(Array.from({ length: 40 }, (_, i) => String(i + 1)));
  await expect(ui.locator(".conversation-turn").first()).toContainText("Research standing desks across the shops I use");
});

test("a chat of very short turns fills the screen from its first frame", async () => {
  await ui.setViewportSize({ width: 400, height: 1400 });
  await open(TINY);
  await expect(ui.locator(".conversation-turn")).toHaveCount(180);
  await expect(ui.locator(".conversation-turn").last()).toContainText("Answer number 180.");
  expect(await distanceFromEnd()).toBeLessThan(2);
  await ui.setViewportSize({ width: 400, height: 850 });
});

test("the view stays put when someone scrolls up while earlier turns are still being added", async () => {
  // Slow enough that turns are still missing when the scroll happens.
  const cdp = await context.newCDPSession(ui);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 12 });
  await ui.goto("about:blank");
  await ui.goto(`${base}/index.html?run=${LONG}`);
  const moved = await ui.evaluate(() => new Promise<{ before: number; tops: number[]; turns: number }>((resolve) => {
    const timer = setInterval(() => {
      const box = document.querySelector<HTMLElement>(".activity-scroll"), turns = document.querySelectorAll(".conversation-turn");
      if (!box || turns.length < 4 || turns.length > 30) return;
      clearInterval(timer);
      box.scrollTop -= 700;
      const mark = turns[turns.length - 1], tops: number[] = [], before = turns.length;
      const follow = () => {
        tops.push(mark.getBoundingClientRect().top);
        const now = document.querySelectorAll(".conversation-turn").length;
        if (now < 40) requestAnimationFrame(follow);
        else resolve({ before, tops, turns: now });
      };
      requestAnimationFrame(follow);
    }, 5);
  }));
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
  expect(moved.before).toBeLessThan(40);
  expect(Math.max(...moved.tops) - Math.min(...moved.tops)).toBeLessThan(2);
});

test("a trace has its full height at once and every record in the end", async () => {
  await open(DEEP);
  await expect(ui.locator(".execution-summary")).toBeVisible();
  // The height just after the click, before the records out of sight are added, and at the end.
  const heights = await ui.evaluate(async () => {
    const box = document.querySelector<HTMLElement>(".activity-scroll")!;
    document.querySelectorAll<HTMLElement>(".view-switch button")[2].click();
    await new Promise((resolve) => requestAnimationFrame(resolve));
    const first = { height: box.scrollHeight, records: document.querySelectorAll(".trace-event").length };
    while (document.querySelectorAll(".trace-event").length < 2000) await new Promise((resolve) => setTimeout(resolve, 20));
    return { first, last: box.scrollHeight };
  });
  expect(Math.abs(heights.first.height - heights.last)).toBeLessThan(2);
  expect(await distanceFromEnd()).toBeLessThan(2);
  // In order, and a filter still finds records from anywhere in the chat.
  const times = await ui.locator(".trace-event time").allTextContents();
  expect(times).toHaveLength(2000);
  const events = (await rpc(probe, `/api/runs/${DEEP}?compact=1`)).events;
  const kinds = await ui.locator(".trace-event .trace-title").allTextContents();
  const about = new EventFacts().read(events);
  expect(kinds).toEqual(events.map((event: any) => eventTitle(event, about.of(event))));
  await ui.getByRole("textbox", { name: "Search trace" }).fill("req_3\"");
  await expect(ui.locator(".trace-event")).toHaveCount(1);
  await ui.getByRole("textbox", { name: "Search trace" }).fill("");
  await expect(ui.locator(".trace-event")).toHaveCount(2000);
});

test("a long list of actions holds every step, and switching chats leaves nothing of the old one", async () => {
  await open(DEEP);
  await ui.locator(".execution-summary").click();
  await expect(ui.locator(".execution-step")).toHaveCount(341);
  const numbers = await ui.locator(".step-number").allTextContents();
  expect(numbers).toEqual(Array.from({ length: 341 }, (_, i) => String(i + 1).padStart(2, "0")));
  await ui.getByRole("button", { name: "Task history" }).click();
  await ui.getByRole("dialog", { name: "Task history" }).getByRole("button", { name: "Research standing desks across the shops I use" }).click();
  await expect(ui.locator(".conversation-turn")).toHaveCount(40);
  // Away again while the long chat is still being read.
  await ui.getByRole("button", { name: "Task history" }).click();
  await ui.getByRole("dialog", { name: "Task history" }).getByRole("button", { name: "Work through every item on the list" }).click();
  await ui.getByRole("button", { name: "Task history" }).click();
  await ui.getByRole("dialog", { name: "Task history" }).getByRole("button", { name: "Research standing desks across the shops I use" }).click();
  await ui.getByRole("button", { name: "Task history" }).click();
  await ui.getByRole("dialog", { name: "Task history" }).getByRole("button", { name: "What is on this page?" }).click();
  await expect(ui.locator(".conversation-turn")).toHaveCount(1);
  await ui.waitForTimeout(800);
  await expect(ui.locator(".conversation-turn")).toHaveCount(1);
  await expect(ui.locator(".conversation-turn")).toContainText("End of answer 1.");
});

test("in the side panel each tab keeps its own chat, from the first frame", async () => {
  // Headless Chrome has no side panel. What tells Rove's page that it is in one is that it is no tab.
  const [one, two] = [await context.newPage(), await context.newPage()];
  await one.goto(`${ORIGIN}/page/1`);
  await two.goto(`${ORIGIN}/page/2`);
  const tab = async (page: Page) => (await rpc(probe, "/api/tabs")).find((item: any) => item.url === page.url()).id as number;
  await rpc(probe, "/api/tab-chat", "PUT", { tabId: await tab(one), runId: SHORT });
  const panel = await context.newPage();
  await panel.addInitScript(() => { chrome.tabs.getCurrent = (async () => undefined) as any; });
  await one.bringToFront();
  await panel.goto(`${base}/index.html`);
  await expect(panel.locator(".conversation-turn")).toContainText("End of answer 1.");
  await two.bringToFront();
  await expect(panel.getByRole("heading", { name: "What’s the task?" })).toBeVisible();
  await expect(panel.locator(".conversation-turn")).toHaveCount(0);
  await one.bringToFront();
  await expect(panel.locator(".conversation-turn")).toContainText("What is on this page?");
  for (const page of [panel, one, two]) await page.close();
});

test("Settings opened before its code has been read shows on the first click, and the last click wins", async () => {
  await ui.goto("about:blank");
  await ui.goto(`${base}/index.html`);
  // Both in one go, before anything has had time to load.
  await ui.waitForFunction(() => {
    const [settings, schedules] = ["Settings", "Scheduled tasks"].map((name) => document.querySelector<HTMLElement>(`.header-actions button[aria-label="${name}"]`));
    if (!settings || !schedules || !document.querySelector(".task-composer")) return false;
    schedules.click();
    settings.click();
    return true;
  }, undefined, { polling: 1 });
  await expect(ui.locator(".settings-groups")).toBeVisible();
  await expect(ui.locator(".schedules-page")).toHaveCount(0);
  await ui.getByRole("button", { name: "What's new" }).click();
  await expect(ui.getByRole("dialog", { name: "What's new" })).toContainText("2.15.0");
  await ui.keyboard.press("Escape");
});

test("typing in a long chat does not render its messages again", async () => {
  await open(LONG);
  await expect(ui.locator(".conversation-turn")).toHaveCount(40);
  await ui.evaluate(() => {
    const w = window as any;
    w.__changes = 0;
    new MutationObserver((list) => { w.__changes += list.length; }).observe(document.querySelector(".activity-scroll")!, { subtree: true, childList: true, characterData: true, attributes: true });
  });
  const box = ui.getByRole("textbox", { name: "Task prompt" });
  await box.pressSequentially("Also check the delivery dates");
  await expect(box).toHaveValue("Also check the delivery dates");
  expect(await ui.evaluate(() => (window as any).__changes)).toBe(0);
});

test("a chat's end that is on screen stays the same when the rest arrives", () => {
  const event = (id: number, type = "notice") => ({ id, type, time: "", data: {} });
  const run = { id: "a", prompt: "", status: "completed" as const, createdAt: "", updatedAt: "", revision: 2 };
  const end = { ...run, events: [event(8), event(9)] };
  const whole = { ...run, events: [event(1), event(7), event(8), event(9), event(10)] };
  const joined = joinEnd(whole, end);
  expect(joined.events.map((item) => item.id)).toEqual([1, 7, 8, 9, 10]);
  expect(joined.events[2]).toBe(end.events[0]);
  expect(joined.events[4]).toBe(whole.events[4]);
  // Another version of the chat (a message was edited meanwhile) has nothing in common with it.
  expect(joinEnd({ ...whole, revision: 3 }, end).events).toBe(whole.events.length ? joinEnd({ ...whole, revision: 3 }).events : []);
});

test("requests that offered the same tools share one list; others keep their own", () => {
  const request = (id: number, names: string[]) => ({ id, type: "model_request", time: "", data: { tools: names.map((name) => ({ name, parameters: { type: "object", required: [name] } })) } });
  const events = [request(1, ["a", "b"]), request(2, ["a", "b"]), request(3, ["a", "c"]), request(4, ["a"]), request(5, ["a"])];
  const before = structuredClone(events);
  shareTools(events);
  expect(events).toEqual(before);
  expect(events[1].data.tools).toBe(events[0].data.tools);
  expect(events[2].data.tools).not.toBe(events[0].data.tools);
  expect(events[4].data.tools).toBe(events[3].data.tools);
});

test("a part of the page is read once, and again only after a failure", async () => {
  let reads = 0;
  const part = lazy(async () => {
    if (++reads === 1) throw new Error("not there");
    return { name: "part" };
  });
  await expect(part.load()).rejects.toThrow("not there");
  expect(part.get()).toBeUndefined();
  let told = 0;
  part.subscribe(() => told++);
  const [a, b] = await Promise.all([part.load(), part.load()]);
  expect(a).toBe(b);
  expect(part.get()).toBe(a);
  expect([reads, told]).toEqual([2, 1]);
});
