import { expect, it } from "vitest";
import { Family } from "../../extension-src/family";
import type { PeerMessage } from "../../shared/peers";
import type { RunRecord } from "../../shared/types";

// Starting, waking and saving take time, and things go on meanwhile: results and messages must arrive once
// whatever the order. The store and the engine here are as slow, and work on copies as old, as the real ones.
// family-stress.test.ts does the same with the real ones, and with stops and restarts.
function random(seed: number) { return () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff); }
async function play(seed: number) {
  const next = random(seed), wait = async () => { for (let i = Math.floor(next() * 12); i > 0; i--) await Promise.resolve(); if (next() < 0.3) await new Promise((resolve) => setTimeout(resolve, 0)); };
  const saved = new Map<string, RunRecord>(), active = new Map<string, RunRecord>(), got: [string, string][] = [], answers = new Map<string, string>(), inbox = new Map<string, PeerMessage[]>();
  let count = 0, begun = 0, saving = Promise.resolve(), turns = 0;
  const take = (id: string, message: PeerMessage) => got.push([id, message.message]);
  const run = async (id: string) => { // A turn: reads its inbox before each step, then ends.
    const record = active.get(id)!;
    for (let step = Math.floor(next() * 3); step >= 0; step--) { await wait(); for (const message of inbox.get(id)!.splice(0)) { take(id, message); step = Math.max(step, 1); } }
    active.delete(id);
    Object.assign(record, { status: "completed" }); answers.set(id, `${id} result ${++turns}`); saved.set(id, record);
    if (id !== "m") expected.push(["m", answers.get(id)!]);
    queueMicrotask(() => void family.onEnd(id));
  };
  const begin = (id: string, copy: RunRecord, mail: PeerMessage[]) => {
    const now = saved.get(id)!.mail ?? []; mail = [...mail, ...now.filter((message) => !mail.includes(message))]; // As the engine: all there is by then.
    const record = { ...copy, reportTo: saved.get(id)!.reportTo, status: "running" as const, turnAt: String(++begun) }; delete record.mail;
    for (const { reply, from } of mail) if (reply && !record.reportTo?.includes(from.id)) record.reportTo = [...(record.reportTo ?? []), from.id];
    active.set(id, record); saved.set(id, record); inbox.set(id, []); for (const message of mail) take(id, message); void run(id);
  };
  const expected: [string, string][] = [];
  const family: Family = new Family({
    record: (id) => active.get(id), meta: (id) => active.get(id) ?? saved.get(id), all: () => [...saved.values()].map((one) => active.get(one.id) ?? one),
    save: (changes) => { // Known at once, on the disk later.
      for (const [id, change] of changes) { const now = saved.get(id); if (now) saved.set(id, active.get(id) === now ? Object.assign(now, change) : { ...now, ...change }); }
      const job = saving.then(wait); saving = job; return job; },
    createQueued: async (record) => { await wait(); saved.set(record.id, { ...record }); },
    startQueued: async (one) => { const copy = { ...saved.get(one.id)! }; await wait(); if (active.size >= 5) throw new Error("Up to 5 tasks can run at once."); begin(one.id, copy, []); await wait(); },
    wake: async (id, mail) => { await family.settle(id); const copy = { ...saved.get(id)! }; await wait(); if (active.has(id)) throw new Error("Stop the current response before continuing this chat."); if (active.size >= 5) throw new Error("Up to 5 tasks can run at once."); begin(id, copy, mail); await wait(); },
    receive: (id, message) => void inbox.get(id)!.push(message), stop: () => {}, outcome: async (id) => { const answer = answers.get(id); await wait(); return { answer }; },
    hasNews: (id) => !!inbox.get(id)?.length, warn: () => undefined, settings: () => ({ orchestration: true, maxAtOnce: 5, maxSessions: 0, maxSessionRestarts: 0 }), freeSlots: () => 5 - active.size,
    uuid: () => `${String(++count).padStart(8, "0")}-0000-0000-0000-000000000000`,
  });
  // The main session holds still while it starts the others, then ends and is only woken by them.
  const main: RunRecord = { id: "m", prompt: "Main", status: "running", createdAt: "", updatedAt: "", events: [], auto: { started: 0, woken: 0 } };
  active.set("m", main); saved.set("m", main); inbox.set("m", []);
  const subs: string[] = [];
  for (let i = 0; i < 3; i++) subs.push((await family.start("m", { prompt: `Sub ${i}`, kind: "sub" })).session);
  const word = `Look again ${seed}`, to = family.resolve("m", subs[0]).id;
  await family.message("m", { session: subs[0], message: word }); expected.push([to, word]);
  void run("m");
  for (let quiet = 0, before = -1; quiet < 12;) { await new Promise((resolve) => setTimeout(resolve, 1)); const now = got.length + active.size * 1000 + turns; quiet = now === before && !active.size ? quiet + 1 : 0; before = now; }
  return { got: got.map(String).sort(), expected, seed };
}
it("every message and result arrives, and only once, whatever comes in while a session starts, wakes or ends", async () => {
  const lost: string[] = [], twice: string[] = [];
  for (let from = 1; from <= 300; from += 50)
    for (const { got, expected, seed } of await Promise.all(Array.from({ length: 50 }, (_, i) => play(from + i)))) {
      for (const text of expected.map(String)) if (!got.includes(text)) lost.push(`${seed}: ${text}`);
      if (new Set(got).size !== got.length) twice.push(String(seed));
    }
  expect({ lost: lost.length, twice: twice.length, first: [...lost, ...twice][0] }).toEqual({ lost: 0, twice: 0, first: undefined });
}, 60_000);
