/* Browser-only privileged controller. No endpoint keys, transport, or UI state. */
const attached = new Map();
const starterTabs = new Set();
let notifier = () => {};
function errorMessage(error) { return error instanceof Error ? error.message : String(error); }
function notice(event, data) {
  try { const result = notifier(event, data); if(result && typeof result.catch === 'function')result.catch(()=>{}); }
  catch { /* A consumer must not break Chrome event dispatch. */ }
}
function notifyBrowserEvent(message) { const {type, ...data}=message; notice('browser_notice',data); }
/** Register (event, data) notifications: tabs -> TabInfo[], browser_notice -> detail. */
export function setNotifier(callback) {
  notifier = typeof callback === 'function' ? callback : () => {};
}

const DEFAULT_OPTIONS = { backgroundTabs: true, groupTabs: true };
let readOptions = () => DEFAULT_OPTIONS;
/** The worker supplies a live view of the user's browser settings; nothing here caches them. */
export function configureBrowser(provider) {
  readOptions = typeof provider === 'function' ? provider : () => DEFAULT_OPTIONS;
}
const option = name => { try { return readOptions()?.[name] ?? DEFAULT_OPTIONS[name]; } catch { return DEFAULT_OPTIONS[name]; } };
const sleep = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
/** A tab Rove opens. In background mode it never takes over the user's view. */
async function createTab(url) {
  return chrome.tabs.create({ url, active: !option('backgroundTabs') });
}
/** Chrome's own empty tab: the New Tab page or a blank page. Nothing on it can be lost by navigating it. */
const BLANK_PAGES = new Set([
  'about:blank', 'chrome://newtab/', 'chrome://new-tab-page/', 'chrome://new-tab-page-third-party/',
  'chrome-search://local-ntp/local-ntp.html', 'edge://newtab/', 'brave://newtab/',
]);
export function isBlankPage(url) { return BLANK_PAGES.has(String(url || '')); }
/** New Tab mode started from an empty tab uses that tab instead of opening another one.
 * Chrome lets no debugger into its New Tab page, so the tab first goes to about:blank. */
async function reuseBlankTab(tabId) {
  let tab = await chrome.tabs.get(tabId).catch(() => null);
  if (!tab || tab.discarded || !isBlankPage(tab.pendingUrl || tab.url)) return null;
  starterTabs.add(tab.id);
  if ((tab.pendingUrl || tab.url) !== 'about:blank') {
    await chrome.tabs.update(tab.id, { url: 'about:blank' });
    await waitForLoad(tab.id);
    tab = await chrome.tabs.get(tab.id);
  }
  return tab.url === 'about:blank' ? tab : null;
}

/** Manual tool calls retain their debugger while a user-visible modal is open. */
export function hasPendingDialogs() {
  return [...attached.values()].some(state => !!state.dialog);
}

/** Startup-only recovery after Chrome forcibly terminates the MV3 worker.
 * Chrome retains extension-owned debugger clients beyond the worker's globals.
 * Detach resolves a client by BOTH target and calling extension ID; attempts
 * against DevTools/other extensions fail without closing those clients.
 * See Chromium debugger_api.cc: DebuggerDetachFunction -> InitClientHost ->
 * FindClientHost (client_host->extension_id() == extension()->id()).
 */
export async function recoverSessions() {
  const targets = await chrome.debugger.getTargets();
  let detached = 0;
  for(const target of targets) {
    if(!target.attached || target.type!=='page' || !Number.isInteger(target.tabId))continue;
    try { await chrome.debugger.detach({tabId:target.tabId});detached++; }
    catch { /* Not owned by this extension, restricted, or already closed. */ }
  }
  attached.clear();
  return {detached};
}

export async function listTabs() {
  return (await chrome.tabs.query({})).map(
    ({ id, url, title, active, windowId }) => ({
      id,
      url: url || "",
      title: title || "",
      active,
      windowId,
      controllable: canControl(url) || (starterTabs.has(id) && url === "about:blank"),
    }),
  );
}
function canControl(raw) {
  try {
    const url = new URL(raw);
    return (
      ["http:", "https:", "file:"].includes(url.protocol) &&
      !isOwnPage(raw) &&
      !(
        url.hostname === "chromewebstore.google.com" ||
        (url.hostname === "chrome.google.com" &&
          url.pathname.startsWith("/webstore"))
      )
    );
  } catch {
    return false;
  }
}
function isOwnPage(raw) {
  try { const url=new URL(raw);return url.protocol==='chrome-extension:' && url.hostname===chrome.runtime.id; }
  catch { return false; }
}
function canControlTab(tab) {
  return !!tab && (canControl(tab.url) || (starterTabs.has(tab.id) && tab.url === 'about:blank'));
}
async function ensureTab(tabId) {
  let tab;
  if (tabId !== undefined && tabId !== null)
    tab = await chrome.tabs.get(Number(tabId));
  if (!tab || !canControlTab(tab)) {
    if (tabId !== undefined && tabId !== null)
      throw new Error(
        "This tab is restricted. Rove cannot control its own app, Chrome internal pages, or the Chrome Web Store.",
      );
    const tabs = await chrome.tabs.query({});
    tab =
      tabs.find((t) => t.active && canControlTab(t)) ||
      tabs.find((t) => canControlTab(t));
  }
  if (!tab?.id || !canControlTab(tab))
    throw new Error(
      "No controllable tab. Open an ordinary website or use browser_navigate with newTab:true.",
    );
  return restoreIfDiscarded(tab);
}
/** A tab Chrome discarded to save memory has no renderer, so a debugger attached to it never answers.
 * Reloading restores it where it is; only the opt-out has to switch to it.
 */
async function restoreIfDiscarded(tab) {
  if (!tab.discarded) return tab;
  if (option('backgroundTabs')) await chrome.tabs.reload(tab.id);
  else await chrome.tabs.update(tab.id, { active: true });
  await waitForLoad(tab.id);
  return chrome.tabs.get(tab.id);
}
function target(tabId, sessionId) {
  return sessionId ? { tabId, sessionId } : { tabId };
}
function forgetSession(tabId, state, message = 'Browser session ended.') {
  if (!state || attached.get(tabId) !== state) return false;
  attached.delete(tabId);
  state.controller.abort(new Error(message));
  return true;
}
async function detachSession(tabId, state = attached.get(tabId)) {
  if (!forgetSession(tabId, state)) return;
  await chrome.debugger.detach({tabId}).catch(() => {});
}
function lostSession(tabId, state, reason) {
  if (forgetSession(tabId, state)) {
    notice('browser_notice', {event:'detached', tabId, reason});
  }
  return new Error('Chrome disconnected Rove from this tab. Check the page, then start the task again to reconnect. An action already sent may have completed; it was not replayed.');
}
function isMissingSession(error) {
  return /debugger is not attached|no tab with (?:given )?id|no target with (?:given )?id/i.test(errorMessage(error));
}
function isMissingChild(error) {
  return /session (?:with given id )?not found|no session|no target with (?:given )?id|target closed|session closed/i.test(errorMessage(error));
}
function forgetChild(state, sessionId) {
  state.sessions.delete(sessionId);
  for (const [key, value] of state.contexts)
    if (value.sessionId === sessionId) state.contexts.delete(key);
  state.epoch++;
}
// The largest screenshot worth sending. Anthropic shrinks anything with more than 1.15 megapixels
// or a side over 1,568 px before its model sees it, and OpenAI and Gemini scale large images down
// too; local models spend tokens in proportion to pixels. On a 150% display a viewport is 2.25 times
// the pixels, so capping here halves what every model request uploads and loses nothing a cloud
// model would have seen.
const MAX_IMAGE_PIXELS = 1150000, MAX_IMAGE_EDGE = 1568;
const imageScale = (width, height) =>
  Math.min(1, Math.sqrt(MAX_IMAGE_PIXELS / (width * height)), MAX_IMAGE_EDGE / Math.max(width, height));
/** Base64 to bytes; Chrome's native decoder where it has one (a per-character map took ~100 ms). */
function base64Bytes(base64) {
  if (Uint8Array.fromBase64) return Uint8Array.fromBase64(base64);
  const binary = atob(base64), bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}
