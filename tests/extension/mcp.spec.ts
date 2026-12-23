import { test, expect, chromium, type BrowserContext, type Page } from "@playwright/test";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import http from "node:http";
import path from "node:path";

// Connected apps: an MCP client starts mcp/rove-mcp.mjs over stdio, and the extension connects to it.
// This drives the real server script and the real extension, the way Claude Code does.
let context: BrowserContext, ui: Page, server: http.Server, origin: string;
// Not Rove's usual port, so tests never meet a real Rove MCP server running on this machine.
let TEST_PORT = 0;
const servers: ChildProcessWithoutNullStreams[] = [];
async function rpc(route: string, method = "GET", body?: unknown): Promise<any> {
  const result = await ui.evaluate(({ route, method, body }) => chrome.runtime.sendMessage({ type: "rove-api", path: route, method, body }), { route, method, body });
  if (!result.ok) throw new Error(result.error);
  return result.data;
}
/** A line-delimited JSON-RPC client over the server's stdio. */
function mcpClient(token: string, name: string) {
  const child = spawn(process.execPath, [path.resolve("extension/mcp/rove-mcp.mjs")], { env: { ...process.env, ROVE_TOKEN: token, ROVE_MCP_PORT: String(TEST_PORT) } });
  servers.push(child);
  let buffer = "";
  let next = 1;
  const waiting = new Map<number, (value: any) => void>();
  const notifications: any[] = [];
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    buffer += chunk;
    let line: number;
    while ((line = buffer.indexOf("\n")) >= 0) {
      const message = JSON.parse(buffer.slice(0, line));
      buffer = buffer.slice(line + 1);
      if (message.id !== undefined && waiting.has(message.id)) {
        waiting.get(message.id)!(message);
        waiting.delete(message.id);
      } else notifications.push(message);
    }
  });
  const request = (method: string, params?: unknown): Promise<any> => new Promise((resolve) => {
    const id = next++;
    waiting.set(id, resolve);
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  });
  return {
    child,
    notifications,
    request,
    async start() {
      const init = await request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name, version: "1" } });
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
      return init.result;
    },
    async call(tool: string, args: Record<string, unknown> = {}) {
      return (await request("tools/call", { name: tool, arguments: args })).result;
    },
    async tools(): Promise<string[]> {
      return (await request("tools/list")).result.tools.map((tool: any) => tool.name);
    },
  };
}
const textOf = (result: any) => result.content.find((part: any) => part.type === "text")?.text ?? "";

