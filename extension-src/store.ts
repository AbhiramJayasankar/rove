import { expandedRequests } from "../extension-core/conversation";
import { findSessions as searchSessions, readSessionTranscript, talkRowFor, type FindSessionItem, type ReadSessionResult, type TalkRow } from "../extension-core/sessions-search";
import { DEFAULT_SETTINGS } from "../shared/defaults";
import type { RunEvent, RunRecord, Settings } from "../shared/types";
import { imageDataUrl, imageRange, imageRows, isImageDataUrl, type ImageRow } from "../shared/images";
import { compactEvents, withoutPicture } from "../shared/runEvents";
export { compactEvents, publicEvent } from "../shared/runEvents";
import { normalizeSettings } from "./validation";
import { eventRows, joinEvents, type EventRow } from "./rows";

type RunMeta = Omit<RunRecord, "events"> & { lastEventId: number };
/** Image bytes live apart from the events, so reading a chat never loads its pictures. */
function putImage(tx: IDBTransaction, rows: ImageRow[]) {
  for (const row of rows) tx.objectStore("images").put(row);
}

export const DB_NAME = "relay";
export const DB_VERSION = 3;

function request<T>(value: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    value.onsuccess = () => resolve(value.result);
    value.onerror = () => reject(value.error);
  });
}
function committed(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = tx.onabort = () =>
      reject(tx.error || new Error("History transaction failed."));
  });
}
const eventRange = (id: string, after = 0) =>
  IDBKeyRange.bound([id, after + 1], [id, Number.MAX_SAFE_INTEGER]);

const talkRange = (id: string) =>
  IDBKeyRange.bound([id, 0], [id, Number.MAX_SAFE_INTEGER]);

/** Create whatever stores are missing; an extension page may have opened the database first. */
export function upgradeDatabase(db: IDBDatabase) {
  if (!db.objectStoreNames.contains("runs")) db.createObjectStore("runs", { keyPath: "id" });
  if (!db.objectStoreNames.contains("events")) db.createObjectStore("events", { keyPath: ["runId", "id"] });
  if (!db.objectStoreNames.contains("images")) db.createObjectStore("images", { keyPath: ["runId", "eventId"] });
  if (!db.objectStoreNames.contains("talk")) db.createObjectStore("talk", { keyPath: ["runId", "eventId"] });
}

export type ReadOptions = {
  /** Only events with a larger id. */
  after?: number;
  /** Leave out streamed text that a later model response already holds in full. */
  compact?: boolean;
};

