import { afterEach, describe, expect, it, vi } from "vitest";
import { World, browserStandIn, type ModelCall, type ModelReply } from "./family-world";

// Sessions working together, in the real worker: runtime.ts, family.ts, store.ts and the engine are the shipped ones.
// Only Chrome, the disk and the model are stand-ins, and a seed decides the order in which they answer. Main sessions
// start others, write, wait and stop at random, the user steps in, and the worker is killed at random moments.
// To see one order again: STRESS_SEED=123 npx vitest run extension-core/tests/family-stress.test.ts
// To try more of them:    STRESS_RUNS=5000 (STRESS_FROM=1) npx vitest run extension-core/tests/family-stress.test.ts
vi.mock("../../extension-src/browser.js", () => browserStandIn());
vi.mock("../catalogue", async (original) => ({
  ...(await original<typeof import("../catalogue")>()),
  ModelCatalogue: class { init = async () => {}; reload = async () => {}; flush = async () => {}; resolve = async () => null; peek = () => null; learn() {} },
}));
afterEach(() => World.done());

type Result = { from: string; text: string };
type Say = { token: string; by: string; to: string; reply: boolean; call: string; at: number; sent?: number };
/** What one session has been shown, read from the messages of its newest model request. */
type View = { at: number; says: string[]; results: Result[]; tools: Map<string, any>; users: string[] };

const tokens = (text: string, kind: string) => [...text.matchAll(new RegExp(`${kind}#\\d+#`, "g"))].map(([token]) => token);
const PEER = /\[Rove\] From another session (that has ended\. Its result:|in Rove, a message:)\n<<<\nFrom: .*? — (J\d+) .*\n([\s\S]*?)\n>>>/g;

function read(messages: any[], at: number): View {
  const view: View = { at, says: [], results: [], tools: new Map(), users: [] };
  for (const message of messages) {
    const text = typeof message.content === "string" ? message.content : "";
    if (message.role === "user") {
      view.users.push(...tokens(text, "usr"));
      for (const [, what, from, body] of text.matchAll(PEER))
        if (what.startsWith("in Rove")) view.says.push(...tokens(body, "say")); else view.results.push({ from, text: body });
    }
    if (message.role !== "tool") continue;
    let value: any; try { value = JSON.parse(text); } catch { value = {}; }
    view.tools.set(message.tool_call_id, value);
    // What a wait hands over is a result like any other.
    for (const one of value.sessions ?? [])
      if (["done", "failed", "stopped"].includes(one.status) && !one.reported) view.results.push({ from: one.task.split(" ")[0], text: one.answer ?? one.error ?? one.status });
  }
  return view;
}

type Report = { seed: number; wrong: string[]; count: Record<string, number>; log: string[] };