test.beforeAll(async () => {
  server = http.createServer(async (request, response) => {
    if (request.url?.startsWith("/redirect?to=")) return void response.writeHead(302, { location: decodeURIComponent(request.url.slice(13)) }).end();
    if (request.url?.startsWith("/slowredirect?to=")) { await new Promise((resolve) => setTimeout(resolve, 700)); return void response.writeHead(302, { location: decodeURIComponent(request.url.slice(17)) }).end(); }
    if (request.url === "/shifting") {
      response.setHeader("content-type", "text/html");
      return void response.end(`<!doctype html><title>Shifting</title><ul id=l></ul><p id=log></p><script>let rows=['Asha 1387','Ravi 1420','Meera 1502','Kiran 1610'];const draw=()=>{[...l.children].forEach((li,i)=>{li.hidden=!rows[i];li.querySelector('span').textContent=rows[i]||'';li.querySelector('button').textContent='Archive '+(rows[i]||'')})};l.innerHTML=rows.map(()=>'<li><span></span> <button></button></li>').join('');draw();[...l.children].forEach((li,i)=>li.querySelector('button').onclick=()=>{log.textContent+=' '+rows[i];rows.splice(i,1);draw()})</script>`);
    }
    if (request.url === "/later") {
      response.setHeader("content-type", "text/html");
      return void response.end(`<!doctype html><title>Later</title><button onclick="setTimeout(()=>{out.innerHTML='<p>Report ready</p><button>Download report</button>'},1500)">Generate</button><div id=out></div><button onclick="st.textContent='Waiting for approval';setTimeout(()=>st.textContent='Approved completely',1500)">Start job</button><p id=st>Idle</p><button onclick="if(confirm('Delete it?'))st.textContent='Item deleted'">Delete item</button>`);
    }
    if (request.url === "/host") {
      response.setHeader("content-type", "text/html");
      return void response.end(`<!doctype html><title>Host</title><h1>Allowed page</h1><iframe src="http://localhost:${new URL(origin).port}/private" style="position:absolute;left:0;top:200px;width:300px;height:200px;border:0"></iframe>`);
    }
    if (request.url === "/private") {
      response.setHeader("content-type", "text/html");
      return void response.end(`<!doctype html><title>Private</title><body style="margin:0" onclick="this.append('TOUCHED')"><button>Private fixture A</button><button>Private fixture B</button><input oninput="b.hidden=false"><button id=b hidden>SECRET-NEW-CONTROL</button>`);
    }
    if (request.url === "/v1/chat/completions") {
      let raw = "";
      for await (const chunk of request) raw += chunk;
      const input = JSON.parse(raw);
      const user = String(input.messages.find((message: any) => message.role === "user")?.content);
      const tools = input.messages.filter((message: any) => message.role === "tool");
      let message: any = { role: "assistant", content: user.includes("Summarize something") ? "Rove did the task." : "Wrong prompt." };
      if (user.includes("Ask me first")) message = tools.length
        ? { role: "assistant", content: `You said: ${JSON.parse(tools[0].content).reply}` }
        : { role: "assistant", content: null, tool_calls: [{ id: "q1", type: "function", function: { name: "ask_user", arguments: '{"question":"Which colour?"}' } }] };
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({ choices: [{ message, finish_reason: message.tool_calls ? "tool_calls" : "stop" }], usage: { prompt_tokens: 1200, completion_tokens: 30 } }));
      return;
    }
    response.setHeader("content-type", "text/html");
    response.end(`<!doctype html><title>MCP ${request.url}</title><h1>Hello from ${request.url}</h1><button onclick="document.querySelector('h1').textContent='Clicked'">Press me</button>`);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as any).port}`;
  const extension = path.resolve("extension");
  context = await chromium.launchPersistentContext("", { channel: "chromium", headless: true, viewport: { width: 420, height: 900 }, args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`] });
  const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker");
  ui = await context.newPage();
  await ui.goto(`chrome-extension://${new URL(worker.url()).host}/index.html`);
  const { settings } = await rpc("/api/state");
  const probe = http.createServer();
  await new Promise<void>(resolve => probe.listen(0, "127.0.0.1", resolve));
  TEST_PORT = (probe.address() as any).port;
  await new Promise<void>(resolve => probe.close(() => resolve()));
  expect(await rpc("/api/mcp/port", "PUT", { port: TEST_PORT })).toEqual({ port: TEST_PORT });
  await rpc("/api/settings", "PUT", { ...settings, baseUrl: origin + "/v1", model: "fixture", apiKey: "fixture-key", approvalMode: "never", mcpEnabled: true });
});
test.afterAll(async () => {
  for (const child of servers) child.kill();
  await context?.close();
  await new Promise<void>((resolve) => server?.close(() => resolve()));
});

