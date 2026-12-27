import { test, expect, chromium, type BrowserContext, type Page } from "@playwright/test";
import http from "node:http";
import path from "node:path";
import { DEFAULT_SETTINGS } from "../../shared/defaults";
import { openSection } from "./settings-nav";

// The side panel from the keyboard and a screen reader's side: names, focus, Tab order and what is read out.
// Nothing here changes how the panel looks; the checks read roles, names, focus and live regions only.
let context: BrowserContext, ui: Page, server: http.Server, origin: string;
test.describe.configure({ mode: "serial" });

async function rpc(route: string, method = "GET", body?: unknown): Promise<any> {
  const result = await ui.evaluate(({ route, method, body }) => chrome.runtime.sendMessage({ type: "rove-api", path: route, method, body }), { route, method, body });
  if (!result.ok) throw new Error(result.error);
  return result.data;
}
const call = (id: string, name: string, args: object) => ({ role: "assistant", content: null, tool_calls: [{ id, type: "function", function: { name, arguments: JSON.stringify(args) } }] });

test.beforeAll(async () => {
  server = http.createServer(async (request, response) => {
    if (request.url?.endsWith("/models")) {
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({ data: [{ id: "a11y-fixture", name: "A11y fixture", context_length: 32768, pricing: { prompt: "0", completion: "0" }, supported_parameters: ["tools"] }] }));
      return;
    }
    if (request.url?.endsWith("/chat/completions")) {
      let raw = "";
      for await (const chunk of request) raw += chunk;
      const messages = JSON.parse(raw).messages;
      // The newest of the test's own prompts, and only what came after it: the panel can open a tab's earlier
      // chat, so a task may be a follow-up whose history holds another fixture's prompt and tool results.
      const textOf = (content: any) => (typeof content === "string" ? content : Array.isArray(content) ? content.map((part: any) => part?.text ?? "").join("") : "");
      const at = messages.findLastIndex((message: any) => message.role === "user" && /^(approval|question|plain) fixture/.test(textOf(message.content).trimStart()));
      const text = at < 0 ? "" : textOf(messages[at].content).trimStart();
      const observed = messages.slice(at + 1).some((message: any) => message.role === "tool");
      // A short pause, so the panel sees the task running before it ends.
      await new Promise((resolve) => setTimeout(resolve, 700));
      const message = text.startsWith("approval fixture")
        ? observed ? { role: "assistant", content: "Approval fixture done." } : call("a1", "browser_navigate", { url: `${origin}/page`, newTab: true })
        : text.startsWith("question fixture")
          ? observed ? { role: "assistant", content: "Question fixture done." } : call("q1", "ask_user", { question: "Which colour?" })
          : { role: "assistant", content: "Plain fixture done." };
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({ choices: [{ message, finish_reason: message.content ? "stop" : "tool_calls" }], usage: { prompt_tokens: 200, completion_tokens: 20 } }));
      return;
    }
    response.setHeader("content-type", "text/html");
    response.end("<!doctype html><title>A11y fixture page</title><main><h1>A11y fixture page</h1></main>");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as any).port}`;
  const extension = path.resolve("extension");
  context = await chromium.launchPersistentContext("", { channel: "chromium", headless: true, viewport: { width: 420, height: 850 }, args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`] });
  const worker = context.serviceWorkers()[0] || (await context.waitForEvent("serviceworker"));
  // A page to work on, so the panel has a tab to choose and a screenshot to offer.
  const target = await context.newPage();
  await target.goto(`${origin}/page`);
  ui = await context.newPage();
  await ui.goto(`chrome-extension://${new URL(worker.url()).host}/index.html`);
  await ui.getByRole("button", { name: "Agree and continue" }).click();
  await expect(ui.getByRole("button", { name: "Settings", exact: true })).toBeVisible();
  // A key that appears in no other text: Rove blanks the key out of everything it records, so a one-letter key
  // turned "ask_user" into "as[REDACTED]_user" and the reply box never showed.
  await rpc("/api/settings", "PUT", { ...DEFAULT_SETTINGS, baseUrl: origin + "/v1", model: "a11y-fixture", apiKey: "a11y-fixture-key-7351" });
  await ui.reload();
  await expect(ui.getByRole("textbox", { name: "Task prompt" })).toBeVisible();
});
test.afterAll(async () => {
  await context?.close();
  await new Promise<void>((resolve) => server?.close(() => resolve()));
});

