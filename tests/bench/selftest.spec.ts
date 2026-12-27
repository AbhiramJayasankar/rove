import { test, expect } from "@playwright/test";
import { compare, main, report } from "./compare.mjs";
import type { Recorded } from "./kit";
import { final } from "./kit";
import { costOf, costTable, type Outcome } from "./measure";
import { TASKS } from "./tasks";
import { LONG_TASKS } from "./tasks-long";
import { mkdirSync, writeFileSync } from "node:fs";

// The benchmark's own parts, without a browser: checks that must say no, the numbers read from a run,
// and the comparison of two results.

const recorded = (from: Partial<Recorded> = {}): Recorded => ({ hits: from.hits ?? [], posts: from.posts ?? [], state: from.state ?? {} });

test("every task has its own id, a route from a page to an answer, and a check that a claim alone does not pass", () => {
  expect(new Set(TASKS.map((task) => task.id)).size).toBe(TASKS.length);
  expect(TASKS.length).toBeGreaterThanOrEqual(36);
  for (const task of TASKS) {
    expect(task.prompt("http://x"), task.id).toContain(`http://x/t/${task.id}/`);
    expect(task.oracle[0].tool, task.id).toBe("navigate");
    expect(task.oracle.at(-1)!.tool, task.id).toBe("answer");
    expect(task.check(recorded(), ""), task.id).toBeFalsy();
    expect(task.check(recorded({ hits: [""] }), "Done. Everything was completed as you asked."), task.id).toBeFalsy();
  }
});

test("near misses do not pass", () => {
  for (const task of TASKS)
    for (const wrong of task.wrong ?? []) expect(task.check(recorded(wrong), wrong.answer ?? "Done."), `${task.id}: ${wrong.what}`).toBeFalsy();
  // The first twelve tasks are kept as they were; every later one says what must not pass.
  expect(TASKS.slice(12).filter((task) => !task.wrong?.length).map((task) => task.id)).toEqual([]);
});

test("long tasks take 12 steps or more, and each sub-session route is started by the main route", () => {
  for (const task of LONG_TASKS) {
    const subs = Object.entries(task.subs ?? {});
    expect(task.oracle.length + subs.reduce((sum, [, route]) => sum + route.length, 0), task.id).toBeGreaterThanOrEqual(12);
    const started = task.oracle.flatMap((step) => (step.tool === "start_session" ? [step.prompt("http://x")] : []));
    expect(started.length, task.id).toBe(subs.length);
    for (const [phrase, route] of subs) {
      expect(task.prompt("http://x"), `${task.id}: ${phrase}`).not.toContain(phrase);
      expect(started.filter((prompt) => prompt.includes(phrase)), `${task.id}: ${phrase}`).toHaveLength(1);
      expect(started.find((prompt) => prompt.includes(phrase)), `${task.id}: ${phrase}`).toContain(`http://x/t/${task.id}/`);
      expect(route[0].tool, `${task.id}: ${phrase}`).toBe("navigate");
      expect(route.at(-1)!.tool, `${task.id}: ${phrase}`).toBe("answer");
    }
  }
  // The job meant for sub-sessions is longer than one session's default step limit.
  const split = LONG_TASKS.find((task) => task.subs)!;
  expect(Object.values(split.subs!).reduce((sum, route) => sum + route.length, 0)).toBeGreaterThan(40);
});

test("the last line decides when a task asks for one", () => {
  expect(final("River Field looks cheap at first.\n\n**Answer:** Hill Harvest")).toBe("Hill Harvest");
  expect(final("Answer: 96\nNo, that was January.\nAnswer: 118")).toBe("118");
  expect(final("Hill Harvest")).toBe("Hill Harvest");
});

const time = (ms: number) => new Date(Date.UTC(2026, 0, 1) + ms).toISOString();
const event = (ms: number, type: string, data: Record<string, any> = {}) => ({ time: time(ms), type, data });