test("Claude Code-style client: tools appear once Rove connects, and browser tools act in a grouped tab", async () => {
  const { token } = await rpc("/api/mcp");
  expect(token).toMatch(/^[0-9a-f]{36}$/);
  const client = mcpClient(token, "claude-code");
  const init = await client.start();
  expect(init.serverInfo.name).toBe("rove");
  expect(init.capabilities.tools.listChanged).toBe(true);
  await expect.poll(() => client.tools(), { timeout: 30000 }).toContain("browser_navigate");
  const names = await client.tools();
  expect(names).toEqual(expect.arrayContaining(["rove_run_task", "rove_task_status", "browser_snapshot", "browser_click", "browser_webmcp"]));
  for (const hidden of ["ask_user", "update_plan", "browser_close_tab", "browser_history", "browser_select", "browser_wait", "browser_webmcp_tools", "browser_webmcp_call"])
    expect(names).not.toContain(hidden);
  const listed = (await client.request("tools/list")).result.tools;
  for (const name of ["browser_tabs", "browser_navigate", "browser_fill_form", "browser_webmcp"])
    expect(listed.find((tool: any) => tool.name === name).annotations.readOnlyHint).toBe(false);
  expect(listed.find((tool: any) => tool.name === "browser_wait_for").annotations.readOnlyHint).toBe(true);
  await expect.poll(async () => (await rpc("/api/state")).mcp).toMatchObject({ connected: true, clients: ["claude-code"] });

  // Without a tab, the app is told how to get one.
  expect((await client.call("browser_wait_for", { milliseconds: 0 })).isError).toBeFalsy();
  expect(textOf(await client.call("browser_snapshot"))).toMatch(/No tab yet/);
  const opened = JSON.parse(textOf(await client.call("browser_navigate", { url: origin + "/one", newTab: true })));
  expect(opened.tabId).toBeGreaterThan(0);
  // Opening a page costs an app little: what it is, not everything on it, unless asked.
  expect(opened).toMatchObject({ url: origin + "/one", textStart: expect.stringContaining("Hello from /one") });
  expect(Array.isArray(opened.elements)).toBe(false);
  expect(textOf(await client.call("browser_navigate", { url: origin + "/one", tabId: opened.tabId, snapshot: true }))).toMatch(/^tabId: \d+\nurl: /);
  const group = await ui.evaluate(async (id) => {
    const tab = await chrome.tabs.get(id);
    return tab.groupId >= 0 ? (await chrome.tabGroups.get(tab.groupId)).title : null;
  }, opened.tabId);
  expect(group).toBe("Rove");
  // Later calls default to that tab.
  const snapshot = textOf(await client.call("browser_snapshot"));
  expect(snapshot).toContain("Hello from /one");
  const shot = await client.call("browser_screenshot");
  expect(shot.content.some((part: any) => part.type === "image" && part.mimeType.startsWith("image/") && part.data.length > 100)).toBe(true);
  await expect.poll(async () => (await rpc("/api/state")).mcp.activity.map((entry: any) => entry.tool)).toContain("browser_screenshot");
  expect(textOf(await client.call("browser_tabs", { action: "close" }))).toContain("tabId");
  expect((await client.call("browser_tabs", { action: "close", tabId: opened.tabId })).isError).toBeFalsy();
  await expect.poll(() => ui.evaluate(async (id) => (await chrome.tabs.query({})).some((tab) => tab.id === id), opened.tabId)).toBe(false);
});

test("site rules apply: a blocked site is refused, an Ask site asks the user first", async () => {
  const { settings } = await rpc("/api/state");
  await rpc("/api/settings", "PUT", { ...settings, siteRules: [{ pattern: "127.0.0.1", action: "block" }] });
  const client = mcpClient((await rpc("/api/mcp")).token, "rules-check");
  await client.start();
  await expect.poll(() => client.tools(), { timeout: 30000 }).toContain("browser_navigate");
  const blocked = await client.call("browser_navigate", { url: origin + "/two", newTab: true });
  expect(blocked.isError).toBe(true);
  expect(textOf(blocked)).toMatch(/block 127\.0\.0\.1/);
  await rpc("/api/settings", "PUT", { ...settings, siteRules: [] });
  const { tabId } = JSON.parse(textOf(await client.call("browser_navigate", { url: origin + "/two", newTab: true })));
  await rpc("/api/settings", "PUT", { ...settings, siteRules: [{ pattern: "127.0.0.1", action: "ask" }] });
  expect(textOf(await client.call("browser_navigate", { url: origin + "/two", newTab: true }))).toMatch(/ask before acting/);
  expect(textOf(await client.call("browser_tabs", { action: "close", tabId }))).toMatch(/ask before acting/);
  expect(textOf(await client.call("browser_navigate", { direction: "reload" }))).toMatch(/ask before acting/);
  expect(textOf(await client.call("browser_webmcp", { name: "submit" }))).toMatch(/ask before acting/);
  await rpc("/api/settings", "PUT", { ...settings, siteRules: [], disabledTools: [...settings.disabledTools, "browser_close_tab"] });
  await expect.poll(async () => (await client.request("tools/list")).result.tools.find((tool: any) => tool.name === "browser_tabs").annotations.readOnlyHint).toBe(true);
  expect(textOf(await client.call("browser_tabs", { action: "close", tabId }))).toMatch(/not available/);
  // A page on an allowed site that redirects to an Ask or a blocked one: the content stays back.
  const port = new URL(origin).port;
  for (const [action, expected] of [["ask", /held back/], ["block", /withheld/]] as const) {
    await rpc("/api/settings", "PUT", { ...settings, siteRules: [{ pattern: "localhost", action }] });
    const landed = textOf(await client.call("browser_navigate", { url: `${origin}/redirect?to=http://localhost:${port}/one`, newTab: true, snapshot: true }));
    expect(landed).toMatch(expected);
    expect(landed).not.toContain("Hello from");
  }
  await rpc("/api/settings", "PUT", { ...settings, siteRules: [] });
  expect((await client.call("browser_close_tab", { tabId })).isError).toBeFalsy();
});

