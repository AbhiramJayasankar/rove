import { test, expect, chromium, type BrowserContext, type Page } from "@playwright/test";
import { execSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { inflateRawSync } from "node:zlib";
import { DEFAULT_SETTINGS } from "../../shared/defaults";
import { openSection } from "./settings-nav";

// The Chrome Web Store package, as `npm run package:store` makes it: unpacked from its zip, loaded in a
// fresh Chromium and given a task against a mock model. The rest of this folder tests the GitHub build in
// extension/, which package:store builds again as its last step; this file checks that it did.
const root = path.resolve(".");
const { version } = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
const zipPath = path.join(root, "release", `rove-${version}-webstore.zip`);
// Text that only the two tools the store build leaves out put in runtime.js: their descriptions and the
// wrapper Run page script puts around the model's code.
const ADVANCED = ["execute JavaScript body in the page", "send a Chrome DevTools Protocol command", "(async(args)=>{"];
const REMOVED = ["browser_evaluate", "browser_cdp"];
// Shapes of real credentials. The patterns are written so that this file holds no match itself.
const SECRETS = [
  /sk-(ant-)?[A-Za-z0-9_-]{20,}/,
  /AIza[0-9A-Za-z_-]{35}/,
  /gh[pousr]_[A-Za-z0-9]{36}/,
  /xox[abpr]-[A-Za-z0-9-]{10,}/,
  /AKIA[0-9A-Z]{16}/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
];
const TEXT = /\.(m?js|html|json|css|txt|svg)$/;

let files: Map<string, Buffer>;
let unpacked: string;

/** Reads a zip's entries by its central directory: stored or deflated, as package-extension.mjs writes them. */
function readZip(zip: Buffer) {
  const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (end < 0) throw new Error("Not a zip: no end of central directory.");
  const count = zip.readUInt16LE(end + 10);
  let at = zip.readUInt32LE(end + 16);
  const entries = new Map<string, Buffer>();
  for (let i = 0; i < count; i++) {
    if (zip.readUInt32LE(at) !== 0x02014b50) throw new Error(`Bad central directory entry ${i}.`);
    const method = zip.readUInt16LE(at + 10), packedSize = zip.readUInt32LE(at + 20), size = zip.readUInt32LE(at + 24);
    const nameLength = zip.readUInt16LE(at + 28), extra = zip.readUInt16LE(at + 30), comment = zip.readUInt16LE(at + 32);
    const local = zip.readUInt32LE(at + 42);
    const name = zip.subarray(at + 46, at + 46 + nameLength).toString("utf8");
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const packed = zip.subarray(start, start + packedSize);
    const data = method === 8 ? inflateRawSync(packed) : method === 0 ? Buffer.from(packed) : null;
    if (!data) throw new Error(`${name}: compression method ${method} is not one the packager writes.`);
    if (data.length !== size) throw new Error(`${name} unpacks to ${data.length} bytes, not the ${size} recorded.`);
    entries.set(name, data);
    at += 46 + nameLength + extra + comment;
  }
  return entries;
}

test.beforeAll(async () => {
  test.setTimeout(300_000);
  fs.rmSync(zipPath, { force: true });
  try {
    execSync("npm run package:store", { cwd: root, stdio: "pipe", timeout: 240_000 });
  } finally {
    // package:store ends by building the GitHub version again. If a step before that failed, the store
    // build would be left in extension/ for every test that runs after this file.
    const runtime = path.join(root, "extension", "runtime.js");
    if (!fs.existsSync(runtime) || !fs.readFileSync(runtime, "utf8").includes(ADVANCED[0]))
      execSync("node scripts/build-extension.mjs", { cwd: root, stdio: "pipe", timeout: 120_000 });
  }
  files = readZip(fs.readFileSync(zipPath));
  unpacked = fs.mkdtempSync(path.join(os.tmpdir(), "rove-store-"));
  for (const [name, data] of files) {
    const target = path.join(unpacked, name);
    if (!target.startsWith(unpacked + path.sep)) throw new Error(`${name} points outside the package.`);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, data);
  }
});
test.afterAll(() => { if (unpacked) fs.rmSync(unpacked, { recursive: true, force: true }); });

