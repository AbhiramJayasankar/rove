import { bodyJson } from "./body";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AgentEngine } from "../agent";
import { checkRequest, evidenceOf, parseVerdict } from "../verify";
import { runSteps, scheduleGuide } from "../guide";
import { executeTool, getTools } from "../tools";
import { DEFAULT_SETTINGS } from "../../shared/defaults";
import type { BrowserTransport, RunEvent, RunRecord, Settings } from "../../shared/types";

afterEach(() => vi.unstubAllGlobals());
const journal = new Map<string, RunEvent[]>();
afterEach(() => journal.clear());
const eventsOf = (run: RunRecord) => journal.get(run.id) ?? [];
const call = (id: string, name: string, args: any) => ({ id, type: "function", function: { name, arguments: JSON.stringify(args) } });
const response = (content: string | null, tool_calls?: any[]) =>
  new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content, ...(tool_calls ? { tool_calls } : {}) } }] }));
async function until(predicate: () => boolean) {
  const end = Date.now() + 3000;
  while (!predicate()) {
    if (Date.now() > end) throw new Error("Timed out waiting for agent state");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}
function setup(overrides: Partial<Settings> = {}, execute = vi.fn().mockResolvedValue({ tabId: 7, clicked: true })) {
  const settings: Settings = { ...structuredClone(DEFAULT_SETTINGS), model: "test", contextWindow: 1048576, approvalMode: "never", vision: false, stream: false, ...overrides };
  const transport: BrowserTransport = { execute, status: () => ({ connected: true, tabs: [] }) };
  const engine = new AgentEngine({
    transport,
    getSettings: () => settings,
    getApiKey: () => "",
    emit: (runId, event) => {
      if (!journal.has(runId)) journal.set(runId, []);
      journal.get(runId)!.push(event);
    },
    save: () => {},
    resolveModel: async () => ({ id: "test", name: "Test model", contextWindow: 1048576, free: true, metadata: {}, source: "fixture", fetchedAt: new Date().toISOString() }),
  });
  return { engine, execute, settings };
}

describe("answer check", () => {
  it("reads verdicts strictly: only a reasoned fail sends the agent back", () => {
    expect(parseVerdict('{"verdict":"fail","reason":"The cart still shows 0 items."}')).toEqual({ verdict: "fail", reason: "The cart still shows 0 items." });
    expect(parseVerdict('Sure! ```json\n{"verdict": "PASS", "reason": "ok"}\n```').verdict).toBe("pass");
    expect(parseVerdict('{"verdict":"fail"}').verdict).toBe("unclear");
    expect(parseVerdict("I think it is fine").verdict).toBe("unclear");
    expect(parseVerdict([{ type: "text", text: '{"verdict":"pass","reason":""}' }]).verdict).toBe("pass");
  });
  it("collects the newest tool results within a budget, labelled with their calls", () => {
    const messages = [
      { role: "assistant", tool_calls: [call("a", "browser_click", { ref: "1" }), call("b", "browser_snapshot", {})] },
      { role: "tool", tool_call_id: "a", content: '{"clicked":true}' },
      { role: "tool", tool_call_id: "b", content: "x".repeat(5000) },
    ];
    const evidence = evidenceOf(messages);
    expect(evidence.indexOf("browser_click")).toBeLessThan(evidence.indexOf("browser_snapshot"));
    expect(evidence.length).toBeLessThan(2500);
    expect(checkRequest("Buy milk", "Done", evidence, "data:image/jpeg;base64,AA")[1].content[1].type).toBe("image_url");
  });
  it("sends a failed check back into the loop once, then accepts the next answer", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(response(null, [call("c", "browser_click", { ref: "1-1:2", tabId: 7 })]))
      .mockResolvedValueOnce(response("Added to cart."))
      .mockResolvedValueOnce(response('{"verdict":"fail","reason":"The click result does not show the cart changing."}'))
      .mockResolvedValueOnce(response("The item could not be added: the button did nothing."))
      .mockResolvedValueOnce(response("should not be used"));
    vi.stubGlobal("fetch", fetchMock);
    const ctx = setup();
    const run = ctx.engine.start("Add it to the cart.", 7);
    await until(() => !ctx.engine.activeRunId);
    expect(run.status).toBe("completed");
    expect(fetchMock).toHaveBeenCalledTimes(4);
    const check = await bodyJson(fetchMock.mock.calls[2][1].body);
    expect(check.tools).toBeUndefined();
    expect(check.messages[0].content).toContain("You check the work of a browser agent");
    expect(check.messages[1].content).toContain("Add it to the cart.");
    expect(check.messages[1].content).toContain("browser_click");
    const retry = await bodyJson(fetchMock.mock.calls[3][1].body);
    expect(retry.messages.at(-1).content).toContain("[Rove check]");
    expect(retry.messages.at(-1).content).toContain("does not show the cart changing");
    expect(eventsOf(run).filter((event) => event.type === "answer_check").map((event) => event.data.verdict)).toEqual(["fail"]);
    expect(eventsOf(run).findLast((event) => event.type === "assistant")?.data.content).toContain("could not be added");
  });
  it("skips the check when nothing was changed or the setting is off, and survives a failed check request", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(response(null, [call("s", "browser_snapshot", { tabId: 7 })])).mockResolvedValueOnce(response("It says hello.")));
    let ctx = setup({}, vi.fn().mockResolvedValue({ tabId: 7, text: "hello" }));
    let run = ctx.engine.start("Read it.", 7);
    await until(() => !ctx.engine.activeRunId);
    expect(eventsOf(run).some((event) => event.type === "answer_check")).toBe(false);

    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(response(null, [call("c", "browser_click", { ref: "1", tabId: 7 })])).mockResolvedValueOnce(response("Clicked.")));
    ctx = setup({ checkAnswers: false });
    run = ctx.engine.start("Click.", 7);
    await until(() => !ctx.engine.activeRunId);
    expect(eventsOf(run).some((event) => event.type === "answer_check")).toBe(false);

    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(response(null, [call("c", "browser_click", { ref: "1", tabId: 7 })])).mockResolvedValueOnce(response("Clicked.")).mockResolvedValueOnce(new Response("busy", { status: 503 })));
    ctx = setup();
    run = ctx.engine.start("Click.", 7);
    await until(() => !ctx.engine.activeRunId);
    expect(run.status).toBe("completed");
    expect(eventsOf(run).find((event) => event.type === "answer_check")?.data.verdict).toBe("error");
  });
});

