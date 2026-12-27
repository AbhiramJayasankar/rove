import { test, expect, chromium, type BrowserContext, type Page } from "@playwright/test";
import http from "node:http";
import path from "node:path";
import { DEFAULT_SETTINGS } from "../../shared/defaults";

// /compact and Compact now: the model summarizes the chat, a divider marks it, and the next
// request carries the summary in place of the earlier messages.
let context: BrowserContext, ui: Page, server: http.Server, origin: string;
const bodies: any[] = [];
const answers = ["Laptop A costs $900.", "Laptop B costs $700.", "B has 16 GB of memory."];
const queue = [...answers];
const SUMMARY = "## Progress\nThe user compares laptops: A costs $900, B costs $700.";
const asksForSummary = (body: any) => String(body.messages.at(-1).content).startsWith("[Rove note] Stop here and write a summary");
async function rpc(route: string, method = "GET", body?: unknown): Promise<any> {
  const result = await ui.evaluate(({ route, method, body }) => chrome.runtime.sendMessage({ type: "rove-api", path: route, method, body }), { route, method, body });
  if (!result.ok) throw new Error(result.error);
  return result.data;
}
test.beforeAll(async () => {
  server = http.createServer(async (request, response) => {
    response.setHeader("content-type", "application/json");
    if (request.url?.endsWith("/models")) {
      response.end(JSON.stringify({ data: [{ id: "fast:free", name: "Fast model", context_length: 32768, pricing: { prompt: "0", completion: "0" }, supported_parameters: ["tools"] }] }));
      return;
    }
    if (request.url?.endsWith("/chat/completions")) {
      let text = "";
      for await (const chunk of request) text += chunk;
      const body = JSON.parse(text);
      bodies.push(body);
      const summary = asksForSummary(body);
      await new Promise((resolve) => setTimeout(resolve, summary ? 600 : 200));
      const content = summary ? SUMMARY : queue.shift() || "Done.";
      response.end(JSON.stringify({ choices: [{ message: { role: "assistant", content }, finish_reason: "stop" }], usage: { prompt_tokens: 120, completion_tokens: 30 } }));
      return;
    }
    response.end("{}");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as any).port}`;
  const extension = path.resolve("extension");
  context = await chromium.launchPersistentContext("", { channel: "chromium", headless: true, viewport: { width: 420, height: 850 }, args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`] });
  const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker");
  ui = await context.newPage();
  await ui.goto(`chrome-extension://${new URL(worker.url()).host}/index.html`);
  await ui.getByRole("button", { name: "Agree and continue" }).click();
  await expect(ui.getByRole("button", { name: "Settings", exact: true })).toBeVisible();
  await rpc("/api/settings", "PUT", { ...DEFAULT_SETTINGS, baseUrl: origin + "/v1", model: "fast:free", apiKey: "fixture-key-0001" });
  await ui.reload();
});
test.afterAll(async () => { await context?.close(); await new Promise<void>((resolve) => server?.close(() => resolve())); });

async function send(text: string) {
  const box = ui.getByRole("textbox", { name: "Task prompt" });
  await box.fill(text);
  await box.press("Enter");
}

test("compacts a chat from /compact, shows the summary, and continues from it", async () => {
  await send("Find me a laptop");
  await expect(ui.getByText(answers[0])).toBeVisible({ timeout: 15000 });
  await send("A cheaper one?");
  await expect(ui.getByText(answers[1])).toBeVisible({ timeout: 15000 });

  // The "/" menu offers the command once a chat exists.
  const box = ui.getByRole("textbox", { name: "Task prompt" });
  await box.fill("/comp");
  const option = ui.getByRole("option", { name: /compact/ });
  await expect(option).toBeVisible();
  await box.press("Enter");
  await expect(box).toHaveValue("/compact ");
  await box.pressSequentially("keep the prices");
  await box.press("Enter");
  await expect(box).toHaveValue("");

  const divider = ui.locator("details.compaction-divider");
  await expect(divider).toContainText("Conversation compacted", { timeout: 15000 });
  await expect(divider).toContainText(/tokens/);
  await expect(ui.locator(".compaction-divider.pending")).toHaveCount(0);
  const request = bodies.find(asksForSummary);
  expect(request.messages.at(-1).content).toContain("keep the prices");
  // The chat as it was sent before, with the same tools, so that the service reads it from its cache.
  expect(request.tools).toEqual(bodies[0].tools);
  expect(request.messages[0]).toEqual(bodies[0].messages[0]);
  await divider.locator("summary").click();
  await expect(divider).toContainText(SUMMARY.split("\n")[1]);
  await expect(divider).toContainText("keep the prices");
  await ui.screenshot({ path: "test-results/compaction-divider.png", fullPage: true });

  // The context ring offers it too, and says when it happens by itself.
  await ui.getByRole("button", { name: "Chat usage" }).click();
  const popover = ui.getByRole("dialog", { name: "Chat usage" });
  await expect(popover).toContainText("Compacts automatically at 100% of the input budget.");
  await expect(popover.getByRole("button", { name: "Compact now" })).toBeEnabled();
  await ui.screenshot({ path: "test-results/compaction-ring.png" });
  await ui.keyboard.press("Escape");

  // The next turn starts from the summary rather than the earlier messages.
  const before = bodies.length;
  await send("Which has more memory?");
  await expect(ui.getByText(answers.at(-1)!)).toBeVisible({ timeout: 15000 });
  const next = bodies.slice(before).find((body) => !asksForSummary(body));
  expect(next.messages[2].content).toContain(SUMMARY);
  expect(next.messages.map((message: any) => message.content).join("\n")).not.toContain("Laptop A costs $900.\n");
  expect(next.messages.at(-1).content).toContain("Which has more memory?");

  // The chat survives a reload with its divider.
  await ui.reload();
  await expect(ui.locator("details.compaction-divider")).toContainText("Conversation compacted", { timeout: 15000 });
  await ui.getByRole("button", { name: "Use dark mode", exact: true }).click().catch(() => {});
  await ui.locator("details.compaction-divider summary").click();
  await ui.screenshot({ path: "test-results/compaction-dark.png", fullPage: true });
});
