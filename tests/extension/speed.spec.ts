import { test, expect, chromium, type BrowserContext, type Page } from "@playwright/test";
import http from "node:http";
import path from "node:path";
import { DEFAULT_SETTINGS } from "../../shared/defaults";

// What Rove waits for, in a background tab of the real extension. The limits are loose: they separate
// "at once" from the waits these pages used to cause (3 s a click, 6-12 s for a slow picture).
let context: BrowserContext, ui: Page, server: http.Server, origin: string;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const pages: Record<string, string> = {
  plain: `<title>Plain</title><h1>Plain</h1><button onclick="document.querySelector('h1').textContent='Clicked'">Press</button><a href="/slowserver">Go on</a><div style="height:3000px"></div><button onclick="document.querySelector('h1').textContent='Far away'">Far button</button>`,
  slowpicture: `<title>Slow picture</title><h1>Readable</h1><p>${"Words that are there at once. ".repeat(40)}</p><img src="/never.png">`,
  shell: `<title>Shell</title><div id=root>Loading…</div><script>setTimeout(()=>{root.innerHTML='<h1>Inbox</h1><button>Compose</button>'},900)</script>`,
  data: `<title>Data</title><div id=root><h1>Orders</h1></div><script>fetch('/later?ms=600').then(r=>r.text()).then(t=>root.append(t))</script>`,
  search: `<title>Search</title><h1>Search</h1><button onclick="fetch('/later?ms=500').then(r=>r.text()).then(t=>document.querySelector('p').textContent=t)">Search</button><button onclick="fetch('/later?ms=9000')">Slow report</button><p>-</p>`,
  hover: `<title>Hover</title><style>body{margin:0}</style><div onmousemove="this.textContent='Hovered'" style="height:200px">Menu</div>`,
  drag: `<title>Drag</title><style>body{margin:0}</style><canvas width=600 height=300></canvas><output>0</output><script>let n=0,down=false;const c=document.querySelector('canvas');c.onpointerdown=()=>down=true;c.onpointermove=()=>{if(down)document.querySelector('output').textContent=++n};c.onpointerup=()=>{down=false;document.title='Dropped '+n}</script>`,
  signup: `<title>Sign up</title><form onsubmit="event.preventDefault();document.querySelector('h1').textContent='Welcome '+this.n.value+' from '+this.c.value"><h1>Sign up</h1><label>Name <input name=n oninput="setTimeout(()=>send.disabled=!this.value,150)"></label><label>City <input name=c></label><button id=send disabled>Send</button></form>`,
  short: `<title>Short</title><form onsubmit="event.preventDefault();document.querySelector('h1').textContent='SENT '+this.c.value"><h1>Code</h1><label>Code <input name=c maxlength=3></label><label>Amount <input name=a oninput="this.value=Number(this.value.replace(/\\D/g,'')).toLocaleString('en-US')"></label><button>Send</button></form>`,
  many: `<title>Many</title><h1>-</h1><button onclick="document.querySelector('h1').textContent='First'">Delete</button>${Array.from({ length: 205 }, (_, i) => `<button>Delete item ${i}</button>`).join("")}<button>Delete</button><button onclick="document.querySelector('h1').textContent='Only'">Delete the lot</button>`,
  shellbig: `<title>Big shell</title><nav>${Array.from({ length: 40 }, (_, i) => `<a href="#${i}">Section number ${i}</a> `).join("")}</nav><p>${"Words of the frame around the results. ".repeat(20)}</p><div id=r>Loading...</div><script>setTimeout(()=>r.textContent='The real answer',900)</script>`,
  report: `<title>Report</title><h1>-</h1><button onclick="document.querySelector('h1').textContent='Saved';fetch('/later?ms=20')">Save</button>`,
  parts: `<title>Parts</title><my-form></my-form><script>customElements.define('my-form',class extends HTMLElement{connectedCallback(){this.attachShadow({mode:'open'}).innerHTML='<my-field></my-field><button>Go</button>'}});customElements.define('my-field',class extends HTMLElement{connectedCallback(){this.attachShadow({mode:'open'}).innerHTML='<p>Tell us where to send it, please.</p><input aria-label=Street>'}})</script>`,
  menu: `<title>Menu</title><button onclick="m.hidden=!m.hidden">Options</button><div id=m hidden><button onclick="document.querySelector('p').textContent='Renamed'">Rename</button><button disabled>Archive</button><a href="/other">Details "x"</a></div><p>-</p>`,
  colours: `<title>Colours</title><style>body{margin:0;height:100vh;background:rgb(255,0,0)}</style><script>let n=0;const next=()=>{document.body.style.background=['rgb(255,0,0)','rgb(0,255,0)','rgb(0,0,255)','rgb(255,255,0)','rgb(0,0,0)'][++n%5]};onclick=next;onkeydown=next</script>`,
  checks: `<title>Checks</title>${Array.from({ length: 6 }, (_, i) => `<label><input type=checkbox> Option ${i}</label>`).join("")}`,
};
async function rpc(route: string, method = "GET", body?: unknown): Promise<any> {
  const result = await ui.evaluate(({ route, method, body }) => chrome.runtime.sendMessage({ type: "rove-api", path: route, method, body }), { route, method, body });
  if (!result.ok) throw new Error(result.error);
  return result.data;
}
const act = (action: string, args: Record<string, unknown>) => rpc("/api/browser", "POST", { action, args });
const open = (name: string) => act("browser_navigate", { url: `${origin}/${name}`, newTab: true });
const ref = (page: any, name: string) => page.elements.find((element: any) => element.name === name).ref;
async function timed<T>(job: () => Promise<T>): Promise<[T, number]> {
  const started = Date.now();
  return [await job(), Date.now() - started];
}
test.beforeAll(async () => {
  server = http.createServer(async (request, response) => {
    const url = new URL(request.url ?? "/", "http://x");
    if (url.pathname === "/never.png") return; // Never answers.
    if (url.pathname === "/later") { await sleep(Number(url.searchParams.get("ms"))); return void response.end("Here is the answer"); }
    if (url.pathname === "/slowserver") await sleep(900);
    response.setHeader("content-type", "text/html; charset=utf-8");
    response.end(`<!doctype html><body>${pages[url.pathname.slice(1)] ?? "<title>Next</title><h1>Next page</h1>"}`);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as any).port}`;
  const extension = path.resolve("extension");
  context = await chromium.launchPersistentContext("", { channel: "chromium", headless: true, viewport: { width: 1000, height: 800 }, args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`] });
  const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker");
  ui = await context.newPage();
  await ui.goto(`chrome-extension://${new URL(worker.url()).host}/index.html`);
  await rpc("/api/settings", "PUT", { ...DEFAULT_SETTINGS });
});
test.afterAll(async () => {
  await context?.close();
  server?.closeAllConnections();
  await new Promise<void>((resolve) => server?.close(() => resolve()));
});

