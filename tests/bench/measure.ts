// What a task cost, read from the run's own events, and the table that sums it up.
import { formatResult } from "../../extension-core/observation";
import { median, METRICS } from "./compare.mjs";

export type Cost = {
  /** Requests sent to the model: steps, retries, summaries and the answer check. */
  requests: number;
  toolCalls: number;
  /** Undefined when the endpoint reported none. */
  inputTokens?: number;
  /** The part of the input tokens that the endpoint read from its cache. */
  cachedTokens?: number;
  outputTokens?: number;
  /** Waiting for the model. */
  modelSeconds: number;
  /** Running browser tools, waits and automatic screenshots included. */
  browserSeconds: number;
  /** From the start of the run to its last event. */
  seconds: number;
  /** Answers that came without token counts, when others had them: the token numbers are then too low. */
  uncounted?: number;
};
export type Outcome = { id: string; tests: string; round?: number; passed: boolean; status: string; answer: string; sentChars?: number; stalls?: number; trace?: string[] } & Cost;

const number = (value: unknown) => (value === undefined || value === null || !Number.isFinite(Number(value)) ? undefined : Number(value));
const seconds = (ms: number) => Math.round(ms / 10) / 100;
/** Tools that do not touch the browser. */
const NOT_BROWSER = new Set(["update_plan", "ask_user", "web_search"]);

export function costOf(events: any[], startedAt?: string): Cost {
  const at = (event: any) => Date.parse(event.time);
  const end = events.length ? at(events.at(-1)) : 0;
  const count = (...types: string[]) => events.filter((event) => types.includes(event.type)).length;

  // Every answer from the model. A check that failed to run has no answer, but its request was sent.
  const answers = events.filter((event) => event.type === "model_response" || event.type === "context_compacted" || (event.type === "answer_check" && event.data.verdict !== "error"));
  let input: number | undefined, output: number | undefined, cached: number | undefined, uncounted = 0;
  for (const { data } of answers) {
    const usage = data.usage ?? {};
    const sent = number(usage.prompt_tokens ?? usage.input_tokens), written = number(usage.completion_tokens ?? usage.output_tokens);
    // Each provider has its own name for the cached part.
    const fromCache = number(usage.prompt_tokens_details?.cached_tokens ?? usage.input_tokens_details?.cached_tokens ?? usage.prompt_cache_hit_tokens ?? usage.cache_read_input_tokens);
    if (sent === undefined) uncounted++;
    else input = (input ?? 0) + sent;
    if (written !== undefined) output = (output ?? 0) + written;
    if (fromCache !== undefined) cached = (cached ?? 0) + fromCache;
  }

  let modelMs = 0;
  for (const event of events) if (["model_response", "answer_check", "context_compacted"].includes(event.type)) modelMs += number(event.data.durationMs) ?? 0;
  // A request still open when the run was stopped was waited for too.
  const open = events.findLast((event) => ["model_request", "model_response", "model_error"].includes(event.type));
  if (open?.type === "model_request") modelMs += end - at(open);

  let browserMs = 0;
  const calls = new Map<string, any>(), results = new Map<string, any>();
  for (const event of events) {
    if (event.type === "tool_call" && !NOT_BROWSER.has(event.data.name)) calls.set(event.data.callId, event);
    else if (event.type === "tool_result" && calls.has(event.data.callId)) {
      browserMs += at(event) - at(calls.get(event.data.callId));
      calls.delete(event.data.callId);
      results.set(event.data.callId, event);
    } else if (event.type === "browser_observation" && results.has(event.data.callId)) {
      browserMs += at(event) - at(results.get(event.data.callId));
      results.delete(event.data.callId);
    }
  }
  for (const unfinished of calls.values()) browserMs += end - at(unfinished);

  return {
    requests: count("model_request", "answer_check", "context_compacted", "compaction_failed"),
    toolCalls: count("tool_call"),
    ...(input === undefined ? {} : { inputTokens: input }),
    ...(cached === undefined ? {} : { cachedTokens: cached }),
    ...(output === undefined ? {} : { outputTokens: output }),
    modelSeconds: seconds(modelMs),
    browserSeconds: seconds(browserMs),
    seconds: seconds(end - (startedAt ? Date.parse(startedAt) : events.length ? at(events[0]) : 0)),
    ...(uncounted && input !== undefined ? { uncounted } : {}),
  };
}

const COLUMNS = METRICS.filter((metric) => metric.column);
/** One number for each metric over all outcomes; undefined where an outcome has no such number. */
export function summarize(outcomes: Outcome[], how: (values: number[]) => number) {
  return Object.fromEntries(COLUMNS.map(({ key }) => {
    const values = outcomes.map((outcome: any) => outcome[key]);
    return [key, values.length && values.every((value) => typeof value === "number") ? Math.round(how(values) * 100) / 100 : undefined];
  })) as Partial<Cost>;
}
export const total = (values: number[]) => values.reduce((sum, value) => sum + value, 0);

