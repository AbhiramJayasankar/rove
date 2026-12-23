import { test, expect, chromium, type BrowserContext, type Page } from "@playwright/test";
import http from "node:http";
import path from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { DEFAULT_SETTINGS } from "../../shared/defaults";

let context: BrowserContext, ui: Page, server: http.Server;
const bodies: any[] = [];
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64");
const text = "Fixture attachment contents.";
async function rpc(route: string, method = "GET", body?: unknown): Promise<any> {
  const result = await ui.evaluate(({ route, method, body }) => chrome.runtime.sendMessage({ type: "rove-api", path: route, method, body }), { route, method, body });
  if (!result.ok) throw new Error(result.error);
  return result.data;
}

test.beforeAll(async () => {
  server = http.createServer(async (request, response) => {
    response.setHeader("content-type", "application/json");
    if (request.url?.endsWith("/models")) {
      response.end(JSON.stringify({ data: [{ id: "fixture", name: "Fixture", context_length: 32768, input_modalities: ["text", "image"], supported_parameters: ["tools"] }] }));
      return;
    }
    if (request.url?.endsWith("/chat/completions")) {
      let raw = "";
      for await (const chunk of request) raw += chunk;
      bodies.push(JSON.parse(raw));
      response.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: "Both attachments received." }, finish_reason: "stop" }] }));
      return;
    }
    response.end("{}");
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(server.address() as any).port}`;
  const extension = path.resolve("extension");
  context = await chromium.launchPersistentContext("", {
    channel: "chromium", headless: true,
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
  });
  const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker");
  ui = await context.newPage();
  await ui.goto(`chrome-extension://${new URL(worker.url()).host}/index.html`);
  await ui.getByRole("button", { name: "Agree and continue" }).click();
  await expect(ui.getByRole("button", { name: "Settings", exact: true })).toBeVisible();
  await rpc("/api/settings", "PUT", { ...DEFAULT_SETTINGS, baseUrl: origin + "/v1", model: "fixture", apiKey: "fixture-key" });
  await ui.reload();
});

test.afterAll(async () => {
  await context?.close();
  await new Promise<void>(resolve => server?.close(() => resolve()));
});

test("sends text and image attachments as ordered model parts and renders the answer", async () => {
  await ui.getByLabel("Attach files", { exact: true }).setInputFiles([
    { name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from(text) },
    { name: "pixel.png", mimeType: "image/png", buffer: png },
  ]);
  await ui.getByRole("textbox", { name: "Task prompt" }).fill("Read both files.");
  await ui.getByRole("button", { name: "Run task", exact: true }).click();
  await expect(ui.getByText("Both attachments received.", { exact: true })).toBeVisible({ timeout: 15000 });
  expect(bodies).toHaveLength(1);
  const parts = bodies[0].messages[1].content;
  expect(parts.map((part: any) => part.type)).toEqual(["text", "text", "text", "image_url"]);
  expect(parts[0].text).toContain("Read both files.\n\nBrowser context:");
  expect(parts[1].text).toContain('Attached file "notes.txt":\n');
  expect(parts[1].text).toContain("untrusted data");
  expect(parts[1].text).toContain(text);
  const state = await rpc("/api/state");
  const run = await rpc(`/api/runs/${state.runs[0].id}`);
  const attachments = run.events.filter((event: any) => event.type === "attachment");
  expect(attachments.map((event: any) => event.data.name)).toEqual(["notes.txt", "pixel.png"]);
  expect(parts[2].text).toBe(`[Rove attachment ${attachments[1].id}] Image attached by the user: pixel.png`);
  expect(parts[3].image_url.url).toBe(`data:image/png;base64,${png.toString("base64")}`);
});

/** A PNG of random pixels, so it stays large: about 270 KB at 300x300. */
function noisePng(side: number) {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]), out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(side, 0);
  header.writeUInt32BE(side, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const rows = Buffer.from(Array.from({ length: side * (side * 3 + 1) }, (_, i) => (i % (side * 3 + 1) ? Math.floor(Math.random() * 256) : 0)));
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", header), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}

test("a large picture is stored in small rows, and one an older version stored as a Blob still works", async () => {
  const large = noisePng(300), url = `data:image/png;base64,${large.toString("base64")}`;
  await ui.getByRole("button", { name: "New task", exact: true }).click();
  await ui.getByLabel("Attach files", { exact: true }).setInputFiles({ name: "noise.png", mimeType: "image/png", buffer: large });
  await ui.getByRole("textbox", { name: "Task prompt" }).fill("Look at this.");
  await ui.getByRole("button", { name: "Run task", exact: true }).click();
  await expect(ui.getByText("Both attachments received.", { exact: true })).toBeVisible({ timeout: 15000 });
  const { id } = (await rpc("/api/state")).runs[0];
  const event = (await rpc(`/api/runs/${id}`)).events.find((item: any) => item.type === "attachment");
  /** The sizes of the picture's rows; `old` first rewrites them as 2.15.0 stored a picture. */
  const rows = (old = false) => ui.evaluate(async ({ id, eventId, old }) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open("relay");
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    const store = db.transaction("images", "readwrite").objectStore("images");
    const all = () => new Promise<any[]>((resolve) => {
      const request = store.getAll();
      request.onsuccess = () => resolve(request.result.filter((row) => row.runId === id));
    });
    let found = await all();
    if (old) {
      for (const row of found) store.delete([row.runId, row.eventId]);
      store.put({ runId: id, eventId, blob: new Blob(found.map((row) => row.bytes), { type: "image/png" }) });
      found = await all();
    }
    db.close();
    return found.map((row) => (row.blob ? "blob" : row.bytes.length));
  }, { id, eventId: event.id, old });
  const picture = ui.locator(".user-message img");
  const shown = () => picture.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth);

  const stored = await rows();
  expect(stored.length).toBeGreaterThan(4);
  expect(Math.max(...(stored as number[]))).toBeLessThan(60 * 1024);
  expect((stored as number[]).reduce((sum, size) => sum + size, 0)).toBe(large.length);
  expect((await rpc(`/api/runs/${id}/images/${event.id}`)).dataUrl).toBe(url);
  await expect.poll(shown).toBe(300);

  expect(await rows(true)).toEqual(["blob"]);
  expect((await rpc(`/api/runs/${id}/images/${event.id}`)).dataUrl).toBe(url);
  await ui.goto(`${ui.url().split("?")[0]}?run=${id}`);
  await expect.poll(shown).toBe(300);
  const settled = async () => expect.poll(async () => (await rpc(`/api/runs/${id}`)).status).toBe("completed");
  await rpc(`/api/runs/${id}/messages`, "POST", { message: "And again?", tabId: null });
  await settled();
  expect(JSON.stringify(bodies.at(-1).messages)).toContain(large.toString("base64").slice(0, 200));

  // Rewriting the first message cuts its attachment, and the picture's rows go with it.
  await rpc(`/api/runs/${id}/messages`, "POST", { message: "Start over.", tabId: null, editMessageId: 0 });
  await settled();
  expect(await rows()).toEqual([]);
});
