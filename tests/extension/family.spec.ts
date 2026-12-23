import { test, expect, chromium, type BrowserContext, type Page } from "@playwright/test";
import http from "node:http";
import path from "node:path";
import { DEFAULT_SETTINGS } from "../../shared/defaults";

// Sessions that work together: started, written to, waited for, and set going again by a result.
let server: http.Server, context: BrowserContext, ui: Page, origin: string;
const release = new Map<string, () => void>();
const rpc = async (route: string, method = "GET", body?: unknown): Promise<any> => {
  const result = await ui.evaluate(({ route, method, body }) => chrome.runtime.sendMessage({ type: "rove-api", path: route, method, body }), { route, method, body });
  if (!result.ok) throw new Error(result.error);
  return result.data;
};
const shot = async (name: string) => { if (process.env.SHOTS) await ui.screenshot({ path: `${process.env.SHOTS}/${name}.png` }); };
test.beforeAll(async () => {
  server = http.createServer(async (request, response) => {
    let raw = "";
    for await (const chunk of request) raw += chunk;
    response.setHeader("content-type", "application/json");
    if (request.url?.endsWith("/models")) return void response.end(JSON.stringify({ data: [{ id: "fixture", context_length: 65536, supported_parameters: ["tools"] }] }));
    if (!request.url?.endsWith("/chat/completions")) return void response.end("{}");
    const { messages, tools } = JSON.parse(raw);
    const textOf = (message: any): string => (typeof message.content === "string" ? message.content : message.content?.map?.((part: any) => part.text ?? "").join("") ?? "");
    const first = textOf(messages.find((message: any) => message.role === "user")), last = textOf(messages.at(-1)), users: string[] = messages.filter((message: any) => message.role === "user").map(textOf);
    asked.push({ first, last, users, tools: tools?.map((tool: any) => tool.function.name) ?? [] });
    const calls = (...list: [string, object][]) => list.map(([name, args], index) => ({ id: `c${asked.length}_${index}`, type: "function", function: { name, arguments: JSON.stringify(args) } }));
    const done = messages.filter((message: any) => message.role === "assistant").length;
    const reply = (content: string | null, tool_calls?: any[]) => response.end(JSON.stringify({ choices: [{ message: { role: "assistant", content, ...(tool_calls ? { tool_calls } : {}) }, finish_reason: "stop" }] }));
    const hold = (name: string) => new Promise<void>((resolve) => { release.set(name, resolve); response.on("close", resolve); });
    if (/^Plan a home office/.test(first)) {
      if (!done) return reply(null, calls(["start_session", { prompt: "Find a standing desk under 25,000", kind: "sub" }], ["start_session", { prompt: "Find an ergonomic chair", kind: "sub" }]));
      if (/Which colour/.test(last)) return reply(null, calls(["message_session", { session: "s1", message: "Oak or walnut, nothing white." }]));
      if (users.some((text) => /Wakefit/.test(text)) && users.some((text) => /Featherlite/.test(text))) return reply("Your office: the Wakefit oak desk at 18,000 and the Featherlite chair at 9,500.");
      return reply("I have started two sessions and will put their results together.");
    }
    if (/^Find a standing desk/.test(first)) {
      if (!done) { await hold("desk"); return reply(null, calls(["message_session", { session: "main", message: "Which colour should the desk be?" }])); }
      if (/nothing white/.test(last)) return reply("Wakefit oak desk, 18,000.");
      await hold("colour"); return reply("Waiting for the colour.");
    }
    if (/^Find an ergonomic/.test(first)) { await hold("chair"); return reply("Featherlite chair, 9,500."); }
    if (/^Wait here/.test(first)) {
      if (!done) return reply(null, calls(["start_session", { prompt: "Slow one", kind: "sub" }]));
      if (done === 1) return reply(null, calls(["wait_for_sessions", { seconds: 60 }]));
      return reply(`Got: ${/"answer":\s*"([^"]+)"/.exec(last)?.[1] ?? users.at(-1)!.split("\n")[0]}`);
    }
    if (/^Slow one/.test(first)) { await hold("slow"); return reply("Slow answer."); }
    if (/^Look up/.test(first)) {
      if (!done) return reply(null, calls(["find_sessions", { query: "home office" }]));
      const id = /"?id"?:\s*"?([0-9a-f]{8})/.exec(messages.filter((message: any) => message.role === "tool").map(textOf).join("\n"))?.[1];
      if (done === 1) return reply(null, calls(["read_session", { session: id }]));
      if (done === 2) return reply(null, calls(["message_session", { session: id, message: "Check the price again" }]));
      return reply("Found it.");
    }
    reply("Hi.");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as any).port}`;
  const extension = path.resolve("extension");
  context = await chromium.launchPersistentContext("", { channel: "chromium", headless: true, viewport: { width: 420, height: 820 }, args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`] });
  const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker");
  ui = await context.newPage();
  await ui.goto(`chrome-extension://${new URL(worker.url()).host}/index.html`);
  await rpc("/api/settings", "PUT", { ...DEFAULT_SETTINGS, baseUrl: origin + "/v1", model: "fixture", apiKey: "fixture-secret-7f3q", stream: false, checkAnswers: false });
});
test.afterAll(async () => { for (const go of release.values()) go(); await context?.close(); server?.closeAllConnections(); await new Promise<void>((resolve) => server?.close(() => resolve())); });

