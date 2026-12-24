import { bodyJson } from "./body";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  applyCompaction,
  CHECKPOINT_MARKER,
  compactionRange,
  SUMMARY_END,
  summaryMessage,
  summaryRequest,
  transcriptOf,
} from "../compaction";
import { compactContext } from "../context";
import { conversationHistory } from "../conversation";
import { AgentEngine } from "../agent";
import { compactEvents, publicEvent } from "../../shared/runEvents";
import { DEFAULT_SETTINGS } from "../../shared/defaults";
import type { RunEvent, RunRecord, Settings } from "../../shared/types";

afterEach(() => vi.unstubAllGlobals());

const system = { role: "system", content: "You are Rove." };
const task = { role: "user", content: "Compare three laptops." };
const act = (id: string, name = "browser_snapshot") => ({
  role: "assistant",
  content: null,
  tool_calls: [{ id, type: "function", function: { name, arguments: "{}" } }],
});
const result = (id: string, content: string) => ({ role: "tool", tool_call_id: id, content });

describe("compaction helpers", () => {
  it("summarizes only what lies between the first message and the newest step", () => {
    expect(compactionRange([system, task])).toBeUndefined();
    expect(compactionRange([system, task, act("a"), result("a", "x")])).toBeUndefined();
    const messages = [system, task, act("a"), result("a", "x"), act("b"), result("b", "y")];
    expect(compactionRange(messages)).toEqual({ start: 2, end: 4 });
    // A summary alone before the newest step has nothing new to condense.
    const summary = summaryMessage("Earlier work.", "manual");
    expect(compactionRange([system, task, summary, act("c")])).toBeUndefined();
    expect(compactionRange([system, task, summary, act("c"), result("c", "z"), act("d")])).toEqual({ start: 2, end: 5 });
  });
  it("puts the summary in place of the range without editing messages", () => {
    const messages = [system, task, act("a"), result("a", "x"), act("b"), result("b", "y")];
    const summary = summaryMessage("Found two laptops.", "auto", "Compare three laptops.");
    const compacted = applyCompaction(messages, { start: 2, end: 4 }, summary);
    expect(compacted).toEqual([system, task, summary, messages[4], messages[5]]);
    expect(compacted[3]).toBe(messages[4]);
    expect(summary.content.startsWith(CHECKPOINT_MARKER)).toBe(true);
    expect(summary.content).toContain("automatically");
    expect(summary.content).toContain("word for word:\nCompare three laptops.");
    expect(summary.content.trimEnd().endsWith(SUMMARY_END)).toBe(true);
  });
  it("writes a plain transcript and drops the middle when it is too long", () => {
    const text = transcriptOf(
      [
        { role: "user", content: "Find flights." },
        { role: "assistant", content: "Opening the site.", tool_calls: act("a").tool_calls },
        result("a", "Results page"),
        { role: "user", content: [{ type: "text", text: "[Rove screenshot 1]" }, { type: "image_url", image_url: { url: "data:x" } }] },
        summaryMessage("Old notes.", "manual"),
      ],
      100000,
    );
    expect(text).toContain("USER: Find flights.");
    expect(text).toContain("ASSISTANT: Opening the site.");
    expect(text).toContain("ASSISTANT ACTION browser_snapshot: {}");
    expect(text).toContain("TOOL RESULT: Results page");
    expect(text).toContain("[Screenshot taken]");
    expect(text).toContain("EARLIER NOTES:");
    expect(text).not.toContain("data:x");
    const long = transcriptOf([{ role: "user", content: "start " + "a".repeat(5000) }, { role: "user", content: "b".repeat(5000) + " end" }], 2000);
    expect(long.length).toBeLessThan(2200);
    expect(long.startsWith("USER: start")).toBe(true);
    expect(long.endsWith(" end")).toBe(true);
    expect(long).toContain("left out");
    const cjk = transcriptOf([{ role: "user", content: "中".repeat(1000) }], 600);
    expect(new TextEncoder().encode(cjk).length).toBeLessThan(700);
    expect(cjk).toContain("bytes from the middle");
    expect(cjk).not.toContain("\uFFFD");
  });
  it("passes the user's instructions to the summarizer", () => {
    const request = summaryRequest("USER: hi", "Keep every price.");
    expect(request[0].role).toBe("system");
    expect(request[1].content).toContain("<history>\nUSER: hi\n</history>");
    expect(request[1].content).toContain("Keep every price.");
    expect(summaryRequest("USER: hi")[1].content).not.toContain("instructions");
  });
  it("keeps a summary whole when older steps are dropped after it", () => {
    const summaryBody = "IMPORTANT FACT. " + "s".repeat(6000);
    const messages: any[] = [system, task, summaryMessage(summaryBody, "auto")];
    for (let i = 0; i < 12; i++) messages.push(act(`t${i}`), result(`t${i}`, "Page text. ".repeat(400)));
    const settings: Settings = { ...structuredClone(DEFAULT_SETTINGS), contextWindow: 16000, maxOutputTokens: 1000 };
    const context = compactContext(messages, settings, [], {});
    expect(context.droppedMessages).toBeGreaterThan(0);
    const checkpoint = String(messages[2].content);
    expect(checkpoint).toContain(summaryBody);
    expect(checkpoint).toContain(SUMMARY_END);
    expect(checkpoint.indexOf(SUMMARY_END)).toBeLessThan(checkpoint.indexOf("Action browser_snapshot"));
  });
});

