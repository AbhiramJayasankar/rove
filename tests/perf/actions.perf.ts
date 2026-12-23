// How long each browser action takes for a connected app, through the real MCP server and the real
// extension. Prints the median of N calls (default 8) in milliseconds.
//   LABEL=base EXT=<folder> npx playwright test -c playwright.perf.config.ts tests/perf/actions.perf.ts
import { test, chromium } from "@playwright/test";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { DEFAULT_SETTINGS } from "../../shared/defaults";

const N = Number(process.env.N || 8), LABEL = process.env.LABEL || "actions", PORT = 47881;
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const pages: Record<string, string> = {
  small: `<title>Small</title><h1>Small page</h1><label>Name <input id=a></label><label>City <input id=b></label><label>Notes <input id=c></label><button onclick="document.querySelector('h1').textContent='Clicked '+(window.n=(window.n||0)+1)">Press</button><a href="/small2">Next page</a>`,
  small2: `<title>Second</title><h1>Second page</h1><a href="/small">Back to first</a>`,
  // 12,000 elements, a few hundred of them controls: a long feed or a big table.
  big: `<title>Big</title><h1>Big page</h1>${Array.from({ length: 300 }, (_, i) => `<section><h3>Item ${i}</h3>${`<div><span>cell</span><i>x</i></div>`.repeat(12)}<a href="#${i}">Open item ${i}</a><button onclick="document.querySelector('h1').textContent='Saved ${i} '+Math.random()">Save ${i}</button></section>`).join("")}`,
  // One picture that takes 6 s: an advert or a tracker that holds up the load event.
  slowasset: `<title>Slow asset</title><h1>Readable at once</h1><p>${"Text that is there from the start. ".repeat(40)}</p><img src="/slow.png" width=10 height=10>`,
  // An app shell: loads at once, its content arrives 700 ms later.
  app: `<title>App</title><div id=root>Loading…</div><script>setTimeout(()=>{root.innerHTML='<h1>Inbox</h1><button>Compose</button><p>'+'A message is here. '.repeat(20)+'</p>'},700)</script>`,
  // A click whose effect comes from the server 350 ms later.
  fetching: `<title>Fetching</title><h1>Results</h1><button onclick="fetch('/later').then(r=>r.text()).then(t=>document.querySelector('p').textContent=t)">Search</button><p>none</p>`,
};

