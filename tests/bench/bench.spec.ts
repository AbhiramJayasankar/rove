import { test, expect, chromium, type BrowserContext, type Page } from "@playwright/test";
import http from "node:http";
import path from "node:path";
import { mkdirSync, writeFileSync } from "node:fs";
import { DEFAULT_SETTINGS } from "../../shared/defaults";
import { readResult } from "../snapshot-text";
import { TASKS, type BenchTask, type Recorded, type Step } from "./tasks";

// Runs every task in tasks.ts through the real unpacked extension.
// - With ROVE_BENCH_BASE_URL and ROVE_BENCH_MODEL (and ROVE_BENCH_API_KEY if the endpoint needs one),
//   a real model does the tasks and the score is written to test-results/bench/.
// - Without them, a scripted "oracle" model follows each task's ideal route. That run must score
//   100%: it proves every task is solvable through Rove's tools and that every check is right.
const real = !!process.env.ROVE_BENCH_BASE_URL;
const only = process.env.ROVE_BENCH_TASKS?.split(",").map((id) => id.trim()).filter(Boolean);
const tasks = only?.length ? TASKS.filter((task) => only.includes(task.id)) : TASKS;

let context: BrowserContext, ui: Page, server: http.Server;
let origin = "", cross = "";
const recorded = new Map<string, Recorded>();
const record = (id: string) => {
  if (!recorded.has(id)) recorded.set(id, { hits: [], posts: [] });
  return recorded.get(id)!;
};

async function rpc(route: string, method = "GET", body?: unknown): Promise<any> {
  const result = await ui.evaluate(({ route, method, body }) => chrome.runtime.sendMessage({ type: "rove-api", path: route, method, body }), { route, method, body });
  if (!result?.ok) throw new Error(result?.error || "No extension response");
  return result.data;
}

// ---- The oracle: one scripted tool call per request, following the task's route ----
const cursors = new Map<string, number>();
// Characters the oracle route's requests held, per task: the same steps, so builds compare exactly.
const sentChars = new Map<string, number>();
const call = (name: string, args: Record<string, unknown>) => ({
  role: "assistant",
  content: null,
  tool_calls: [{ id: `o${Math.random().toString(36).slice(2, 10)}`, type: "function", function: { name, arguments: JSON.stringify(args) } }],
});
function toolResults(messages: any[]): any[] {
  return messages
    .filter((message) => message.role === "tool")
    .map((message) => {
      try {
        return readResult(message.content);
      } catch {
        return {};
      }
    });
}
function findRef(messages: any[], name: string, frame?: string) {
  for (const result of toolResults(messages).reverse()) {
    if (!Array.isArray(result.elements) || (frame && result.frameId !== frame)) continue;
    const element = result.elements.find((el: any) => el.name === name) ?? result.elements.find((el: any) => String(el.name).startsWith(name));
    if (element) return element.ref;
  }
  throw new Error(`Oracle could not find "${name}"`);
}
function oracle(body: any): any {
  if (!body.tools?.length) return { role: "assistant", content: '{"verdict":"pass","reason":"The oracle followed the ideal route."}' };
  const messages: any[] = body.messages;
  const user = messages.find((message) => message.role === "user")?.content ?? "";
  const task = TASKS.find((item) => String(user).includes(`/t/${item.id}/`));
  if (!task) return { role: "assistant", content: "No task found." };
  const results = toolResults(messages);
  const tabId = results.find((result) => typeof result.tabId === "number")?.tabId;
  const frames = results.findLast((result) => Array.isArray(result.frames))?.frames ?? [];
  const index = cursors.get(task.id) ?? 0;
  const step: Step | undefined = task.oracle[index];
  if (!step) return { role: "assistant", content: "Done." };
  const advance = () => cursors.set(task.id, index + 1);
  switch (step.tool) {
    case "navigate":
      advance();
      return call("browser_navigate", { url: `${origin}/t/${task.id}/${step.path}`, ...(tabId ? { tabId } : { newTab: true }) });
    case "snapshot":
      advance();
      return call("browser_snapshot", { tabId });
    case "click": {
      const frameId = step.frame ? frames.find((frame: any) => frame.parentId)?.id : undefined;
      if (frameId && results.at(-1)?.frameId !== frameId) return call("browser_snapshot", { tabId, frameId });
      advance();
      return call("browser_click", { tabId, ref: findRef(messages, step.name, frameId), ...(frameId ? { frameId } : {}) });
    }
    case "type":
      advance();
      return call("browser_type", { tabId, ref: findRef(messages, step.name), text: step.text });
    case "fill":
      advance();
      return call("browser_fill_form", { tabId, fields: step.fields.map(([name, value]) => ({ ref: findRef(messages, name), value })) });
    case "key":
      advance();
      return call("browser_press_key", { tabId, key: step.key });
    case "wait_for":
      advance();
      return call("browser_wait_for", { tabId, text: step.text, timeout: 10000 });
    case "dialog":
      advance();
      return call("browser_dialog", { tabId, accept: step.accept });
    case "webmcp":
      advance();
      return call("browser_webmcp_call", { tabId, name: step.name, input: step.input });
    case "answer":
      advance();
      return { role: "assistant", content: step.text };
  }
}