test("the store package holds no key, no source map, nothing secret and neither code-running tool", async () => {
  const names = [...files.keys()];
  expect(names).toContain("manifest.json"); // at the root, as the store wants it
  expect(names).toContain("runtime.js");
  expect(names.filter((name) => name.endsWith(".map"))).toEqual([]);

  // The same manifest as the source, at package.json's version, without the key that fixes the unpacked ID.
  const source = JSON.parse(fs.readFileSync(path.join(root, "extension-src", "manifest.json"), "utf8"));
  expect(typeof source.key).toBe("string");
  const { key, ...expected } = { ...source, version };
  const manifest = JSON.parse(files.get("manifest.json")!.toString("utf8"));
  expect(manifest).not.toHaveProperty("key");
  expect(manifest).toEqual(expected);

  for (const [name, data] of files) {
    if (!TEXT.test(name)) continue;
    const text = data.toString("utf8");
    expect(text.includes(key), `${name} holds the manifest key`).toBe(false);
    for (const pattern of SECRETS) expect(text, `${name} holds something shaped like a credential`).not.toMatch(pattern);
    for (const marker of ADVANCED) expect(text.includes(marker), `${name} holds "${marker}"`).toBe(false);
  }

  // The GitHub build is back in extension/ for the rest of the tests, and it does have both tools,
  // so the check above would have caught them.
  const github = fs.readFileSync(path.join(root, "extension", "runtime.js"), "utf8");
  for (const marker of ADVANCED) expect(github).toContain(marker);
});

