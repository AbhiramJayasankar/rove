// Pictures of sessions that work together, for docs/images/real/ (used by scripts/store-assets.mjs).
//   npm run build && node scripts/session-screenshots.mjs
// Replays a real run of 24 December 2026 (DeepSeek V4.1 Flash, 62 seconds, $0): its request (shortened) and its
// answers, in the real extension, with the real Wikivoyage pages open. A local server stands in for the model, so
// that the panel can be caught while the sub-sessions work. Needs the network for the pages; no key is used.
import { chromium } from "@playwright/test";
import http from "node:http";
import path from "node:path";

const root = path.resolve(new URL("..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));
const out = path.join(root, "docs", "images", "real");
const PLACES = {
  Hampi: ["Hampi", "From Bengaluru: overnight trains several times weekly to Hospet (e.g. Hampi Express), or KSRTC buses; 350 km by road. January: not described; the page only warns April–May reaches 43°C. Top sights: Virupaksha Temple and Vithala Temple’s Stone Chariot."],
  "Coorg (Kodagu)": ["Kodagu", "From Bengaluru: renting a cab is recommended; buses connect Kodagu with Mysore/Mangalore (4–5 hours). January: details missing from the page. Standout sights: Abbey Falls, described as “a big attraction,” and Nagarahole Tiger Reserve for wildlife viewing."],
  "Pondicherry (Puducherry)": ["Pondicherry", "From Bengaluru: 320 km by road (NH-7/NH-66), 5–6 hours; private coaches, daily flights and a weekly Garib Rath train. January: climate chart averages 30°C max, 21°C min and 18 mm rain. Standout sights: French Quarter architecture and Promenade Beach."],
};
const PROMPT = "Three-day weekend from Bengaluru in January: Hampi, Coorg or Pondicherry? Give each place its own sub-session, then compare the three and recommend one.";
const FINAL = `Three sub-sessions ran simultaneously and read Wikivoyage.

| Place | Getting there | January | Best for |
|---|---|---|---|
| **Hampi** | Overnight trains several times weekly to Hospet; KSRTC buses; 350 km by road | Not described on the page | Temple architecture and ruins |
| **Coorg** | Rented cab recommended; buses via Mysore/Mangalore | Not stated on the page | Waterfalls and wildlife |
| **Pondicherry** | 320 km, 5–6 hours by road; coaches, daily flights, weekly train | About 30°C/21°C, only 18 mm rain on average | French-colonial streets and beach time |

**Recommendation:** I’d choose **Pondicherry** for a three-day January weekend, because its Wikivoyage page gives the clearest mild, low-rain January climate and several direct travel options from Bengaluru.`;

let letGo;
const released = new Promise((resolve) => (letGo = resolve));
const server = http.createServer(async (request, response) => {
  let raw = "";
  for await (const chunk of request) raw += chunk;
  response.setHeader("content-type", "application/json");
  if (request.url?.endsWith("/models")) return void response.end(JSON.stringify({ data: [{ id: "deepseek-v4.1-flash:free", name: "DeepSeek V4.1 Flash", context_length: 1048576, supported_parameters: ["tools"], pricing: { prompt: "0", completion: "0" } }] }));
  if (!request.url?.endsWith("/chat/completions")) return void response.end("{}");
  const { messages } = JSON.parse(raw);
  const textOf = (message) => (typeof message.content === "string" ? message.content : (message.content ?? []).map((part) => part.text ?? "").join(""));
  const first = textOf(messages.find((message) => message.role === "user")), done = messages.filter((message) => message.role === "assistant").length;
  const reply = (content, ...calls) => response.end(JSON.stringify({ choices: [{ message: { role: "assistant", content, ...(calls.length ? { tool_calls: calls.map(([name, args], index) => ({ id: `c${done}_${index}`, type: "function", function: { name, arguments: JSON.stringify(args) } })) } : {}) }, finish_reason: calls.length ? "tool_calls" : "stop" }], usage: { prompt_tokens: 5000, completion_tokens: 200, total_tokens: 5200 } }));
  if (first.startsWith(PROMPT.slice(0, 30))) {
    if (!done) return reply(null, ...Object.keys(PLACES).map((place) => ["start_session", { kind: "sub", prompt: `Research ${place} for a three-day weekend from Bengaluru in January.` }]));
    if (done === 1) return reply(null, ["wait_for_sessions", { seconds: 300 }]);
    return reply(FINAL);
  }
  const place = Object.keys(PLACES).find((name) => first.includes(`Research ${name}`));
  if (!place) return reply("Done.");
  if (!done) return reply(null, ["browser_navigate", { newTab: true, url: `https://en.wikivoyage.org/wiki/${PLACES[place][0]}` }]);
  await released;
  reply(PLACES[place][1]);
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));

const extension = path.join(root, "extension");
const context = await chromium.launchPersistentContext("", {
  channel: "chromium", headless: true, viewport: { width: 470, height: 860 }, deviceScaleFactor: 2,
  args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
});
try {
  const worker = context.serviceWorkers()[0] || (await context.waitForEvent("serviceworker"));
  const ui = await context.newPage();
  await ui.goto(`chrome-extension://${new URL(worker.url()).host}/index.html`);
  const rpc = async (route, method = "GET", body) => {
    const result = await ui.evaluate(({ route, method, body }) => chrome.runtime.sendMessage({ type: "rove-api", path: route, method, body }), { route, method, body });
    if (!result.ok) throw new Error(result.error);
    return result.data;
  };
  await rpc("/api/settings", "PUT", { ...(await rpc("/api/state")).settings, baseUrl: `http://127.0.0.1:${server.address().port}/v1`, model: "deepseek-v4.1-flash:free", apiKey: "demo-key", providerName: "Demo endpoint", approvalMode: "never", stream: false, checkAnswers: false });
  await ui.reload();
  // The stand-in answers at once, so the speed shown would not be the real run's.
  await ui.evaluate(() => new MutationObserver(() => { for (const one of document.querySelectorAll("span,button,small")) if (!one.children.length && /tok\/s$/.test(one.textContent)) one.style.display = "none"; }).observe(document.body, { subtree: true, childList: true, characterData: true }));
  const shot = (name) => ui.screenshot({ path: path.join(out, name) });
  const box = ui.getByRole("textbox", { name: "Task prompt" });
  await box.fill(PROMPT);
  await box.press("Enter");
  const list = ui.getByRole("navigation", { name: "Sessions" });
  await ui.waitForFunction(() => document.querySelectorAll(".session-subs .session-tab").length >= 3, undefined, { timeout: 30000 });
  await ui.waitForTimeout(9000); // The pages' titles, and a few seconds on the clocks.
  await shot("panel-sessions-working.png");

  // The page one of them reads, as wide as in the pictures of a browser window.
  const page = context.pages().find((one) => one.url().includes("/wiki/Hampi"));
  const site = await context.newPage();
  await site.setViewportSize({ width: 1100, height: 915 });
  await site.goto(page?.url() ?? "https://en.wikivoyage.org/wiki/Hampi", { waitUntil: "load" });
  await site.waitForTimeout(1500);
  await site.screenshot({ path: path.join(out, "wikivoyage-hampi.jpg"), type: "jpeg", quality: 88 });
  await site.close();

  letGo();
  await ui.getByText("Recommendation:").waitFor({ timeout: 20000 });
  await ui.waitForTimeout(800);
  await ui.getByText("Three sub-sessions ran").evaluate((node) => node.scrollIntoView({ block: "start" }));
  await ui.waitForTimeout(400);
  await shot("panel-sessions-result.png");
  const fold = list.getByRole("button", { name: /3 sub-sessions/ });
  if ((await fold.getAttribute("aria-expanded")) === "false") await fold.click();
  await list.getByRole("button", { name: /Research Pondicherry/ }).first().click();
  await ui.getByText("Promenade Beach").first().waitFor();
  await ui.waitForTimeout(600);
  await shot("panel-sessions-sub.png");
  console.log("wrote the pictures of sessions");
} finally {
  letGo();
  await context.close();
  server.closeAllConnections();
  server.close();
}
