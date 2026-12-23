import { test, expect, chromium, type BrowserContext, type Page } from "@playwright/test";
import http from "node:http";
import path from "node:path";
import { DEFAULT_SETTINGS } from "../../shared/defaults";

// Messages sent while a task runs, tasks that start others, and finished tasks that stay in sight.
let server: http.Server, context: BrowserContext, ui: Page, origin: string;
const asked: any[][] = [];
const release = new Map<string, () => void>();
const say = (content: string) => JSON.stringify({ choices: [{ message: { role: "assistant", content }, finish_reason: "stop" }] });
const rpc = async (route: string, method = "GET", body?: unknown): Promise<any> => {
  const result = await ui.evaluate(({ route, method, body }) => chrome.runtime.sendMessage({ type: "rove-api", path: route, method, body }), { route, method, body });
  if (!result.ok) throw new Error(result.error);
  return result.data;
};
const box = () => ui.getByRole("textbox", { name: "Task prompt" });
const button = (name: string) => ui.getByRole("button", { name, exact: true });
const row = () => ui.getByRole("navigation", { name: "Sessions" });
const shot = async (name: string) => { if (process.env.SHOTS) await ui.screenshot({ path: `${process.env.SHOTS}/${name}.png` }); };

test.beforeAll(async () => {
  server = http.createServer(async (request, response) => {
    let raw = "";
    for await (const chunk of request) raw += chunk;
    if (request.url?.startsWith("/page")) return void response.writeHead(200, { "content-type": "text/html" }).end(`<title>Desks</title><h1>${request.url}</h1>`);
    response.setHeader("content-type", "application/json");
    if (request.url?.endsWith("/models")) return void response.end(JSON.stringify({ data: [{ id: "fixture", context_length: 65536, supported_parameters: ["tools"] }] }));
    if (!request.url?.endsWith("/chat/completions")) return void response.end("{}");
    const { messages } = JSON.parse(raw);
    asked.push(messages);
    const users = messages.filter((message: any) => message.role === "user").map((message: any) => (typeof message.content === "string" ? message.content : message.content[0].text));
    const last: string = users.at(-1), results = messages.filter((message: any) => message.role === "tool").length;
    // "hold <name>" waits until the test lets it go, unless the request is given up first.
    const hold = /hold (\w+)/.exec(last)?.[1];
    if (hold) await new Promise<void>((resolve) => { release.set(hold, resolve); response.on("close", resolve); });
    if (response.destroyed) return;
    if (/start a separate task/.test(users[0]) && !results)
      return void response.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: null, tool_calls: [{ id: "s", type: "function", function: { name: "start_session", arguments: JSON.stringify({ prompt: "Compare standing desks hold child", kind: "separate" }) } }] }, finish_reason: "tool_calls" }] }));
    response.end(say(`Answer to: ${last.split("\n")[0]}`));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as any).port}`;
  const extension = path.resolve("extension");
  context = await chromium.launchPersistentContext("", { channel: "chromium", headless: true, viewport: { width: 420, height: 820 }, args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`] });
  const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker");
  ui = await context.newPage();
  await ui.goto(`chrome-extension://${new URL(worker.url()).host}/index.html`);
  await rpc("/api/settings", "PUT", { ...DEFAULT_SETTINGS, baseUrl: origin + "/v1", model: "fixture", apiKey: "fixture-secret-7f3q", stream: false, checkAnswers: false });
});
test.afterAll(async () => { for (const go of release.values()) go(); await context?.close(); await new Promise<void>((resolve) => server?.close(() => resolve())); });

