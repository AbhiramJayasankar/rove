import { useEffect, useState, type ImgHTMLAttributes } from "react";
import { imageDataUrl, imageRange, joinImage, type ImageRow } from "../shared/images";
import { api, blobsWork } from "./transport";

/** Pictures of a chat (screenshots, attached images) are kept apart from its events and loaded
 *  only while something shows them: straight from the extension's database, or from the
 *  worker for pictures an older version stored inside the event and not yet moved. */
export type PictureSource = {
  runId?: string;
  eventId?: number;
  /** A picture the page already has (a screenshot taken by hand, an older event). */
  dataUrl?: unknown;
  /** Marker the worker puts in place of a stored picture. */
  image?: unknown;
};

let database: Promise<IDBDatabase | undefined> | undefined;
function openDatabase() {
  database ??= new Promise<IDBDatabase | undefined>((resolve) => {
    try {
      // No version: the worker owns the schema. Never create or upgrade the database from here.
      const open = indexedDB.open("relay");
      open.onupgradeneeded = () => open.transaction?.abort();
      open.onerror = () => resolve(undefined);
      open.onsuccess = () => {
        const db = open.result;
        db.onversionchange = () => {
          db.close();
          database = undefined;
        };
        if (db.objectStoreNames.contains("images")) resolve(db);
        else {
          db.close();
          resolve(undefined);
        }
      };
    } catch {
      resolve(undefined);
    }
  }).then((db) => {
    if (!db) database = undefined;
    return db;
  });
  return database;
}

async function load(runId: string, eventId: number): Promise<string | undefined> {
  try {
    const db = await openDatabase();
    if (db) {
      const stored = await new Promise<ImageRow[]>((resolve, reject) => {
        const request = db.transaction("images").objectStore("images").getAll(imageRange(runId, eventId));
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const picture = joinImage(stored);
      // A blob: URL keeps the picture out of JavaScript memory; a data: URL still shows in a jam.
      if (picture && await blobsWork())
        return URL.createObjectURL(picture instanceof Blob ? picture : new Blob([picture.bytes as BlobPart], { type: picture.mime }));
      if (picture && !(picture instanceof Blob)) return await imageDataUrl(stored);
    }
  } catch {
    /* the worker can still serve it */
  }
  try {
    // Not written yet (the event is seconds old) or kept the old way: the worker waits for its
    // writes and finds it either way.
    const { dataUrl } = await api<{ dataUrl?: string }>(`/api/runs/${encodeURIComponent(runId)}/images/${eventId}`);
    return dataUrl;
  } catch {
    return undefined;
  }
}

type Entry = { promise: Promise<string | undefined>; refs: number };
const loaded = new Map<string, Entry>();
function acquire(key: string, runId: string, eventId: number) {
  let entry = loaded.get(key);
  if (!entry) loaded.set(key, (entry = { promise: load(runId, eventId), refs: 0 }));
  entry.refs++;
  return entry;
}
function release(key: string) {
  // A moment later, so the picture shown until its successor is ready stays valid meanwhile.
  setTimeout(() => {
    const entry = loaded.get(key);
    if (!entry || --entry.refs > 0) return;
    loaded.delete(key);
    void entry.promise.then((url) => url?.startsWith("blob:") && URL.revokeObjectURL(url));
  }, 3000);
}

/** The picture's URL, or the previous picture's while the next one loads (no flicker). */
export function useRunImage(source?: PictureSource): string | undefined {
  const direct = typeof source?.dataUrl === "string" ? source.dataUrl : undefined;
  const key =
    !direct && source?.image && source.runId && typeof source.eventId === "number"
      ? `${source.runId}:${source.eventId}`
      : undefined;
  const [shown, setShown] = useState<{ key: string; url?: string }>();
  useEffect(() => {
    if (!key) return;
    let live = true;
    const entry = acquire(key, source!.runId!, source!.eventId!);
    void entry.promise.then((url) => {
      if (live) setShown({ key, url });
    });
    return () => {
      live = false;
      release(key);
    };
  }, [key]);
  if (direct) return direct;
  return key ? shown?.url : undefined;
}

export function RunImage({ source, ...props }: { source?: PictureSource } & ImgHTMLAttributes<HTMLImageElement>) {
  const src = useRunImage(source);
  return src ? <img {...props} src={src} /> : null;
}
