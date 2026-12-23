import { test, expect, chromium, type BrowserContext, type Page } from "@playwright/test";
import http from "node:http";
import path from "node:path";
import { DEFAULT_SETTINGS } from "../../shared/defaults";

// Dates in browser_fill_form: one YYYY-MM-DD, whatever the site's own calendar looks like.
let server: http.Server, context: BrowserContext, ui: Page, origin: string;

/** A calendar as many sites build it. Everything it was asked is counted, so a test can tell what was pressed. */
const widget = (options: Record<string, unknown>) => `<script>(${((o: any) => {
  const lang = o.lang || "en", two = o.months === 2, chosen: Record<string, string> = {};
  let field: any = null, year = 2026, month = 11, held = "";
  const box = document.createElement("div");
  box.id = "cal"; box.hidden = true; box.setAttribute("role", "dialog");
  box.style.cssText = "position:absolute;background:#fff;border:1px solid #888;padding:8px;z-index:5";
  document.body.append(box);
  const iso = (y: number, m: number, d: number) => `${y}-${String(m + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  const show = (value: string) => { const [y, m, d] = value.split("-").map(Number); return new Intl.DateTimeFormat(lang, o.format || { day: "numeric", month: "short", year: "numeric" }).format(new Date(y, m - 1, d)); };
  const button = (text: string, act: () => void, label?: string, off?: boolean) => { const b: any = document.createElement("button"); b.type = "button"; b.textContent = text; if (label) b.setAttribute("aria-label", label); b.disabled = !!off; b.onclick = act; return b; };
  const take = (value: string) => {
    if (o.apply) { held = value; draw(); return; }
    set(value);
  };
  const set = (value: string) => { chosen[field.id] = value; field.value = show(value); if (field.tagName === "BUTTON") field.textContent = show(value); close(); };
  const close = () => { box.hidden = true; };
  const draw = () => {
    box.replaceChildren();
    const step = (by: number) => { const at = new Date(year, month + by, 1); year = at.getFullYear(); month = at.getMonth(); setTimeout(draw, o.slow || 0); };
    box.append(button("‹", () => step(-1), o.bare ? undefined : "Previous month"), button("›", () => step(1), o.bare ? undefined : "Next month"));
    if (o.selects) {
      const y = document.createElement("select"), m = document.createElement("select");
      for (let at = 1950; at <= 2030; at++) y.add(new Option(String(at), String(at), false, at === year));
      for (let at = 0; at < 12; at++) m.add(new Option(new Intl.DateTimeFormat(lang, { month: "long" }).format(new Date(2027, at, 1)), String(at), false, at === month));
      y.onchange = () => { year = +y.value; draw(); }; m.onchange = () => { month = +m.value; draw(); };
      box.append(m, y);
    }
    for (let extra = 0; extra < (two ? 2 : 1); extra++) {
      const at = new Date(year, month + extra, 1), y = at.getFullYear(), mm = at.getMonth();
      const part = document.createElement("div");
      if (!o.selects) { const h = document.createElement("div"); h.textContent = new Intl.DateTimeFormat(lang, { month: "long", year: "numeric" }).format(at); part.append(h); }
      const grid = document.createElement("div");
      grid.style.cssText = "display:grid;grid-template-columns:repeat(7,36px)";
      const lead = (at.getDay() + 6) % 7;
      for (let blank = 0; blank < lead; blank++) grid.append(document.createElement("span"));
      for (let d = 1; d <= new Date(y, mm + 1, 0).getDate(); d++) {
        const value = iso(y, mm, d);
        const cell = button(String(d), () => take(value), undefined, (o.blocked || []).includes(value));
        if (held === value) cell.setAttribute("aria-pressed", "true");
        grid.append(cell);
      }
      part.append(grid); box.append(part);
    }
    if (o.apply) box.append(button("Apply", () => set(held)));
  };
  for (const el of document.querySelectorAll<any>("[data-date]")) el.addEventListener("click", () => {
    field = el; const r = el.getBoundingClientRect(); box.style.left = `${r.left}px`; box.style.top = `${r.bottom + 4}px`;
    draw(); setTimeout(() => { box.hidden = false; }, o.late || 0);
  });
  document.addEventListener("keydown", (event) => { if (event.key === "Escape") close(); });
  document.addEventListener("mousedown", (event: any) => { if (!box.contains(event.target) && !event.target.matches("[data-date]")) close(); });
  document.querySelector("form")!.addEventListener("submit", (event) => {
    event.preventDefault();
    const typed = Object.fromEntries([...document.querySelectorAll<any>("input:not([readonly])")].map((el) => [el.id, el.value]));
    document.getElementById("out")!.textContent = `Sent ${JSON.stringify({ ...typed, ...chosen })}`;
  });
}).toString()})(${JSON.stringify(options)})</script>`;
const two = `<label>Check-in <input id="from" readonly data-date placeholder="Pick a date"></label> <label>Check-out <input id="to" readonly data-date placeholder="Pick a date"></label>`;
const form = (fields: string, options: Record<string, unknown> = {}, lang = "en") => `<html lang="${lang}"><title>Dates</title><form>${fields} <button id="send">Book</button></form><p id="out"></p>${widget(options)}`;
const pages: Record<string, string> = {
  plain: form(two),
  slow: form(two, { slow: 300, late: 400 }),
  bare: form(two, { bare: true }),
  "two-months": form(two, { months: 2 }),
  apply: form(two, { apply: true }),
  german: form(two.replaceAll("Pick a date", "Datum wählen").replace("Check-in", "Anreise").replace("Check-out", "Abreise"), { lang: "de", format: { day: "2-digit", month: "2-digit", year: "numeric" } }, "de"),
  buttons: form(`<button type="button" id="from" data-date aria-haspopup="dialog" aria-label="Departure date">Choose</button>`),
  selects: form(`<label>Date of birth <input id="from" readonly data-date></label>`, { selects: true }),
  blocked: form(two, { blocked: ["2027-02-26", "2027-02-27", "2027-02-28"] }),
  typed: `<title>Typed</title><form><label>Start date <input id="us" placeholder="MM/DD/YYYY"></label><label>Ende <input id="de" placeholder="TT.MM.JJJJ"></label><label>Date <input id="native" type="date"></label><label>Reference <input id="ref"></label><button id="send">Book</button></form><p id="out"></p><script>document.querySelector("form").addEventListener("submit",(e)=>{e.preventDefault();out.textContent="Sent "+JSON.stringify(Object.fromEntries([...document.querySelectorAll("input")].map((el)=>[el.id,el.value])))})</script>`,
};

async function rpc(route: string, method = "GET", body?: unknown): Promise<any> {
  const result = await ui.evaluate(
    ({ route, method, body }) => chrome.runtime.sendMessage({ type: "rove-api", path: route, method, body }),
    { route, method, body },
  );
  if (!result.ok) throw new Error(result.error);
  return result.data;
}
const act = (action: string, args: Record<string, unknown>) => rpc("/api/browser", "POST", { action, args });
const rawAct = (action: string, args: Record<string, unknown>) =>
  ui.evaluate(
    ({ action, args }) => chrome.runtime.sendMessage({ type: "rove-api", path: "/api/browser", method: "POST", body: { action, args } }),
    { action, args },
  );
const open = (name: string) => act("browser_navigate", { url: `${origin}/${name}`, newTab: true });
const ref = (page: any, name: string) => page.elements.find((element: any) => element.name === name).ref;

test.beforeAll(async () => {
  server = http.createServer(async (request, response) => {
    const url = new URL(request.url ?? "/", "http://x");
    response.setHeader("content-type", "text/html; charset=utf-8");
    response.end(`<!doctype html><body>${pages[url.pathname.slice(1)] ?? "<title>Other</title><h1>Other</h1>"}`);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as any).port}`;
  const extension = path.resolve("extension");
  context = await chromium.launchPersistentContext("", {
    channel: "chromium",
    headless: true,
    viewport: { width: 1000, height: 800 },
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
  });
  const worker = context.serviceWorkers()[0] || (await context.waitForEvent("serviceworker"));
  ui = await context.newPage();
  await ui.goto(`chrome-extension://${new URL(worker.url()).host}/index.html`);
  await rpc("/api/settings", "PUT", { ...DEFAULT_SETTINGS });
});