test("Enter sends to the task that runs, Alt+Enter leaves a message for when it is done", async () => {
  await box().fill("Look for desks hold one");
  await box().press("Enter");
  await expect(button("Stop generation")).toBeVisible();
  await expect(button("Send now")).toHaveCount(0);
  await box().fill("Then find a chair");
  await shot("during-typing");
  await box().press("Alt+Enter");
  await expect(box()).toHaveValue("");
  await box().fill("Then a lamp");
  await button("Send when done").click();
  const waiting = ui.getByRole("list", { name: "Waiting messages" }).getByRole("listitem");
  await expect(waiting).toHaveText([/Then find a chair\s*When done/, /Then a lamp\s*When done/]);
  await shot("during-waiting");
  await waiting.nth(1).getByRole("button", { name: "Remove message" }).click();
  await expect(waiting).toHaveCount(1);
  await box().fill("Only oak ones");
  await box().press("Enter");
  // The request that was held is given up: the answer is to the new message, then to the one left for later.
  await expect(ui.getByText("Answer to: Only oak ones")).toBeVisible();
  await expect(ui.getByText("Answer to: Then find a chair")).toBeVisible();
  await expect(button("Stop generation")).toHaveCount(0);
  await expect(ui.locator(".conversation-turn")).toHaveCount(3);
  expect(JSON.stringify(asked.at(-1))).not.toContain("Then a lamp");
  await expect(row()).toHaveCount(0); // The only session is the one on screen.
  await shot("during-done");
});
test("stopping gives waiting messages back to the box, and sending goes on with the task", async () => {
  await box().fill("Next part hold two");
  await box().press("Enter");
  await expect(button("Stop generation")).toBeVisible();
  await box().fill("And the price");
  await box().press("Alt+Enter");
  await expect(ui.getByRole("list", { name: "Waiting messages" })).toBeVisible();
  await button("Stop generation").click();
  await expect(box()).toHaveValue("And the price");
  await box().press("Enter");
  await expect(ui.getByText("Answer to: And the price")).toBeVisible();
  expect(JSON.stringify(asked.at(-1)!.at(-1))).toContain("interrupted the task above");
});
test("a task starts another; both can be opened, and finished ones stay until looked at or dismissed", async () => {
  await button("New task").click();
  await box().fill("Say hello, and start a separate task that compares desks");
  await box().press("Enter");
  const child = () => rpc("/api/state").then((state) => state.runs.find((run: any) => run.startedBy));
  await expect.poll(async () => (await child())?.status).toBe("running");
  await expect(row().getByRole("button", { name: /^Compare standing desks/ })).toBeVisible();
  await expect(ui.getByText(/^Answer to: Say hello/)).toBeVisible();
  await expect.poll(() => release.has("child")).toBe(true);
  // Two more that end while nobody looks at them.
  for (const prompt of ["Check the weather in Kochi", "Find the cheapest oat milk"]) await rpc("/api/runs", "POST", { prompt, tabId: null });
  release.get("child")!();
  const finished = row().locator(".session.finished");
  await expect(finished.filter({ hasText: "oat milk" })).toHaveClass(/fresh/);
  const count = await finished.count();
  await shot("tasks-finished");
  if (process.env.SHOTS) { await button("Use dark mode").click(); await shot("tasks-finished-dark"); await ui.setViewportSize({ width: 1100, height: 700 }); await shot("tasks-finished-wide"); await ui.setViewportSize({ width: 420, height: 820 }); await button("Use light mode").click(); }
  await ui.reload(); // They are remembered.
  await expect(finished).toHaveCount(count);
  await finished.filter({ hasText: "oat milk" }).getByRole("button", { name: /^Dismiss/ }).click();
  await expect(finished).toHaveCount(count - 1);
  await finished.filter({ hasText: "standing desks" }).getByRole("button", { name: /^Compare/ }).click();
  await expect(ui.getByText(/^Answer to: Compare standing desks/)).toBeVisible();
  // Looked at, it stays until it is dismissed.
  await expect(finished.filter({ hasText: "standing desks" })).not.toHaveClass(/fresh/);
  await expect(finished).toHaveCount(count - 1);
  await ui.getByRole("button", { name: "Dismiss finished" }).click();
  await expect(row()).toHaveCount(0);
  const { runs } = await rpc("/api/state");
  expect(runs.some((run: any) => run.listed || run.unseen)).toBe(false);
  expect(runs.length).toBeGreaterThanOrEqual(count); // All still in the history.
});