/** Controls Chrome's accessibility tree shows without a name: a screen reader would say only "button". */
async function unnamedControls(page: Page): Promise<string[]> {
  const cdp = await page.context().newCDPSession(page);
  try {
    const { nodes } = (await cdp.send("Accessibility.getFullAXTree")) as { nodes: any[] };
    const roles = new Set(["button", "textbox", "searchbox", "combobox", "checkbox", "switch", "radio", "menuitem", "option", "link", "slider", "spinbutton", "tab", "listbox", "menu", "radiogroup", "dialog"]);
    return nodes
      .filter((node) => !node.ignored && roles.has(node.role?.value) && !String(node.name?.value ?? "").trim())
      .map((node) => `${node.role.value} ${JSON.stringify(node.properties?.map((p: any) => p.name) ?? [])}`);
  } finally {
    await cdp.detach();
  }
}
const prompt = () => ui.getByRole("textbox", { name: "Task prompt" });
const announcer = () => ui.locator("[data-announcer]");
async function newTask(text: string) {
  // A new chat in a full Rove tab starts on "New Tab". Choosing a tab would open that tab's own chat instead.
  await ui.getByRole("button", { name: "New task", exact: true }).click();
  await prompt().fill(text);
  await ui.getByRole("button", { name: "Run task", exact: true }).click();
}

test("one polite live region is on the page from the start, and the chat itself is not read out as it streams", async () => {
  await expect(announcer()).toHaveCount(1);
  await expect(announcer()).toHaveAttribute("role", "status");
  await expect(announcer()).toHaveAttribute("aria-live", "polite");
  await newTask("plain fixture: say done");
  await expect(ui.locator(".activity-scroll")).toBeVisible();
  // Every streamed word, tool step and trace line would be read out from a live scroll box.
  await expect(ui.locator(".activity-scroll")).not.toHaveAttribute("aria-live", /.*/);
  expect(await ui.locator(".activity-scroll").evaluate((box) => !!box.closest("[aria-live]"))).toBe(false);
  await expect(ui.getByText("Plain fixture done.", { exact: true })).toBeVisible({ timeout: 20000 });
  await expect(announcer()).toHaveText("Rove finished the task.");
});

test("every control on the chat and settings pages has a name", async () => {
  expect(await unnamedControls(ui)).toEqual([]);
  for (const section of ["Model", "Instructions", "Browsing", "Orchestration", "Tools and sites", "Search and voice", "Connected apps", "Appearance", "Backup"]) {
    await openSection(ui, section);
    expect(await unnamedControls(ui), section).toEqual([]);
  }
  await ui.getByRole("button", { name: "Back to chat", exact: true }).click();
  await ui.getByRole("button", { name: "Scheduled tasks", exact: true }).click();
  await expect(ui.getByRole("heading", { name: "Scheduled tasks" })).toBeVisible();
  expect(await unnamedControls(ui), "Scheduled tasks").toEqual([]);
  await ui.getByRole("button", { name: "Scheduled tasks", exact: true }).click();
  await expect(prompt()).toBeVisible();
});

