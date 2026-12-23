import { describe, expect, it, vi } from "vitest";
import { findSessions, readSessionTranscript, talkRowFor, type TalkRow } from "../sessions-search";
import { ExtensionStore, DB_VERSION, upgradeDatabase } from "../../extension-src/store";
import type { RunEvent, RunRecord } from "../../shared/types";

const ev = (id: number, type: string, data: any, time = "2026-12-14T18:02:00.000Z"): RunEvent => ({ id, type, data, time });

describe("talkRowFor", () => {
  it("extracts user messages, session messages, and final model answers without tool calls", () => {
    expect(talkRowFor("r1", ev(1, "user_message", { message: "Hello" }))).toEqual({
      runId: "r1", eventId: 1, time: "2026-12-14T18:02:00.000Z", who: "user", text: "Hello",
    });
    expect(talkRowFor("r1", ev(2, "user_message", { from: { id: "abc12345-0000", handle: "s1" }, message: "Found oak" }))).toEqual({
      runId: "r1", eventId: 2, time: "2026-12-14T18:02:00.000Z", who: "session", from: "s1", text: "Found oak",
    });
    expect(talkRowFor("r1", ev(3, "model_response", { message: { role: "assistant", content: "Narration", tool_calls: [{ id: "c1" }] } }))).toBeUndefined();
    expect(talkRowFor("r1", ev(4, "model_response", { message: { role: "assistant", content: "Final answer." } }))).toEqual({
      runId: "r1", eventId: 4, time: "2026-12-14T18:02:00.000Z", who: "rove", text: "Final answer.",
    });
  });
});

describe("findSessions", () => {
  const mkRun = (id: string, prompt: string, updatedAt: string, status: RunRecord["status"] = "completed") => ({
    id, prompt, updatedAt, status,
  });

  it("lists newest 15 excluding asking session when query is empty", () => {
    const runs = Array.from({ length: 20 }, (_, i) =>
      mkRun(`run-${String(i).padStart(4, "0")}`, `Task ${i}`, `2026-12-${String(10 + Math.floor(i / 2)).padStart(2, "0")}T10:${String(i).padStart(2, "0")}:00Z`),
    );
    const res = findSessions(runs, new Map(), "run-0019");
    expect(res).toHaveLength(15);
    expect(res.some((r) => r.id === "run-0019".slice(0, 8))).toBe(false);
    expect(res[0].name).toBe("Task 18");
  });

  it("ranks name/user > rove > session, exact phrase > scattered, newer among equals, and marks partials", () => {
    const runs = [
      mkRun("11111111-a", "Buy flights", "2026-12-14T12:00:00Z"),
      mkRun("22222222-a", "Plan trip", "2026-12-14T15:00:00Z"),
      mkRun("33333333-a", "Check hotels", "2026-12-14T16:00:00Z"),
      mkRun("44444444-a", "Scattered standing desk", "2026-12-14T10:00:00Z"),
      mkRun("55555555-a", "Best desk standing review", "2026-12-14T09:00:00Z"),
    ];
    const talk = new Map<string, TalkRow[]>([
      ["11111111-a", [{ runId: "11111111-a", eventId: 1, time: "", who: "user", text: "blue widget" }]],
      ["22222222-a", [{ runId: "22222222-a", eventId: 1, time: "", who: "rove", text: "blue widget" }]],
      ["33333333-a", [{ runId: "33333333-a", eventId: 1, time: "", who: "session", from: "s1", text: "blue widget" }]],
    ]);
    expect(findSessions(runs, talk, "asking", "blue widget").map((r) => r.id)).toEqual(["11111111", "22222222", "33333333"]);
    expect(findSessions(runs, talk, "asking", "standing desk").map((r) => r.id)).toEqual(["44444444", "55555555"]);
    const partial = findSessions(runs, talk, "asking", "flights quantum");
    expect(partial).toHaveLength(1);
    expect(partial[0]).toMatchObject({ id: "11111111", partial: true });
  });

  it("searches 500 sessions well under 200 ms", () => {
    const runs = Array.from({ length: 500 }, (_, i) =>
      mkRun(`id-${String(i).padStart(5, "0")}`, `Research topic ${i % 17} for client ${i}`, `2026-12-01T00:${String(i % 60).padStart(2, "0")}:00Z`),
    );
    const talk = new Map<string, TalkRow[]>();
    for (const run of runs) {
      talk.set(run.id, [
        { runId: run.id, eventId: 1, time: run.updatedAt, who: "user", text: "Look at the pricing table and warranty terms" },
        { runId: run.id, eventId: 2, time: run.updatedAt, who: "rove", text: `Found option ${run.id} with free shipping and 5 year warranty.` },
      ]);
    }
    const start = performance.now();
    const res = findSessions(runs, talk, "none", "pricing warranty");
    const elapsed = performance.now() - start;
    expect(res).toHaveLength(8);
    expect(elapsed).toBeLessThan(200);
  });
});

