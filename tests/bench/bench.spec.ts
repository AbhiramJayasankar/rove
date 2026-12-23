import { test, expect, chromium, type BrowserContext, type Page } from "@playwright/test";
import path from "node:path";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { DEFAULT_SETTINGS } from "../../shared/defaults";
import { median } from "./compare.mjs";
import type { BenchTask } from "./kit";
import { costOf, costTable, summarize, total, traceOf, type Outcome } from "./measure";
import { startSite } from "./site";
import { TASKS } from "./tasks";

// Runs every task in tasks.ts through the real unpacked extension.
// - With ROVE_BENCH_BASE_URL and ROVE_BENCH_MODEL (and ROVE_BENCH_API_KEY if the endpoint needs one),
//   a real model does the tasks and the score is written to test-results/bench/.
// - Without them, a scripted "oracle" model follows each task's ideal route. That run must score
//   100%: it proves every task is solvable through Rove's tools and that every check is right.
// ROVE_BENCH_ROUNDS runs the whole suite several times, which is what compare.mjs needs to tell a
// difference from noise.
const real = !!process.env.ROVE_BENCH_BASE_URL;
const rounds = Math.max(1, Math.trunc(Number(process.env.ROVE_BENCH_ROUNDS)) || 1);
const only = process.env.ROVE_BENCH_TASKS?.split(",").map((id) => id.trim()).filter(Boolean);
const tasks = only?.length ? TASKS.filter((task) => only.includes(task.id)) : TASKS;

let context: BrowserContext, ui: Page, site: Awaited<ReturnType<typeof startSite>>, downloads = "";

async function rpc(route: string, method = "GET", body?: unknown): Promise<any> {
  const result = await ui.evaluate(({ route, method, body }) => chrome.runtime.sendMessage({ type: "rove-api", path: route, method, body }), { route, method, body });
  if (!result?.ok) throw new Error(result?.error || "No extension response");
  return result.data;
}

test.beforeAll(async () => {
  site = await startSite(TASKS);
  const extension = path.resolve(process.env.ROVE_BENCH_EXT || "extension"); // Another build, to compare with.
  context = await chromium.launchPersistentContext("", {
    channel: "chromium",
    headless: true,
    viewport: { width: 1280, height: 900 },
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`, "--site-per-process"],
  });
  // Without a listener Playwright dismisses every dialog itself, before Rove can answer it.
  context.on("dialog", () => {});
  const worker = context.serviceWorkers()[0] || (await context.waitForEvent("serviceworker"));
  ui = await context.newPage();
  await ui.goto(`chrome-extension://${new URL(worker.url()).host}/index.html?view=tab`);
  await expect.poll(async () => (await rpc("/api/health")).runtime).toBe("chrome-extension");
  // Playwright saves downloads under random names; the file-name task needs Chrome's own naming.
  mkdirSync("test-results/bench", { recursive: true });
  downloads = mkdtempSync(path.resolve("test-results/bench", "downloads-"));
  await (await context.newCDPSession(ui)).send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: downloads });
  await rpc("/api/settings", "PUT", {
    ...DEFAULT_SETTINGS,
    baseUrl: real ? process.env.ROVE_BENCH_BASE_URL : `${site.origin}/v1`,
    model: real ? process.env.ROVE_BENCH_MODEL : "oracle",
    apiKey: real ? process.env.ROVE_BENCH_API_KEY ?? "" : "oracle-unused-key",
  });
});
test.afterAll(async () => {
  await context?.close();
  await site?.close();
});

// A request the browser never sends leaves a run waiting with no response: a fault of the harness's
// Chromium, not the model's answer. After this long without any event the task is run again, and the
// result says how often that happened. A model that is merely slower than this is counted here too.
const STALL_MS = Number(process.env.ROVE_BENCH_STALL_MS) || 120_000;
const LIMIT_MS = real ? 360_000 : 60_000;
async function runTask(task: BenchTask): Promise<{ outcome: Outcome; events: any[]; createdAt: string }> {
  site.reset(task.id);
  const savedDir = path.join(downloads, "Rove");
  rmSync(savedDir, { recursive: true, force: true });
  const started = Date.now();
  const run = await rpc("/api/runs", "POST", { prompt: task.prompt(site.origin), tabId: null });
  let saved: any, stalled = false;
  for (;;) {
    saved = await rpc(`/api/runs/${run.id}`);
    if (!["running", "queued"].includes(saved.status) || Date.now() - started > LIMIT_MS) break;
    const last = saved.events?.at(-1);
    if (last?.type === "model_request" && Date.now() - Date.parse(last.time) > STALL_MS) {
      stalled = true;
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, real ? 500 : 100));
  }
  if (saved.status === "running" || saved.status.startsWith("awaiting")) await rpc(`/api/runs/${run.id}/stop`, "POST").catch(() => {});
  const events: any[] = saved.events ?? [];
  // ROVE_BENCH_STEPS=1: what each browser action took, for finding a slow one.
  if (process.env.ROVE_BENCH_STEPS) {
    const calls = new Map(events.filter((event: any) => event.type === "tool_call").map((event: any) => [event.data.callId, event]));
    for (const event of events.filter((item: any) => item.type === "tool_result")) {
      const call: any = calls.get(event.data.callId);
      if (call) console.log(`  ${task.id} ${String(Date.parse(event.time) - Date.parse(call.time)).padStart(5)} ms ${event.data.name} ${JSON.stringify(call.data.args).slice(0, 90)}${event.data.error ? ` ERROR ${event.data.error.slice(0, 160)}` : ""}`);
    }
  }
  const answer = String(events.findLast((event) => event.type === "assistant")?.data.content ?? "");
  // A form the last action submitted (after a dialog, say) may reach the site a moment after the
  // run ends, so the check gets up to 3 seconds to see it.
  const record = site.record(task.id);
  record.state.savedCalls = events
    .filter((event) => event.type === "tool_call" && event.data.name === "browser_save_file")
    .map((event) => ({ filename: event.data.args?.filename, content: event.data.args?.content }));
  const readSavedFiles = () => {
    if (!existsSync(savedDir)) return;
    record.state.savedFiles = readdirSync(savedDir)
      .filter((name) => !name.endsWith(".crdownload"))
      .map((name) => ({ name, content: readFileSync(path.join(savedDir, name), "utf8") }));
  };
  let passed = false;
  if (saved.status === "completed")
    for (const end = Date.now() + 3000; readSavedFiles(), !(passed = task.check(record, answer)) && Date.now() < end; )
      await new Promise((resolve) => setTimeout(resolve, 200));
  // A page left open goes on running, and one that never finishes loading keeps a connection busy.
  await ui.evaluate(async (match) => {
    const open = (await chrome.tabs.query({})).filter((tab) => (tab.url || tab.pendingUrl || "").includes(match));
    await chrome.tabs.remove(open.map((tab) => tab.id!));
  }, `/t/${task.id}/`).catch(() => {});
  const outcome: Outcome = {
    id: task.id,
    tests: task.tests,
    passed,
    status: stalled ? "stalled" : saved.status === "running" ? "out of time" : saved.status,
    ...costOf(events, run.createdAt),
    ...(site.sentChars(task.id) ? { sentChars: site.sentChars(task.id) } : {}),
    answer: answer.slice(0, 300),
    // For a failed task: each tool call's outcome, to see where it went wrong.
    ...(passed ? {} : { trace: events.filter((event) => event.type === "tool_result").map((event) => `${event.data.name}: ${event.data.error ?? JSON.stringify(event.data.result).slice(0, 200)}`).concat([`site recorded: ${JSON.stringify(site.record(task.id))}`]) }),
  };
  return { outcome, events, createdAt: run.createdAt };
}

