import { test, expect, chromium, type BrowserContext } from "@playwright/test";
import { execFileSync } from "node:child_process";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { DEFAULT_SETTINGS } from "../../shared/defaults";

/*
 * Upgrade check: a chat recorded by an older build (pictures inside its events, every request with
 * its full message list) is opened by this build in the same profile. Its pictures must move to
 * their own store, still show, still reach the model on a follow-up, and export in full.
 *
 *   OLD_REF=<older commit> npx playwright test -c playwright.perf.config.ts upgrade
 */
const OLD_REF = process.env.OLD_REF || "HEAD";
const root = path.resolve("test-results/upgrade");
let server: http.Server, origin: string;
const bodies: any[] = [];
let requests = 0;
const contexts: BrowserContext[] = [];
const log = (text: string) => console.log(`[upgrade] ${text}`);

function sse(response: http.ServerResponse, n: number, steps: number) {
  response.writeHead(200, { "content-type": "text/event-stream" });
  const send = (delta: any, finish?: string) =>
    response.write(`data: ${JSON.stringify({ id: `r${n}`, choices: [{ index: 0, delta, ...(finish ? { finish_reason: finish } : {}) }] })}\n\n`);
  send({ reasoning_content: `Planning step ${n}. ` });
  if (n < steps) {
    const call = n === 1
      ? { name: "browser_navigate", args: { url: `${origin}/page`, newTab: true } }
      : { name: "browser_scroll", args: { deltaY: 300 } };
    send({ tool_calls: [{ index: 0, id: `call_${n}`, type: "function", function: { name: call.name, arguments: JSON.stringify(call.args) } }] }, "tool_calls");
  } else send({ content: `Done after ${n} requests.` }, "stop");
  response.end("data: [DONE]\n\n");
}

async function launch(extension: string) {
  const context = await chromium.launchPersistentContext(path.join(root, "profile"), {
    channel: "chromium", headless: true, viewport: { width: 1100, height: 800 },
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
  });
  contexts.push(context);
  return context;
}
async function rpc(context: BrowserContext, id: string, route: string, method = "GET", body?: unknown) {
  const page = context.pages().find((p) => p.url().startsWith(`chrome-extension://${id}/`))!;
  return page.evaluate(async ({ route, method, body }) => {
    const port = chrome.runtime.connect({ name: "rove-rpc" });
    const text = await new Promise<string>((resolve, reject) => {
      const chunks: string[] = [];
      port.onMessage.addListener((m: any) => {
        if (m.type === "chunk") chunks.push(m.data);
        else if (m.type === "end") resolve(chunks.join(""));
        else reject(new Error(m.error));
      });
      port.onDisconnect.addListener(() => reject(new Error("rove-rpc disconnected")));
      const header = JSON.stringify({ path: route, method });
      port.postMessage({ type: "chunk", data: body === undefined ? header : `${header.slice(0, -1)},"body":${JSON.stringify(body)}}` });
      port.postMessage({ type: "end" });
    });
    port.disconnect();
    return JSON.parse(text);
  }, { route, method, body });
}
async function open(context: BrowserContext) {
  const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker");
  const id = new URL(worker.url()).host;
  const page = await context.newPage();
  await page.goto(`chrome-extension://${id}/index.html`);
  await expect(page.getByRole("button", { name: "Settings", exact: true })).toBeVisible();
  return { id, page };
}
async function finish(context: BrowserContext, id: string, runId: string) {
  await expect.poll(async () => (await rpc(context, id, `/api/runs/${runId}`)).status, { timeout: 60_000 }).toBe("completed");
}