test("action timings", async () => {
  const server = http.createServer(async (request, response) => {
    const name = (request.url || "/").slice(1).split("?")[0];
    if (name === "slow.png") { await wait(6000); return void response.end(); }
    if (name === "later") { await wait(350); return void response.end("Found it"); }
    response.setHeader("content-type", "text/html; charset=utf-8");
    response.end(`<!doctype html><body>${pages[name] ?? ""}`);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(server.address() as any).port}`;
  const ext = path.resolve(process.env.EXT || "extension");
  const context = await chromium.launchPersistentContext("", {
    channel: "chromium", headless: true, viewport: { width: 1280, height: 900 },
    args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`, `--force-device-scale-factor=${process.env.DPR || 1.5}`],
  });
  const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker");
  const ui = await context.newPage();
  await ui.goto(`chrome-extension://${new URL(worker.url()).host}/index.html`);
  const rpc = async (route: string, method = "GET", body?: unknown) => {
    const result = await ui.evaluate(({ route, method, body }) => chrome.runtime.sendMessage({ type: "rove-api", path: route, method, body }), { route, method, body });
    if (!result.ok) throw new Error(result.error);
    return result.data;
  };
  await rpc("/api/settings", "PUT", { ...DEFAULT_SETTINGS, mcpEnabled: true });
  await rpc("/api/mcp/port", "PUT", { port: PORT });
  const { token } = await rpc("/api/mcp");
  const child = spawn(process.execPath, [path.join(ext, "mcp/rove-mcp.mjs")], { env: { ...process.env, ROVE_TOKEN: token, ROVE_MCP_PORT: String(PORT) } });
  let buffer = "", next = 1;
  const waiting = new Map<number, (value: any) => void>();
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    buffer += chunk;
    for (let line; (line = buffer.indexOf("\n")) >= 0; buffer = buffer.slice(line + 1)) {
      const message = JSON.parse(buffer.slice(0, line));
      waiting.get(message.id)?.(message);
    }
  });
  const request = (method: string, params?: unknown): Promise<any> => new Promise((resolve) => {
    waiting.set(next, resolve);
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: next++, method, params }) + "\n");
  });
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const { result } = await request("tools/call", { name, arguments: args });
    const text = result.content.find((part: any) => part.type === "text")?.text ?? "";
    if (result.isError) throw new Error(`${name}: ${text}`);
    return { text, image: result.content.find((part: any) => part.type === "image")?.data.length ?? 0 };
  };
  await request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "perf", version: "1" } });
  for (let i = 0; i < 60 && !(await request("tools/list")).result.tools.some((tool: any) => tool.name === "browser_navigate"); i++) await wait(500);
  const tools: string[] = (await request("tools/list")).result.tools.map((tool: any) => tool.name);

  const results: Record<string, number> = {}, notes: Record<string, unknown> = {};
  const time = async (label: string, act: () => Promise<unknown>, before?: () => Promise<unknown>, times = N) => {
    const taken: number[] = [];
    for (let i = 0; i < times; i++) {
      await before?.();
      const started = performance.now();
      const value: any = await act();
      taken.push(performance.now() - started);
      if (i === times - 1 && value?.text !== undefined) notes[label] = value.text.length;
    }
    results[label] = Math.round(taken.sort((a, b) => a - b)[Math.floor(taken.length / 2)]);
  };
  const open = async (name: string, more = {}) => JSON.parse((await call("browser_navigate", { url: `${origin}/${name}`, newTab: true, ...more })).text).tabId as number;
  const ref = (text: string, name: string) => new RegExp(`\\[([\\w:]+)\\] \\w+ "${name}"`).exec(text)![1];

  const tab = await open("small");
  await time("navigate small", () => call("browser_navigate", { url: `${origin}/small`, tabId: tab }));
  await time("snapshot small", () => call("browser_snapshot", { tabId: tab }));
  let page = (await call("browser_snapshot", { tabId: tab })).text;
  await time("click, page reacts at once", () => call("browser_click", { tabId: tab, ref: ref(page, "Press") }));
  const fields = ["Name", "City", "Notes"].map((name) => ({ ref: ref(page, name), value: "Asha" }));
  await time("fill 3 fields", () => call("browser_fill_form", { tabId: tab, fields }));
  await time("type one field", () => call("browser_type", { tabId: tab, ref: fields[0].ref, text: "x" }));
  await time("screenshot, hidden tab", () => call("browser_screenshot", { tabId: tab }));
  await time("click that opens a page", () => call("browser_click", { tabId: tab, ref: ref(page, "Next page") }), async () => {
    await call("browser_navigate", { url: `${origin}/small`, tabId: tab });
    page = (await call("browser_snapshot", { tabId: tab })).text;
  });
  // The whole form, as an app does it: read, fill, press, read again.
  const form = async () => {
    await call("browser_navigate", { url: `${origin}/small`, tabId: tab });
    const text = (await call("browser_snapshot", { tabId: tab })).text;
    await call("browser_fill_form", { tabId: tab, fields: ["Name", "City", "Notes"].map((name) => ({ ref: ref(text, name), value: "Asha" })) });
    await call("browser_click", { tabId: tab, ref: ref(text, "Press") });
    return call("browser_snapshot", { tabId: tab });
  };
  await time("form: open, read, fill, press, read", form);
  if (tools.includes("browser_batch")) {
    const batch = async (...calls: [string, any][]) => call("browser_batch", { calls: calls.map(([tool, args]) => ({ tool, args })) });
    await time("form in two calls (batch)", async () => {
      const { text } = await batch(["browser_navigate", { url: `${origin}/small`, tabId: tab }], ["browser_snapshot", { tabId: tab }]);
      return batch(["browser_fill_form", { tabId: tab, fields: ["Name", "City", "Notes"].map((name) => ({ ref: ref(text, name), value: "Asha" })) }], ["browser_click", { tabId: tab, ref: ref(text, "Press") }], ["browser_snapshot", { tabId: tab }]);
    });
    await time("form in one call (names)", () => batch(["browser_navigate", { url: `${origin}/small`, tabId: tab }], ["browser_fill_form", { tabId: tab, fields: ["Name", "City", "Notes"].map((name) => ({ ref: `textbox "${name}"`, value: "Asha" })) }], ["browser_click", { tabId: tab, ref: 'button "Press"' }]));
  }

  const big = await open("big");
  await time("snapshot big", () => call("browser_snapshot", { tabId: big }));
  await time("snapshot big, query", () => call("browser_snapshot", { tabId: big, query: "Save 250", textLimit: 0 }));
  const save = ref((await call("browser_snapshot", { tabId: big, query: "Save 250" })).text, "Save 250");
  await time("click on big", () => call("browser_click", { tabId: big, ref: save }));

  const slow = await open("small");
  await time("navigate, slow picture", () => call("browser_navigate", { url: `${origin}/slowasset`, tabId: slow }), undefined, 3);
  // How long an action in one tab waits while another tab loads.
  await time("click while another tab loads", () => call("browser_click", { tabId: big, ref: save }), async () => {
    const loading = call("browser_navigate", { url: `${origin}/slowasset?${Math.random()}`, tabId: slow });
    await wait(100);
    void loading;
  }, 2);
  await wait(7000);

  const app = await open("app");
  let sawApp = 0;
  await time("navigate, app shell", async () => {
    const result = await call("browser_navigate", { url: `${origin}/app?${Math.random()}`, tabId: app });
    if (/Inbox/.test(result.text)) sawApp++;
    return result;
  });
  notes["app content seen on opening"] = `${sawApp}/${N}`;
  const fetching = await open("fetching");
  let sawFetch = 0;
  await time("click, answer after 350 ms", async () => {
    const result = await call("browser_click", { tabId: fetching, ref: ref(page, "Search") });
    if (/Found it/.test(result.text)) sawFetch++;
    return result;
  }, async () => {
    await call("browser_navigate", { url: `${origin}/fetching`, tabId: fetching });
    page = (await call("browser_snapshot", { tabId: fetching })).text;
  });
  notes["late answer seen by the click"] = `${sawFetch}/${N}`;

  const output = { label: LABEL, ms: results, notes, tools: tools.length };
  fs.mkdirSync("perf-results", { recursive: true });
  fs.writeFileSync(`perf-results/actions-${LABEL}.json`, JSON.stringify(output, null, 2));
  console.log(JSON.stringify(output, null, 2));
  child.kill();
  await context.close();
  server.close();
});
