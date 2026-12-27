import { describe, expect, it } from "vitest";
import { compactContext, estimateTokens } from "../context";
import { formatSnapshot, shortenNewSnapshots } from "../observation";
import { DEFAULT_SETTINGS } from "../../shared/defaults";

const turn = (id: string, size = 100) => [
  {
    role: "assistant",
    reasoning_content: `Remember ${id}`,
    tool_calls: [
      {
        id,
        type: "function",
        function: { name: "browser_snapshot", arguments: "{}" },
      },
    ],
  },
  { role: "tool", tool_call_id: id, content: "text".repeat(size) },
  {
    role: "user",
    content: [
      { type: "text", text: "Browser observation" },
      {
        type: "image_url",
        image_url: { url: "data:image/jpeg;base64," + "A".repeat(600000) },
      },
    ],
  },
];
describe("large model context", () => {
  it("reserves the largest output that leaves room for the current task", () => {
    const messages = [
      { role: "system", content: "Instructions" },
      { role: "user", content: "Task" },
    ];
    const settings = {
      ...DEFAULT_SETTINGS,
      contextWindow: 8192,
      maxOutputTokens: 8192,
    };
    const usage = compactContext(messages, settings, []);
    expect(usage.reservedOutputTokens).toBe(
      8192 - 2048 - usage.estimatedTokens,
    );
    expect(usage.inputBudget).toBeGreaterThanOrEqual(usage.estimatedTokens);
    expect(usage.droppedMessages).toBe(0);
  });
  it("retains prior tool calls and reasoning despite multi-megabyte screenshots", () => {
    const messages = [
      { role: "system", content: "Instructions" },
      { role: "user", content: "Task" },
      ...turn("one"),
      ...turn("two"),
      ...turn("three"),
    ];
    const usage = compactContext(messages, DEFAULT_SETTINGS, []);
    expect(usage.droppedMessages).toBe(0);
    expect(messages.filter((m) => m.role === "tool")).toHaveLength(3);
    expect(JSON.stringify(messages)).toContain("Remember one");
    expect(estimateTokens(messages)).toBeLessThan(16000);
  });
  it("caps images independently without deleting their tool history", () => {
    const messages = [
      { role: "system", content: "Instructions" },
      { role: "user", content: "Task" },
      ...turn("one"),
      ...turn("two"),
      ...turn("three"),
    ];
    const usage = compactContext(
      messages,
      DEFAULT_SETTINGS,
      [],
      { pictures: { count: { trigger: 2, target: 1 } } },
    );
    expect(usage.removedImages).toBe(2);
    expect(messages.filter((m) => m.role === "tool")).toHaveLength(3);
    expect(JSON.stringify(messages).match(/data:image/g)).toHaveLength(1);
  });
  it("evicts complete oldest groups only near the selected context limit", () => {
    const messages = [
      { role: "system", content: "Instructions" },
      { role: "user", content: "Task" },
      ...turn("one", 1500),
      ...turn("two", 1500),
      ...turn("three", 1500),
    ];
    const usage = compactContext(
      messages,
      {
        ...DEFAULT_SETTINGS,
        contextWindow: 7000,
        maxOutputTokens: 512,
      },
      [],
      { pictures: { count: { trigger: 0, target: 0 } } },
    );
    expect(usage.droppedMessages).toBeGreaterThan(0);
    expect(messages[1].content).toBe("Task");
    const ids = messages
      .filter((m: any) => m.role === "assistant")
      .flatMap((m: any) => m.tool_calls.map((c: any) => c.id));
    expect(
      messages.filter((m) => m.role === "tool").map((m: any) => m.tool_call_id),
    ).toEqual(ids);
    expect(ids).toContain("three");
  });
});