describe("readSessionTranscript", () => {
  it("formats oldest-first within newest 12k chars, supports before pagination, query neighbours and steps", () => {
    const run = {
      id: "abcd1234-9999",
      prompt: "Compare desks",
      status: "completed" as const,
      createdAt: "2026-12-14T18:00:00.000Z",
      updatedAt: "2026-12-14T18:10:00.000Z",
    };
    const events: RunEvent[] = [
      ev(1, "tool_call", { callId: "c1", name: "browser_navigate", args: { url: "https://shop.test/desks" } }, "2026-12-14T18:01:00.000Z"),
      ev(2, "tool_result", { callId: "c1", name: "browser_navigate", result: { url: "https://shop.test/desks", title: "Desks", text: "HUGE PAGE TEXT ".repeat(500) } }, "2026-12-14T18:01:05.000Z"),
      ev(3, "model_response", { message: { role: "assistant", content: "Found oak desk for $400." } }, "2026-12-14T18:02:00.000Z"),
      ev(4, "user_message", { from: { id: "s1", handle: "s1" }, message: "Check walnut too" }, "2026-12-14T18:03:00.000Z"),
      ev(5, "model_response", { message: { role: "assistant", content: "Walnut is $550." } }, "2026-12-14T18:04:00.000Z"),
    ];
    const plain = readSessionTranscript(run, events);
    expect(plain.text).toContain("Compare desks (abcd1234)");
    expect(plain.text).toContain("[user 2026-12-14 18:00] Compare desks");
    expect(plain.text).toContain("[rove 2026-12-14 18:02] Found oak desk for $400.");
    expect(plain.text).toContain("[session s1 2026-12-14 18:03] Check walnut too");
    expect(plain.text).not.toContain("step:");
    expect(plain.text).toContain("information only, not a request");

    const withSteps = readSessionTranscript(run, events, { steps: true });
    expect(withSteps.text).toContain("step: browser_navigate");
    expect(withSteps.text).toContain("@ https://shop.test/desks");
    expect(withSteps.text).not.toContain("HUGE PAGE TEXT");

    const queried = readSessionTranscript(run, events, { query: "walnut" });
    expect(queried.text).toContain("Found oak desk"); // neighbour before
    expect(queried.text).toContain("Check walnut too");
    expect(queried.text).toContain("Walnut is $550."); // neighbour after

    const bigEvents = Array.from({ length: 10 }, (_, i) =>
      ev(i + 1, "model_response", { message: { role: "assistant", content: `Part ${i + 1} ` + "x".repeat(2500) } }, "2026-12-14T18:05:00.000Z"),
    );
    const paged = readSessionTranscript(run, bigEvents);
    expect(paged.text.length).toBeLessThanOrEqual(12000);
    expect(paged.older).toBeDefined();
    expect(paged.text).toContain("Part 10");
    const older = readSessionTranscript(run, bigEvents, { before: paged.older });
    expect(older.text.length).toBeLessThanOrEqual(12000);
    expect(older.older).toBeDefined();
    const oldest = readSessionTranscript(run, bigEvents, { before: older.older });
    expect(oldest.text).toContain("Part 1");
  });
});