// The last picture scaled down: an unchanged page gives the same capture, and is not scaled again.
let lastScaled;
/** A JPEG scaled down to the cap, or the same one when it fits. */
async function capJpeg(base64) {
  if (lastScaled?.input === base64) return lastScaled.output;
  const output = await scaleJpeg(base64);
  lastScaled = output.data === base64 ? undefined : { input: base64, output };
  return output;
}
async function scaleJpeg(base64) {
  const size = jpegDimensions(base64);
  const scale = imageScale(size.width, size.height);
  // A pixel or two over (rounding in Chrome's own scaling) is not worth another encode.
  if (scale > 0.98) return { data: base64, size };
  const width = Math.max(1, Math.floor(size.width * scale)), height = Math.max(1, Math.floor(size.height * scale));
  try {
    const bitmap = await createImageBitmap(new Blob([base64Bytes(base64)], { type: "image/jpeg" }), { resizeWidth: width, resizeHeight: height, resizeQuality: "high" });
    const canvas = new OffscreenCanvas(width, height);
    canvas.getContext("2d").drawImage(bitmap, 0, 0);
    bitmap.close();
    // Canvas quality 0.75 gives about the same file size as Chrome's own capture at 75 (measured).
    const out = new Uint8Array(await (await canvas.convertToBlob({ type: "image/jpeg", quality: 0.75 })).arrayBuffer());
    if (out.toBase64) return { data: out.toBase64(), size: { width, height } };
    let binary = "";
    for (let i = 0; i < out.length; i += 0x8000) binary += String.fromCharCode.apply(null, out.subarray(i, i + 0x8000));
    return { data: btoa(binary), size: { width, height } };
  } catch {
    // Better a large picture than none.
    return { data: base64, size };
  }
}
// JPEG SOF records contain the actual encoded dimensions. Page DPR can differ
// from this debugger session's screenshot scale under browser emulation.
function jpegDimensions(base64) {
  // The size record sits in the first few KB; decoding the whole picture to find it took ~5 ms.
  try { return jpegHeaderDimensions(atob(base64.slice(0, 87380))); } catch {}
  return jpegHeaderDimensions(atob(base64));
}
function jpegHeaderDimensions(bytes) {
  const byte = index => bytes.charCodeAt(index);
  if(byte(0)!==0xff || byte(1)!==0xd8)throw new Error('Chrome returned an invalid JPEG screenshot.');
  let offset=2;
  while(offset+3<bytes.length) {
    if(byte(offset)!==0xff)throw new Error('Chrome returned an invalid JPEG marker.');
    while(byte(offset)===0xff)offset++;
    const marker=byte(offset++);
    if(marker===0xd9 || marker===0xda)break;
    if(marker===0x01 || marker===0xd8 || marker>=0xd0 && marker<=0xd7)continue;
    const length=(byte(offset)<<8)|byte(offset+1);
    if(length<2 || offset+length>bytes.length)break;
    if(marker>=0xc0 && marker<=0xcf && ![0xc4,0xc8,0xcc].includes(marker)) {
      const height=(byte(offset+3)<<8)|byte(offset+4);
      const width=(byte(offset+5)<<8)|byte(offset+6);
      if(width>0 && height>0)return {width,height};
      break;
    }
    offset+=length;
  }
  throw new Error('Could not read the screenshot dimensions.');
}
async function cdp(tabId, method, params = {}, sessionId, {timeout: limit = 15000, soft = false} = {}) {
  const state = attached.get(tabId);
  if (!state) {
    const error = new Error(`Browser session ended before dispatch (${method}, tab ${tabId}). Start the task again to reconnect.`);
    console.error('[Rove browser session]', {method, tabId, knownTabs:[...attached.keys()], stack:error.stack});
    throw error;
  }
  // Root detach notifications have no client/session generation. A notification
  // for an old client can arrive after its replacement attached. Gate dispatch
  // on the extension-scoped ownership probe instead of deleting the new state.
  if (state.detachCheck) await state.detachCheck;
  state.controller.signal.throwIfAborted();
  if (attached.get(tabId) !== state)
    throw new Error('Browser session changed before dispatch. Start the task again to reconnect.');
  if (sessionId && !state.sessions.has(sessionId))
    throw new Error('This frame changed. Read the page again before interacting with it.');
  const canWaitForDialog =
    /^(Input\.|Runtime\.(evaluate|callFunctionOn)|Page\.(navigate|reload|getFrameTree|createIsolatedWorld|captureScreenshot)|DOM\.setFileInputFiles)/.test(
      method,
    );
  const dialogError = () =>
    new Error(
      `A JavaScript ${state.dialog?.type || "modal"} dialog is open: ${String(state.dialog?.message || "").slice(0, 400)}. Use browser_dialog to accept or dismiss it before continuing.`,
    );
  if (state?.dialog && canWaitForDialog) throw dialogError();
  const command = chrome.debugger.sendCommand(
    target(tabId, sessionId),
    method,
    params,
  );
  let interrupt, timeout;
  const deadline = new Promise((_, reject) => {
    timeout = setTimeout(() => {
      if (soft) {
        // The caller will retry: the session stays attached and this command is simply abandoned.
        const error = new Error(`Chrome did not answer ${method} within ${Math.round(limit / 1000)} seconds.`);
        error.softTimeout = true;
        reject(error);
        return;
      }
      // A suspended renderer must not hold the serial command queue forever.
      // Detach cancels outstanding CDP work; never replay the browser action.
      // Settle this command's precise error before cancelling other waiters.
      reject(new Error(
        `Chrome timed out during ${method}. The tab may be suspended or paused. Inspect it before retrying. The action was not replayed.`,
      ));
      if (sessionId) forgetChild(state, sessionId);
      else if (attached.get(tabId) === state) {
        lostSession(tabId, state, 'command_timeout');
        chrome.debugger.detach({ tabId }).catch(() => {});
      }
    }, limit);
  });
  let aborted;
  const cancelled = new Promise((_, reject) => {
    aborted = () => reject(state.controller.signal.reason);
    state.controller.signal.addEventListener('abort', aborted, {once:true});
  });
  const waits = [command, deadline, cancelled];
  if (state && canWaitForDialog)
    waits.push(
      new Promise((_, reject) => {
        interrupt = () => reject(dialogError());
        state.dialogWaiters.add(interrupt);
      }),
    );
  try {
    return await Promise.race(waits);
  } catch(error) {
    if (sessionId && isMissingChild(error)) {
      forgetChild(state, sessionId);
      throw new Error('This frame changed while Chrome was handling the request. Read the page again before interacting; the action was not replayed.');
    }
    if (isMissingSession(error)) throw lostSession(tabId, state, 'connection_lost');
    throw error;
  } finally {
    clearTimeout(timeout);
    state.controller.signal.removeEventListener('abort', aborted);
    if (interrupt) state.dialogWaiters.delete(interrupt);
  }
}
async function initializeSession(tabId, sessionId) {
  // Losing this error used to continue initialization after the timeout had
  // already disposed the client, masking the real failure as "session ended".
  await cdp(tabId, "Page.enable", {}, sessionId);
  await cdp(tabId, "Runtime.enable", {}, sessionId);
  // A hidden tab stops animating, throttles timers to about 1 Hz and reports
  // visibilityState "hidden". Focus emulation makes the page behave as if the
  // user were looking at it, so Rove can work without switching to the tab.
  if (!sessionId && option('backgroundTabs'))
    await cdp(tabId, "Emulation.setFocusEmulationEnabled", {enabled:true}).catch(() => {});
  await cdp(
    tabId,
    "Target.setAutoAttach",
    {
      autoAttach: true,
      waitForDebuggerOnStart: false,
      flatten: true,
      filter: [{ type: "iframe", exclude: false }],
    },
    sessionId,
  ).catch(() => {});
}
async function attach(tabId, verify = false, recover = false) {
  const cached = attached.get(tabId);
  if (cached) {
    // Probe in the browser process, not the renderer. A JavaScript modal must
    // neither block preflight nor hide a disconnected, cached dialog session.
    try {
      if (verify) await cdp(tabId, 'Target.getTargetInfo');
      return cached;
    } catch (error) {
      if (!recover || attached.has(tabId)) throw error;
      // Only a new task's preflight may reconnect here. No tool action was sent.
    }
  }
  const state = {
    sessions: new Map(),
    contexts: new Map(),
    epoch: Date.now(),
    dialog: null,
    dialogWaiters: new Set(),
    controller: new AbortController(),
  };
  try {
    await chrome.debugger.attach({ tabId }, "1.3");
  } catch (error) {
    // A worker may lose its globals while Chrome retains this extension's client.
    // sendCommand is scoped to our extension: probing cannot claim DevTools/another extension.
    try { await chrome.debugger.sendCommand({tabId}, 'Target.getTargetInfo'); }
    catch {
      if (/already attached|another debugger/i.test(errorMessage(error)))
        throw new Error('Another debugger is using this tab. Close its DevTools or stop the other browser controller, then retry.');
      throw error;
    }
    // Start a clean protocol session so frame/context subscriptions are rebuilt.
    await chrome.debugger.detach({tabId});
    await chrome.debugger.attach({tabId}, "1.3");
  }
  attached.set(tabId, state);
  try {
    await initializeSession(tabId);
  } catch (error) {
    await detachSession(tabId, state);
    throw error;
  }
  return state;
}
chrome.debugger.onEvent.addListener((source, method, params = {}) => {
  const state = attached.get(source.tabId);
  if (!state) return;
  if (method === "Page.javascriptDialogOpening") {
    // An answer given ahead of time (see browser_dialog): Chrome cancels dialogs in background tabs
    // almost at once, so Rove answers this one itself, the way the model already decided.
    const ahead = state.dialogAnswer;
    if (ahead && Date.now() < ahead.until && ahead.type === params.type) {
      state.dialogAnswer = null;
      chrome.debugger.sendCommand({ tabId: source.tabId }, "Page.handleJavaScriptDialog", { accept: ahead.accept, ...(ahead.promptText === undefined ? {} : { promptText: ahead.promptText }) }).catch(() => {});
      notifyBrowserEvent({ type: "browser_event", event: "dialog", tabId: source.tabId, dialogType: params.type, message: String(params.message || "").slice(0, 500), answeredAhead: ahead.accept });
      return;
    }
    state.dialog = params;
    for (const interrupt of [...state.dialogWaiters]) interrupt();
    notifyBrowserEvent({
      type: "browser_event",
      event: "dialog",
      tabId: source.tabId,
      dialogType: params.type,
      message: String(params.message || "").slice(0, 500),
    });
  } else if (method === "Page.javascriptDialogClosed") {
    // Closed while still open to Rove: Chrome itself dismissed it (a background tab), not the model.
    if (state.dialog && !state.answeringDialog) state.dismissedDialog = { type: state.dialog.type, message: String(state.dialog.message || "").slice(0, 400), at: Date.now() };
    state.dialog = null;
    notice('browser_notice', {event: 'dialog_closed', tabId: source.tabId});
  } else if (method === "Target.attachedToTarget") {
    state.sessions.set(params.sessionId, {
      frameId: params.targetInfo.targetId,
      parentSessionId: source.sessionId,
    });
    initializeSession(source.tabId, params.sessionId).catch((error) => {
      if (attached.get(source.tabId) !== state || !state.sessions.has(params.sessionId)) return;
      notice("browser_notice", {event:"error",tabId:source.tabId,message:errorMessage(error)});
    });
  } else if (method === "Target.detachedFromTarget") {
    forgetChild(state, params.sessionId);
  } else if (method === "Runtime.executionContextCreated") {
    const context = params.context;
    if (context.auxData?.frameId && context.auxData?.isDefault)
      state.contexts.set(context.auxData.frameId, {
        contextId: context.id,
        sessionId: source.sessionId,
      });
  } else if (method === "Runtime.executionContextDestroyed") {
    for (const [key, value] of state.contexts)
      if (
        value.contextId === params.executionContextId &&
        value.sessionId === source.sessionId
      )
        state.contexts.delete(key);
  } else if (method === "Runtime.executionContextsCleared") {
    for (const [key, value] of state.contexts)
      if (value.sessionId === source.sessionId) state.contexts.delete(key);
    state.epoch++; // Old element references are never reused across a document change.
  }
});
chrome.debugger.onDetach.addListener((source, reason) => {
  const state = attached.get(source.tabId);
  if (!state || state.detachCheck) return;
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('Debugger ownership check timed out.')), 3000);
  });
  state.detachCheck = Promise.race([
    chrome.debugger.sendCommand({tabId:source.tabId}, 'Target.getTargetInfo'),
    timeout,
  ]).then(
    () => {}, // A replacement client is healthy; this detach event was stale.
    () => { lostSession(source.tabId, state, reason); },
  ).finally(() => {
    clearTimeout(timer);
    state.detachCheck = undefined;
  });
});
async function framesFor(tabId) {
  const state = await attach(tabId),
    frames = [];
  const sessions = [undefined, ...state.sessions.keys()];
  for (const sessionId of sessions) {
    try {
      const result = await cdp(tabId, "Page.getFrameTree", {}, sessionId);
      if (sessionId && state.sessions.has(sessionId))
        state.sessions.get(sessionId).frameId = result.frameTree.frame.id;
      const walk = (node, parentId) => {
        const frame = node.frame;
        const existing = frames.find((f) => f.id === frame.id);
        if (!existing || sessionId) {
          const value = {
            id: frame.id,
            url: frame.url,
            name: frame.name || "",
            parentId: frame.parentId || parentId,
            sessionId,
          };
          if (existing) Object.assign(existing, value);
          else frames.push(value);
        }
        for (const child of node.childFrames || []) walk(child, frame.id);
      };
      walk(result.frameTree);
    } catch {}
  }
  return frames;
}
async function frameContext(tabId, frameId, mainWorld = false) {
  const frames = await framesFor(tabId);
  const frame = frameId
    ? frames.find((f) => f.id === frameId)
    : frames.find((f) => !f.parentId);
  if (!frame) throw new Error("Frame no longer exists. Take a fresh snapshot.");
  if (isOwnPage(frame.url))
    throw new Error(
      "Rove cannot inspect or control its own app, including an embedded frame.",
    );
  const state = attached.get(tabId);
  if (mainWorld) {
    const context = state.contexts.get(frame.id);
    if (context) return { ...frame, ...context };
    throw new Error(
      "Frame execution context is not ready. Retry after a fresh snapshot.",
    );
  }
  const result = await cdp(
    tabId,
    "Page.createIsolatedWorld",
    {
      frameId: frame.id,
      worldName: "Rove automation",
      grantUniveralAccess: false,
    },
    frame.sessionId,
  );
  return { ...frame, contextId: result.executionContextId };
}
/** A page exception's message without its stack frames ("    at <anonymous>:1:121"), which mean nothing to the user or the model. */
function withoutStack(description) {
  if (typeof description !== "string") return description;
  return description.split("\n").filter((line) => !/^\s+at\s/.test(line)).join("\n").replace(/^Error: /, "");
}
async function evaluate(tabId, frame, expression, returnByValue = true) {
  const result = await cdp(
    tabId,
    "Runtime.evaluate",
    {
      expression,
      contextId: frame.contextId,
      returnByValue,
      awaitPromise: true,
      userGesture: true,
    },
    frame.sessionId,
  );
  if (result.exceptionDetails)
    throw new Error(
      withoutStack(result.exceptionDetails.exception?.description) ||
        result.exceptionDetails.text ||
        "Page JavaScript failed",
    );
  if (result.result.subtype === "error")
    throw new Error(withoutStack(result.result.description));
  return returnByValue ? result.result.value : result.result;
}
// Lists that recycle their rows put another item in the same element. A ref from the newest snapshot is
// used as it is; an older one only while the element still shows what the model was told it was.
const RECYCLED = "const was=globalThis.__roveSeen?.get(el);if(was&&was.turn!==globalThis.__roveTurn){const now=globalThis.__roveNow(el);if(now.name!==was.name||now.row!==was.row)throw new Error('Element reference is stale: it now shows '+JSON.stringify((now.name||now.row).slice(0,80))+', not what it showed when you read it. Take a fresh snapshot.');}";
async function elementOperation(tabId, frameId, ref, body, extra = {}) {
  const frame = await frameContext(tabId, frameId);
  const expression = `(async()=>{const ref=${JSON.stringify(ref)},args=${JSON.stringify(extra)};const el=globalThis.__roveRefs?.get(ref);if(!el||!el.isConnected)throw new Error('Element reference is stale or belongs to another frame. Take a fresh snapshot.');${RECYCLED}${body}})()`;
  return { frame, result: await evaluate(tabId, frame, expression) };
}
export function snapshotInPage(prefix, options) {
  // Every read sends this whole function again, and getting it ready takes longer than running it on a small page.
  // The first one a document gets stays there; the next reads only check that it is the same and use it.
  const ready = globalThis.__roveReader;
  if (ready !== snapshotInPage) {
    if (ready?.toString() === snapshotInPage.toString()) return ready(prefix, options);
    globalThis.__roveReader = snapshotInPage;
  }
  // A ref belongs to its element for as long as the element stays in this document, so a second
  // snapshot (a query, the next page of elements) leaves the refs already handed out working.
  // The prefix is new for every document: a ref from an earlier page can never match here.
  const refs = (globalThis.__roveRefs ??= new Map());
  const known = (globalThis.__roveKnown ??= new WeakMap());
  globalThis.__rovePrefix ??= prefix;
  globalThis.__roveCount ??= 0;
  for (const [ref, el] of refs) if (!el.isConnected) refs.delete(ref);
  // What each ref showed when it was last listed, and in which snapshot. See elementOperation.
  const shown = (globalThis.__roveSeen ??= new WeakMap());
  const turn = (globalThis.__roveTurn = (globalThis.__roveTurn ?? 0) + 1);
  const rowOf = (el) => el.closest("li,tr,[role=row],[role=listitem],[role=option]");
  const rowText = (box) => (box?.innerText || "").replace(/\s+/g, " ").trim().slice(0, 300);
  const rows = new Map(); // Many controls share a row; its text is read once a snapshot.
  // Asking the window its size is a layout check every time, so once is enough.
  const width = innerWidth, height = innerHeight;
  const inView = (r) => r.top < height && r.bottom > 0 && r.left < width && r.right > 0; // Most of a long page is below.
  // Has a box, is not hidden, and is not inside a closed <details> or other skipped content.
  const plainly = { visibilityProperty: true, opacityProperty: true }, somehow = { visibilityProperty: true };

  const EDITABLE = "[contenteditable=true],[contenteditable=''],[contenteditable=plaintext-only]";
  const WIDGET = "[role=listbox],[role=menu],[role=menubar],[role=tree],[role=grid],[role=treegrid],[role=tablist],[role=radiogroup],[role=application]";

  // Names, put together the way Chrome does for its accessibility tree. The first source that says anything
  // wins; all of it is the page's text. docs/browser-tools.md says where a model is better served otherwise.
  const clean = (text) => (text ? text.replace(/\s+/g, " ").trim() : "");
  const attribute = (el, key) => clean(el.getAttribute(key));
  const attributes = (el, ...keys) => { for (const key of keys) { const said = attribute(el, key); if (said) return said; } return ""; };
  // Whatever innerText would leave out of a name or put into it wrongly.
  const SPEAKS = "title,[alt]:not([alt='']),img[title],canvas[title],[aria-label],[aria-labelledby],[aria-owns],[aria-hidden=true]:not(svg,:empty),input,select,textarea,slot,[role=menu],[role=listbox],[role=slider],[role=spinbutton]";
  const touches = (node, edge) => !!node && (node.nodeType === 1 || (node.nodeType === 3 && edge.test(node.data)));
  const intricate = (el) => {
    if (el.shadowRoot || el.localName === "slot" || el.hasAttribute("aria-owns")) return true;
    if (!el.firstElementChild) return false;
    if (el.querySelector(SPEAKS)) return true;
    let looks = 0;
    for (const part of el.getElementsByTagName("*")) {
      if (part.shadowRoot) return true;
      if (++looks > 12 || part instanceof SVGElement) continue;
      // innerText glues inline blocks together: "Inbox" and "12" would be "Inbox12".
      if ((touches(part.previousSibling, /\S$/) || touches(part.nextSibling, /^\S/)) && getComputedStyle(part).display.startsWith("inline-")) return true;
    }
    return false;
  };
  const cased = (text, how) => (how === "uppercase" ? text.toUpperCase() : how === "lowercase" ? text.toLowerCase() : how === "capitalize" ? text.replace(/(^|\s)(\S)/g, (_, gap, letter) => gap + letter.toUpperCase()) : text);
  // A character of a word: not a sign, an arrow, an emoji or a letter of an icon font. A name is asked for every
  // control, and setting up an expression that knows these takes longer than all the names of a small page.
  const isLetter = (text, at) => {
    const code = text.charCodeAt(at); // Not a number outside of the text, and then nothing below holds.
    return (code > 96 && code < 123) || (code > 64 && code < 91) || (code > 47 && code < 58) || (code > 191 && code !== 215 && code !== 247 && !(code > 8191 && code < 11264) && !(code > 12287 && code < 12352) && !(code > 55295 && code < 63744) && code !== 65039 && code !== 65279);
  };
  const hasWord = (text) => { for (let i = 0, letters = 0; i < text.length; i++) if (isLetter(text, i) && ++letters === 2) return true; return false; };
  // Words a style sheet adds. Icon fonts, bullets and arrows are not words.
  const styled = (el, which) => {
    const { content } = getComputedStyle(el, which);
    if (content === "none" || content === "normal" || !content) return "";
    const said = (content.split(/" \/ (?=")/)[1] ?? content).match(/"(?:[^"\\]|\\.)*"/g)?.map((part) => part.slice(1, -1).replace(/\\(.)/g, "$1")).join("") ?? "";
    return hasWord(said) ? said : "";
  };
  const PICTURE = /\u0001([^\u0002]*)\u0002/g; // Marks what a picture says, to say it once.
  const once = (text) => {
    if (!text.includes("\u0001")) return clean(text);
    let heard = clean(text.replace(PICTURE, " ")).toLowerCase();
    return clean(text.replace(PICTURE, (_, said) => (heard.includes(clean(said).toLowerCase()) ? " " : ((heard += ` ${clean(said).toLowerCase()}`), ` ${said} `))));
  };
  // What is in an element. "all": it is hidden and only there to name something, so all of it counts. "but": the
  // field a label is around does not name itself. A name is short: "budget" ends the walk through a huge card.
  let budget = 0;
  const content = (el, all, but) => {
    if (--budget < 0) return "";
    if (!but && !intricate(el)) {
      const text = all ? el.textContent : (el.innerText ?? el.textContent); // None in an SVG.
      // Parts of a page with content-visibility: auto have no innerText while they are out of view.
      if (text || !hasWord(el.textContent)) return text;
    }
    const css = getComputedStyle(el), shows = all || css.visibility === "visible";
    let out = "";
    const slotted = el.localName === "slot" ? el.assignedNodes({ flatten: true }) : [];
    for (const node of slotted.length ? slotted : (el.shadowRoot ?? el).childNodes) {
      if (--budget < 0) break;
      if (node.nodeType === 3 && shows) out += cased(node.data, css.textTransform);
      if (node.nodeType !== 1 || node === but || /^(style|script|template|noscript)$/.test(node.localName) || (!all && node.getAttribute("aria-hidden") === "true")) continue;
      const { display } = getComputedStyle(node);
      if (display === "none" && !all) continue;
      const said = part(node, all, but);
      out += /^(inline|contents)$/.test(display) && node.localName !== "br" ? said : ` ${said} `;
    }
    for (const id of (el.getAttribute("aria-owns") || "").split(/\s+/)) { const owned = byId(el, id); if (owned) out += ` ${part(owned, all, but)} `; }
    return out;
  };
  const byId = (el, id, root = el.getRootNode()) => (id ? root.getElementById?.(id) : null); // Chrome looks no further than the shadow root.
  const idsText = (el, key) => clean((el.getAttribute(key) || "").split(/\s+/).map((id) => byId(el, id)?.textContent || "").join(" "));
  // What one element inside another adds to its name: a field its value, a picture its words.
  const part = (el, all, but) => {
    const tag = el.localName, role = el.getAttribute("role");
    if (tag === "input" && !/^(checkbox|radio|button|submit|reset|image)$/.test(el.type)) return /^(password|hidden|file)$/.test(el.type) ? "" : ` ${el.value} `;
    if (tag === "textarea") return ` ${el.value} `;
    if (role === "menu") return "";
    if (tag === "select") return ` ${[...el.selectedOptions].map((option) => option.label).join(" ")} `;
    if (role === "slider" || role === "spinbutton") return ` ${attributes(el, "aria-valuetext", "aria-valuenow")} `;
    if (role === "listbox") return ` ${[...el.querySelectorAll("[aria-selected=true]")].map((option) => content(option, all)).join(" ")} `;
    if (/^(combobox|textbox|searchbox)$/.test(role)) return ` ${content(el, all)} `;
    const label = tag === "slot" ? "" : idsText(el, "aria-labelledby") || attribute(el, "aria-label");
    if (label) return tag === "svg" || role === "img" ? `\u0001${label}\u0002` : ` ${label} `;
    if (tag === "img" || tag === "canvas") return `\u0001${attribute(el, tag === "img" && el.hasAttribute("alt") ? "alt" : "title")}\u0002`;
    if (tag === "svg") return `\u0001${clean(el.querySelector("title")?.textContent)}\u0002 ${el.innerHTML.includes("<text") ? el.textContent.replace(el.querySelector("title")?.textContent ?? "", "") : ""}`;
    if (tag === "input") return el.type in PRESSED ? ` ${attribute(el, "alt") || el.value || PRESSED[el.type]} ` : "";
    return content(el, all, but);
  };
  const heard = (el, all, but) => { budget = 300; return content(el, all, but); };
  const said = (el, all, but) => once(heard(el, all, but));
  const referenced = (el, key, root) =>
    !el.hasAttribute(key) ? "" : clean(el.getAttribute(key).split(/\s+/).map((id) => {
      const from = byId(el, id, root);
      if (!from) return "";
      if (/^(input|select|textarea|img)$/.test(from.localName)) return attribute(from, "aria-label") || (from.labels?.length && labelText(from)) || once(part(from));
      return attribute(from, "aria-label") || said(from, !from.checkVisibility(somehow) || !!from.closest("[aria-hidden=true]"));
    }).join(" "));
  // Every label that shows. One that wraps its field also holds the field, which is not part of its own name.
  const labelText = (el, hidden = false) => clean([...(el.labels ?? [])].filter((label) => hidden || label.checkVisibility(somehow) || getComputedStyle(label).display === "contents").map((label) => idsText(label, "aria-labelledby") || attribute(label, "aria-label") || said(label, hidden, label.contains(el) ? el : null) || (hidden ? "" : pictureName(label, true))).join(" "));
  const PRESSED = { submit: "Submit", reset: "Reset", button: "", image: "Submit" };
  const TOOLTIPS = ["data-tooltip", "data-tip", "data-title", "data-original-title", "data-bs-original-title", "data-tooltip-content", "data-tippy-content"];
  const tooltip = (el) => {
    for (const key of TOOLTIPS) if (el.hasAttribute(key)) return attribute(el, key);
    return "";
  };
  // Nothing to read in it: a tooltip on it or in it, or what is hidden from screen readers but there to see.
  const pictureName = (el, label) => {
    const own = tooltip(el);
    if (own) return own;
    for (const root of [el, el.shadowRoot])
      for (const part of root?.querySelectorAll(`svg title,[alt],[aria-label],[title],${TOOLTIPS.map((key) => `[${key}]`)}`) ?? []) {
        const inner = part.closest(CONTROLS); // What another control in it says is that one's name.
        if (inner && inner !== el && root.contains(inner)) continue;
        const said = part.localName === "title" ? clean(part.textContent) : attributes(part, "aria-label", "alt", "title") || tooltip(part);
        if (said) return said;
      }
    for (const part of [el, ...el.children].slice(0, 4)) { const said = clean(styled(part, "::before") || styled(part, "::after")); if (said) return said; }
    return clean(el.shadowRoot ? shadowText(el.shadowRoot) : el instanceof SVGElement ? el.textContent : el.innerText) || (label ? "" : referenced(el, "aria-describedby"));
  };
  // These hold a value or other controls. What is in them is not their name.
  const HOLDS = `${EDITABLE},${WIDGET},select,textarea,[role=textbox],[role=searchbox],[role=combobox],[role=slider],[role=spinbutton]`;
  // The words in it. A title comes in where they say nothing ("x", "»") or where it has them all and more.
  const spokenName = (el) => {
    const all = heard(el), title = attribute(el, "title"), words = once(all);
    if (!hasWord(words) || (all.includes("\u0001") && !clean(all.replace(PICTURE, " ")))) return title || tooltip(el) || words || pictureName(el);
    if (title.length <= words.length) return words;
    const start = words.replace(/(…|\.\.\.)$/, "").trim(), from = title.toLowerCase().indexOf(start.toLowerCase());
    const whole = from >= 0 && !isLetter(title, from - 1) && (start !== words || !isLetter(title, from + start.length)); // Not the "edit" in "Credits".
    return whole ? title : words;
  };
  const name = (el) =>
    (
      referenced(el, "aria-labelledby") || referenced(el, "aria-labeledby") || // The second is a common slip that Chrome accepts.
      attribute(el, "aria-label") ||
      (el.labels?.length ? labelText(el) : "") ||
      (el.localName === "input"
        ? (el.type in PRESSED && ((el.type === "image" && attribute(el, "alt")) || clean(el.value) || attribute(el, "title") || PRESSED[el.type])) || attributes(el, "title", "placeholder", "aria-placeholder") || tooltip(el)
        : el.localName === "area" ? attributes(el, "alt", "title")
        : el.matches(HOLDS) ? attributes(el, "title", "placeholder", "aria-placeholder", "data-placeholder") || tooltip(el)
        : spokenName(el)) ||
      referenced(el, "aria-describedby") ||
      referenced(el, "aria-labelledby", document) || // Out of a component: a slip too, but the page shows those words.
      (el.labels?.length ? labelText(el, true) : "") ||
      attribute(el, "name")
    ).slice(0, 240);
  const names = new Map(), nameOf = (el) => { let is = names.get(el); if (is === undefined) names.set(el, (is = name(el))); return is; };
  globalThis.__roveNow = (el) => ({ name: name(el), row: rowText(rowOf(el)) });

  // Most of a page is not a control, and boxes and styles are the slow part, so every element is first
  // asked only what is free (is it a shadow host, can it take focus) and measured if it is a control.
  const CONTROLS =
    EDITABLE + ",a[href],area[href],button,input:not([type=hidden]),textarea,select,details>summary:first-of-type," +
    "button link checkbox radio combobox textbox searchbox menuitem menuitemcheckbox menuitemradio option treeitem tab slider switch spinbutton".split(" ").map((role) => `[role~=${role} i]`).join();
  // Everything CONTROLS can match, in as few selectors as possible: the browser finds these in one go.
  // li and tabindex are what suggestion lists and menus without roles are made of; inert shuts what is in it.
  const RARE = ["textarea", "select", "summary", "area", "iframe", "object", "embed", "audio", "video", "dialog"], COMMON = "a,button,input,li,[role],[tabindex],[contenteditable],[inert]";
  // Every selector costs time on every element. Asking first which of the rare ones are there at all is quicker.
  const LIKELY = `textarea,select,summary,iframe,audio,video,dialog,${COMMON}`, likelyHere = [...RARE.filter((tag) => document.getElementsByTagName(tag)[0]), COMMON].join();
  // An entry of such a list: it has its own pointing hand, some text, and no control in it.
  const clickable = (el) => {
    const pointer = (it) => !!it && getComputedStyle(it).cursor === "pointer";
    return pointer(el) && !pointer(el.parentElement) && !!el.textContent.trim();
  };
  // Each control found, without its box: keeping thousands of those is slow.
  //   up            the control around it
  //   at            what a click on it aims at: itself, or what shows for it when it has no box of its own
  //   own, entry    a control by itself, not just able to take focus; only the cursor says it is one
  //   faint, tiny   seen through only, or a pixel wide
  //   inside, only  how many controls are left in it, and which if it is one
  //   also          the wrapper it speaks for
  //   room, rank    its place in a list that is cut: with the ones left out before it; which part it is in
  let found = [];
  const NOWHERE = /^\s*(#?\s*$|javascript:)/i; // A link that only runs the page's script.
  const modals = []; // Open dialogs that shut off the rest of the page.
  // A card's link around a picture that floats or is placed by hand is empty as far as layout goes.
  const stand = (el) => {
    if (!el.firstElementChild || !el.checkVisibility(somehow) || getComputedStyle(el).overflow !== "visible") return null;
    let looks = 0;
    for (const inner of el.querySelectorAll("*")) {
      if (++looks > 6) break;
      const { width: w, height: h } = inner.getBoundingClientRect();
      if (w > 1 && h > 1 && inner.checkVisibility(somehow)) return !(inner.tabIndex >= 0) && inner.closest(CONTROLS) === el ? inner : null; // Another control is listed itself.
    }
    return null;
  };
  // An area of a picture has no box to click, but its address can be opened.
  const mapped = (el) => { const map = el.closest("map"); return !!map && !NOWHERE.test(el.getAttribute("href")) && [...document.querySelectorAll("img[usemap]")].some((img) => img.useMap === `#${map.name}` && img.naturalWidth && img.checkVisibility(somehow)); };
  const walk = (root, around, inert) => {
    const all = document.createTreeWalker(root, 1), // Quicker than a list of all of them.
      likely = root.querySelectorAll(root === document ? likelyHere : LIKELY); // In document order, like the loop below.
    let position = 0, next = likely[0], up = around, shut = null;
    for (let el; (el = all.nextNode()); ) {
      const candidate = el === next;
      if (candidate) next = likely[++position];
      else if (!el.shadowRoot) continue; // Most of a page ends here.
      if (candidate && !shut?.contains(el)) shut = el.hasAttribute("inert") ? el : null;
      const tag = el.localName;
      if (tag === "dialog" && el.matches(":modal")) modals.push(el);
      const href = tag === "a" ? el.getAttribute("href") : null;
      // The usual ones are told by their tag, much faster than by all those selectors.
      const own = candidate && (tag === "button" || href !== null || (tag === "input" ? el.type !== "hidden" : el.matches(CONTROLS)));
      const host = !!el.shadowRoot;
      const entry = candidate && !own && !(el.tabIndex >= 0) && !(next && el.contains(next) && next.matches(CONTROLS)) && el.matches("li,[tabindex='-1']");
      if (!own && !entry && !host && !(el.tabIndex >= 0)) continue;
      while (up !== around && !up.el.contains(el)) up = up.up;
      const hidden = inert || !!shut?.contains(el);
      let at = el, r = el.getBoundingClientRect();
      if (own && !(r.width > 0 && r.height > 0) && !hidden && (at = stand(el) ?? el) !== el) r = at.getBoundingClientRect();
      const w = r.width, h = r.height, box = w > 0 && h > 0;
      const plain = box ? at.checkVisibility(plainly) : own && tag === "area" && mapped(el), visible = plain || (box && at.checkVisibility(somehow));
      let within = up;
      if (visible && !hidden && (own || el.tabIndex >= 0 || (entry && !up?.own && clickable(el))))
        found.push((within = { el, at, up, href, own, entry, inView: inView(r), tiny: w <= 1 && h <= 1 && tag !== "area", faint: !plain, inside: 0, only: null, also: null, words: null, room: 1, rank: 2, dropped: false }));
      if (host) {
        if (visible || getComputedStyle(el).display === "contents") textChunks.push(shadowText(el.shadowRoot).slice(0, 4000));
        walk(el.shadowRoot, within, hidden);
      }
      up = within;
    }
  };
  // The page's innerText leaves shadow roots out. Theirs is read child by child, without their style sheets.
  const textChunks = [];
  const shadowText = (root) => {
    const out = [];
    for (const node of root.childNodes) {
      const text = node.nodeType === 3 ? node.data : node.nodeType === 1 && (node.checkVisibility() || getComputedStyle(node).display !== "none") ? node.innerText : "";
      if (text?.trim()) out.push(text);
    }
    return out.join("\n");
  };
  walk(document, null, false);
  // Behind an open modal dialog nothing can be used. A page that makes its own marks what is behind it as hidden:
  // that counts when something else is hit wherever one of those controls is in view.
  const holds = (outer, el) => { for (let n = el; n; n = n.getRootNode().host) if (outer.contains(n)) return true; return false; };
  if (modals.length) found = found.filter(({ el }) => modals.some((modal) => holds(modal, el)));
  const top = document.body?.children ?? [], behind = top.length < 60 ? [...top].filter((it) => it.getAttribute("aria-hidden") === "true") : [];
  if (behind.length) {
    const isBehind = (el) => behind.some((it) => holds(it, el));
    const hits = found.filter(({ el, inView }) => inView && isBehind(el)).slice(0, 20).map(({ at }) => {
      const r = at.getBoundingClientRect();
      return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    }).filter(Boolean);
    if (hits.length && !hits.some(isBehind)) found = found.filter(({ el }) => !isBehind(el));
  }

  // Leave out what gives the model nothing to act on that another entry does not already give.
  const FIELD = EDITABLE + ",input,textarea,select,[role=checkbox],[role=radio],[role=switch],[role=textbox],[role=searchbox],[role=combobox],[role=slider],[role=spinbutton]";
  const NAMED = "[aria-label],[aria-labelledby],[title],[alt],[placeholder]";
  const native = (el) => /^(a|button|summary)$/i.test(el.tagName);
  // What a page makes focusable only so the keyboard can scroll it or move past it: these, and any box with
  // controls of its own in it, unless it is a widget the keyboard works as a whole or shows the pointing hand.
  const REGION = "svg,pre,table,main,article,section,[role=region],[role=document],[role=tabpanel],[role=group],[role=main],[role=article],[role=table],[role=log],[role=feed],[role=dialog],[role=alertdialog]";
  const sameName = (outer, inner) =>
    outer.el.getRootNode() === inner.el.getRootNode() && !outer.el.matches(NAMED) && !inner.el.matches(NAMED)
      ? clean(outer.el.textContent) === clean(inner.el.textContent)
      : ["", nameOf(inner.el)].includes(nameOf(outer.el));
  const pointless = ({ el, tiny, own, entry, faint, inside }) =>
    tiny ? !el.matches(FIELD) // Skip links and focus traps.
    : entry ? inside > 0
    : !own && el.localName === "a" && !el.hasAttribute("tabindex") ? !el.hasAttribute("onclick") && getComputedStyle(el).cursor !== "pointer" // Only a place to jump to.
    : !own && el.getAttribute("aria-hidden") === "true" ? true
    : !own && !el.matches(WIDGET) && (inside || el.matches(REGION)) ? getComputedStyle(el).cursor !== "pointer"
    : faint && !el.matches(FIELD) && getComputedStyle(el).pointerEvents === "none"; // A closed menu, faded out.
  // One control wrapped in another, both saying the same: a click on either lands on both.
  const unwrap = (outer, inner) => {
    if (outer.el.localName === "summary" || inner.el.disabled || !sameName(outer, inner)) return;
    if (!outer.own) outer.dropped = true;
    else if (inner.el.matches(FIELD)) {
      if (!native(outer.el) && outer.el.matches(FIELD)) merge(outer, inner);
    } else if (!inner.own || (native(outer.el) && !inner.el.matches("a[href]"))) {
      inner.dropped = true;
      outer.inside = 0;
    } else if (native(inner.el)) merge(outer, inner);
  };
  // The inner one stays and speaks for both: li role=menuitem around a link, div role=combobox around its input.
  const merge = (outer, inner) => {
    outer.dropped = true;
    inner.also = outer.el;
  };
  for (let i = found.length - 1; i >= 0; i--) {
    const control = found[i]; // From the inside out: what is in it has been decided.
    control.dropped = pointless(control);
    if (!control.dropped && control.inside === 1) unwrap(control, control.only);
    if (!control.up) continue;
    control.up.inside += control.dropped ? control.inside : 1;
    if (!control.dropped) control.up.only = control;
    else if (control.inside === 1) control.up.only = control.only;
  }
  // A picture and a title that link to the same place, side by side: the one with words stays.
  const words = (link) => (link.words ??= clean(link.el.textContent));
  const recent = [null, null, null]; // The last three entries: a link, or null for anything else.
  for (const control of found) {
    if (control.dropped) continue;
    const { href } = control;
    if (href) {
      for (const other of recent) {
        if (other?.href !== href || other.dropped || NOWHERE.test(href)) continue;
        const [less, more] = words(control) && !words(other) ? [other, control] : [control, other];
        if (words(less) ? words(less) === words(more) : !less.el.matches(NAMED) || nameOf(less.el) === nameOf(more.el)) less.dropped = true;
        if (control.dropped) break;
      }
      if (control.dropped) continue;
    }
    recent.shift();
    recent.push(href ? control : null);
  }

  const query = (options.query || "").toLowerCase(), sought = query.split(/\s+/).filter(Boolean);
  let listed = found.filter(({ el, inView, dropped }) => {
    if (dropped || (options.viewportOnly && !inView)) return false;
    if (!query) return true;
    const href = (el.getAttribute("href") || "").toLowerCase();
    if (href.includes(query)) return true;
    // A name can take laying out the element's whole text. One that is only its text cannot match
    // unless every word searched for is somewhere in it, which is quick to rule out.
    if (!el.matches(NAMED) && !el.labels?.length) {
      const text = el.textContent.toLowerCase();
      if (hasWord(text) && !sought.every((word) => text.includes(word) || href.includes(word)) && !intricate(el)) return false;
    }
    const shows = !("value" in el) && el.matches(HOLDS) ? clean(el.textContent).toLowerCase() : ""; // What a box of the page's own making holds.
    return `${nameOf(el).toLowerCase()} ${shows} ${href}`.includes(query);
  });
  // When not all of them fit, what is in view comes first, and before that whatever has just opened: a
  // menu or dialog often sits at the very end of the document. The next pages keep the first one's order.
  const orders = (globalThis.__roveOrders ??= new Map()), kind = `${options.viewportOnly} ${query}`;
  const POPUP = "[role=listbox],[role=menu],[role=dialog],[role=alertdialog],[aria-modal=true],dialog[open],[popover]";
  const inPopup = (el) => { for (let n = el; n; n = n.getRootNode().host) if (n.closest(POPUP)) return true; return false; };
  const before = globalThis.__roveView;
  const showing = listed.filter(({ inView }) => inView);
  const opened = new Set(showing.filter(({ el }) => before?.y === scrollY && !before.seen.has(el)));
  if (opened.size * 2 > showing.length) opened.clear(); // Another view altogether, not something that opened over this one.
  if (!query && !options.viewportOnly) globalThis.__roveView = { y: scrollY, seen: new WeakSet(showing.map(({ el }) => el)) };
  let order = options.elementOffset > 0 ? orders.get(kind) : undefined;
  if (order) for (const control of listed) control.rank = order.get(control.el) ?? 2;
  else if (order === undefined) {
    order = options.elementOffset + options.elementLimit < listed.length || options.elementOffset > 0 ? new WeakMap() : null;
    if (order) for (const control of showing) order.set(control.el, (control.rank = opened.has(control) || inPopup(control.el) ? 0 : 1));
    orders.set(kind, order);
  }
  if (order) listed = [0, 1, 2].flatMap((rank) => listed.filter((control) => control.rank === rank)); // The document's order within each.
  // The limit counts the left-out ones too: a cut list covers as much of the page as it would with them.
  let left = 0;
  for (const control of found) {
    if (control.dropped) left += control.faint || control.tiny ? 0 : 1; // Nobody misses what cannot be seen.
    else { control.room = 1 + left; left = 0; }
  }
  const chosen = [];
  for (let i = options.elementOffset, room = options.elementLimit; i < listed.length && room > 0; i++) {
    chosen.push(listed[i]);
    if (order) room -= listed[i].room; // Not cut: all of them fit.
  }

  // Words for states, all Rove's own: the page only decides whether one applies.
  const stateless = (el) => (el.localName === "a" || el.localName === "button") && !el.getAttributeNames().some((key) => key.startsWith("aria-") || key === "role" || key === "popovertarget");
  const statesOf = (els) => {
    if (els.every(stateless)) return []; // Most links and buttons.
    const is = (key, value = "true") => els.some((el) => el.getAttribute(key) === value);
    const set = (key) => els.some((el) => !["false", "", null].includes(el.getAttribute(key)));
    const [el] = els;
    return [
      (is("aria-expanded") || (el.localName === "summary" && el.parentElement?.open) || el.popoverTargetElement?.matches(":popover-open")) && "expanded",
      (is("aria-selected") || (el.getAttribute("role") === "option" && is("aria-checked"))) && "selected",
      is("aria-pressed") && "pressed",
      set("aria-current") && "current",
      (el.required || is("aria-required")) && "required",
      // A required field left empty is not called invalid before someone has been in it.
      (set("aria-invalid") || (el.willValidate && !el.validity.valid && (!el.validity.valueMissing || el.matches(":user-invalid")))) && "invalid",
      (is("aria-checked", "mixed") || is("aria-pressed", "mixed") || el.indeterminate) && "mixed",
      (el.readOnly || is("aria-readonly")) && "readonly",
      active(el) && "active",
    ].filter(Boolean);
  };
  // The entry a keyboard list would pick now, though the focus stays in its text box.
  let pointed;
  const active = (el) => !!el.id && el.hasAttribute("role") && (pointed ??= new Set([...document.querySelectorAll("[aria-activedescendant]")].map((it) => it.getAttribute("aria-activedescendant")))).has(el.id);
  // A date, time or colour field says which it is: each takes a value of its own form.
  const INPUT_ROLES = { checkbox: "checkbox", radio: "radio", button: "button", submit: "button", reset: "button", image: "button", range: "slider", file: "file", search: "searchbox", number: "spinbutton", date: "date", time: "time", "datetime-local": "datetime-local", month: "month", week: "week", color: "color" };
  const nativeRole = (el, tag) =>
    tag === "input" ? (el.list && /^(text|search|email|tel|url)$/.test(el.type) ? "combobox" : INPUT_ROLES[el.type] || "textbox")
    : tag === "select" ? (el.multiple || el.size > 1 ? "listbox" : "combobox")
    : { a: "link", area: "link", button: "button", textarea: "textbox", summary: "button" }[tag] || (el.matches(EDITABLE) ? "textbox" : tag);
  // The page writes the role attribute: only the first word in it that is a role counts, and "none" does not hide a control.
  const ROLES = " alert alertdialog application article banner button cell checkbox columnheader combobox complementary contentinfo dialog document feed figure form grid gridcell group heading img image link list listbox listitem log main menu menubar menuitem menuitemcheckbox menuitemradio meter navigation note option progressbar radio radiogroup region row rowgroup rowheader scrollbar search searchbox separator slider spinbutton status switch tab table tablist tabpanel textbox timer toolbar tooltip tree treegrid treeitem ";
  const isRole = (role) => role && !role.includes(" ") && ROLES.includes(` ${role} `);
  const givenRole = (el) => { const role = el.getAttribute("role"); return !role || isRole(role) ? role : role.toLowerCase().split(/\s+/).find(isRole); };
  const valueOf = (el, role, label) => {
    if ("value" in el && el.localName !== "li") return el.type === "password" ? undefined : String(el.value).slice(0, 300) || (role === "combobox" && el.localName === "button" ? spoken(el, label) : "");
    if (role === "slider" || role === "spinbutton") return attribute(el, "aria-valuetext") || attribute(el, "aria-valuenow") || undefined;
    return role === "combobox" || role === "textbox" || role === "searchbox" ? spoken(el, label) || undefined : undefined;
  };
  // What a field that is not a native one shows, unless its name already says it.
  const spoken = (el, label) => {
    const text = clean(el.innerText);
    return text === label ? "" : cut(text, 100);
  };
  // Long texts are in the page's text too; here it is enough to know the control by.
  const cut = (text, most) => (text.length > most ? `${text.slice(0, most - 1).trimEnd()}…` : text);
  // What a card says, without what the controls in it say for themselves.
  const parts = new Map(chosen.filter(({ inside }) => inside).map((control) => [control, []]));
  if (parts.size) for (const control of found) if (!control.dropped) parts.get(control.up)?.push(control.el);
  const caption = (control, label) => {
    let text = label;
    if (!parts.has(control) || control.el.localName === "summary") return label; // The links in a summary are most of what it says.
    for (const inner of parts.get(control)) { const said = clean(inner.innerText); if (said) text = text.replace(said, () => ""); }
    return clean(text) || label;
  };
  const OFF = "[aria-disabled=true]", off = !!document.querySelector(OFF);
  const switchedOff = (el) => { for (let n = el, root; n; n = root.host) if ((root = n.getRootNode()) !== document || off ? n.closest(OFF) : null) return true; return false; };
  const elements = chosen.map((control) => {
    const { el, at, also } = control, r = at.getBoundingClientRect();
    const label = nameOf(el), tag = el.tagName.toLowerCase();
    let ref = known.get(at);
    if (!ref) known.set(at, (ref = globalThis.__rovePrefix + ":" + ++globalThis.__roveCount));
    refs.set(ref, at);
    const box = rowOf(el);
    if (!rows.has(box)) rows.set(box, rowText(box));
    shown.set(at, { turn, name: at === el ? label : name(at), row: rows.get(box) });
    const role = givenRole(also ?? el) || nativeRole(el, tag);
    const item = {
      ref,
      role,
      name: cut(caption(control, label), el.matches(FIELD) ? 240 : 100),
      tag,
      x: r.x,
      y: r.y,
      width: r.width,
      height: r.height,
      inViewport: control.inView,
    };
    const states = statesOf(also ? [el, also] : [el]);
    if (states.length) item.states = states;
    if ((tag === "a" || tag === "area") && !NOWHERE.test(el.getAttribute("href") ?? "")) item.href = typeof el.href === "string" ? el.href : el.getAttribute("href"); // In an SVG, an object.
    const value = valueOf(el, role, label);
    if (value !== undefined) item.value = value;
    if (el.disabled || ("disabled" in el && el.matches(":disabled")) || switchedOff(also ?? el) || (also && el.getAttribute("aria-disabled") === "true")) item.disabled = true;
    if ("checked" in el) item.checked = el.checked;
    else if (/^(true|false)$/.test(el.getAttribute("aria-checked"))) item.checked = el.getAttribute("aria-checked") === "true";
    if (tag === "select")
      item.options = [...el.options].map((o) => ({
        value: o.value,
        label: o.label,
        selected: o.selected,
      }));
    return item;
  });
  // Mostly pictures (a map, a chart, a game, a photo): the text alone would mislead.
  let drawn = 0;
  for (const tag of ["canvas", "video", "img", "svg", "embed", "object"]) for (const el of document.getElementsByTagName(tag)) {
    const across = el.clientWidth;
    if (across && across < 64) continue; // An icon: asking its exact place is slow, and there can be thousands.
    const r = el.getBoundingClientRect();
    const w = Math.min(r.right, width) - Math.max(r.left, 0), h = Math.min(r.bottom, height) - Math.max(r.top, 0);
    if (w > 0 && h > 0 && w * h > drawn && el.checkVisibility(somehow)) drawn = w * h;
  }
  const visual = drawn > width * height * 0.3;
  const text =
    (document.body?.innerText || document.documentElement?.innerText || "") +
    "\n" +
    textChunks.join("\n");
  // WebMCP: say so when the page offers tools to agents, so the model knows to list them.
  const toolForms = [...document.getElementsByTagName("form")].filter((form) => form.hasAttribute("toolname")).length;
  const siteTools =
    toolForms || "modelContext" in document
      ? { siteTools: `This page may offer tools to AI agents (WebMCP${toolForms ? `, ${toolForms} form tool${toolForms === 1 ? "" : "s"}` : ""}). List them with browser_webmcp; a site tool is usually more reliable than clicking.` }
      : {};
  return {
    ...siteTools,
    ...(visual ? { visual } : {}),
    url: location.href,
    title: document.title,
    viewport: {
      width,
      height,
      devicePixelRatio,
      coordinateSpace: "CSS pixels",
    },
    text: text.slice(
      options.textOffset,
      options.textOffset + options.textLimit,
    ),
    textOffset: options.textOffset,
    textLength: text.length,
    hasMoreText: options.textOffset + options.textLimit < text.length,
    elements,
    elementOffset: options.elementOffset,
    totalElements: listed.length,
    hasMoreElements: options.elementOffset + elements.length < listed.length,
  };
}
// Short, and new each time: seconds since 1970 in base 36, always moving forward within a worker.
let lastPrefix = 0;
function documentPrefix() {
  lastPrefix = Math.max(lastPrefix + 1, Math.floor(Date.now() / 1000));
  return (lastPrefix % 36 ** 4).toString(36);
}
async function snapshot(tabId, frameId, args = {}) {
  const options = {
    textOffset: args.textOffset ?? 0,
    textLimit: args.textLimit ?? 6000,
    elementOffset: args.elementOffset ?? 0,
    elementLimit: args.elementLimit ?? 60,
    query: args.query || "",
    viewportOnly: !!args.viewportOnly,
  };
  for (const [key, min, max] of [
    ["textOffset", 0, Number.MAX_SAFE_INTEGER],
    ["textLimit", 0, 18000],
    ["elementOffset", 0, Number.MAX_SAFE_INTEGER],
    ["elementLimit", 0, 200],
  ]) {
    if (
      !Number.isSafeInteger(options[key]) ||
      options[key] < min ||
      options[key] > max
    )
      throw new Error(`${key} must be an integer from ${min} to ${max}.`);
  }
  const tab = await ensureTab(tabId),
    frame = await frameContext(tab.id, frameId);
  const data = await evaluate(
    tab.id,
    frame,
    `(${snapshotInPage.toString()})(${JSON.stringify(documentPrefix())},${JSON.stringify(options)})`,
  );
  const frames = await framesFor(tab.id);
  return {
    tabId: tab.id,
    ...data,
    frameId: frame.id,
    frames: frames.map(({ id, url, name, parentId }) => ({
      id,
      url,
      name,
      parentId,
    })),
  };
}
// Runs in the page (isolated world) for a pointer action on a ref. With args.check (clicks), it
// refuses a disabled element and hit-tests the target: a click that would land on a cookie banner,
// modal or sticky bar fails with the element that covers it instead of silently clicking that.
// Points inside the element (centre first) are tried so a partly covered element still works.
const REF_POINT = `el.scrollIntoView({block:'center',inline:'center'});await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));const b=el.getBoundingClientRect();if(!b.width||!b.height)throw new Error('Element is not visible');
if(!args.check)return {x:b.x+b.width/2,y:b.y+b.height/2};
if(el.disabled||el.getAttribute('aria-disabled')==='true'||el.closest('fieldset[disabled]'))throw new Error('Element is disabled. Complete what the page still needs (or wait for it to become enabled), then take a fresh snapshot.');
const up=n=>n.parentNode||n.host;
const within=(n,of)=>{for(;n;n=up(n))if(n===of)return true;return false;};
const deep=(x,y)=>{let root=document,hit=null;for(let i=0;i<20;i++){const h=root.elementFromPoint(x,y);if(!h||h===hit)break;hit=h;if(!h.shadowRoot)break;root=h.shadowRoot;}return hit;};
const fits=h=>!!h&&(within(h,el)||within(el,h)||(h.closest&&h.closest('label')?.control===el));
const left=Math.max(b.left,0),top=Math.max(b.top,0),right=Math.min(b.right,innerWidth),bottom=Math.min(b.bottom,innerHeight);
if(right<=left||bottom<=top)throw new Error('Element is outside the viewport after scrolling. Scroll it into view or take a fresh snapshot.');
const w=right-left,h=bottom-top;
for(const [fx,fy] of [[.5,.5],[.25,.5],[.75,.5],[.5,.25],[.5,.75],[.2,.2],[.8,.8],[.2,.8],[.8,.2]]){const x=left+w*fx,y=top+h*fy;if(fits(deep(x,y)))return {x,y};}
const cover=deep(left+w/2,top+h/2);
const label=cover?(cover.tagName.toLowerCase()+(cover.id?'#'+cover.id:'')+(typeof cover.className==='string'&&cover.className.trim()?'.'+cover.className.trim().split(/\\s+/)[0]:'')):'nothing';
const words=cover?(cover.getAttribute('aria-label')||cover.innerText||'').replace(/\\s+/g,' ').trim().slice(0,80):'';
throw new Error('Element is covered by <'+label+'>'+(words?' ("'+words+'")':'')+', so the click would land on that instead. Dismiss or close it (a cookie banner, dialog or overlay), or scroll, then take a fresh snapshot. Click the covering element only if that is what the task needs.');`;
async function pointForRef(tabId, frameId, ref, check = false) {
  const { frame, result } = await elementOperation(
    tabId,
    frameId,
    ref,
    REF_POINT,
    { check },
  );
  // Dispatch native mouse input through the tab root. Box models are relative
  // to their owning target viewport; add each out-of-process target's embedding
  // offset, plus a same-process child frame offset when applicable.
  let x = result.x,
    y = result.y;
  const state = attached.get(tabId);
  let sessionId = frame.sessionId;
  const addOwner = async (frameId, parentSessionId) => {
    const owner = await cdp(
      tabId,
      "DOM.getFrameOwner",
      { frameId },
      parentSessionId,
    );
    const box = await cdp(
      tabId,
      "DOM.getBoxModel",
      { backendNodeId: owner.backendNodeId },
      parentSessionId,
    );
    x += box.model.content[0];
    y += box.model.content[1];
  };
  try {
    const targetRootId = sessionId
      ? state.sessions.get(sessionId)?.frameId
      : undefined;
    if (frame.parentId && frame.id !== targetRootId)
      await addOwner(frame.id, sessionId);
    const visited = new Set();
    while (sessionId) {
      if (visited.has(sessionId)) throw new Error("Cyclic frame target");
      visited.add(sessionId);
      const child = state.sessions.get(sessionId);
      if (!child) throw new Error("Frame target detached");
      await addOwner(child.frameId, child.parentSessionId);
      sessionId = child.parentSessionId;
    }
  } catch {
    throw new Error(
      "Cannot locate the iframe in its parent. Take a fresh frame snapshot or use root viewport coordinates.",
    );
  }
  return { x, y };
}
async function pointFromArgs(
  tabId,
  args,
  refKey = "ref",
  xKey = "x",
  yKey = "y",
  frameId = args.frameId,
  check = false,
) {
  const point = args[refKey]
    ? await pointForRef(tabId, frameId, args[refKey], check)
    : { x: args[xKey], y: args[yKey] };
  if (!Number.isFinite(point.x) || !Number.isFinite(point.y))
    throw new Error(
      `Pointer action requires ${refKey} or numeric ${xKey} and ${yKey}.`,
    );
  if (!args[refKey]) {
    const frame = await frameContext(tabId);
    const viewport = await evaluate(
      tabId,
      frame,
      "({width:innerWidth,height:innerHeight,devicePixelRatio})",
    );
    if (
      point.x < 0 ||
      point.y < 0 ||
      point.x >= viewport.width ||
      point.y >= viewport.height
    )
      throw new Error(
        `Coordinates (${point.x}, ${point.y}) are outside the ${viewport.width}x${viewport.height} CSS-pixel viewport. Map screenshot pixels through its actual imageSize and CSS captureBounds; page devicePixelRatio alone is not a reliable screenshot scale. Use a snapshot ref when possible.`,
      );
  }
  return point;
}
const keyDefinitions = {
  Enter: ["Enter", "Enter", 13, "\r"],
  Tab: ["Tab", "Tab", 9],
  Escape: ["Escape", "Escape", 27],
  Backspace: ["Backspace", "Backspace", 8],
  Delete: ["Delete", "Delete", 46],
  ArrowUp: ["ArrowUp", "ArrowUp", 38],
  ArrowDown: ["ArrowDown", "ArrowDown", 40],
  ArrowLeft: ["ArrowLeft", "ArrowLeft", 37],
  ArrowRight: ["ArrowRight", "ArrowRight", 39],
  Home: ["Home", "Home", 36],
  End: ["End", "End", 35],
  PageUp: ["PageUp", "PageUp", 33],
  PageDown: ["PageDown", "PageDown", 34],
  Space: [" ", "Space", 32, " "],
};
async function pressKey(tabId, key, sessionId) {
  const parts = String(key).split("+"),
    raw = parts.pop();
  let modifiers = 0;
  for (const part of parts) {
    const bit = { Alt: 1, Control: 2, Ctrl: 2, Meta: 4, Command: 4, Shift: 8 }[
      part
    ];
    if (!bit) throw new Error(`Unknown key modifier: ${part}`);
    modifiers |= bit;
  }
  const definition =
    keyDefinitions[raw] ||
    (raw.length === 1
      ? [
          raw,
          /[a-z]/i.test(raw)
            ? `Key${raw.toUpperCase()}`
            : /\d/.test(raw)
              ? `Digit${raw}`
              : raw,
          raw.toUpperCase().charCodeAt(0),
          raw,
        ]
      : undefined);
  if (!definition) throw new Error(`Unsupported key: ${raw}`);
  const [value, code, keyCode, text] = definition;
  const params = {
    key: value,
    code,
    windowsVirtualKeyCode: keyCode,
    nativeVirtualKeyCode: keyCode,
    modifiers,
  };
  await cdp(
    tabId,
    "Input.dispatchKeyEvent",
    {
      type: "keyDown",
      ...params,
      ...(text && !(modifiers & 7) ? { text, unmodifiedText: text } : {}),
    },
    sessionId,
  );
  await cdp(
    tabId,
    "Input.dispatchKeyEvent",
    { type: "keyUp", ...params },
    sessionId,
  );
}
// Run page script and Run browser command take code or raw commands written by the model. The Chrome Web
// Store build leaves them out (npm run package:store defines globalThis.__ROVE_STORE__, and the bundler drops
// this function); the GitHub build has them, off until the user turns them on.
const advancedTool = globalThis.__ROVE_STORE__ ? null : async function (action, tabId, args) {
  if (action === "browser_evaluate") {
    if (typeof args.code !== "string")
      throw new Error("code must be a JavaScript function body.");
    const frame = await frameContext(tabId, args.frameId, true);
    return {
      tabId,
      value: await evaluate(
        tabId,
        frame,
        `(async(args)=>{${args.code}\n})(${JSON.stringify(args.args || {})})`,
      ),
    };
  }
  if (typeof args.method !== "string")
    throw new Error("method is required.");
  // This deliberately powerful tool still cannot navigate into Rove or
  // attach to additional targets through a raw protocol bypass.
  if (/^(Target\.|Browser\.)/.test(args.method))
    throw new Error(
      "Raw Target and Browser methods are unavailable. Use tab tools.",
    );
  if (args.method === "Page.navigate" && !canControl(args.params?.url))
    throw new Error("Navigation target is restricted.");
  if (args.method === "Page.navigateToHistoryEntry")
    throw new Error(
      "Use browser_navigate with direction so the destination can be checked.",
    );
  return await cdp(tabId, args.method, args.params || {}, args.sessionId);
};