/** Append-only event journal. Each metadata/event batch commits atomically. */
export class ExtensionStore {
  settings: Settings = structuredClone(DEFAULT_SETTINGS);
  private db!: IDBDatabase;
  private metas = new Map<string, RunMeta>();
  private counts = new Map<string, number>();
  private sorted?: RunMeta[];
  private pending: Promise<void> = Promise.resolve();
  private failure?: Error;
  private committedMetas = new Map<string, RunMeta>();
  private failedRuns = new Map<string, Error>();
  private talkCache?: Map<string, TalkRow[]>;
  /** Session IDs marked failed by init() after a Chrome/worker restart. */
  interruptedIds: string[] = [];
  async init() {
    const open = indexedDB.open(DB_NAME, DB_VERSION);
    open.onupgradeneeded = () => upgradeDatabase(open.result);
    this.db = await request(open);
    // Another version of Rove (an update) needs the database: let it have it.
    this.db.onversionchange = () => this.db.close();
    const saved = await chrome.storage.local.get("settings");
    this.settings = normalizeSettings(saved.settings);
    await chrome.storage.local.set({ settings: this.settings });
    const metas = await request<RunMeta[]>(
      this.db.transaction("runs").objectStore("runs").getAll(),
    );
    for (const meta of metas) {
      this.metas.set(meta.id, meta);
      this.committedMetas.set(meta.id, meta);
      this.counts.set(meta.id, meta.lastEventId);
    }
    // A browser/worker restart must never replay an action whose result is unknown.
    // Queued runs have never started, so leave them queued for the scheduler.
    this.interruptedIds = [];
    for (const meta of metas) {
      if (!["running", "awaiting_approval"].includes(meta.status)) continue;
      this.interruptedIds.push(meta.id);
      const updatedAt = new Date().toISOString();
      this.saveRun({
        ...meta,
        status: "failed",
        updatedAt,
        endedBy: "restart",
        // The user has to hear of it, as of any other end.
        ...(meta.quiet ? {} : { unseen: true, listed: true }),
        events: [{
          id: meta.lastEventId + 1,
          time: updatedAt,
          type: "status",
          data: {
            status: "failed",
            message:
              "Chrome interrupted this task. Its history is saved. Check the page before starting a new task; no actions were replayed.",
          },
        }],
      });
    }
    await this.flush();
  }
  /** Older versions kept pictures inside the events. Move them out, a few at a time, so start-up
   *  and running tasks are not held up. Safe to interrupt: each batch commits on its own. */
  async migrateImages(batch = 24) {
    const marker = "historyImagesMigratedV2";
    if ((await chrome.storage.local.get(marker))[marker]) return;
    let from: IDBValidKey | undefined;
    for (;;) {
      const tx = this.db.transaction(["events", "images"], "readwrite");
      const done = committed(tx);
      void done.catch(() => {});
      const events = tx.objectStore("events");
      const range = from === undefined ? undefined : IDBKeyRange.lowerBound(from, true);
      let scanned = 0, last: IDBValidKey | undefined, finished = true;
      await new Promise<void>((resolve, reject) => {
        const cursor = events.openCursor(range);
        cursor.onerror = () => reject(cursor.error);
        cursor.onsuccess = () => {
          try {
            const at = cursor.result;
            if (!at) return resolve();
            last = at.key;
            const value = at.value as RunEvent & { runId: string };
            const { event, picture } = withoutPicture(value);
            if (picture) {
              let rows: ImageRow[] | undefined;
              try { rows = imageRows(value.runId, value.id, picture); } catch { /* Preserve an unreadable legacy record; don't stall other history. */ }
              if (rows) { putImage(tx, rows); at.update({ ...event, runId: value.runId }); }
            }
            if (++scanned >= batch) { finished = false; return resolve(); }
            at.continue();
          } catch (error) { reject(error); }
        };
      });
      await done;
      if (finished) { await chrome.storage.local.set({ [marker]: true }); return; }
      from = last;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
  /** Populate the `talk` store from older events in small batches of runs. Safe to interrupt. */
  async migrateTalk(batch = 12) {
    const marker = "historyTalkMigratedV3";
    if ((await chrome.storage.local.get(marker))[marker]) return;
    const ids = [...this.metas.keys()];
    for (let i = 0; i < ids.length; i += batch) {
      const slice = ids.slice(i, i + batch);
      const tx = this.db.transaction(["events", "talk"], "readwrite");
      const done = committed(tx);
      void done.catch(() => {});
      const eventsStore = tx.objectStore("events");
      const talkStore = tx.objectStore("talk");
      const added: TalkRow[] = [];
      for (const runId of slice) {
        const stored = await request<EventRow[]>(eventsStore.getAll(eventRange(runId)));
        const events = joinEvents(stored);
        for (const event of events) {
          const row = talkRowFor(runId, event);
          if (row) {
            talkStore.put(row);
            added.push(row);
          }
        }
      }
      await done;
      if (this.talkCache) {
        for (const row of added) this.cacheTalkRow(row);
      }
      if (i + batch < ids.length) await new Promise((resolve) => setTimeout(resolve, 50));
    }
    await chrome.storage.local.set({ [marker]: true });
  }
  private cacheTalkRow(row: TalkRow) {
    if (!this.talkCache) return;
    const list = this.talkCache.get(row.runId) ?? [];
    const idx = list.findIndex((item) => item.eventId === row.eventId);
    if (idx >= 0) list[idx] = row;
    else list.push(row);
    this.talkCache.set(row.runId, list);
  }
  private async loadTalkCache(): Promise<Map<string, TalkRow[]>> {
    if (this.talkCache) return this.talkCache;
    await this.pending;
    const map = new Map<string, TalkRow[]>();
    if (this.db?.objectStoreNames.contains("talk")) {
      const rows = await request<TalkRow[]>(this.db.transaction("talk").objectStore("talk").getAll());
      for (const row of rows) {
        const list = map.get(row.runId);
        if (list) list.push(row);
        else map.set(row.runId, [row]);
      }
    }
    this.talkCache = map;
    return map;
  }
  async findSessions(askingId: string, query?: string, limit?: number): Promise<{ results: FindSessionItem[] }> {
    const talk = await this.loadTalkCache();
    return { results: searchSessions(this.summaries(), talk, askingId, query, limit) };
  }
  async readSession(id: string, options: { query?: string; before?: number; steps?: boolean } = {}): Promise<ReadSessionResult> {
    const run = await this.getRun(id, { compact: true });
    if (!run) throw new Error("Session not found.");
    return readSessionTranscript(run, run.events, options);
  }
  async briefFor(id: string, maxChars = 60000): Promise<string> {
    const run = await this.getRun(id, { compact: true });
    if (!run) return "";
    const parts: string[] = [`USER: ${run.prompt}`];
    for (const event of run.events) {
      const row = talkRowFor(run.id, event);
      if (!row || row.who === "session") continue;
      parts.push(`${row.who === "user" ? "USER" : "ROVE"}: ${row.text}`);
    }
    const joined = parts.join("\n\n");
    return joined.length > maxChars ? joined.slice(-maxChars) : joined;
  }
  async saveSettings(settings: Settings) {
    const normalized = normalizeSettings(settings);
    await chrome.storage.local.set({ settings: normalized });
    this.settings = normalized;
  }
  hasRun(id: string) {
    return this.metas.has(id);
  }
  /** Status, times and newest event id of one run, without reading its events. */
  meta(id: string): RunMeta | undefined {
    return this.metas.get(id);
  }
  summaries(): RunRecord[] {
    this.sorted ??= [...this.metas.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return this.sorted.map((meta) => ({ ...meta, events: [] }));
  }
  /** Puts a chat in place of what was saved of it, such as after an edit that cuts its end. */
  async replaceRun(run: RunRecord) {
    const { events, ...record } = run;
    const { mail, reportTo } = this.metas.get(run.id) ?? {}; // It was read a moment ago; other sessions write on.
    const meta = { ...record, mail, reportTo, lastEventId: events.at(-1)?.id || 0 };
    // Known at once, saved in turn, as in `patchAll`.
    this.counts.set(run.id, meta.lastEventId);
    this.setMeta(meta);
    const job = this.pending.then(() => this.writeRun(run.id, meta, events));
    this.pending = job.then(() => {}, () => {});
    try {
      await job;
    } catch (error) {
      const saved = this.committedMetas.get(run.id);
      if (saved) { this.counts.set(run.id, saved.lastEventId); this.setMeta(saved); }
      throw error;
    }
  }
  private async writeRun(id: string, meta: RunMeta, events: RunEvent[]) {
    const hasTalk = this.db.objectStoreNames.contains("talk");
    const tx = this.db.transaction(hasTalk ? ["runs", "events", "images", "talk"] : ["runs", "events", "images"], "readwrite", { durability: "strict" });
    const done = committed(tx);
    const keep = meta.lastEventId;
    // Pictures an older version kept inside the kept events move out before those events are
    // rewritten without them.
    const old = await request<any[]>(tx.objectStore("events").getAll(eventRange(id)));
    for (const value of old) {
      if (value.id > keep || !isImageDataUrl(value.data?.dataUrl)) continue;
      putImage(tx, imageRows(id, value.id, value.data.dataUrl));
    }
    tx.objectStore("events").delete(eventRange(id));
    // Pictures of the events that were cut go with them; the rest stay where they are.
    tx.objectStore("images").delete(eventRange(id, keep));
    const talkRows: TalkRow[] = [];
    if (hasTalk) tx.objectStore("talk").delete(talkRange(id));
    for (const item of events) {
      const { event, picture } = withoutPicture(item);
      if (picture) putImage(tx, imageRows(id, item.id, picture));
      for (const row of eventRows(id, event)) tx.objectStore("events").put(row);
      const talk = talkRowFor(id, event);
      if (talk) {
        if (hasTalk) tx.objectStore("talk").put(talk);
        talkRows.push(talk);
      }
    }
    tx.objectStore("runs").put(meta);
    await done;
    this.committedMetas.set(id, meta);
    this.failedRuns.delete(id);
    if (this.talkCache) {
      if (talkRows.length) this.talkCache.set(id, talkRows);
      else this.talkCache.delete(id);
    }
  }
  async deleteRun(id: string) {
    const job = this.pending.then(async () => {
      const hasTalk = this.db.objectStoreNames.contains("talk");
      const tx = this.db.transaction(hasTalk ? ["runs", "events", "images", "talk"] : ["runs", "events", "images"], "readwrite", { durability: "strict" });
      const done = committed(tx);
      tx.objectStore("runs").delete(id);
      tx.objectStore("events").delete(eventRange(id));
      tx.objectStore("images").delete(eventRange(id));
      if (hasTalk) tx.objectStore("talk").delete(talkRange(id));
      await done;
      this.metas.delete(id);
      this.committedMetas.delete(id);
      this.counts.delete(id);
      this.failedRuns.delete(id);
      this.talkCache?.delete(id);
      this.sorted = undefined;
    });
    this.pending = job.then(() => {}, () => {});
    await job;
  }
  /** Persist a newly created queued record (serialized onto `this.pending`). */
  async createQueued(record: RunRecord) {
    const { events: _, ...fields } = record;
    const meta: RunMeta = { ...fields, lastEventId: 0 };
    this.counts.set(record.id, 0);
    this.setMeta(meta);
    const job = this.pending.then(async () => {
      const tx = this.db.transaction("runs", "readwrite", { durability: "strict" });
      const done = committed(tx);
      tx.objectStore("runs").put(meta);
      await done;
      this.committedMetas.set(record.id, meta);
    });
    this.pending = job.then(() => {}, () => {});
    try {
      await job;
    } catch (error) {
      const saved = this.committedMetas.get(record.id);
      if (saved) { this.counts.set(record.id, saved.lastEventId); this.setMeta(saved); }
      else { this.counts.delete(record.id); this.metas.delete(record.id); this.sorted = undefined; }
      throw error;
    }
  }
  /** Changes fields of a session, serialized onto `this.pending` so concurrent updates never clobber each other. */
  patch(id: string, change: Partial<RunMeta>) {
    return this.patchAll([[id, change]]);
  }
  /** Changes several sessions in one write: all of it is saved, or none. */
  async patchAll(changes: [id: string, change: Partial<RunMeta>][]) {
    const metas = changes.flatMap(([id, change]) => {
      const meta = this.metas.get(id);
      return meta ? [{ ...meta, ...change }] : [];
    });
    if (!metas.length) return;
    // Known at once, saved in turn: every write holds what was known when it was asked for, so none puts back
    // something older, and none is ahead of the events that belong to it.
    for (const meta of metas) this.setMeta(meta);
    const job = this.pending.then(async () => {
      const kept = metas.flatMap((meta) => {
        const now = this.metas.get(meta.id); // Gone when it was deleted meanwhile, put back when its events failed to save.
        return now ? [this.failedRuns.has(meta.id) ? now : meta] : [];
      });
      const tx = this.db.transaction("runs", "readwrite", { durability: "strict" });
      const done = committed(tx);
      for (const meta of kept) tx.objectStore("runs").put(meta);
      await done;
      for (const meta of kept) this.committedMetas.set(meta.id, meta);
    });
    this.pending = job.then(() => {}, () => {});
    await job;
  }
  /** The user has looked at a finished task, or put it away. */
  async markSeen(id: string, dismissed = false) {
    const meta = this.metas.get(id);
    if (!meta || !(meta.unseen || (dismissed && meta.listed))) return;
    await this.patch(id, { unseen: false, ...(dismissed ? { listed: false } : {}) });
  }
  private setMeta(meta: RunMeta) {
    this.metas.set(meta.id, meta);
    this.sorted = undefined;
  }
  saveRun(run: RunRecord) {
    // Once a batch fails, later deltas for this run cannot safely skip the missing event.
    if (this.failedRuns.has(run.id)) return;
    const lastEventId = run.events.at(-1)?.id || 0;
    const oldCount = this.counts.get(run.id) || 0;
    // Callers pass only new events; never write one twice.
    const events = run.events.length === 1 && run.events[0].id > oldCount
      ? run.events
      : run.events.filter((event) => event.id > oldCount);
    const { events: _, ...record } = run;
    const meta = { ...record, lastEventId: Math.max(lastEventId, oldCount) };
    // Convert pictures and talk rows now, outside the transaction, so the write itself stays short.
    const rows = events.map((item) => {
      const { event, picture } = withoutPicture(item);
      return {
        events: eventRows(run.id, event),
        image: picture ? imageRows(run.id, item.id, picture) : undefined,
        talk: talkRowFor(run.id, event),
      };
    });
    this.counts.set(run.id, meta.lastEventId);
    this.setMeta(meta);
    this.pending = this.pending
      .then(async () => {
        if (this.failedRuns.has(run.id)) return;
        const hasImages = rows.some((row) => row.image);
        const hasTalk = rows.some((row) => row.talk) && this.db.objectStoreNames.contains("talk");
        const stores = ["runs", "events", ...(hasImages ? ["images"] : []), ...(hasTalk ? ["talk"] : [])];
        const tx = this.db.transaction(stores, "readwrite", {
          durability: "strict",
        });
        const done = committed(tx);
        tx.objectStore("runs").put(meta);
        for (const { events, image, talk } of rows) {
          if (image) putImage(tx, image);
          if (talk && hasTalk) tx.objectStore("talk").put(talk);
          for (const row of events) tx.objectStore("events").put(row);
        }
        await done;
        this.committedMetas.set(run.id, meta);
        if (this.talkCache) {
          for (const { talk } of rows) if (talk) this.cacheTalkRow(talk);
        }
      })
      .catch((error) => {
        const failure = error instanceof Error ? error : new Error(String(error));
        this.failure = failure;
        this.failedRuns.set(run.id, failure);
        const saved = this.committedMetas.get(run.id);
        if (saved) { this.counts.set(run.id, saved.lastEventId); this.setMeta(saved); }
        else { this.counts.delete(run.id); this.metas.delete(run.id); this.sorted = undefined; }
      });
  }
  async flush(runId?: string) {
    await this.pending;
    const failure = runId ? this.failedRuns.get(runId) : this.failure;
    if (this.failure === failure) this.failure = undefined;
    if (failure) throw failure;
  }
  /** A run with its events. Pictures are markers (`data.image`); read them with `image()`. */
  async getRun(id: string, options: ReadOptions = {}): Promise<RunRecord | undefined> {
    await this.pending;
    const meta = this.metas.get(id);
    if (!meta) return;
    const stored = await request<EventRow[]>(
      this.db.transaction("events").objectStore("events").getAll(eventRange(id, options.after)),
    );
    let events: RunEvent[] = joinEvents(stored).map((event) => withoutPicture(event).event);
    if (options.compact) events = compactEvents(events);
    const { lastEventId: _, ...record } = meta;
    return { ...record, events };
  }
  /** The newest events of the given types, newest last, reading backwards and stopping early. */
  async lastEvents(id: string, types: string[], limit = 1): Promise<RunEvent[]> {
    await this.pending;
    const found: RunEvent[] = [];
    // Read backwards, the further rows of a large event come before its first.
    let parts: EventRow[] = [];
    await new Promise<void>((resolve, reject) => {
      const cursor = this.db.transaction("events").objectStore("events").openCursor(eventRange(id), "prev");
      cursor.onerror = () => reject(cursor.error);
      cursor.onsuccess = () => {
        const at = cursor.result;
        if (!at) return resolve();
        const row = at.value as EventRow;
        parts.unshift(row);
        if (Number.isInteger(row.id)) {
          if (types.includes(row.type!)) found.unshift(...joinEvents(parts).map((event) => withoutPicture(event).event));
          parts = [];
          if (found.length >= limit) return resolve();
        }
        at.continue();
      };
    });
    return found;
  }
  /** The picture of one event as a data URL, wherever this version or an older one kept it. */
  async image(runId: string, eventId: number): Promise<string | undefined> {
    await this.pending;
    const tx = this.db.transaction(["images", "events"]);
    const [stored, event] = await Promise.all([
      request<ImageRow[]>(tx.objectStore("images").getAll(imageRange(runId, eventId))),
      request<any>(tx.objectStore("events").get([runId, eventId])),
    ]);
    if (stored.length) return imageDataUrl(stored);
    return isImageDataUrl(event?.data?.dataUrl) ? event.data.dataUrl : undefined;
  }
  /** Put the pictures of the given events back into them, for rebuilding a chat's context. */
  async withImages(run: RunRecord, ids: Iterable<number>): Promise<RunRecord> {
    const wanted = new Set(ids);
    if (!wanted.size) return run;
    const events: RunEvent[] = [];
    for (const event of run.events) {
      if (!wanted.has(event.id) || !event.data?.image) { events.push(event); continue; }
      const dataUrl = await this.image(run.id, event.id);
      if (!dataUrl) { events.push(event); continue; }
      const { image: _, ...data } = event.data;
      events.push({ ...event, data: { ...data, dataUrl } });
    }
    return { ...run, events };
  }
}

/** The export wire format is unchanged; serialize pictures one event at a time. */
export async function* exportJsonParts(run: RunRecord, image: (runId: string, eventId: number) => Promise<string | undefined>) {
  const { events, ...meta } = run;
  yield JSON.stringify(meta).slice(0,-1) + ',"events":[';
  let first = true;
  for (const original of expandedRequests(events)) {
    let event = original;
    if (event.data?.image) {
      const dataUrl = await image(run.id,event.id);
      if (dataUrl) { const { image: _, ...data } = event.data; event = { ...event, data: { ...data, dataUrl } }; }
    }
    yield (first ? "" : ",") + JSON.stringify(event);
    first = false;
  }
  yield "]}";
}