test("requests, tokens and times come from the run's events", () => {
  const events = [
    event(0, "status"),
    event(100, "model_request"), event(1100, "model_response", { durationMs: 1000, usage: { prompt_tokens: 1000, completion_tokens: 20, prompt_tokens_details: { cached_tokens: 0 } } }),
    event(1100, "tool_call", { callId: "a", name: "browser_navigate" }), event(1600, "tool_result", { callId: "a" }), event(1900, "browser_observation", { callId: "a" }),
    event(1900, "model_request"), event(3900, "model_response", { durationMs: 2000, usage: { prompt_tokens: 1500, completion_tokens: 30, prompt_tokens_details: { cached_tokens: 900 } } }),
    // Not in the browser, so its time is not browser time.
    event(3900, "tool_call", { callId: "b", name: "update_plan" }), event(4400, "tool_result", { callId: "b" }),
    event(4400, "model_request"), event(4900, "model_response", { durationMs: 500, usage: { prompt_tokens: 1600, completion_tokens: 10, prompt_cache_hit_tokens: 1500 } }),
    event(5200, "answer_check", { verdict: "pass", durationMs: 300, usage: { prompt_tokens: 400, completion_tokens: 5 } }),
    event(5250, "status"),
  ];
  expect(costOf(events, time(-50))).toEqual({ requests: 4, toolCalls: 2, inputTokens: 4500, cachedTokens: 2400, outputTokens: 65, modelSeconds: 3.8, browserSeconds: 0.8, seconds: 5.3 });
});

test("numbers an endpoint does not report stay out, and unfinished waits count", () => {
  const silent = costOf([event(0, "model_request"), event(1000, "model_response", { durationMs: 1000 }), event(1000, "tool_call", { callId: "a", name: "browser_wait" }), event(3000, "status")]);
  expect(silent).toEqual({ requests: 1, toolCalls: 1, modelSeconds: 1, browserSeconds: 2, seconds: 3 });
  const stopped = costOf([event(0, "model_request"), event(500, "model_response", { durationMs: 500, usage: { prompt_tokens: 10, completion_tokens: 1 } }), event(600, "model_request"), event(4600, "status")]);
  expect(stopped).toMatchObject({ requests: 2, modelSeconds: 4.5, inputTokens: 10 });
  expect(stopped.cachedTokens).toBeUndefined();
  const partly = costOf([event(0, "model_response", { usage: { input_tokens: 10, output_tokens: 1, input_tokens_details: { cached_tokens: 4 } } }), event(1, "model_response")]);
  expect(partly).toMatchObject({ inputTokens: 10, cachedTokens: 4, uncounted: 1 });
});

test("the table ends with totals and medians", () => {
  const outcome = (id: string, requests: number, passed = true): Outcome => ({ id, tests: "", passed, status: "completed", answer: "", requests, toolCalls: 1, inputTokens: requests * 1000, modelSeconds: 1, browserSeconds: 0.5, seconds: 2 });
  const lines = costTable([outcome("one", 2), outcome("two", 3, false), outcome("three", 10)]).split("\n").map((line) => line.trim().split(/\s{2,}/));
  expect(lines[0]).toEqual(["requests", "calls", "input", "cached", "output", "model s", "browser s", "total s"]);
  expect(lines[2].slice(0, 2)).toEqual(["FAIL", "two"]);
  expect(lines[4]).toEqual(["Total", "15", "3", "15,000", "-", "-", "3.0", "1.5", "6.0"]);
  expect(lines[5]).toEqual(["Median", "3.0", "1.0", "3,000.0", "-", "-", "1.0", "0.5", "2.0"]);
});

/** Made-up runs: every task has its own size, and every run is a few percent off it. */
function runs(rounds: number, seed: number, scale: (id: number) => number = () => 1, ids = 40) {
  let state = seed;
  const next = () => (state = (state * 48271) % 2147483647) / 2147483647;
  return Array.from({ length: rounds * ids }, (_, i) => {
    const id = i % ids, value = (1000 + id * 300) * scale(id) * (0.95 + 0.1 * next());
    return { id: `task-${id}`, passed: true, requests: 5, toolCalls: 4, inputTokens: Math.round(value), outputTokens: 50, seconds: value / 200 };
  });
}
const taskRow = (result: any, id: number) => result.byTask[id].metrics.inputTokens;
const total = (result: any, key: string) => result.totals.find((row: any) => row.key === key);

test("two runs of one build differ by noise, and a build that costs 10% less stands out", () => {
  for (const rounds of [1, 3]) {
    const same = compare(runs(rounds, 11), runs(rounds, 12));
    expect(total(same, "inputTokens").verdict, `${rounds} rounds`).toBe("noise");
    expect(total(same, "requests").verdict).toBe("same");
    const better = compare(runs(rounds, 11), runs(rounds, 12, () => 0.9));
    expect(total(better, "inputTokens").verdict, `${rounds} rounds`).toBe("real");
    expect(better.medians.find((row: any) => row.key === "inputTokens")!.after).toBeLessThan(better.medians.find((row: any) => row.key === "inputTokens")!.before);
  }
  // How often chance alone looks like a difference: about 1 time in 20.
  const flukes = Array.from({ length: 60 }, (_, i) => total(compare(runs(2, 100 + i, undefined, 12), runs(2, 900 + i, undefined, 12), 500), "inputTokens").verdict).filter((verdict) => verdict === "real");
  expect(flukes.length).toBeLessThanOrEqual(8);
});

