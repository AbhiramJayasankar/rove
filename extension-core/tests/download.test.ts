import { afterEach, describe, expect, it, vi } from "vitest";
import { blobsWork, dataUrl, downloadJson, downloadText } from "../../src/transport";

afterEach(() => vi.unstubAllGlobals());
/** Chrome with jammed Blobs: a read never comes back. */
const jam = () => {
  vi.stubGlobal("Blob", class { text() { return new Promise(() => {}); } });
  const download = vi.fn(async (_options: { url: string; filename: string }) => 1);
  vi.stubGlobal("chrome", { downloads: { download } });
  return download;
};

describe("saving files when Chrome's Blob storage is jammed", () => {
  it("tells a jam from a working browser", async () => {
    expect(await blobsWork()).toBe(true);
    expect(await blobsWork(() => new Promise(() => {}), 20)).toBe(false);
    expect(await blobsWork(() => Promise.reject(new Error("no")), 20)).toBe(false);
  });
  it("carries any text in a data: URL", () => {
    const text = "Rs 149 ✓ नमस्ते\n".repeat(5000);
    const [head, data] = dataUrl(text, "text/markdown").split(",");
    expect(head).toBe("data:text/markdown;charset=utf-8;base64");
    expect(Buffer.from(data, "base64").toString("utf8")).toBe(text);
  });
  it("saves a chat another way, but never puts API keys in Chrome's download list", async () => {
    const download = jam();
    await downloadText("# Chat", "chat.md", "text/markdown");
    expect(download).toHaveBeenCalledWith(expect.objectContaining({ filename: "chat.md", url: expect.stringMatching(/^data:text\/markdown/) }));
    await expect(downloadJson({ apiKey: "sk-1" }, "rove-settings.json", { secret: true })).rejects.toThrow("Restart Chrome");
    expect(download).toHaveBeenCalledTimes(1);
  });
});
