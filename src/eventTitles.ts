import type { RunEvent } from "../shared/types";
import { NAMED_REF } from "../shared/actionNotes";

export type Translate = (text: string, vars?: Record<string, string | number>) => string;
const plain: Translate = (text, vars) => (vars ? text.replace(/\{(\w+)\}/g, (m, key) => String(vars[key] ?? m)) : text);
/** Text from a page or a model, on one line and not too long. */
const short = (value: unknown, most = 60) => {
  const text = String(value ?? "").replace(/\s+/g, " ").trim();
  return text.length > most ? `${text.slice(0, most - 1).trimEnd()}…` : text;
};
/** What a tool call worked on, where the chat says so. */
export type Known = {
  /** Names of the controls it used, by the ref it gave. */
  names?: Record<string, string>;
  /** Title of the page it read. */
  page?: string;
};

/** What a tool call does, in words: which button, which field, which page. */
export function toolTitle(name: string, args: Record<string, any> = {}, t: Translate = plain, known: Known = {}): string {
  const nameOf = (ref: unknown) => {
    if (typeof ref !== "string") return "";
    return short(NAMED_REF.exec(ref)?.[2] ?? known.names?.[ref]);
  };
  const control = nameOf(args.ref);
  switch (name) {
    case "browser_type": {
      const text = short(args.text, 80);
      if (!text) return control ? t("Type into “{name}”", { name: control }) : t("Type text");
      return control ? t("Type “{text}” into “{name}”", { text, name: control }) : t("Type “{text}”", { text });
    }
    case "browser_navigate":
      try {
        const { hostname, pathname } = new URL(args.url);
        return t("Open {host}", { host: hostname + short(pathname.replace(/\/$/, ""), 40) });
      } catch {
        return t("Open page");
      }
    case "browser_snapshot":
      if (args.query) return t("Find “{text}” on the page", { text: short(args.query) });
      return known.page ? t("Read page: {name}", { name: short(known.page) }) : t("Read page");
    case "browser_screenshot":
      return known.page ? t("Capture screenshot: {name}", { name: short(known.page) }) : t("Capture screenshot");
    case "browser_click":
      return control ? t("Click “{name}”", { name: control }) : t("Click element");
    case "browser_hover":
      return control ? t("Point at “{name}”", { name: control }) : t("Hover element");
    case "browser_drag": {
      const from = nameOf(args.fromRef), to = nameOf(args.toRef);
      return from && to ? t("Drag “{name}” to “{to}”", { name: from, to }) : from ? t("Drag “{name}”", { name: from }) : t("Drag element");
    }
    case "browser_select": {
      const text = Array.isArray(args.values) ? short(args.values.join(", ")) : "";
      return text && control ? t("Select “{text}” in “{name}”", { text, name: control }) : text ? t("Select “{text}”", { text }) : t("Select option");
    }
    case "browser_fill_form": {
      const fields: any[] = Array.isArray(args.fields) ? args.fields : [];
      const names = fields.map((field) => nameOf(field?.ref)).filter(Boolean);
      return names.length ? t("Fill form: {name}", { name: short(names.join(", "), 80) })
        : fields.length ? t(fields.length === 1 ? "Fill {n} field" : "Fill {n} fields", { n: fields.length }) : t("Fill form");
    }
    case "browser_scroll":
      if (args.until) return t("Scroll until “{text}” shows", { text: short(args.until) });
      return args.deltaY > 0 ? t("Scroll down") : args.deltaY < 0 ? t("Scroll up") : t("Scroll page");
    case "browser_press_key":
      return args.key ? t("Press {key}", { key: short(args.key, 30) }) : t("Press key");
    case "browser_tabs":
      return t("List open tabs");
    case "browser_close_tab":
      return t("Close tab");
    case "browser_history":
      return args.direction === "back" ? t("Go back") : args.direction === "forward" ? t("Go forward") : args.direction === "reload" ? t("Reload the page") : t("Navigate history");
    case "browser_wait":
      return args.milliseconds > 0 ? t("Wait {time}", { time: tookText(args.milliseconds) }) : t("Wait");
    case "browser_wait_for":
      if (args.text) return t("Wait for “{text}”", { text: short(args.text) });
      if (args.textGone) return t("Wait until “{text}” is gone", { text: short(args.textGone) });
      return args.url ? t("Wait for the page {name}", { name: short(args.url) }) : t("Wait for page");
    case "browser_webmcp_tools":
      return t("List site tools");
    case "browser_webmcp_call":
      return args.name ? t("Use site tool: {name}", { name: short(args.name) }) : t("Use site tool");
    case "browser_downloads":
      return args.action === "cancel" ? t("Cancel a download") : t("Check downloads");
    case "browser_save_file":
      return args.filename ? t("Save {name}", { name: short(args.filename) }) : t("Save file");
    case "browser_dialog":
      return args.accept === true ? t("Accept the page's dialog") : args.accept === false ? t("Dismiss the page's dialog") : t("Handle dialog");
    case "browser_upload":
      return control ? t("Upload file to “{name}”", { name: control }) : t("Upload file");
    case "browser_logs":
      return t("Read console and network");
    case "browser_evaluate":
      return t("Run page script");
    case "browser_cdp":
      return args.method ? t("Run browser command: {name}", { name: short(args.method) }) : t("Run browser command");
    case "web_search":
      return args.query ? t("Search “{query}”", { query: short(args.query, 80) }) : t("Search the web");
    case "update_plan": {
      const now = Array.isArray(args.steps) ? args.steps.find((item: any) => item?.status === "in_progress")?.step : undefined;
      return now ? t("Update plan: {name}", { name: short(now, 80) }) : t("Update plan");
    }
    case "ask_user":
      return t("Ask a question");
    case "start_session":
      return args.prompt ? t("Start a session: {name}", { name: short(args.prompt, 80) }) : t("Start another session");
    case "find_sessions":
      return args.query ? t("Find sessions about {name}", { name: short(args.query) }) : t("Find sessions");
    case "read_session":
      return args.session ? t("Read session {name}", { name: short(args.session, 12) }) : t("Read a session");
    case "message_session":
      return args.session === "main" ? t("Write to the main session") : args.session ? t("Write to session {name}", { name: short(args.session, 12) }) : t("Write to a session");
    case "wait_for_sessions":
      return t("Wait for sessions");
    case "stop_session":
      return args.session ? t("Stop session {name}", { name: short(args.session, 12) }) : t("Stop a session");
  }
  return name || t("Tool");
}