export async function perform(action, args = {}, claimTab = (_tabId, _info) => {}, requireTab = false) {
  if (action === "browser_tabs") return listTabs();
  if (action === "browser_downloads") {
    if (args.action === "cancel") {
      if (!Number.isInteger(args.id))
        throw new Error("A numeric download id is required.");
      await chrome.downloads.cancel(args.id);
      return { canceled: args.id };
    }
    if (args.action !== "list")
      throw new Error("Download action must be list or cancel.");
    return (
      await chrome.downloads.search({ limit: 20, orderBy: ["-startTime"] })
    ).map(({ id, url, filename, state, bytesReceived, totalBytes, error }) => ({
      id,
      // A data: URL is the whole file; its type is enough here.
      url: url.startsWith("data:") ? `${url.slice(0, 80).split(/[;,]/)[0]},…` : url,
      filename,
      state,
      bytesReceived,
      totalBytes,
      ...(error ? { error } : {}),
    }));
  }
  if (action === "browser_save_file") {
    const name = String(args.filename ?? "").trim();
    // A bare file name only: no folders, no hidden or executable types.
    if (!/^[\w][\w .()-]{0,100}\.(md|txt|csv|json|html)$/i.test(name))
      throw new Error("Use a plain file name ending in .md, .txt, .csv, .json or .html.");
    if (typeof args.content !== "string" || args.content.length > 1_000_000)
      throw new Error("content must be text of at most 1,000,000 characters.");
    const mime = { md: "text/markdown", txt: "text/plain", csv: "text/csv", json: "application/json", html: "text/html" }[name.split(".").pop().toLowerCase()];
    const id = await chrome.downloads.download({
      url: `data:${mime};charset=utf-8,${encodeURIComponent(args.content)}`,
      filename: `Rove/${name}`,
      conflictAction: "uniquify",
      saveAs: false,
    });
    return { saved: true, downloadId: id, filename: `Rove/${name}`, characters: args.content.length };
  }
  if (action === "browser_wait") {
    const milliseconds = Number(args.milliseconds);
    if (
      !Number.isFinite(milliseconds) ||
      milliseconds < 0 ||
      milliseconds > 10000
    )
      throw new Error("Wait must be between 0 and 10000 milliseconds.");
    await new Promise((resolve) => setTimeout(resolve, milliseconds));
    return { waited: milliseconds };
  }
  if (action === "browser_navigate") {
    if (!canControl(args.url))
      throw new Error(
        "Navigation requires an http, https, or file URL outside the Rove app and Chrome Web Store.",
      );
    let tab;
    if (requireTab && !args.newTab && args.tabId == null)
      throw new Error('Agent browser actions require an explicit tabId or newTab:true.');
    // A reused empty tab is the user's own, so it is not moved into Rove's tab group.
    const reused = args.newTab && Number.isInteger(args.reuseTabId) ? await reuseBlankTab(args.reuseTabId) : null;
    if (reused) tab = reused;
    else if (args.newTab)
      tab = await createTab("about:blank");
    else tab = await ensureTab(args.tabId);
    claimTab(tab.id, args.newTab && !reused ? { created: true } : undefined);
    // Attach before navigating so on-load dialogs are observable, including
    // when the destination is the first page in a newly created tab.
    await attach(tab.id, true);
    const navigation = await cdp(tab.id, "Page.navigate", { url: args.url });
    if (navigation?.errorText)
      throw new Error(`Navigation failed: ${navigation.errorText}`);
    await waitForLoad(tab.id);
    return snapshot(tab.id);
  }
  if (requireTab && args.tabId == null)
    throw new Error('Agent browser actions require an explicit tabId.');
  const tab = await ensureTab(args.tabId),
    tabId = tab.id;
  claimTab(tabId);
  await attach(tabId, true);
  switch (action) {
    case "browser_snapshot":
      return snapshot(tabId, args.frameId, args);
    case "browser_screenshot": {
      // A hidden tab paints no frames, so a plain capture hangs. Background mode wakes
      // its compositor instead of switching to the tab; the opt-out switches as before.
      const background = option('backgroundTabs');
      if (!tab.active && !background) {
        await chrome.tabs.update(tabId, { active: true });
        await settle();
      }
      const rootFrame = await frameContext(tabId);
      const viewport = await evaluate(
        tabId,
        rootFrame,
        "({width:innerWidth,height:innerHeight,devicePixelRatio,scrollX,scrollY,coordinateSpace:'CSS pixels'})",
      );
      // A hidden tab is captured as it is, with no clip. Chrome applies a clip by briefly changing the
      // page's emulated viewport; on a scrolled hidden tab that left Chrome showing no picture of the
      // tab (black or blank) once the user switched to it, until the debugger detached (measured in
      // Chrome 157; docs/verification.md). Without another debugger's emulation the unclipped image
      // is the same viewport at the same device scale. A tab in front keeps the clip, which follows
      // any viewport emulation exactly.
      const hidden = !tab.active;
      // With a clip, Chrome renders straight at the capped size. A hidden tab, captured without one,
      // is scaled down after (capJpeg), as is anything Chrome returns larger than expected.
      const dpr = viewport.devicePixelRatio || 1;
      const fit = imageScale(viewport.width * dpr, viewport.height * dpr);
      // Just over the cap (1280x900 is 1.152 megapixels) stays as it is, as in capJpeg.
      const scale = fit > 0.98 ? 1 : fit;
      const captured = await capture(tabId, {
        format: "jpeg",
        quality: 75,
        captureBeyondViewport: false,
        ...(background && hidden ? {} : {clip: {x:viewport.scrollX,y:viewport.scrollY,width:viewport.width,height:viewport.height,scale}}),
      }, background, hidden);
      const image = await capJpeg(captured.data);
      return {
        tabId,
        url: tab.url,
        title: tab.title,
        viewport,
        imageSize: image.size,
        captureBounds: {x:0,y:0,width:viewport.width,height:viewport.height,pageX:viewport.scrollX,pageY:viewport.scrollY,coordinateSpace:'CSS pixels'},
        dataUrl: "data:image/jpeg;base64," + image.data,
      };
    }
    case "browser_click":
      return withPageChange(tabId, args.frameId, async () => {
      const point = await pointFromArgs(tabId, args, "ref", "x", "y", args.frameId, true);
      const button = args.button || "left";
      if (!["left", "right", "middle"].includes(button))
        throw new Error("Button must be left, right, or middle.");
      await cdp(
        tabId,
        "Input.dispatchMouseEvent",
        { type: "mouseMoved", x: point.x, y: point.y },
        point.sessionId,
      );
      await cdp(
        tabId,
        "Input.dispatchMouseEvent",
        { type: "mousePressed", button, clickCount: 1, x: point.x, y: point.y },
        point.sessionId,
      );
      await cdp(
        tabId,
        "Input.dispatchMouseEvent",
        {
          type: "mouseReleased",
          button,
          clickCount: 1,
          x: point.x,
          y: point.y,
        },
        point.sessionId,
      );
      await settle();
      return { clicked: true, tabId };
      });
    case "browser_hover":
      return withPageChange(tabId, args.frameId, async () => {
        const point = await pointFromArgs(tabId, args);
        await cdp(tabId, "Input.dispatchMouseEvent", {
          type: "mouseMoved",
          x: point.x,
          y: point.y,
        });
        await settle();
        return { hovered: true, tabId };
      });
    case "browser_drag": {
      const from = await pointFromArgs(
        tabId,
        args,
        "fromRef",
        "fromX",
        "fromY",
      );
      const to = await pointFromArgs(
        tabId,
        args,
        "toRef",
        "toX",
        "toY",
        args.toFrameId || args.frameId,
      );
      const steps = args.steps ?? 12;
      if (!Number.isInteger(steps) || steps < 1 || steps > 50)
        throw new Error("Drag steps must be an integer from 1 to 50.");
      await cdp(tabId, "Input.dispatchMouseEvent", {
        type: "mouseMoved",
        x: from.x,
        y: from.y,
      });
      await cdp(tabId, "Input.dispatchMouseEvent", {
        type: "mousePressed",
        button: "left",
        buttons: 1,
        clickCount: 1,
        x: from.x,
        y: from.y,
      });
      try {
        for (let step = 1; step <= steps; step++) {
          await cdp(tabId, "Input.dispatchMouseEvent", {
            type: "mouseMoved",
            button: "left",
            buttons: 1,
            x: from.x + ((to.x - from.x) * step) / steps,
            y: from.y + ((to.y - from.y) * step) / steps,
          });
          await new Promise((resolve) => setTimeout(resolve, 16));
        }
      } finally {
        await cdp(tabId, "Input.dispatchMouseEvent", {
          type: "mouseReleased",
          button: "left",
          buttons: 0,
          clickCount: 1,
          x: to.x,
          y: to.y,
        });
      }
      await settle();
      return { dragged: true, tabId };
    }
    case "browser_type": {
      let sessionId;
      if (args.ref) {
        const result = await elementOperation(
          tabId,
          args.frameId,
          args.ref,
          "el.focus();return true;",
        );
        sessionId = result.frame.sessionId;
      }
      if (args.clear) {
        const platform = await chrome.runtime.getPlatformInfo();
        await pressKey(
          tabId,
          platform.os === "mac" ? "Meta+A" : "Control+A",
          sessionId,
        );
        await pressKey(tabId, "Backspace", sessionId);
      }
      if (typeof args.text !== "string")
        throw new Error("text must be a string.");
      await cdp(tabId, "Input.insertText", { text: args.text }, sessionId);
      return { typed: true, characters: args.text.length, tabId };
    }
    case "browser_press_key":
      return withPageChange(tabId, undefined, async () => {
        await pressKey(tabId, args.key);
        await settle();
        return { pressed: args.key, tabId };
      });
    case "browser_scroll": {
      const point = {
        x: args.x ?? 200,
        y: args.y ?? 200,
        deltaX: args.deltaX ?? 0,
        deltaY: args.deltaY ?? 600,
      };
      if (Object.values(point).some((value) => !Number.isFinite(value)))
        throw new Error("Scroll coordinates and deltas must be numbers.");
      await cdp(tabId, "Input.dispatchMouseEvent", {
        type: "mouseWheel",
        ...point,
      });
      await settle();
      return { scrolled: true, tabId };
    }
    case "browser_select": {
      if (
        !Array.isArray(args.values) ||
        args.values.some((value) => typeof value !== "string")
      )
        throw new Error("values must be an array of strings.");
      const { result } = await elementOperation(
        tabId,
        args.frameId,
        args.ref,
        "if(el.tagName!=='SELECT')throw new Error('Element is not a select');const missing=args.values.filter(v=>![...el.options].some(o=>o.value===v));if(missing.length)throw new Error('Unknown option values: '+missing.join(', '));for(const option of el.options)option.selected=args.values.includes(option.value);el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}));return [...el.selectedOptions].map(o=>o.value);",
        { values: args.values },
      );
      return { selected: result, tabId };
    }
    case "browser_wait_for":
      return waitForCondition(tabId, args);
    case "browser_fill_form":
      return fillForm(tabId, args);
    case "browser_webmcp_tools":
      return { tabId, ...(await webMcp(tabId, args.frameId, "list")) };
    case "browser_webmcp_call": {
      if (typeof args.name !== "string" || !args.name)
        throw new Error("name must be the name of a tool from the page's WebMCP list (browser_webmcp without a name).");
      return withPageChange(tabId, args.frameId, async () => {
        const result = await webMcp(tabId, args.frameId, "call", args.name, args.input ?? {});
        await settle();
        return { tabId, ...result };
      });
    }
    case "browser_close_tab":
      await detachSession(tabId);
      await chrome.tabs.remove(tabId);
      return { closed: tabId };
    case "browser_history": {
      if (args.direction === "reload") await cdp(tabId, "Page.reload");
      else {
        const history = await cdp(tabId, "Page.getNavigationHistory");
        const index =
          history.currentIndex +
          (args.direction === "back"
            ? -1
            : args.direction === "forward"
              ? 1
              : NaN);
        const entry = history.entries[index];
        if (!entry) throw new Error("No history entry in that direction.");
        if (!canControl(entry.url))
          throw new Error("History target is a restricted page.");
        await cdp(tabId, "Page.navigateToHistoryEntry", { entryId: entry.id });
      }
      await waitForLoad(tabId);
      return snapshot(tabId);
    }
    case "browser_evaluate":
    case "browser_cdp": {
      if (!advancedTool) throw new Error(`${action} is not part of this build of Rove.`);
      return advancedTool(action, tabId, args);
    }
    case "browser_dialog": {
      const current = attached.get(tabId);
      if (!current?.dialog) {
        const dismissed = current?.dismissedDialog;
        if (dismissed && Date.now() - dismissed.at < 120000) {
          // Too late for this one: answer the next dialog of the same kind on this tab instead.
          current.dialogAnswer = { type: dismissed.type, accept: !!args.accept, ...(args.promptText === undefined ? {} : { promptText: String(args.promptText) }), until: Date.now() + 120000 };
          current.dismissedDialog = null;
          return {
            handled: false,
            armed: true,
            tabId,
            note: `Chrome closed the ${dismissed.type} dialog ("${dismissed.message}") by itself before it could be answered, which it does in background tabs, so the action that opened it did not go through. Rove will ${args.accept ? "accept" : "dismiss"} the next ${dismissed.type} dialog on this tab for the next 2 minutes. Repeat the action that opened it, then check the page.`,
          };
        }
        throw new Error("No JavaScript dialog is open on this tab. Take a snapshot to see the page.");
      }
      current.answeringDialog = true;
      try {
        await cdp(tabId, "Page.handleJavaScriptDialog", {
          accept: !!args.accept,
          ...(args.promptText === undefined
            ? {}
            : { promptText: String(args.promptText) }),
        });
      } finally {
        current.answeringDialog = false;
      }
      const state = attached.get(tabId);
      if (state) state.dialog = null;
      return { handled: true, tabId };
    }
    case "browser_upload": {
      if (
        !Array.isArray(args.files) ||
        args.files.some((file) => typeof file !== "string")
      )
        throw new Error("files must contain absolute local file paths.");
      const frame = await frameContext(tabId, args.frameId);
      const object = await evaluate(
        tabId,
        frame,
        `(()=>{const el=globalThis.__roveRefs?.get(${JSON.stringify(args.ref)});if(!el||!el.isConnected)throw new Error('Stale reference');${RECYCLED}if(el.tagName!=='INPUT'||el.type!=='file')throw new Error('Element is not a file input');return el})()`,
        false,
      );
      try {
        await cdp(
          tabId,
          "DOM.setFileInputFiles",
          { objectId: object.objectId, files: args.files },
          frame.sessionId,
        );
      } finally {
        await cdp(
          tabId,
          "Runtime.releaseObject",
          { objectId: object.objectId },
          frame.sessionId,
        ).catch(() => {});
      }
      return { uploaded: args.files.length, tabId };
    }
    default:
      throw new Error(`Unknown browser action: ${action}`);
  }
}
/** Chrome produces no frame for a tab nobody can see, so the first capture request hangs.
 * That request does wake the tab's rendering, though: a tiny throwaway capture, then the real one
 * a moment later, succeeds in about a second (measured against real hidden tabs). Waiting out the
 * hang through cdp() would cost the whole debugger session, so these waits are soft.
 */
