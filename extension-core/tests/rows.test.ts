import { describe, expect, it } from "vitest";
import { eventRows, joinEvents } from "../../extension-src/rows";
import type { RunEvent } from "../../shared/types";

const event = (id: number, text: string): RunEvent =>
  ({ id, time: "2026-12-22T10:00:00.000Z", type: "tool_result", data: { name: "browser_snapshot", result: { text, items: [1, null, "é"] } } }) as RunEvent;
const stored = (row: object) => new TextEncoder().encode(JSON.stringify(row)).length;

describe("events as database rows", () => {
  it("keeps an ordinary event in one row, as it is", () => {
    expect(eventRows("run", event(3, "short"))).toEqual([{ runId: "run", ...event(3, "short") }]);
  });
  it("cuts a large event into rows Chrome keeps out of its Blob storage, and puts it back", () => {
    const large = event(3, "The page says “hello” 🎬. ".repeat(20_000));
    const rows = eventRows("run", large);
    expect(rows.length).toBeGreaterThan(10);
    for (const row of rows) expect(2 * (row.json?.length ?? stored(row))).toBeLessThan(60 * 1024);
    expect(rows.every((row) => Math.floor(row.id) === 3)).toBe(true);
    expect(rows.map((row) => row.id)).toEqual([...new Set(rows.map((row) => row.id))].sort((a, b) => a - b));
    expect(joinEvents(rows)).toEqual([large]);
  });
  it("reads large and small events mixed, older one-row events included, in order", () => {
    const large = event(2, "x".repeat(200_000)), old = event(4, "y".repeat(200_000));
    const rows = [...eventRows("run", event(1, "a")), ...eventRows("run", large), ...eventRows("run", event(3, "b")), { runId: "run", ...old }];
    expect(joinEvents(rows)).toEqual([event(1, "a"), large, event(3, "b"), old]);
  });
});
