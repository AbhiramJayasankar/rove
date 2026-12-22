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
export const DB_VERSION = 2;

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

/** Create whatever stores are missing; an extension page may have opened the database first. */
export function upgradeDatabase(db: IDBDatabase) {
  if (!db.objectStoreNames.contains("runs")) db.createObjectStore("runs", { keyPath: "id" });
  if (!db.objectStoreNames.contains("events")) db.createObjectStore("events", { keyPath: ["runId", "id"] });
  if (!db.objectStoreNames.contains("images")) db.createObjectStore("images", { keyPath: ["runId", "eventId"] });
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
      this.counts.set(meta.id, meta.lastEventId);
    }
    // A browser/worker restart must never replay an action whose result is unknown.
    for (const meta of metas) {
      if (!["running", "awaiting_approval"].includes(meta.status)) continue;
      const updatedAt = new Date().toISOString();
      this.saveRun({
        ...meta,
        status: "failed",
        updatedAt,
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
    let from: IDBValidKey | undefined;
    for (;;) {
      const tx = this.db.transaction(["events", "images"], "readwrite");
      const done = committed(tx);
      const events = tx.objectStore("events");
      const range = from === undefined ? undefined : IDBKeyRange.lowerBound(from, true);
      let moved = 0, last: IDBValidKey | undefined, finished = true;
      await new Promise<void>((resolve, reject) => {
        const cursor = events.openCursor(range);
        cursor.onerror = () => reject(cursor.error);
        cursor.onsuccess = () => {
          const at = cursor.result;
          if (!at) return resolve();
          last = at.key;
          const value = at.value as RunEvent & { runId: string };
          const { event, picture } = withoutPicture(value);
          if (picture) {
            putImage(tx, imageRows(value.runId, value.id, picture));
            at.update({ ...event, runId: value.runId });
            if (++moved >= batch) { finished = false; return resolve(); }
          }
          at.continue();
        };
      });
      await done;
      if (finished) return;
      from = last;
      // Give running tasks the database between batches.
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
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
  async replaceRun(run: RunRecord) {
    await this.flush();
    const tx = this.db.transaction(["runs", "events", "images"], "readwrite", { durability: "strict" });
    const done = committed(tx);
    const { events, ...record } = run;
    const meta = { ...record, lastEventId: events.at(-1)?.id || 0 };
    const keep = meta.lastEventId;
    // Pictures an older version kept inside the kept events move out before those events are
    // rewritten without them.
    const old = await request<any[]>(tx.objectStore("events").getAll(eventRange(run.id)));
    for (const value of old) {
      if (value.id > keep || !isImageDataUrl(value.data?.dataUrl)) continue;
      putImage(tx, imageRows(run.id, value.id, value.data.dataUrl));
    }
    tx.objectStore("events").delete(eventRange(run.id));
    // Pictures of the events that were cut go with them; the rest stay where they are.
    tx.objectStore("images").delete(eventRange(run.id, keep));
    for (const item of events) {
      const { event, picture } = withoutPicture(item);
      if (picture) putImage(tx, imageRows(run.id, item.id, picture));
      for (const row of eventRows(run.id, event)) tx.objectStore("events").put(row);
    }
    tx.objectStore("runs").put(meta);
    await done;
    this.counts.set(run.id, meta.lastEventId);
    this.setMeta(meta);
  }
  private setMeta(meta: RunMeta) {
    this.metas.set(meta.id, meta);
    this.sorted = undefined;
  }
  saveRun(run: RunRecord) {
    const lastEventId = run.events.at(-1)?.id || 0;
    const oldCount = this.counts.get(run.id) || 0;
    // Callers pass only new events; never write one twice.
    const events = run.events.length === 1 && run.events[0].id > oldCount
      ? run.events
      : run.events.filter((event) => event.id > oldCount);
    const { events: _, ...record } = run;
    const meta = { ...record, lastEventId: Math.max(lastEventId, oldCount) };
    this.counts.set(run.id, meta.lastEventId);
    this.setMeta(meta);
    // Convert pictures now, outside the transaction, so the write itself stays short.
    const rows = events.map((item) => {
      const { event, picture } = withoutPicture(item);
      return { events: eventRows(run.id, event), image: picture ? imageRows(run.id, item.id, picture) : undefined };
    });
    this.pending = this.pending
      .then(async () => {
        const tx = this.db.transaction(rows.some((row) => row.image) ? ["runs", "events", "images"] : ["runs", "events"], "readwrite", {
          durability: "strict",
        });
        const done = committed(tx);
        tx.objectStore("runs").put(meta);
        for (const { events, image } of rows) {
          if (image) putImage(tx, image);
          for (const row of events) tx.objectStore("events").put(row);
        }
        await done;
      })
      .catch((error) => {
        this.failure =
          error instanceof Error ? error : new Error(String(error));
      });
  }
  async flush() {
    await this.pending;
    if (this.failure) throw this.failure;
  }
  /** A run with its events. Pictures are markers (`data.image`); read them with `image()`. */
  async getRun(id: string, options: ReadOptions = {}): Promise<RunRecord | undefined> {
    await this.flush();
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
    await this.flush();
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
    await this.flush();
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
    const events = await Promise.all(
      run.events.map(async (event) => {
        if (!wanted.has(event.id) || !event.data?.image) return event;
        const dataUrl = await this.image(run.id, event.id);
        if (!dataUrl) return event;
        const { image: _, ...data } = event.data;
        return { ...event, data: { ...data, dataUrl } };
      }),
    );
    return { ...run, events };
  }
}
