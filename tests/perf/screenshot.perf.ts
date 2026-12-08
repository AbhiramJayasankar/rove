// Screenshot timing and size on a page that changes all the time: DPR=1.5 (default) is a 150%
// display; BG=0 keeps the tab in front; EXT=<folder> measures another build. Back-to-back captures
// of a hidden tab whose page keeps changing take ~1 s each: Chrome gives such a tab about one new
// frame a second. With a real model between steps the captures are further apart than that.
//   npx playwright test -c playwright.perf.config.ts tests/perf/screenshot.perf.ts
import { test, chromium } from "@playwright/test";
import http from "node:http";
import path from "node:path";
import { DEFAULT_SETTINGS } from "../../shared/defaults";
test("screenshot timing", async () => {
  const server = http.createServer((_q, r) => { r.setHeader("content-type", "text/html"); r.end(`<body style="font:14px sans-serif;background:linear-gradient(#fff,#cde)"><p>${"The quick brown fox jumps over the lazy dog. ".repeat(400)}</p><b id=n style="position:fixed;top:0;left:0;font-size:40px">0</b><script>let n=0;setInterval(()=>{document.getElementById("n").textContent=++n},30)</script></body>`); });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(server.address() as any).port}`;
  const ext = path.resolve(process.env.EXT || "extension");
  const context = await chromium.launchPersistentContext("", { channel: "chromium", headless: true, viewport: { width: 1280, height: 900 }, args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`, `--force-device-scale-factor=${process.env.DPR || 1.5}`] });
  const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker");
  const ui = await context.newPage();
  await ui.goto(`chrome-extension://${new URL(worker.url()).host}/index.html`);
  const rpc = async (route: string, method = "GET", body?: unknown) => { const r = await ui.evaluate(({ route, method, body }) => chrome.runtime.sendMessage({ type: "rove-api", path: route, method, body }), { route, method, body }); if (!r.ok) throw new Error(r.error); return r.data; };
  await rpc("/api/settings", "PUT", { ...DEFAULT_SETTINGS, backgroundTabs: process.env.BG !== "0" });
  const opened = await rpc("/api/browser", "POST", { action: "browser_navigate", args: { url: origin, newTab: true } });
  const times: number[] = []; let last: any;
  for (let i = 0; i < 12; i++) { const t = Date.now(); last = await rpc("/api/browser", "POST", { action: "browser_screenshot", args: { tabId: opened.tabId } }); times.push(Date.now() - t); }
  console.log(JSON.stringify({ bg: process.env.BG !== "0", times: times.slice(2), imageSize: last.imageSize, kb: Math.round(last.dataUrl.length * 0.75 / 1024) }));
  await context.close(); server.close();
});