// ---- Server: the task sites, and the oracle model when no real endpoint is set ----
test.beforeAll(async () => {
  server = http.createServer(async (request, response) => {
    const url = new URL(request.url ?? "/", "http://x");
    const match = url.pathname.match(/^\/t\/([^/]+)\/?(.*)$/);
    if (match) {
      const [, id, rest] = match;
      const task = TASKS.find((item) => item.id === id);
      if (!task) return response.writeHead(404).end();
      if (rest === "submit" && request.method === "POST") {
        let raw = "";
        for await (const chunk of request) raw += chunk;
        record(id).posts.push(Object.fromEntries(new URLSearchParams(raw)));
        response.setHeader("content-type", "text/html; charset=utf-8");
        return response.end("<!doctype html><title>Done</title><h1>Thank you, that went through.</h1>");
      }
      record(id).hits.push(rest);
      const page = task.pages(origin, cross)[rest];
      if (page === undefined) return response.writeHead(404).end();
      response.setHeader("content-type", "text/html; charset=utf-8");
      return response.end(page);
    }
    response.setHeader("content-type", "application/json");
    if (url.pathname.endsWith("/models"))
      return response.end(JSON.stringify({ data: [{ id: "oracle", context_length: 131072, supported_parameters: ["tools"] }] }));
    if (url.pathname.endsWith("/chat/completions")) {
      let raw = "";
      for await (const chunk of request) raw += chunk;
      const sentFor = /\/t\/([\w-]+)\//.exec(raw)?.[1] ?? "";
      sentChars.set(sentFor, (sentChars.get(sentFor) ?? 0) + raw.length);
      const message = oracle(JSON.parse(raw));
      return response.end(JSON.stringify({ choices: [{ message, finish_reason: message.tool_calls ? "tool_calls" : "stop" }], usage: { prompt_tokens: 1000, completion_tokens: 20 } }));
    }
    response.end("{}");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  origin = `http://127.0.0.1:${port}`;
  cross = `http://localhost:${port}`;
  const extension = path.resolve("extension");
  context = await chromium.launchPersistentContext("", {
    channel: "chromium",
    headless: true,
    viewport: { width: 1280, height: 900 },
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`, "--site-per-process"],
  });
  const worker = context.serviceWorkers()[0] || (await context.waitForEvent("serviceworker"));
  ui = await context.newPage();
  await ui.goto(`chrome-extension://${new URL(worker.url()).host}/index.html?view=tab`);
  await expect.poll(async () => (await rpc("/api/health")).runtime).toBe("chrome-extension");
  await rpc("/api/settings", "PUT", {
    ...DEFAULT_SETTINGS,
    baseUrl: real ? process.env.ROVE_BENCH_BASE_URL : `${origin}/v1`,
    model: real ? process.env.ROVE_BENCH_MODEL : "oracle",
    apiKey: real ? process.env.ROVE_BENCH_API_KEY ?? "" : "oracle-unused-key",
    ...(real ? {} : { vision: false }),
  });
});
test.afterAll(async () => {
  await context?.close();
  await new Promise<void>((resolve) => server?.close(() => resolve()));
});

// A request the browser never sends leaves a run waiting with no response: a fault of the harness's
// Chromium, not the model's answer. After this long without any event the task is run again, and the
// result says how often that happened. A model that is merely slower than this is counted here too.
const STALL_MS = Number(process.env.ROVE_BENCH_STALL_MS) || 120_000;
type Outcome = { id: string; tests: string; passed: boolean; status: string; steps: number; requests: number; seconds: number; tokens?: number; sentChars?: number; answer: string; trace?: string[]; stalls?: number };
async function runTask(task: BenchTask): Promise<Outcome> {
  const started = Date.now();
  const run = await rpc("/api/runs", "POST", { prompt: task.prompt(origin), tabId: null });
  const limit = real ? 240_000 : 60_000;
  let saved: any, stalled = false;
  for (;;) {
    saved = await rpc(`/api/runs/${run.id}`);
    if (!["running", "queued"].includes(saved.status) || Date.now() - started > limit) break;
    if (saved.status.startsWith("awaiting")) break;
    const last = saved.events?.at(-1);
    if (last?.type === "model_request" && Date.now() - Date.parse(last.time) > STALL_MS) {
      stalled = true;
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  if (saved.status === "running" || saved.status.startsWith("awaiting")) await rpc(`/api/runs/${run.id}/stop`, "POST").catch(() => {});
  const events: any[] = saved.events ?? [];
  const answer = String(events.findLast((event) => event.type === "assistant")?.data.content ?? "");
  const tokens = events
    .filter((event) => event.type === "model_response" || event.type === "answer_check")
    .reduce((sum, event) => sum + (Number(event.data.usage?.prompt_tokens) || 0) + (Number(event.data.usage?.completion_tokens) || 0), 0);
  // A form the last action submitted (after a dialog, say) may reach the site a moment after the
  // run ends, so the check gets up to 3 seconds to see it.
  let passed = false;
  if (saved.status === "completed")
    for (const end = Date.now() + 3000; !(passed = task.check(record(task.id), answer)) && Date.now() < end; )
      await new Promise((resolve) => setTimeout(resolve, 200));
  return {
    id: task.id,
    tests: task.tests,
    passed,
    status: stalled ? "stalled" : saved.status,
    steps: events.filter((event) => event.type === "tool_call").length,
    requests: events.filter((event) => event.type === "model_response").length,
    seconds: Math.round((Date.now() - started) / 100) / 10,
    ...(tokens ? { tokens } : {}),
    ...(sentChars.has(task.id) ? { sentChars: sentChars.get(task.id) } : {}),
    answer: answer.slice(0, 300),
    // For a failed task: each tool call's outcome, to see where it went wrong.
    ...(passed ? {} : { trace: events.filter((event) => event.type === "tool_result").map((event) => `${event.data.name}: ${event.data.error ?? JSON.stringify(event.data.result).slice(0, 200)}`).concat([`site recorded: ${JSON.stringify(record(task.id))}`]) }),
  };
}

test(`Rove benchmark (${real ? process.env.ROVE_BENCH_MODEL : "oracle route"})`, async () => {
  test.setTimeout(real ? tasks.length * 600_000 : tasks.length * 90_000);
  const outcomes: Outcome[] = [];
  for (const task of tasks) {
    let outcome = await runTask(task), stalls = 0;
    while (outcome.status === "stalled" && ++stalls < 3) {
      recorded.delete(task.id);
      cursors.delete(task.id);
      sentChars.delete(task.id);
      outcome = await runTask(task);
    }
    outcomes.push(stalls ? { ...outcome, stalls } : outcome);
  }
  const passed = outcomes.filter((outcome) => outcome.passed).length;
  const summary = {
    model: real ? process.env.ROVE_BENCH_MODEL : "oracle",
    endpoint: real ? new URL(process.env.ROVE_BENCH_BASE_URL!).host : "local oracle",
    date: new Date().toISOString(),
    rove: process.env.npm_package_version,
    score: `${passed}/${outcomes.length}`,
    outcomes,
  };
  console.log(`\nRove benchmark: ${summary.score} passed (${summary.model})`);
  for (const outcome of outcomes)
    console.log(`${outcome.passed ? "PASS" : "FAIL"}  ${outcome.id.padEnd(20)} ${String(outcome.steps).padStart(3)} steps ${String(outcome.seconds).padStart(6)} s  ${outcome.stalls ? `[rerun after ${outcome.stalls} stalled request${outcome.stalls > 1 ? "s" : ""}] ` : ""}${outcome.passed ? "" : `(${outcome.status}) ${outcome.answer.slice(0, 80)}`}`);
  for (const outcome of outcomes) for (const line of outcome.trace ?? []) console.log(`      ${outcome.id}: ${line}`);
  mkdirSync("test-results/bench", { recursive: true });
  writeFileSync(`test-results/bench/${String(summary.model).replace(/[^\w.-]+/g, "_")}-${summary.date.slice(0, 10)}.json`, JSON.stringify(summary, null, 2));
  if (!real) expect(outcomes.filter((outcome) => !outcome.passed).map((outcome) => outcome.id)).toEqual([]);
});
