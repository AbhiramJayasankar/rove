import { chromium, type BrowserContext, type Page } from "@playwright/test";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { DEFAULT_SETTINGS } from "../../shared/defaults";
import { getModelTools } from "../../extension-core/surface";
import { eventRows } from "../../extension-src/rows";
import { imageRows } from "../../shared/images";

/*
 * Shared by panel.perf.ts (timings) and panel-screens.perf.ts (screenshots): saved chats of known
 * shape, a model that can stream, ask and wait on cue, and a browser with a chosen build in it.
 * Everything shown is fixed (dates, texts, port), so two builds can be compared pixel by pixel.
 */
/** PANEL_PORT: another one for each run that goes on at the same time. The port shows on some screens, so
 *  two builds are compared with the same. */
export const PORT = Number(process.env.PANEL_PORT || 47931);
export const ORIGIN = `http://127.0.0.1:${PORT}`;
export const LONG = "long-chat", DEEP = "deep-chat", RICH = "rich-chat", SHORT = "short-chat";
export const LONG_END = "End of answer 40.";

type Event = { id: number; time: string; type: string; data: Record<string, any> };
export type Chat = { id: string; prompt: string; status: string; createdAt: string; updatedAt: string; revision?: number; events: Event[] };

const WORDS = "the quick report shows that prices changed after the store updated its catalogue while customers compared delivery times ratings and return rules across several pages before choosing one item".split(" ");
/** Deterministic filler text. */
const words = (seed: number, count: number) =>
  Array.from({ length: count }, (_, i) => WORDS[(seed * 7 + i * 13 + ((seed + i) % 5) * 3) % WORDS.length]).join(" ");

/** A typical final answer: headings, lists, a table, links and code, about 1.5 KB. */
export function answer(n: number) {
  return [
    `## Result ${n}`,
    `I compared the pages and **${words(n, 6)}**. ${words(n + 1, 40)}.`,
    `1. **First:** ${words(n + 2, 14)}\n2. **Second:** ${words(n + 3, 14)}\n3. **Third:** ${words(n + 4, 10)} with \`code-${n}\``,
    `| Shop | Price | Delivery |\n| --- | --- | --- |\n${[1, 2, 3, 4].map((row) => `| Shop ${row} | $${n * row + 9}.99 | ${words(n + row, 4)} |`).join("\n")}`,
    `> ${words(n + 5, 18)}.`,
    `\`\`\`js\nconst total = items.reduce((sum, item) => sum + item.price, 0); // ${n}\nconsole.log(total);\n\`\`\``,
    `- ${words(n + 6, 12)}\n- [Source page ${n}](https://example.com/item/${n})\n- ${words(n + 7, 9)} ~~old~~`,
    `${words(n + 8, 30)}. End of answer ${n}.`,
  ].join("\n\n");
}
/** What a page read returns to the model: about 6 KB of text. */
const pageText = (n: number) => Array.from({ length: 60 }, (_, i) => `[e${n}_${i}] link "${words(n + i, 9)}" https://example.com/item/${n}/${i}`).join("\n");

