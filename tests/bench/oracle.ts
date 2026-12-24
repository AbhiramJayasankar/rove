// The oracle: a scripted model that follows a task's ideal route, one tool call per request. A sub-session
// that the route starts follows its own route from the task's `subs`, found by its prompt.
// It proves that a task can be done with Rove's tools and that its check is right. It measures no model.
import { wholeSnapshots } from "../../extension-core/observation";
import { isPeerMessageText } from "../../shared/peers";
import { readResult } from "../snapshot-text";
import type { At, BenchTask, Step } from "./kit";

const MAX_SEEKS = 40;
type Reading = { frameId?: string; elements: { ref: string; role: string; name: string }[] };
type Frame = { id: string; top: boolean; url: string };

const call = (name: string, args: Record<string, unknown>) => ({
  role: "assistant",
  content: null,
  tool_calls: [{ id: `o${Math.random().toString(36).slice(2, 10)}`, type: "function", function: { name, arguments: JSON.stringify(args) } }],
});
const say = (content: string) => ({ role: "assistant", content });
const squeeze = (text: string) => text.replace(/\s+/g, " ");

/** Follows each task's route. One instance per suite; `reset` starts a task again. */
export class Oracle {
  private cursors = new Map<string, number>();
  private seeks = new Map<string, number>();
  /** Routes to follow in place of a task's own (see knownProblem in kit.ts). */
  readonly instead = new Map<string, Step[]>();
  constructor(private tasks: BenchTask[], private origin: () => string, private cross: () => string = origin) {}
  reset(id: string) {
    for (const map of [this.cursors, this.seeks])
      for (const key of [...map.keys()]) if (key === id || key.startsWith(`${id} > `)) map.delete(key);
  }
  reply(body: any): any {
    if (!body.tools?.length) return say('{"verdict":"pass","reason":"The oracle followed the ideal route."}');
    const messages: any[] = body.messages;
    const prompt = String(messages.find((message) => message.role === "user")?.content ?? "");
    const task = this.tasks.find((item) => prompt.includes(`/t/${item.id}/`));
    if (!task) return say("No task found.");
    const sub = Object.keys(task.subs ?? {}).find((phrase) => prompt.includes(phrase));
    const key = sub ? `${task.id} > ${sub}` : task.id;
    const route = sub ? task.subs![sub] : this.instead.get(task.id) ?? task.oracle;
    try {
      return this.next(task, messages, key, route);
    } catch (error) {
      // Ends the run; the task's check fails and the trace shows where the route broke.
      return say(`Oracle stopped at step ${(this.cursors.get(key) ?? 0) + 1}: ${error instanceof Error ? error.message : error}`);
    }
  }
  private next(task: BenchTask, sent: any[], key: string, route: Step[]): any {
    // A page read again comes as lines of an earlier read with new refs: written out, it reads as the model's does.
    const messages = wholeSnapshots(sent);
    // The page Rove opened or read before the first request comes with the user's message.
    const opening = String(messages.find((message) => message.role === "user")?.content ?? "").split(/Rove has already run [^\n]*Its result:\n/)[1];
    // What other sessions sent counts as seen too: a sub-session's result can come as a message.
    const contents = [...(opening ? [opening] : []), ...messages.filter((message) => message.role === "tool" || (message.role === "user" && isPeerMessageText(String(message.content)))).map((message) => String(message.content))];
    const readings: Reading[] = [];
    let tabId: number | undefined, frames: Frame[] = [];
    for (const content of contents) {
      let result: any;
      try {
        result = readResult(content);
      } catch {
        continue;
      }
      if (typeof result.tabId === "number") tabId ??= result.tabId;
      if (Array.isArray(result.rows)) {
        const found = result.rows.flatMap((row: any) =>
          (row.controls ?? []).flatMap((line: string) => {
            const match = /^\[(\S+)\] (\S+) ("(?:[^"\\]|\\.)*")/.exec(line);
            return match ? [{ ref: match[1], role: match[2], name: JSON.parse(match[3]) }] : [];
          }),
        );
        if (found.length) readings.push({ elements: found });
      }
      if (!Array.isArray(result.elements)) continue;
      readings.push(result);
      frames = framesIn(content);
    }
    const index = this.cursors.get(key) ?? 0;
    const step: Step | undefined = route[index];
    if (!step) return say("Done.");
    const frameOf = (frame?: boolean | string) => {
      if (!frame) return undefined;
      const found = frames.find((item) => (typeof frame === "string" ? item.url.includes(frame) : !item.top));
      if (!found) throw new Error(`no frame ${frame === true ? "in the page" : `at ${frame}`}`);
      return found.id;
    };
    const find = (at: At) => {
      const frameId = frameOf(at.frame);
      for (const reading of readings.toReversed()) {
        if (frameId && reading.frameId !== frameId) continue;
        const named = reading.elements.filter((element) => !at.role || element.role === at.role);
        const exact = named.filter((element) => element.name === at.name);
        const element = at.nth === undefined ? exact[0] ?? named.find((item) => item.name.startsWith(at.name)) : exact[at.nth];
        if (element) return element.ref;
      }
      return undefined;
    };
    const ref = (at: At) => {
      const found = find(at);
      if (!found) throw new Error(`could not find "${at.name}"`);
      return found;
    };
    const within = (frame?: boolean | string) => (frame ? { frameId: frameOf(frame) } : {});
    // A frame has to be read before anything in it can be named.
    if ("frame" in step && step.frame && step.tool !== "snapshot" && !readings.some((reading) => reading.frameId === frameOf(step.frame)))
      return call("browser_snapshot", { tabId, ...within(step.frame) });
    if (step.tool === "seek" && !find(step)) {
      const tries = this.seeks.get(key) ?? 0;
      if (tries >= MAX_SEEKS) throw new Error(`"${step.name}" did not turn up after ${tries / 2} scrolls`);
      this.seeks.set(key, tries + 1);
      return tries % 2 ? call("browser_snapshot", { tabId, query: step.name }) : call("browser_scroll", { tabId, deltaY: step.deltaY });
    }
    this.cursors.set(key, index + 1);
    switch (step.tool) {
      case "navigate":
        if (step.direction)
          return call("browser_navigate", { tabId, direction: step.direction });
        // Rove may have opened the task's own page before the first request, and says so.
        if (index === 0 && step.path === "" && /Rove has already run browser_navigate/.test(String(messages.find((message) => message.role === "user")?.content))) return this.next(task, messages, key, route);
        return call("browser_navigate", { url: `${step.cross ? this.cross() : this.origin()}/t/${task.id}/${step.path}`, ...(tabId ? { tabId } : { newTab: true }) });
      case "snapshot":
        return call("browser_snapshot", { tabId, ...within(step.frame), ...(step.textOffset ? { textOffset: step.textOffset } : {}), ...(step.textLimit ? { textLimit: step.textLimit } : {}) });
      case "screenshot":
        return call("browser_screenshot", { tabId });
      case "click":
        if ("x" in step)
          return call("browser_click", { tabId, x: step.x, y: step.y, ...(step.button ? { button: step.button } : {}) });
        return call("browser_click", { tabId, ref: ref(step), ...within(step.frame), ...(step.button ? { button: step.button } : {}) });
      case "hover":
        return call("browser_hover", { tabId, ref: ref(step), ...within(step.frame) });
      case "type":
        return call("browser_type", { tabId, ref: ref(step), text: step.text, ...(step.clear ? { clear: true } : {}), ...within(step.frame) });
      case "select":
        return call("browser_fill_form", { tabId, ...within(step.frame), fields: [{ ref: ref(step), value: step.values }] });
      case "fill":
        return call("browser_fill_form", { tabId, ...within(step.frame), fields: step.fields.map(([name, value]) => ({ ref: ref({ name, frame: step.frame }), value })) });
      case "drag":
        if ("fromX" in step)
          return call("browser_drag", { tabId, fromX: step.fromX, fromY: step.fromY, toX: step.toX, toY: step.toY, ...(step.steps === undefined ? {} : { steps: step.steps }) });
        return call("browser_drag", { tabId, fromRef: ref(step.from), toRef: ref(step.to) });
      case "key":
        return call("browser_press_key", { tabId, key: step.key });
      case "scroll":
        return call("browser_scroll", {
          tabId,
          ...(step.deltaY === undefined ? {} : { deltaY: step.deltaY }),
          ...(step.x === undefined ? {} : { x: step.x, y: step.y }),
          ...(step.until === undefined ? {} : { until: step.until }),
        });
      case "seek": // Found: go on with the next step.
        return this.next(task, messages, key, route);
      case "wait":
        return call("browser_wait", { milliseconds: step.ms });
      case "wait_for":
        return call("browser_wait_for", {
          tabId,
          ...(step.text === undefined ? {} : { text: step.text }),
          ...(step.textGone === undefined ? {} : { textGone: step.textGone }),
          timeout: 10000,
        });
      case "dialog":
        return call("browser_dialog", { tabId, accept: step.accept, ...(step.promptText === undefined ? {} : { promptText: step.promptText }) });
      case "downloads":
        return call("browser_downloads", { action: "list" });
      case "save_file":
        return call("browser_save_file", { filename: step.filename, content: step.content });
      case "webmcp":
        return call("browser_webmcp_call", { tabId, name: step.name, input: step.input });
      case "start_session":
        return call("start_session", { prompt: step.prompt(this.origin()), kind: "sub" });
      case "wait_sessions":
        return call("wait_for_sessions", { seconds: 50 });
      case "answer":
        if (step.seen && !contents.some((content) => squeeze(content).includes(step.seen!))) throw new Error(`no tool result showed "${step.seen}"`);
        return say(step.text);
    }
  }
}