test("one task stands out only when several runs show its spread", () => {
  const slower = (id: number) => (id === 7 ? 1.5 : 1);
  const several = compare(runs(3, 21), runs(3, 22, slower));
  expect(taskRow(several, 7).verdict).toBe("real");
  expect(several.byTask.filter((task: any) => task.metrics.inputTokens.verdict === "real").length).toBeLessThanOrEqual(5);
  const single = compare(runs(1, 21), runs(1, 22, slower));
  expect(taskRow(single, 7).verdict).toBe("unknown");
  expect(report(single)).toContain("ROVE_BENCH_ROUNDS");
});

test("a slow session is not taken for a slow build", () => {
  // The same build on two days, the second 10% slower throughout.
  const day = (seed: number, session: string, pace = 1) => runs(2, seed).map((run) => ({ ...run, session, seconds: run.seconds * pace }));
  const once = compare(day(61, "a"), day(62, "b", 1.1));
  expect(total(once, "seconds").verdict).toBe("session");
  expect(total(once, "inputTokens").verdict).toBe("noise");
  expect(report(once)).toContain("higher, or another session");
  // With sessions of both builds on fast and slow days, the days are part of the noise...
  const mixed = compare([...day(61, "a"), ...day(63, "b", 1.1)], [...day(62, "c", 1.1), ...day(64, "d", 1.05)]);
  expect(total(mixed, "seconds").verdict).toBe("noise");
  // ...and a build that is much slower still stands out.
  const slow = compare([...day(61, "a"), ...day(63, "b", 1.1), ...day(65, "e", 1.05)], [...day(62, "c", 1.6), ...day(64, "d", 1.5), ...day(66, "f", 1.55)]);
  expect(total(slow, "seconds").verdict).toBe("real");
});

test("a difference too small to mean anything is not one", () => {
  const longer = runs(3, 71).map((run) => ({ ...run, outputTokens: 1000 }));
  expect(total(compare(longer, longer.map((run) => ({ ...run, outputTokens: 1002 }))), "outputTokens").verdict).toBe("noise");
  expect(total(compare(longer, longer.map((run) => ({ ...run, outputTokens: 1010 }))), "outputTokens").verdict).toBe("real");
});

test("passes are compared too, and tasks that only one side ran are left out", () => {
  const before = runs(3, 31, undefined, 10), after = runs(3, 32, undefined, 11).map((run) => ({ ...run, passed: Number(run.id.slice(5)) > 5 }));
  const result = compare(before, after);
  expect(result.onlyAfter).toEqual(["task-10"]);
  expect(result.passed).toMatchObject({ before: 10, after: 4, verdict: "real" });
  const slip = runs(3, 32, undefined, 10).map((run, i) => ({ ...run, passed: i !== 4 }));
  expect(compare(before, slip).passed.verdict).toBe("noise");
});

test("the script reads files, older ones too", () => {
  mkdirSync("test-results/bench", { recursive: true });
  const write = (name: string, value: unknown) => {
    const file = `test-results/bench/selftest-${name}.json`;
    writeFileSync(file, JSON.stringify(value));
    return file;
  };
  const about = { model: "m", endpoint: "e", date: "2026-12-22T10:00:00.000Z", score: "40/40" };
  const one = write("a", { ...about, format: 2, rove: "2.15.0", outcomes: runs(1, 41) }), two = write("b", { ...about, format: 2, rove: "2.15.0", outcomes: runs(1, 42) });
  const next = write("c", { ...about, format: 2, rove: "2.16.0", outcomes: runs(2, 43, () => 0.8) });
  const text = main([`${one},${two}`, next]);
  expect(text).toContain("Before: Rove 2.15.0, m (e)");
  expect(text).toMatch(/Input tokens .* -\d+\.\d% .*YES, lower/);
  expect(text).toContain("2/2 > 2/2");
  const old = write("old", { ...about, rove: "2.14.1", outcomes: runs(1, 44).map(({ id, passed, seconds, inputTokens }) => ({ id, passed, seconds, steps: 4, requests: 4, tokens: inputTokens })) });
  const mixed = main([old, next]);
  expect(mixed).toContain("older version of the benchmark");
  expect(mixed).toContain("Input + output tokens");
  expect(mixed).not.toContain("Model requests");
  expect(() => main([one])).toThrow("Usage");
});
