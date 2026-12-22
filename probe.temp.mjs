import { createServer } from "node:http";
import { chromium } from "playwright";
const body = (n) => `<title>x</title><script>console.log("${n}")</script>` + (n === "inner" ? "<p>inner secret</p>" : "");
const server = createServer((q, r) => { setTimeout(() => { r.setHeader("content-type", "text/html"); r.setHeader("cache-control","no-store");
  r.end(q.url === "/" ? `<iframe src="http://localhost:${server.address().port}/inner"></iframe>` : body("inner")); }, 20); });
await new Promise((ok) => server.listen(0, ok));
const url = `http://127.0.0.1:${server.address().port}/`;
for (const wait of [false, true]) for (let round = 0; round < 3; round++) {
  const browser = await chromium.launch({ channel: "chromium", args: ["--site-per-process", "--remote-debugging-port=9333"] });
  const page = await browser.newPage();
  const list = await (await fetch("http://127.0.0.1:9333/json/list")).json();
  const ws = new WebSocket(list.find((t) => t.type === "page").webSocketDebuggerUrl);
  await new Promise((ok) => (ws.onopen = ok));
  let id = 0; const waiting = new Map(), seen = [], names = new Map([[undefined, "top"]]);
  const send = (method, params = {}, sessionId) => new Promise((ok) => { waiting.set(++id, ok); ws.send(JSON.stringify({ id, method, params, sessionId })); });
  const setup = async (s) => { await Promise.all([send("Network.enable", {}, s), send("Page.enable", {}, s), send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: wait, flatten: true, filter: [{ type: "iframe", exclude: false }] }, s)]); if (wait && s) await send("Runtime.runIfWaitingForDebugger", {}, s); };
  let inner;
  ws.onmessage = (e) => { const m = JSON.parse(e.data);
    if (m.id) return waiting.get(m.id)?.(m);
    const p = m.params, who = names.get(m.sessionId) ?? m.sessionId;
    if (m.method === "Target.attachedToTarget") { names.set(p.sessionId, `child${names.size}`); seen.push(`${who} attached ${names.get(p.sessionId)} ${p.targetInfo.url}`); void setup(p.sessionId).then(() => seen.push(`   ${names.get(p.sessionId)} set up`)); }
    if (m.method === "Target.detachedFromTarget") seen.push(`${who} detached ${names.get(p.sessionId)}`);
    if (m.method === "Network.requestWillBeSent" && p.request.url.includes("/inner")) inner = p.requestId;
    if (m.method.startsWith("Network.") && p.requestId === inner && inner) seen.push(`${who} ${m.method} frame=${p.frameId?.slice(0, 5)} loader=${p.loaderId === inner} len=${p.encodedDataLength ?? ""}`);
    if (m.method === "Page.frameNavigated") seen.push(`${who} frameNavigated ${p.frame.url}`); };
  await setup();
  for (const way of ["first", "reload"]) {
    seen.length = 0; await page.goto(url); await new Promise((ok) => setTimeout(ok, 600));
    console.log(`PROBE wait=${wait} round=${round} ${way}`); for (const line of seen) console.log("PROBE   " + line);
    for (const [s, name] of names) { const got = await send("Network.getResponseBody", { requestId: inner }, s); console.log(`PROBE   body from ${name}: ${JSON.stringify(got.result?.body ?? got.error).slice(0, 90)}`); }
  }
  ws.close(); await browser.close();
}
server.close();
