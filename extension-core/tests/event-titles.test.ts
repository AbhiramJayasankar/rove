import { describe, expect, it } from "vitest";
import type { RunEvent } from "../../shared/types";
import { chosenActions, EventFacts, eventTitle, missed, percentText, tookText, toolTitle } from "../../src/eventTitles";
import { stepsOf } from "../../src/ExecutionLog";

const say = (text: string, vars: Record<string, string | number> = {}) => text.replace(/\{(\w+)\}/g, (_m, key) => String(vars[key]));
let id = 0;
const event = (type: string, ms: number, data: any): RunEvent => ({ id: ++id, type, time: new Date(1_800_000_000_000 + ms).toISOString(), data }) as RunEvent;
const chat = [
  event("model_request", 0, { step: 1, attempt: 1 }),
  event("model_response", 21_000, { step: 1, attempt: 1, durationMs: 20_950, message: { tool_calls: [{ function: { name: "browser_snapshot" } }] } }),
  event("tool_call", 21_000, { callId: "a", name: "browser_snapshot", args: { tabId: 7 } }),
  event("tool_result", 21_040, { callId: "a", name: "browser_snapshot", result: { title: "Shop", elements: [{ ref: "p1:4", name: "Add to\n cart", role: "button" }, { ref: "p1:5", name: "Full name" }] } }),
  event("tool_call", 22_000, { callId: "b", name: "browser_click", args: { ref: "p1:4" } }),
  event("approval_required", 22_010, { tool: "browser_click", args: {}, id: "x" }),
  event("approval_decision", 32_010, { id: "x", approved: true, source: "manual" }),
  event("tool_result", 33_300, { callId: "b", name: "browser_click", result: { clicked: true, newControls: ['[p1:9] button "Undo"'] } }),
  event("browser_observation", 33_500, { callId: "b", action: "browser_screenshot", durationMs: 180 }),
  event("tool_call", 34_000, { callId: "c", name: "browser_click", args: { ref: "p1:9" } }),
  event("tool_result", 34_500, { callId: "c", name: "browser_click", result: null, error: "Gone" }),
  event("tool_call", 35_000, { callId: "d", name: "browser_scroll", args: { deltaY: 600 } }),
];
const titles = (events: RunEvent[]) => {
  const about = new EventFacts().read(events);
  return events.map((item) => [eventTitle(item, about.of(item), say), about.of(item).ms]);
};

