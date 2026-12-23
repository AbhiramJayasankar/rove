import { test, expect, chromium, type BrowserContext, type CDPSession, type Page } from "@playwright/test";
import http from "node:http";
import path from "node:path";
import { DEFAULT_SETTINGS } from "../../shared/defaults";
import { FEATURE_NAMES, generatePage, type GeneratedPage } from "./fuzz/generator";

/**
 * Seeds marked test.fixme for confirmed product bugs found by fuzzing.
 * Each entry names the failure mode; minimal repros are listed in the report.
 */
const FIXME_SEEDS: Record<number, string> = {};

const ALL_SEEDS = process.env.ROVE_FUZZ_SEED
  ? process.env.ROVE_FUZZ_SEED.split(",").map((s) => Number(s.trim())).filter((n) => Number.isInteger(n) && n > 0)
  : Array.from({ length: 120 }, (_, i) => i + 1);

const PAGES = new Map<number, GeneratedPage>();
for (const seed of ALL_SEEDS) PAGES.set(seed, generatePage(seed));

const stats = {
  pages: 0,
  refClicks: 0,
  refHit: 0,
  refRefused: 0,
  nameClicks: 0,
  nameHit: 0,
  nameRefused: 0,
  failures: 0,
  startedAt: 0,
  featureHits: {} as Record<string, number>,
};

let context: BrowserContext;
let ui: Page;
let server: http.Server;
let origin: string;
let tabId: number;
let targetPage: Page;
let cdp: CDPSession;
const roveContexts = new Map<string, number>();

async function rpc(route: string, method = "GET", body?: unknown): Promise<any> {
  const result = await ui.evaluate(
    ({ route, method, body }) => chrome.runtime.sendMessage({ type: "rove-api", path: route, method, body }),
    { route, method, body },
  );
  if (!result.ok) throw new Error(result.error);
  return result.data;
}

const act = (action: string, args: Record<string, unknown>) => rpc("/api/browser", "POST", { action, args });

function makeSeedRng(seed: number) {
  let state = (seed * 1664525 + 1013904223) | 0;
  return () => {
    state = (state * 1664525 + 1013904223) | 0;
    return (state >>> 0) / 4294967296;
  };
}

/** Look up the data-hit-id of the DOM element behind a Rove snapshot ref (walking up for stand-in images). */
async function hitIdForRef(ref: string, frameId: string): Promise<string | null> {
  const contextId = roveContexts.get(frameId);
  if (contextId === undefined) return null;
  const expression = `(() => {
    const el = globalThis.__roveRefs?.get(${JSON.stringify(ref)});
    if (!el) return null;
    let cur = el;
    while (cur) {
      const id = cur.getAttribute?.('data-hit-id');
      if (id) return id;
      cur = cur.parentElement || cur.getRootNode?.().host || null;
    }
    return null;
  })()`;
  const { result, exceptionDetails } = await cdp.send("Runtime.evaluate", {
    expression,
    contextId,
    returnByValue: true,
  });
  if (exceptionDetails) return null;
  return (result?.value as string | null) ?? null;
}

/** Reset and read window.__hits on the top page (frames also push to window.top.__hits). */
async function resetHits() {
  await targetPage.evaluate(() => {
    (window as any).__hits = [];
  });
}

async function readHits(): Promise<string[]> {
  return targetPage.evaluate(() => [...((window as any).__hits || [])]);
}

