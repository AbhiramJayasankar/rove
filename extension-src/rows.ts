import type { RunEvent } from "../shared/types";

/** A row of the `events` store. Chrome keeps a value over 64 KB as a Blob inside IndexedDB, and a write
 *  that needs its Blob storage can wait for good when that jams (see blobsWork in src/transport.ts). So
 *  the data of a large event is stored as JSON cut into further rows, at fractions of its id: a range of
 *  events still reads, and deletes, whole events in order. Up to 2.15.0 every event was one row. */
export type EventRow = { runId: string; id: number; time?: string; type?: RunEvent["type"]; data?: any; json?: string };

/** Characters take up to two bytes each. */
const PART_CHARS = 24 * 1024;
/** Exact in binary, so ids never collide. Room for 384 million characters. */
const MAX_PARTS = 16384;

export function eventRows(runId: string, event: RunEvent): EventRow[] {
  const json = JSON.stringify(event.data) ?? "";
  const count = Math.ceil(json.length / PART_CHARS);
  if (count < 2 || count >= MAX_PARTS) return [{ ...event, runId }];
  const { data: _, ...rest } = event;
  return [
    { ...rest, runId },
    ...Array.from({ length: count }, (_, part) => ({
      runId,
      id: event.id + (part + 1) / MAX_PARTS,
      json: json.slice(part * PART_CHARS, (part + 1) * PART_CHARS),
    })),
  ];
}

/** Whole events from rows in key order. */
export function joinEvents(rows: EventRow[]): RunEvent[] {
  const events: RunEvent[] = [];
  let json: string[] = [];
  const close = () => {
    if (json.length) events.at(-1)!.data = JSON.parse(json.join(""));
    json = [];
  };
  for (const { runId: _, json: part, ...event } of rows) {
    if (part !== undefined) json.push(part);
    else {
      close();
      events.push(event as RunEvent);
    }
  }
  close();
  return events;
}
