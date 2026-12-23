import { chromium, type Browser, type Page } from "@playwright/test";
import { build } from "esbuild";
import path from "node:path";

/** Both page readers as the source text Chrome would be sent: bundled and minified like the worker. */
export async function readers(): Promise<{ before: string; after: string }> {
  // browser.js registers Chrome listeners as it loads; here it only has to hand over one function.
  const stub: any = new Proxy(function () {}, { get: (_t, key) => (key === Symbol.toPrimitive ? () => "" : stub), apply: () => stub });
  const had = "chrome" in globalThis;
  if (!had) (globalThis as any).chrome = stub;
  const source = async (file: string) => {
    const { outputFiles } = await build({ entryPoints: [path.resolve(file)], bundle: true, write: false, format: "esm", platform: "browser", target: "chrome125", minify: true, define: { "globalThis.__ROVE_STORE__": "false" } });
    const module = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString("base64")}`);
    return String(module.snapshotInPage);
  };
  try {
    return { before: await source("tests/extension/reading/snapshot-2.15.0.js"), after: await source("extension-src/browser.js") };
  } finally {
    if (!had) delete (globalThis as any).chrome;
  }
}

export const DEFAULTS = { textOffset: 0, textLimit: 6000, elementOffset: 0, elementLimit: 60, query: "", viewportOnly: false };
export type Options = Partial<typeof DEFAULTS>;

/** One isolated world, as Rove gets one: it sees the page's DOM but keeps its refs to itself. */
export async function openWorld(page: Page, name: string, reader: string) {
  const cdp = await page.context().newCDPSession(page);
  const { frameTree } = await cdp.send("Page.getFrameTree");
  const { executionContextId } = await cdp.send("Page.createIsolatedWorld", { frameId: frameTree.frame.id, worldName: name });
  const evaluate = async (expression: string): Promise<any> => {
    const { result, exceptionDetails } = await cdp.send("Runtime.evaluate", { expression, contextId: executionContextId, returnByValue: true, awaitPromise: true });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description || exceptionDetails.text);
    return result.value;
  };
  let reads = 0;
  const call = (options: Options, prefix = "ab") => `(${reader})(${JSON.stringify(prefix)},${JSON.stringify({ ...DEFAULTS, ...options })})`;
  return {
    evaluate,
    read: (options: Options = {}, prefix?: string) => evaluate(call(options, prefix)),
    /** The read, and what the refs stand for afterwards: element, name and row as recorded and as read again now. */
    readAll: (options: Options = {}) => evaluate(`(()=>{const page=${call(options)};return {page,body:document.body.innerText,refs:[...__roveRefs].map(([ref,el])=>[ref,el.getAttribute("data-n"),__roveSeen.get(el),__roveNow(el)])};})()`),
    /** Milliseconds a read takes in the page. Rove sends a new text every time, and so does this: the first read of a document compiles it, later ones may use what the first left there. */
    time: (options: Options = {}): Promise<number> => evaluate(`(()=>{const start=performance.now();${call(options, `t${++reads}`)};return performance.now()-start;})()`),
  };
}
export const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

export const launch = (): Promise<Browser> => chromium.launch({ channel: "chromium", headless: true });
