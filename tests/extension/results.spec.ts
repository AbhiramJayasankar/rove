import { test, expect, chromium, type BrowserContext, type Page } from "@playwright/test";
import http from "node:http";
import path from "node:path";
import { DEFAULT_SETTINGS } from "../../shared/defaults";

let context: BrowserContext, ui: Page, server: http.Server, origin: string;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const pages: Record<string, string> = {
  "self-form": `<title>Sign in</title><h1>Sign in</h1><form method="POST" action="/self-form"><label>User <input name="user"></label><label>Password <input name="password" type="password"></label><button type="submit">Sign in</button></form>`,
  "searching-done": `<title>Flight search</title><h1>Search</h1><button onclick="out1.textContent='Searching…';setTimeout(()=>{out1.textContent='Found 42 flights'},1500)">Find flights</button><p id="out1">Idle</p>`,
  "searching-forever": `<title>Slow search</title><h1>Search</h1><button onclick="out1.textContent='Searching…'">Find flights</button><p id="out1">Idle</p>`,
  "menu-button": `<title>Menu</title><button id="toggle" aria-expanded="false" aria-controls="actions" onclick="const open=this.getAttribute('aria-expanded')!=='true';this.setAttribute('aria-expanded',String(open));actions.hidden=!open">Actions</button><div id="actions" role="menu" hidden><button role="menuitem" onclick="out.textContent='Renamed'">Rename</button><button role="menuitem" onclick="out.textContent='Duplicated'">Duplicate</button><button role="menuitem" onclick="out.textContent='Deleted'">Delete</button></div><p id="out">-</p>`,
  tabs: `<title>Tabs</title><div role="tablist"><button role="tab" id="t1" aria-selected="true" onclick="pick(this,'Overview panel')">Overview</button><button role="tab" id="t2" aria-selected="false" onclick="pick(this,'Billing panel')">Billing</button><button role="tab" id="t3" aria-selected="false" onclick="pick(this,'Usage panel')">Usage</button></div><div role="tabpanel" id="panel">Overview panel</div><script>function pick(el,text){for(const tab of document.querySelectorAll('[role=tab]'))tab.setAttribute('aria-selected',String(tab===el));panel.textContent=text;}</script>`,
  "bulk-rows": `<title>Rows</title><button onclick="for(const li of list.children){const b=document.createElement('button');b.textContent='Pin';li.append(b)}">Edit rows</button><ul id="list">${Array.from({ length: 20 }, (_, i) => `<li>Row ${i + 1}</li>`).join("")}</ul>`,
  calendar: `<title>Calendar</title><button onclick="cal.hidden=false">Open calendar</button><div id="cal" hidden>${Array.from({ length: 31 }, (_, i) => `<button>Day ${i + 1}</button>`).join("")}</div>`,
  shadow: `<title>Shadow</title><status-box></status-box><button onclick="document.querySelector('status-box').setText('Updated inside shadow')">Update shadow</button><script>customElements.define('status-box',class extends HTMLElement{constructor(){super();this.attachShadow({mode:'open'}).innerHTML='<p id=msg>Initial shadow text</p>'}setText(t){this.shadowRoot.getElementById('msg').textContent=t}})</script>`,
  scroll: `<title>Scroll</title><style>body{margin:0}p{height:120px;margin:0}</style>${Array.from({ length: 30 }, (_, i) => `<p>Paragraph ${i + 1}</p>`).join("")}<p id="bottom">Bottom marker</p>`,
  "scroll-endless": `<title>Endless list</title><style>body{margin:0}ul{margin:0;padding:0;list-style:none}li{height:48px;border-bottom:1px solid #ccc;display:flex;align-items:center;justify-content:space-between;padding:0 12px}</style><div id="clicks">Clicks: 0</div><ul id="list"></ul><script>
let total=0,clicks=0;
document.addEventListener('click',()=>{clicks++;document.getElementById('clicks').textContent='Clicks: '+clicks;},true);
function more(n){
  const list=document.getElementById('list');
  const end=Math.min(300,total+n);
  for(;total<end;total++){
    const i=total+1;
    const li=document.createElement('li');
    const text=i===247?'Item 247 copper falcon special':i%2===0?'Item '+i+' copper':'Item '+i+' falcon';
    li.innerHTML='<span>'+text+'</span><button>Inspect '+i+'</button>';
    list.append(li);
  }
}
more(25);
addEventListener('scroll',()=>{if(scrollY+innerHeight>=document.documentElement.scrollHeight-400)more(25);});
</script>`,
  "scroll-virtual": `<title>Virtual list</title><style>body{margin:0}#box{height:500px;overflow-y:auto;position:relative;border:1px solid #999}#spacer{height:8000px;position:relative}.row{position:absolute;left:0;right:0;height:40px;display:flex;align-items:center;justify-content:space-between;padding:0 12px;border-bottom:1px solid #eee;box-sizing:border-box}</style><div id="clicks">Clicks: 0</div><div id="box"><div id="spacer"></div></div><script>
let clicks=0;
document.addEventListener('click',()=>{clicks++;document.getElementById('clicks').textContent='Clicks: '+clicks;},true);
const H=40,N=200,POOL=15,spacer=document.getElementById('spacer'),box=document.getElementById('box');
const rows=Array.from({length:POOL},()=>{const el=document.createElement('div');el.className='row';el.setAttribute('role','listitem');el.innerHTML='<span></span><button></button>';spacer.append(el);return el;});
function paint(){
  const start=Math.max(0,Math.floor(box.scrollTop/H)-1);
  for(let k=0;k<POOL;k++){
    const idx=start+k,el=rows[k];
    if(idx>=N){el.style.display='none';continue;}
    el.style.display='flex';
    el.style.top=(idx*H)+'px';
    const n=idx+1;
    el.firstElementChild.textContent=n===158?'Virtual '+n+' amber lantern':'Virtual '+n+(n%2?' amber':' lantern');
    el.lastElementChild.textContent='Open '+n;
  }
}
box.addEventListener('scroll',paint);
paint();
</script>`,
  "scroll-table": `<title>Table</title><style>body{margin:0}tr{height:52px}td{padding:0 10px;border-bottom:1px solid #ddd}</style><div id="clicks">Clicks: 0</div><table><tbody>${Array.from({ length: 80 }, (_, i) => {
    const n = i + 1;
    const label = n === 67 ? `Order ${n} velvet anchor` : n % 2 ? `Order ${n} velvet` : `Order ${n} anchor`;
    return `<tr><td>${label}</td><td><button>Details ${n}</button></td></tr>`;
  }).join("")}</tbody></table><script>let clicks=0;document.addEventListener('click',()=>{clicks++;document.getElementById('clicks').textContent='Clicks: '+clicks;},true);</script>`,
  "scroll-none": `<title>Short list</title><style>body{margin:0}li{height:60px}</style><div id="clicks">Clicks: 0</div><ul>${Array.from({ length: 24 }, (_, i) => `<li>Entry ${i + 1} plain item</li>`).join("")}</ul><script>let clicks=0;document.addEventListener('click',()=>{clicks++;document.getElementById('clicks').textContent='Clicks: '+clicks;},true);</script>`,
  "scroll-many": `<title>Many matches</title><style>body{margin:0}li{height:40px}</style><div id="clicks">Clicks: 0</div><ul>${Array.from({ length: 12 }, (_, i) => {
    const n = i + 1;
    const text = n % 2 === 0 ? `Record ${n} ruby compass match` : `Record ${n} plain`;
    return `<li><span>${text}</span> <button>Pick ${n}</button></li>`;
  }).join("")}</ul><script>let clicks=0;document.addEventListener('click',()=>{clicks++;document.getElementById('clicks').textContent='Clicks: '+clicks;},true);</script>`,
  listbox: `<title>Listbox</title><style>[aria-selected=true]{background:#dbeafe}</style><div id="lb" role="listbox" tabindex="0"><div role="option" aria-selected="true">Alpha</div><div role="option" aria-selected="false">Bravo</div><div role="option" aria-selected="false">Charlie</div><div role="option" aria-selected="false">Delta</div><div role="option" aria-selected="false">Echo</div></div><p id="picked">Picked: none</p><p id="spaced">Space: no</p><script>
const opts=[...lb.querySelectorAll('[role=option]')];let at=0;
function show(){opts.forEach((o,i)=>o.setAttribute('aria-selected',String(i===at)));}
lb.addEventListener('keydown',e=>{
  if(e.key==='ArrowDown'){at=Math.min(opts.length-1,at+1);show();e.preventDefault();}
  else if(e.key==='ArrowUp'){at=Math.max(0,at-1);show();e.preventDefault();}
  else if(e.key==='Enter'){picked.textContent='Picked: '+opts[at].textContent;e.preventDefault();}
});
document.addEventListener('keydown',e=>{
  if(e.key===' '&&e.code==='Space')spaced.textContent='Space: yes';
});
</script>`,
  coords: `<title>Coords</title><style>body{margin:0}</style><button style="position:fixed;left:40px;top:40px;width:160px;height:50px" onclick="out.textContent='Saved draft'">Save draft</button><p id="out" style="margin-top:120px">-</p>`,
  "snapshot-query": `<title>Query</title>${Array.from({ length: 24 }, (_, i) => {
    const n = i + 1;
    if (n === 6) return `<p>Line ${n} holds amber beacon alpha</p>`;
    if (n === 17) return `<p>Line ${n} holds amber beacon omega</p>`;
    return `<p>Line ${n} ordinary filler sentence</p>`;
  }).join("")}`,
  "snapshot-long": `<title>Long</title><p>START_MARKER</p>${Array.from({ length: 260 }, (_, i) => `<p>Paragraph ${String(i + 1).padStart(3, "0")}: ${"Lorem ipsum dolor sit amet. ".repeat(3)}</p>`).join("")}<p>END_MARKER_FINAL</p>`,
  "disabled-submit": `<title>Disabled form</title><form onsubmit="event.preventDefault();out.textContent='SENT'"><label>Name <input name="n"></label><label>Email <input name="e"></label><button id="send" disabled>Submit</button></form><p id="out">Not sent</p>`,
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

async function timed<T>(job: () => Promise<T>): Promise<[T, number]> {
  const started = Date.now();
  return [await job(), Date.now() - started];
}

test.beforeAll(async () => {
  server = http.createServer(async (request, response) => {
    const url = new URL(request.url ?? "/", "http://x");
    if (request.method === "POST" && url.pathname === "/self-form") {
      request.resume();
      request.on("end", () => {
        response.setHeader("content-type", "text/html; charset=utf-8");
        response.end(`<!doctype html><body><title>Sign in</title><h1>Sign in</h1><p role="alert">Wrong password</p>${pages["self-form"]}`);
      });
      return;
    }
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

test("form posting to its own address with an error reports pageChange.navigatedTo", async () => {
  const page = await open("self-form");
  const result = await act("browser_click", { tabId: page.tabId, ref: ref(page, "Sign in") });
  expect(result.pageChange.navigatedTo).toBe(`${origin}/self-form`);
  expect(result.pageChange.addedText).toContain("Wrong password");
});

test("Searching… turning into a result after 1.5s returns it, and one that never ends returns stillWorking after ~3s", async () => {
  const donePage = await open("searching-done");
  const [doneResult, doneMs] = await timed(() => act("browser_click", { tabId: donePage.tabId, ref: ref(donePage, "Find flights") }));
  expect(doneResult.pageChange.addedText).toContain("Found 42 flights");
  expect(doneResult.pageChange.stillWorking).toBeUndefined();
  expect(doneMs).toBeGreaterThanOrEqual(1200);
  expect(doneMs).toBeLessThan(3500);

  const slowPage = await open("searching-forever");
  const [slowResult, slowMs] = await timed(() => act("browser_click", { tabId: slowPage.tabId, ref: ref(slowPage, "Find flights") }));
  expect(slowResult.pageChange.stillWorking).toBe("Searching…");
  expect(slowMs).toBeGreaterThanOrEqual(2700);
  expect(slowMs).toBeLessThan(5500);
});

test("menu button reports itself as expanded and its entries with working refs", async () => {
  const page = await open("menu-button");
  const opened = await act("browser_click", { tabId: page.tabId, ref: ref(page, "Actions") });
  const controls: string[] = opened.pageChange.newControls;
  expect(controls).toEqual(
    expect.arrayContaining([
      expect.stringMatching(/^\[[\w:]+\] button "Actions" expanded$/),
      expect.stringMatching(/^\[[\w:]+\] menuitem "Rename"$/),
      expect.stringMatching(/^\[[\w:]+\] menuitem "Duplicate"$/),
      expect.stringMatching(/^\[[\w:]+\] menuitem "Delete"$/),
    ]),
  );
  const renameLine = controls.find((line) => line.includes('menuitem "Rename"'))!;
  const renameRef = /^\[([\w:]+)\]/.exec(renameLine)![1];
  const clicked = await act("browser_click", { tabId: page.tabId, ref: renameRef });
  expect(clicked.pageChange.addedText).toContain("Renamed");
});

test("tab strip reports the newly selected tab", async () => {
  const page = await open("tabs");
  const switched = await act("browser_click", { tabId: page.tabId, ref: ref(page, "Billing") });
  expect(switched.pageChange.newControls).toEqual(
    expect.arrayContaining([expect.stringMatching(/^\[[\w:]+\] tab "Billing" selected$/)]),
  );
  expect(switched.pageChange.addedText).toContain("Billing panel");
});

test("20 rows gaining the same button collapses to one 'and 19 more like it' line", async () => {
  const page = await open("bulk-rows");
  const edited = await act("browser_click", { tabId: page.tabId, ref: ref(page, "Edit rows") });
  expect(edited.pageChange.newControls).toEqual([
    expect.stringMatching(/^\[[\w:]+\] button "Pin" and 19 more like it$/),
  ]);
});

test("calendar with 31 new day buttons lists all of them", async () => {
  const page = await open("calendar");
  const opened = await act("browser_click", { tabId: page.tabId, ref: ref(page, "Open calendar") });
  const controls: string[] = opened.pageChange.newControls;
  expect(controls).toHaveLength(31);
  for (let d = 1; d <= 31; d++) {
    expect(controls).toEqual(expect.arrayContaining([expect.stringMatching(new RegExp(`^\\[[\\w:]+\\] button "Day ${d}"$`))]));
  }
});

test("text changes inside a shadow root are seen in pageChange", async () => {
  const page = await open("shadow");
  const changed = await act("browser_click", { tabId: page.tabId, ref: ref(page, "Update shadow") });
  expect(changed.pageChange.addedText).toContain("Updated inside shadow");
  expect(changed.pageChange.removedText).toContain("Initial shadow text");
});

test("scrolling reports its position and when it reaches the end", async () => {
  const page = await open("scroll");
  const first = await act("browser_scroll", { tabId: page.tabId, x: 200, y: 200, deltaY: 600 });
  expect(first.scrolled).toBe(true);
  expect(first.at).toMatch(/^\d+ of \d+ px$/);
  expect(first.end).toBeUndefined();

  const [, , end] = /^(\d+) of (\d+) px$/.exec(first.at)!.map(Number);
  const toEnd = await act("browser_scroll", { tabId: page.tabId, x: 200, y: 200, deltaY: end + 2000 });
  expect(toEnd.scrolled).toBe(true);
  expect(toEnd.end).toBe(true);
  expect(toEnd.at).toBe(`${end} of ${end} px`);

  const pastEnd = await act("browser_scroll", { tabId: page.tabId, x: 200, y: 200, deltaY: 600 });
  expect(pastEnd.scrolled).toBe(false);
  expect(pastEnd.end).toBe(true);
  expect(pastEnd.note).toMatch(/Nothing moved/i);
});

test("scroll with until finds a row in an endless list of 300 and never clicks", async () => {
  const page = await open("scroll-endless");
  const found = await act("browser_scroll", { tabId: page.tabId, x: 200, y: 200, until: "copper falcon" });
  expect(found.found).toBe(true);
  expect(found.rows).toHaveLength(1);
  expect(found.rows[0].text).toContain("Item 247 copper falcon special");
  expect(found.rows[0].controls).toEqual(expect.arrayContaining([expect.stringMatching(/button "Inspect 247"/)]));
  expect((await act("browser_snapshot", { tabId: page.tabId })).text).toContain("Clicks: 0");
});

test("scroll with until finds a row in a virtualised list with reused rows and never clicks", async () => {
  const page = await open("scroll-virtual");
  const found = await act("browser_scroll", { tabId: page.tabId, x: 200, y: 200, until: "amber lantern" });
  expect(found.found).toBe(true);
  expect(found.rows).toHaveLength(1);
  expect(found.rows[0].text).toContain("Virtual 158 amber lantern");
  expect(found.rows[0].controls).toEqual(expect.arrayContaining([expect.stringMatching(/button "Open 158"/)]));
  expect((await act("browser_snapshot", { tabId: page.tabId })).text).toContain("Clicks: 0");
});

test("scroll with until finds a row in a table and never clicks", async () => {
  const page = await open("scroll-table");
  const found = await act("browser_scroll", { tabId: page.tabId, x: 200, y: 200, until: "velvet anchor" });
  expect(found.found).toBe(true);
  expect(found.rows).toHaveLength(1);
  expect(found.rows[0].text).toContain("Order 67 velvet anchor");
  expect(found.rows[0].controls).toEqual(expect.arrayContaining([expect.stringMatching(/button "Details 67"/)]));
  expect((await act("browser_snapshot", { tabId: page.tabId })).text).toContain("Clicks: 0");
});

test("scroll with until stops at the end when nothing matches and returns several rows when several match", async () => {
  const none = await open("scroll-none");
  const miss = await act("browser_scroll", { tabId: none.tabId, x: 200, y: 200, until: "nonexistent pair" });
  expect(miss.found).toBe(false);
  expect(miss.reachedEnd).toBe(true);
  expect(miss.at).toMatch(/^\d+ of \d+ px$/);
  expect((await act("browser_snapshot", { tabId: none.tabId })).text).toContain("Clicks: 0");

  const many = await open("scroll-many");
  const multi = await act("browser_scroll", { tabId: many.tabId, x: 200, y: 200, until: "ruby compass" });
  expect(multi.found).toBe(true);
  expect(multi.rows).toHaveLength(5);
  expect(multi.more).toContain("1 more rows");
  expect((await act("browser_snapshot", { tabId: many.tabId })).text).toContain("Clicks: 0");
});

test("key sequences 'ArrowDown*3 Enter' select in a listbox and a single space presses Space", async () => {
  const page = await open("listbox");
  const lb = page.elements.find((element: any) => element.role === "listbox");
  await act("browser_click", { tabId: page.tabId, ref: lb.ref });

  const chosen = await act("browser_press_key", { tabId: page.tabId, key: "ArrowDown*3 Enter" });
  expect(chosen.pageChange.addedText).toContain("Picked: Delta");

  const spaced = await act("browser_press_key", { tabId: page.tabId, key: " " });
  expect(spaced.pageChange.addedText).toContain("Space: yes");
});

test("clicking by coordinates reports what it hit", async () => {
  const page = await open("coords");
  const clicked = await act("browser_click", { tabId: page.tabId, x: 100, y: 65 });
  expect(clicked.hit).toBe('button "Save draft"');
  expect(clicked.pageChange.addedText).toContain("Saved draft");
});

test("snapshot query returns matching text lines with neighbours and counts, and empty text when none match", async () => {
  const page = await open("snapshot-query");
  const found = await act("browser_snapshot", { tabId: page.tabId, query: "amber beacon" });
  expect(found.textFound).toBe(2);
  expect(found.textShown).toBe(2);
  expect(found.text).toContain("Line 5 ordinary filler sentence");
  expect(found.text).toContain("Line 6 holds amber beacon alpha");
  expect(found.text).toContain("Line 7 ordinary filler sentence");
  expect(found.text).toContain("Line 16 ordinary filler sentence");
  expect(found.text).toContain("Line 17 holds amber beacon omega");
  expect(found.text).toContain("Line 18 ordinary filler sentence");
  expect(found.text).not.toContain("Line 1 ordinary filler sentence");

  const miss = await act("browser_snapshot", { tabId: page.tabId, query: "zzznomatchqqq" });
  expect(miss.textFound).toBe(0);
  expect(miss.textShown).toBe(0);
  expect(miss.text).toBe("");
});

test("textOffset -500 returns the end of a long page and an offset past the end returns the last part", async () => {
  const page = await open("snapshot-long");
  const tail = await act("browser_snapshot", { tabId: page.tabId, textOffset: -500 });
  expect(tail.textLength).toBeGreaterThan(10000);
  expect(tail.textOffset).toBe(tail.textLength - 500);
  expect(tail.text.length).toBe(500);
  expect(tail.hasMoreText).toBe(false);
  expect(tail.text).toContain("END_MARKER_FINAL");
  expect(tail.text).not.toContain("START_MARKER");

  const past = await act("browser_snapshot", { tabId: page.tabId, textOffset: tail.textLength + 5000 });
  expect(past.textOffset).toBe(tail.textLength - 6000);
  expect(past.text.length).toBe(6000);
  expect(past.hasMoreText).toBe(false);
  expect(past.text).toContain("END_MARKER_FINAL");
});

test("form whose submit button stays disabled returns submitted:false with filled fields", async () => {
  const page = await open("disabled-submit");
  const result = await act("browser_fill_form", {
    tabId: page.tabId,
    fields: [
      { ref: ref(page, "Name"), value: "Kiran" },
      { ref: ref(page, "Email"), value: "kiran@example.com" },
    ],
    submit: ref(page, "Submit"),
  });
  expect(result).toMatchObject({
    filled: 2,
    failed: 0,
    submitted: false,
    fields: [
      { ok: true, value: "Kiran" },
      { ok: true, value: "kiran@example.com" },
    ],
    error: expect.stringMatching(/disabled|not sent/i),
  });
  expect((await act("browser_snapshot", { tabId: page.tabId })).text).toContain("Not sent");
});
