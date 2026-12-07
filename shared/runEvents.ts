import type { RunEvent } from "./types";
import { isImageDataUrl } from "./images";

/** An event as stored and served: its picture replaced by a marker that says where it is. */
export function withoutPicture(event: RunEvent): { event: RunEvent; picture?: string } {
  const dataUrl = event.data?.dataUrl;
  if (!isImageDataUrl(dataUrl)) return { event };
  const { dataUrl: _, ...data } = event.data;
  return {
    event: { ...event, data: { ...data, image: { mime: dataUrl.slice(5, dataUrl.indexOf(";")), chars: dataUrl.length } } },
    picture: dataUrl,
  };
}

/** A compaction between turns stores the conversation it left for the next turn. Only the worker
 *  reads that; pages show the summary. */
function withoutConversation(event: RunEvent): RunEvent {
  if (event.type !== "context_compacted" || !event.data.messages) return event;
  const { messages: _, ...data } = event.data;
  return { ...event, data };
}

/** An event as pages see it: a picture is fetched separately, when it is shown. */
export const publicEvent = (event: RunEvent): RunEvent => withoutConversation(withoutPicture(event).event);

/** Streamed deltas of a step whose response was recorded repeat that response; the panel needs
 *  them only while the step is still streaming. */
export function compactEvents(events: RunEvent[]): RunEvent[] {
  const answered = new Set<string>();
  for (const event of events)
    if (event.type === "model_response") answered.add(`${event.data.step}:${event.data.attempt || 1}`);
  const kept = answered.size
    ? events.filter((event) => event.type !== "model_delta" || !answered.has(`${event.data.step}:${event.data.attempt || 1}`))
    : events;
  return kept.some((event) => event.type === "context_compacted") ? kept.map(withoutConversation) : kept;
}
