/** Picture helpers shared by the worker and the pages. Pictures are stored as bytes (a quarter
 *  smaller than base64 and never held in a JavaScript string) and become data URLs only for a
 *  model request. */

export function isImageDataUrl(value: unknown): value is string {
  // Bounded search: the media type is short, and pictures are hundreds of kilobytes long.
  return typeof value === "string" && value.startsWith("data:image/") && value.lastIndexOf(";base64,", 80) !== -1;
}

export function base64ToBytes(base64: string): Uint8Array {
  const native = (Uint8Array as any).fromBase64;
  if (typeof native === "function") return native(base64);
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export function bytesToBase64(bytes: Uint8Array): string {
  if (typeof (bytes as any).toBase64 === "function") return (bytes as any).toBase64();
  // Chunked, so large pictures never build one huge intermediate string. A multiple of 3, or each
  // chunk would end in padding and the picture could not be read back.
  let out = "";
  const chunk = 0x7ffe;
  for (let i = 0; i < bytes.length; i += chunk)
    out += btoa(String.fromCharCode.apply(null, bytes.subarray(i, i + chunk) as unknown as number[]));
  return out;
}

/** A row of the `images` store. A picture is cut into rows of at most PART_BYTES: Chrome keeps a value
 *  over 64 KB as a Blob inside IndexedDB, and when its Blob storage jams (see blobsWork in
 *  src/transport.ts) such a write can wait for good, and every later write behind it. The first row has
 *  the event's own id and the media type; the others follow at fractions of an id, so one key range
 *  reads a picture and deleting a range of events deletes whole pictures. Up to 2.15.0 a picture was
 *  one row with a Blob. */
export type ImageRow = { runId: string; eventId: number; mime?: string; bytes?: Uint8Array; blob?: Blob };
const PART_BYTES = 48 * 1024;
/** More than any picture needs (192 MB), and exact in binary, so ids never collide. */
const MAX_PARTS = 4096;

export function imageRows(runId: string, eventId: number, dataUrl: string): ImageRow[] {
  const bytes = base64ToBytes(dataUrl.slice(dataUrl.indexOf(",") + 1));
  const count = Math.max(1, Math.ceil(bytes.length / PART_BYTES));
  if (count > MAX_PARTS) throw new Error("This picture is too large to save.");
  return Array.from({ length: count }, (_, part) => ({
    runId,
    eventId: eventId + part / MAX_PARTS,
    ...(part ? {} : { mime: dataUrl.slice(5, dataUrl.indexOf(";")) }),
    // A copy: storing a view would store the whole buffer behind it.
    bytes: bytes.slice(part * PART_BYTES, (part + 1) * PART_BYTES),
  }));
}
/** Every row of one event's picture. */
export const imageRange = (runId: string, eventId: number) =>
  IDBKeyRange.bound([runId, eventId], [runId, eventId + 1], false, true);

/** The stored picture, whichever version wrote it. */
export function joinImage(rows: ImageRow[]): { mime: string; bytes: Uint8Array } | Blob | undefined {
  const [first] = rows;
  if (first?.blob) return first.blob;
  if (!first?.bytes) return undefined;
  const bytes = new Uint8Array(rows.reduce((sum, row) => sum + row.bytes!.length, 0));
  let at = 0;
  for (const row of rows) { bytes.set(row.bytes!, at); at += row.bytes!.length; }
  return { mime: first.mime || "image/jpeg", bytes };
}

/** Undefined when an older version's Blob cannot be read: a jam must not hold up the task that asked. */
export async function imageDataUrl(rows: ImageRow[], wait = 5000): Promise<string | undefined> {
  const picture = joinImage(rows);
  if (!picture) return undefined;
  if (!(picture instanceof Blob)) return `data:${picture.mime};base64,${bytesToBase64(picture.bytes)}`;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const buffer = await Promise.race([
    picture.arrayBuffer(),
    new Promise<undefined>((resolve) => { timer = setTimeout(() => resolve(undefined), wait); }),
  ]).finally(() => clearTimeout(timer));
  return buffer && `data:${picture.type || "image/jpeg"};base64,${bytesToBase64(new Uint8Array(buffer))}`;
}
