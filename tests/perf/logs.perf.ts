// What browser_logs costs. One busy page (400 requests, 2,000 console messages, 50 uncaught errors)
// is loaded again and again through Rove; run it for each build and mode, in alternation:
//   EXT=<folder of another build> LABEL=before npx playwright test -c playwright.perf.config.ts logs.perf.ts
//   LABEL=off npx playwright test …      LOGS=1 LABEL=on npx playwright test …
// Prints one JSON line. "worker" is the extension's service worker; its busy time comes from a CPU profile.
import { test, chromium } from "@playwright/test";
import { spawn } from "node:child_process";
import http from "node:http";
import path from "node:path";

const ROUNDS = Number(process.env.ROUNDS || 12), PORT = 9333;
const PAGE = `<!doctype html><title>busy</title><p id=p>Busy</p><script>
const started = performance.now();
for (let i = 0; i < 2000; i++) console.log("message", i, { id: i, name: "Item " + i, tags: ["a", "b"] });
for (let i = 0; i < 50; i++) setTimeout(() => { throw new Error("failure " + i); });
let next = 0;
const work = async () => { while (next < 400) await (await fetch("/api/item?id=" + next++ + "&access_token=abc12")).json(); };
Promise.all(Array.from({ length: 6 }, work)).then(() => { document.title = "done " + Math.round(performance.now() - started); });
</script>`;
const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
const round = (value: number, digits = 1) => Math.round(value * 10 ** digits) / 10 ** digits;