test.beforeAll(async () => {
  fs.rmSync(root, { recursive: true, force: true });
  fs.mkdirSync(root, { recursive: true });
  // The older build exactly as it was committed.
  execFileSync("git", ["archive", "-o", path.join(root, "old.tar"), OLD_REF, "extension"]);
  fs.mkdirSync(path.join(root, "old"));
  execFileSync("tar", ["-xf", "old.tar", "-C", "old"], { cwd: root });
  fs.cpSync(path.resolve("extension"), path.join(root, "new"), { recursive: true });
  server = http.createServer(async (request, response) => {
    if (request.url === "/page") {
      response.setHeader("content-type", "text/html");
      response.end(`<!doctype html><title>Upgrade page</title><body style="background:linear-gradient(#fff,#9ce)"><h1>Upgrade</h1>${"<p>Line of text to scroll past.</p>".repeat(200)}</body>`);
      return;
    }
    response.setHeader("content-type", "application/json");
    if (request.url?.endsWith("/models")) {
      response.end(JSON.stringify({ data: [{ id: "up:free", name: "Upgrade model", context_length: 131072, architecture: { input_modalities: ["text", "image"] }, pricing: { prompt: "0", completion: "0" }, supported_parameters: ["tools"] }] }));
      return;
    }
    if (request.url?.endsWith("/chat/completions")) {
      let text = "";
      for await (const chunk of request) text += chunk;
      bodies.push(JSON.parse(text));
      // First task: 6 requests. The follow-up after the upgrade: 2 more.
      const n = ++requests;
      sse(response, n <= 6 ? n : n - 6, n <= 6 ? 6 : 2);
      return;
    }
    response.end("{}");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as any).port}`;
});
test.afterAll(async () => {
  for (const context of contexts) await context.close().catch(() => {});
  server?.closeAllConnections();
  await new Promise<void>((resolve) => server?.close(() => resolve()));
  fs.rmSync(root, { recursive: true, force: true });
});

test("a chat saved by the older build keeps its pictures, context and export after the upgrade", async () => {
  test.setTimeout(5 * 60_000);
  log("old build up");
  // 1. The older build records a chat with screenshots.
  // One extension folder, updated in place, as when the user copies a new build over the old one.
  const folder = path.join(root, "installed");
  fs.cpSync(path.join(root, "old", "extension"), folder, { recursive: true });
  let context = await launch(folder);
  let { id } = await open(context);
  await rpc(context, id, "/api/settings", "PUT", { ...DEFAULT_SETTINGS, baseUrl: origin + "/v1", model: "up:free", apiKey: "upgrade-key-123", approvalMode: "never" });
  const started = await rpc(context, id, "/api/runs", "POST", { prompt: "Look at the page", tabId: null });
  await finish(context, id, started.id);
  const before = await rpc(context, id, `/api/runs/${started.id}`);
  const oldShots = before.events.filter((e: any) => e.type === "screenshot");
  expect(oldShots.length).toBeGreaterThan(2);
  expect(oldShots.every((e: any) => String(e.data.dataUrl).startsWith("data:image/jpeg;base64,"))).toBe(true);
  await context.close();

  log("new build up");
  // 2. This build opens the same profile.
  fs.rmSync(folder, { recursive: true, force: true });
  fs.cpSync(path.join(root, "new"), folder, { recursive: true });
  // Chrome keeps running the registered worker script of an unpacked extension until it is
  // reloaded (the Reload button in chrome://extensions, after copying a new build). Playwright's
  // Chromium cannot reload a command-line extension, so drop the registration instead: the
  // worker is registered again from the folder, as a reload does.
  fs.rmSync(path.join(root, "profile", "Default", "Service Worker"), { recursive: true, force: true });
  context = await launch(folder);
  ({ id } = await open(context));

  const after = await rpc(context, id, `/api/runs/${started.id}`);
  expect(after.events.map((e: any) => e.id)).toEqual(before.events.map((e: any) => e.id));
  const shots = after.events.filter((e: any) => e.type === "screenshot");
  expect(shots.every((e: any) => e.data.dataUrl === undefined && e.data.image?.mime === "image/jpeg")).toBe(true);
  // Served the same before and after the move.
  const first = await rpc(context, id, `/api/runs/${started.id}/images/${shots[0].id}`);
  expect(first.dataUrl).toBe(oldShots[0].data.dataUrl);
  log("served after upgrade");
  // The background move (it starts a few seconds after start-up).
  const page = context.pages().find((p) => p.url().includes("/index.html"))!;
  const stored = () => page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("relay");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const count = (store: string) => new Promise<any[]>((resolve) => {
      const request = db.transaction(store).objectStore(store).getAll();
      request.onsuccess = () => resolve(request.result);
    });
    const [images, events] = await Promise.all([count("images"), count("events")]);
    db.close();
    return { images: images.filter((row) => Number.isInteger(row.eventId)).length, inline: events.filter((e: any) => typeof e.data?.dataUrl === "string").length };
  });
  await expect.poll(stored, { timeout: 30_000 }).toEqual({ images: oldShots.length, inline: 0 });
  const moved = await rpc(context, id, `/api/runs/${started.id}/images/${shots.at(-1).id}`);
  expect(moved.dataUrl).toBe(oldShots.at(-1).data.dataUrl);

  log("migrated");
  // 3. The panel shows the chat's newest screenshot, loaded from the picture store.
  await page.goto(`chrome-extension://${id}/index.html?run=${started.id}`);
  const view = page.locator(".browser-viewport img");
  await expect(view).toHaveAttribute("src", /^blob:chrome-extension:/, { timeout: 15_000 });
  expect(await view.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true);

  log("panel shows picture");
  // 4. A follow-up sends the earlier screenshots that fit the image budget back to the model.
  const sent = bodies.length;
  await rpc(context, id, `/api/runs/${started.id}/messages`, "POST", { message: "And now?", tabId: null });
  await finish(context, id, started.id);
  const followUp = bodies[sent];
  const images = followUp.messages.flatMap((m: any) => (Array.isArray(m.content) ? m.content : [])).filter((p: any) => p.type === "image_url");
  expect(images.length).toBeGreaterThan(0);
  const known = new Set(oldShots.map((e: any) => e.data.dataUrl));
  expect(images.every((p: any) => known.has(p.image_url.url))).toBe(true);

  log("follow-up done");
  // 5. The export has every picture inline and every request with its full message list.
  const exported = await rpc(context, id, `/api/runs/${started.id}/export`);
  const exportedShots = exported.events.filter((e: any) => e.type === "screenshot");
  expect(exportedShots.every((e: any) => String(e.data.dataUrl).startsWith("data:image/jpeg;base64,"))).toBe(true);
  expect(exported.events.filter((e: any) => e.type === "model_request").every((e: any) => Array.isArray(e.data.messages) && !e.data.messageDelta)).toBe(true);
  // ...and the follow-up's later requests were stored as changes only.
  const raw = await rpc(context, id, `/api/runs/${started.id}`);
  expect(raw.events.filter((e: any) => e.type === "model_request").some((e: any) => e.data.messageDelta)).toBe(true);
  await context.close();
});
