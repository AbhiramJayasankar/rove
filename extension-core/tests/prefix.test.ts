import { afterEach, describe, expect, it, vi } from "vitest";
import { AgentEngine } from "../agent";
import { DEFAULT_SETTINGS } from "../../shared/defaults";
import type { RunEvent, RunRecord, Settings } from "../../shared/types";
import { bodyJson, isSummaryRequest } from "./body";

// A provider reads a request from its cache only as far as it is, byte for byte, what it was sent before. So nothing
// Rove has sent may change, or move, until a chat is compacted or its pictures pass a limit.
afterEach(() => vi.unstubAllGlobals());

type Reply = { content?: string | null; tool_calls?: any[] };
const act = (id: string, name: string, args: any = {}): Reply => ({ content: null, tool_calls: [{ id, type: "function", function: { name, arguments: JSON.stringify(args) } }] });
type Request = { url: string; text: string; body: any };

function setup(answer: (request: Request, all: Request[]) => Reply | Response | Promise<Reply | Response>, overrides: Partial<Settings> = {}, options: Record<string, unknown> = {}, pictureSize = 1000) {
  const requests: Request[] = [], journal: RunEvent[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: any) => {
    init.signal?.throwIfAborted();
    const body = await bodyJson(init.body);
    const request = { url, body, text: JSON.stringify(body.tools) + JSON.stringify(body.messages).slice(0, -1) };
    requests.push(request);
    const message = await answer(request, requests);
    if (message instanceof Response) return message;
    const tokens = Math.round(JSON.stringify(body.messages, (key, value) => (key === "url" ? "" : value)).length / 4);
    return new Response(JSON.stringify({ choices: [{ message: { role: "assistant", ...message } }], usage: { prompt_tokens: tokens, completion_tokens: 20 } }));
  }));
  const settings: Settings = { ...structuredClone(DEFAULT_SETTINGS), baseUrl: "https://models.example/v1", model: "test", approvalMode: "never", checkAnswers: false, contextWindow: 1048576, ...overrides };
  let shots = 0, pages = 0;
  const execute = vi.fn(async (name: string): Promise<any> => {
    if (name === "browser_screenshot") return { tabId: 7, url: "https://example.test/", imageSize: { width: 1280, height: 900 }, captureBounds: { width: 1280, height: 900 }, dataUrl: `data:image/png;base64,${String(++shots).padStart(6, "0")}${"A".repeat(pictureSize)}` };
    if (name === "browser_scroll") return { scrolled: true, tabId: 7 };
    if (name === "browser_click") return { clicked: true, tabId: 7, pageChange: { note: "No change" } };
    pages++;
    return { tabId: 7, url: `https://example.test/${pages >> 1}`, title: "Page", elements: Array.from({ length: 30 }, (_, i) => ({ ref: `p${pages}:${i + 1}`, role: "link", name: `Department ${i + 1}` })), text: `Text of page ${pages}. `.repeat(250) };
  });
  const engine = new AgentEngine({
    transport: { execute, status: () => ({ connected: true, tabs: [{ id: 7, url: "https://example.test/", title: "Page" }] }) } as any,
    getSettings: () => settings,
    getApiKey: () => "",
    emit: (_id, event) => journal.push(event),
    save: () => {},
    resolveModel: async () => ({ id: "test", name: "Test", contextWindow: settings.contextWindow, free: true, metadata: {}, source: "fixture", fetchedAt: "" }),
    ...options,
  });
  const done = async () => {
    for (const end = Date.now() + 8000; engine.activeRunId; await new Promise((resolve) => setTimeout(resolve, 5))) if (Date.now() > end) throw new Error("Timed out");
  };
  return { engine, requests, journal, execute, done, record: (run: RunRecord): RunRecord => ({ ...run, events: [...journal] }) };
}
/** Which requests do not start with the whole of the one before. */
const broken = (requests: Request[]) => requests.flatMap((request, i) => (i && !request.text.startsWith(requests[i - 1].text) ? [i] : []));

