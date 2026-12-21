import type { RunRecord } from "../shared/types";
import { chatUsage } from "../shared/usage";

/** What a connected app learns about a Rove task besides its answer: time, model, steps, tokens,
 *  cost and the pages it worked on. Read from the run's own events. */
export type RunReport = {
  startedAt: string;
  finishedAt?: string;
  durationSeconds: number;
  model?: string;
  provider?: string;
  steps: number;
  modelRequests: number;
  tools: Record<string, number>;
  failedToolCalls: number;
  tokens: { input: number; output: number; cached: number; reasoning: number; complete: boolean };
  costUsd?: number;
  /** What Rove's check of the final answer found, when it ran. */
  answerCheck?: { verdict: string; reason?: string };
  pages: { tabId?: number; url: string; title?: string }[];
};

const FINISHED = new Set(["completed", "failed", "stopped"]);

/** What a live run is doing right now, from its latest event. */
export type RunActivity = { doing: "model_request" | "tool_call" | "other"; tool?: string; since: string };

/** A task's status for connected apps, checked against the loop that runs it, not only its saved record.
 *  - interrupted: the record still says running, but no loop is working on it any more.
 *  - stalled: the loop exists but nothing has happened for longer than any of its own timeouts allow.
 *  Waiting for the user is never stalled. */
export function taskState(
  run: Pick<RunRecord, "status" | "updatedAt" | "createdAt">,
  live: boolean,
  stallSeconds: number,
  now = Date.now(),
): { status: string; lastActivityAt: string; idleSeconds: number; stale?: "interrupted" | "stalled" } {
  const last = Date.parse(run.updatedAt) || Date.parse(run.createdAt) || now;
  const idleSeconds = Math.max(0, Math.round((now - last) / 1000));
  const lastActivityAt = new Date(last).toISOString();
  const working = ["running", "awaiting_approval"].includes(run.status);
  if (working && !live) return { status: "interrupted", lastActivityAt, idleSeconds, stale: "interrupted" };
  if (run.status === "running" && idleSeconds > stallSeconds)
    return { status: "stalled", lastActivityAt, idleSeconds, stale: "stalled" };
  return { status: run.status, lastActivityAt, idleSeconds };
}

function parsed(value: unknown): any {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    return undefined;
  }
}

export function runReport(run: RunRecord, live = true): RunReport {
  const events = run.events;
  const configuration = events.findLast((event) => event.type === "run_configuration")?.data;
  const lastStatus = events.findLast((event) => event.type === "status");
  const finished = FINISHED.has(run.status) && lastStatus ? lastStatus.time : undefined;
  const start = Date.parse(run.createdAt);
  // A run nothing is working on any more ended at its last event, not now.
  const lastEvent = Date.parse(run.updatedAt);
  const end = finished ? Date.parse(finished) : !live && Number.isFinite(lastEvent) ? lastEvent : Date.now();
  const tools: Record<string, number> = {};
  let failed = 0;
  const pages = new Map<string, { tabId?: number; url: string; title?: string }>();
  for (const event of events) {
    if (event.type === "tool_call" && typeof event.data.name === "string")
      tools[event.data.name] = (tools[event.data.name] ?? 0) + 1;
    if (event.type !== "tool_result") continue;
    if (event.data.error) failed++;
    const outcome = parsed(event.data.result);
    // An action that opened another page carries that page's snapshot.
    const result = typeof outcome?.page?.url === "string" ? outcome.page : outcome;
    if (result && typeof result === "object" && typeof result.url === "string" && /^https?:|^file:/.test(result.url)) {
      const key = `${result.tabId ?? ""} ${result.url}`;
      pages.delete(key);
      pages.set(key, { ...(Number.isInteger(result.tabId) ? { tabId: result.tabId } : {}), url: result.url, ...(result.title ? { title: String(result.title) } : {}) });
    }
  }
  const usage = chatUsage(events);
  const check = events.findLast((event) => event.type === "answer_check")?.data;
  const checkReason = check?.reason || check?.message;
  let provider: string | undefined;
  try {
    provider = configuration?.settings?.baseUrl ? new URL(configuration.settings.baseUrl).host : undefined;
  } catch {}
  return {
    startedAt: new Date(start).toISOString(),
    ...(finished ? { finishedAt: finished } : {}),
    durationSeconds: Math.max(0, Math.round((end - start) / 100) / 10),
    ...(configuration?.settings?.model ? { model: String(configuration.settings.model) } : {}),
    ...(provider ? { provider } : {}),
    steps: Object.values(tools).reduce((sum, count) => sum + count, 0),
    modelRequests: usage.requests,
    tools,
    failedToolCalls: failed,
    tokens: {
      input: usage.input,
      output: usage.output,
      cached: usage.cached,
      reasoning: usage.reasoning,
      // false when some responses did not report token counts.
      complete: usage.inputReports === usage.requests && usage.outputReports === usage.requests,
    },
    ...(usage.cost != null && usage.requests > 0 ? { costUsd: Math.round(usage.cost * 1e6) / 1e6 } : {}),
    ...(check ? { answerCheck: { verdict: String(check.verdict), ...(checkReason ? { reason: String(checkReason) } : {}) } } : {}),
    // The last few pages, latest last.
    pages: [...pages.values()].slice(-8),
  };
}
