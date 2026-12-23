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