const asked: { first: string; last: string; users: string[]; tools: string[] }[] = [];
const letGo = async (name: string) => { await expect.poll(() => release.has(name)).toBe(true); release.get(name)!(); release.delete(name); };
const box = () => ui.getByRole("textbox", { name: "Task prompt" });

test("a main session gets questions and results of those it started, also after it has finished", async () => {
  await box().fill("Plan a home office: a desk and a chair, each in a session of its own");
  await box().press("Enter");
  await expect(ui.getByText("I have started two sessions and will put their results together.")).toBeVisible();
  await letGo("desk");
  const notes = ui.locator(".peer-note");
  await expect(notes.nth(0)).toContainText("From s1"); // The question set it going again.
  await expect(notes.nth(0)).toContainText("Which colour should the desk be?");
  // Its answer reaches the desk session before that one's next step.
  await expect.poll(() => asked.some((one) => /^Plan/.test(one.first) && one.tools.includes("message_session") && one.tools.includes("wait_for_sessions"))).toBe(true);
  await expect.poll(async () => (await rpc("/api/state")).runs.find((run: any) => /^Plan/.test(run.prompt)).status).toBe("completed");
  await letGo("colour");
  await expect(notes.filter({ hasText: "Result of s1" })).toContainText("Wakefit oak desk");
  await letGo("chair");
  await expect(notes.filter({ hasText: "Result of s2" })).toContainText("Featherlite");
  await expect(ui.getByText(/^Your office:/)).toBeVisible();
  await shot("family-main");
  const list = ui.getByRole("navigation", { name: "Sessions" });
  const fold = list.getByRole("button", { name: /2 sub-sessions/ });
  if (await fold.getAttribute("aria-expanded") === "false") await fold.click(); // Folded by itself once all have ended.
  await list.getByRole("button", { name: /^Find a standing desk/ }).click();
  await expect(ui.locator(".peer-note")).toContainText("From the main session");
  await expect(ui.locator(".peer-note").getByRole("button")).toHaveCount(0); // Not the user's: not to be edited.
  await shot("family-sub");
  const desk = asked.filter((one) => /^Find a standing/.test(one.first));
  expect(desk[0].tools).toContain("message_session"); expect(desk[0].tools).not.toContain("wait_for_sessions");
  await expect(ui.locator(".came-from")).toContainText("Working for");
  // Asked by the user, a started session can start one too; it stands under it.
  await expect(ui.getByRole("button", { name: "Stop generation" })).toHaveCount(0);
  const count = asked.length;
  await box().fill("Start another session that says hi");
  await box().press("Enter");
  await expect.poll(() => asked.length).toBeGreaterThan(count);
  expect(asked.at(-1)!.tools).toContain("start_session");
  // A session without others knows nothing of them.
  expect(asked[0].tools).toEqual(expect.arrayContaining(["start_session", "find_sessions"]));
  for (const name of ["message_session", "read_session", "wait_for_sessions", "stop_session"]) expect(asked[0].tools).not.toContain(name);
});
test("waiting gives the answer, and a message of the user's ends the wait", async () => {
  for (const [name, act] of [["answer", () => letGo("slow")], ["user", async () => { await box().fill("Never mind, sum up"); await box().press("Enter"); }]] as const) {
    await ui.getByRole("button", { name: "New task", exact: true }).click();
    await box().fill(`Wait here (${name})`);
    await box().press("Enter");
    await expect.poll(async () => { const { runs } = await rpc("/api/state"); const run = runs.find((one: any) => one.prompt === `Wait here (${name})`); return run && (await rpc(`/api/runs/${run.id}`)).events.some((event: any) => event.type === "tool_call" && event.data.name === "wait_for_sessions"); }).toBe(true);
    const began = Date.now();
    await act();
    await expect(ui.getByText(name === "answer" ? "Got: Slow answer." : /^Got: Never mind/)).toBeVisible();
    expect(Date.now() - began).toBeLessThan(5000);
  }
});

test("finds an earlier session, reads it and writes to it; off, none of this is there", async () => {
  await ui.getByRole("button", { name: "New task", exact: true }).click();
  await box().fill("Look up what I said about a home office");
  await box().press("Enter");
  await expect(ui.getByText("Found it.")).toBeVisible();
  const steps = asked.filter((one) => /^Look up/.test(one.first));
  expect(steps[1].last).toContain("Plan a home office");
  expect(steps[2].last).toContain("[user ");
  expect(steps[2].last).toContain("Wakefit oak desk");
  expect(steps[2].last).not.toContain("start_session"); // Only what was said.
  await expect.poll(() => asked.some((one) => /^Plan/.test(one.first) && one.users.some((text) => /Check the price again/.test(text)))).toBe(true);
  await expect.poll(async () => { for (const go of release.values()) go(); release.clear(); return (await rpc("/api/state")).activeRunIds.length; }).toBe(0);
  await rpc("/api/settings", "PUT", { ...(await rpc("/api/state")).settings, orchestration: false });
  await ui.getByRole("button", { name: "New task", exact: true }).click();
  await box().fill("Say hi");
  await box().press("Enter");
  await expect(ui.getByText("Hi.", { exact: true })).toBeVisible();
  expect(asked.at(-1)!.tools.filter((name) => /session/.test(name))).toEqual([]);
});
