import { describe, expect, it } from "vitest";
import { runReport, taskState } from "../report";
import type { RunRecord } from "../../shared/types";

const event = (id: number, time: string, type: string, data: Record<string, any>) => ({ id, time, type, data });

describe("run report for connected apps", () => {
  it("lists a page that a click opened", () => {
    const run = {
      id: "r", prompt: "p", status: "completed", createdAt: "2026-12-22T00:00:00.000Z", updatedAt: "2026-12-22T00:00:01.000Z",
      events: [event(1, "2026-12-22T00:00:01.000Z", "tool_result", { name: "browser_click", result: { clicked: true, tabId: 5, pageChange: { navigatedTo: "https://a.example/b" }, page: { tabId: 5, url: "https://a.example/b", title: "B", elements: [], text: "" } } })],
    } as RunRecord;
    expect(runReport(run).pages).toEqual([{ tabId: 5, url: "https://a.example/b", title: "B" }]);
  });
  it("adds up time, model, steps, tools, tokens, cost and pages from a run's events", () => {
    const run: RunRecord = {
      id: "r1", prompt: "Open two animals", status: "completed",
      createdAt: "2026-11-20T17:34:40.000Z", updatedAt: "2026-11-20T17:35:12.000Z",
      events: [
        event(1, "2026-11-20T17:34:40.000Z", "user_message", { content: "Open two animals" }),
        event(2, "2026-11-20T17:34:40.100Z", "run_configuration", { settings: { baseUrl: "https://tokenharbor.ai/v1", model: "mimo-v2.6-flash:free" } }),
        event(3, "2026-11-20T17:34:40.200Z", "model_metadata", { model: { id: "mimo", free: true } }),
        event(4, "2026-11-20T17:34:41.000Z", "model_request", {}),
        event(5, "2026-11-20T17:34:45.000Z", "model_response", { usage: { prompt_tokens: 3000, completion_tokens: 80, prompt_tokens_details: { cached_tokens: 1000 } } }),
        event(6, "2026-11-20T17:34:45.100Z", "tool_call", { name: "browser_navigate", args: {} }),
        event(7, "2026-11-20T17:34:47.000Z", "tool_result", { name: "browser_navigate", result: JSON.stringify({ tabId: 5, url: "https://en.wikipedia.org/wiki/Red_fox", title: "Red fox" }) }),
        event(8, "2026-11-20T17:34:47.100Z", "tool_call", { name: "browser_navigate", args: {} }),
        event(9, "2026-11-20T17:34:49.000Z", "tool_result", { name: "browser_navigate", result: null, error: "timed out" }),
        event(10, "2026-11-20T17:34:50.000Z", "model_request", {}),
        event(11, "2026-11-20T17:35:11.000Z", "model_response", { usage: { prompt_tokens: 3500, completion_tokens: 120 } }),
        event(12, "2026-11-20T17:35:12.000Z", "status", { status: "completed" }),
      ],
    };
    expect(runReport(run)).toEqual({
      startedAt: "2026-11-20T17:34:40.000Z",
      finishedAt: "2026-11-20T17:35:12.000Z",
      durationSeconds: 32,
      model: "mimo-v2.6-flash:free",
      provider: "tokenharbor.ai",
      steps: 2,
      modelRequests: 2,
      tools: { browser_navigate: 2 },
      failedToolCalls: 1,
      tokens: { input: 6500, output: 200, cached: 1000, reasoning: 0, complete: true },
      costUsd: 0,
      pages: [{ tabId: 5, url: "https://en.wikipedia.org/wiki/Red_fox", title: "Red fox" }],
    });
  });
  it("counts the answer check's request and says what it found", () => {
    const time = "2026-12-22T00:00:00.000Z";
    const run = (check: Record<string, any>): RunRecord => ({
      id: "r3", prompt: "Subscribe", status: "completed", createdAt: time, updatedAt: time,
      events: [
        event(1, time, "model_metadata", { model: { id: "m", pricing: { prompt: 0.000001, completion: 0.000002 } } }),
        event(2, time, "model_response", { usage: { prompt_tokens: 1000, completion_tokens: 100 } }),
        event(3, time, "answer_check", check),
        event(4, time, "status", { status: "completed" }),
      ],
    });
    const passed = runReport(run({ verdict: "pass", reason: "Fits.", usage: { prompt_tokens: 500, completion_tokens: 20 } }));
    expect(passed).toMatchObject({ modelRequests: 2, tokens: { input: 1500, output: 120, complete: true }, answerCheck: { verdict: "pass", reason: "Fits." } });
    expect(passed.costUsd).toBeCloseTo(0.00174);
    const errored = runReport(run({ verdict: "error", message: "HTTP 500" }));
    expect(errored).toMatchObject({ modelRequests: 1, tokens: { input: 1000, output: 100, complete: true }, answerCheck: { verdict: "error", reason: "HTTP 500" } });
  });
  it("leaves out what the run does not record", () => {
    const report = runReport({ id: "r2", prompt: "x", status: "running", createdAt: new Date(Date.now() - 5000).toISOString(), updatedAt: "", events: [] });
    expect(report.finishedAt).toBeUndefined();
    expect(report.model).toBeUndefined();
    expect(report.costUsd).toBeUndefined();
    expect(report.durationSeconds).toBeGreaterThanOrEqual(4.9);
    expect(report.tokens.complete).toBe(true);
  });
  it("ends the duration of a run nothing works on any more at its last event", () => {
    const run: RunRecord = { id: "r3", prompt: "x", status: "running", createdAt: "2026-12-06T20:32:47.000Z", updatedAt: "2026-12-07T05:15:00.000Z", events: [] };
    expect(runReport(run, false).durationSeconds).toBe(31333);
    expect(runReport(run, true).durationSeconds).toBeGreaterThan(31333);
  });
});

describe("task status for connected apps", () => {
  const now = Date.parse("2026-12-07T06:00:00.000Z");
  const run = (status: RunRecord["status"], updatedAt: string) => ({ status, updatedAt, createdAt: "2026-12-06T20:32:47.000Z" });

  it("calls a saved 'running' task interrupted when no loop works on it", () => {
    expect(taskState(run("running", "2026-12-07T05:15:00.000Z"), false, 420, now)).toEqual({
      status: "interrupted", stale: "interrupted", lastActivityAt: "2026-12-07T05:15:00.000Z", idleSeconds: 2700,
    });
    expect(taskState(run("awaiting_approval", "2026-12-07T05:59:00.000Z"), false, 420, now).status).toBe("interrupted");
  });
  it("calls a live task stalled only after the allowed silence", () => {
    expect(taskState(run("running", "2026-12-07T05:53:00.000Z"), true, 420, now)).toMatchObject({ status: "running", idleSeconds: 420 });
    expect(taskState(run("running", "2026-12-07T05:52:59.000Z"), true, 420, now)).toMatchObject({ status: "stalled", stale: "stalled", idleSeconds: 421 });
  });
  it("never calls a task waiting for the user stalled, and leaves finished tasks alone", () => {
    expect(taskState(run("awaiting_approval", "2026-12-07T04:00:00.000Z"), true, 420, now).status).toBe("awaiting_approval");
    expect(taskState(run("completed", "2026-12-07T04:00:00.000Z"), false, 420, now)).toMatchObject({ status: "completed", idleSeconds: 7200 });
  });
});
