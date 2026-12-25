import { vi } from "vitest";
import { DEFAULT_SETTINGS } from "../../shared/defaults";

/**
 * A small world for the real worker (runtime.ts with its store, engine and family.ts) to run in. Everything the
 * worker waits for (the database, Chrome, the model, timers) is put in one list, and a seeded random order decides
 * what comes next. So one number replays one order exactly, and the worker can be killed between any two steps:
 * what the database had committed stays, everything else is gone, as when Chrome ends a service worker.
 */

type Key = string | number | Key[];
const compare = (a: Key, b: Key): number => {
  if (Array.isArray(a) && Array.isArray(b)) {
    for (let i = 0; i < Math.min(a.length, b.length); i++) { const by = compare(a[i], b[i]); if (by) return by; }
    return a.length - b.length;
  }
  return a < b ? -1 : a > b ? 1 : 0;
};
type Range = { lower?: Key; upper?: Key; lowerOpen?: boolean; upperOpen?: boolean };
const inRange = (key: Key, range?: Range | Key) => {
  if (range === undefined) return true;
  if (typeof range !== "object" || Array.isArray(range)) return compare(key, range) === 0;
  if (range.lower !== undefined) { const by = compare(key, range.lower); if (by < 0 || (by === 0 && range.lowerOpen)) return false; }
  if (range.upper !== undefined) { const by = compare(key, range.upper); if (by > 0 || (by === 0 && range.upperOpen)) return false; }
  return true;
};
/** Rows by the first part of their key (the run), then by the whole key. */
class Rows {
  private runs = new Map<string, Map<string, { key: Key; value: any }>>();
  constructor(readonly keyPath: string | string[]) {}
  private first(key: Key) { return String(Array.isArray(key) ? key[0] : key); }
  keyOf(value: any): Key { return Array.isArray(this.keyPath) ? this.keyPath.map((part) => value[part]) : value[this.keyPath]; }
  put(value: any) {
    const key = this.keyOf(value), first = this.first(key);
    if (!this.runs.has(first)) this.runs.set(first, new Map());
    this.runs.get(first)!.set(JSON.stringify(key), { key, value });
  }
  find(range?: Range | Key) {
    const lower = range !== undefined && typeof range === "object" && !Array.isArray(range) ? range.lower : range as Key | undefined;
    const upper = range !== undefined && typeof range === "object" && !Array.isArray(range) ? range.upper : lower;
    const one = lower !== undefined && upper !== undefined && this.first(lower) === this.first(upper);
    const rows = one ? [...(this.runs.get(this.first(lower!))?.values() ?? [])] : [...this.runs.values()].flatMap((run) => [...run.values()]);
    return rows.filter((row) => inRange(row.key, range)).sort((a, b) => compare(a.key, b.key));
  }
  delete(range: Range | Key) { for (const { key } of this.find(range)) this.runs.get(this.first(key))!.delete(JSON.stringify(key)); }
}

type Request = { result?: any; error?: any; onsuccess?: () => void; onerror?: () => void };
/** A transaction: its requests are answered together, its writes land on the disk all at once or not at all. */
class Transaction {
  oncomplete?: () => void; onerror?: () => void; onabort?: () => void; error = null;
  private asked: { answer: () => any; request: Request }[] = [];
  private writes: ((disk: Map<string, Rows>) => void)[] = [];
  private landed = false;
  constructor(private world: World, readonly names: string[], readonly mode: string) {}
  private ask(answer: () => any): Request { const request: Request = {}; this.asked.push({ answer, request }); return request; }
  objectStore(name: string) {
    if (!this.names.includes(name)) throw new Error(`${name} is not in this transaction.`);
    const rows = () => this.world.disk.get(name)!;
    // Written when the transaction lands. No code here reads back what it has written in the same transaction.
    const write = (change: (rows: Rows) => void) => { this.writes.push((disk) => change(disk.get(name)!)); return this.ask(() => undefined); };
    return {
      put: (value: any) => { const copy = structuredClone(value); return write((to) => to.put(copy)); },
      delete: (range: Range | Key) => write((to) => to.delete(range)),
      get: (key: Key) => this.ask(() => structuredClone(rows().find(key)[0]?.value)),
      getAll: (range?: Range | Key) => this.ask(() => rows().find(range).map((row) => structuredClone(row.value))),
      openCursor: (range?: Range | Key, direction = "next") => {
        const request: Request = {};
        let found: { key: Key; value: any }[] | undefined, at = 0;
        const step = () => this.asked.push({ request, answer: () => {
          found ??= direction === "prev" ? rows().find(range).reverse() : rows().find(range);
          const row = found[at++];
          return row ? { key: row.key, value: structuredClone(row.value), update: (value: any) => write((to) => to.put(structuredClone(value))), continue: step } : null;
        } });
        step();
        return request;
      },
    };
  }
  /** One step: answers what was asked, or commits, or tells that it is done. */
  go() {
    if (this.asked.length) {
      for (const { answer, request } of this.asked.splice(0)) { request.result = answer(); request.onsuccess?.(); }
      return;
    }
    if (!this.landed) {
      this.landed = true;
      for (const change of this.writes) change(this.world.disk);
      return;
    }
    this.world.transactions.splice(this.world.transactions.indexOf(this), 1);
    this.oncomplete?.();
  }
}

