import { afterEach, describe, expect, it, vi } from "vitest";
import { complete, sendable } from "../model";
import { checkRequest } from "../verify";
import { DEFAULT_SETTINGS } from "../../shared/defaults";
import { bodyJson } from "./body";

// Several calls in one streamed reply, however an endpoint numbers them.
afterEach(() => vi.unstubAllGlobals());
const stream = (chunks: any[]) => new Response([...chunks.map((tool_calls) => ({ choices: [{ index: 0, delta: { role: "assistant", tool_calls } }] })), { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] }].map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
const settings = { ...structuredClone(DEFAULT_SETTINGS), baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", model: "gemini-3.5-flash-lite", stream: true };
async function calls(chunks: any[]) {
  vi.stubGlobal("fetch", vi.fn(async () => stream(chunks)));
  const { message } = await complete(settings, "key", [{ role: "user", content: "Go" }], [], new AbortController().signal);
  return message.tool_calls.map((call: any) => [call.id, call.function.name, call.function.arguments, call.extra_content?.google?.thought_signature]);
}
const piece = (index: number | undefined, id: string | undefined, name: string | undefined, args: string | undefined, sign?: string) => ({
  ...(index === undefined ? {} : { index }), ...(id ? { id } : {}), type: "function", function: { ...(name ? { name } : {}), ...(args === undefined ? {} : { arguments: args }) }, ...(sign ? { extra_content: { google: { thought_signature: sign } } } : {}),
});

describe("calls of one streamed reply", () => {
  it("Gemini: every call whole, all under the same index", async () => {
    const expected = [["c1", "browser_type", '{"text":"oat milk"}', "sig"], ["c2", "browser_click", '{"ref":"a:2"}', undefined], ["c3", "browser_click", '{"ref":"a:3"}', undefined]];
    const sent = [piece(0, "c1", "browser_type", '{"text":"oat milk"}', "sig"), piece(0, "c2", "browser_click", '{"ref":"a:2"}'), piece(0, "c3", "browser_click", '{"ref":"a:3"}')];
    expect(await calls(sent.map((one) => [one]))).toEqual(expected);
    expect(await calls([sent])).toEqual(expected);
    expect(await calls([sent.map(({ index, ...rest }: any) => rest)])).toEqual(expected);
  });
  it("without ids each one gets its own", async () => {
    const got = await calls([[piece(0, undefined, "browser_click", '{"ref":"a:2"}'), piece(0, undefined, "browser_click", '{"ref":"a:3"}')]]);
    expect(got.map(([, name, args]: any) => [name, args])).toEqual([["browser_click", '{"ref":"a:2"}'], ["browser_click", '{"ref":"a:3"}']]);
    expect(new Set(got.map(([id]: any) => id)).size).toBe(2);
  });
  it.each([
    ["in pieces, by index", [[piece(0, "c1", "browser_click", "")], [piece(0, undefined, undefined, '{"ref":')], [piece(1, "c2", "browser_type", '{"text"')], [piece(0, undefined, undefined, '"a:2"}')], [piece(1, undefined, undefined, ':"x"}')]]],
    ["id and name on every piece", [[piece(0, "c1", "browser_click", '{"ref":')], [piece(0, "c1", "browser_click", '"a:2"}')], [piece(1, "c2", "browser_type", '{"text"')], [piece(1, "c2", "browser_type", ':"x"}')], [piece(1, "c2", "browser_type", "")]]],
    ["a new id on every piece", [[piece(0, "c1", "browser_click", "")], [piece(0, "x9", "browser_click", '{"ref":')], [piece(0, "x8", "browser_click", '"a:2"}')], [piece(1, "c2", "browser_type", '{"text":"x"}')]]],
  ])("other endpoints as before: %s", async (_label, chunks) => {
    expect(await calls(chunks)).toEqual([["c1", "browser_click", '{"ref":"a:2"}', undefined], ["c2", "browser_type", '{"text":"x"}', undefined]]);
  });
  it("without ids, another name begins another call, and blanks after a call do not", async () => {
    const got = await calls([[piece(0, undefined, "browser_click", '{"ref":"a:2"}')], [piece(0, undefined, "browser_click", "\n")], [piece(0, undefined, "browser_snapshot", "")], [piece(0, undefined, undefined, '{"tabId":7}')]]);
    expect(got.map(([, name, args]: any) => [name, args.trim()])).toEqual([["browser_click", '{"ref":"a:2"}'], ["browser_snapshot", '{"tabId":7}']]);
  });
  it("a chat that already holds a glued call can go on", async () => {
    const glued = { role: "assistant", content: null, tool_calls: [{ id: "c", type: "function", function: { name: "browser_typebrowser_click", arguments: '{"text":"x"}{"ref":"a:2"}' } }, { id: "d", type: "function", function: { name: "browser_click", arguments: '{"ref":"a:3"}' } }] };
    const messages = [{ role: "user", content: "Go" }, glued, { role: "tool", tool_call_id: "c", content: "{}" }];
    const fetchMock = vi.fn(async (_url: string, _init: any) => new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content: "Hi" } }] })));
    vi.stubGlobal("fetch", fetchMock);
    await complete({ ...settings, stream: false }, "key", messages, [], new AbortController().signal);
    const body = await bodyJson(fetchMock.mock.calls[0][1].body);
    expect(body.messages[1].tool_calls.map((call: any) => call.function.arguments)).toEqual(["{}", '{"ref":"a:3"}']);
    expect(glued.tool_calls[0].function.arguments).toContain("}{");
    expect(sendable(messages)[1]).toBe(sendable(messages)[1]);
  });
});
it("the answer check sees a long answer whole, and is told where a huge one was shortened", () => {
  const text = (answer: string) => checkRequest("Find models", answer, "")[1].content as string;
  const answer = `${"word ".repeat(1200)}THE END`;
  expect(text(answer)).toContain(answer);
  const huge = text(`START ${"x".repeat(90_000)} THE END`);
  expect(huge).toContain("START"); expect(huge).toContain("THE END"); expect(huge).toContain("The text itself is complete.");
});