test.afterAll(async () => {
  await context?.close();
  server?.closeAllConnections();
  await new Promise<void>((resolve) => server?.close(() => resolve()));
});

/** The value of each named field, then the button, in one call. */
async function book(name: string, values: Record<string, string>) {
  const page = await open(name);
  const result = await act("browser_fill_form", { tabId: page.tabId, fields: Object.entries(values).map(([field, value]) => ({ ref: ref(page, field), value })), submit: ref(page, "Book") });
  const text = (await act("browser_snapshot", { tabId: page.tabId, elementLimit: 0 })).text;
  await act("browser_close_tab", { tabId: page.tabId });
  const sent = /Sent (\{.*\})/.exec(text);
  return { result, sent: sent && JSON.parse(sent[1]) };
}
const stay = { "Check-in": "2027-02-27", "Check-out": "2027-03-03" }, sentStay = { from: "2027-02-27", to: "2027-03-03" };

for (const name of ["plain", "slow", "bare", "two-months", "apply"])
  test(`both dates of a stay go in with one call: ${name}`, async () => {
    const { result, sent } = await book(name, stay);
    expect(result.fields.map((one: any) => one.error ?? "ok")).toEqual(["ok", "ok"]);
    expect(sent).toEqual(sentStay);
  });
test("a calendar in another language", async () => {
  const { sent } = await book("german", { Anreise: "2027-02-27", Abreise: "2027-03-03" });
  expect(sent).toEqual(sentStay);
});
test("a button that opens the calendar", async () => {
  expect((await book("buttons", { "Departure date": "2027-01-09" })).sent).toEqual({ from: "2027-01-09" });
});
test("a date many years away, by the year and month menus", async () => {
  expect((await book("selects", { "Date of birth": "1987-06-14" })).sent).toEqual({ from: "1987-06-14" });
});
test("a blocked day is named, nothing else is chosen and the form is not sent", async () => {
  const { result, sent } = await book("blocked", stay);
  expect(result.fields[0].error).toMatch(/cannot be chosen: the calendar has it blocked\. Days of that month that can be: 1-25/);
  expect(sent).toBeNull();
});
test("a day that does not exist is refused", async () => {
  const { result, sent } = await book("plain", { "Check-in": "2027-02-30" });
  expect(result.fields[0].error).toMatch(/not a day that exists/);
  expect(sent).toBeNull();
});
test("typed fields get the form they ask for; other fields keep the text as it is", async () => {
  const { sent } = await book("typed", { "Start date": "2027-02-27", Ende: "2027-02-27", Date: "2027-02-27", Reference: "2027-02-27" });
  expect(sent).toEqual({ us: "02/27/2027", de: "27.02.2027", native: "2027-02-27", ref: "2027-02-27" });
});