export type Tab = { id: number; url: string; title: string; active: boolean; windowId: number };
export type ModelCall = { messages: any[]; tools: string[] };
export type ModelReply = { content?: string; calls?: { id: string; name: string; args: any }[]; error?: string };

export class World {
  disk = new Map<string, Rows>();
  transactions: Transaction[] = [];
  local: Record<string, any> = {};
  session: Record<string, any> = {};
  tabs = new Map<number, Tab>();
  clock = Date.UTC(2026, 0, 1);
  /** What the model says next. Nothing: it is still thinking. */
  model: (call: ModelCall) => ModelReply | undefined = () => ({ content: "Done." });
  /** Steps taken so far. */
  steps = 0;
  private waits: (() => void)[] = [];
  private timers = new Map<number, { at: number; every?: number; go: () => void }>();
  private ids = 0;
  private seed: number;
  readonly browser = this.standIn();
  private listen?: (message: any, sender: any, reply: (result: any) => void) => void;
  private notify: (type: string, data: any) => void = () => {};
  constructor(seed: number, settings: Record<string, unknown> = {}) {
    this.seed = seed * 7919;
    this.local.settings = { ...structuredClone(DEFAULT_SETTINGS), baseUrl: "http://127.0.0.1:9/v1", model: "fixture", stream: false, checkAnswers: false, autoCompact: false, contextWindow: 1_000_000, approvalMode: "never", ...settings };
  }
  /** The next random number, from 0 to 1. */
  random = () => { // mulberry32
    let t = (this.seed = (this.seed + 0x6d2b79f5) | 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  chance = (share: number) => this.random() < share;
  pick = <T>(list: readonly T[]): T => list[Math.floor(this.random() * list.length)];
  /** Something outside the worker that takes a while. */
  later<T>(job: () => T): Promise<T> {
    return new Promise((resolve, reject) => void this.waits.push(() => { try { resolve(job()); } catch (error) { reject(error); } }));
  }
  private uuid = () => {
    const hex = Array.from({ length: 32 }, () => Math.floor(this.random() * 16).toString(16)).join("");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20)}`;
  };
  /** Lets everything run that waits for nothing outside. */
  private settle = async () => { for (let i = 0; i < 2; i++) await new Promise((resolve) => setImmediate(resolve)); };

  // --- Chrome, the database and the model, as the worker sees them ---
  private stub() {
    const timer = (go: () => void, after = 0, every?: number) => { const id = ++this.ids; this.timers.set(id, { at: this.clock + after, every, go }); return id; };
    vi.stubGlobal("setTimeout", (go: () => void, after?: number) => timer(go, after));
    vi.stubGlobal("setInterval", (go: () => void, every: number) => timer(go, every, every));
    vi.stubGlobal("clearTimeout", (id: number) => this.timers.delete(id));
    vi.stubGlobal("clearInterval", (id: number) => this.timers.delete(id));
    vi.useFakeTimers({ toFake: ["Date"], now: this.clock });
    vi.spyOn(crypto, "randomUUID").mockImplementation(this.uuid as typeof crypto.randomUUID);
    vi.stubGlobal("IDBKeyRange", {
      bound: (lower: Key, upper: Key, lowerOpen = false, upperOpen = false): Range => ({ lower, upper, lowerOpen, upperOpen }),
      lowerBound: (lower: Key, lowerOpen = false): Range => ({ lower, lowerOpen }),
    });
    vi.stubGlobal("indexedDB", { open: () => {
      const request: Request & { onupgradeneeded?: () => void } = {};
      const db = {
        objectStoreNames: { contains: (name: string) => this.disk.has(name) },
        createObjectStore: (name: string, { keyPath }: { keyPath: string | string[] }) => void this.disk.set(name, new Rows(keyPath)),
        transaction: (names: string | string[], mode = "readonly") => { const made = new Transaction(this, [names].flat(), mode); this.transactions.push(made); return made; },
        close: () => {},
      };
      this.waits.push(() => { request.result = db; if (!this.disk.size) request.onupgradeneeded?.(); request.onsuccess?.(); });
      return request;
    } });
    const area = (kept: Record<string, any>) => ({
      setAccessLevel: async () => {},
      get: async (keys?: string | string[]) => structuredClone(keys === undefined ? kept : Object.fromEntries(Object.entries(kept).filter(([key]) => [keys].flat().includes(key)))),
      set: async (data: any) => void Object.assign(kept, structuredClone(data)),
      remove: async (keys: string | string[]) => { for (const key of [keys].flat()) delete kept[key]; },
    });
    const none = { addListener: () => {} };
    vi.stubGlobal("chrome", {
      storage: { local: area(this.local), session: area(this.session) },
      sidePanel: { setPanelBehavior: async () => {}, setOptions: async () => {}, open: async () => {} },
      alarms: { getAll: async () => [], create: async () => {}, clear: async () => true, onAlarm: none },
      notifications: { create: async () => "", clear: async () => true, onClicked: none },
      action: { onClicked: none },
      windows: { update: async () => ({}) },
      tabs: {
        onActivated: none, onRemoved: none, onCreated: none,
        query: async () => [...this.tabs.values()].map((tab) => ({ ...tab })),
        get: async (id: number) => { const tab = this.tabs.get(id); if (!tab) throw new Error(`No tab with id: ${id}.`); return { ...tab }; },
        update: async () => ({}),
      },
      runtime: {
        id: "rove", getURL: (path: string) => `chrome-extension://rove/${path}`, getPlatformInfo: async () => ({}), reload: () => {},
        getManifest: () => ({ version: "9.9.9", update_url: "store" }),
        onMessage: { addListener: (listener: NonNullable<World["listen"]>) => { this.listen = listener; } }, onConnect: none,
      },
    });
    vi.stubGlobal("fetch", (url: string, { body, signal }: { body: Uint8Array | string; signal: AbortSignal }) => new Promise((resolve, reject) => {
      if (!String(url).endsWith("/chat/completions")) return reject(new Error("Not in this test."));
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      const { messages, tools = [] } = JSON.parse(typeof body === "string" ? body : new TextDecoder().decode(body));
      const answer = () => {
        if (signal.aborted) return;
        const reply = this.model({ messages, tools: tools.map((tool: any) => tool.function.name) });
        if (!reply) return void this.waits.push(answer);
        const { content, calls, error } = reply;
        const text = JSON.stringify(error ? { error: { message: error } } : { choices: [{ finish_reason: "stop", message: { role: "assistant", content: content ?? null,
          ...(calls ? { tool_calls: calls.map(({ id, name, args }) => ({ id, type: "function", function: { name, arguments: JSON.stringify(args) } })) } : {}) } }] });
        const parts = [new TextEncoder().encode(text)];
        resolve({ ok: !error, status: error ? 400 : 200, headers: { get: () => null }, body: { getReader: () => ({ read: async () => ({ done: !parts.length, value: parts.shift() }), cancel: async () => {}, releaseLock: () => {} }) } });
      };
      this.waits.push(answer);
    }));
  }
  /** What browser.js does for the worker: it opens tabs, and says what is open a moment after something changed. */
  private standIn() {
    let soon: number | undefined;
    const list = () => [...this.tabs.values()].map((tab) => ({ ...tab }));
    const changed = () => { clearTimeout(soon); soon = setTimeout(() => void this.later(list).then((tabs) => this.notify("tabs", tabs)), 150) as unknown as number; };
    return {
      setNotifier: (notify: World["notify"]) => { this.notify = notify; },
      listTabs: () => this.later(list),
      isBlankPage: (url: string) => ["about:blank", "chrome://newtab/"].includes(url),
      prepareRun: async (tabId: number | undefined, claim: (id: number) => void) => { await this.later(() => {}); if (tabId !== undefined) claim(tabId); return { tabId }; },
      configureBrowser: () => {}, groupTab: async () => {}, forgetGroup: () => {}, controlsTabs: () => false, hasPendingDialogs: () => false,
      recoverSessions: () => this.later(() => {}), detachAll: () => this.later(() => {}), releaseTab: () => this.later(() => true),
      perform: async (action: string, args: any, claim: (id: number, info?: { created: boolean }) => void) => {
        if (action !== "browser_navigate") return this.later(() => ({ tabId: args.tabId }));
        const tab = await this.later((): Tab => ({ id: 100 + ++this.ids, url: "", title: "", active: false, windowId: 1 }));
        this.tabs.set(tab.id, tab); changed(); claim(tab.id, { created: true });
        await this.later(() => { tab.url = args.url; tab.title = `Page ${tab.id}`; changed(); });
        return { tabId: tab.id, url: tab.url, title: tab.title };
      },
    };
  }

  // --- The worker's life ---
  /** Chrome starts the worker. */
  async boot() {
    this.stub();
    (globalThis as any).roveWorld = this;
    vi.resetModules();
    await import("../../extension-src/runtime");
    await this.settle();
  }
  /** Chrome ends the worker: whatever it was waiting for never comes. */
  kill() { this.waits = []; this.timers.clear(); this.transactions = []; this.listen = undefined; }
  /** A request from the panel. It is answered some steps later, or never when the worker ends first. */
  ask(path: string, method = "GET", body: unknown = {}): { ok?: boolean; data?: any; error?: string } {
    const answer: { ok?: boolean; data?: any; error?: string } = {};
    this.listen!({ type: "rove-api", path, method, body }, { id: "rove", url: "chrome-extension://rove/index.html" }, (result) => Object.assign(answer, result));
    return answer;
  }
  private ready() { // A transaction waits for earlier ones that touch the same stores.
    return this.transactions.filter((one, index) => !this.transactions.slice(0, index).some((other) => (one.mode === "readwrite" || other.mode === "readwrite") && other.names.some((name) => one.names.includes(name))));
  }
  /** One thing happens. Returns false when nothing is left but timers further away than `patience`. */
  async step(patience = 700_000): Promise<boolean> {
    await this.settle();
    const ready = this.ready(), open = this.waits.length + ready.length;
    const timer = [...this.timers].reduce<[number, { at: number; every?: number; go: () => void }] | undefined>((first, one) => (!first || one[1].at < first[1].at ? one : first), undefined);
    this.steps++;
    if (timer && (!open || (timer[1].at - this.clock < 1000 && this.chance(0.1)))) {
      if (!open && timer[1].at - this.clock > patience) return false;
      this.clock = Math.max(this.clock, timer[1].at);
      vi.setSystemTime(this.clock);
      if (timer[1].every) timer[1].at = this.clock + timer[1].every; else this.timers.delete(timer[0]);
      timer[1].go();
    } else if (!open) return false;
    else {
      vi.setSystemTime(this.clock += 1 + Math.floor(this.random() * 20));
      const at = Math.floor(this.random() * open);
      if (at < this.waits.length) this.waits.splice(at, 1)[0](); else ready[at - this.waits.length].go();
    }
    await this.settle();
    return true;
  }
  /** Steps until it holds, for things a test has to see through. */
  async until(done: () => unknown, limit = 20_000) {
    for (let i = 0; !done(); i++) if (i > limit || (!(await this.step()) && !done())) throw new Error("It never happened.");
  }
  async rpc(path: string, method = "GET", body: unknown = {}) {
    const answer = this.ask(path, method, body);
    await this.until(() => answer.ok !== undefined);
    if (!answer.ok) throw new Error(answer.error);
    return answer.data;
  }
  /** What the database holds of the sessions, and of the events of one. */
  saved() { return this.disk.get("runs")!.find().map((row) => row.value); }
  events(id: string) { return this.disk.get("events")!.find({ lower: [id, 0], upper: [id, Number.MAX_SAFE_INTEGER] }).map((row) => row.value).filter((row) => Number.isInteger(row.id)); }
  static done() { vi.unstubAllGlobals(); vi.useRealTimers(); vi.restoreAllMocks(); delete (globalThis as any).roveWorld; }
}
/** The module in place of browser.js. It is made once, whichever world is on. */
export const browserStandIn = () => Object.fromEntries(Object.keys(new World(0).browser).map((name) => [name, (...args: any[]) => (globalThis as any).roveWorld.browser[name](...args)]));