test(`Rove benchmark (${real ? process.env.ROVE_BENCH_MODEL : "oracle route"})`, async () => {
  test.setTimeout(rounds * tasks.length * (real ? 900_000 : 90_000));
  const outcomes: Outcome[] = [];
  const date = new Date().toISOString(), model = String(real ? process.env.ROVE_BENCH_MODEL : "oracle");
  const stamp = `${model.replace(/[^\w.-]+/g, "_")}-${date.slice(0, 19).replace(/:/g, "-")}`;
  const file = `test-results/bench/${stamp}.json`;
  const saveTraces = process.env.ROVE_BENCH_TRACES === "1";
  const tracesDir = `test-results/bench/traces-${stamp}`;
  if (saveTraces) mkdirSync(tracesDir, { recursive: true });
  const score = () => `${outcomes.filter((outcome) => outcome.passed).length}/${outcomes.length}`;
  // Saved after every task, so a long run that is cut short keeps what it has.
  const save = () => writeFileSync(file, JSON.stringify({
    // 2: each number on its own, and requests with the answer check. Files without it are older.
    format: 2,
    model,
    endpoint: real ? new URL(process.env.ROVE_BENCH_BASE_URL!).host : "local oracle",
    ...(real ? {} : { estimated: true }),
    date,
    rove: process.env.npm_package_version,
    rounds,
    score: score(),
    totals: summarize(outcomes, total),
    medians: summarize(outcomes, median),
    outcomes,
  }, null, 2));
  for (let round = 1; round <= rounds; round++)
    for (const task of tasks) {
      let run = await runTask(task), stalls = 0;
      while (run.outcome.status === "stalled" && ++stalls < 3) run = await runTask(task);
      const outcome = { ...run.outcome, ...(rounds > 1 ? { round } : {}), ...(stalls ? { stalls } : {}) };
      outcomes.push(outcome);
      if (saveTraces) {
        const name = rounds > 1 ? `${task.id}-r${round}.json` : `${task.id}.json`;
        writeFileSync(
          path.join(tracesDir, name),
          JSON.stringify(
            traceOf(run.events, {
              id: task.id,
              ...(rounds > 1 ? { round } : {}),
              model,
              date,
              passed: outcome.passed,
              status: outcome.status,
              answer: outcome.answer,
              startedAt: run.createdAt,
            }),
            null,
            2,
          ),
        );
      }
      save();
    }
  console.log(`\nRove benchmark: ${score()} passed (${model})`);
  if (!real) console.log("Oracle route: token counts are estimates (4 characters a token), and model time is only this harness answering.");
  console.log(costTable(outcomes));
  for (const outcome of outcomes) {
    if (!outcome.passed) console.log(`FAIL  ${outcome.id} (${outcome.status}) ${outcome.answer.slice(0, 200)}`);
    for (const line of outcome.trace ?? []) console.log(`      ${outcome.id}: ${line}`);
  }
  console.log(`\nSaved to ${file}`);
  if (saveTraces) console.log(`Traces saved to ${tracesDir}`);
  if (!real)
    for (const task of tasks) {
      if (!task.knownProblem) continue;
      site.follow(task.id, task.knownProblem.route);
      const { outcome: { passed, trace } } = await runTask(task);
      console.log(`Known problem, ${task.id}: ${task.knownProblem.what} ${passed ? "It works now: make this the oracle route." : "Still there."}`);
      if (!passed) console.log(`      ${trace?.at(-1)}`);
    }
  if (!real) expect(outcomes.filter((outcome) => !outcome.passed).map((outcome) => outcome.id)).toEqual([]);
});
