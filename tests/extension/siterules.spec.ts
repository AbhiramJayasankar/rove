import { test, expect, chromium, type BrowserContext, type Page } from "@playwright/test";
import http from "node:http";
import path from "node:path";
import { DEFAULT_SETTINGS } from "../../shared/defaults";

// 127.0.0.1 and localhost are different hosts to site rules, so one server can play both sites.
let context: BrowserContext, ui: Page, server: http.Server, port: number;
const bodies: string[] = [];
/** The tool calls the fixture model makes next. */
let route: { name: string; args: Record<string, unknown> }[] = [];
const SECRET = "Account balance 1,234.56";
async function rpc(route: string, method = "GET", body?: unknown): Promise<any> {
  const result = await ui.evaluate(({ route, method, body }) => chrome.runtime.sendMessage({ type: "rove-api", path: route, method, body }), { route, method, body });
  if (!result.ok) throw new Error(result.error);
  return result.data;
}
test.beforeAll(async () => {
  server = http.createServer(async (request, response) => {
    const url = request.url ?? "/";
    if (url === "/out") {
      response.writeHead(302, { location: `http://localhost:${port}/secret` }).end();
      return;
    }
    if (url === "/start") {
      response.setHeader("content-type", "text/html");
      response.end(`<title>Start</title><a style="position:fixed;inset:0" href="http://localhost:${port}/secret">Go</a>`);
      return;
    }
    if (url === "/secret") {
      response.setHeader("content-type", "text/html");
      response.end(`<title>Bank</title><p>${SECRET}</p>`);
      return;
    }
    response.setHeader("content-type", "application/json");
    if (url.endsWith("/models")) {
      response.end(JSON.stringify({ data: [{ id: "fixture", context_length: 32768, supported_parameters: ["tools"] }] }));
      return;
    }
    if (url.endsWith("/chat/completions")) {
      let raw = "";
      for await (const chunk of request) raw += chunk;
      bodies.push(raw);
      const step = JSON.parse(raw).tools?.length ? route.shift() : undefined;
      const message = step
        ? { role: "assistant", content: null, tool_calls: [{ id: `c${bodies.length}`, type: "function", function: { name: step.name, arguments: JSON.stringify(step.args) } }] }
        : { role: "assistant", content: "Done." };
      response.end(JSON.stringify({ choices: [{ message, finish_reason: step ? "tool_calls" : "stop" }] }));
      return;
    }
    response.end("{}");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as any).port;
  const extension = path.resolve("extension");
  context = await chromium.launchPersistentContext("", { channel: "chromium", headless: true, args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`] });
  const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker");
  ui = await context.newPage();
  await ui.goto(`chrome-extension://${new URL(worker.url()).host}/index.html`);
  await rpc("/api/settings", "PUT", {
    ...DEFAULT_SETTINGS,
    baseUrl: `http://127.0.0.1:${port}/v1`,
    model: "fixture",
    apiKey: "fixture-key-93",
    siteRules: [{ pattern: "localhost", action: "block" }],
  });
});
test.afterAll(async () => { await context?.close(); await new Promise<void>((resolve) => server?.close(() => resolve())); });

test("a redirect onto a blocked site does not reveal that page to the model", async () => {
  route = [{ name: "browser_navigate", args: { url: `http://127.0.0.1:${port}/out`, newTab: true } }];
  const run = await rpc("/api/runs", "POST", { prompt: "Follow the link.", tabId: null });
  await expect.poll(async () => (await rpc(`/api/runs/${run.id}`)).status, { timeout: 30000 }).toBe("completed");
  // The redirect really happened: the tab is on the blocked page.
  expect(context.pages().some((page) => page.url() === `http://localhost:${port}/secret`)).toBe(true);
  // The step after the navigation, then the answer check: neither may carry the blocked page.
  expect(bodies).toHaveLength(3);
  expect(bodies[2]).toContain("You check the work of a browser agent");
  for (const body of bodies.slice(1)) {
    expect(body).not.toContain(SECRET);
    expect(body).not.toContain("data:image");
  }
  const saved = await rpc(`/api/runs/${run.id}`);
  expect(JSON.stringify(saved)).not.toContain(SECRET);
  const result = saved.events.find((event: any) => event.type === "tool_result");
  expect(result.data.result).toMatchObject({ blocked: true, site: "localhost" });
});

test("a click that leads to a blocked site does not reveal that page to the model", async () => {
  bodies.length = 0;
  route = [
    { name: "browser_navigate", args: { url: `http://127.0.0.1:${port}/start`, newTab: true } },
    { name: "browser_click", args: { x: 60, y: 60 } },
  ];
  const run = await rpc("/api/runs", "POST", { prompt: "Follow the link.", tabId: null });
  await expect.poll(async () => (await rpc(`/api/runs/${run.id}`)).status, { timeout: 30000 }).toBe("completed");
  const saved = await rpc(`/api/runs/${run.id}`);
  const result = saved.events.findLast((event: any) => event.type === "tool_result");
  expect(result.data.name).toBe("browser_click");
  expect(result.data.result).toMatchObject({ blocked: true, site: "localhost" });
  expect(JSON.stringify(saved)).not.toContain(SECRET);
  for (const body of bodies) expect(body).not.toContain(SECRET);
});