const event = (id: number, type: string, data: any): RunEvent => ({ id, type, data, time: new Date().toISOString() });
describe("compaction in saved chats", () => {
  it("continues from a compaction made between turns", () => {
    const compacted = [system, task, summaryMessage("Summary.", "manual"), { role: "assistant", content: "Answer." }];
    const run: RunRecord = {
      id: "chat",
      prompt: "Compare three laptops.",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      status: "completed",
      events: [
        event(1, "model_request", { step: 1, messages: [system, task, act("a")] }),
        event(2, "model_response", { step: 1, message: { role: "assistant", content: "Answer." } }),
        event(3, "context_compacted", { trigger: "manual", summary: "Summary.", messages: compacted }),
      ],
    };
    expect(conversationHistory(run)).toEqual(compacted);
  });
  it("keeps the saved conversation out of what pages are sent", () => {
    const events = [event(1, "context_compacted", { summary: "S", messages: [system] }), event(2, "status", {})];
    expect(publicEvent(events[0]).data).toEqual({ summary: "S" });
    expect(compactEvents(events)[0].data).toEqual({ summary: "S" });
    expect(events[0].data.messages).toEqual([system]);
    const plain = [event(1, "status", {})];
    expect(compactEvents(plain)).toBe(plain);
  });
});

// Engine tests: a fetch that answers summary requests apart from task steps.
const reply = (message: any, usage?: any) =>
  new Response(JSON.stringify({ choices: [{ message: { role: "assistant", ...message } }], ...(usage ? { usage } : {}) }));