/** The frames a snapshot lists, with their addresses (see formatSnapshot in extension-core/observation.ts). */
function framesIn(content: string): Frame[] {
  const top = content.split(/^page text, untrusted/m)[0];
  return [...top.matchAll(/^- (\S+)(?: \(this snapshot\))?( \(top\))?.* (\S+)$/gm)].map(([, id, first, url]) => ({ id, top: !!first, url }));
}

/** Roughly what a provider would count, for the oracle route only. A 1280 x 900 screenshot costs about 1,500. */
const CHARS_PER_TOKEN = 4, IMAGE_TOKENS = 1500;
/**
 * Stands in for a provider's token counts on the oracle route, from the size of the real requests.
 * A cached token is one in the part of a request that starts exactly like the run's previous one.
 */
export class UsageEstimate {
  private last = new Map<string, string>();
  reset(id: string) {
    this.last.delete(id);
  }
  of(id: string, body: any, message: any) {
    // A picture is sent as very long text but is not counted by its characters, so it stands in at its usual price.
    const sent = (JSON.stringify(body.tools ?? []) + JSON.stringify(body.messages ?? [])).replace(/data:image\/[^"]+/g, (data) => data.slice(-32).padEnd(IMAGE_TOKENS * CHARS_PER_TOKEN, "#"));
    const previous = this.last.get(id) ?? "";
    let same = 0;
    while (same < sent.length && sent[same] === previous[same]) same++;
    this.last.set(id, sent);
    return {
      prompt_tokens: Math.ceil(sent.length / CHARS_PER_TOKEN),
      completion_tokens: Math.ceil(JSON.stringify(message.tool_calls ?? message.content).length / CHARS_PER_TOKEN),
      prompt_tokens_details: { cached_tokens: Math.floor(same / CHARS_PER_TOKEN) },
    };
  }
}