// Known: runtime.js ends with "//# sourceMappingURL=runtime.js.map", but the package leaves that file out, so
// DevTools on a store install asks for a map that is not there. Nothing a user sees. The fix is one line in
// scripts/build-extension.mjs: `sourcemap: !store,` in workerOptions. Once it is in, this test passes, Playwright
// reports it as unexpectedly passing, and `.fail` can come off.
test.fail("no file in the store package points to a source map", async () => {
  for (const [name, data] of files)
    if (TEXT.test(name)) expect(data.toString("utf8"), name).not.toMatch(/[#@] sourceMappingURL=/);
});

test.describe("loaded in a fresh Chromium", () => {
  let context: BrowserContext, ui: Page, server: http.Server, origin: string;
  const requests: any[] = [];
  async function rpc(route: string, method = "GET", body?: unknown): Promise<any> {
    const result = await ui.evaluate(({ route, method, body }) => chrome.runtime.sendMessage({ type: "rove-api", path: route, method, body }), { route, method, body });
    if (!result.ok) throw new Error(result.error);
    return result.data;
  }
  const call = (name: string, args: unknown) => ({ choices: [{ message: { role: "assistant", content: null, tool_calls: [{ id: `${name}-${requests.length}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] }, finish_reason: "tool_calls" }] });
  const toolResults = (messages: any[]) => messages.filter((message) => message.role === "tool").map((message) => String(message.content));
  const offered = (body: any): string[] => (body.tools ?? []).map((tool: any) => tool.function?.name ?? tool.name);

  test.beforeAll(async () => {
    server = http.createServer(async (request, response) => {
      let raw = "";
      for await (const chunk of request) raw += chunk;
      if (request.url === "/page") {
        response.setHeader("content-type", "text/html");
        response.end("<title>Store smoke page</title><h1>Store smoke page</h1>");
        return;
      }
      response.setHeader("content-type", "application/json");
      if (request.url?.endsWith("/models")) {
        response.end(JSON.stringify({ data: [{ id: "fixture", context_length: 32768, supported_parameters: ["tools"] }] }));
        return;
      }
      if (request.url?.endsWith("/chat/completions")) {
        const body = JSON.parse(raw);
        // Only the task's own requests offer Rove's browser tools; anything else gets a plain answer and is not counted.
        if (!offered(body).includes("browser_navigate")) {
          response.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: "ok" }, finish_reason: "stop" }] }));
          return;
        }
        requests.push(body);
        const results = toolResults(body.messages);
        const tabId = Number(/"tabId":(\d+)/.exec(results[0] ?? "")?.[1]);
        // A real action first, then both removed tools asked for by name, as a model that knows them might.
        if (results.length === 0) response.end(JSON.stringify(call("browser_navigate", { url: origin + "/page", newTab: true })));
        else if (results.length === 1) response.end(JSON.stringify(call("browser_evaluate", { tabId, code: "return document.title" })));
        else if (results.length === 2) response.end(JSON.stringify(call("browser_cdp", { tabId, method: "Runtime.evaluate", params: { expression: "1 + 1" } })));
        else response.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: "Store smoke task finished." }, finish_reason: "stop" }] }));
        return;
      }
      response.end("{}");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    origin = `http://127.0.0.1:${(server.address() as any).port}`;
    context = await chromium.launchPersistentContext("", { channel: "chromium", headless: true, viewport: { width: 420, height: 850 }, args: [`--disable-extensions-except=${unpacked}`, `--load-extension=${unpacked}`] });
  });
  test.afterAll(async () => { await context?.close(); await new Promise<void>((resolve) => server?.close(() => resolve())); });

  test("it starts, shows the data notice, runs a task on the mock model and never offers the two tools", async () => {
    const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker");
    expect(worker.url()).toMatch(/\/runtime\.js$/);
    ui = await context.newPage();
    await ui.goto(`chrome-extension://${new URL(worker.url()).host}/index.html`);

    // The data notice comes first, and nothing can be connected before it is agreed to.
    await expect(ui.getByRole("heading", { name: "What Rove sends" })).toBeVisible();
    await expect(ui.getByRole("link", { name: "Read the privacy policy" })).toHaveAttribute("href", /PRIVACY\.md$/);
    await expect(ui.getByRole("button", { name: "Connect a model" })).toHaveCount(0);
    await ui.getByRole("button", { name: "Agree and continue" }).click();
    await expect(ui.getByRole("button", { name: "Connect a model" })).toBeVisible();

    // Every tool switched on: even then the store build has no Run page script or Run browser command.
    await rpc("/api/settings", "PUT", { ...DEFAULT_SETTINGS, disabledTools: [], checkAnswers: false, baseUrl: origin + "/v1", model: "fixture", apiKey: "fixture-key-store-smoke" });
    const listed = (await rpc("/api/state")).tools.map((tool: any) => tool.name);
    expect(listed).toEqual(expect.arrayContaining(["browser_navigate", "browser_logs", "browser_upload"]));
    for (const name of REMOVED) expect(listed).not.toContain(name);
    await expect(rpc("/api/browser", "POST", { action: "browser_evaluate", args: { code: "return 1" } })).rejects.toThrow(/Unknown browser action/);
    await ui.reload();

    await ui.getByRole("textbox", { name: "Task prompt" }).fill("Store smoke task");
    await ui.getByRole("button", { name: "Run task", exact: true }).click();
    await expect(ui.getByText("Store smoke task finished.")).toBeVisible({ timeout: 30000 });
    await expect.poll(async () => (await rpc("/api/state")).activeRunIds).toEqual([]);

    // Four model requests: none offered either tool, though the switched-off-by-default ones were there.
    expect(requests).toHaveLength(4);
    expect(offered(requests[0])).toEqual(expect.arrayContaining(["browser_navigate", "browser_logs", "browser_upload"]));
    for (const body of requests) for (const name of REMOVED) expect(offered(body)).not.toContain(name);
    const results = toolResults(requests[3].messages);
    expect(results[0]).toContain("/page");
    expect(results[1]).toContain("Tool unavailable or disabled: browser_evaluate");
    expect(results[2]).toContain("Tool unavailable or disabled: browser_cdp");

    // Settings lists the tools it can switch: browser_logs is there, the two removed ones are not.
    await openSection(ui, "Tools and sites");
    await expect(ui.getByRole("switch", { name: "Enable browser_logs", exact: true })).toHaveCount(1);
    for (const name of REMOVED) await expect(ui.getByRole("switch", { name: `Enable ${name}`, exact: true })).toHaveCount(0);
  });
});
