import { test, expect, chromium, type BrowserContext, type Page } from '@playwright/test';
import http from 'node:http';
import path from 'node:path';

// Browser tools added for reliability: click hit-testing, browser_wait_for, browser_fill_form and WebMCP.
let context: BrowserContext, fixture: http.Server, ui: Page, target: Page;
let origin: string, tabId: number;

async function rawApi(route: string, method = 'GET', body?: unknown) {
  return ui.evaluate(async ({ route, method, body }) => chrome.runtime.sendMessage({ type: 'rove-api', path: route, method, body }), { route, method, body });
}
async function api(route: string, method = 'GET', body?: unknown): Promise<any> {
  const response = await rawApi(route, method, body);
  if (!response?.ok) throw new Error(response?.error || 'No extension runtime response');
  return response.data;
}
const action = (name: string, args: Record<string, unknown> = {}) => api('/api/browser', 'POST', { action: name, args: { tabId, ...args } });
const tryAction = (name: string, args: Record<string, unknown> = {}) => rawApi('/api/browser', 'POST', { action: name, args: { tabId, ...args } });
async function openFixture(route: string) {
  await target.goto(origin + route);
  const tabs = await api('/api/tabs');
  tabId = tabs.find((tab: any) => tab.url === origin + route).id;
}
const page = (title: string, body: string) => `<!doctype html><html><head><title>${title}</title><style>body{margin:0;padding:32px;font:18px system-ui}button,input,select{font:inherit;padding:8px;margin:4px}</style></head><body>${body}</body></html>`;
const refOf = (snapshot: any, name: string) => snapshot.elements.find((el: any) => el.name === name)?.ref;

test.beforeAll(async () => {
  fixture = http.createServer((req, res) => {
    res.setHeader('content-type', 'text/html; charset=utf-8');
    if (req.url === '/overlay') {
      res.end(page('Overlay', `<button id="target" onclick="this.textContent='Target clicked'">Covered target</button>
        <button disabled>Disabled action</button>
        <div id="cookie-banner" style="position:fixed;inset:0;background:rgba(0,0,0,.5);display:flex;align-items:end;justify-content:center">
          <div style="background:#fff;padding:20px;margin:20px">We use cookies <button onclick="document.getElementById('cookie-banner').remove()">Accept cookies</button></div>
        </div>`));
    } else if (req.url === '/partly') {
      res.end(page('Partly covered', `<button id="wide" style="width:600px;height:60px" onclick="this.textContent='Wide clicked'">Wide target</button>
        <div style="position:absolute;left:32px;top:28px;width:330px;height:80px;background:#c00"></div>`));
    } else if (req.url === '/form') {
      res.end(page('Form', `<form onsubmit="event.preventDefault()">
        <label>Full name <input id="name" value="Old name"></label>
        <label>Country <select id="country"><option value="">Choose</option><option value="in">India</option><option value="fr">France</option></select></label>
        <label><input id="news" type="checkbox"> Subscribe</label>
        <label>Start date <input id="start" type="date"></label>
        <label>Notes <textarea id="notes"></textarea></label>
        <label>Secret <input id="secret" type="password"></label>
      </form>`));
    } else if (req.url === '/wait') {
      res.end(page('Waiting', `<p id="status">Loading results…</p><script>setTimeout(()=>{document.getElementById('status').textContent='Results ready';history.pushState({}, '', '/wait?done=1')},1200)</script>`));
    } else if (req.url === '/webmcp') {
      res.end(page('WebMCP', `<form toolname="search_flights" tooldescription="Search flights between two cities" toolautosubmit onsubmit="event.preventDefault();document.getElementById('out').textContent='Searched '+this.from.value+' to '+this.to.value">
          <input name="from" toolparamdescription="Departure city" required>
          <input name="to" toolparamdescription="Arrival city" required>
          <button>Search</button>
        </form>
        <form toolname="contact" onsubmit="event.preventDefault();document.getElementById('out').textContent='Sent'"><textarea name="message"></textarea></form>
        <p id="out">Idle</p>
        <script>
          try {
            Object.defineProperty(document, 'modelContext', { configurable: true, value: {
              getTools: async () => [{ name: 'add', description: 'Add two numbers', inputSchema: { type: 'object', properties: { a: { type: 'number' }, b: { type: 'number' } } }, annotations: { readOnlyHint: true } }],
              executeTool: async (tool, input) => JSON.stringify({ sum: input.a + input.b }),
            } });
          } catch {}
        </script>`));
    } else res.end(page('Blank', '<p>Blank</p>'));
  });
  await new Promise<void>(resolve => fixture.listen(0, resolve));
  origin = `http://127.0.0.1:${(fixture.address() as { port: number }).port}`;
  const extension = path.resolve('extension');
  context = await chromium.launchPersistentContext('', {
    channel: 'chromium', headless: true, viewport: { width: 1280, height: 900 },
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
  });
  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
  ui = await context.newPage();
  await ui.goto(`chrome-extension://${new URL(worker.url()).host}/index.html?view=tab`);
  await expect.poll(async () => (await api('/api/health')).runtime).toBe('chrome-extension');
});
test.beforeEach(async () => { target = await context.newPage(); });
test.afterEach(async () => { await target?.close(); });
test.afterAll(async () => {
  await context?.close();
  await new Promise<void>(resolve => fixture?.close(() => resolve()));
});