async function capture(tabId, params, background, hidden) {
  if (!background) return cdp(tabId, "Page.captureScreenshot", params);
  // No clip here either: a clip on a scrolled hidden tab breaks its picture (see browser_screenshot).
  // Resolves once Chrome answers the throwaway capture; never, if it fails or hangs.
  const poke = () => chrome.debugger.sendCommand({tabId}, "Page.captureScreenshot", {format:'jpeg', quality:1})
    .then(() => undefined, () => new Promise(() => {}));
  let failure;
  for (let attempt = 0; attempt < 3; attempt++) {
    // A tab that looks foreground may still be covered or minimized, so it gets one plain try first.
    // An answered throwaway capture means the tab paints again, so the real one goes at once;
    // otherwise it gets the 300 ms that waking a hidden tab was measured to need.
    if (hidden || attempt > 0) await Promise.race([poke(), sleep(300)]);
    try {
      return await cdp(tabId, "Page.captureScreenshot", params, undefined, {timeout: attempt === 0 && !hidden ? 2500 : 5000, soft: true});
    } catch (error) {
      if (!error?.softTimeout) throw error;
      failure = error;
    }
  }
  throw new Error(`Chrome did not render this tab in the background: ${errorMessage(failure)} Turn off "Work in the background" in Settings to let Rove switch to the tab for screenshots. The action was not replayed.`);
}
// browser_wait_for: poll the page until text appears, text disappears or the URL contains a string.
// It never throws on a page that is navigating: the next poll reads the new document.
async function waitForCondition(tabId, args) {
  const timeout = args.timeout ?? 10000;
  if (!Number.isInteger(timeout) || timeout < 0 || timeout > 20000)
    throw new Error("timeout must be a whole number of milliseconds from 0 to 20000.");
  const wanted = {
    text: typeof args.text === "string" && args.text.trim() ? args.text.trim() : undefined,
    textGone: typeof args.textGone === "string" && args.textGone.trim() ? args.textGone.trim() : undefined,
    url: typeof args.url === "string" && args.url ? args.url : undefined,
  };
  if (!wanted.text && !wanted.textGone && !wanted.url)
    throw new Error("browser_wait_for needs text, textGone or url.");
  const probe = `(()=>{const w=${JSON.stringify(wanted)};const norm=s=>String(s||'').replace(/\\s+/g,' ').toLowerCase();const body=norm((document.body||document.documentElement)?.innerText);return {url:location.href,text:w.text?body.includes(norm(w.text)):true,gone:w.textGone?!body.includes(norm(w.textGone)):true,urlOk:w.url?location.href.includes(w.url):true,ready:document.readyState};})()`;
  const start = Date.now();
  let last;
  for (;;) {
    try {
      const frame = await frameContext(tabId, args.frameId);
      last = await evaluate(tabId, frame, probe);
      if (last.text && last.gone && last.urlOk)
        return { matched: true, waited: Date.now() - start, url: last.url, tabId };
    } catch (error) {
      // A navigation or a frame reload between polls: keep waiting, but a lost tab ends the wait.
      if (/No tab with id|Browser session ended|cannot inspect or control/i.test(errorMessage(error))) throw error;
    }
    if (Date.now() - start >= timeout) break;
    await sleep(Math.min(250, Math.max(0, timeout - (Date.now() - start))));
  }
  const parts = [
    wanted.text && `text "${wanted.text}" to appear`,
    wanted.textGone && `text "${wanted.textGone}" to disappear`,
    wanted.url && `the URL to contain "${wanted.url}"`,
  ].filter(Boolean);
  throw new Error(`Timed out after ${timeout} ms waiting for ${parts.join(" and ")}. Take a snapshot to see where the tab is and what the page shows before deciding what to do.`);
}