const STEPS = ["browser_snapshot", "browser_scroll", "browser_snapshot", "browser_scroll", "browser_click", "browser_snapshot", "browser_screenshot"];

describe("what was sent stays as it was", () => {
  it("through pictures, repeated pages, a changing plan, tools that come and go, messages and follow-ups", async () => {
    let step = 0;
    const family = { hasFound: false, hasChildren: false, hasSubs: false };
    let runId = "";
    const ctx = setup(() => {
      step++;
      if (step === 9) family.hasSubs = family.hasChildren = true;
      if (step === 14) family.hasSubs = family.hasChildren = false;
      if (step === 20) ctx.engine.send(runId, "Also note the prices.");
      if (step % 10 === 3) return act(`s${step}`, "update_plan", { steps: [{ step: "Read", status: step > 9 ? "done" : "in_progress" }, { step: `Report ${step}`, status: "pending" }] });
      if (step === 40 || step === 55 || step === 70) return { content: `Answer ${step}.` };
      return act(`s${step}`, STEPS[step % STEPS.length], step % 7 === 4 ? { ref: "p1:1" } : {});
    }, { maxSteps: 0 }, { familyState: () => ({ ...family }) });
    const run = ctx.engine.start("Look around the shop.", 7);
    runId = run.id;
    await ctx.done();
    ctx.engine.continue(ctx.record(run), "And the other half?", 7);
    await ctx.done();
    expect(run.status).toBe("completed");
    expect(ctx.requests.length).toBeGreaterThan(50);
    // Far more than the four that used to stay.
    expect(ctx.requests.at(-1)!.text.match(/data:image/g)!.length).toBeGreaterThan(20);
    // Only once: when the tools for other sessions were first given. They stay when those sessions are gone.
    expect(broken(ctx.requests)).toEqual([9]);
    expect(ctx.requests.at(-1)!.body.tools.map((tool: any) => tool.function.name)).toContain("wait_for_sessions");
    expect(ctx.journal.some((event) => event.type === "context_compacted")).toBe(false);
  });

  it("asks for the summary at the end of the chat as it was sent, and then grows from the summary", async () => {
    let step = 0;
    const ctx = setup((request) => {
      if (isSummaryRequest(request.body)) return { content: "## Progress\nRead the pages so far." };
      return ++step < 120 ? act(`s${step}`, step === 2 ? "update_plan" : STEPS[step % STEPS.length], step === 2 ? { steps: [{ step: "Read every page", status: "in_progress" }] } : {}) : { content: "Done." };
      // A model on this computer: the summary is not prepared in advance.
    }, { baseUrl: "http://127.0.0.1:8080/v1", contextWindow: 40000, maxSteps: 0 });
    const run = ctx.engine.start("Read every page.", 7);
    await ctx.done();
    expect(run.status).toBe("completed");
    const summaries = ctx.requests.flatMap((request, i) => (isSummaryRequest(request.body) ? [i] : []));
    expect(summaries.length).toBeGreaterThan(1);
    expect(ctx.journal.filter((event) => event.type === "context_compacted")).toHaveLength(summaries.length);
    expect(ctx.journal.some((event) => event.type === "compaction_failed" || event.type === "context_recovery")).toBe(false);
    expect(ctx.journal.some((event) => event.type === "context_usage" && event.data.droppedMessages)).toBe(false);
    // The only break is the first request after each summary.
    expect(broken(ctx.requests)).toEqual(summaries.map((at) => at + 1));
    const after = ctx.requests[summaries[0] + 1].body.messages;
    expect(after[0]).toEqual(ctx.requests[0].body.messages[0]);
    expect(after[1]).toEqual(ctx.requests[0].body.messages[1]);
    expect(after[2].content).toContain("Read the pages so far.");
    // The newest steps are still there, and the plan, whose call is now summarized, is at the end.
    expect(after.filter((message: any) => message.role === "tool").length).toBeGreaterThan(1);
    expect(after.at(-1).content).toContain("[>] Read every page");
  });

  it("prepares the summary while the task goes on, for a service", async () => {
    let step = 0, release!: () => void;
    const written = new Promise<void>((resolve) => (release = resolve));
    const during: number[] = [];
    const ctx = setup(async (request) => {
      if (isSummaryRequest(request.body)) {
        if (!during.length) during.push(step);
        await written;
        return { content: "## Progress\nRead the first pages." };
      }
      step++;
      if (during.length && step >= during[0] + 3) release();
      return step < 45 ? act(`s${step}`, STEPS[step % STEPS.length]) : { content: "Done." };
    }, { contextWindow: 40000, maxSteps: 0 });
    const run = ctx.engine.start("Read every page.", 7);
    await ctx.done();
    expect(run.status).toBe("completed");
    const first = ctx.journal.find((event) => event.type === "context_compacted")!;
    expect(first.data).toMatchObject({ prepared: true, summary: "## Progress\nRead the first pages." });
    const steps = ctx.requests.filter((request) => !isSummaryRequest(request.body));
    const breaks = broken(steps).length;
    expect(breaks).toBe(ctx.journal.filter((event) => event.type === "context_compacted").length);
    // It was asked for with the request that had just been answered, word for word.
    const at = ctx.requests.findIndex((request) => isSummaryRequest(request.body));
    expect(ctx.requests.slice(0, at).some((request) => ctx.requests[at].text.startsWith(request.text) && ctx.requests[at].body.messages.length === request.body.messages.length + 1)).toBe(true);
    // And the task had gone on meanwhile: what came after it is still there in full.
    expect(steps[during[0]].text.length).toBeGreaterThan(steps[during[0] - 1].text.length);
  });

  it("takes out a batch of old pictures when a service refuses the size, then grows again", async () => {
    let step = 0, refused = 0;
    const limit = 2_000_000;
    const ctx = setup((request) => {
      if (request.text.length > limit) {
        refused++;
        return new Response(JSON.stringify({ error: { code: "request_too_large", message: "The request is too large." } }), { status: 413 });
      }
      return ++step < 40 ? act(`s${step}`, "browser_scroll", {}) : { content: "Done." };
    }, { maxSteps: 0 }, {}, 200_000);
    const run = ctx.engine.start("Scroll.", 7);
    await ctx.done();
    expect(run.status).toBe("completed");
    // Refused once; from then on Rove stays below that by itself.
    expect(refused).toBe(1);
    const sent = ctx.requests.filter((request) => request.text.length <= limit);
    expect(broken(sent).length).toBeLessThanOrEqual(10);
    expect(broken(sent).length).toBeGreaterThan(3);
    expect(ctx.journal.find((event) => event.type === "context_recovery")?.data.strategy).toBe("remove_older_pictures");
    expect(ctx.journal.some((event) => event.type === "context_compacted")).toBe(false);
  });

  it("asks once more when the model goes on with the task instead of writing the summary", async () => {
    let asked = 0, step = 0;
    const ctx = setup((request) => {
      if (isSummaryRequest(request.body)) return ++asked === 1 ? act("x", "browser_click", { ref: "p1:1" }) : { content: "## Requests\nRead." };
      return ++step < 5 ? act(`s${step}`, "browser_snapshot") : { content: "Done." };
    });
    const run = ctx.engine.start("Read.", 7);
    await ctx.done();
    const clicks = () => ctx.execute.mock.calls.filter(([name]) => name === "browser_click").length;
    ctx.engine.compact(ctx.record(run));
    await ctx.done();
    expect(asked).toBe(2);
    expect(clicks()).toBe(0);
    const compacted = ctx.journal.find((event) => event.type === "context_compacted")!;
    expect(compacted.data.summary).toBe("## Requests\nRead.");
    // Both calls are counted.
    expect(compacted.data.usage.completion_tokens).toBe(40);
  });
});