/** The run as a table, with totals and medians at the end. */
export function costTable(outcomes: Outcome[]): string {
  const show = (value: number | undefined, digits: number) => (value === undefined ? "-" : value.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits }));
  const row = (label: string, cost: any, digits = 0) => label.padEnd(26) + COLUMNS.map(({ key, column, digits: own }) => show(cost[key], own || digits).padStart(Math.max(11, column!.length + 2))).join("");
  const line = (outcome: Outcome) => row(`${outcome.passed ? "PASS" : "FAIL"}  ${outcome.id}${outcome.round ? ` #${outcome.round}` : ""}`, outcome) + (outcome.stalls ? `  [run again after ${outcome.stalls} stalled request${outcome.stalls > 1 ? "s" : ""}]` : "") + (outcome.uncounted ? `  [${outcome.uncounted} answers without token counts]` : "");
  return [
    "".padEnd(26) + COLUMNS.map(({ column }) => column!.padStart(Math.max(11, column!.length + 2))).join(""),
    ...outcomes.map(line),
    row("Total", summarize(outcomes, total)),
    row("Median", summarize(outcomes, median), 1),
  ].join("\n");
}

function parseArgs(raw: unknown) {
  if (typeof raw !== "string") return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

/**
 * Full per-task trace extracted from a run's events for `ROVE_BENCH_TRACES=1`.
 * Keeps every model request's tool calls and usage, every tool call with its arguments,
 * duration and result text as sent to the model, plan updates, notices and answer checks.
 */
export function traceOf(
  events: any[],
  meta: { id: string; round?: number; model: string; date: string; passed: boolean; status: string; answer: string; startedAt?: string },
) {
  const requests: any[] = [];
  const requestByKey = new Map<string, any>();
  const pendingCalls = new Map<string, any>();
  const toolCalls: any[] = [];

  for (const event of events) {
    if (event.type === "model_request") {
      const key = `${event.data.step}:${event.data.attempt}`;
      const entry: any = {
        step: event.data.step,
        attempt: event.data.attempt,
        time: event.time,
        toolCalls: [],
      };
      requestByKey.set(key, entry);
      requests.push(entry);
    } else if (event.type === "model_response") {
      const key = `${event.data.step}:${event.data.attempt}`;
      let entry = requestByKey.get(key);
      if (!entry) {
        entry = { step: event.data.step, attempt: event.data.attempt, time: event.time, toolCalls: [] };
        requests.push(entry);
      }
      entry.durationMs = event.data.durationMs;
      if (event.data.usage !== undefined) entry.usage = event.data.usage;
      const calls = Array.isArray(event.data.message?.tool_calls) ? event.data.message.tool_calls : [];
      entry.toolCalls = calls.map((tc: any) => ({
        id: tc.id,
        name: tc.function?.name,
        args: parseArgs(tc.function?.arguments),
      }));
    } else if (event.type === "model_error") {
      const key = `${event.data.step}:${event.data.attempt}`;
      const entry = requestByKey.get(key);
      if (entry) entry.error = event.data.message;
    } else if (event.type === "tool_call") {
      pendingCalls.set(event.data.callId, event);
    } else if (event.type === "tool_result") {
      const start = pendingCalls.get(event.data.callId);
      pendingCalls.delete(event.data.callId);
      const error = event.data.error;
      toolCalls.push({
        callId: event.data.callId,
        name: event.data.name ?? start?.data?.name,
        args: start?.data?.args ?? {},
        durationMs: start ? Date.parse(event.time) - Date.parse(start.time) : null,
        resultText: error ? JSON.stringify({ error }) : formatResult(event.data.result),
        ...(error ? { error } : {}),
      });
    }
  }

  // Record any tool call that never finished (e.g. stopped/stalled run).
  for (const start of pendingCalls.values()) {
    toolCalls.push({
      callId: start.data.callId,
      name: start.data.name,
      args: start.data.args ?? {},
      durationMs: null,
      resultText: "",
      incomplete: true,
    });
  }

  return {
    format: 1,
    kind: "rove-bench-trace",
    id: meta.id,
    ...(meta.round ? { round: meta.round } : {}),
    model: meta.model,
    date: meta.date,
    passed: meta.passed,
    status: meta.status,
    answer: meta.answer,
    ...costOf(events, meta.startedAt),
    requests,
    toolCalls,
    plans: events.filter((event) => event.type === "plan").map((event) => ({ time: event.time, callId: event.data.callId, steps: event.data.steps })),
    notices: events.filter((event) => event.type === "notice").map((event) => ({ time: event.time, ...event.data })),
    answerChecks: events.filter((event) => event.type === "answer_check").map((event) => ({ time: event.time, ...event.data })),
  };
}
