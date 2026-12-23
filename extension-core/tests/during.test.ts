import { afterEach, describe, expect, it, vi } from "vitest";
import { bodyJson } from "./body";
import { AgentEngine } from "../agent";
import { getModelTools } from "../surface";
import { DEFAULT_SETTINGS } from "../../shared/defaults";
import type { BrowserTransport, RunEvent, RunRecord } from "../../shared/types";

// Messages sent while a task runs, going on after an interruption, and tasks that start others.
afterEach(() => vi.unstubAllGlobals());
const call = (id: string, name: string, args: any) => ({ id, type: "function", function: { name, arguments: JSON.stringify(args) } });
const response = (content: string | null, tool_calls?: any[]) =>
  new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content, ...(tool_calls ? { tool_calls } : {}) } }] }));
async function until(predicate: () => boolean) {
  for (const end = Date.now() + 3000; !predicate(); await new Promise((resolve) => setTimeout(resolve, 5)))
    if (Date.now() > end) throw new Error("Timed out");
}
/** A reply is a response, or "hang": a request that ends only when it is given up. */
function setup(replies: (Response | "hang")[], act: (action: string, args: any) => any = () => ({ tabId: 7, pageChange: { addedText: ["ok"] } })) {
  const fetchMock = vi.fn((_url: string, init: any) => {
    const reply = replies.shift() ?? response("Nothing left.");
    if (reply !== "hang") return Promise.resolve(reply);
    return new Promise((_resolve, reject) => init.signal.addEventListener("abort", () => reject(init.signal.reason)));
  });
  vi.stubGlobal("fetch", fetchMock);
  const execute = vi.fn(async (action: string, args: any) => act(action, args));
  const events: RunEvent[] = [];
  const engine = new AgentEngine({
    transport: { execute, status: () => ({ connected: true, tabs: [] }) } as unknown as BrowserTransport,
    getSettings: () => ({ ...structuredClone(DEFAULT_SETTINGS), model: "test", contextWindow: 1048576, stream: false, checkAnswers: false, vision: false }),
    getApiKey: () => "", emit: (_run, event) => events.push(event), save: () => {},
  });
  const sent = async (n: number) => (await bodyJson(fetchMock.mock.calls[n][1].body)).messages as any[];
  const waiting = () => events.findLast((event) => event.type === "waiting_messages")?.data.items;
  return { engine, events, execute, fetchMock, sent, waiting };
}
const recordOf = (run: RunRecord, events: RunEvent[]) => ({ ...run, events }) as RunRecord;