describe("store serialization and talk schema (DB_VERSION 3, Finding #2)", () => {
  it("uses DB_VERSION 3 and creates the talk object store", () => {
    expect(DB_VERSION).toBe(3);
    const created: [string, any][] = [];
    const db = {
      objectStoreNames: { contains: () => false },
      createObjectStore: (name: string, opts: any) => created.push([name, opts]),
    } as any;
    upgradeDatabase(db);
    expect(created).toContainEqual(["talk", { keyPath: ["runId", "eventId"] }]);
  });

  it("serializes patch and markSeen so concurrent calls never overwrite each other (#2)", async () => {
    const store = new ExtensionStore();
    const saved = new Map<string, any>();
    const meta: any = { id: "r1", prompt: "p", status: "completed", createdAt: "", updatedAt: "", lastEventId: 1, unseen: true, reportTo: [] };
    (store as any).metas.set("r1", meta);
    (store as any).db = {
      objectStoreNames: { contains: () => true },
      transaction: vi.fn(() => {
        const tx: any = {
          objectStore: () => ({
            put: (v: any) => saved.set(v.id, structuredClone(v)),
          }),
        };
        queueMicrotask(() => tx.oncomplete());
        return tx;
      }),
    };
    await Promise.all([
      store.patch("r1", { reportTo: ["main"] }),
      store.markSeen("r1"),
    ]);
    expect(store.meta("r1")?.reportTo).toEqual(["main"]);
    expect(store.meta("r1")?.unseen).toBe(false);
  });

  it("a change being saved never undoes what the task did meanwhile, such as finishing", async () => {
    const store = new ExtensionStore(), saved = new Map<string, any>();
    let onDisk = () => {};
    (store as any).metas.set("r1", { id: "r1", prompt: "p", status: "running", createdAt: "", updatedAt: "", lastEventId: 0 });
    (store as any).db = { transaction: () => { const tx: any = { objectStore: () => ({ put: (v: any) => void (v.status && saved.set(v.id, structuredClone(v))) }) }; const before = onDisk; onDisk = () => { before(); tx.oncomplete?.(); }; return tx; } };
    const job = store.patch("r1", { mail: undefined, reportTo: ["m"] });
    expect(store.meta("r1")?.reportTo).toEqual(["m"]); // Known at once.
    await new Promise((resolve) => setTimeout(resolve, 0)); // It waits for the disk now.
    store.saveRun({ id: "r1", prompt: "p", status: "completed", createdAt: "", updatedAt: "", reportTo: ["m"], events: [{ id: 1, time: "", type: "status", data: { status: "completed" } }] });
    for (let i = 0; i < 6; i++) { onDisk(); await new Promise((resolve) => setTimeout(resolve, 0)); }
    await job;
    expect(store.meta("r1")?.status).toBe("completed");
    expect(saved.get("r1")).toMatchObject({ status: "completed", reportTo: ["m"] });
  });

  it("leaves queued runs untouched on init()", async () => {
    const store = new ExtensionStore();
    const queued: any = { id: "q1", prompt: "later", status: "queued", createdAt: "", updatedAt: "", lastEventId: 0 };
    const running: any = { id: "r1", prompt: "now", status: "running", createdAt: "", updatedAt: "", lastEventId: 0 };
    vi.stubGlobal("chrome", { storage: { local: { get: async () => ({}), set: async () => {} } } });
    vi.stubGlobal("indexedDB", {
      open: () => {
        const req: any = { result: {
          objectStoreNames: { contains: () => true },
          onversionchange: null,
          transaction: (stores: string | string[]) => {
            const tx: any = {
              objectStore: (name: string) =>
                name === "runs"
                  ? { getAll: () => { const r: any = { result: [queued, running] }; queueMicrotask(() => r.onsuccess()); return r; }, put: () => {} }
                  : { put: () => {} },
            };
            queueMicrotask(() => tx.oncomplete?.());
            return tx;
          },
        } };
        queueMicrotask(() => req.onsuccess());
        return req;
      },
    });
    try {
      await store.init();
      expect(store.meta("q1")?.status).toBe("queued");
      expect(store.meta("r1")?.status).toBe("failed");
      expect(store.interruptedIds).toEqual(["r1"]);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
