import { afterEach, describe, expect, it, vi } from "vitest";
import { AgentEngine } from "../agent";
import { chatIdentity, complete, markForCache, withCachedTokens } from "../model";
import { DEFAULT_SETTINGS } from "../../shared/defaults";
import { chatUsage } from "../../shared/usage";
import type { RunEvent, Settings } from "../../shared/types";
import { bodyJson } from "./body";

afterEach(() => vi.unstubAllGlobals());
const url = (host: string) => `https://${host}/v1/chat/completions`;
const id = "0e973d61-6871-47bb-9333-3744e22b343d";

describe("the chat's ID, which brings its requests back to the machine that knows it", () => {
  it("goes out under the name each service documents", () => {
    expect(chatIdentity(url("openrouter.ai"), id)).toEqual({ headers: {}, body: { session_id: id } });
    expect(chatIdentity(url("api.x.ai"), id)).toEqual({ headers: { "x-grok-conv-id": id }, body: {} });
    expect(chatIdentity(url("api.fireworks.ai"), id)).toEqual({ headers: { "x-session-affinity": id }, body: {} });
    expect(chatIdentity(url("opencode.ai"), id)).toEqual({ headers: { "x-opencode-session": id }, body: {} });
    for (const host of ["api.openai.com", "mine.openai.azure.com", "api.together.ai", "api.cerebras.ai", "api.mistral.ai", "api.moonshot.ai"])
      expect(chatIdentity(url(host), id)).toEqual({ headers: {}, body: { prompt_cache_key: id } });
    expect(chatIdentity(url("api.openai.com"), "x".repeat(90)).body.prompt_cache_key).toHaveLength(64);
  });
  it("goes to no service that does not document one, nor to a lookalike address", () => {
    for (const host of ["generativelanguage.googleapis.com", "api.groq.com", "api.deepseek.com", "models.example", "127.0.0.1:8080", "openrouter.ai.example.com", "notopenrouter.ai"])
      expect(chatIdentity(url(host), id)).toEqual({ headers: {}, body: {} });
    expect(chatIdentity(url("openrouter.ai"))).toEqual({ headers: {}, body: {} });
  });
  it("is in the request", async () => {
    const fetchMock = vi.fn(async (_url: string, _init: any) => new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content: "Hi" } }], usage: { prompt_tokens: 100, completion_tokens: 2, prompt_cache_hit_tokens: 64 } })));
    vi.stubGlobal("fetch", fetchMock);
    const answer = await complete({ ...DEFAULT_SETTINGS, baseUrl: "https://openrouter.ai/api/v1", model: "deepseek/deepseek-v4.1", stream: false }, "", [{ role: "user", content: "Hi" }], [], new AbortController().signal, undefined, null, id);
    expect((await bodyJson(fetchMock.mock.calls[0][1].body)).session_id).toBe(id);
    expect(answer.usage.prompt_tokens_details.cached_tokens).toBe(64);
  });
});

describe("cache marks for Qwen on OpenRouter", () => {
  const chat = [
    { role: "system", content: "Rules" },
    { role: "user", content: "Task" },
    { role: "assistant", content: null, tool_calls: [] },
    { role: "tool", tool_call_id: "a", content: "Page" },
    { role: "user", content: [{ type: "text", text: "Picture" }, { type: "image_url", image_url: { url: "data:," } }] },
  ];
  const mark = { cache_control: { type: "ephemeral" } };
  it("go on the system message and the newest text, and leave the chat itself alone", () => {
    const before = structuredClone(chat);
    const sent = markForCache(url("openrouter.ai"), "qwen/qwen3.6-plus", chat);
    expect(sent[0].content).toEqual([{ type: "text", text: "Rules", ...mark }]);
    expect(sent[4].content[0]).toEqual({ type: "text", text: "Picture", ...mark });
    expect(sent.slice(1, 4)).toEqual(chat.slice(1, 4));
    expect(markForCache(url("openrouter.ai"), "qwen/qwen3.6-plus", chat.slice(0, 4))[3].content).toEqual([{ type: "text", text: "Page", ...mark }]);
    expect(chat).toEqual(before);
  });
  it("go nowhere else", () => {
    expect(markForCache(url("openrouter.ai"), "deepseek/deepseek-v4.1", chat)).toBe(chat);
    expect(markForCache(url("models.example"), "qwen/qwen3.6-plus", chat)).toBe(chat);
  });
});

