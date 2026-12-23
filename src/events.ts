import type { RunEvent, RunRecord } from "../shared/types";

const same = (a: unknown, b: unknown): boolean => {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object" || Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => same((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]))
  );
};
/** The tool list of the request seen last. */
let tools: unknown;
/** Every model request carries the full list of tools it offered, and in a chat that is nearly always
 *  the same list: hundreds of copies of it. Keep one, and let the requests share it. */
export function shareTools(events: RunEvent[]) {
  for (const event of events) {
    if (event.type !== "model_request" || !event.data.tools || event.data.tools === tools) continue;
    if (same(event.data.tools, tools)) event.data.tools = tools;
    else tools = event.data.tools;
  }
}

/** A chat whose newest events are on screen already: those stay the same objects, so what they show
 *  does not render again. */
export function joinEnd(whole: RunRecord, end?: RunRecord): RunRecord {
  if (!end || (end.revision || 0) !== (whole.revision || 0)) return whole;
  const known = new Map(end.events.map((event) => [event.id, event]));
  return { ...whole, events: whole.events.map((event) => known.get(event.id) ?? event) };
}

/** Merge two id-ordered event lists; the common case (only newer events) is a plain append. */
export function mergeEvents(old: RunEvent[], incoming: RunEvent[]): RunEvent[] {
  if (!incoming.length) return old;
  if (!old.length) return incoming;
  if (incoming[0].id > old.at(-1)!.id) return compactStream([...old, ...incoming]);
  return compactStream(
    [...new Map([...old, ...incoming].map((event) => [event.id, event])).values()].sort((a, b) => a.id - b.id),
  );
}
/** Streamed text of a step is dropped once its full response is here, as the worker does when
 *  serving a chat: the response holds the same text, and long chats kept thousands of them. */
export function compactStream(events: RunEvent[]): RunEvent[] {
  let done: Set<string> | undefined;
  for (const event of events)
    if (event.type === "model_response") (done ??= new Set()).add(`${event.data.step}:${event.data.attempt || 1}`);
  if (!done) return events;
  const kept = events.filter(
    (event) => event.type !== "model_delta" || !done!.has(`${event.data.step}:${event.data.attempt || 1}`),
  );
  return kept.length === events.length ? events : kept;
}

export function mergeRunRecord(existing: RunRecord | undefined, incoming: RunRecord): RunRecord {
  const old = (incoming.revision || 0) === (existing?.revision || 0) ? existing : undefined;
  const older = !!old && incoming.updatedAt < old.updatedAt;
  const events = mergeEvents(old?.events || [], incoming.events);
  return { ...(older ? incoming : old), ...(older ? old : incoming), events } as RunRecord;
}
export function evictRunEvents(run: RunRecord): RunRecord { return { ...run, lastEventId: Math.max(run.lastEventId ?? 0, run.events.at(-1)?.id ?? 0), events: [] }; }
export function overlayTabChats(tabChats: Record<string, string>, pending: ReadonlyMap<string, string>): Record<string, string> { return { ...tabChats, ...Object.fromEntries(pending) }; }

import type { Shot } from "./ui";
export function scanTabShots(runs: RunRecord[], scanned: Map<string, { revision: number; id: number }>, tabShots: Map<number | "any", Shot & { time: string }>) {
    for (const record of runs) {
      const events = record.events;
      const revision = record.revision || 0;
      const prior = scanned.get(record.id);
      if (prior && prior.revision !== revision) {
        for (const [key, shot] of tabShots) if (shot.runId === record.id) tabShots.delete(key);
        scanned.set(record.id, { revision, id: 0 });
      }
      const seen = prior?.revision === revision ? prior.id : 0;
      if (!events.length || events.at(-1)!.id <= seen) continue;
      scanned.set(record.id, { revision, id: events.at(-1)!.id });
      // Only events this scan has not seen, newest first.
      for (let i = events.length - 1; i >= 0 && events[i].id > seen; i--) {
        const e = events[i];
        if (e.type !== "screenshot") continue;
        const found = { ...(e.data as Shot), runId: record.id, eventId: e.id, time: e.time };
        for (const key of [e.data.tabId ?? "any", "any"] as const) {
          const known = tabShots.get(key);
          if (!known || known.time < e.time) tabShots.set(key, found);
        }
      }
    }
}
