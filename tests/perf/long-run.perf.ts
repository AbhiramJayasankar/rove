import { test, expect, chromium, type BrowserContext, type Page } from "@playwright/test";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { DEFAULT_SETTINGS } from "../../shared/defaults";

/*
 * Long-task benchmark: drives the real unpacked extension in Chromium through a scripted model
 * for STEPS steps (page reads, scrolls and clicks with automatic screenshots, streamed reasoning),
 * with Rove's own page open on the task, and records memory, storage, transfer and timing.
 *
 *   STEPS=150 LABEL=baseline npx playwright test -c playwright.perf.config.ts
 *
 * Results go to perf-results/<label>.json.
 */
const STEPS = Number(process.env.STEPS || 150);
const LABEL = process.env.LABEL || "run";
const PORT = 9300 + Math.floor(Math.random() * 500);

let context: BrowserContext, ui: Page, probe: Page, server: http.Server, origin: string, extensionId: string;

/** A content-heavy page: long prose and many controls, like a search result or a mail list. */
function pageHtml(n: number) {
  const rows = Array.from({ length: 160 }, (_, i) =>
    `<li><a href="#r${i}">Result ${n}-${i}: ${"lorem ipsum dolor sit amet ".repeat(3)}</a> <button>Save ${i}</button></li>`).join("");
  const prose = `<p>${"The quick brown fox jumps over the lazy dog while the market reacts to news. ".repeat(220)}</p>`;
  // Each click changes the heading, as a real page reacts to clicks, so only page reads leave the
  // picture unchanged. STATIC=1 serves the page that ignores clicks, as measured up to 2.12.0.
  const reacts = process.env.STATIC ? "" : `<script>let clicks=0;addEventListener("click",()=>{document.querySelector("h1").textContent="Page ${n}, clicked "+(++clicks)+" times"})</script>`;
  return `<!doctype html><title>Page ${n}</title><body style="font:14px sans-serif;background:linear-gradient(#fff,#cde)"><h1>Page ${n}</h1>${prose}<ul>${rows}</ul>${reacts}</body>`;
}

let requestCount = 0;
let promptTokens = 0;
function step(n: number) {
  // Step 1 opens the page; later steps cycle read -> scroll -> click; the last answers.
  if (n === 1) return { name: "browser_navigate", args: { url: `${origin}/page/1`, newTab: true } };
  if (n >= STEPS) return null;
  const kind = n % 3;
  if (kind === 2) return { name: "browser_snapshot", args: {} };
  // Arguments browser_scroll refuses (it wants deltaY): kept as the 2.10.1 baseline was measured.
  if (kind === 0) return { name: "browser_scroll", args: { direction: n % 2 ? "up" : "down", amount: 600 } };
  return { name: "browser_click", args: { x: 40, y: 120 + (n % 7) * 20 } };
}

function sse(response: http.ServerResponse, n: number) {
  response.writeHead(200, { "content-type": "text/event-stream" });
  const send = (delta: any, finish?: string) =>
    response.write(`data: ${JSON.stringify({ id: `r${n}`, choices: [{ index: 0, delta, ...(finish ? { finish_reason: finish } : {}) }] })}\n\n`);
  // Reasoning streamed in many small chunks, as real reasoning models do.
  for (let i = 0; i < 24; i++) send({ reasoning_content: `Thinking about step ${n}, part ${i}: checking the page and planning the next action. ` });
  const action = step(n);
  if (action) {
    send({ content: `Step ${n}: ${action.name}.` });
    send({ tool_calls: [{ index: 0, id: `call_${n}`, type: "function", function: { name: action.name, arguments: JSON.stringify(action.args) } }] }, "tool_calls");
  } else send({ content: `Finished after ${n} steps. Here is the summary of everything I found.` }, "stop");
  response.write(`data: ${JSON.stringify({ id: `r${n}`, choices: [], usage: { prompt_tokens: promptTokens, completion_tokens: 400 } })}\n\n`);
  response.end("data: [DONE]\n\n");
}

