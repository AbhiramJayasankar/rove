import { describe, expect, it } from "vitest";
import { bytesToBase64, imageDataUrl, imageRows, joinImage } from "../../shared/images";

const picture = (size: number, mime = "image/jpeg") =>
  `data:${mime};base64,${bytesToBase64(Uint8Array.from({ length: size }, (_, i) => (i * 31 + (i >> 8)) % 256))}`;

describe("stored pictures", () => {
  it.each([1, 48 * 1024, 48 * 1024 + 1, 460_000])("comes back as it went in (%i bytes)", async (size) => {
    const url = picture(size, "image/png");
    expect(await imageDataUrl(imageRows("run", 7, url))).toBe(url);
  });
  it("never makes a row Chrome would keep as a Blob, or one that carries the whole picture's memory", () => {
    const rows = imageRows("run", 7, picture(460_000));
    expect(rows).toHaveLength(10);
    for (const row of rows) {
      expect(row.bytes!.length).toBeLessThan(60 * 1024);
      expect(row.bytes!.buffer.byteLength).toBe(row.bytes!.length);
    }
  });
  it("keeps every row between its own event and the next, in order", () => {
    const ids = imageRows("run", 7, picture(5_000_000)).map((row) => row.eventId);
    expect(ids[0]).toBe(7);
    expect(ids.at(-1)).toBeLessThan(8);
    expect(new Set(ids).size).toBe(ids.length);
    expect([...ids].sort((a, b) => a - b)).toEqual(ids);
  });
  it("reads a picture saved as a Blob by 2.15.0 or older", async () => {
    const blob = new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" });
    expect(joinImage([{ runId: "run", eventId: 7, blob }])).toBe(blob);
    expect(await imageDataUrl([{ runId: "run", eventId: 7, blob }])).toBe("data:image/png;base64,AQID");
  });
  it("gives up on an old Blob that Chrome never reads, instead of holding up the task", async () => {
    const blob = new Blob(["x"]);
    blob.arrayBuffer = () => new Promise(() => {});
    expect(await imageDataUrl([{ runId: "run", eventId: 7, blob }], 20)).toBeUndefined();
  });
  it("has nothing for an event without a picture", async () => {
    expect(await imageDataUrl([])).toBeUndefined();
  });
});