/** Builds a chat's events the way the agent records them. */
export function chat(id: string, options: { turns: number; steps: number; shots: number; events?: number; start: string; title?: string; answers?: (turn: number) => string }): Chat {
  const events: Event[] = [];
  let clock = Date.parse(options.start);
  const add = (type: string, data: Record<string, any>) => {
    clock += 700;
    events.push({ id: events.length + 1, time: new Date(clock).toISOString(), type, data });
  };
  const tools = getModelTools({ ...DEFAULT_SETTINGS });
  const totalSteps = options.turns * options.steps;
  let step = 0, acted = 0, shots = 0, tokens = 6000;
  const prompts = (turn: number) => (turn === 1 && options.title) || `Question ${turn}: ${words(turn, 14)}?`;
  // The previous request of the turn, which the next one records its changes against.
  let previous: { id: number; length: number } | undefined;
  const request = (turn: number) => {
    step++;
    tokens += 420;
    add("context_usage", { step, attempt: 1, estimatedTokens: tokens, tokenRatio: 1, contextWindow: 131072, inputBudget: 98304, reservedOutputTokens: 8192, contextSource: "model metadata" });
    const added = [{ role: "assistant", content: words(step, 12) }, { role: "user", content: `Page after step ${step - 1}:\n${pageText(step)}` }];
    const length = previous ? previous.length + added.length : 2;
    add("model_request", {
      ...(previous
        ? { messageDelta: { base: previous.id, parts: [[0, previous.length], { add: added }] } }
        : { messages: [{ role: "system", content: DEFAULT_SETTINGS.systemPrompt }, { role: "user", content: prompts(turn) }] }),
      messageCount: length, tools, model: "panel:free", endpoint: `${ORIGIN}/v1`, generation: { stream: true, max_tokens: 8192 }, step, attempt: 1,
    });
    previous = { id: events.at(-1)!.id, length };
  };
  for (let turn = 1; turn <= options.turns; turn++) {
    if (turn > 1) add("user_message", { message: prompts(turn) });
    add("status", { status: "running" });
    previous = undefined;
    for (let i = 0; i < options.steps; i++) {
      request(turn);
      const callId = `call_${step}`;
      const kinds = [
        { name: "browser_snapshot", args: { tabId: 11 } },
        { name: "browser_click", args: { tabId: 11, ref: `e${step}_4` } },
        { name: "browser_navigate", args: { tabId: 11, url: `https://example.com/item/${step}` } },
        { name: "browser_type", args: { tabId: 11, ref: `e${step}_7`, text: words(step, 4) } },
      ];
      const call = kinds[step % 4];
      add("model_response", {
        message: { role: "assistant", reasoning_content: `${words(step, 60)}.\n\n${words(step + 9, 40)}.`, content: step % 3 ? null : `${words(step, 16)}, so I will *${words(step, 3)}* next.`, tool_calls: [{ id: callId, type: "function", function: { name: call.name, arguments: JSON.stringify(call.args) } }] },
        usage: { prompt_tokens: tokens, completion_tokens: 160 + (step % 7) * 12, prompt_tokens_details: { cached_tokens: Math.floor(tokens * (step % 7 === 3 ? 0.4 : 0.96)) } }, durationMs: 1500 + (step % 9) * 130, requestId: `req_${step}`, step, attempt: 1,
      });
      add("tool_call", { callId, name: call.name, args: call.args });
      // Pictures are spread evenly over the steps.
      if (Math.floor((++acted * options.shots) / totalSteps) > shots) {
        shots++;
        add("screenshot", { source: "automatic", image: { mime: "image/jpeg", chars: 90000 }, tabId: 11, title: `Item ${step}`, url: `https://example.com/item/${step}`, callId });
      }
      add("tool_result", step % 17 === 0
        ? { callId, name: call.name, result: null, error: "The element is covered by a dialog." }
        : { callId, name: call.name, result: { ok: true, tabId: 11, url: `https://example.com/item/${step}`, title: `Item ${step}`, elements: [{ ref: `e${step + 1}_4`, role: "button", name: "Add to cart" }, { ref: `e${step + 3}_7`, role: "textbox", name: "Delivery address" }], text: pageText(step) } });
    }
    // Pad every turn alike, so that a chat has exactly the number of events asked for.
    if (options.events) while (events.length < Math.round((options.events * turn) / options.turns) - 4) add("notice", { kind: "repeated_action", callId: `call_${step}`, count: 3 });
    request(turn);
    add("model_response", { message: { role: "assistant", content: (options.answers ?? answer)(turn) }, usage: { prompt_tokens: tokens, completion_tokens: 520 }, durationMs: 4200, requestId: `req_${step}`, step, attempt: 1 });
    add("status", { status: "completed" });
  }
  return { id, prompt: prompts(1), status: "completed", createdAt: options.start, updatedAt: events.at(-1)!.time, events };
}