async function play(seed: number): Promise<Report> {
  const limited = seed % 7 === 0;
  const world = new World(seed, { maxAtOnce: 1 + (seed % 5), maxSessions: 0, maxSessionRestarts: limited ? 1 : 0 });
  const { chance, pick } = world;
  const wrong: string[] = [], log: string[] = [];
  const note = (line: string) => log.push(`${world.steps} ${line}`);
  const count: Record<string, number> = { sessions: 0, turns: 0, messages: 0, results: 0, stops: 0, after: 0, kills: 0, waits: 0 };
  let last = 0, budget = 14 + Math.floor(world.random() * 14), closing = false;
  const views = new Map<string, View>(), begun = new Set<string>();
  const says: Say[] = [];
  const starts: { job: string; by: string; kind: string; after: string[]; call: string; at: number }[] = [];
  const stopped: { job: string; by: string; call?: string; at: number; done?: number; over?: number; lifted: Set<string> }[] = [];
  const asked: { job: string; token: string; answer: ReturnType<World["ask"]>; at: number }[] = [];
  const opened: { job: string; call: string }[] = [];
  const runOf = (job: string) => world.saved().find((run: any) => run.prompt.startsWith(`${job} `));
  const jobOf = (id: string) => world.saved().find((run: any) => run.id === id)?.prompt.split(" ")[0] as string | undefined;
  /** A session and its subs at every depth, as far as they had been asked for by then. */
  const treeOf = (job: string, until: number): string[] => [job, ...starts.filter((one) => one.by === job && one.kind === "sub" && one.at <= until).flatMap((one) => treeOf(one.job, until))];
  /** The stops that took this session too. One asked for just before the stop was through may or may not be in it. */
  const stopsOf = (job: string, surely = false) => stopped.filter((stop) => treeOf(stop.job, surely ? stop.at : stop.over ?? Infinity).includes(job));
  // The names other sessions see stop before the marker at the end, so it says whose conversation this is.
  const prompt = (job: string) => `${job} ${"work ".repeat(13)}job#${job.slice(1)}#`;

  world.model = ({ messages, tools }: ModelCall): ModelReply => {
    const opening = messages.find((message) => message.role === "user").content as string;
    const job = `J${tokens(opening, "job").at(-1)!.slice(4, -1)}`;
    const view = read(messages, world.steps), before = views.get(job);
    const fresh = [...view.says.filter((one) => !before?.says.includes(one)), ...view.users.filter((one) => !before?.users.includes(one))];
    const news = view.results.length - (before?.results.length ?? 0);
    // Begun as planned, not written to after it was told that it would not start.
    if (!views.has(job) && messages.filter((message) => message.role !== "system").length === 1) begun.add(job);
    views.set(job, view);
    // Stopped, it stays so until something new is asked of it.
    for (const one of says) if (one.by === job && view.tools.has(one.call)) one.sent ??= world.steps;
    for (const stop of stopped) if (stop.by === job && view.tools.has(stop.call!) && !stop.over) { stop.over = world.steps; if (view.tools.get(stop.call!).stopped) stop.done = world.steps; }
    for (const stop of stopsOf(job, true)) {
      if (news || fresh.some((token) => token.startsWith("usr") || (says.find((say) => say.token === token)?.sent ?? Infinity) >= stop.at)) stop.lifted.add(job);
      if (stop.done !== undefined && !stop.lifted.has(job) && !(before && before.at >= stop.done)) wrong.push(`${job} went on by itself after it was stopped`);
    }
    const reply = say(job, view, tools);
    note(`${job} sees ${[...fresh, ...view.results.slice(before?.results.length ?? 0).map((one) => `${one.from}: ${one.text.slice(0, 50)}`)].join(", ") || "nothing new"} -> ${reply.content ?? reply.error ?? reply.calls!.map((call) => `${call.name.split("_")[0]} ${JSON.stringify({ ...call.args, prompt: call.args.prompt?.split(" ")[0] })}`).join(" + ")}`);
    if (!reply.calls) count.turns++;
    return reply;
  };
  const say = (job: string, view: View, tools: string[]): ModelReply => {
    const calls: NonNullable<ModelReply["calls"]> = [];
    const mine = starts.filter((one) => one.by === job).flatMap((one) => { const made = view.tools.get(one.call); return made?.session ? [{ ...one, handle: made.session as string }] : []; });
    const from = starts.find((one) => one.job === job)?.by;
    for (let more = Math.floor(world.random() * 4); !closing && budget > 0 && more > 0; more--) {
      budget--;
      const call = `c${++last}`, does = world.random();
      if (does < 0.38 && tools.includes("start_session")) {
        const kind = chance(0.88) ? "sub" : "separate", made = `J${++last}`;
        const after = mine.filter((one) => one.kind === "sub" && chance(0.35));
        starts.push({ job: made, by: job, kind, after: after.map((one) => one.job), call, at: world.steps });
        count.sessions++; if (after.length) count.after++;
        calls.push({ id: call, name: "start_session", args: { prompt: prompt(made), kind, ...(after.length ? { after: after.map((one) => one.handle) } : {}) } });
      } else if (does < 0.68 && tools.includes("message_session")) {
        const others = world.saved().filter((run: any) => !run.prompt.startsWith(`${job} `));
        const target = from && chance(0.35) ? { name: "main", job: from } : mine.length && chance(0.7) ? pick(mine.map((one) => ({ name: one.handle, job: one.job })))
          : others.length ? pick(others.map((run: any) => ({ name: run.id.slice(0, 8), job: jobOf(run.id)! }))) as { name: string; job: string } : undefined;
        if (!target) continue;
        const token = `say#${++last}#`, reply = chance(0.4);
        says.push({ token, by: job, to: target.job, call, at: world.steps, reply: reply || starts.some((one) => one.job === target.job && one.by === job && one.kind === "sub") });
        count.messages++;
        calls.push({ id: call, name: "message_session", args: { session: target.name, message: token, ...(reply ? { reply } : {}) } });
      } else if (does < 0.8 && tools.includes("wait_for_sessions")) {
        count.waits++;
        calls.push({ id: call, name: "wait_for_sessions", args: { seconds: pick([0, 1, 20, 300]) } });
      } else if (does < 0.86 && tools.includes("stop_session") && mine.some((one) => one.kind === "sub")) {
        const target = pick(mine.filter((one) => one.kind === "sub"));
        stopped.push({ job: target.job, by: job, call, at: world.steps, lifted: new Set() });
        count.stops++;
        calls.push({ id: call, name: "stop_session", args: { session: target.handle } });
      } else if (does >= 0.86) {
        opened.push({ job, call });
        calls.push({ id: call, name: "browser_navigate", args: { url: `https://site${last}.test/`, newTab: true } });
      }
    }
    if (calls.length) return { calls };
    if (!closing && chance(0.06)) return { error: `broken ans#${++last}#` };
    return { content: `ans#${++last}#` };
  };
  /** The user writes in a session: a new one, or one that is there. */
  const write = (job?: string) => {
    const token = `usr#${++last}#`, run = job && runOf(job);
    if (job && !run) return;
    const name = job ?? `J${last}`;
    asked.push({ job: name, token, at: world.steps, answer: run ? world.ask(`/api/runs/${run.id}/messages`, "POST", { message: token, tabId: null }) : world.ask("/api/runs", "POST", { prompt: `${prompt(name)} ${token}`, tabId: null }) });
    if (!job) count.sessions++;
    note(`user writes ${token} to ${name}`);
  };
  const quiet = async (limit = 30_000) => {
    for (let i = 0; i < limit; i++) if (!(await world.step(4_000_000))) return true;
    wrong.push("it never came to rest");
    return false;
  };

  await world.boot();
  const mains = 1 + (seed % 2);
  for (let i = 0; i < mains; i++) write();
  let life = chance(0.6) ? 20 + Math.floor(world.random() * 900) : Infinity;
  while (await world.step(4_000_000)) {
    if (world.steps > 60_000) { wrong.push("it never came to rest"); break; }
    if (world.steps >= life) {
      note("--- the worker is killed ---");
      count.kills++;
      world.kill();
      await world.boot();
      life = chance(0.4) ? world.steps + 20 + Math.floor(world.random() * 900) : Infinity;
    } else if (budget > 0 && chance(0.004) && world.disk.size) {
      const runs = world.saved();
      if (!runs.length) continue;
      const run: any = pick(runs), job = run.prompt.split(" ")[0];
      if (["completed", "failed", "stopped"].includes(run.status)) write(job);
      else if (chance(0.5)) {
        note(`user stops ${job}`);
        const answer = world.ask(`/api/runs/${run.id}/stop`, "POST"), at = world.steps;
        const stop = { job, by: "user", at, done: undefined as number | undefined, over: undefined as number | undefined, lifted: new Set<string>() };
        stopped.push(stop); count.stops++;
        for (let i = 0; i < 400 && answer.ok === undefined && world.steps < life && await world.step(); i++);
        if (answer.ok) stop.done = stop.over = world.steps; else if (answer.ok === false) stopped.splice(stopped.indexOf(stop), 1);
      }
    }
  }

  // Everything is at rest. Nothing may be left lying that should have gone on by itself.
  const state = await world.rpc("/api/state");
  await quiet();
  const runs = world.saved();
  const live = new Map<string, any>(state.runs.map((run: any) => [run.id, run]));
  for (const run of runs) {
    const job = run.prompt.split(" ")[0];
    if (live.get(run.id)?.status !== run.status) wrong.push(`${job} is ${live.get(run.id)?.status}, but saved as ${run.status}`);
    if (["running", "awaiting_approval"].includes(run.status)) wrong.push(`${job} is still ${run.status}`);
    if (run.status === "queued") wrong.push(`${job} is queued for good`);
    const children = starts.some((one) => one.by === job && runOf(one.job));
    const waits = run.endedBy === "user" || (run.endedBy === "restart" && children) || limited;
    const unread = run.mail?.filter((message: any) => !message.held).length;
    if (unread && !waits) wrong.push(`${job} has ${unread} unread and does not go on`);
    if (run.mail?.some((message: any) => message.held) && !stopsOf(job).length && begun.has(job)) wrong.push(`${job} was not stopped, but its messages are left lying`);
    const ids = world.events(run.id).map((event: any) => event.id);
    if (ids.some((id: number, index: number) => id !== index + 1) || (ids.at(-1) ?? 0) !== run.lastEventId) wrong.push(`${job} has a gap in its history`);
  }
  // Then the user writes once in each, and each is shown all it ever got.
  closing = true;
  note("=== closing ===");
  for (const run of runs) {
    if (run.status === "queued") continue;
    const job = run.prompt.split(" ")[0];
    write(job);
    if (!(await quiet())) break;
    if (!asked.at(-1)!.answer.ok) wrong.push(`${job} cannot go on: ${asked.at(-1)!.answer.error}`);
  }

  const twice = (list: string[]) => list.filter((one, index) => list.indexOf(one) !== index);
  for (const [job, view] of views) {
    for (const token of twice(view.says)) wrong.push(`${job} got ${token} twice`);
    for (const token of twice(view.users)) wrong.push(`${job} got ${token} twice`);
    for (const token of twice(view.results.flatMap((one) => tokens(one.text, "ans")))) wrong.push(`${job} got the result ${token} twice`);
    count.results += view.results.length;
  }
  for (const { job, token, answer } of asked) if (answer.ok && !views.get(job)?.users.includes(token)) wrong.push(`${job} lost the user's ${token}`);
  const owed: { to: string; from: string; asks?: string; why: string }[] = [];
  for (const { token, by, to, reply, call } of says) {
    if (!views.get(by)?.tools.get(call)?.sent) continue; // Refused, or cut off before it was sent.
    if (!views.get(to)?.says.includes(token)) wrong.push(`${to} lost ${token} from ${by}`);
    else if (reply) owed.push({ to: by, from: to, asks: token, why: token });
  }
  for (const { job, by, kind, after, call } of starts) {
    if (!views.get(by)?.tools.get(call)?.session) continue;
    if (!runOf(job)) { wrong.push(`${job}, started by ${by}, is gone`); continue; }
    if (kind === "sub") owed.push({ to: by, from: job, why: "start" });
    if (begun.has(job)) for (const dep of after) if (!views.get(job)!.results.some((one) => one.from === dep)) wrong.push(`${job} started without the result of ${dep}`);
  }
  // A result is owed for a start and for a message that asks for one: that of the very turn that read it. Not when the
  // session was stopped by the one that started it (or with it): that is silent. One that was cut off says so.
  for (const { to, from, asks, why } of owed) {
    if (stopsOf(from).some((stop) => !(stop.by === "user" && stop.job === from))) continue;
    const turns = world.events(runOf(from).id).reduce<any[][]>((all, event: any) => {
      all.at(-1)!.push(event);
      if (event.type === "status" && !["running", "awaiting_approval"].includes(event.data.status)) all.push([]);
      return all;
    }, [[]]);
    const turn = asks ? turns.find((events) => events.some((event) => event.type === "user_message" && event.data.message === asks)) : begun.has(from) ? turns[0] : undefined;
    const said = turn?.findLast((event) => event.type === "assistant" || event.type === "error"), ended = turn?.at(-1)?.data;
    const [answer] = ended?.status === "completed" || (said?.type === "error" && !ended.message?.startsWith("Chrome interrupted")) ? tokens(said?.data.content ?? said?.data.message ?? "", "ans") : [];
    const got = views.get(to)!.results.filter((one) => one.from === from);
    if (!got.some((one) => (answer ? one.text.includes(answer) : /did not (finish|start)|^(Chrome interrupted it|The user stopped it|stopped$|failed$)/.test(one.text)))) wrong.push(`${to} never got ${answer ?? "word"} of ${from} (${why})`);
  }
  // Its tabs stay with it: every page it opened is listed.
  for (const { job, call } of opened) {
    const tab = views.get(job)?.tools.get(call)?.tabId, run = runOf(job);
    if (tab && !run.tabs?.some((one: any) => one.tabId === tab)) wrong.push(`${job} lost its tab ${tab}`);
  }
  World.done();
  return { seed, wrong: [...new Set(wrong)], count, log };
}