test('a click on a covered element names the overlay instead of clicking it, and disabled elements are refused', async () => {
  await openFixture('/overlay');
  let snapshot = await action('browser_snapshot');
  const covered = await tryAction('browser_click', { ref: refOf(snapshot, 'Covered target') });
  expect(covered.ok).toBe(false);
  expect(covered.error).toMatch(/covered by <div#cookie-banner>/);
  await expect(target.locator('#target')).toHaveText('Covered target');
  await expect(target.locator('#cookie-banner')).toBeVisible();
  const disabled = await tryAction('browser_click', { ref: refOf(snapshot, 'Disabled action') });
  expect(disabled.ok).toBe(false);
  expect(disabled.error).toMatch(/disabled/i);
  const accepted = await action('browser_click', { ref: refOf(snapshot, 'Accept cookies') });
  await expect(target.locator('#cookie-banner')).toHaveCount(0);
  expect(accepted.pageChange.removedText.join(' ')).toContain('We use cookies');
  snapshot = await action('browser_snapshot');
  const clicked = await action('browser_click', { ref: refOf(snapshot, 'Covered target') });
  await expect(target.locator('#target')).toHaveText('Target clicked');
  expect(clicked.pageChange.addedText.join(' ')).toContain('Target clicked');
  expect(clicked.pageChange.removedText.join(' ')).toContain('Covered target');
  // A click that changes nothing says so, instead of looking like success.
  snapshot = await action('browser_snapshot');
  const again = await action('browser_click', { ref: refOf(snapshot, 'Target clicked') });
  expect(again.pageChange.note).toMatch(/No change/);
});

test('a partly covered element is clicked on its visible part', async () => {
  await openFixture('/partly');
  const snapshot = await action('browser_snapshot');
  await action('browser_click', { ref: refOf(snapshot, 'Wide target') });
  await expect(target.locator('#wide')).toHaveText('Wide clicked');
});

test('browser_fill_form fills text, select by label, checkbox, date and password fields in one call', async () => {
  await openFixture('/form');
  const snapshot = await action('browser_snapshot');
  const byId = (id: string) => snapshot.elements.find((el: any) => el.name?.startsWith(id))?.ref;
  const result = await action('browser_fill_form', { fields: [
    { ref: byId('Full name'), value: 'Abhi Test' },
    { ref: byId('Country'), value: 'France' },
    { ref: byId('Subscribe'), value: true },
    { ref: byId('Start date'), value: '2027-01-15' },
    { ref: byId('Notes'), value: 'Line one' },
    { ref: byId('Secret'), value: 'hunter2' },
    { ref: 'stale:1', value: 'x' },
  ] });
  expect(result.filled).toBe(6);
  expect(result.failed).toBe(1);
  expect(result.fields.at(-1).error).toMatch(/stale/i);
  expect(JSON.stringify(result)).not.toContain('hunter2');
  await expect(target.locator('#name')).toHaveValue('Abhi Test');
  await expect(target.locator('#country')).toHaveValue('fr');
  await expect(target.locator('#news')).toBeChecked();
  await expect(target.locator('#start')).toHaveValue('2027-01-15');
  await expect(target.locator('#notes')).toHaveValue('Line one');
  await expect(target.locator('#secret')).toHaveValue('hunter2');
  // Already checked: asking again leaves it checked instead of toggling it off.
  const again = await action('browser_fill_form', { fields: [{ ref: byId('Subscribe'), value: 'true' }] });
  expect(again.fields[0]).toMatchObject({ ok: true, checked: true });
  await expect(target.locator('#news')).toBeChecked();
});

test('browser_wait_for waits for text, its disappearance and the URL, and times out clearly', async () => {
  await openFixture('/wait');
  const ready = await action('browser_wait_for', { text: 'results READY', timeout: 5000 });
  expect(ready.matched).toBe(true);
  expect(ready.waited).toBeGreaterThan(100);
  expect((await action('browser_wait_for', { textGone: 'Loading results', url: 'done=1', timeout: 1000 })).matched).toBe(true);
  const timedOut = await tryAction('browser_wait_for', { text: 'Never shown', timeout: 400 });
  expect(timedOut.ok).toBe(false);
  expect(timedOut.error).toMatch(/Timed out after 400 ms waiting for text "Never shown" to appear/);
});

test('WebMCP tools are listed from document.modelContext and toolname forms, and can be called', async () => {
  await openFixture('/webmcp');
  const listed = await action('browser_webmcp_tools');
  expect(listed.tools.map((tool: any) => tool.name)).toEqual(['add', 'search_flights', 'contact']);
  const flights = listed.tools.find((tool: any) => tool.name === 'search_flights');
  expect(flights).toMatchObject({ source: 'form', autoSubmit: true, description: 'Search flights between two cities' });
  expect(flights.inputSchema).toMatchObject({ required: ['from', 'to'], properties: { from: { type: 'string', description: 'Departure city' } } });
  expect((await action('browser_webmcp_call', { name: 'add', input: { a: 2, b: 3 } })).result).toEqual({ sum: 5 });
  const searched = await action('browser_webmcp_call', { name: 'search_flights', input: { from: 'Delhi', to: 'Kochi' } });
  expect(searched.submitted).toBe(true);
  await expect(target.locator('#out')).toHaveText('Searched Delhi to Kochi');
  const contact = await action('browser_webmcp_call', { name: 'contact', input: { message: 'Hi' } });
  expect(contact.submitted).toBe(false);
  await expect(target.locator('#out')).toHaveText('Searched Delhi to Kochi');
  await expect(target.locator('textarea[name=message]')).toHaveValue('Hi');
  const missing = await tryAction('browser_webmcp_call', { name: 'search_flights', input: { from: 'Delhi' } });
  expect(missing.error).toMatch(/Missing required inputs for search_flights: to/);
  const unknown = await tryAction('browser_webmcp_call', { name: 'nope', input: {} });
  expect(unknown.error).toMatch(/no WebMCP tool named "nope"/);
});

test('a snapshot mentions WebMCP tools only on pages that offer them', async () => {
  await openFixture('/webmcp');
  expect((await action('browser_snapshot')).siteTools).toMatch(/2 form tools/);
  await openFixture('/form');
  expect((await action('browser_snapshot')).siteTools).toBeUndefined();
});