/** One chat with every kind of thing a chat can show. */
function richChat(): Chat {
  const base = chat(RICH, { turns: 3, steps: 4, shots: 6, start: "2026-01-20T08:00:00.000Z", title: "Compare these three shops for a standing desk under $400" });
  const { events } = base;
  const push = (type: string, data: Record<string, any>) => events.push({ id: events.length + 1, time: new Date(Date.parse(events.at(-1)!.time) + 900).toISOString(), type, data });
  push("compaction_started", { trigger: "auto" });
  push("context_compacted", { trigger: "auto", tokensBefore: 96400, tokensAfter: 11800, summary: `The user wants a desk.\n\n${words(4, 60)}`, instructions: "Keep the prices", usage: { prompt_tokens: 9000, completion_tokens: 700 } });
  push("user_message", { message: "Use the attached picture and list.\nThen ask me before you order." });
  push("attachment", { kind: "image", name: "desk.png", mime: "image/png", size: 5120, image: { mime: "image/jpeg", chars: 90000 } });
  push("attachment", { kind: "text", name: "measurements and notes.txt", mime: "text/plain", size: 512, text: "120 x 60 cm" });
  push("status", { status: "running" });
  push("model_request", { messages: [], messageCount: 3, tools: [], model: "panel:free", endpoint: `${ORIGIN}/v1`, generation: { stream: true }, step: 20, attempt: 1 });
  push("model_error", { step: 20, attempt: 1, message: "context length exceeded" });
  push("model_request", { messages: [], messageCount: 3, tools: [], model: "panel:free", endpoint: `${ORIGIN}/v1`, generation: { stream: true }, step: 20, attempt: 2 });
  push("model_response", { message: { role: "assistant", content: "I need one detail.", tool_calls: [{ id: "ask", type: "function", function: { name: "ask_user", arguments: "{}" } }] }, usage: { prompt_tokens: 9100, completion_tokens: 30 }, durationMs: 900, step: 20, attempt: 2 });
  push("tool_call", { callId: "ask", name: "ask_user", args: { question: "Which colour should I pick?" } });
  push("user_question", { question: "Which colour should I pick?" });
  push("user_reply", { message: "Oak, please." });
  push("tool_result", { callId: "ask", name: "ask_user", result: { reply: "Oak, please." } });
  push("model_request", { messages: [], messageCount: 5, tools: [], model: "panel:free", endpoint: `${ORIGIN}/v1`, generation: { stream: true }, step: 21, attempt: 1 });
  push("error", { message: "The model endpoint returned 503: overloaded." });
  push("compaction_failed", { message: "The model returned an empty summary." });
  push("status", { status: "stopped", message: "Chrome closed the tab this task was using." });
  return { ...base, status: "stopped", updatedAt: events.at(-1)!.time };
}

export function savedChats(): Chat[] {
  return [
    ...Array.from({ length: 60 }, (_, i) => ({
      ...chat(`old-${i}`, { turns: 1, steps: 1, shots: 0, start: new Date(Date.parse("2025-11-01T09:00:00.000Z") + i * 86_400_000 * 0.9).toISOString() }),
      prompt: `Older task ${i + 1}: ${words(i, 9)}`, status: ["completed", "completed", "failed", "stopped"][i % 4],
    })),
    // 40 turns, 2,000 events, 150 screenshots.
    chat(LONG, { turns: 40, steps: 7, shots: 150, events: 2000, start: "2026-01-12T09:00:00.000Z", title: "Research standing desks across the shops I use" }),
    // One hour-long task: a single turn of 2,000 events.
    chat(DEEP, { turns: 1, steps: 340, shots: 150, events: 2000, start: "2026-01-14T09:00:00.000Z", title: "Work through every item on the list" }),
    richChat(),
    chat(SHORT, { turns: 1, steps: 2, shots: 1, start: "2026-01-22T09:00:00.000Z", title: "What is on this page?" }),
  ];
}