// browser_fill_form: several fields in one step. Text goes in through native input (like browser_type);
// selects match an option's value or its visible label; checkboxes, radios and switches are clicked
// natively only when their state differs. Each field reports its own outcome; one failure does not
// stop the rest.
const FIELD_INFO = "const role=el.getAttribute('role')||'';const tag=el.tagName.toLowerCase();const type=(el.type||'').toLowerCase();const toggle=type==='checkbox'||type==='radio'||['checkbox','radio','switch','menuitemcheckbox'].includes(role);return {tag,type,role,toggle,checked:toggle?(type==='checkbox'||type==='radio'?el.checked:el.getAttribute('aria-checked')==='true'):undefined,editable:el.isContentEditable,disabled:!!el.disabled||el.getAttribute('aria-disabled')==='true',readOnly:!!el.readOnly};";
const NATIVE_VALUE_TYPES = new Set(["date", "time", "datetime-local", "month", "week", "color", "range"]);
async function fillForm(tabId, args) {
  if (!Array.isArray(args.fields) || !args.fields.length || args.fields.length > 40)
    throw new Error("fields must be a list of 1 to 40 {ref, value} entries.");
  const results = [];
  for (const field of args.fields) {
    const ref = field?.ref;
    try {
      if (typeof ref !== "string" || !ref) throw new Error("Each field needs a ref from the latest snapshot.");
      const value = field.value;
      if (typeof value !== "string" && typeof value !== "boolean" && typeof value !== "number")
        throw new Error("value must be text, a number, or true/false for a checkbox.");
      const { frame, result: info } = await elementOperation(tabId, args.frameId, ref, FIELD_INFO);
      if (info.disabled) throw new Error("Field is disabled.");
      if (info.readOnly) throw new Error("Field is read-only.");
      if (info.toggle) {
        const want = value === true || /^(true|yes|on|checked|1)$/i.test(String(value));
        if (info.type === "radio" && !want) {
          results.push({ ref, ok: true, checked: info.checked, note: "A radio button is cleared by choosing another one." });
          continue;
        }
        if (info.checked !== want) {
          const point = await pointForRef(tabId, args.frameId, ref, true);
          for (const type of ["mouseMoved", "mousePressed", "mouseReleased"])
            await cdp(tabId, "Input.dispatchMouseEvent", { type, ...(type === "mouseMoved" ? {} : { button: "left", clickCount: 1 }), x: point.x, y: point.y });
          await settle();
        }
        const after = (await elementOperation(tabId, args.frameId, ref, FIELD_INFO)).result;
        if (after.checked !== want) throw new Error(`Clicking did not ${want ? "check" : "uncheck"} it; the page may handle it differently. Inspect it with a snapshot.`);
        results.push({ ref, ok: true, checked: after.checked });
        continue;
      }
      if (info.tag === "select") {
        const { result } = await elementOperation(tabId, args.frameId, ref,
          "const want=String(args.value).trim().toLowerCase();const option=[...el.options].find(o=>o.value===args.value)||[...el.options].find(o=>o.label.trim().toLowerCase()===want||o.text.trim().toLowerCase()===want);if(!option)throw new Error('No option matches '+JSON.stringify(args.value)+'. Options: '+[...el.options].slice(0,30).map(o=>o.label||o.value).join(', '));el.focus();el.value=option.value;el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}));return option.label||option.value;",
          { value: String(value) });
        results.push({ ref, ok: true, selected: result });
        continue;
      }
      const text = String(value);
      if (info.tag === "input" && NATIVE_VALUE_TYPES.has(info.type)) {
        const { result } = await elementOperation(tabId, args.frameId, ref,
          "el.focus();const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;setter.call(el,args.value);el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}));if(el.value!==args.value)throw new Error('The field did not accept '+JSON.stringify(args.value)+' (it reads '+JSON.stringify(el.value)+'). Use its expected format.');return el.value;",
          { value: text });
        results.push({ ref, ok: true, value: result });
        continue;
      }
      if (!["input", "textarea"].includes(info.tag) && !info.editable && !["textbox", "searchbox", "combobox"].includes(info.role))
        throw new Error(`A ${info.role || info.tag} is not a text field. Use browser_click for it.`);
      await elementOperation(tabId, args.frameId, ref, "el.scrollIntoView({block:'center'});el.focus();if(typeof el.select==='function')el.select();else{const r=document.createRange();r.selectNodeContents(el);const s=getSelection();s.removeAllRanges();s.addRange(r);}return true;");
      const sessionId = frame.sessionId;
      // Select-all again with the keyboard: some editors ignore the programmatic selection.
      const platform = await chrome.runtime.getPlatformInfo();
      await pressKey(tabId, platform.os === "mac" ? "Meta+A" : "Control+A", sessionId);
      await pressKey(tabId, "Backspace", sessionId);
      if (text) await cdp(tabId, "Input.insertText", { text }, sessionId);
      const { result } = await elementOperation(tabId, args.frameId, ref, "return el.type==='password'?null:String('value' in el&&el.tagName!=='DIV'?el.value:el.innerText).slice(0,300);");
      results.push({ ref, ok: true, ...(result === null ? { characters: text.length } : { value: result }) });
    } catch (error) {
      results.push({ ref, ok: false, error: errorMessage(error) });
    }
  }
  const failed = results.filter((item) => !item.ok).length;
  return {
    filled: results.length - failed,
    failed,
    fields: results,
    tabId,
    ...(failed ? { note: "Some fields failed: fix those, then check the form with a snapshot before submitting." } : {}),
  };
}

