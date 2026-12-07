/** Picture helpers shared by the worker and the pages. Pictures are stored as Blobs (a quarter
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
  // Chunked, so large pictures never build one huge intermediate string.
  let out = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk)
    out += btoa(String.fromCharCode.apply(null, bytes.subarray(i, i + chunk) as unknown as number[]));
  return out;
}

export function dataUrlToBlob(dataUrl: string): Blob {
  const comma = dataUrl.indexOf(",");
  const mime = dataUrl.slice(5, dataUrl.indexOf(";"));
  return new Blob([base64ToBytes(dataUrl.slice(comma + 1)) as BlobPart], { type: mime });
}

export async function blobToDataUrl(blob: Blob): Promise<string> {
  return `data:${blob.type || "image/jpeg"};base64,${bytesToBase64(new Uint8Array(await blob.arrayBuffer()))}`;
}