/** The scripted model. The words in brackets in the newest message choose what it does. */
export async function startServer() {
  const held = new Set<http.ServerResponse>();
  let steps = 0;
  const server = http.createServer(async (request, response) => {
    if (request.url?.startsWith("/page/")) {
      const n = request.url.split("/")[2];
      response.setHeader("content-type", "text/html");
      // The heading changes on every click, so each click's screenshot is a new picture.
      return response.end(`<!doctype html><title>Page ${n}</title><body style="font:14px sans-serif;background:linear-gradient(#fff,#cde)"><h1>Page ${n}</h1>${Array.from({ length: 60 }, (_, i) => `<p><a href="#${i}">${words(i, 9)}</a> <button>Save ${i}</button></p>`).join("")}<script>let c=0;addEventListener("click",()=>{document.querySelector("h1").textContent="Clicked "+(++c)})</script>`);
    }
    response.setHeader("content-type", "application/json");
    if (request.url?.endsWith("/models"))
      return response.end(JSON.stringify({ data: [
        { id: "panel:free", name: "Panel fixture model", context_length: 131072, architecture: { input_modalities: ["text", "image"] }, pricing: { prompt: "0", completion: "0" }, supported_parameters: ["tools", "reasoning_effort", "max_completion_tokens"], reasoning_efforts: ["none", "low", "high"], max_output_tokens: 8192 },
        ...Array.from({ length: 24 }, (_, i) => ({ id: `vendor/model-${i}`, name: `Vendor model ${i}`, context_length: 32768 * (1 + (i % 4)), pricing: { prompt: "0.000001", completion: "0.000002" }, supported_parameters: ["tools"] })),
      ] }));
    if (!request.url?.endsWith("/chat/completions")) return response.end("{}");
    let raw = "";
    for await (const chunk of request) raw += chunk;
    const body = JSON.parse(raw);
    const cue = /\[(stream|hold|ask|approve|work \d+)\]/;
    const cued = body.messages.findLastIndex((m: any) => m.role === "user" && cue.test(JSON.stringify(m.content)));
    const mode = cued < 0 ? "" : cue.exec(JSON.stringify(body.messages[cued].content))![1];
    response.writeHead(200, { "content-type": "text/event-stream" });
    const send = (delta: any, finish?: string) => response.write(`data: ${JSON.stringify({ id: "r", choices: [{ index: 0, delta, ...(finish ? { finish_reason: finish } : {}) }] })}\n\n`);
    const end = (usage = true) => {
      if (usage) response.write(`data: ${JSON.stringify({ id: "r", choices: [], usage: { prompt_tokens: 9000 + steps * 40, completion_tokens: 300 } })}\n\n`);
      response.end("data: [DONE]\n\n");
    };
    const call = (name: string, args: unknown) => {
      send({ tool_calls: [{ index: 0, id: `call_${++steps}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] }, "tool_calls");
      end();
    };
    if (mode === "stream") {
      // Reasoning, then a long answer, a few words at a time until the client goes away.
      let n = 0;
      const timer = setInterval(() => {
        n++;
        send(n < 40 ? { reasoning_content: `${words(n, 6)} ` } : { content: n % 30 === 0 ? `\n\n### Part ${n}\n\n- ` : `${words(n, 4)} ` });
      }, 40);
      response.on("close", () => clearInterval(timer));
      return;
    }
    if (mode === "hold") {
      send({ reasoning_content: `${words(3, 50)}.\n\n${words(5, 30)}.` });
      setTimeout(() => send({ content: `## So far\n\n${words(6, 40)}.\n\n- ${words(7, 8)}\n- ${words(8, 8)}\n\n` }), 600);
      setTimeout(() => send({ content: `| A | B |\n| --- | --- |\n| ${words(9, 3)} | ${words(10, 3)} |\n\n${"and so on ".repeat(8)}` }), 1200);
      held.add(response);
      return;
    }
    const results = body.messages.slice(cued + 1).filter((m: any) => m.role === "tool").length;
    if (mode === "ask" && !results) return call("ask_user", { question: "Which of the two sizes should I choose, 120 cm or 140 cm?" });
    if (mode === "approve" && !results) return call("browser_navigate", { url: `${ORIGIN}/page/7`, newTab: true });
    if (mode.startsWith("work")) {
      const total = Number(mode.slice(5));
      const n = ++works;
      for (let i = 0; i < 12; i++) send({ reasoning_content: `Thinking about step ${n}, part ${i}: ${words(n + i, 12)}. ` });
      if (n < total) {
        if (n % 4 === 0) send({ content: `Step ${n}: ${words(n, 10)}.` });
        if (n % 20 === 1) return call("browser_navigate", { url: `${ORIGIN}/page/${n}`, ...(n === 1 ? { newTab: true } : {}) });
        if (n % 3 === 0) return call("browser_snapshot", {});
        return call("browser_click", { x: 40, y: 120 + (n % 7) * 20 });
      }
    }
    send({ content: answer(1) }, "stop");
    end();
  });
  let works = 0;
  await new Promise<void>((resolve) => server.listen(PORT, "127.0.0.1", resolve));
  return {
    async close() {
      for (const response of held) response.end();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

export async function rpc(page: Page, route: string, method = "GET", body?: unknown): Promise<any> {
  const result = await page.evaluate(({ route, method, body }) => chrome.runtime.sendMessage({ type: "rove-api", path: route, method, body }), { route, method, body });
  if (!result.ok) throw new Error(result.error);
  return result.data;
}

/** A Chromium with the build in EXT (default: extension/) and the saved chats in it. */
export async function launch(root: string, options: { args?: string[]; scrollbars?: boolean; viewport?: { width: number; height: number }; chats?: Chat[] } = {}) {
  root = path.resolve(`${root}-${PORT}`); // Chromium on Windows does not load an extension from a relative path.
  fs.rmSync(root, { recursive: true, force: true });
  fs.mkdirSync(root, { recursive: true });
  const extension = path.join(root, "extension");
  fs.cpSync(path.resolve(process.env.EXT || "extension"), extension, { recursive: true });
  // An empty page of the extension: it seeds the database and measures without the app in it.
  fs.writeFileSync(path.join(extension, "probe.html"), "<!doctype html><title>probe</title>");
  const start = async () => {
    const context: BrowserContext = await chromium.launchPersistentContext(path.join(root, "profile"), {
      channel: "chromium", headless: true, viewport: options.viewport ?? { width: 400, height: 850 }, locale: "en-US", timezoneId: "UTC",
      ...(options.scrollbars ? { ignoreDefaultArgs: ["--hide-scrollbars"] } : {}),
      args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`, ...(options.args ?? [])],
    });
    const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker");
    const base = `chrome-extension://${new URL(worker.url()).host}`;
    const probe = await context.newPage();
    await probe.goto(`${base}/probe.html`);
    return { context, base, probe };
  };
  const first = await start();
  await rpc(first.probe, "/api/settings", "PUT", { ...DEFAULT_SETTINGS, baseUrl: `${ORIGIN}/v1`, model: "panel:free", apiKey: "panel-key-1234", approvalMode: "never", maxSteps: 0, siteRules: [{ pattern: "bank.example", action: "block" }, { pattern: "shop.example", action: "ask" }] });
  await rpc(first.probe, "/api/models");
  await first.probe.evaluate(() => chrome.storage.local.set({ shortcuts: [{ id: "s1", name: "prices", prompt: "Compare the prices on this page." }, { id: "s2", name: "summary", prompt: "Summarize this page in five points." }] }));
  const [major, minor, patch] = JSON.parse(fs.readFileSync(path.join(extension, "manifest.json"), "utf8")).version.split(".").map(Number);
  const oldRows = major * 1e6 + minor * 1e3 + patch < 2_015_001;
  for (const one of options.chats ?? savedChats()) await seed(first.probe, one, oldRows);
  // The worker reads the list of chats once, when it starts.
  await first.context.close();
  return start();
}
/** Writes one chat and its pictures the way the worker stores them: in rows of under 64 KB since 2.15.1,
 *  as Chrome keeps anything larger as a Blob, and its Blob storage can jam while a chat is written. */
async function seed(probe: Page, chat: Chat, oldRows: boolean) {
  const { events, ...record } = chat;
  const rows: { store: string; row: any }[] = [];
  for (const event of events) {
    if (oldRows) rows.push({ store: "events", row: { ...event, runId: chat.id } });
    else rows.push(...eventRows(chat.id, event as any).map((row) => ({ store: "events", row })));
    if (!event.data.image) continue;
    const picture = await probe.evaluate(drawPicture, { id: event.id, title: String(event.data.title ?? event.data.name) });
    if (oldRows) rows.push({ store: "images", row: { runId: chat.id, eventId: event.id, picture } });
    else rows.push(...imageRows(chat.id, event.id, picture).map(({ bytes, ...row }) => ({ store: "images", row: { ...row, base64: Buffer.from(bytes!).toString("base64") } })));
  }
  for (let from = 0; from < rows.length; from += 200) await probe.evaluate(putRows, rows.slice(from, from + 200));
  // The chat itself last, so that a chat in the list is whole.
  await probe.evaluate(putRows, [{ store: "runs", row: { ...record, lastEventId: events.at(-1)?.id ?? 0 } }]);
}
/** Runs in the probe page. A canvas on the page, since an OffscreenCanvas gives its picture only as a Blob. */
function drawPicture({ id, title }: { id: number; title: string }) {
  const canvas = document.createElement("canvas"), draw = canvas.getContext("2d")!;
  canvas.width = 1280;
  canvas.height = 800;
  const sky = draw.createLinearGradient(0, 0, 1280, 800);
  sky.addColorStop(0, `hsl(${(id * 37) % 360} 60% 85%)`);
  sky.addColorStop(1, `hsl(${(id * 53) % 360} 50% 60%)`);
  draw.fillStyle = sky;
  draw.fillRect(0, 0, 1280, 800);
  draw.fillStyle = "#223";
  draw.font = "24px sans-serif";
  for (let line = 0; line < 24; line++) draw.fillText(`${title} line ${line} ${"text on the page ".repeat(5)}`, 30, 50 + line * 31);
  return canvas.toDataURL("image/jpeg", 0.7);
}
/** Runs in the probe page. */
async function putRows(rows: { store: string; row: any }[]) {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open("relay");
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
  const bytes = (base64: string) => Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
  const tx = db.transaction(["runs", "events", "images"], "readwrite");
  for (const { store, row: { base64, picture, ...row } } of rows)
    tx.objectStore(store).put({ ...row, ...(base64 ? { bytes: bytes(base64) } : picture ? { blob: new Blob([bytes(picture.split(",")[1])], { type: "image/jpeg" }) } : {}) });
  await new Promise<void>((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onerror = () => reject(tx.error); });
  db.close();
}