function escapeNamedRef(role: string | null, name: string): string {
  const quoted = `"${name.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
  return role ? `${role} ${quoted}` : quoted;
}

function isSimpleName(name: string): boolean {
  return name.length > 0 && name.length <= 200 && !/[\r\n\u0000-\u001f]/.test(name);
}

/** Pick up to maxCount diverse controls, preferring interesting targets (iframe, recycled, shadow, disabled, below-fold, etc.). */
function pickDiverse<T extends { ref: string; role: string; name: string; disabled?: boolean; inViewport?: boolean; tag?: string; hitId: string }>(
  items: T[],
  maxCount: number,
  rand: () => number,
): T[] {
  if (items.length <= maxCount) return items;
  const buckets: T[][] = [
    items.filter((e) => e.hitId.startsWith("f")),      // iframe
    items.filter((e) => e.hitId.startsWith("r")),      // recycled row
    items.filter((e) => e.hitId.startsWith("sh")),     // shadow root
    items.filter((e) => e.hitId.startsWith("sc")),     // nested scroller
    items.filter((e) => e.hitId.startsWith("img")),    // image link
    items.filter((e) => e.hitId.startsWith("rtl")),    // rtl
    items.filter((e) => e.hitId.startsWith("bf")),     // below fold
    items.filter((e) => e.hitId.startsWith("lbl")),    // label variant
    items.filter((e) => e.disabled),                   // disabled
    items.filter((e) => !e.inViewport),                // off-viewport
  ];
  const chosen: T[] = [];
  const seen = new Set<string>();
  for (const bucket of buckets) {
    if (chosen.length >= maxCount) break;
    if (!bucket.length) continue;
    const item = bucket[Math.floor(rand() * bucket.length)];
    if (!seen.has(item.ref)) {
      seen.add(item.ref);
      chosen.push(item);
    }
  }
  const rest = items.filter((e) => !seen.has(e.ref));
  for (let i = rest.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [rest[i], rest[j]] = [rest[j], rest[i]];
  }
  for (const item of rest) {
    if (chosen.length >= maxCount) break;
    chosen.push(item);
  }
  return chosen;
}

test.beforeAll(async () => {
  stats.startedAt = Date.now();
  server = http.createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const seed = Number(url.searchParams.get("seed"));
    const pageData = PAGES.get(seed) ?? generatePage(seed);
    response.setHeader("content-type", "text/html; charset=utf-8");
    if (url.pathname === "/frame") {
      const fid = url.searchParams.get("fid") ?? "f1";
      response.end(pageData.frames[fid] ?? "<!doctype html><body>missing frame</body>");
      return;
    }
    response.end(pageData.html);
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

  // Create one persistent controllable background tab reused across all seeds.
  const firstSeed = ALL_SEEDS[0] ?? 1;
  const opened = await act("browser_navigate", { url: `${origin}/page?seed=${firstSeed}`, newTab: true });
  tabId = opened.tabId;
  const found = context.pages().find((p) => p.url().startsWith(origin));
  if (!found) throw new Error("Could not find target Playwright page for Rove tab.");
  targetPage = found;

  cdp = await context.newCDPSession(targetPage);
  cdp.on("Runtime.executionContextCreated", (evt) => {
    const ctx = evt.context;
    const frameId = ctx?.auxData?.frameId;
    if (frameId && ctx.name === "Rove automation") {
      roveContexts.set(frameId, ctx.id);
    }
  });
  cdp.on("Runtime.executionContextDestroyed", (evt) => {
    for (const [fid, cid] of roveContexts) {
      if (cid === evt.executionContextId) roveContexts.delete(fid);
    }
  });
  cdp.on("Runtime.executionContextsCleared", () => {
    roveContexts.clear();
  });
  await cdp.send("Runtime.enable");
});

test.afterAll(async () => {
  const elapsedSec = ((Date.now() - stats.startedAt) / 1000).toFixed(1);
  console.log(
    `FUZZ SUMMARY: pages=${stats.pages} refClicks=${stats.refClicks} (hit=${stats.refHit}, refused=${stats.refRefused}) ` +
      `nameClicks=${stats.nameClicks} (hit=${stats.nameHit}, refused=${stats.nameRefused}) ` +
      `failures=${stats.failures} elapsed=${elapsedSec}s`,
  );
  console.log("FUZZ FEATURES:", stats.featureHits);
  await context?.close();
  server?.closeAllConnections();
  await new Promise<void>((resolve) => server?.close(() => resolve()));
});

test.describe("fuzz reading and clicking", () => {
  for (const seed of ALL_SEEDS) {
    test(`seed ${seed}`, async () => {
      test.fixme(seed in FIXME_SEEDS, FIXME_SEEDS[seed] ?? "");
      test.setTimeout(30_000);

      const pageData = PAGES.get(seed)!;
      const rand = makeSeedRng(seed);
      stats.pages++;
      for (const feat of pageData.features) {
        stats.featureHits[feat] = (stats.featureHits[feat] ?? 0) + 1;
      }

      const problems: string[] = [];
      const fail = (msg: string) => {
        const line = `FAIL seed=${seed} (ROVE_FUZZ_SEED=${seed}) [${pageData.features.join(",")}]: ${msg}`;
        console.error(line);
        problems.push(line);
      };

      // Navigate (unless already on this seed from beforeAll? Still navigate cleanly on reuse).
      if (stats.pages > 1 || !targetPage.url().includes(`seed=${seed}`)) {
        await act("browser_navigate", { tabId, url: `${origin}/page?seed=${seed}` });
      }

      const topSnap = await act("browser_snapshot", { tabId, elementLimit: 200, textLimit: 0 });
      const topFrameId: string = topSnap.frameId;

      type Candidate = {
        ref: string;
        role: string;
        name: string;
        tag: string;
        disabled?: boolean;
        inViewport?: boolean;
        frameId?: string;
        hitId: string;
      };

      const topCandidates: Candidate[] = [];
      for (const el of topSnap.elements) {
        const hitId = await hitIdForRef(el.ref, topFrameId);
        if (!hitId || hitId.startsWith("overlay:")) continue;
        topCandidates.push({ ...el, hitId });
      }

      // Also snapshot one child same-origin frame when present.
      const childFrame = (topSnap.frames as any[])?.find((f) => f.parentId && f.url?.startsWith(`${origin}/frame`));
      const frameCandidates: Candidate[] = [];
      if (childFrame) {
        const fSnap = await act("browser_snapshot", { tabId, frameId: childFrame.id, elementLimit: 50, textLimit: 0 });
        for (const el of fSnap.elements) {
          const hitId = await hitIdForRef(el.ref, fSnap.frameId);
          if (!hitId) continue;
          frameCandidates.push({ ...el, frameId: fSnap.frameId, hitId });
        }
      }

      const allCandidates = [...topCandidates, ...frameCandidates];
      const refTargets = pickDiverse(allCandidates, 6, rand);

      // 1. Click up to 6 listed controls by ref. An earlier result can say that a control shows something else by
      // now: a model that has read it would not take it for the old one, so those are left out.
      const told = new Map<string, string>();
      for (const target of refTargets) {
        if (told.has(target.ref) && told.get(target.ref) !== target.name) continue;
        await resetHits();
        let error: string | undefined;
        try {
          const result = await act("browser_click", {
            tabId,
            ref: target.ref,
            ...(target.frameId ? { frameId: target.frameId } : {}),
          });
          for (const line of result.pageChange?.newControls ?? []) {
            const [, ref, name] = /^\[([\w:]+)\] \S+ ("(?:[^"\\]|\\.)*")/.exec(line) ?? [];
            if (ref) told.set(ref, JSON.parse(name));
          }
        } catch (err) {
          error = err instanceof Error ? err.message : String(err);
        }
        const hits = await readHits();
        stats.refClicks++;

        if (error !== undefined) {
          stats.refRefused++;
          if (hits.length > 0) {
            fail(`ref click ${target.ref} (${target.role} "${target.name}", hitId=${target.hitId}) threw "${error}" BUT hit ${JSON.stringify(hits)}`);
          }
        } else {
          stats.refHit++;
          if (hits.length !== 1 || hits[0] !== target.hitId) {
            fail(`ref click ${target.ref} (${target.role} "${target.name}", frameId=${target.frameId ?? "top"}) expected [${JSON.stringify(target.hitId)}], got ${JSON.stringify(hits)}`);
          }
        }
      }

      // 2. Click 2 controls by name (re-read snapshot isn't needed; match against topSnap.elements).
      // Reload clean page? No, clicks didn't navigate and didn't change names except recycled rows on scroll.
      // Check against the current live names from a quick match on topSnap.elements.
      const nameable = topCandidates.filter((c) => isSimpleName(c.name) && /^[a-z]{1,30}$/i.test(c.role));
      const byRoleName = new Map<string, Candidate[]>();
      const byNameOnly = new Map<string, Candidate[]>();
      for (const c of nameable) {
        const key = `${c.role.toLowerCase()}\0${c.name.toLowerCase()}`;
        byRoleName.set(key, [...(byRoleName.get(key) ?? []), c]);
        const nkey = c.name.toLowerCase();
        byNameOnly.set(nkey, [...(byNameOnly.get(nkey) ?? []), c]);
      }

      const nameTargets: { query: string; expectedIds: string[]; ambiguous: boolean; label: string }[] = [];
      // Prefer one duplicate (to verify ambiguity refusal) if present.
      const dupGroups = [...byRoleName.values()].filter((g) => g.length >= 2);
      if (dupGroups.length) {
        const g = dupGroups[Math.floor(rand() * dupGroups.length)];
        nameTargets.push({
          query: escapeNamedRef(g[0].role, g[0].name),
          expectedIds: g.map((c) => c.hitId),
          ambiguous: true,
          label: `dup ${g[0].role} "${g[0].name}" (${g.length} matches)`,
        });
      }
      // Prefer unique controls (skip recycled rows since scroll may have already renamed them during ref clicks).
      const uniqueGroups = [...byRoleName.values()].filter(
        (g) => g.length === 1 && !g[0].hitId.startsWith("r") && !g[0].disabled,
      );
      for (let i = uniqueGroups.length - 1; i > 0; i--) {
        const j = Math.floor(rand() * (i + 1));
        [uniqueGroups[i], uniqueGroups[j]] = [uniqueGroups[j], uniqueGroups[i]];
      }
      for (const g of uniqueGroups) {
        if (nameTargets.length >= 2) break;
        const c = g[0];
        // Also check substring collisions in topCandidates (refByName uses includes when no exact match, exact when length matches).
        const exactSameRole = topCandidates.filter(
          (other) => other.role.toLowerCase() === c.role.toLowerCase() && other.name.toLowerCase() === c.name.toLowerCase(),
        );
        const exactAnyRole = topCandidates.filter((other) => other.name.toLowerCase() === c.name.toLowerCase());
        const useBare = nameTargets.length === 1 && exactAnyRole.length === 1;
        const query = escapeNamedRef(useBare ? null : c.role, c.name);
        if (exactSameRole.length === 1) {
          nameTargets.push({
            query,
            expectedIds: [c.hitId],
            ambiguous: false,
            label: `${useBare ? "bare" : "role"} ${query} -> ${c.hitId}`,
          });
        }
      }

      for (const nt of nameTargets.slice(0, 2)) {
        await resetHits();
        let error: string | undefined;
        try {
          await act("browser_click", { tabId, ref: nt.query });
        } catch (err) {
          error = err instanceof Error ? err.message : String(err);
        }
        const hits = await readHits();
        stats.nameClicks++;

        if (error !== undefined) {
          stats.nameRefused++;
          if (hits.length > 0) {
            fail(`name click ${nt.label} threw "${error}" BUT hit ${JSON.stringify(hits)}`);
          }
        } else {
          stats.nameHit++;
          if (nt.ambiguous) {
            fail(`name click ${nt.label} was AMBIGUOUS but succeeded and hit ${JSON.stringify(hits)}`);
          } else if (hits.length !== 1 || hits[0] !== nt.expectedIds[0]) {
            fail(`name click ${nt.label} expected [${JSON.stringify(nt.expectedIds[0])}], got ${JSON.stringify(hits)}`);
          }
        }
      }

      if (problems.length) {
        stats.failures++;
        expect(problems, `seed ${seed} failed`).toEqual([]);
      }
    });
  }
});