async function cdpTargets() {
  return (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()) as any[];
}
/** Used JS heap of a target after a full GC, in MB, via a raw CDP connection. */
async function heapOf(match: (t: any) => boolean): Promise<number | null> {
  const target = (await cdpTargets()).find(match);
  if (!target?.webSocketDebuggerUrl) return null;
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  let id = 0;
  const send = (method: string, params = {}) => new Promise<any>((resolve) => {
    const my = ++id;
    const handler = (event: MessageEvent) => {
      const message = JSON.parse(String(event.data));
      if (message.id === my) { ws.removeEventListener("message", handler); resolve(message.result); }
    };
    ws.addEventListener("message", handler);
    ws.send(JSON.stringify({ id: my, method, params }));
  });
  try {
    await send("HeapProfiler.enable");
    await send("HeapProfiler.collectGarbage");
    const usage = await send("Runtime.getHeapUsage");
    return usage ? Math.round((usage.usedSize / 1048576) * 10) / 10 : null;
  } finally {
    ws.close();
  }
}
/** PROFILE=1: a CPU profile of a target for the whole task, saved as perf-results/<label>-<name>.cpuprofile. */
async function profile(match: (t: any) => boolean, name: string) {
  const target = (await cdpTargets()).find(match);
  if (!target?.webSocketDebuggerUrl) return async () => {};
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  let id = 0;
  const send = (method: string, params = {}) => new Promise<any>((resolve) => {
    const my = ++id;
    const handler = (event: MessageEvent) => {
      const message = JSON.parse(String(event.data));
      if (message.id === my) { ws.removeEventListener("message", handler); resolve(message.result); }
    };
    ws.addEventListener("message", handler);
    ws.send(JSON.stringify({ id: my, method, params }));
  });
  await send("Profiler.enable");
  await send("Profiler.setSamplingInterval", { interval: 250 });
  await send("Profiler.start");
  return async () => {
    const result = await send("Profiler.stop");
    fs.mkdirSync("perf-results", { recursive: true });
    fs.writeFileSync(`perf-results/${LABEL}-${name}.cpuprofile`, JSON.stringify(result.profile));
    ws.close();
  };
}
const workerHeap = () => heapOf((t) => t.type === "service_worker" && t.url.includes(extensionId));
const panelHeap = () => heapOf((t) => t.type === "page" && t.url.startsWith(`chrome-extension://${extensionId}/index.html`));

async function rpc(route: string, method = "GET", body?: unknown): Promise<any> {
  const result = await probe.evaluate(({ route, method, body }) => chrome.runtime.sendMessage({ type: "rove-api", path: route, method, body }), { route, method, body });
  if (!result.ok) throw new Error(result.error);
  return result.data;
}

test.beforeAll(async () => {
  const log = (m: string) => process.env.PERF_DEBUG && console.log(`[setup] ${m}`);
  server = http.createServer(async (request, response) => {
    if (request.url?.startsWith("/page/")) {
      response.setHeader("content-type", "text/html");
      response.end(pageHtml(Number(request.url.split("/")[2]) || 1));
      return;
    }
    response.setHeader("content-type", "application/json");
    if (request.url?.endsWith("/models")) {
      response.end(JSON.stringify({ data: [{ id: "perf:free", name: "Perf model", context_length: 131072, architecture: { input_modalities: ["text", "image"] }, pricing: { prompt: "0", completion: "0" }, supported_parameters: ["tools", "reasoning"] }] }));
      return;
    }
    if (request.url?.endsWith("/chat/completions")) {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk);
      const body = Buffer.concat(chunks).toString();
      requestBytes += body.length;
      // A provider-like prompt count: text at ~4 characters a token, ~1,500 tokens a picture.
      const pictures = body.match(/data:image\/[a-z]+;base64,[A-Za-z0-9+/=]+/g) || [];
      promptTokens = Math.round((body.length - pictures.join("").length) / 4) + pictures.length * 1500;
      sse(response, ++requestCount);
      return;
    }
    response.end("{}");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as any).port}`;
  // A copy of the built extension plus an empty probe page, so measurements survive the app page.
  const extension = path.resolve("test-results/perf-extension");
  fs.rmSync(extension, { recursive: true, force: true });
  // EXT=<folder> measures another build, such as an older release unpacked from git.
  fs.cpSync(path.resolve(process.env.EXT || "extension"), extension, { recursive: true });
  fs.writeFileSync(path.join(extension, "probe.html"), "<!doctype html><title>probe</title>");
  context = await chromium.launchPersistentContext("", {
    // DPR=1.5 measures a laptop at 150% display scaling, where screenshots have 2.25x the pixels.
    channel: "chromium", headless: true, viewport: { width: 1280, height: 900 },
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`, `--remote-debugging-port=${PORT}`, ...(process.env.DPR ? [`--force-device-scale-factor=${process.env.DPR}`] : [])],
  });
  log("browser up");
  const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker");
  extensionId = new URL(worker.url()).host;
  probe = await context.newPage();
  await probe.goto(`chrome-extension://${extensionId}/probe.html`);
  ui = await context.newPage();
  ui.on("crash", () => { crashes.push(Math.round((Date.now() - (startedAt || Date.now())) / 1000)); });
  await ui.goto(`chrome-extension://${extensionId}/index.html`);
  await expect(ui.getByRole("button", { name: "Settings", exact: true })).toBeVisible();
  log("panel up");
  await rpc("/api/settings", "PUT", { ...DEFAULT_SETTINGS, baseUrl: origin + "/v1", model: "perf:free", apiKey: "perf-key-xyz", maxSteps: 0, approvalMode: "never" });
});
test.afterAll(async () => { await context?.close(); await new Promise<void>((resolve) => server?.close(() => resolve())); });