describe("small model context", () => {
  const small = { ...DEFAULT_SETTINGS, contextWindow: 8192, maxOutputTokens: 16384 };
  it("shortens a long earlier answer instead of failing a follow-up", () => {
    const long = "Lamps come in many shapes and sizes. ".repeat(500);
    const messages = [
      { role: "system", content: "Instructions ".repeat(300) },
      { role: "user", content: "First question" },
      { role: "assistant", content: long },
      { role: "user", content: "Second question" },
      { role: "assistant", content: long },
      { role: "user", content: "Third question" },
    ];
    const usage = compactContext(messages, small, []);
    expect(usage.estimatedTokens).toBeLessThanOrEqual(usage.inputBudget);
    expect(messages[1].content).toBe("First question");
    expect(messages.at(-1)!.content).toBe("Third question");
    const answer = messages.findLast((m: any) => m.role === "assistant")!;
    expect(answer.content).toContain("[Earlier answer shortened to fit this model's context.]");
    expect(answer.content.length).toBeLessThan(long.length);
  });
  it("names an oversized page observation and suggests a smaller snapshot", () => {
    const messages = [
      { role: "system", content: "Instructions" },
      { role: "user", content: "Task" },
      { role: "assistant", content: null, tool_calls: [{ id: "s", type: "function", function: { name: "browser_snapshot", arguments: "{}" } }] },
      { role: "tool", tool_call_id: "s", content: "text ".repeat(20000) },
    ];
    expect(() => compactContext(messages, small, [])).toThrow("The latest page observation is too large for this model's context.");
  });
  it("says plainly when the newest step cannot fit at all", () => {
    const messages = [
      { role: "system", content: "Instructions" },
      { role: "user", content: "x".repeat(40000) },
    ];
    expect(() => compactContext(messages, small, [])).toThrow(/This chat's newest step needs about [\d,]+ tokens, more than the [\d,]+ this model has room for/);
  });
  it("makes room for the newest snapshot written out, and gives the answer the rest", () => {
    const snap = (url: string, prefix: string) => formatSnapshot({
      tabId: 1, url, title: "Docs",
      viewport: { width: 1280, height: 800 },
      elements: Array.from({ length: 40 }, (_, i) => ({ ref: `${prefix}:${i + 1}`, role: "link", name: `Navigation entry number ${i + 1} description`, href: `https://docs.example/item-${i + 1}` })),
      text: "Shared page body. ".repeat(100),
      textLength: 1800,
    });
    const fullSnap = snap("https://docs.example/page", "bb2");
    // Pre-fill notes slightly above the 2000-char trim floor so eviction does not grow past the tight budget.
    const checkpoint = { role: "user", content: "[Rove context checkpoint]\n" + "n".repeat(2050) };
    const shortened: any[] = [
      { role: "system", content: "Instructions" },
      { role: "user", content: "Task" },
      checkpoint,
      { role: "assistant", content: null, tool_calls: [{ id: "1", type: "function", function: { name: "browser_snapshot", arguments: "{}" } }] },
      { role: "tool", tool_call_id: "1", content: snap("https://docs.example/page", "aa1") },
    ];
    shortenNewSnapshots(shortened);
    shortened.push(
      { role: "assistant", content: null, tool_calls: [{ id: "2", type: "function", function: { name: "browser_snapshot", arguments: "{}" } }] },
      { role: "tool", tool_call_id: "2", content: fullSnap },
    );
    const expandedOnly: any[] = [
      { role: "system", content: "Instructions" },
      { role: "user", content: "Task" },
      checkpoint,
      { role: "assistant", content: null, tool_calls: [{ id: "2", type: "function", function: { name: "browser_snapshot", arguments: "{}" } }] },
      { role: "tool", tool_call_id: "2", content: fullSnap },
    ];
    const windowCfg = { ...DEFAULT_SETTINGS, contextWindow: 12000, maxOutputTokens: 12000 };
    // The room is measured with the snapshot written out: naming lines of one that may be dropped is no saving.
    const fromFull = compactContext(expandedOnly, windowCfg, []);
    expect(fromFull.reservedOutputTokens).toBeLessThan(windowCfg.maxOutputTokens);
    const fromShort = compactContext(shortened, windowCfg, []);
    expect(fromShort.inputBudget).toBe(fromFull.inputBudget);
    expect(fromShort.estimatedTokens + fromShort.reservedOutputTokens + 2048).toBeLessThanOrEqual(windowCfg.contextWindow);
  });
});