const env = (name: string) => Number(process.env[name]) || undefined;
describe("sessions working together, in random orders", () => {
  it("loses nothing and delivers nothing twice", async () => {
    const one = env("STRESS_SEED"), from = one ?? env("STRESS_FROM") ?? 1, runs = one ? 1 : env("STRESS_RUNS") ?? 150;
    const failed: Report[] = [], total: Record<string, number> = {}, kinds = new Map<string, number[]>();
    for (let seed = from; seed < from + runs; seed++) {
      const report = await play(seed);
      if (one) console.log(report.log.join("\n"));
      for (const [what, times] of Object.entries(report.count)) total[what] = (total[what] ?? 0) + times;
      if (report.wrong.length) failed.push(report);
      for (const kind of new Set(report.wrong.map((what) => what.replace(/\d+/g, "N")))) kinds.set(kind, [...(kinds.get(kind) ?? []), seed]);
    }
    if (one || env("STRESS_RUNS")) {
      console.log(`${failed.length} of ${runs} orders failed.`, JSON.stringify(total));
      for (const [kind, seeds] of [...kinds].sort((a, b) => b[1].length - a[1].length)) console.log(`${seeds.length}x ${kind}: ${seeds.slice(0, 8).join(" ")}`);
    }
    expect(failed.slice(0, 5).map(({ seed, wrong }) => ({ seed, wrong }))).toEqual([]);
  }, 3_600_000);
});

