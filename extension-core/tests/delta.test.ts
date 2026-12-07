import { describe, expect, it } from "vitest";
import { expandedRequests, messageDelta, requestMessages } from "../conversation";
import { estimateConversation, estimateTokens } from "../context";
import { compactEvents, publicEvent, withoutPicture } from "../../shared/runEvents";
import type { RunEvent } from "../../shared/types";

const request = (id: number, data: Record<string, any>): RunEvent => ({
  id,
  time: new Date(id * 1000).toISOString(),
  type: "model_request",
  data: { step: id, ...data },
});

describe("recorded request deltas", () => {
  it("rebuilds every request of a chain exactly", () => {
    const system = { role: "system", content: "rules" };
    const user = { role: "user", content: "task" };
    const lists: any[][] = [[system, user]];
    for (let step = 1; step < 8; step++) {
      const previous = lists.at(-1)!;
      const next = [...previous, { role: "assistant", content: `step ${step}` }, { role: "tool", content: `result ${step} `.repeat(40) }];
      // Context compaction replaces an old message with a new object in place.
      if (step === 5) next[3] = { ...next[3], content: "[trimmed]" };
      // ...and drops a range.
      if (step === 7) next.splice(2, 2);
      lists.push(next);
    }
    const events: RunEvent[] = [request(1, { messages: structuredClone(lists[0]) })];
    for (let i = 1; i < lists.length; i++) {
      const delta = messageDelta(lists[i - 1], lists[i], (message) => structuredClone(message));
      expect(delta).toBeDefined();
      events.push(request(i + 1, { messageDelta: { base: i, ...delta! } }));
    }
    for (const [i, event] of events.entries()) expect(requestMessages(events, event)).toEqual(lists[i]);
    expect(requestMessages(events)).toEqual(lists.at(-1));
    const expanded = expandedRequests(events);
    expanded.forEach((event, i) => {
      expect(event.data.messages).toEqual(lists[i]);
      expect(event.data.messageDelta).toBeUndefined();
    });
    // The delta of a long chain stores each message once, not once per request.
    const full = lists.reduce((sum, list) => sum + JSON.stringify(list).length, 0);
    expect(JSON.stringify(events).length).toBeLessThan(full / 2);
  });

  it("records the full list when nothing is shared, and stops at a broken link", () => {
    expect(messageDelta([{ a: 1 }], [{ a: 1 }])).toBeUndefined();
    const events = [
      request(1, { messages: [{ role: "user", content: "x" }] }),
      request(3, { messageDelta: { base: 2, parts: [[0, 1]] } }),
    ];
    expect(requestMessages(events)).toBeUndefined();
    expect(expandedRequests(events)[1].data.messages).toEqual([]);
  });
});

describe("incremental size estimate", () => {
  it("matches the full estimate as a conversation grows and changes", () => {
    const tools = [{ type: "function", function: { name: "click", parameters: { type: "object" } } }];
    const messages: any[] = [{ role: "system", content: "Rules ünïcødé 🙂" }];
    for (let i = 0; i < 40; i++) {
      messages.push({ role: "assistant", content: null, tool_calls: [{ id: `c${i}`, function: { name: "click", arguments: `{"ref":${i}}` } }] });
      messages.push({
        role: "user",
        content: [
          { type: "text", text: `observation ${i} `.repeat(i) },
          ...(i % 5 ? [] : [{ type: "image_url", image_url: { url: `data:image/jpeg;base64,${"A".repeat(4000)}` } }]),
        ],
      });
      if (i % 9 === 0) messages[1] = { ...messages[1], content: `checkpoint ${i}` };
      expect(estimateConversation(messages, tools)).toBe(estimateTokens([messages, tools]));
    }
  });
});

describe("stored events", () => {
  it("keeps pictures apart and drops streamed text a response repeats", () => {
    const shot: RunEvent = { id: 4, time: "t", type: "screenshot", data: { tabId: 3, dataUrl: `data:image/png;base64,${"B".repeat(200)}` } };
    const { event, picture } = withoutPicture(shot);
    expect(picture).toBe(shot.data.dataUrl);
    expect(event.data).toEqual({ tabId: 3, image: { mime: "image/png", chars: shot.data.dataUrl.length } });
    expect(publicEvent({ ...shot, data: { tabId: 1 } }).data).toEqual({ tabId: 1 });
    const events: RunEvent[] = [
      { id: 1, time: "t", type: "model_delta", data: { step: 1, content: "Hel" } },
      { id: 2, time: "t", type: "model_response", data: { step: 1, message: { content: "Hello" } } },
      { id: 3, time: "t", type: "model_delta", data: { step: 2, attempt: 1, content: "Wor" } },
      shot,
    ];
    expect(compactEvents(events).map((item) => item.id)).toEqual([2, 3, 4]);
  });
});