test("what reading logs costs", async () => {
  const server = http.createServer((request, response) => {
    const api = request.url!.startsWith("/api/");
    response.setHeader("content-type", api ? "application/json" : "text/html");
    response.end(api ? JSON.stringify({ id: request.url, text: "x".repeat(400) }) : PAGE);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(server.address() as any).port}`;
  const extension = path.resolve(process.env.EXT || "extension");
  const context = await chromium.launchPersistentContext("", { channel: "chromium", headless: true, viewport: { width: 1280, height: 900 }, args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`, `--remote-debugging-port=${PORT}`] });
  const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker");
  const id = new URL(worker.url()).host;
  const ui = await context.newPage();
  await ui.goto(`chrome-extension://${id}/index.html`);
  const rpc = async (route: string, method = "GET", body?: unknown) => {
    const result = await ui.evaluate(({ route, method, body }) => chrome.runtime.sendMessage({ type: "rove-api", path: route, method, body }), { route, method, body });
    if (!result.ok) throw new Error(result.error);
    return result.data;
  };
  const { settings } = await rpc("/api/state");
  const on = process.env.LOGS === "1";
  // As a connected app: Rove then stays attached between calls, so everything the page does is collected.
  await rpc("/api/mcp/port", "PUT", { port: 47873 });
  await rpc("/api/settings", "PUT", { ...settings, baseUrl: `${origin}/v1`, model: "none", mcpEnabled: true, disabledTools: on ? settings.disabledTools.filter((name: string) => name !== "browser_logs") : settings.disabledTools });
  const app = spawn(process.execPath, [path.join(extension, "mcp/rove-mcp.mjs")], { env: { ...process.env, ROVE_TOKEN: (await rpc("/api/mcp")).token, ROVE_MCP_PORT: "47873" } });
  let buffer = "", number = 1;
  const waiting = new Map<number, (value: any) => void>();
  app.stdout.setEncoding("utf8");
  app.stdout.on("data", (chunk: string) => {
    buffer += chunk;
    for (let line = buffer.indexOf("\n"); line >= 0; line = buffer.indexOf("\n")) {
      const message = JSON.parse(buffer.slice(0, line));
      buffer = buffer.slice(line + 1);
      waiting.get(message.id)?.(message.result);
    }
  });
  const ask = (method: string, params: unknown) => new Promise<any>((resolve) => { waiting.set(number, resolve); app.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: number++, method, params }) + "\n"); });
  await ask("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "perf", version: "1" } });
  while (!(await ask("tools/list", {})).tools.some((tool: any) => tool.name === "browser_navigate")) await new Promise((resolve) => setTimeout(resolve, 500));
  const act = async (name: string, args: unknown) => {
    const result = await ask("tools/call", { name, arguments: args });
    const text = result.content[0].text as string;
    if (result.isError) throw new Error(text);
    return text;
  };

  const target = (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json() as any[]).find((item) => item.type === "service_worker" && item.url.includes(id));
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  let sequence = 0;
  const cdp = (method: string, params = {}) => new Promise<any>((resolve) => {
    const mine = ++sequence;
    const listen = (event: MessageEvent) => { const message = JSON.parse(String(event.data)); if (message.id === mine) { socket.removeEventListener("message", listen); resolve(message.result); } };
    socket.addEventListener("message", listen);
    socket.send(JSON.stringify({ id: mine, method, params }));
  });
  const heap = async () => { await cdp("HeapProfiler.collectGarbage"); return (await cdp("Runtime.getHeapUsage")).usedSize / 1e6; };
  await cdp("HeapProfiler.enable"); await cdp("Profiler.enable");
  const busy = async (work: () => Promise<unknown>) => {
    await cdp("Profiler.start");
    await work();
    const { profile } = await cdp("Profiler.stop");
    const names = new Map(profile.nodes.map((node: any) => [node.id, node.callFrame.functionName]));
    return profile.samples.reduce((sum: number, node: number, i: number) => sum + (["(idle)", "(program)", "(root)"].includes(names.get(node) as string) ? 0 : profile.timeDeltas[i]), 0) / 1000;
  };

  await act("browser_navigate", { url: `${origin}/`, newTab: true });
  const page = context.pages().find((item) => item.url().startsWith(origin))!;
  const load = async () => {
    const start = Date.now();
    await act("browser_navigate", { url: `${origin}/?${sequence++}` });
    const navigate = Date.now() - start;
    await page.waitForFunction(() => document.title.startsWith("done"), undefined, { timeout: 60000 });
    return { navigate, page: Number((await page.title()).slice(5)) };
  };
  await load(); await load();
  const rounds: { navigate: number; page: number; busy: number }[] = [];
  for (let i = 0; i < ROUNDS; i++) {
    let result!: { navigate: number; page: number };
    const time = await busy(async () => { result = await load(); });
    rounds.push({ ...result, busy: time });
  }
  const report: Record<string, unknown> = {
    label: process.env.LABEL || (on ? "on" : "off"), rounds: ROUNDS,
    pageMs: median(rounds.map((item) => item.page)), navigateMs: median(rounds.map((item) => item.navigate)), workerBusyMs: round(median(rounds.map((item) => item.busy))),
    workerHeapMB: round(await heap(), 2),
  };
  if (on) {
    const reads: Record<string, unknown> = {};
    for (const [name, args] of [["default", {}], ["errors", { level: "error" }], ["most", { limit: 200 }], ["filter", { filter: "id=39" }]] as const) {
      const times: number[] = []; let text = "";
      for (let i = 0; i < 5; i++) { const start = performance.now(); text = await act("browser_logs", args); times.push(performance.now() - start); }
      reads[name] = { ms: round(median(times)), characters: text.length, note: text.split("\n")[2] };
    }
    report.reads = reads;
  }
  // One more load in a new tab, counted: what Chrome is asked for from attaching on, and what it sends.
  await worker.evaluate(() => {
    const counts = ((globalThis as any).counts = { commands: {} as Record<string, number>, events: 0, characters: 0 });
    const send = chrome.debugger.sendCommand.bind(chrome.debugger) as any;
    (chrome.debugger as any).sendCommand = (target: any, method: string, ...rest: any[]) => { counts.commands[method] = (counts.commands[method] || 0) + 1; return send(target, method, ...rest); };
    chrome.debugger.onEvent.addListener((_source, _method, params) => { counts.events++; counts.characters += JSON.stringify(params ?? {}).length; });
  });
  const last = `${origin}/?last`;
  await act("browser_navigate", { url: last, newTab: true });
  await context.pages().find((item) => item.url() === last)!.waitForFunction(() => document.title.startsWith("done"), undefined, { timeout: 60000 });
  const counts = await worker.evaluate(() => (globalThis as any).counts);
  // Chrome stops an idle worker and starts it for the next event, so its size is paid again each time.
  app.kill();
  const devtools = await context.newCDPSession(ui);
  await devtools.send("ServiceWorker.enable");
  const wakes: number[] = [];
  for (let i = 0; i < 15; i++) {
    await devtools.send("ServiceWorker.stopAllWorkers");
    await new Promise((resolve) => setTimeout(resolve, 300));
    wakes.push(await ui.evaluate(async () => { const start = performance.now(); await chrome.runtime.sendMessage({ type: "rove-api", path: "/api/state", method: "GET" }); return performance.now() - start; }));
  }
  report.wakeMs = round(median(wakes));
  Object.assign(report, { commands: counts.commands, events: counts.events, eventKB: Math.round(counts.characters / 1000) });
  console.log(`LOGS-PERF ${JSON.stringify(report)}`);
  socket.close();
  await context.close();
  server.close();
});
