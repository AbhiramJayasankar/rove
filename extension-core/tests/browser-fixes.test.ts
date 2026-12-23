import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

describe("browser.js review fixes", () => {
  let send: ReturnType<typeof vi.fn>;
  let browser: typeof import("../../extension-src/browser.js");
  const downloads = [
    { id: 1, url: "https://bank.example/statement.pdf", filename: "C:/statement.pdf", state: "complete", bytesReceived: 10, totalBytes: 10 },
    { id: 2, url: "https://mail.example/attachment/secret.txt", filename: "C:/secret.txt", state: "complete", bytesReceived: 20, totalBytes: 20 },
    { id: 3, url: "https://docs.example/guide.pdf", filename: "C:/guide.pdf", state: "complete", bytesReceived: 30, totalBytes: 30 },
  ];

  beforeEach(async () => {
    vi.resetModules();
    send = vi.fn(async (_target: any, method: string) => {
      if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "top", url: "https://docs.example/" } } };
      if (method === "Runtime.evaluate") return { result: { value: { doc: 1, url: "https://docs.example/", title: "Docs", lines: [] } } };
      return {};
    });
    const tab = { id: 7, url: "https://docs.example/", title: "Docs", windowId: 1, active: true };
    const listener = { addListener: vi.fn(), removeListener: vi.fn() };
    vi.stubGlobal("chrome", {
      runtime: { id: "rove" },
      tabs: { get: vi.fn(async () => tab), query: vi.fn(async () => [tab]), onCreated: listener, onRemoved: listener, onUpdated: listener, onActivated: listener },
      downloads: { search: vi.fn(async () => downloads), cancel: vi.fn(async () => {}) },
      debugger: { attach: vi.fn(async () => {}), detach: vi.fn(async () => {}), sendCommand: send, onEvent: listener, onDetach: listener },
    });
    browser = await import("../../extension-src/browser.js");
  });

  afterEach(() => vi.unstubAllGlobals());

  it("r03-5: hides blocked downloads and withholds URL path and filename on ask downloads", async () => {
    const refusal = (url: string) => {
      if (url.includes("bank.example")) return new Error("This is on bank.example, which the user's site rules block.");
      if (url.includes("mail.example")) return new Error("The user's site rules say to ask before acting on mail.example.");
      return undefined;
    };
    const list = await browser.perform("browser_downloads", { action: "list" }, () => {}, false, { refusal });
    expect(list).toEqual([
      { id: 2, url: "https://mail.example/", filename: "[withheld]", state: "complete", bytesReceived: 20, totalBytes: 20 },
      { id: 3, url: "https://docs.example/guide.pdf", filename: "C:/guide.pdf", state: "complete", bytesReceived: 30, totalBytes: 30 },
    ]);
  });

  it("r12-8/r12-3: validates keySequence bounds and dispatches punctuation, Shift+letter, and mac selectAll", async () => {
    expect(() => browser.keySequence("ArrowDown*0")).toThrow("1 to 100");
    expect(() => browser.keySequence("ArrowDown*101")).toThrow("1 to 100");
    expect(browser.keySequence("Enter*2")).toEqual(["Enter", "Enter"]);

    await browser.perform("browser_press_key", { tabId: 7, key: "Control++" });
    await browser.perform("browser_press_key", { tabId: 7, key: "Shift+a" });
    await browser.perform("browser_press_key", { tabId: 7, key: "Meta+A" });
    const keys = send.mock.calls.filter(([, m]) => m === "Input.dispatchKeyEvent").map(([, , p]) => p);
    expect(keys.find((k) => k.type === "keyDown" && k.code === "Equal")).toMatchObject({ key: "+", windowsVirtualKeyCode: 187, modifiers: 2 });
    expect(keys.find((k) => k.type === "keyDown" && k.code === "KeyA" && k.modifiers === 8)).toMatchObject({ key: "A", text: "A", unmodifiedText: "a" });
    expect(keys.find((k) => k.type === "keyDown" && k.code === "KeyA" && k.modifiers === 4)).toMatchObject({ key: "a", commands: ["selectAll"] });
  });

  it("r03-2: refuses browser_cdp Page.navigate to a URL blocked by site rules", async () => {
    const refusal = (url: string) => (url.includes("bank.example") ? new Error("Blocked by site rules") : undefined);
    await expect(
      browser.perform("browser_cdp", { tabId: 7, method: "Page.navigate", params: { url: "https://bank.example/" } }, () => {}, false, { refusal }),
    ).rejects.toThrow("Blocked by site rules");
    expect(send.mock.calls.some(([, m]) => m === "Page.navigate")).toBe(false);
  });
});
