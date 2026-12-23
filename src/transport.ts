function runtime() {
  if (typeof chrome === "undefined" || !chrome.runtime?.id)
    throw new Error(
      "Open Rove from its Chrome extension to use the workbench.",
    );
  return chrome.runtime;
}

export async function api<T>(path: string, options?: RequestInit & { rawJson?: boolean }): Promise<T> {
  if (options?.body != null && typeof options.body !== "string")
    throw new Error("Rove requests must use JSON.");
  options?.signal?.throwIfAborted();
  const header = JSON.stringify({ path, method: options?.method || "GET" });
  // Preserve serialized request bodies without another copy.
  let request =
    options?.body == null
      ? header
      : `${header.slice(0, -1)},"body":${options.body}}`;
  const port = runtime().connect({ name: "rove-rpc" });
  return new Promise<T>((resolve, reject) => {
    const chunks: string[] = [];
    let settled = false;
    const cleanup = () => {
      options?.signal?.removeEventListener("abort", abort);
      port.disconnect();
      chunks.length = 0;
      request = "";
    };
    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };
    const abort = () =>
      fail(
        new Error(
          "The request was cancelled before its result was confirmed. Check task history before trying the action again.",
        ),
      );
    options?.signal?.addEventListener("abort", abort, { once: true });
    port.onMessage.addListener(
      (message: { type: string; data?: string; error?: string }) => {
        if (settled) return;
        if (message.type === "error") {
          fail(
            new Error(message.error || "The action could not be completed."),
          );
        } else if (
          message.type === "chunk" &&
          typeof message.data === "string"
        ) {
          chunks.push(message.data);
        } else if (message.type === "end") {
          try {
            const serialized = chunks.join("");
            const value = (options?.rawJson ? serialized : JSON.parse(serialized)) as T;
            settled = true;
            cleanup();
            resolve(value);
          } catch {
            fail(
              new Error(
                "The extension returned an unreadable result. Check task history before trying the action again.",
              ),
            );
          }
        }
      },
    );
    port.onDisconnect.addListener(() => {
      void chrome.runtime.lastError;
      fail(
        new Error(
          "The extension disconnected before confirming the result. The action may have completed. Check task history before trying it again.",
        ),
      );
    });
    void (async () => {
      try {
        for (
          let offset = 0;
          offset < request.length && !settled;
          offset += 1_000_000
        ) {
          port.postMessage({
            type: "chunk",
            data: request.slice(offset, offset + 1_000_000),
          });
          // Yield between batches so large history transfers do not block the workbench.
          if (offset && offset % 8_000_000 === 0)
            await new Promise<void>((done) => setTimeout(done, 0));
        }
        if (!settled) port.postMessage({ type: "end" });
      } catch {
        fail(
          new Error(
            "The request could not be sent completely. Check task history before trying the action again.",
          ),
        );
      }
    })();
  });
}

/** EventSource interface backed entirely by the extension's runtime event port. */
export class RuntimeEventSource {
  onopen: ((event: Event) => unknown) | null = null;
  onerror: ((event: Event) => unknown) | null = null;
  private listeners = new Map<string, Set<(event: MessageEvent) => void>>();
  private port: chrome.runtime.Port | null = null;
  private closed = false;
  private reconnect: ReturnType<typeof setTimeout> | undefined;

  constructor(_path = "/api/events") {
    queueMicrotask(() => this.connect());
  }

  private connect() {
    if (this.closed) return;
    try {
      const port = runtime().connect({ name: "rove-events" });
      this.port = port;
      port.onMessage.addListener(
        (message: { type?: string; data?: unknown }) => {
          if (this.closed || !message.type) return;
          // The port already delivers a structured copy; hand it over as is (no JSON round trip).
          const event = new MessageEvent(message.type, { data: message.data });
          this.listeners
            .get(message.type)
            ?.forEach((listener) => listener(event));
        },
      );
      port.onDisconnect.addListener(() => {
        void chrome.runtime.lastError;
        if (this.port === port) this.port = null;
        if (!this.closed) {
          this.onerror?.(new Event("error"));
          this.reconnect = setTimeout(() => this.connect(), 1000);
        }
      });
      this.onopen?.(new Event("open"));
    } catch {
      this.onerror?.(new Event("error"));
      if (!this.closed) this.reconnect = setTimeout(() => this.connect(), 1500);
    }
  }

  addEventListener(type: string, listener: (event: MessageEvent) => void) {
    const listeners = this.listeners.get(type) || new Set();
    listeners.add(listener);
    this.listeners.set(type, listeners);
  }

  close() {
    this.closed = true;
    clearTimeout(this.reconnect);
    this.port?.disconnect();
    this.port = null;
    this.listeners.clear();
  }
}

/** Chrome's Blob storage can jam until Chrome restarts: every Blob in the browser then waits for good,
 *  and a file made from one never starts to download. A read that does not come back shows it. */
export function blobsWork(read: () => Promise<unknown> = () => new Blob(["x"]).text(), wait = 1500): Promise<boolean> {
  return Promise.race([
    read().then(() => true, () => false),
    new Promise<boolean>((resolve) => setTimeout(() => resolve(false), wait)),
  ]);
}

/** Text as a data: URL. Base64 of the UTF-8 bytes: percent-encoding would triple other scripts. */
export function dataUrl(text: string, type: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 32768) binary += String.fromCharCode(...bytes.subarray(i, i + 32768));
  return `data:${type};charset=utf-8;base64,${btoa(binary)}`;
}

const JAMMED = "Chrome could not create the file. Restart Chrome, then try again.";
/** One message to Chrome carries at most 64 MB, and base64 adds a third. */
const DATA_URL_LIMIT = 40_000_000;

/** Save text to the Downloads folder. `secret` marks files with API keys: Chrome keeps a data: URL,
 *  contents and all, in its download list, so those are only ever saved through a Blob. */
export async function downloadText(text: string, filename: string, type = "text/plain", { secret = false } = {}) {
  if (await blobsWork()) {
    const url = URL.createObjectURL(new Blob([text], { type: `${type};charset=utf-8` }));
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    return;
  }
  if (secret || text.length > DATA_URL_LIMIT) throw new Error(JAMMED);
  await chrome.downloads.download({ url: dataUrl(text, type), filename, conflictAction: "uniquify" });
}

export const downloadJson = (value: unknown, filename: string, options?: { secret?: boolean }) =>
  downloadText(JSON.stringify(value, null, 2), filename, "application/json", options);