const isSummaryRequest = (body: any) => String(body.messages[0].content).startsWith("You compact the history");
function engineWith(settings: Partial<Settings>, contextWindow = 1048576) {
  const journal: RunEvent[] = [];
  const values: Settings = { ...structuredClone(DEFAULT_SETTINGS), model: "test", approvalMode: "never", contextWindow, ...settings };
  const execute = vi.fn().mockResolvedValue({ text: "Example page" });
  const engine = new AgentEngine({
    transport: { execute, status: () => ({ connected: true, tabs: [] }) },
    getSettings: () => values,
    getApiKey: () => "",
    emit: (_runId, item) => journal.push(item),
    save: () => {},
    resolveModel: async () => ({
      id: "test",
      name: "Test model",
      contextWindow,
      free: true,
      metadata: {},
      source: "fixture",
      fetchedAt: new Date().toISOString(),
    }),
  });
  const recordOf = (run: RunRecord): RunRecord => ({ ...run, events: [...journal] });
  return { engine, journal, execute, recordOf };
}
async function until(predicate: () => boolean) {
  const end = Date.now() + 4000;
  while (!predicate()) {
    if (Date.now() > end) throw new Error("Timed out waiting for agent state");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}
const stepCall = (id: string) => ({ content: null, tool_calls: act(id).tool_calls });

describe("compaction in the agent", () => {
  it("compacts an idle chat on request, and the next turn starts from the summary", async () => {
    const bodies: any[] = [];
    const steps = [stepCall("a"), stepCall("b"), { content: "Laptop A is cheapest." }, { content: "Yes, it has 16 GB." }];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: any) => {
        const body = (await bodyJson(init.body));
        bodies.push(body);
        if (isSummaryRequest(body)) return reply({ content: "The user compares laptops. A costs $900." }, { prompt_tokens: 50, completion_tokens: 12 });
        return reply(steps.shift());
      }),
    );
    const ctx = engineWith({});
    const run = ctx.engine.start("Compare three laptops.");
    await until(() => !ctx.engine.activeRunId);
    ctx.engine.compact(ctx.recordOf(run), "Keep the prices.");
    await until(() => !ctx.engine.activeRunId);
    const done = ctx.journal.find((item) => item.type === "context_compacted")!;
    expect(done.data).toMatchObject({ trigger: "manual", instructions: "Keep the prices.", summary: "The user compares laptops. A costs $900." });
    expect(done.data.summarizedMessages).toBe(4);
    expect(done.data.tokensAfter).toBeLessThan(done.data.tokensBefore);
    expect(done.data.messages.map((message: any) => message.role)).toEqual(["system", "user", "user", "assistant"]);
    expect(bodies.find(isSummaryRequest).messages[1].content).toContain("Keep the prices.");
    expect(bodies.find(isSummaryRequest).tools).toBeUndefined();
    // No user message is added for a compaction, and the chat ends as it was.
    expect(ctx.journal.filter((item) => item.type === "user_message")).toHaveLength(0);
    expect(run.status).toBe("completed");

    ctx.engine.continue(ctx.recordOf(run), "Does A have 16 GB?");
    await until(() => !ctx.engine.activeRunId);
    const followUp = bodies.at(-1);
    expect(followUp.messages[2].content).toContain("A costs $900.");
    expect(followUp.messages.some((message: any) => message.role === "tool")).toBe(false);
    expect(followUp.messages.at(-1).content).toContain("Does A have 16 GB?");
  });
  it("says so when there is nothing to compact yet", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => reply({ content: "Hello." })));
    const ctx = engineWith({});
    const run = ctx.engine.start("Hi.");
    await until(() => !ctx.engine.activeRunId);
    ctx.engine.compact(ctx.recordOf(run));
    await until(() => !ctx.engine.activeRunId);
    expect(ctx.journal.find((item) => item.type === "compaction_failed")?.data.message).toContain("nothing to compact");
    expect(ctx.journal.some((item) => item.type === "compaction_started")).toBe(false);
  });
  it("compacts by itself near the context limit, and not when that is turned off", async () => {
    for (const autoCompact of [true, false]) {
      const bodies: any[] = [];
      let step = 0;
      vi.stubGlobal(
        "fetch",
        vi.fn(async (_url: string, init: any) => {
          const body = (await bodyJson(init.body));
          bodies.push(body);
          if (isSummaryRequest(body)) return reply({ content: "EARLIER: read pages one to three." });
          step++;
          return reply(step <= 6 ? stepCall(`s${step}`) : { content: "All done." });
        }),
      );
      const ctx = engineWith({ autoCompact, maxOutputTokens: 2000 }, 40000);
      // Six different pages: a page that is read again only names what the first read shows.
      let page = 0;
      ctx.execute.mockImplementation(async () => ({ text: `Page ${++page} data. `.repeat(700), elements: [{ ref: "r1", name: "Button" }], url: `https://example.test/${page}`, title: "Example" }));
      const run = ctx.engine.start("Read six pages.", 7);
      await until(() => !ctx.engine.activeRunId);
      expect(run.status).toBe("completed");
      const compactions = ctx.journal.filter((item) => item.type === "context_compacted");
      if (autoCompact) {
        expect(compactions.length).toBeGreaterThan(0);
        expect(compactions[0].data.trigger).toBe("auto");
        const after = bodies.findLast((body) => !isSummaryRequest(body));
        expect(after.messages[2].content).toContain("EARLIER: read pages one to three.");
        expect(after.messages[1].content).toContain("Read six pages.");
        expect(after.messages.filter((message: any) => message.role === "tool").length).toBeLessThan(6);
      } else {
        expect(compactions).toHaveLength(0);
        expect(bodies.some(isSummaryRequest)).toBe(false);
      }
    }
  });
  it("does not count pictures that are left out anyway as room a summary would free", async () => {
    for (const maxImages of [1, 2]) {
      let step = 0;
      vi.stubGlobal(
        "fetch",
        vi.fn(async (_url: string, init: any) => {
          const body = await bodyJson(init.body);
          if (isSummaryRequest(body)) return reply({ content: "Looked at two pages." });
          step++;
          return reply(step <= 2 ? { content: null, tool_calls: act(`p${step}`, "browser_screenshot").tool_calls } : { content: "All done." });
        }),
      );
      // Room for about 8,500 tokens of input: the start and one picture are near that, and one picture is more than a quarter of it.
      const ctx = engineWith({ maxImages }, 26900);
      let shot = 0;
      ctx.execute.mockImplementation(async () => ({ dataUrl: `data:image/png;base64,${"A".repeat(400 + ++shot)}`, url: "https://example.test/", title: "Example" }));
      const run = ctx.engine.start("Look at both pictures.", 7);
      await until(() => !ctx.engine.activeRunId);
      expect(run.status).toBe("completed");
      // With one picture allowed, the first is not sent any more: summarizing its step would free next to nothing.
      expect(ctx.journal.filter((item) => item.type === "context_compacted")).toHaveLength(maxImages === 1 ? 0 : 1);
    }
  });
  it("does not summarize every few steps when the provider's counts stay high", async () => {
    let step = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: any) => {
        const body = await bodyJson(init.body);
        if (isSummaryRequest(body)) return reply({ content: "Short summary." });
        step++;
        // Ten times what was sent, every time: the learned ratio keeps the chat "near the limit".
        const sent = Math.round(JSON.stringify(body).length / 3) * 10;
        return reply(step <= 40 ? stepCall(`s${step}`) : { content: "All done." }, { prompt_tokens: sent, completion_tokens: 10 });
      }),
    );
    const ctx = engineWith({ maxOutputTokens: 2000, maxSteps: 100 }, 60000);
    ctx.execute.mockResolvedValue({ text: "Page data. ".repeat(300), elements: [{ ref: "r1", name: "Button" }], url: "https://example.test", title: "Example" });
    const run = ctx.engine.start("Read forty pages.", 7);
    await until(() => !ctx.engine.activeRunId);
    expect(run.status).toBe("completed");
    const compactions = ctx.journal.filter((item) => item.type === "context_compacted");
    expect(compactions.length).toBeGreaterThan(0);
    expect(compactions.length).toBeLessThanOrEqual(4);
  });
  it("compacts a running task before its next step when asked", async () => {
    const bodies: any[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let step = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: any) => {
        const body = (await bodyJson(init.body));
        bodies.push(body);
        if (isSummaryRequest(body)) return reply({ content: "Summary while running." });
        step++;
        if (step === 3) await gate;
        return reply(step <= 3 ? stepCall(`s${step}`) : { content: "Finished." });
      }),
    );
    const ctx = engineWith({});
    const run = ctx.engine.start("Do three things.");
    await until(() => step === 3);
    ctx.engine.requestCompaction(run.id, "Focus on prices.");
    release();
    await until(() => !ctx.engine.activeRunId);
    expect(run.status).toBe("completed");
    const done = ctx.journal.find((item) => item.type === "context_compacted")!;
    expect(done.data).toMatchObject({ trigger: "manual", instructions: "Focus on prices." });
    expect(done.data.messages).toBeUndefined();
    expect(bodies.find(isSummaryRequest).messages[1].content).toContain("Focus on prices.");
    expect(bodies.at(-1).messages[2].content).toContain("Summary while running.");
  });
});