// One case each for what the random orders found.
describe("sessions working together, one case at a time", () => {
  type Part = ModelReply | ((shown: Record<string, any[][]>, asked: Set<string>) => ModelReply | undefined | false);
  const times = (text: string, word: string) => text.split(word).length - 1;
  // The name at the end is not in what other sessions are shown of the task.
  const task = (name: string) => `${name} ${"works ".repeat(12)}@${name}@`;
  const start = (name: string, more: object = {}) => ({ id: `start ${name}`, name: "start_session", args: { prompt: task(name), kind: "sub", ...more } });
  const write = (session: string, message: string, more: object = {}) => ({ id: `write ${message}`, name: "message_session", args: { session, message, ...more } });
  const open = (url: string) => ({ id: `open ${url}`, name: "browser_navigate", args: { url, newTab: true } });

  /** A world where the model plays a part for each session, one reply after the other. A reply that is a function may
   *  hold it up by giving nothing, until others have been shown enough or their model has been asked. After its last reply a session answers "Fine.". */
  async function stage(parts: Record<string, Part[]>, settings: Record<string, unknown> = {}, seed = 1) {
    const world = new World(seed, { maxSessions: 0, maxSessionRestarts: 0, ...settings }), shown: Record<string, any[][]> = {}, asked = new Set<string>();
    const left = Object.fromEntries(Object.entries(parts).map(([name, list]) => [name, [...list]]));
    world.model = ({ messages }) => {
      const name = [...messages.find((message) => message.role === "user").content.matchAll(/^\w+ works .*@(\w+)@/gm)].at(-1)?.[1] as string | undefined;
      if (!name) return { content: "A summary." }; // Asked for by /compact, or a chat that has been.
      const next = left[name]?.[0] ?? { content: "Fine." }, reply = typeof next === "function" ? next(shown, asked.add(name)) : next;
      if (!reply) return undefined;
      left[name]?.shift();
      (shown[name] ??= []).push(messages);
      return reply;
    };
    await world.boot();
    const run = (name: string) => world.saved().find((one: any) => one.prompt.startsWith(name));
    const user = (name: string, message: string) => world.rpc(`/api/runs/${run(name).id}/messages`, "POST", { message, tabId: null });
    const began = world.ask("/api/runs", "POST", { prompt: task("Main"), tabId: null });
    /** Until nothing happens any more, or for so many steps. */
    const rest = async (steps = 5000) => { for (let i = 0; i < steps && await world.step(); i++); };
    const restart = async () => { world.kill(); await world.boot(); };
    /** All that a session has been shown, up to its newest step. */
    const told = (name: string) => (shown[name]?.at(-1) ?? []).filter((message) => message.role !== "assistant").map((message) => message.content).join("\n");
    return { world, shown, run, user, rest, restart, told, began };
  }

  it("a message to one that waits in line is read once", async () => {
    const { rest, told } = await stage({ Main: [{ calls: [start("Ann")] }, { calls: [write("s1", "in blue")] }], Ann: [{ content: "Blue it is." }] }, { maxAtOnce: 1 });
    await rest();
    expect(times(told("Ann"), "in blue")).toBe(1);
    expect(times(told("Main"), "Blue it is.")).toBe(1);
  });

  it("one that is stopped with a message unread stays stopped, and reads it once it is written to again", async () => {
    const { rest, run, shown, told, user } = await stage({
      Main: [{ calls: [start("Ann")] }, (_, asked) => asked.has("Ann") && { calls: [write("s1", "hurry"), { id: "stop", name: "stop_session", args: { session: "s1" } }] }],
      Ann: [({ Main }) => Main.length > 2 && { content: "Still here." }],
    });
    await rest();
    expect(run("Ann").status).toBe("stopped");
    expect(shown.Ann).toBeUndefined();
    await user("Ann", "Go on.");
    await rest();
    expect(times(told("Ann"), "hurry")).toBe(1);
  });

  it("a wait does not take what a session said before for the answer to a message it has not read, but waits for that", async () => {
    let asked = 0; // Ann is done, and has no place to go on in while Bob works. That takes a while.
    const { rest, told, shown } = await stage({
      Main: [{ calls: [start("Ann")] }, ({ Ann }) => Ann && { calls: [start("Bob", { kind: "separate" })] }, (_, asked) => asked.has("Bob") && { calls: [write("s1", "and in red?"), { id: "wait", name: "wait_for_sessions", args: { sessions: ["s1"], seconds: 600 } }] }],
      Ann: [{ content: "Blue costs 5." }, { content: "Red costs 7." }],
      Bob: [({ Main }) => Main.length > 2 && ++asked > 60 && { content: "Bob is done." }],
    }, { maxAtOnce: 2 });
    await rest();
    expect(times(told("Main"), "Blue costs 5.")).toBe(1);
    expect(shown.Main[3].find((message) => message.tool_call_id === "wait").content).toContain("Red costs 7.");
    expect(times(told("Main"), "Red costs 7.")).toBe(1);
  });

  it("one that did not start because another failed is not started by a message it was sent before", async () => {
    const { rest, run, shown, told } = await stage({
      Main: [{ calls: [start("Ann")] }, { calls: [start("Bob", { after: ["s1"] })] }, { calls: [write("s2", "in blue")] }],
      Ann: [({ Main }) => Main.length > 3 && { error: "No." }],
    });
    await rest();
    expect(told("Main")).toContain("s1 did not finish, so this did not start.");
    expect(run("Bob").status).toBe("stopped");
    expect(shown.Bob).toBeUndefined();
  });

  it("the main session hears that the user stopped one that had not begun", async () => {
    let done = false;
    const { world, rest, run, told } = await stage({ Main: [{ calls: [start("Ann")] }, { calls: [start("Bob", { after: ["s1"] })] }], Ann: [() => done && { content: "Ann is done." }] });
    await world.until(() => world.disk.size && run("Bob"));
    await world.rpc(`/api/runs/${run("Bob").id}/stop`, "POST");
    done = true;
    await rest();
    expect(run("Bob")).toMatchObject({ status: "stopped", endedBy: "user" });
    expect(times(told("Main"), "The user stopped it.")).toBe(1);
  });

  it("one that is stopped before it answers does not give its earlier answer again", async () => {
    let again = false;
    const { world, rest, run, told } = await stage({
      Main: [{ calls: [start("Ann")] }, ({ Ann }) => Ann && { calls: [write("s1", "and in red?"), { id: "wait", name: "wait_for_sessions", args: { sessions: ["s1"], seconds: 600 } }] }],
      Ann: [{ content: "Blue costs 5." }, () => { again = true; return undefined; }],
    });
    await world.until(() => again);
    await world.rpc(`/api/runs/${run("Ann").id}/stop`, "POST");
    await rest();
    expect(run("Main").status).toBe("completed");
    expect(times(told("Main"), "Blue costs 5.")).toBe(1);
    expect(told("Main")).toContain('"status":"stopped"');
  });

  it("one that Chrome interrupted gets the results of what it starts later", async () => {
    let on = false;
    const { world, rest, restart, run, shown, told } = await stage({
      Main: [{ calls: [start("Ann")] }, { content: "Waiting." }, { calls: [write("s1", "go on")] }],
      Ann: [() => on && { calls: [start("Bob")] }], Bob: [({ Ann }) => Ann.length > 1 && { content: "Bob is done." }],
    });
    await world.until(() => shown.Main?.length === 2 && run("Ann")?.status === "running" && run("Main").status === "completed");
    await restart();
    on = true;
    await rest();
    expect(times(told("Ann"), "Bob is done.")).toBe(1);
  });

  it.each(["edits", "compacts"])("a message that comes in while the user %s the chat is not lost", async (what) => {
    let met = 0;
    for (let seed = 1; seed <= 30; seed++) {
      let now = false;
      const { world, rest, run, told, user } = await stage({
        Main: [{ calls: [start("Ann", { kind: "separate" })] }, () => now && { calls: [write("x1", "one more thing")] }],
      }, {}, seed);
      await world.until(() => world.disk.size && run("Ann")?.status === "completed");
      now = true;
      await rest(seed); // Some of these meet in the middle.
      const chat = `/api/runs/${run("Ann").id}`;
      const answer = what === "edits" ? world.ask(`${chat}/messages`, "POST", { message: task("Ann"), editMessageId: 0, tabId: null }) : world.ask(`${chat}/compact`, "POST");
      await rest();
      if (!answer.ok) expect(answer.error).toContain("Stop the current response"); // The message had set it going already.
      else met++;
      await user("Ann", "And now?");
      await rest();
      expect([seed, times(told("Ann"), "one more thing")]).toEqual([seed, 1]);
    }
    expect(met).toBeGreaterThan(5);
  });

  it("starting sub-sessions does not start the count of them anew", async () => {
    const { rest, told } = await stage({ Main: ["Ann", "Bob", "Cy"].map((name) => ({ calls: [start(name)] })) }, { maxSessions: 2 });
    await rest();
    expect(times(told("Main"), "You have started enough sessions")).toBe(1);
  });

  it("a task that ends right after opening a tab still lists the tab", async () => {
    for (let seed = 1; seed <= 12; seed++) {
      const { rest, run } = await stage({ Main: [{ calls: [open("https://a.test/")] }] }, {}, seed);
      await rest();
      expect(run("Main").tabs).toMatchObject([{ url: "https://a.test/" }]);
    }
  });

  it("killed at any step, results, messages and what a session started with are there once afterwards", async () => {
    const wrong: string[] = [];
    let last = Infinity;
    for (let at = 5; at < last; at += 3) {
      const { world, rest, restart, run, user, told, began } = await stage({
        Main: [{ calls: [start("Ann")] }, { calls: [start("Bob", { after: ["s1"], copy: true }), write("s2", "note for Bob"), { id: "wait", name: "wait_for_sessions", args: { sessions: ["s1"] } }] }, { content: "Waiting." }],
        Ann: [{ content: "Ann is done." }], Bob: [{ content: "Bob is done." }],
      });
      await rest(at);
      if (world.steps < at) last = at; // It was all over by then.
      if (!began.ok) continue;
      await restart();
      await rest();
      const before = world.saved().map((one: any) => one.prompt.split(" ")[0]);
      for (const name of before) { await user(name, "Go on."); await rest(); }
      const bad = (what: string) => wrong.push(`killed at ${at}: ${what}`);
      const ann = times(told("Main"), "Ann is done.") + times(told("Main"), "Chrome interrupted it");
      if (before.includes("Ann") && !ann) bad("the result of Ann is lost");
      for (const name of ["Ann", "Bob"]) if (times(told("Main"), `${name} is done.`) > 1) bad(`the result of ${name} came twice`);
      if (!before.includes("Bob") || /did not start/.test(told("Main"))) continue;
      if (times(told("Bob"), "Ann is done.") !== 1) bad(`Bob has the result of Ann ${times(told("Bob"), "Ann is done.")} times`);
      if (times(told("Bob"), "note for Bob") > 1) bad("Bob got its note twice");
      if (/"sent":true/.test(told("Main")) && !times(told("Bob"), "note for Bob")) bad("Bob never got its note");
      if (times(told("Bob"), "[Copied context") !== 1) bad("Bob lost what was copied for it");
    }
    expect(wrong).toEqual([]);
  }, 120_000);
});