describe("working plan", () => {
  it("keeps the plan in view of every later request and never reaches the browser", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(response(null, [call("p", "update_plan", { steps: [{ step: "Open the shop", status: "done" }, { step: "Find the price", status: "in_progress" }, { step: "Report", status: "pending" }] })]))
      .mockResolvedValueOnce(response(null, [call("s", "browser_snapshot", { tabId: 7 })]))
      .mockResolvedValueOnce(response("It costs 5."));
    vi.stubGlobal("fetch", fetchMock);
    const ctx = setup({}, vi.fn().mockResolvedValue({ tabId: 7, text: "Price 5" }));
    const run = ctx.engine.start("What does it cost?", 7);
    await until(() => !ctx.engine.activeRunId);
    expect(ctx.execute).not.toHaveBeenCalledWith("update_plan", expect.anything(), expect.anything());
    const first = await bodyJson(fetchMock.mock.calls[0][1].body);
    expect(first.messages[0].content).toContain("checklist with update_plan");
    expect(first.messages[0].content).not.toContain("Your current plan");
    for (const index of [1, 2]) {
      const { messages } = await bodyJson(fetchMock.mock.calls[index][1].body);
      // In the model's own call; the system message stays as it was, for the provider's prompt cache.
      expect(messages[0]).toEqual(first.messages[0]);
      expect(JSON.stringify(messages)).toContain("Find the price");
    }
    expect(eventsOf(run).find((event) => event.type === "plan")?.data.steps).toHaveLength(3);
    expect(eventsOf(run).find((event) => event.type === "tool_result" && event.data.name === "update_plan")?.data.result).toMatchObject({ saved: true, steps: 3, done: 1 });
  });
  it("is an agent tool, not a browser tool", async () => {
    expect(getTools(structuredClone(DEFAULT_SETTINGS)).some((tool) => tool.name === "update_plan")).toBe(true);
    await expect(
      executeTool("update_plan", { steps: [{ step: "x", status: "pending" }] }, structuredClone(DEFAULT_SETTINGS), { execute: vi.fn(), status: () => ({ connected: true, tabs: [] }) }, new AbortController().signal),
    ).rejects.toThrow("handled by the agent");
  });
});

describe("scheduled task guide", () => {
  const ev = (id: number, type: string, data: any): RunEvent => ({ id, time: "2026-12-19T00:00:00Z", type, data });
  const events: RunEvent[] = [
    ev(1, "tool_call", { callId: "n", name: "browser_navigate", args: { url: "https://shop.example/", newTab: true } }),
    ev(2, "tool_result", { callId: "n", name: "browser_navigate", result: { elements: [{ ref: "1-1:1", role: "textbox", name: "Search" }, { ref: "1-1:2", role: "button", name: "Go" }] } }),
    ev(3, "tool_call", { callId: "t", name: "browser_type", args: { ref: "1-1:1", text: "oat milk", tabId: 7 } }),
    ev(4, "tool_result", { callId: "t", name: "browser_type", result: { typed: true } }),
    ev(5, "tool_call", { callId: "c", name: "browser_click", args: { ref: "1-1:2", tabId: 7 } }),
    ev(6, "tool_result", { callId: "c", name: "browser_click", result: { clicked: true } }),
    ev(7, "tool_call", { callId: "c2", name: "browser_click", args: { ref: "1-1:2", tabId: 7 } }),
    ev(8, "tool_result", { callId: "c2", name: "browser_click", result: { clicked: true } }),
    ev(9, "tool_call", { callId: "s", name: "browser_snapshot", args: { tabId: 7 } }),
    ev(10, "tool_result", { callId: "s", name: "browser_snapshot", result: { elements: [] } }),
    ev(11, "tool_call", { callId: "bad", name: "browser_click", args: { ref: "9-9:9", tabId: 7 } }),
    ev(12, "tool_result", { callId: "bad", name: "browser_click", result: null, error: "stale" }),
    ev(13, "tool_call", { callId: "w", name: "browser_wait_for", args: { text: "Results", tabId: 7 } }),
    ev(14, "tool_result", { callId: "w", name: "browser_wait_for", result: { matched: true } }),
  ];
  it("names elements by role and label, skips reads and failures, and collapses repeats", () => {
    expect(runSteps(events)).toEqual([
      "Open https://shop.example/ in a new tab",
      'Type "oat milk" into the textbox "Search"',
      'Click the button "Go"',
      'Wait for "Results" to appear',
    ]);
  });
  it("frames the steps as a guide for the next run", () => {
    const guide = scheduleGuide(events, "2026-12-18T07:00:00.000Z")!;
    expect(guide).toContain("(2026-12-18)");
    expect(guide).toContain("not as a script");
    expect(guide).toContain('3. Click the button "Go"');
    expect(scheduleGuide([])).toBeUndefined();
  });
});