test("browser_batch runs several calls in one, checks each, and stops at the first that fails", async () => {
  const client = mcpClient((await rpc("/api/mcp")).token, "batcher");
  await client.start();
  await expect.poll(() => client.tools(), { timeout: 30000 }).toContain("browser_batch");
  const opened = await client.call("browser_batch", { calls: [
    { tool: "browser_navigate", args: { url: origin + "/one", newTab: true } },
    { tool: "browser_snapshot" },
    { tool: "browser_screenshot", args: { scale: 0.4 } },
  ] });
  expect(opened.isError).toBeFalsy();
  expect(textOf(opened)).toMatch(/^1\. browser_navigate: \{[^]*\n2\. browser_snapshot: \ntabId: \d+[^]*\n3\. browser_screenshot: image 1\. Tab \d+, /);
  const tabId = Number(/tabId: (\d+)/.exec(textOf(opened))![1]);
  const ref = /\[([\w:]+)\] button "Press me"/.exec(textOf(opened))![1];
  const size = (result: any) => Buffer.from(result.content.find((part: any) => part.type === "image").data, "base64").length;
  expect(size(await client.call("browser_screenshot", { tabId }))).toBeGreaterThan(size(opened) * 1.5);
  expect(textOf(await client.call("browser_screenshot", { tabId, scale: 3 }))).toMatch(/0\.2 to 1/);

  const stopped = await client.call("browser_batch", { calls: [
    { tool: "browser_click", args: { ref } },
    { tool: "browser_click", args: { ref: "nope:1" } },
    { tool: "browser_navigate", args: { url: origin + "/two" } },
  ] });
  expect(stopped.isError).toBe(true);
  expect(textOf(stopped)).toMatch(/1\. browser_click: \{.*Clicked[^]*2\. browser_click failed: .*stale[^]*1 later call was not run/i);
  expect(textOf(await client.call("browser_snapshot"))).toContain("url: " + origin + "/one");

  // Controls by name: open a page and act on it in one call, without reading it first.
  const byName = await client.call("browser_batch", { calls: [
    { tool: "browser_navigate", args: { url: origin + "/three", tabId } },
    { tool: "browser_click", args: { ref: 'button "press me"' } },
  ] });
  expect(textOf(byName)).toMatch(/2\. browser_click: \{.*Clicked/);
  expect(textOf(await client.call("browser_click", { tabId, ref: 'link "Press me"' }))).toMatch(/No control matches link "Press me"/);

  // A batch reaches nothing a single call would not: no nesting, no tasks, and the user's site rules.
  for (const tool of ["browser_batch", "rove_run_task", "ask_user"])
    expect(textOf(await client.call("browser_batch", { calls: [{ tool }] }))).toMatch(/browser_\* tools and web_search only/);
  const { settings } = await rpc("/api/state");
  await rpc("/api/settings", "PUT", { ...settings, siteRules: [{ pattern: "127.0.0.1", action: "block" }] });
  expect(textOf(await client.call("browser_batch", { calls: [{ tool: "browser_snapshot", args: { tabId } }] }))).toMatch(/block 127\.0\.0\.1/);
  await rpc("/api/settings", "PUT", { ...settings, siteRules: [] });
  await client.call("browser_tabs", { action: "close", tabId });
});

test("site rules hold where an action meets the page: after a wait in the queue, and in frames", async () => {
  const client = mcpClient((await rpc("/api/mcp")).token, "guard");
  await client.start();
  await expect.poll(() => client.tools(), { timeout: 30000 }).toContain("browser_navigate");
  const { settings } = await rpc("/api/state"), private_ = `http://localhost:${new URL(origin).port}/private`;
  await rpc("/api/settings", "PUT", { ...settings, siteRules: [{ pattern: "localhost", action: "block" }] });
  const { tabId } = JSON.parse(textOf(await client.call("browser_navigate", { url: origin + "/one", newTab: true })));
  // The click is checked while the tab is still on the allowed page, and runs once it is not.
  const moving = client.call("browser_navigate", { url: `${origin}/slowredirect?to=${encodeURIComponent(private_)}`, tabId });
  await new Promise((resolve) => setTimeout(resolve, 100));
  const clicked = await client.call("browser_click", { tabId, x: 20, y: 10 });
  expect(textOf(await moving)).toMatch(/withheld/);
  expect(clicked.isError).toBe(true);
  expect(textOf(clicked)).toMatch(/block localhost/);
  const page = () => context.pages().flatMap((item) => item.frames()).find((frame) => frame.url() === private_)!;
  expect(await page().locator("body").innerText()).not.toContain("TOUCHED");

  // An allowed page with a frame from the blocked site.
  await client.call("browser_navigate", { url: origin + "/host", tabId });
  const snapshot = textOf(await client.call("browser_snapshot", { tabId }));
  const frameId = /^- (\S+) http:\/\/localhost/m.exec(snapshot)![1];
  for (const [tool, args] of [
    ["browser_click", { frameId, ref: "button" + ' "Private fixture"' }],
    ["browser_type", { frameId, ref: 'textbox ""', text: "x" }],
    ["browser_snapshot", { frameId }],
    ["browser_click", { x: 30, y: 210 }],
  ] as const) {
    const result = await client.call(tool, { tabId, ...args });
    expect(result.isError, tool).toBe(true);
    expect(textOf(result)).toMatch(/localhost/);
    expect(textOf(result)).not.toMatch(/fixture [AB]|SECRET/);
  }
  expect(await page().locator("body").innerText()).not.toContain("TOUCHED");
  // Beside the frame, the allowed page still works.
  expect((await client.call("browser_click", { tabId, x: 300, y: 120 })).isError).toBeFalsy();
  await rpc("/api/settings", "PUT", { ...settings, siteRules: [] });
  await client.call("browser_tabs", { action: "close", tabId });
});

test("a wait and an answered dialog say what came of the action before them", async () => {
  const client = mcpClient((await rpc("/api/mcp")).token, "later");
  await client.start();
  await expect.poll(() => client.tools(), { timeout: 30000 }).toContain("browser_navigate");
  const { tabId } = JSON.parse(textOf(await client.call("browser_navigate", { url: origin + "/later", newTab: true })));
  await client.call("browser_click", { tabId, ref: 'button "Generate"' });
  const text = JSON.parse(textOf(await client.call("browser_wait_for", { tabId, text: "report ready", timeout: 5000 })));
  expect(text.lines).toContain("Report ready");
  expect(text.pageChange.newControls).toEqual([expect.stringMatching(/^\[[\w:]+\] button "Download report"$/)]);
  expect(JSON.parse(textOf(await client.call("browser_click", { tabId, ref: 'button "Start job"' }))).pageChange.addedText).toEqual(["Waiting for approval"]);
  const gone = JSON.parse(textOf(await client.call("browser_wait_for", { tabId, textGone: "Waiting for approval", timeout: 5000 })));
  expect(gone.pageChange).toMatchObject({ addedText: ["Approved completely"], removedText: ["Waiting for approval"] });
  const asked = await client.call("browser_click", { tabId, ref: 'button "Delete item"' });
  expect(textOf(asked)).toMatch(/browser_dialog/);
  const answered = JSON.parse(textOf(await client.call("browser_dialog", { tabId, accept: true })));
  // Chrome closes a dialog in a background tab by itself; Rove then answers the next one.
  if (answered.handled) expect(answered.pageChange.addedText).toContain("Item deleted");
  else expect(answered.armed).toBe(true);
  await client.call("browser_tabs", { action: "close", tabId });
});

test("a row that another item moved into is not acted on by a call decided before that", async () => {
  const client = mcpClient((await rpc("/api/mcp")).token, "shifting");
  await client.start();
  await expect.poll(() => client.tools(), { timeout: 30000 }).toContain("browser_batch");
  const { tabId } = JSON.parse(textOf(await client.call("browser_navigate", { url: origin + "/shifting", newTab: true })));
  const refOf = (text: string, name: string) => new RegExp(`\\[([\\w:]+)\\] button "Archive ${name}`).exec(text)![1];
  const page = textOf(await client.call("browser_snapshot", { tabId }));
  // Archiving the first moves the others up, each into the row before it.
  const batch = textOf(await client.call("browser_batch", { calls: [
    { tool: "browser_click", args: { tabId, ref: refOf(page, "Asha") } }, { tool: "browser_click", args: { tabId, ref: refOf(page, "Ravi") } },
  ] }));
  expect(batch).toMatch(/2\. browser_click failed: .*it now shows/);
  const after = textOf(await client.call("browser_snapshot", { tabId, elementLimit: 0 }));
  expect(after).toContain("Asha 1387");
  expect(after).not.toMatch(/Asha 1387 (?:Ravi|Meera)/);
  // The result of the first click said what each row holds now: a later call can use that.
  const told = /\[([\w:]+)\] button \\?"Archive Ravi/.exec(batch)![1];
  await client.call("browser_click", { tabId, ref: told });
  expect(textOf(await client.call("browser_snapshot", { tabId, elementLimit: 0 }))).toMatch(/Asha 1387 Ravi 1420/);
  await client.call("browser_tabs", { action: "close", tabId });
});

test("a batch keeps to its own tab and to coordinates of the page it saw", async () => {
  const client = mcpClient((await rpc("/api/mcp")).token, "two-at-once");
  await client.start();
  await expect.poll(() => client.tools(), { timeout: 30000 }).toContain("browser_batch");
  const { tabId } = JSON.parse(textOf(await client.call("browser_navigate", { url: origin + "/mine", newTab: true })));
  const batch = client.call("browser_batch", { calls: [
    { tool: "browser_snapshot", args: { tabId, textLimit: 0 } }, { tool: "browser_wait_for", args: { milliseconds: 1200 } }, { tool: "browser_click", args: { ref: 'button "Press me"' } },
  ] });
  await new Promise((resolve) => setTimeout(resolve, 200));
  const other = JSON.parse(textOf(await client.call("browser_navigate", { url: origin + "/other", newTab: true })));
  expect(textOf(await batch)).toMatch(new RegExp(`3\\. browser_click: .*"tabId":${tabId}`));
  expect(textOf(await client.call("browser_snapshot", { tabId: other.tabId }))).toContain("Hello from /other");
  const stale = await client.call("browser_batch", { calls: [
    { tool: "browser_navigate", args: { url: origin + "/next", tabId } }, { tool: "browser_click", args: { x: 30, y: 80 } },
  ] });
  expect(textOf(stale)).toMatch(/2\. browser_click failed: .*coordinates from before/);
  for (const id of [tabId, other.tabId]) await client.call("browser_tabs", { action: "close", tabId: id });
});

test("rove_run_task hands a task to Rove's model and returns its answer; a wrong token never connects", async () => {
  const client = mcpClient((await rpc("/api/mcp")).token, "task-runner");
  await client.start();
  await expect.poll(() => client.tools(), { timeout: 30000 }).toContain("rove_run_task");
  const report = JSON.parse(textOf(await client.call("rove_run_task", { prompt: "Summarize something", waitSeconds: 30 })));
  expect(report).toMatchObject({ status: "completed", answer: "Rove did the task." });
  expect((await rpc("/api/state")).runs.map((run: any) => run.id)).toContain(report.runId);
  // The report says how long it took, with which model, and what it used.
  expect(report.report).toMatchObject({ model: "fixture", provider: new URL(origin).host, steps: 0, modelRequests: 1, tokens: { input: 1200, output: 30, complete: true } });
  expect(report.report.durationSeconds).toBeGreaterThanOrEqual(0);
  expect(Date.parse(report.report.finishedAt)).toBeGreaterThanOrEqual(Date.parse(report.report.startedAt));

  // A question from Rove comes back as awaiting_user, and rove_reply answers it.
  const asked = JSON.parse(textOf(await client.call("rove_run_task", { prompt: "Ask me first, then finish", waitSeconds: 30 })));
  expect(asked).toMatchObject({ status: "awaiting_user", question: "Which colour?" });
  const replied = JSON.parse(textOf(await client.call("rove_reply", { runId: asked.runId, message: "Teal", waitSeconds: 30 })));
  expect(replied).toMatchObject({ status: "completed", answer: "You said: Teal" });
  expect(replied.report.tools).toEqual({ ask_user: 1 });
  // Replying when Rove asked nothing is refused.
  expect((await client.call("rove_reply", { runId: asked.runId, message: "Again" })).isError).toBe(true);
  const listed = JSON.parse(textOf(await client.call("rove_list_tasks", { limit: 2 })));
  expect(listed.map((task: any) => task.runId)).toEqual([asked.runId, report.runId]);
  expect(listed.map((task: any) => task.status)).toEqual(["completed", "completed"]);
  expect(Number.isFinite(Date.parse(listed[0].lastActivityAt))).toBe(true);
  // A finished task's last words are its answer, not progress, and it is not waiting on anything.
  expect(report.latestMessage).toBeUndefined();
  expect(report.waitingOn).toBeUndefined();
  expect(Date.parse(report.lastActivityAt)).toBeGreaterThanOrEqual(Date.parse(report.report.startedAt));

  // Turning task handoff off removes the tools from the list.
  const { settings } = await rpc("/api/state");
  await rpc("/api/settings", "PUT", { ...settings, mcpRunTasks: false });
  await expect.poll(() => client.tools()).not.toContain("rove_run_task");
  await rpc("/api/settings", "PUT", { ...settings, mcpRunTasks: true });

  // A server started with the wrong token is ignored by Rove. Stop the others so it owns the port.
  for (const child of servers) child.kill();
  await new Promise((resolve) => setTimeout(resolve, 500));
  const stranger = mcpClient("not-the-token", "stranger");
  await stranger.start();
  const status = await stranger.call("rove_status");
  expect(status.isError).toBe(true);
  await new Promise((resolve) => setTimeout(resolve, 12000));
  expect(await stranger.tools()).toEqual(["rove_status"]);
});

test("a scheduled task starts on its Chrome alarm, runs in a new tab and records how it went", async () => {
  const saved = await rpc("/api/schedules", "PUT", { name: "Alarm check", prompt: "Summarize something on a schedule", repeat: { kind: "once", at: Date.now() + 4000 } });
  expect(saved.nextAt).toBeGreaterThan(Date.now());
  await expect.poll(async () => (await rpc("/api/state")).schedules.find((item: any) => item.id === saved.id)?.lastRun?.outcome, { timeout: 60000 }).toBe("completed");
  const after = (await rpc("/api/state")).schedules.find((item: any) => item.id === saved.id);
  // A one-off turns itself off once it has run, and its chat is in the history.
  expect(after).toMatchObject({ enabled: false, lastRun: { outcome: "completed", note: "Rove did the task." } });
  expect((await rpc("/api/state")).runs.map((run: any) => run.id)).toContain(after.lastRun.runId);
  await rpc("/api/schedules", "DELETE", { id: saved.id });
});