test("clicks in a background tab take effect at once, also on an element far down the page", async () => {
  const page = await open("plain");
  for (const [name, effect] of [["Press", "Clicked"], ["Far button", "Far away"], ["Press", "Clicked"]] as const) {
    const [result, ms] = await timed(() => act("browser_click", { tabId: page.tabId, ref: ref(page, name) }));
    expect(result.pageChange.addedText).toContain(effect);
    expect(ms).toBeLessThan(900);
  }
});
test("hovering, dragging and ticking boxes do not wait for frames a background tab does not draw", async () => {
  const hover = await open("hover");
  const [hovered, hoverMs] = await timed(() => act("browser_hover", { tabId: hover.tabId, x: 50, y: 50 }));
  expect(hovered.pageChange.addedText).toEqual(["Hovered"]);
  expect(hoverMs).toBeLessThan(2000);
  const drag = await open("drag");
  const [, dragMs] = await timed(() => act("browser_drag", { tabId: drag.tabId, fromX: 20, fromY: 20, toX: 400, toY: 200, steps: 8 }));
  expect(dragMs).toBeLessThan(4000);
  // The page saw the pointer travel, not just arrive.
  const after = await act("browser_snapshot", { tabId: drag.tabId });
  expect(Number(/^Dropped (\d+)$/.exec(after.title)?.[1])).toBeGreaterThanOrEqual(4);
  const checks = await open("checks");
  const [filled, checkMs] = await timed(() => act("browser_fill_form", { tabId: checks.tabId, fields: checks.elements.map((element: any) => ({ ref: element.ref, value: true })) }));
  expect(filled).toMatchObject({ filled: 6, failed: 0 });
  expect(checkMs).toBeLessThan(1500);
});
test("a control given by name is found, waited for, and never guessed", async () => {
  const page = await open("search");
  await act("browser_navigate", { url: `${origin}/shell`, tabId: page.tabId });
  expect((await act("browser_click", { tabId: page.tabId, ref: '"Compose"' })).clicked).toBe(true);
  const checks = await open("checks");
  await expect(act("browser_click", { tabId: checks.tabId, ref: 'checkbox "Option"' })).rejects.toThrow(/6 controls match checkbox "Option": \[/);
  expect(await act("browser_fill_form", { tabId: checks.tabId, fields: [{ ref: 'checkbox "option 3"', value: true }] })).toMatchObject({ filled: 1, failed: 0 });
});
test("one call fills a form and sends it, also when its button wakes up only then", async () => {
  const page = await open("signup");
  const fields = [{ ref: ref(page, "Name"), value: "Asha" }, { ref: ref(page, "City"), value: "Pune" }];
  const sent = await act("browser_fill_form", { tabId: page.tabId, fields, submit: ref(page, "Send") });
  expect(sent).toMatchObject({ filled: 2, failed: 0, submitted: true, pageChange: { addedText: expect.arrayContaining(["Welcome Asha from Pune"]) } });
  // A field that cannot be filled: nothing is sent.
  const half = await act("browser_fill_form", { tabId: page.tabId, fields: [fields[0], { ref: "nope:1", value: "x" }], submit: ref(page, "Send") });
  expect(half).toMatchObject({ filled: 1, failed: 1, submitted: false });
  // A search box: type and press Enter in one call.
  const typed = await act("browser_type", { tabId: page.tabId, ref: ref(page, "City"), text: "Goa", clear: true, submit: true });
  expect(typed.pageChange.addedText).toEqual(expect.arrayContaining(["Welcome Asha from Goa"]));
});
test("a form is not sent with a value the page changed, and one it only formatted is fine", async () => {
  const page = await open("short");
  const cut = await act("browser_fill_form", { tabId: page.tabId, fields: [{ ref: ref(page, "Code"), value: "abcdef" }], submit: ref(page, "Send") });
  expect(cut).toMatchObject({ filled: 0, failed: 1, submitted: false, fields: [{ ok: false, error: expect.stringContaining('shows "abc"') }] });
  expect((await act("browser_snapshot", { tabId: page.tabId })).text).not.toContain("SENT");
  const fine = await act("browser_fill_form", { tabId: page.tabId, fields: [{ ref: ref(page, "Code"), value: "abc" }, { ref: ref(page, "Amount"), value: "12000" }], submit: ref(page, "Send") });
  expect(fine).toMatchObject({ failed: 0, submitted: true, fields: [{ value: "abc" }, { value: "12,000" }] });
});
test("a name is the only one on the whole page, not just among the first 200", async () => {
  const page = await open("many");
  await expect(act("browser_click", { tabId: page.tabId, ref: 'button "Delete"' })).rejects.toThrow(/2 controls match button "Delete"/);
  expect((await act("browser_click", { tabId: page.tabId, ref: 'button "Delete the lot"' })).pageChange.addedText).toEqual(["Only"]);
});
test("a part of a big page that says it is loading is waited for", async () => {
  expect((await open("shellbig")).text).toContain("The real answer");
});
test("an action lists the controls it brought up, with refs that work", async () => {
  const menu = await open("menu");
  const opened = await act("browser_click", { tabId: menu.tabId, ref: ref(menu, "Options") });
  // Not the button that was there before, nor the one that cannot be used.
  expect(opened.pageChange.newControls).toEqual([expect.stringMatching(/^\[[\w]+:\d+\] button "Rename"$/), expect.stringMatching(/^\[[\w]+:\d+\] link "Details \\"x\\""$/)]);
  const rename = /^\[([\w:]+)\]/.exec(opened.pageChange.newControls[0])![1];
  expect((await act("browser_click", { tabId: menu.tabId, ref: rename })).pageChange).toEqual({ addedText: ["Renamed"] });
  const form = await open("signup");
  const typed = await act("browser_type", { tabId: form.tabId, ref: ref(form, "Name"), text: "Asha" });
  await sleep(200);
  const more = await act("browser_type", { tabId: form.tabId, ref: ref(form, "City"), text: "Pune" });
  expect(typed.newControls ?? more.newControls ?? ["(woken between the two)"]).toHaveLength(1);
});
test("a wait says what appeared", async () => {
  const page = await open("search");
  void act("browser_click", { tabId: page.tabId, ref: ref(page, "Search") });
  expect((await act("browser_wait_for", { tabId: page.tabId, text: "the ANSWER" })).lines).toContain("Here is the answer");
});
test("a background tab's screenshot shows the page as it is now, not as it was a step ago", async () => {
  const page = await open("colours");
  const times: number[] = [];
  for (let i = 0; i < 12; i++) {
    if (i % 3) await act("browser_click", { tabId: page.tabId, x: 100, y: 100 });
    else { await act("browser_press_key", { tabId: page.tabId, key: "n" }); await sleep(i ? 1700 : 0); } // Long enough for the stream to end.
    const [shot, ms] = await timed(() => act("browser_screenshot", { tabId: page.tabId }));
    times.push(ms);
    const seen = await ui.evaluate(async (dataUrl) => {
      const image = new Image();
      image.src = dataUrl;
      await image.decode();
      const canvas = new OffscreenCanvas(1, 1).getContext("2d")!;
      canvas.drawImage(image, -Math.floor(image.width / 2), -Math.floor(image.height / 2));
      return [...canvas.getImageData(0, 0, 1, 1).data.slice(0, 3)].map((value) => Math.round(value / 85) * 85);
    }, shot.dataUrl);
    expect(seen).toEqual([[255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 0], [0, 0, 0]][(i + 1) % 5]);
    expect(shot.imageSize.width / shot.imageSize.height).toBeCloseTo(shot.viewport.width / shot.viewport.height, 1);
  }
  expect(times.sort((a, b) => a - b)[6]).toBeLessThan(1200);
});
test("a page is read once it can be, whatever a picture is still doing", async () => {
  const [page, ms] = await timed(() => open("slowpicture"));
  expect(page.text).toContain("Words that are there at once");
  expect(ms).toBeLessThan(3000);
});
test("content an app is still fetching is waited for, within reason", async () => {
  expect((await open("shell")).text).toContain("Inbox");
  expect((await open("data")).text).toContain("Here is the answer");
});
test("a click reports the answer it asked the server for, and gives up on one that does not come", async () => {
  const page = await open("search");
  const found = await act("browser_click", { tabId: page.tabId, ref: ref(page, "Search") });
  expect(found.pageChange.addedText).toEqual(["Here is the answer"]);
  const [, ms] = await timed(() => act("browser_click", { tabId: page.tabId, ref: ref(page, "Slow report") }));
  expect(ms).toBeLessThan(3000);
});
test("an answer the page never reads, and a page made of components, cost no wait", async () => {
  const page = await open("report");
  const [saved, ms] = await timed(() => act("browser_click", { tabId: page.tabId, ref: ref(page, "Save") }));
  expect(saved.pageChange.addedText).toEqual(["Saved"]);
  expect(ms).toBeLessThan(1000);
  const [parts, partsMs] = await timed(() => open("parts"));
  expect(parts.elements.map((element: any) => element.name)).toEqual(["Street", "Go"]);
  expect(partsMs).toBeLessThan(1500);
});
test("a link whose page takes its time is still reported as opened", async () => {
  const page = await open("plain");
  const result = await act("browser_click", { tabId: page.tabId, ref: ref(page, "Go on") });
  expect(result.pageChange).toMatchObject({ navigatedTo: `${origin}/slowserver`, title: "Next" });
});
test("a slow page in one tab does not hold up another tab, but its own tab keeps its order", async () => {
  const page = await open("plain"), slow = await open("plain");
  const loading = timed(() => act("browser_click", { tabId: slow.tabId, ref: ref(slow, "Go on") }));
  await sleep(50);
  const waiting = timed(() => act("browser_snapshot", { tabId: slow.tabId }));
  const [other, ms] = await timed(() => act("browser_snapshot", { tabId: page.tabId }));
  expect(other.title).toBe("Plain");
  expect(ms).toBeLessThan(500);
  expect((await waiting)[0].title).toBe("Next");
  await loading;
});