describe("titles of what Rove did", () => {
  it("name the control, field or page, and say how long it took without the wait for approval", () => {
    expect(titles(chat)).toEqual([
      ["Request 1 to the model", 20_950],
      ["Model chose: Read page", 20_950],
      ["Read page: Shop", 40],
      ["Result: Read page: Shop", 40],
      ["Click “Add to cart”", 1300],
      ["Asks you first: Click element", undefined],
      ["You approved", undefined],
      ["Result: Click “Add to cart”", 1300],
      ["Page after: Click “Add to cart”", 180],
      ["Click “Undo”", 500],
      ["Failed: Click “Undo”", 500],
      ["Scroll down", undefined],
    ]);
  });
  it("come out the same when events arrive one by one, and only what changed gets new facts", () => {
    const about = new EventFacts();
    for (let n = 1; n <= chat.length; n++) about.read(chat.slice(0, n));
    expect(chat.map((item) => [eventTitle(item, about.of(item), say), about.of(item).ms])).toEqual(titles(chat));
    const before = about.of(chat[4]);
    about.read([...chat, event("status", 40_000, { status: "completed" })]);
    expect(about.of(chat[4])).toBe(before);
    expect(about.read(chat.slice(4)).of(chat[2]).ms).toBeUndefined();
  });
  it("reach the activity list, and a step that did not change stays the same object", () => {
    const about = new EventFacts();
    const steps = stepsOf(chat.slice(0, -1), [], about);
    expect(steps[0].calls.map((call) => call.facts?.ms)).toEqual([40, 1300, 500]);
    expect(stepsOf(chat.slice(0, -1).concat(event("status", 0, {})), steps, about)[0]).toBe(steps[0]);
  });
  it("say what is asked of the page", () => {
    const names = { "1:1": "Full name", "1:2": "Country" };
    expect(toolTitle("browser_fill_form", { fields: [{ ref: "1:1" }, { ref: "1:2" }] }, say, { names })).toBe("Fill form: Full name, Country");
    expect(toolTitle("browser_fill_form", { fields: [{ ref: "9:1" }, { ref: "9:2" }] }, say)).toBe("Fill 2 fields");
    expect(toolTitle("browser_type", { text: "Asha", ref: "1:1" }, say, { names })).toBe("Type “Asha” into “Full name”");
    expect(toolTitle("browser_click", { ref: 'button "Send order"' }, say)).toBe("Click “Send order”");
    expect(toolTitle("browser_snapshot", { query: "Sort by" }, say)).toBe("Find “Sort by” on the page");
    expect(toolTitle("browser_navigate", { url: "https://www.amazon.in/s?k=mic" }, say)).toBe("Open www.amazon.in/s");
    expect(toolTitle("browser_navigate", { url: "https://example.com/" }, say)).toBe("Open example.com");
    expect(toolTitle("someone_elses_tool", { a: 1 }, say)).toBe("someone_elses_tool");
    expect(chosenActions([{ name: "browser_click" }, { name: "browser_click" }, { name: "browser_type" }], say)).toBe("Click element, Type text");
  });
  it("never fail on odd data", () => {
    for (const type of ["tool_call", "tool_result", "model_response", "plan", "notice", "screenshot", "context_usage", "answer_check", "waiting_messages", "error", "brand_new_event"])
      expect(eventTitle(event(type, 0, {}), {}, say).length, type).toBeGreaterThanOrEqual(0);
    expect(eventTitle(event("brand_new_event", 0, null), {}, say)).toBe("Brand new event");
    expect(toolTitle("browser_fill_form", { fields: [null] }, say)).toBe("Fill 1 field");
  });
  it("show for each reply what came from the cache, and what was read again", () => {
    const reply = (step: number, prompt_tokens: number, cached_tokens: number | undefined, completion_tokens = 100, reasoning_tokens = 0) =>
      event("model_response", step * 1000, { step, attempt: 1, usage: { prompt_tokens, completion_tokens, ...(cached_tokens == null ? {} : { prompt_tokens_details: { cached_tokens } }), completion_tokens_details: { reasoning_tokens } } });
    const list = [
      reply(1, 3000, 0),
      reply(2, 5000, 3100), // 1,900 new, nothing read again
      reply(3, 6000, 1000), // 5,100 were there; 4,100 read again
      event("answer_check", 3500, { verdict: "pass", inChat: true, usage: { prompt_tokens: 6500, prompt_tokens_details: { cached_tokens: 6100 } } }),
      event("context_compacted", 4000, { usage: { prompt_tokens: 6400, prompt_tokens_details: { cached_tokens: 6100 } } }),
      reply(5, 2000, 0), // a new start
      reply(6, 2500, 2000, 900, 800),
      reply(7, 3000, 2600), // the 800 of reasoning were not sent back
      reply(8, 3500, undefined),
    ];
    const about = new EventFacts().read(list);
    expect(list.map((item) => about.of(item).cache?.again)).toEqual([undefined, 0, 4100, 0, undefined, undefined, 100, 0, undefined]);
    expect(about.of(list[2]).cache).toEqual({ input: 6000, cached: 1000, again: 4100 });
    expect(about.of(list[8]).cache).toBeUndefined();
    expect([0.9999, 0.29, 1].map(percentText)).toEqual(["99.9%", "29.0%", "100.0%"]);
  });
  it("do not call the last, unfilled block of a service's cache a miss", () => {
    const miss = (cached: number, again: number) => missed({ input: 60_000, cached, again });
    expect(miss(9728, 509)).toBe(0); // blocks of 512
    expect(miss(9728, 700)).toBe(700);
    expect(miss(1920, 120)).toBe(0); // blocks of 128
    expect(miss(13_544, 135)).toBe(135); // no blocks: the server counts every token
    expect(miss(13_544, 40)).toBe(0);
    expect(miss(0, 5000)).toBe(5000);
    expect(missed({ input: 100, cached: 0 })).toBe(0);
  });
  it("write durations people can read", () => {
    expect([0, 40, 1300, 21_000, 125_000].map(tookText)).toEqual(["0 ms", "40 ms", "1.3 s", "21.0 s", "2 min 5 s"]);
  });
});