// WebMCP: tools a page offers to agents, through document.modelContext (Chrome's WebMCP API, behind
// a flag or origin trial) or declaratively as <form toolname="..."> (which needs no browser support:
// Rove reads and fills the form itself). Runs in the page's main world because the API lives there.
function webMcpInPage(mode, name, input) {
  const context = document.modelContext || navigator.modelContext;
  const forms = [...document.querySelectorAll("form[toolname]")];
  const typeOf = (el) => (el.type === "number" || el.type === "range" ? "number" : el.type === "checkbox" ? "boolean" : "string");
  const formTool = (form) => {
    const properties = {}, required = [];
    for (const el of form.elements) {
      if (!el.name || el.disabled || ["submit", "button", "reset", "hidden", "file", "image"].includes(el.type)) continue;
      const label = el.getAttribute("toolparamdescription") || el.labels?.[0]?.textContent?.trim() || el.getAttribute("aria-label") || el.placeholder || "";
      const schema = { type: typeOf(el), ...(label ? { description: label.replace(/\s+/g, " ").slice(0, 300) } : {}) };
      if (el.tagName === "SELECT") schema.enum = [...el.options].map((o) => o.value);
      if (el.type === "radio") {
        const prior = properties[el.name];
        schema.enum = [...(prior?.enum || []), el.value];
      }
      properties[el.name] = schema;
      if (el.required && !required.includes(el.name)) required.push(el.name);
    }
    return {
      name: form.getAttribute("toolname"),
      description: (form.getAttribute("tooldescription") || "").slice(0, 1000),
      inputSchema: { type: "object", properties, ...(required.length ? { required } : {}) },
      source: "form",
      autoSubmit: form.hasAttribute("toolautosubmit"),
    };
  };
  const listed = async () => {
    let registered = [];
    if (context?.getTools) {
      try { registered = await context.getTools(); } catch { registered = []; }
    }
    return registered;
  };
  return (async () => {
    if (mode === "list") {
      const registered = await listed();
      const tools = [
        ...registered.map((tool) => ({
          name: tool.name,
          description: String(tool.description || "").slice(0, 1000),
          inputSchema: tool.inputSchema,
          annotations: tool.annotations ? { ...tool.annotations } : undefined,
          source: "modelContext",
        })),
        ...forms.map(formTool),
      ].filter((tool) => tool.name);
      return { supported: !!context, tools, count: tools.length };
    }
    const registered = (await listed()).find((tool) => tool.name === name);
    if (registered) {
      let output;
      try {
        output = await context.executeTool(registered, input);
      } catch (error) {
        // Chrome before 155 wants the input as a JSON string.
        if (!/Failed to parse input/i.test(String(error?.message))) throw error;
        output = await context.executeTool(registered, JSON.stringify(input));
      }
      let parsed = output;
      if (typeof output === "string") { try { parsed = JSON.parse(output); } catch { parsed = output; } }
      return {
        tool: name,
        source: "modelContext",
        result: parsed,
        ...(registered.annotations?.untrustedContentHint ? { untrustedContent: true } : {}),
      };
    }
    const form = forms.find((item) => item.getAttribute("toolname") === name);
    if (!form) throw new Error(`This page offers no WebMCP tool named ${JSON.stringify(name)}. List them with browser_webmcp.`);
    const tool = formTool(form);
    const unknown = Object.keys(input).filter((key) => !(key in tool.inputSchema.properties));
    if (unknown.length) throw new Error(`Unknown inputs for ${name}: ${unknown.join(", ")}.`);
    const missing = (tool.inputSchema.required || []).filter((key) => input[key] === undefined || input[key] === "");
    if (missing.length) throw new Error(`Missing required inputs for ${name}: ${missing.join(", ")}.`);
    for (const [key, value] of Object.entries(input)) {
      for (const el of [...form.elements].filter((item) => item.name === key)) {
        if (el.type === "checkbox") el.checked = value === true || value === "true";
        else if (el.type === "radio") el.checked = el.value === String(value);
        else {
          const proto = el.tagName === "SELECT" ? HTMLSelectElement : el.tagName === "TEXTAREA" ? HTMLTextAreaElement : HTMLInputElement;
          Object.getOwnPropertyDescriptor(proto.prototype, "value").set.call(el, String(value));
        }
        el.dispatchEvent(new Event("input", { bubbles: true }));
        el.dispatchEvent(new Event("change", { bubbles: true }));
      }
    }
    if (!tool.autoSubmit)
      return { tool: name, source: "form", filled: Object.keys(input), submitted: false, note: "The site wants a person to submit this form, so Rove filled it without submitting. Check it with a snapshot; click its submit button only if the task calls for it." };
    form.requestSubmit();
    return { tool: name, source: "form", filled: Object.keys(input), submitted: true };
  })();
}
async function webMcp(tabId, frameId, mode, name, input) {
  if (input !== undefined && (typeof input !== "object" || input === null || Array.isArray(input)))
    throw new Error("input must be an object of the tool's parameters.");
  const frame = await frameContext(tabId, frameId, true);
  return evaluate(tabId, frame, `(${webMcpInPage.toString()})(${JSON.stringify(mode)},${JSON.stringify(name ?? null)},${JSON.stringify(input ?? {})})`);
}
// What an action changed on the page, so the model sees its effect without a new snapshot: URL,
// title, text lines that appeared or went away, and an open dialog. It reads the page's text only
// (an isolated-world read that does not touch snapshot refs). Changes inside frames, canvases or
// styling are not seen, and the note says so rather than claim nothing happened.
const DIGEST = `(()=>{const text=(document.body||document.documentElement)?.innerText||'';const lines=[...new Set(text.split('\\n').map(s=>s.replace(/\\s+/g,' ').trim()).filter(s=>s.length>1&&s.length<400))].slice(0,2000);const d=[...document.querySelectorAll('dialog[open],[role=dialog],[role=alertdialog]')].find(el=>{const r=el.getBoundingClientRect();return r.width>0&&r.height>0&&getComputedStyle(el).visibility!=='hidden';});return {url:location.href,title:document.title,lines,dialog:d?(d.getAttribute('aria-label')||d.innerText||'').replace(/\\s+/g,' ').trim().slice(0,160):null};})()`;
async function digest(tabId, frameId) {
  try {
    return await evaluate(tabId, await frameContext(tabId, frameId), DIGEST);
  } catch {
    return null;
  }
}
const clipLines = (lines, maxLines, maxChars) => {
  const out = [];
  let used = 0;
  for (const line of lines) {
    if (out.length >= maxLines || used + line.length > maxChars) break;
    out.push(line);
    used += line.length;
  }
  return { lines: out, more: lines.length - out.length };
};
export function describePageChange(before, after) {
  if (!before || !after) return after ? { url: after.url, note: "Rove could not compare the page before and after this action." } : { note: "The page could not be read after this action (it may still be loading). Take a snapshot to see it." };
  const change = {};
  if (before.url !== after.url) change.navigatedTo = after.url;
  if (before.title !== after.title) change.title = after.title;
  const old = new Set(before.lines), now = new Set(after.lines);
  const added = clipLines(after.lines.filter((line) => !old.has(line)), 15, 900);
  const removed = clipLines(before.lines.filter((line) => !now.has(line)), 8, 400);
  if (added.lines.length) change.addedText = added.lines.concat(added.more ? [`…and ${added.more} more lines`] : []);
  if (removed.lines.length) change.removedText = removed.lines.concat(removed.more ? [`…and ${removed.more} more lines`] : []);
  if (after.dialog && after.dialog !== before.dialog) change.dialog = after.dialog;
  if (!Object.keys(change).length)
    change.note = "No change to the page's URL, title or text. The action may have had no effect, the page may still be working, or the change is inside a frame or not textual. Check before repeating it.";
  return change;
}
async function withPageChange(tabId, frameId, act) {
  const before = await digest(tabId, frameId);
  const result = await act();
  let after = await digest(tabId, frameId);
  if (!after || (before && after.url !== before.url)) {
    // A navigation: let the new page load before reading it.
    await waitForLoad(tabId);
    after = await digest(tabId, frameId);
  }
  // An action in a frame is judged by that frame. Only when the frame is gone (its link replaced the
  // whole page) is the tab's own page the answer; one that is merely not readable yet stays unknown.
  let inFrame = !!frameId;
  if (frameId && !after && !(await framesFor(tabId)).some((frame) => frame.id === frameId)) {
    inFrame = false;
    after = await digest(tabId);
  }
  return { ...result, ...(inFrame ? { frameId } : {}), pageChange: describePageChange(before, after) };
}
function settle() {
  return new Promise((resolve) => setTimeout(resolve, 200));
}
async function waitForLoad(tabId) {
  const start = Date.now();
  // Chrome's own "complete" ends the wait at once; the 150 ms check stays for anything it misses.
  let loaded;
  const signal = new Promise((resolve) => (loaded = resolve));
  const listen = (id, info) => id === tabId && info.status === "complete" && loaded();
  chrome.tabs.onUpdated.addListener(listen);
  try {
    await settle();
    while (Date.now() - start < 12000) {
      const tab = await chrome.tabs.get(tabId);
      if (tab.status === "complete") {
        await settle();
        return;
      }
      await Promise.race([signal, sleep(150)]);
    }
  } finally {
    chrome.tabs.onUpdated.removeListener(listen);
  }
}
export async function detachAll() {
  for (const [tabId, state] of [...attached]) await detachSession(tabId, state);
}