describe("a message sent while a task runs", () => {
  it("gives up the request under way and goes on with the message in view", async () => {
    const ctx = setup(["hang", response("Only the red ones: 3.")]);
    const run = ctx.engine.start("Count the bikes.", 7);
    await until(() => ctx.fetchMock.mock.calls.length === 1);
    ctx.engine.send(run.id, "Only the red ones.");
    await until(() => !ctx.engine.activeRunId);
    const messages = await ctx.sent(1);
    expect(messages.map((message) => message.role)).toEqual(["system", "user", "user"]);
    expect(messages.at(-1).content).toMatch(/^Only the red ones\.\n\n\[Rove\] The user sent this while you were working\./);
    expect(ctx.events.filter((event) => event.type === "user_message").map((event) => event.data)).toEqual([{ message: "Only the red ones.", during: true }]);
    expect(ctx.events.filter((event) => event.type === "status").map((event) => event.data.status)).toEqual(["running", "completed"]);
    expect(ctx.waiting()).toEqual([]);
  });
  it("lets the action under way finish, leaves out the calls after it, and answers every call", async () => {
    let finish!: () => void;
    const ctx = setup([response(null, [call("a", "browser_click", { ref: "1" }), call("b", "browser_click", { ref: "2" })]), response("Done.")],
      (action) => action === "browser_screenshot" ? { tabId: 7 } : new Promise((resolve) => (finish = () => resolve({ tabId: 7, pageChange: { addedText: ["First"] } }))));
    const run = ctx.engine.start("Do both.", 7);
    await until(() => ctx.execute.mock.calls.length === 1);
    ctx.engine.send(run.id, "Not the second one!");
    expect(ctx.waiting()).toMatchObject([{ message: "Not the second one!", when: "now" }]);
    finish();
    await until(() => !ctx.engine.activeRunId);
    expect(ctx.execute.mock.calls.filter(([action]) => action === "browser_click")).toHaveLength(1);
    const messages = await ctx.sent(1);
    expect(messages.slice(-4).map((message) => message.role)).toEqual(["assistant", "tool", "tool", "user"]);
    expect(messages.at(-2).content).toContain("Not run: the user has just sent a new message");
  });
  it("one left for later becomes the next turn of the same task, in order, with a fresh step limit", async () => {
    const ctx = setup([response("Found it."), response("Second done."), response("Third done.")]);
    const run = ctx.engine.start("Find the price.", 7);
    ctx.engine.send(run.id, "Then check the stock.", "next");
    ctx.engine.send(run.id, "Then the reviews.", "next");
    await until(() => !ctx.engine.activeRunId);
    expect(ctx.fetchMock).toHaveBeenCalledTimes(3);
    expect((await ctx.sent(1)).at(-1).content).toMatch(/^Then check the stock\.\n\n\[Rove\] The user left this for when the task above was done/);
    expect((await ctx.sent(2)).at(-2)).toMatchObject({ role: "assistant", content: "Second done." });
    expect(ctx.events.filter((event) => event.type === "status").map((event) => event.data.status)).toEqual(["running", "completed"]);
  });
  it("can be taken back, or sent right away after all", async () => {
    const ctx = setup(["hang", response("Ok.")]);
    const run = ctx.engine.start("Work.", 7);
    await until(() => ctx.fetchMock.mock.calls.length === 1);
    const first = ctx.engine.send(run.id, "One", "next"), second = ctx.engine.send(run.id, "Two", "next");
    ctx.engine.changeWaiting(run.id, first.id, "remove");
    ctx.engine.changeWaiting(run.id, second.id, "now");
    await until(() => !ctx.engine.activeRunId);
    const text = JSON.stringify(await ctx.sent(1));
    expect(text).toContain("Two");
    expect(text).not.toContain("One");
    expect(() => ctx.engine.changeWaiting(run.id, second.id, "now")).toThrow("not active");
  });
  it("gives back what it never got to when the task is stopped, and a follow-up goes on with the task", async () => {
    const ctx = setup(["hang", response("Went on.")]);
    const run = ctx.engine.start("Fill in the long form.", 7);
    await until(() => ctx.fetchMock.mock.calls.length === 1);
    ctx.engine.send(run.id, "And send it.", "next");
    ctx.engine.stop(run.id);
    expect(ctx.events.at(-1)?.data).toMatchObject({ status: "stopped", unsent: ["And send it."], unseen: false });
    ctx.engine.continue(recordOf(run, [...ctx.events]), "Use my work address.", 7);
    await until(() => !ctx.engine.activeRunId);
    const messages = await ctx.sent(1);
    expect(JSON.stringify(messages)).toContain("Fill in the long form.");
    expect(messages.at(-1).content).toMatch(/interrupted the task above to say this.*carry on with that task/);
  });
  it("a message as the last answer comes in is not lost", async () => {
    let answer!: (value: Response) => void;
    const ctx = setup([response("Seen both.")]);
    ctx.fetchMock.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)) as any);
    const run = ctx.engine.start("Work.", 7);
    await until(() => ctx.fetchMock.mock.calls.length === 1);
    answer(response("First answer."));
    ctx.engine.send(run.id, "Wait, one more thing.");
    await until(() => !ctx.engine.activeRunId);
    expect(JSON.stringify(await ctx.sent(1))).toContain("Wait, one more thing.");
  });
});
describe("tasks that start others, and finished ones", () => {
  it("a root task offers start_session and find_sessions; a level-3 sub does not offer start_session", async () => {
    const ctx = setup([response(null, [call("a", "start_session", { prompt: "Compare the desks.", kind: "sub" })]), response("Started it."), response("Hi.")], (action) => (action === "start_session" ? { session: "s1", id: "r2", status: "working" } : {}));
    ctx.engine.start("Go on, and start a separate task that compares desks.", 7);
    await until(() => !ctx.engine.activeRunId);
    expect(ctx.execute).toHaveBeenCalledWith("start_session", { prompt: "Compare the desks.", kind: "sub" }, expect.anything());
    expect(ctx.fetchMock).toHaveBeenCalledTimes(2);
    ctx.engine.start("Compare the desks.", undefined, "child", [], { startedBy: "parent", kind: "sub", level: 3 });
    await until(() => !ctx.engine.activeRunId);
    const body = await bodyJson(ctx.fetchMock.mock.calls[2][1].body);
    expect(body.tools.map((tool: any) => tool.function.name)).not.toContain("start_session");
    expect(body.messages.at(-1).content).toContain("ask the user");
    expect(getModelTools(DEFAULT_SETTINGS).map((tool) => tool.name)).toContain("start_session");
    expect(getModelTools(DEFAULT_SETTINGS).map((tool) => tool.name)).toContain("find_sessions");
  });
  it.each([
    ["completed", {}, true], ["for a connected app", { quiet: true }, false],
  ] as const)("a finished task is unseen until looked at: %s", async (_label, origin, unseen) => {
    const ctx = setup([response("Done.")]);
    const run = ctx.engine.start("Work.", undefined, undefined, [], origin);
    await until(() => !ctx.engine.activeRunId);
    expect(run.unseen).toBe(unseen);
    expect(ctx.events.at(-1)?.data).toMatchObject({ status: "completed", unseen });
  });
});
