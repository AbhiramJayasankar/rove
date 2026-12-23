import { test, expect, chromium, type BrowserContext, type Page } from "@playwright/test";
import http from "node:http";
import path from "node:path";
import { DEFAULT_SETTINGS } from "../../shared/defaults";

// The list of sessions: which tabs each one works in, and a press on one brings it up.
let server: http.Server, context: BrowserContext, ui: Page, origin: string;
const release = new Map<string, () => void>();
const rpc = async (route: string, method = "GET", body?: unknown): Promise<any> => {
  const result = await ui.evaluate(({ route, method, body }) => chrome.runtime.sendMessage({ type: "rove-api", path: route, method, body }), { route, method, body });
  if (!result.ok) throw new Error(result.error);
  return result.data;
};
const shot = async (name: string) => { if (process.env.SHOTS) await ui.screenshot({ path: `${process.env.SHOTS}/${name}.png` }); };
const titles: Record<string, string> = { oak: "Oak standing desks | Wakefit", ikea: "TROTTEN sit/stand desk - IKEA", reviews: "Best standing desks of 2026, tested", chairs: "Ergonomic chairs under 15,000", flights: "Kochi to Delhi flights" };

test.beforeAll(async () => {
  server = http.createServer(async (request, response) => {
    let raw = "";
    for await (const chunk of request) raw += chunk;
    const page = /^\/p\/(\w+)/.exec(request.url ?? "")?.[1];
    if (page) return void response.writeHead(200, { "content-type": "text/html" }).end(`<title>${titles[page]}</title><h1>${titles[page]}</h1>`);
    response.setHeader("content-type", "application/json");
    if (request.url?.endsWith("/models")) return void response.end(JSON.stringify({ data: [{ id: "fixture", context_length: 65536, supported_parameters: ["tools"] }] }));
    if (!request.url?.endsWith("/chat/completions")) return void response.end("{}");
    const { messages } = JSON.parse(raw);
    const first = messages.find((message: any) => message.role === "user").content, prompt: string = typeof first === "string" ? first : first[0].text;
    const step = messages.filter((message: any) => message.role === "assistant").length;
    const open = (...names: string[]) => names.map((name, index) => ({ id: `${name}${index}`, type: "function", function: { name: "browser_navigate", arguments: JSON.stringify({ url: `${origin}/p/${name}`, newTab: true }) } }));
    const plan: any[] = /^Compare/.test(prompt) ? [[...open("oak", "ikea", "reviews"), { id: "s", type: "function", function: { name: "start_session", arguments: JSON.stringify({ prompt: "Find an ergonomic chair that fits the desk", kind: "sub" }) } }]] : /^Find an ergonomic/.test(prompt) ? [open("chairs")] : [open("flights")];
    if (step >= plan.length && !/^Check/.test(prompt)) await new Promise<void>((resolve) => { release.set(prompt.slice(0, 7), resolve); response.on("close", resolve); });
    if (response.destroyed) return;
    response.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: step < plan.length ? null : "Done.", ...(step < plan.length ? { tool_calls: plan[step] } : {}) }, finish_reason: "stop" }] }));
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
test.afterAll(async () => { for (const go of release.values()) go(); await context?.close(); server?.closeAllConnections(); await new Promise<void>((resolve) => server?.close(() => resolve())); });

test("each session names its tabs, marks the one in use, and a press brings a tab up or opens it again", async () => {
  await ui.getByRole("textbox", { name: "Task prompt" }).fill("Compare standing desks under 25,000 and start a separate session for a chair");
  await ui.getByRole("textbox", { name: "Task prompt" }).press("Enter");
  await expect(ui.getByRole("button", { name: "Stop generation" })).toBeVisible();
  await rpc("/api/runs", "POST", { prompt: "Check flights from Kochi to Delhi on 2 January", tabId: null });
  const list = ui.getByRole("navigation", { name: "Sessions" });
  const session = (name: string) => list.locator(".session").filter({ has: ui.getByRole("button", { name: new RegExp(`^${name}`) }) });
  const desks = session("Compare standing"), chair = session("Find an ergonomic"), flights = session("Check flights");
  await expect(desks.locator(".session-tab")).toHaveText([/Oak standing desks/, /TROTTEN/, /Best standing desks/]);
  await expect(desks.locator(".session-tab.in-use")).toHaveText(/Best standing desks/);
  await expect(chair.locator(".session-tab")).toHaveText([/Ergonomic chairs/]);
  await expect(list.locator(".session-subs .session")).toHaveCount(1);
  await expect(flights).toHaveClass(/finished/);
  await expect(flights.locator(".session-tab")).toHaveText([/Kochi to Delhi/]);
  await expect(list.getByRole("button", { name: "2 working, 1 finished" })).toBeVisible();
  await expect(desks.locator("time")).toHaveText(/^0:0\d$/);
  await shot("sessions-light");
  if (process.env.SHOTS) {
    await ui.getByRole("button", { name: "Use dark mode" }).click(); await shot("sessions-dark");
    await ui.setViewportSize({ width: 1100, height: 700 }); await shot("sessions-wide");
    await ui.setViewportSize({ width: 420, height: 820 }); await ui.getByRole("button", { name: "Use light mode" }).click();
  }
  // The tab comes to the front.
  const front = () => ui.evaluate(async () => (await chrome.tabs.query({ active: true, currentWindow: true }))[0].title);
  await desks.getByRole("button", { name: /TROTTEN/ }).click();
  await expect.poll(front).toBe(titles.ikea);
  // One that was closed is shown as gone, and its page opens again.
  const { tabs } = (await rpc("/api/state")).runs.find((run: any) => /^Check flights/.test(run.prompt));
  await ui.evaluate((id) => chrome.tabs.remove(id), tabs[0].tabId);
  await expect(flights.locator(".session-tab")).toHaveClass(/gone/);
  await flights.locator(".session-tab").click();
  await expect.poll(front).toBe(titles.flights);
  // Folded, it is one line, and stays so.
  await list.getByRole("button", { name: "2 working, 1 finished" }).click();
  await expect(list.getByRole("listitem")).toHaveCount(0);
  await shot("sessions-folded");
  await ui.reload();
  await expect(list.getByRole("button", { name: "2 working, 1 finished" })).toHaveAttribute("aria-expanded", "false");
  await list.getByRole("button", { name: "2 working, 1 finished" }).click();
  // Stopped by hand, a session is not news: it leaves the list.
  await chair.getByRole("button", { name: /^Stop/ }).click();
  await expect(chair).toHaveCount(0);
  // Its main session hears of it, and goes on once more.
  await expect(async () => { release.get("Compare")?.(); await expect(desks).toHaveClass(/finished/, { timeout: 200 }); }).toPass({ timeout: 8000 });
  await flights.getByRole("button", { name: /^Dismiss/ }).click();
  await expect(flights).toHaveCount(0);
});
