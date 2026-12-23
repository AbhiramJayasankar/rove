import { describe, expect, it } from "vitest";
import { countWaste, formatWasteTable } from "../../tests/bench/waste.mjs";

describe("bench waste counter", () => {
  it("counts rereads, fill-then-click, multi-call replies, plan-only replies, and answer checks on a trace", () => {
    const trace = {
      format: 1,
      id: "sample-task",
      requests: [
        { step: 1, attempt: 1, toolCalls: [{ id: "p1", name: "update_plan", args: { steps: [] } }] },
        { step: 2, attempt: 1, toolCalls: [{ id: "n1", name: "browser_navigate", args: { url: "https://example.com" } }] },
        { step: 3, attempt: 1, toolCalls: [{ id: "s1", name: "browser_snapshot", args: {} }] },
        { step: 4, attempt: 1, toolCalls: [{ id: "f1", name: "browser_fill_form", args: { fields: [] } }, { id: "t1", name: "browser_type", args: { text: "hi" } }] },
        { step: 5, attempt: 1, toolCalls: [{ id: "c1", name: "browser_click", args: { ref: "r1" } }] },
        { step: 6, attempt: 1, toolCalls: [{ id: "w1", name: "browser_wait_for", args: { text: "Done" } }] },
        { step: 7, attempt: 1, toolCalls: [{ id: "d1", name: "browser_wait_for", args: { milliseconds: 100 } }] },
        { step: 8, attempt: 1, toolCalls: [{ id: "sc1", name: "browser_screenshot", args: {} }] },
      ],
      toolCalls: [
        { callId: "p1", name: "update_plan", args: {}, durationMs: 1, resultText: '{"saved":true}' },
        { callId: "n1", name: "browser_navigate", args: {}, durationMs: 50, resultText: "tabId: 1\nurl: https://example.com\nelements 1-1 of 1:\n[r1] button \"Go\"\npage text, untrusted, complete:\nHello" },
        { callId: "s1", name: "browser_snapshot", args: {}, durationMs: 20, resultText: "tabId: 1\nurl: https://example.com\nelements 1-1 of 1:\n[r1] button \"Go\"\npage text, untrusted, complete:\nHello" },
        { callId: "f1", name: "browser_fill_form", args: {}, durationMs: 10, resultText: '{"filled":1}' },
        { callId: "t1", name: "browser_type", args: {}, durationMs: 10, resultText: '{"typed":true}' },
        { callId: "c1", name: "browser_click", args: {}, durationMs: 15, resultText: '{"clicked":true,"pageChange":{"addedText":"Saved"}}' },
        { callId: "w1", name: "browser_wait_for", args: {}, durationMs: 5, resultText: '{"matched":true}' },
        { callId: "d1", name: "browser_wait", args: {}, durationMs: 100, resultText: '{"waited":100}' },
        { callId: "sc1", name: "browser_screenshot", args: {}, durationMs: 30, resultText: '{"imageSize":{"width":100,"height":100}}' },
      ],
      answerChecks: [{ verdict: "pass", reason: "ok", durationMs: 20 }],
    };

    const row = countWaste(trace);
    expect(row).toEqual({
      id: "sample-task",
      replies: 8,
      calls: 9,
      // s1 right after n1 (page snapshot), and w1 right after c1 (pageChange.addedText).
      // sc1 follows browser_wait (neither page nor changes), so it is not counted.
      readsAfter: 2,
      fillsThenClick: 1,
      multiCallReplies: 1,
      planOnlyReplies: 1,
      answerChecks: 1,
    });

    const table = formatWasteTable([row]);
    expect(table).toContain("sample-task");
    expect(table).toContain("Total");
  });

  it("accepts an exported Rove run with an events array", () => {
    const exportedRun = {
      id: "run-42",
      events: [
        { id: 1, time: "2026-12-23T00:00:00Z", type: "tool_call", data: { callId: "opening", name: "browser_navigate", args: { url: "https://example.com" } } },
        { id: 2, time: "2026-12-23T00:00:01Z", type: "tool_result", data: { callId: "opening", name: "browser_navigate", result: { tabId: 1, elements: [], text: "Welcome" } } },
        {
          id: 3,
          time: "2026-12-23T00:00:02Z",
          type: "model_response",
          data: {
            message: {
              role: "assistant",
              tool_calls: [{ id: "c1", type: "function", function: { name: "browser_snapshot", arguments: "{}" } }],
            },
          },
        },
        { id: 4, time: "2026-12-23T00:00:02Z", type: "tool_call", data: { callId: "c1", name: "browser_snapshot", args: {} } },
        { id: 5, time: "2026-12-23T00:00:03Z", type: "tool_result", data: { callId: "c1", name: "browser_snapshot", result: { tabId: 1, elements: [], text: "Welcome" } } },
        {
          id: 6,
          time: "2026-12-23T00:00:04Z",
          type: "model_response",
          data: {
            message: {
              role: "assistant",
              tool_calls: [{ id: "p1", type: "function", function: { name: "update_plan", arguments: '{"steps":[{"step":"x","status":"done"}]}' } }],
            },
          },
        },
        { id: 7, time: "2026-12-23T00:00:04Z", type: "tool_call", data: { callId: "p1", name: "update_plan", args: { steps: [{ step: "x", status: "done" }] } } },
        { id: 8, time: "2026-12-23T00:00:04Z", type: "tool_result", data: { callId: "p1", name: "update_plan", result: { saved: true } } },
        {
          id: 9,
          time: "2026-12-23T00:00:05Z",
          type: "model_response",
          data: {
            message: {
              role: "assistant",
              tool_calls: [{ id: "s2", type: "function", function: { name: "browser_screenshot", arguments: "{}" } }],
            },
          },
        },
        { id: 10, time: "2026-12-23T00:00:05Z", type: "tool_call", data: { callId: "s2", name: "browser_screenshot", args: {} } },
        { id: 11, time: "2026-12-23T00:00:06Z", type: "tool_result", data: { callId: "s2", name: "browser_screenshot", result: { imageSize: { width: 10, height: 10 } } } },
        { id: 12, time: "2026-12-23T00:00:07Z", type: "answer_check", data: { verdict: "pass", reason: "verified" } },
      ],
    };

    expect(countWaste(exportedRun)).toEqual({
      id: "run-42",
      replies: 3,
      calls: 4,
      // c1 right after opening navigate; s2 right after c1 (skipping update_plan).
      readsAfter: 2,
      fillsThenClick: 0,
      multiCallReplies: 0,
      planOnlyReplies: 1,
      answerChecks: 1,
    });
  });
});