test("the chat usage details are reachable from the keyboard, and leaving them returns to the ring", async () => {
  const ring = ui.getByRole("button", { name: "Chat usage", exact: true });
  const usage = ui.getByRole("dialog", { name: "Chat usage", exact: true });
  await ring.focus();
  await ui.keyboard.press("Enter");
  await expect(usage).toBeFocused();
  await ui.keyboard.press("Tab");
  await expect(usage.getByRole("button", { name: "Compact now" })).toBeFocused();
  // Its last control is the end of the page: Tab out of it closes the details instead of leaving the page.
  await ui.keyboard.press("Tab");
  await expect(usage).toHaveCount(0);
  await ring.focus();
  await ui.keyboard.press("Enter");
  await expect(usage).toBeFocused();
  await ui.keyboard.press("Shift+Tab");
  await expect(usage).toHaveCount(0);
  await expect(ring).toBeFocused();
});

test("the highlighted saved prompt is the message box's active option", async () => {
  await prompt().fill("/");
  const list = ui.getByRole("listbox", { name: "Saved prompts" });
  await expect(list).toBeVisible();
  const id = await list.getAttribute("id");
  expect(id).toBeTruthy();
  await expect(prompt()).toHaveAttribute("aria-controls", id!);
  const selected = list.locator('[role="option"][aria-selected="true"]');
  await expect(selected).toHaveCount(1);
  await expect(prompt()).toHaveAttribute("aria-activedescendant", (await selected.getAttribute("id"))!);
  await prompt().press("Escape");
  await expect(list).toHaveCount(0);
  await expect(prompt()).not.toHaveAttribute("aria-activedescendant", /.*/);
  await prompt().fill("");
});

test("closing the message editor gives focus back to its Edit button", async () => {
  const edit = ui.getByRole("button", { name: "Edit message", exact: true });
  await edit.focus();
  await ui.keyboard.press("Enter");
  const editor = ui.getByRole("textbox", { name: "Edit message" });
  await expect(editor).toBeFocused();
  await ui.keyboard.press("Escape");
  await expect(editor).toHaveCount(0);
  await expect(edit).toBeFocused();
  await edit.press("Enter");
  await ui.getByRole("button", { name: "Cancel edit" }).click();
  await expect(edit).toBeFocused();
});

test("the attach menu works from the keyboard and gives focus back when it closes", async () => {
  // The screenshot item needs a tab. Choosing one may open that tab's chat, so this comes after the tests on the plain chat.
  await ui.getByRole("combobox", { name: "Chrome tab", exact: true }).click();
  await ui.getByRole("listbox", { name: "Chrome tab", exact: true }).getByRole("option").filter({ hasText: "A11y fixture page" }).click();
  const attach = ui.getByRole("button", { name: "Attach", exact: true });
  const menu = ui.getByRole("menu", { name: "Attach" });
  const upload = menu.getByRole("menuitem", { name: /Upload files/ });
  const shot = menu.getByRole("menuitem", { name: /Screenshot of this tab/ });
  await attach.focus();
  await ui.keyboard.press("Enter");
  await expect(upload).toBeFocused();
  await ui.keyboard.press("ArrowDown");
  await expect(shot).toBeFocused();
  await ui.keyboard.press("ArrowDown");
  await expect(upload).toBeFocused();
  await ui.keyboard.press("End");
  await expect(shot).toBeFocused();
  await ui.keyboard.press("Home");
  await expect(upload).toBeFocused();
  await ui.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(attach).toBeFocused();
  // A menu is one Tab stop: Tab leaves it and closes it.
  await ui.keyboard.press("Enter");
  await expect(upload).toBeFocused();
  await ui.keyboard.press("Tab");
  await expect(menu).toHaveCount(0);
  // Choosing an item gives focus back to the button.
  await attach.focus();
  await ui.keyboard.press("Enter");
  await expect(upload).toBeFocused();
  const chooser = ui.waitForEvent("filechooser");
  await ui.keyboard.press("Enter");
  await (await chooser).setFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("A note.") });
  await expect(ui.getByRole("group", { name: "Attachments" })).toContainText("notes.txt");
  await expect(attach).toBeFocused();
  await ui.getByRole("button", { name: "Remove notes.txt" }).click();
});