/** A terminal task must leave a visible modal available for manual dismissal. */
export async function releaseTab(tabId) {
  if (attached.get(tabId)?.dialog) return false;
  await detachSession(tabId);
  return true;
}

// One Chrome tab group per task for the tabs Rove opens. Grouping is cosmetic: a failure never reaches the task.
const taskGroups = new Map();
const GROUP_COLORS = ['green', 'cyan', 'blue', 'purple', 'orange', 'pink'];
export async function groupTab(key, tabId) {
  if (!option('groupTabs') || !chrome.tabs?.group) return;
  try {
    const tab = await chrome.tabs.get(tabId);
    let groupId = taskGroups.get(key);
    if (groupId !== undefined) {
      const existing = await chrome.tabGroups.get(groupId).catch(() => null);
      if (!existing || existing.windowId !== tab.windowId) groupId = undefined;
    }
    const created = groupId === undefined;
    groupId = await chrome.tabs.group(created ? { tabIds: [tabId], createProperties: { windowId: tab.windowId } } : { tabIds: [tabId], groupId });
    taskGroups.set(key, groupId);
    if (created)
      await chrome.tabGroups.update(groupId, { title: 'Rove', color: GROUP_COLORS[(taskGroups.size - 1) % GROUP_COLORS.length], collapsed: false });
  } catch (error) {
    console.warn('[Rove tab group]', errorMessage(error));
  }
}
/** The task is over. Its tabs stay grouped for the user to review or close. */
export function forgetGroup(key) { taskGroups.delete(key); }

