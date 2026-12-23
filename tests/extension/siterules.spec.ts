import { test, expect, chromium, type BrowserContext, type Page } from "@playwright/test";
import http from "node:http";
import path from "node:path";
import { DEFAULT_SETTINGS } from "../../shared/defaults";
import { readResult } from "../snapshot-text";

// 127.0.0.1 and localhost are different hosts to site rules, so one server can play both sites.
let context: BrowserContext, ui: Page, server: http.Server, port: number;
const bodies: string[] = [];
const SECRET = "Account balance 1,234.56";
async function rpc(route: string, method = "GET", body?: unknown): Promise<any> {
  const result = await ui.evaluate(({ route, method, body }) => chrome.runtime.sendMessage({ type: "rove-api", path: route, method, body }), { route, method, body });
  if (!result.ok) throw new Error(result.error);
  return result.data;
}
/** For the prompt "Open <path> and click <name>": open it, find the link (in the frame, if there is one), click it. */
function scriptedClick(body: any): any {
  const [, route, name] = /Open (\S+) and click "(.+?)"/.exec(String(body.messages.find((message: any) => message.role === "user")?.content)) ?? [];
  if (!route || !body.tools) return undefined;
  const tool = (toolName: string, args: any) => ({ role: "assistant", content: null, tool_calls: [{ id: `c${bodies.length}`, type: "function", function: { name: toolName, arguments: JSON.stringify(args) } }] });
  const results = body.messages.filter((message: any) => message.role === "tool").map((message: any) => readResult(message.content));
  if (!results.length) return tool("browser_navigate", { url: `http://127.0.0.1:${port}${route}`, newTab: true });
  const last = results.at(-1), ref = last.elements?.find((element: any) => element.name === name)?.ref;
  if (ref && !last.clicked) return tool("browser_click", { tabId: last.tabId, ref, ...(last.frames.length ? { frameId: last.frameId } : {}) });
  const frame = last.frames?.find((item: any) => item.parentId);
  if (results.length === 1 && frame) return tool("browser_snapshot", { tabId: last.tabId, frameId: frame.id });
  return { role: "assistant", content: "Done." };
}
test.beforeAll(async () => {
  server = http.createServer(async (request, response) => {
    const url = request.url ?? "/";
    if (url === "/out") {
      response.writeHead(302, { location: `http://localhost:${port}/secret` }).end();
      return;
    }
    if (url === "/secret") {
      response.setHeader("content-type", "text/html");
      response.end(`<title>Bank</title><p>${SECRET}</p>`);
      return;
    }
    const pages: Record<string, string> = {
      "/start": `<title>Start</title><a href="http://localhost:${port}/secret">Go on</a>`,
      "/host": `<title>Host</title><p>Host page</p><iframe src="/inner" width="600" height="200"></iframe>`,
      "/inner": `<title>Inner</title><a href="http://localhost:${port}/secret">Go on</a> <a href="/inner-two">Stay here</a>`,
      "/inner-two": "<title>Inner two</title><p>Second frame page</p>",
    };
    if (pages[url]) {
      response.setHeader("content-type", "text/html");
      response.end(pages[url]);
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
      const scripted = scriptedClick(JSON.parse(raw));
      if (scripted) {
        response.end(JSON.stringify({ choices: [{ message: scripted, finish_reason: scripted.tool_calls ? "tool_calls" : "stop" }] }));
        return;
      }
      const message = bodies.length === 1
        ? { role: "assistant", content: null, tool_calls: [{ id: "nav", type: "function", function: { name: "browser_navigate", arguments: JSON.stringify({ url: `http://127.0.0.1:${port}/out`, newTab: true }) } }] }
        : { role: "assistant", content: "Done." };
      response.end(JSON.stringify({ choices: [{ message, finish_reason: bodies.length === 1 ? "tool_calls" : "stop" }] }));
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
    apiKey: "fixture-key-1f9c",
    siteRules: [{ pattern: "localhost", action: "block" }],
  });
});
test.afterAll(async () => { await context?.close(); await new Promise<void>((resolve) => server?.close(() => resolve())); });

test("a redirect onto a blocked site does not reveal that page to the model", async () => {
  const run = await rpc("/api/runs", "POST", { prompt: "Follow the link.", tabId: null });
  await expect.poll(async () => (await rpc(`/api/runs/${run.id}`)).status, { timeout: 30000 }).toBe("completed");
  // The redirect really happened: the tab is on the blocked page.
  expect(context.pages().some((page) => page.url() === `http://localhost:${port}/secret`)).toBe(true);
  // The step after the navigation may not carry the blocked page. (Opening a page changes nothing, so
  // there is no answer check; the click tests below have one.)
  expect(bodies).toHaveLength(2);
  for (const body of bodies.slice(1)) {
    expect(body).not.toContain(SECRET);
    expect(body).not.toContain("data:image");
  }
  const saved = await rpc(`/api/runs/${run.id}`);
  expect(JSON.stringify(saved)).not.toContain(SECRET);
  const result = saved.events.find((event: any) => event.type === "tool_result");
  expect(result.data.result).toMatchObject({ blocked: true, site: "localhost" });
});

for (const [where, route] of [["a page", "/start"], ["a frame", "/host"]] as const)
  test(`a click in ${where} that leads to a blocked site does not reveal it to the model`, async () => {
    bodies.length = 0;
    const run = await rpc("/api/runs", "POST", { prompt: `Open ${route} and click "Go on"`, tabId: null });
    await expect.poll(async () => (await rpc(`/api/runs/${run.id}`)).status, { timeout: 30000 }).toBe("completed");
    const saved = await rpc(`/api/runs/${run.id}`);
    const click = saved.events.find((event: any) => event.type === "tool_result" && event.data.name === "browser_click");
    expect(click.data.result).toMatchObject({ blocked: true, site: "localhost" });
    expect(context.pages().some((page) => page.frames().some((frame) => frame.url() === `http://localhost:${port}/secret`))).toBe(true);
    for (const body of bodies) {
      expect(body).not.toContain(SECRET);
      expect(body).not.toContain('"Bank');
    }
    expect(JSON.stringify(saved.events.filter((event: any) => event.type !== "screenshot"))).not.toContain(SECRET);
  });

test("a click inside an allowed frame returns that frame's new page", async () => {
  bodies.length = 0;
  const run = await rpc("/api/runs", "POST", { prompt: 'Open /host and click "Stay here"', tabId: null });
  await expect.poll(async () => (await rpc(`/api/runs/${run.id}`)).status, { timeout: 30000 }).toBe("completed");
  const click = (await rpc(`/api/runs/${run.id}`)).events.find((event: any) => event.type === "tool_result" && event.data.name === "browser_click");
  expect(click.data.result.page.text).toContain("Second frame page");
  expect(click.data.result.page.text).not.toContain("Host page");
});