test("an approval is announced, and after the decision the keyboard is back in the message box", async () => {
  const mode = ui.locator(".task-composer").getByRole("combobox", { name: "Approval mode", exact: true });
  await mode.click();
  await ui.getByRole("option", { name: "Ask permission", exact: true }).click();
  await expect(mode).toHaveText("Ask first");
  await newTask("approval fixture: open the page again");
  const approve = ui.getByRole("region", { name: "Approval required" }).getByRole("button", { name: "Approve once" });
  await expect(approve).toBeVisible({ timeout: 20000 });
  await expect(announcer()).toHaveText("Rove is waiting for your approval.");
  await approve.focus();
  await ui.keyboard.press("Enter");
  await expect(ui.getByRole("region", { name: "Approval required" })).toHaveCount(0);
  await expect(prompt()).toBeFocused();
  await expect(ui.getByText("Approval fixture done.", { exact: true })).toBeVisible({ timeout: 20000 });
  await expect(announcer()).toHaveText("Rove finished the task.");
  await mode.click();
  await ui.getByRole("option", { name: "Auto-approve", exact: true }).click();
  await expect(mode).toHaveText("Auto-approve");
});

test("a question is announced, and after the answer the keyboard is back in the message box", async () => {
  await newTask("question fixture: ask me");
  const reply = ui.getByRole("textbox", { name: "Reply to Rove" });
  await expect(reply).toBeVisible({ timeout: 20000 }).catch(async (error) => {
    // Say what the chats hold, so a failure here can be told apart from a test set-up problem.
    const state = await rpc("/api/state");
    const runs = await Promise.all(state.runs.slice(0, 3).map((run: any) => rpc(`/api/runs/${run.id}`)));
    throw new Error(`${error.message}\nShown: ${await ui.locator(".activity-scroll").innerText()}\nRuns: ${JSON.stringify(runs.map((run: any) => ({ prompt: run.prompt, status: run.status, events: run.events.map((event: any) => event.type) })))}`);
  });
  await expect(announcer()).toHaveText("Rove asked you a question.");
  await reply.fill("Blue");
  await reply.press("Enter");
  await expect(reply).toHaveCount(0);
  await expect(prompt()).toBeFocused();
  await expect(ui.getByText("Question fixture done.", { exact: true })).toBeVisible({ timeout: 20000 });
});

test("history entries say where each task stands, not just its words", async () => {
  await ui.getByRole("button", { name: "Task history", exact: true }).click();
  const history = ui.getByRole("dialog", { name: "Task history" });
  await expect(history.getByRole("button", { name: "plain fixture: say done", exact: true })).toHaveAccessibleDescription(/^Completed /);
  await ui.keyboard.press("Escape");
  await expect(history).toBeHidden();
});

test("radio groups are one Tab stop, and the arrows move the choice", async () => {
  await openSection(ui, "Appearance");
  const modes = ui.getByRole("radiogroup", { name: "Light or dark" }).getByRole("radio");
  const count = await modes.count();
  const stops = await modes.evaluateAll((radios) => radios.map((radio) => (radio as HTMLElement).tabIndex));
  expect(stops.filter((stop) => stop === 0)).toHaveLength(1);
  const checked = stops.indexOf(0);
  await modes.nth(checked).focus();
  await ui.keyboard.press("ArrowRight");
  const next = (checked + 1) % count;
  await expect(modes.nth(next)).toBeFocused();
  await expect(modes.nth(next)).toHaveAttribute("aria-checked", "true");
  await expect(modes.nth(next)).toHaveAttribute("tabindex", "0");
  await expect(modes.nth(checked)).toHaveAttribute("tabindex", "-1");
  await ui.keyboard.press("ArrowLeft");
  await expect(modes.nth(checked)).toHaveAttribute("aria-checked", "true");
  await ui.getByRole("button", { name: "Back to chat", exact: true }).click();
});