/** Attach before model I/O, keeping the MV3 service worker alive for the run.
 * An omitted target may create a blank starter tab if no ordinary tab exists.
 * The caller owns serial execution, tab leases and release after terminal persistence.
 */
export async function prepareRun(tabId, claimTab = (_tabId, _info) => {}) {
  let tab, created = false;
  if (tabId === null) {
    tab = await createTab('about:blank');
    starterTabs.add(tab.id);
    claimTab(tab.id, {created:true});
    await attach(tab.id, true, true);
    return {tabId:tab.id,url:tab.url||'',title:tab.title||''};
  }
  try { tab = await ensureTab(tabId); }
  catch(error) {
    if(tabId !== undefined && tabId !== null)throw error;
    tab = await createTab('about:blank');
    starterTabs.add(tab.id);
    created = true;
  }
  claimTab(tab.id, created ? {created:true} : undefined);
  // Hidden tabs answer debugger commands, and initializeSession keeps them rendering,
  // so a task no longer has to switch to its tab. Only the opt-out restores that.
  if (!option('backgroundTabs')) await chrome.tabs.update(tab.id, {active:true});
  await attach(tab.id, true, true);
  return {tabId:tab.id,url:tab.url||'',title:tab.title||''};
}
let tabsTimer;
function broadcastTabs() {
  clearTimeout(tabsTimer);
  tabsTimer=setTimeout(()=>listTabs().then(tabs=>notice('tabs',tabs)).catch(error=>notice('browser_notice',{event:'error',message:errorMessage(error)})),150);
}
chrome.tabs.onCreated.addListener(broadcastTabs);
chrome.tabs.onRemoved.addListener(tabId=>{starterTabs.delete(tabId);broadcastTabs();});
chrome.tabs.onActivated.addListener(broadcastTabs);
chrome.tabs.onUpdated.addListener((id,info)=>{if(info.url || info.status==='complete' || info.title)broadcastTabs();});