let requestBytes = 0;
const crashes: number[] = [];
let startedAt = 0;

test(`long task of ${STEPS} steps`, async () => {
  test.setTimeout(30 * 60_000);
  // Count what crosses the panel <-> worker boundary.
  await ui.evaluate(() => {
    const w = window as any;
    w.__rx = 0;
    const connect = chrome.runtime.connect.bind(chrome.runtime);
    chrome.runtime.connect = ((info: any) => {
      const port = connect(info);
      port.onMessage.addListener((message: any) => {
        w.__rx += typeof message?.data === "string" ? message.data.length : JSON.stringify(message ?? null).length;
      });
      return port;
    }) as typeof chrome.runtime.connect;
  });
  const samples: { t: number; step: number; worker: number | null; panel: number | null }[] = [];
  const stops = process.env.PROFILE
    ? [
        await profile((t) => t.type === "service_worker" && t.url.includes(extensionId), "worker"),
        await profile((t) => t.type === "page" && t.url.startsWith(`chrome-extension://${extensionId}/index.html`), "panel"),
      ]
    : [];
  const started = (startedAt = Date.now());
  await ui.getByRole("textbox", { name: "Task prompt" }).fill("Research everything on these pages");
  await ui.getByRole("button", { name: "Run task", exact: true }).click();
  const runId: string = await expect.poll(async () => (await rpc("/api/state")).activeRunId, { timeout: 30000 }).not.toBeNull().then(async () => (await rpc("/api/state")).activeRunId);
  let nextSample = 0, lastProgress = Date.now(), lastCount = 0, stalled = false;
  for (;;) {
    if (requestCount !== lastCount) { lastCount = requestCount; lastProgress = Date.now(); }
    if (Date.now() - lastProgress > 120_000) { stalled = true; break; }
    const state = await rpc("/api/state").catch(() => null);
    if (!state) { await new Promise((r) => setTimeout(r, 1000)); continue; }
    const summary = state.runs.find((r: any) => r.id === runId);
    if (Date.now() >= nextSample) {
      samples.push({ t: Math.round((Date.now() - started) / 1000), step: requestCount, worker: await workerHeap(), panel: await panelHeap() });
      nextSample = Date.now() + 10_000;
    }
    if (process.env.PERF_DEBUG) console.log(`status=${summary.status} requests=${requestCount} t=${Math.round((Date.now() - started) / 1000)}s`);
    if (!["running", "awaiting_approval"].includes(summary.status)) break;
    await new Promise((r) => setTimeout(r, 1000));
  }
  const runSeconds = (Date.now() - started) / 1000;
  for (const stop of stops) await stop();
  const finalState = await rpc("/api/state");
  const status = finalState.runs.find((r: any) => r.id === runId).status;
  const endWorker = await workerHeap(), endPanel = await panelHeap();
  const transferred = crashes.length ? -1 : await ui.evaluate(() => (window as any).__rx as number);
  const storage = await probe.evaluate(async () => (await navigator.storage.estimate()).usage ?? 0);
  // What the journal holds, by event type (JSON characters) and pictures (bytes).
  const breakdown = await probe.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open("relay");
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    const all = (store: string) => new Promise<any[]>((resolve, reject) => {
      if (!db.objectStoreNames.contains(store)) return resolve([]);
      const request = db.transaction(store).objectStore(store).getAll();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const byType: Record<string, number> = {};
    for (const event of await all("events")) byType[event.type] = (byType[event.type] || 0) + JSON.stringify(event).length;
    const images = await all("images");
    // A picture is several rows; the first has the event's own id (up to 2.15.0: one row with a Blob).
    const pictures = images.filter((row) => Number.isInteger(row.eventId)), first = pictures[0];
    const parts = first && images.filter((row) => row.runId === first.runId && Math.floor(row.eventId) === first.eventId);
    const bitmap = first ? await createImageBitmap(first.blob || new Blob(parts!.map((row: any) => row.bytes), { type: first.mime })) : null;
    const mb = (n: number) => Math.round((n / 1048576) * 100) / 100;
    db.close();
    return {
      eventsMB: Object.fromEntries(Object.entries(byType).sort((a, b) => b[1] - a[1]).map(([k, v]) => [k, mb(v)])),
      imagesMB: mb(images.reduce((sum, row) => sum + (row.blob?.size || row.bytes?.length || 0), 0)),
      imageCount: pictures.length,
      imageSize: bitmap ? `${bitmap.width}x${bitmap.height}` : null,
    };
  }).catch((error) => ({ error: String(error) }));
  // Reopen: a fresh app page, then the finished task fetched as the app fetches it.
  await ui.close().catch(() => {});
  const reopenStart = Date.now();
  ui = await context.newPage();
  ui.on("crash", () => { crashes.push(-1); });
  await ui.goto(`chrome-extension://${extensionId}/index.html`);
  await expect(ui.getByRole("button", { name: "Settings", exact: true })).toBeVisible();
  const reopenMs = Date.now() - reopenStart;
  const fetchStart = Date.now();
  // The app's own transfer: the rove-rpc port, in chunks (single messages stop at 64 MiB).
  const record = await probe.evaluate(async (path) => {
    const t = performance.now();
    const port = chrome.runtime.connect({ name: "rove-rpc" });
    const text = await new Promise<string>((resolve, reject) => {
      const chunks: string[] = [];
      port.onMessage.addListener((m: any) => {
        if (m.type === "chunk") chunks.push(m.data);
        else if (m.type === "end") resolve(chunks.join(""));
        else reject(new Error(m.error));
      });
      port.postMessage({ type: "chunk", data: JSON.stringify({ path, method: "GET" }) });
      port.postMessage({ type: "end" });
    });
    port.disconnect();
    const value = JSON.parse(text);
    // Where a step's time goes: time between consecutive events, summed by the pair of types.
    const pairs: Record<string, number> = {};
    const events = value?.events ?? [];
    for (let i = 1; i < events.length; i++) {
      const named = (e: any) => (e.type === "tool_result" || e.type === "tool_call" ? `${e.type}(${e.data.name})` : e.type);
      const key = `${named(events[i - 1])} -> ${named(events[i])}`;
      pairs[key] = (pairs[key] || 0) + (Date.parse(events[i].time) - Date.parse(events[i - 1].time));
    }
    const top = Object.entries(pairs).sort((a, b) => b[1] - a[1]).slice(0, 18).map(([k, v]) => [k, Math.round(v)]);
    const compactions = events.filter((e: any) => e.type === "context_compacted").map((e: any) => ({ step: e.data.step, trigger: e.data.trigger, before: e.data.tokensBefore, after: e.data.tokensAfter }));
    return { ms: performance.now() - t, size: text.length, events: events.length, phases: Object.fromEntries(top), compactions };
  }, `/api/runs/${runId}${process.env.RUN_QUERY ?? ""}`);
  const result = {
    panelCrashes: crashes, stalled,
    label: LABEL, steps: STEPS, status, modelRequests: requestCount,
    runSeconds: Math.round(runSeconds * 10) / 10,
    msPerStep: Math.round((runSeconds * 1000) / requestCount),
    workerHeapPeakMB: Math.max(...samples.map((s) => s.worker ?? 0)),
    workerHeapEndMB: endWorker,
    panelHeapPeakMB: Math.max(...samples.map((s) => s.panel ?? 0)),
    panelHeapEndMB: endPanel,
    panelReceivedMB: Math.round((transferred / 1048576) * 10) / 10,
    storageMB: Math.round((storage / 1048576) * 10) / 10,
    breakdown,
    modelRequestMB: Math.round((requestBytes / 1048576) * 10) / 10,
    getRunMs: Math.round(record.ms), getRunMB: Math.round((record.size / 1048576) * 100) / 100, events: record.events, phasesMs: record.phases, compactions: record.compactions,
    reopenMs, fetchAfterReopenMs: Date.now() - fetchStart,
    samples,
  };
  fs.mkdirSync("perf-results", { recursive: true });
  fs.writeFileSync(`perf-results/${LABEL}.json`, JSON.stringify(result, null, 2));
  console.log(JSON.stringify({ ...result, samples: undefined }, null, 2));
  expect(status).toBe("completed");
});