describe("cache hit rate", () => {
  const event = (type: string, usage: any): RunEvent => ({ id: 1, time: "2026-12-27T00:00:00Z", type, data: { usage } }) as RunEvent;
  const said = (prompt_tokens: number, cached_tokens?: number) => ({ prompt_tokens, completion_tokens: 1, ...(cached_tokens == null ? {} : { prompt_tokens_details: { cached_tokens } }) });
  it("is the share of the input read from the cache, over the requests that say", () => {
    expect(chatUsage([event("model_response", said(1000, 0)), event("model_response", said(3000, 2800)), event("model_response", said(5000))]).cacheHitRate).toBeCloseTo(0.7);
    expect(chatUsage([event("model_response", said(1000, 0))]).cacheHitRate).toBe(0);
    expect(chatUsage([event("model_response", said(1000))]).cacheHitRate).toBeUndefined();
    expect(chatUsage([]).cacheHitRate).toBeUndefined();
  });
  it("understands the names services use", () => {
    expect(withCachedTokens({ prompt_tokens: 9, cached_tokens: 5 }).prompt_tokens_details.cached_tokens).toBe(5);
    expect(withCachedTokens({ prompt_tokens: 9, prompt_cache_hit_tokens: 0 }).prompt_tokens_details.cached_tokens).toBe(0);
    const own = { prompt_tokens: 9, prompt_tokens_details: { cached_tokens: 3 }, cached_tokens: 8 };
    expect(withCachedTokens(own)).toBe(own);
    const none = { prompt_tokens: 9 };
    expect(withCachedTokens(none)).toBe(none);
  });
});

describe("the answer check", () => {
  type Reply = { content?: string | null; tool_calls?: any[] };
  const click: Reply = { content: null, tool_calls: [{ id: "c", type: "function", function: { name: "browser_click", arguments: '{"ref":"1-1:2","tabId":7}' } }] };
  async function check(replies: Reply[], promptTokens: number | undefined, baseUrl = "https://models.example/v1") {
    const bodies: any[] = [], events: RunEvent[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init: any) => {
      bodies.push(await bodyJson(init.body));
      return new Response(JSON.stringify({ choices: [{ message: { role: "assistant", ...replies.shift() } }], ...(promptTokens ? { usage: { prompt_tokens: promptTokens, completion_tokens: 5 } } : {}) }));
    }));
    const settings: Settings = { ...structuredClone(DEFAULT_SETTINGS), baseUrl, model: "test", approvalMode: "never", checkAnswers: true, contextWindow: 1048576 };
    const engine = new AgentEngine({
      transport: { execute: vi.fn(async () => ({ clicked: true, tabId: 7, pageChange: { note: "No change" } })), status: () => ({ connected: true, tabs: [{ id: 7, url: "https://example.test/", title: "Page" }] }) } as any,
      getSettings: () => settings,
      getApiKey: () => "",
      emit: (_id, event) => events.push(event),
      save: () => {},
      resolveModel: async () => ({ id: "test", name: "Test", contextWindow: settings.contextWindow, free: true, metadata: {}, source: "fixture", fetchedAt: "" }),
    });
    engine.start("Add it to the cart.", 7);
    for (const end = Date.now() + 5000; engine.activeRunId; await new Promise((resolve) => setTimeout(resolve, 5))) if (Date.now() > end) throw new Error("Timed out");
    return { bodies, verdicts: events.filter((event) => event.type === "answer_check").map((event) => event.data) };
  }
  it("is asked at the end of the chat, which the service has cached, and leaves no trace in it", async () => {
    const { bodies, verdicts } = await check([click, { content: "Added." }, { content: '{"verdict":"fail","reason":"The cart did not change."}' }, { content: "It could not be added." }], 1000);
    expect(bodies[2].tools).toEqual(bodies[1].tools);
    expect(bodies[2].messages.slice(0, bodies[1].messages.length)).toEqual(bodies[1].messages);
    expect(bodies[2].messages.at(-2).content).toBe("Added.");
    expect(bodies[2].messages.at(-1).content).toContain("strict reviewer");
    expect(JSON.stringify(bodies[3].messages)).not.toContain("strict reviewer");
    expect(bodies[3].messages.at(-1).content).toContain("The cart did not change.");
    expect(verdicts).toEqual([expect.objectContaining({ verdict: "fail", inChat: true })]);
  });
  it("is asked apart when the model goes on with the task instead, and both requests count", async () => {
    const { bodies, verdicts } = await check([click, { content: "Added." }, click, { content: '{"verdict":"pass","reason":"ok"}' }], 1000);
    expect(bodies[3].messages[0].content).toContain("You check the work of a browser agent");
    expect(bodies[3].tools).toBeUndefined();
    expect(verdicts).toEqual([expect.objectContaining({ verdict: "pass", usage: expect.objectContaining({ prompt_tokens: 2000 }) })]);
  });
  it("is asked apart when reading the whole chat costs more, except on the user's own computer", async () => {
    const replies = (): Reply[] => [click, { content: "Added." }, { content: '{"verdict":"pass","reason":"ok"}' }];
    expect((await check(replies(), 500_000)).bodies[2].messages).toHaveLength(2);
    expect((await check(replies(), 500_000, "http://127.0.0.1:8080/v1")).bodies[2].messages.length).toBeGreaterThan(3);
  });
});