/** How long something took: 40 ms, 1.3 s, 2 min 5 s. */
export function tookText(ms: number): string {
  if (ms < 100) return `${Math.max(0, Math.round(ms))} ms`;
  if (ms < 59_950) return `${(ms / 1000).toFixed(1)} s`;
  const seconds = Math.round(ms / 1000);
  return `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
}

/** A share as a percentage, rounded down, so that 100% means all of it. */
export const percentText = (share: number) => `${(Math.floor(share * 1000 + 1e-9) / 10).toLocaleString(undefined, { minimumFractionDigits: 1 })}%`;
/** How a request used the service's cache. */
export type CacheUse = {
  input: number;
  cached: number;
  /** Tokens the service had been sent before in this chat, or written itself, and read again: a miss. The rest of what
   *  it did not have cached was new. Undefined when there is nothing to compare with, as after compacting. */
  again?: number;
};
/** Tokens read again that the service could have had cached. Services keep a chat in blocks, of 128 or 512 tokens for
 *  example, and never have the last, unfilled one: a rest smaller than a block is no miss. What a service reports is a
 *  multiple of its block. */
export function missed({ cached, again = 0 }: CacheUse): number {
  let block = 128;
  while (cached > 0 && block < 2048 && cached % (block * 2) === 0) block *= 2;
  return again >= block ? again : 0;
}

/** What the rest of the chat says about one event. */
export type Facts = Known & {
  /** The tool call it is, or belongs to. */
  call?: RunEvent;
  failed?: boolean;
  /** How long the call, or the request to the model, took. */
  ms?: number;
  /** For a request to the model, when the service says what it had cached. */
  cache?: CacheUse;
};
const NOTHING: Facts = {};
const at = (event: RunEvent) => Date.parse(event.time);
/** The names in one result, by ref: page readings list controls, actions list new ones as text. */
function namesIn(value: any, into: Map<string, string>, depth = 0) {
  if (typeof value === "string") {
    const found = depth < 4 && value.length < 400 && /^\[([^\]\s]+)\] \w+ "([^"]+)"/.exec(value);
    if (found) into.set(found[1], found[2]);
    return;
  }
  if (!value || typeof value !== "object" || depth > 6) return;
  if (typeof value.ref === "string" && typeof value.name === "string" && value.name) into.set(value.ref, value.name);
  for (const item of Array.isArray(value) ? value : Object.values(value)) namesIn(item, into, depth + 1);
}

/** Reads a chat's events once and tells what each is about. Events are only ever added, so a longer list goes on
 *  from where the last one ended. What is known about an event keeps its object until it changes. */
export class EventFacts {
  private events: RunEvent[] = [];
  private facts = new Map<number, Facts>();
  private names = new Map<string, string>();
  private calls = new Map<string, RunEvent>();
  private requests = new Map<string, RunEvent>();
  private asked?: RunEvent;
  private waited = 0;
  /** Tokens the service holds after its last reply: that request and the reply. */
  private held?: number;

  of(event: RunEvent): Facts {
    return this.facts.get(event.id) ?? NOTHING;
  }
  read(events: RunEvent[]): this {
    const known = this.events.length;
    const goesOn = known <= events.length && (!known || (events[0] === this.events[0] && events[known - 1] === this.events[known - 1]));
    if (!goesOn) {
      this.facts = new Map();
      this.names = new Map();
      this.calls = new Map();
      this.requests = new Map();
      this.asked = undefined;
      this.waited = 0;
      this.held = undefined;
    }
    for (let i = goesOn ? known : 0; i < events.length; i++) this.add(events[i]);
    this.events = events;
    return this;
  }
  private cacheOf(usage: any, compare: boolean): { cache?: CacheUse } {
    const input = Number(usage?.prompt_tokens ?? usage?.input_tokens);
    const cached = usage?.prompt_tokens_details?.cached_tokens ?? usage?.input_tokens_details?.cached_tokens;
    if (!(input > 0) || typeof cached !== "number") return {};
    return { cache: { input, cached: Math.min(cached, input), ...(compare && this.held ? { again: Math.max(0, Math.min(this.held, input) - cached) } : {}) } };
  }
  private set(event: RunEvent, facts: Facts) {
    this.facts.set(event.id, { ...this.facts.get(event.id), ...facts });
  }
  private add(event: RunEvent) {
    const data = event.data ?? {};
    const request = `${data.step}:${data.attempt || 1}`;
    switch (event.type) {
      case "tool_call": {
        const refs = [data.args?.ref, data.args?.fromRef, data.args?.toRef, ...(Array.isArray(data.args?.fields) ? data.args.fields.map((field: any) => field?.ref) : [])];
        const names = Object.fromEntries(refs.flatMap((ref) => (this.names.has(ref) ? [[ref, this.names.get(ref)!]] : [])));
        this.set(event, { call: event, names });
        this.calls.set(data.callId, event);
        this.waited = 0;
        break;
      }
      case "tool_result": {
        const call = this.calls.get(data.callId);
        const page = data.result?.title;
        namesIn(data.result, this.names);
        if (!call || this.of(call).ms !== undefined) break;
        // Time spent waiting for the user's approval is not the tool's.
        const ms = Math.max(0, at(event) - at(call) - this.waited);
        const facts = { ms, ...(typeof page === "string" && page ? { page } : {}), ...(data.error ? { failed: true } : {}) };
        this.set(call, facts);
        this.set(event, { ...this.of(call) });
        this.waited = 0;
        break;
      }
      case "browser_observation":
      case "screenshot":
      case "notice":
        if (this.calls.has(data.callId)) this.set(event, { ...this.of(this.calls.get(data.callId)!), ms: data.durationMs });
        break;
      case "approval_required":
        this.asked = event;
        break;
      case "approval_decision":
        if (this.asked) this.waited += Math.max(0, at(event) - at(this.asked));
        this.asked = undefined;
        break;
      case "model_request":
        this.requests.set(request, event);
        break;
      case "model_response":
      case "model_error": {
        const from = this.requests.get(request);
        const ms = data.durationMs ?? (from ? at(event) - at(from) : undefined);
        this.set(event, { ms, ...(event.type === "model_error" ? { failed: true } : this.cacheOf(data.usage, true)) });
        if (event.type === "model_response" && data.usage) {
          const { usage } = data;
          // Hidden reasoning is often not sent back, so it does not count as something the service should still have.
          this.held = (Number(usage.prompt_tokens ?? usage.input_tokens) || 0) + (Number(usage.completion_tokens ?? usage.output_tokens) || 0)
            - (Number(usage.completion_tokens_details?.reasoning_tokens ?? usage.output_tokens_details?.reasoning_tokens) || 0);
        }
        if (from) this.set(from, { ms });
        break;
      }
      case "answer_check":
      case "context_compacted":
      case "summary_unused":
        this.set(event, { ms: data.durationMs, ...this.cacheOf(data.usage, event.type === "answer_check" && !!data.inChat) });
        // What follows a compacted chat is a new start.
        if (event.type === "context_compacted") this.held = undefined;
        break;
    }
  }
}

/** The actions a reply of the model asked for, in words. */
export function chosenActions(calls: any[], t: Translate): string {
  const names = [...new Set(calls.map((call) => toolTitle(call?.function?.name ?? call?.name ?? "", {}, t)))];
  return names.slice(0, 3).join(", ") + (names.length > 3 ? ` +${names.length - 3}` : "");
}
const count = (n: unknown) => new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(Number(n) || 0).replace("K", "k");

/** One record of the trace, in words. */
export function eventTitle(event: RunEvent, facts: Facts, t: Translate = plain): string {
  const data = event.data ?? {};
  const action = facts.call ? toolTitle(facts.call.data.name, facts.call.data.args, t, facts) : undefined;
  switch (event.type) {
    case "tool_call":
      return action ?? toolTitle(data.name, data.args, t);
    case "tool_result": {
      const name = action ?? toolTitle(data.name, {}, t);
      return data.error ? t("Failed: {name}", { name }) : data.result?.skipped ? t("Skipped: {name}", { name }) : t("Result: {name}", { name });
    }
    case "browser_observation":
      return action ? t("Page after: {name}", { name: action }) : t("Look at the page");
    case "screenshot":
      return data.title ? t("Picture of “{name}”", { name: short(data.title) }) : t("Picture of the page");
    case "model_request":
      return data.step == null ? t("Request to the model")
        : data.attempt > 1 ? t("Request {n} to the model, try {m}", { n: data.step, m: data.attempt }) : t("Request {n} to the model", { n: data.step });
    case "model_response": {
      const calls = data.message?.tool_calls;
      return calls?.length ? t("Model chose: {name}", { name: chosenActions(calls, t) }) : t("Model answered");
    }
    case "model_delta":
      return t("Model is writing");
    case "model_error":
      return t("Model error: {name}", { name: short(data.message ?? data.status, 120) });
    case "assistant":
      return data.content ? t("Rove: {name}", { name: short(data.content, 120) }) : t("Rove's message");
    case "user_message":
      return t("You: {name}", { name: short(data.message ?? data.content, 120) });
    case "user_question":
      return t("Question for you: {name}", { name: short(data.question, 120) });
    case "user_reply":
      return t("Your reply: {name}", { name: short(data.message, 120) });
    case "context_usage":
      return data.contextWindow ? t("Context: {n} of {m} tokens", { n: count(data.estimatedTokens), m: count(data.contextWindow) }) : t("Context");
    case "answer_check":
      return data.verdict === "pass" ? t("Answer check: fits the results") : data.verdict === "fail" ? t("Answer check: {name}", { name: short(data.reason, 120) })
        : data.verdict === "error" ? t("Answer check could not run") : t("Answer check: no clear verdict");
    case "plan": {
      const steps: any[] = Array.isArray(data.steps) ? data.steps : [];
      return t("Plan: {n} of {m} steps done", { n: steps.filter((item) => item?.status === "done").length, m: steps.length });
    }
    case "approval_required":
      return t("Asks you first: {name}", { name: toolTitle(data.tool ?? "", data.args, t) });
    case "approval_decision":
      return data.approved ? (data.source === "automatic" ? t("Approved automatically") : t("You approved")) : t("You declined");
    case "approval_mode_changed":
      return t("Approval setting changed");
    case "run_configuration":
      return data.settings?.model ? t("Settings used, with {name}", { name: short(data.settings.model) }) : t("Settings used");
    case "model_metadata":
      return t("What the service says about the model");
    case "model_metadata_unavailable":
      return t("The service says nothing about the model");
    case "compaction_started":
      return t("Started to compact the chat");
    case "context_compacted":
      return t("Compacted the chat");
    case "compaction_failed":
      return t("Could not compact the chat");
    case "summary_unused":
      return t("Summary written ahead, not needed");
    case "context_recovery":
      return t("Made room and tried again");
    case "empty_answer":
      return t("The model sent nothing, asked again");
    case "waiting_messages":
      return t("Messages waiting: {n}", { n: Array.isArray(data.items) ? data.items.length : 0 });
    case "attachment":
      return data.name ? t("Attached file: {name}", { name: short(data.name) }) : t("Attached file");
    case "notice":
      return data.kind === "prompt_injection" ? t("Page text that looks like instructions to the AI") : data.kind === "repeated_action" ? t("The same action, repeated without effect") : t("Note");
    case "status":
      return data.status === "completed" ? t("Completed") : data.status === "failed" ? t("Failed") : data.status === "stopped" ? t("Stopped")
        : data.status === "awaiting_approval" ? t("Waiting for you") : data.status === "running" ? t("Working") : t("Status");
    case "error":
      return t("Error: {name}", { name: short(data.message, 120) });
  }
  const words = event.type.replaceAll("_", " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}
