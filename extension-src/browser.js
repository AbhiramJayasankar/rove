/* Browser-only privileged controller. No endpoint keys, transport, or UI state. */
import { hostOf } from "../shared/siteRules";
import { isNamedRef, LINK, NAMED_REF, SEEN_AT } from "../shared/actionNotes";
import { fillDate } from "./dates";
import { createNetworkClaims } from "./network";
import { createPageLogs } from "./pagelogs";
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
const softCdp = (tabId, method, params, sessionId) => cdp(tabId, method, params, sessionId, {soft: true});
/** Chrome's Network events, counted per tab and session. Never send Network.enable or Network.disable directly. */
const network = createNetworkClaims(softCdp);
/** browser_logs. It reads the user's live settings and does nothing while the tool is off. */
const logs = createPageLogs(softCdp, () => readOptions(), network);
chrome.storage?.onChanged?.addListener((changes, area) => {
  if (area === 'local' && changes.settings) logs.settingsSaved(changes.settings.newValue);
});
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
/** Whether Rove controls any tab right now, or is about to. */
export function controlsTabs() {
  return attached.size > 0;
}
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
  if (tabId !== undefined && tabId !== null) {
    tab = await chrome.tabs.get(Number(tabId));
    // A tab a page has only just opened has no address of its own until its page answers.
    for (const until = Date.now() + 5000; !canControlTab(tab) && canControl(tab.pendingUrl) && Date.now() < until; tab = await chrome.tabs.get(tab.id)) await sleep(50);
  }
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
  clearTimeout(state.cast?.timer);
  logs.forget(tabId);
  network.forget(tabId);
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
async function capJpeg(base64, share = 1) {
  if (lastScaled?.input === base64 && lastScaled.share === share) return lastScaled.output;
  const output = await scaleJpeg(base64, share);
  lastScaled = output.data === base64 ? undefined : { input: base64, share, output };
  return output;
}
async function scaleJpeg(base64, share) {
  const size = jpegDimensions(base64);
  const scale = imageScale(size.width, size.height) * share;
  // A pixel or two over (rounding in Chrome's own scaling) is not worth another encode.
  if (scale > 0.98) return { data: base64, size };
  if (Date.now() < scalingStuckUntil) return { data: base64, size };
  const width = Math.max(1, Math.floor(size.width * scale)), height = Math.max(1, Math.floor(size.height * scale));
  // Chrome decodes and encodes pictures through Blobs, which wait for good when its Blob storage jams.
  // Better a large picture than a stuck task; the next captures skip the wait for a while.
  let timer;
  const stuck = new Promise((resolve) => { timer = setTimeout(() => {
    scalingStuckUntil = Date.now() + 60000;
    resolve({ data: base64, size });
  }, 3000); });
  return Promise.race([drawJpeg(base64, size, width, height), stuck]).finally(() => clearTimeout(timer));
}
let scalingStuckUntil = 0;
async function drawJpeg(base64, size, width, height) {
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
  // First, because Runtime.enable replays what the page has already logged.
  await logs.start(tabId, sessionId);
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
// A wait runs beside the tab's other actions, so two of them can find it unattached at once: the second
// would take Chrome's "already attached" for a lost session and reset it under the first.
const attaching = new Map();
async function attach(tabId, verify = false, recover = false) {
  while (attaching.has(tabId)) await attaching.get(tabId).catch(() => {});
  const attached = attachNow(tabId, verify, recover);
  attaching.set(tabId, attached);
  try {
    return await attached;
  } finally {
    if (attaching.get(tabId) === attached) attaching.delete(tabId);
  }
}
async function attachNow(tabId, verify, recover) {
  const cached = attached.get(tabId);
  if (cached) {
    // Probe in the browser process, not the renderer. A JavaScript modal must
    // neither block preflight nor hide a disconnected, cached dialog session.
    try {
      if (verify) await cdp(tabId, 'Target.getTargetInfo');
      await logs.sync(tabId, cached);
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
    watches: new Set(),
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
  logs.event(source, method, params);
  if (method === "Page.screencastFrame") {
    drewFrame(source.tabId, state, params);
  } else if (method.startsWith("Network.")) {
    if (!source.sessionId) for (const watch of state.watches) watch.saw(method, params); // Other sessions count their requests from the same numbers.
  } else if (method === "Page.javascriptDialogOpening") {
    // An answer given ahead of time (see browser_dialog): Chrome cancels dialogs in background tabs
    // almost at once, so Rove answers this one itself, the way the model already decided.
    const ahead = state.dialogAnswer;
    if (ahead && Date.now() < ahead.until && ahead.type === params.type && hostOf(ahead.url ?? "") === hostOf(params.url ?? "")) {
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
    if (state.dialog && !state.answeringDialog) state.dismissedDialog = { url: state.dialog.url, type: state.dialog.type, message: String(state.dialog.message || "").slice(0, 400), at: Date.now() };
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
    network.forget(source.tabId, params.sessionId);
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
      if (!sessionId) state.rootFrame = result.frameTree.frame.id;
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
// used while its row still shows the same item, although it may have changed a little since (an amount, a
// state); an older one only while the element still shows exactly what the model was told it was.
const RECYCLED = "let was=globalThis.__roveSeen?.get(el);if(was?.told&&was.told.reply!==globalThis.__roveReply)was=was.told;if(was){const now=globalThis.__roveNow(el);if((now.name!==was.name||now.row!==was.row)&&(was.turn!==globalThis.__roveTurn||!globalThis.__roveAlike(was.row||was.name,now.row||now.name)))throw new Error('Element reference is stale: it now shows '+JSON.stringify((now.name||now.row).slice(0,80))+', not what it showed when you read it. Take a fresh snapshot.');}";
/** Which reply of the model the action under way in a tab belongs to. */
const replies = new Map();
const inReply = (tabId) => `globalThis.__roveReply=${JSON.stringify(replies.get(tabId) ?? "")};`;
async function elementOperation(tabId, frameId, ref, body, extra = {}) {
  const frame = await frameContext(tabId, frameId);
  const expression = `(async()=>{${inReply(tabId)}const ref=${JSON.stringify(ref)},args=${JSON.stringify(extra)};const el=globalThis.__roveRefs?.get(ref);if(!el||!el.isConnected)throw new Error('Element reference is stale or belongs to another frame. Take a fresh snapshot.');${extra.again ? "" : RECYCLED}${body}})()`;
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
  // Rove's own looks (what is new, what a row holds) are no turn: refs from the model's last read stay as they were.
  const turn = (globalThis.__roveTurn = (globalThis.__roveTurn ?? 0) + (options.onlyNew || options.inRow ? 0 : 1));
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
  // Whether a row still shows the same item: most of its words are the same. Small numbers do not count (an
  // amount or a countdown changes in place).
  globalThis.__roveAlike = (was, now) => {
    const words = (text) => (text.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}_.-]*/gu) ?? []).filter((word) => !/^\d{1,2}$/.test(word));
    const before = new Set(words(was)), after = new Set(words(now));
    return !before.size || [...before].filter((word) => after.has(word)).length * 2 > before.size;
  };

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
    if (options.onlyNew && globalThis.__roveBefore?.get(el) === globalThis.__roveSig?.(el)) return false;
    if (options.inRow) { let n = el; while (n && n !== globalThis.__roveRow) n = n.parentNode || n.host; if (!n) return false; }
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
  const orders = (globalThis.__roveOrders ??= new Map()), kind = `${options.viewportOnly} ${!!options.onlyNew} ${!!options.inRow} ${query}`;
  const POPUP = "[role=listbox],[role=menu],[role=dialog],[role=alertdialog],[aria-modal=true],dialog[open],[popover]";
  const inPopup = (el) => { for (let n = el; n; n = n.getRootNode().host) if (n.closest(POPUP)) return true; return false; };
  const before = globalThis.__roveView;
  const showing = listed.filter(({ inView }) => inView);
  const opened = new Set(showing.filter(({ el }) => before?.y === scrollY && !before.seen.has(el)));
  if (opened.size * 2 > showing.length) opened.clear(); // Another view altogether, not something that opened over this one.
  if (!query && !options.viewportOnly && !options.onlyNew && !options.inRow) globalThis.__roveView = { y: scrollY, seen: new WeakSet(showing.map(({ el }) => el)) };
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
      (is("aria-selected") || (is("role", "option") && is("aria-checked"))) && "selected",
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
    if (!parts.has(control) || control.el.localName === "summary" || control.el.matches("[aria-label],[aria-labelledby],[title]")) return label; // The links in a summary are most of what it says.
    const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    for (const inner of parts.get(control)) {
      const said = clean(inner.innerText);
      if (said) text = text.replace(new RegExp(`(?<![\\p{L}\\p{N}])${esc(said)}(?![\\p{L}\\p{N}])`, "u"), "");
    }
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
    const seen = { turn, name: at === el ? label : name(at), row: rows.get(box) }, prior = shown.get(at);
    // What an action's result says about a control counts from the model's next reply on: calls sent along with
    // that action were decided by what the model saw before.
    shown.set(at, options.onlyNew && prior ? { ...prior, told: { ...seen, reply: globalThis.__roveReply } } : seen);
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
    const ariaChecked = /^(true|false)$/.test(el.getAttribute("aria-checked")) ? el.getAttribute("aria-checked") : also?.getAttribute("aria-checked");
    if ("checked" in el) item.checked = el.checked;
    else if (/^(true|false)$/.test(ariaChecked)) item.checked = ariaChecked === "true";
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
  // A query looks through the text as well: the lines that hold it, each with the ones beside it. A
  // negative offset counts from the end, and one past the end gives the last part, not nothing.
  const textPart = () => {
    if (options.searchText && sought.length) {
      const lines = text.split("\n").map(clean).filter(Boolean), said = lines.map((line) => line.toLowerCase());
      let hits = said.flatMap((line, i) => (line.includes(query) ? [i] : []));
      if (!hits.length) hits = said.flatMap((line, i) => (sought.every((word) => line.includes(word)) ? [i] : []));
      const out = [];
      let used = 0, last = -1, places = 0;
      for (const hit of hits) {
        const from = Math.max(last + 1, hit - 1), part = lines.slice(from, hit + 2).map((line) => cut(line, 400));
        const size = part.join("\n").length;
        if (used + size > 3000 && out.length) break;
        if (last >= 0 && from > last + 1) out.push("…");
        out.push(...part);
        used += size;
        last = Math.max(last, hit + 1);
        places++;
      }
      return { text: out.join("\n"), textOffset: 0, textLength: text.length, textFound: hits.length, textShown: places, hasMoreText: false };
    }
    const { textOffset, textLimit } = options;
    const from = textOffset < 0 ? Math.max(0, text.length + textOffset) : textOffset >= text.length && textOffset ? Math.max(0, text.length - textLimit) : textOffset;
    return { text: text.slice(from, from + textLimit), textOffset: from, textLength: text.length, hasMoreText: from + textLimit < text.length };
  };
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
    ...textPart(),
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
    searchText: !!args.query && args.textOffset === undefined && args.textLimit === undefined,
  };
  for (const [key, min, max] of [
    ["textOffset", Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER],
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
// A control can also be given the way a snapshot lists it, as button "Send order" or just "Send order",
// so an app that knows a page can act on it without reading it first. It must be the only match.
const NAME_WAIT = 3000;
/** Every control the page lists for a query, not just the first page of them: a name must be the only one. */
async function allMatching(tabId, frameId, query) {
  const found = [];
  for (let page = 0; page < 10; page++) {
    const { elements, totalElements } = await snapshot(tabId, frameId, { query, elementLimit: 200, elementOffset: found.length, textLimit: 0 });
    found.push(...elements);
    if (!elements.length || found.length >= totalElements) return found;
  }
  throw new Error(`Too many controls match ${JSON.stringify(query)} to tell which one is meant. Use a ref from a snapshot.`);
}
async function refByName(tabId, frameId, wanted) {
  const [, role, raw] = NAMED_REF.exec(wanted);
  const name = raw.replace(/\\(["\\])/g, "$1").replace(/\s+/g, " ").trim();
  if (!name) throw new Error(`Empty control name in ${wanted.trim()}.`);
  // Snapshots cut a long name short and end it with "…": what is left of it is enough here too.
  const has = (listed, how) => {
    const text = listed.toLowerCase(), sought = name.toLowerCase();
    const prefix = text.slice(0, -1).trimEnd();
    return text[how](sought) || (text.endsWith("…") && !!prefix && sought.startsWith(prefix));
  };
  const lower = name.toLowerCase();
  for (const until = Date.now() + NAME_WAIT; ; await sleep(150)) {
    const found = (await allMatching(tabId, frameId, name.replace(/…$/, "").trim()).catch((error) => {
      if (Date.now() >= until) throw error; // The page is being replaced: look again.
      return [];
    })).filter((element) => has(element.name, "includes") && (!role || element.role.toLowerCase() === role.toLowerCase()));
    const exact = found.filter((element) => {
      const elName = element.name.toLowerCase();
      const prefix = elName.slice(0, -1).trimEnd();
      return elName === lower || (elName.endsWith("…") && !!prefix && lower.startsWith(prefix));
    });
    const matches = exact.length ? exact : found;
    if (matches.length === 1) return matches[0].ref;
    if (matches.length > 1)
      throw new Error(`${matches.length} controls match ${wanted.trim()}: ${matches.slice(0, 8).map((element) => `[${element.ref}] ${element.role} ${JSON.stringify(element.name.slice(0, 80))}`).join(", ")}. Use the ref of the one you mean.`);
    if (Date.now() >= until) throw new Error(`No control matches ${wanted.trim()}. Take a snapshot to see what the page offers.`);
  }
}
async function withNamedRefs(tabId, args) {
  const named = isNamedRef;
  const next = { ...args };
  for (const [key, frameId] of [["ref", args.frameId], ["submit", args.frameId], ["fromRef", args.frameId], ["toRef", args.toFrameId || args.frameId]])
    if (named(args[key])) next[key] = await refByName(tabId, frameId, args[key]);
  if (Array.isArray(args.fields) && args.fields.some((field) => named(field?.ref))) {
    next.fields = [];
    for (const field of args.fields) next.fields.push(named(field?.ref) ? { ...field, ref: await refByName(tabId, args.frameId, field.ref) } : field);
  }
  return next;
}
// Runs in the page (isolated world) for a pointer action on a ref. With args.check (clicks), it
// refuses a disabled element and hit-tests the target: a click that would land on a cookie banner,
// modal or sticky bar fails with the element that covers it instead of silently clicking that.
// Points inside the element (centre first) are tried so a partly covered element still works.
// An element in view is not scrolled (one in a frame is, since the frame itself may be out of view): it is quicker, and a list that reuses its rows would put another
// item in it. One that has to be scrolled to is checked again afterwards for the same reason. Scrolling is
// instant; the page's own scroll handlers get two frames, or 50 ms in a tab that is not being drawn.
const IS_DISABLED = "const isOff=n=>{if(n.disabled||n.matches?.(':disabled'))return true;for(let c=n;c;c=c.parentElement||c.getRootNode?.()?.host)if(c.getAttribute?.('aria-disabled')==='true')return true;return false;};";
// Ensure the target itself (or a descendant / enclosing contenteditable host) actually received focus before typing.
const FOCUS_CHECK = "let a=document.activeElement;while(a?.shadowRoot?.activeElement)a=a.shadowRoot.activeElement;let focused=!!(a&&a.isContentEditable&&a.contains(el));for(let c=a;!focused&&c;c=c.parentNode||c.host)if(c===el)focused=true;if(!focused)throw new Error(a&&a!==document.body?'The page moved the focus to another field, so nothing was typed here. Take a fresh snapshot and type in the one it opened.':'This element takes no text: it cannot be focused.');";
const REF_POINT = `${IS_DISABLED}
const up=n=>n.parentNode||n.host;
const within=(n,of)=>{for(;n;n=up(n))if(n===of)return true;return false;};
const deep=(x,y)=>{let root=document,hit=null;for(let i=0;i<20;i++){const h=root.elementFromPoint(x,y);if(!h||h===hit)break;hit=h;if(!h.shadowRoot)break;root=h.shadowRoot;}return hit;};
// What is around the element counts only where it speaks for it: a link around the picture that stands for it, or
// one that takes the clicks itself. Any other box there means the element is clipped or covered at that point.
const spokenFor=!el.matches('a[href],button,input,select,textarea,summary,[role],[tabindex],[contenteditable]')||getComputedStyle(el).pointerEvents==='none';
const fits=h=>!!h&&(within(h,el)||(h.closest&&h.closest('label')?.control===el)||(spokenFor&&within(el,h)&&!!h.matches('a[href],button,label,summary,[onclick],[role=button],[role=link],[role=menuitem],[role=option],[role=tab],[role=checkbox],[role=radio],[role=switch]')));
const look=()=>{const b=el.getBoundingClientRect();const left=Math.max(b.left,0),top=Math.max(b.top,0),right=Math.min(b.right,innerWidth),bottom=Math.min(b.bottom,innerHeight),w=right-left,h=bottom-top;
if(w>0&&h>0)for(const [fx,fy] of [[.5,.5],[.25,.5],[.75,.5],[.5,.25],[.5,.75],[.2,.2],[.8,.8],[.2,.8],[.8,.2]]){const x=left+w*fx,y=top+h*fy;if(fits(deep(x,y)))return {b,x,y};}
return {b,left,top,w,h};};
if(args.check&&isOff(el))throw new Error('Element is disabled. Complete what the page still needs (or wait for it to become enabled), then take a fresh snapshot.');
let at=look();
const whole=at.b.top>=0&&at.b.left>=0&&at.b.bottom<=innerHeight&&at.b.right<=innerWidth;
if(at.x===undefined||window!==window.top||(!whole&&at.b.height<=innerHeight&&at.b.width<=innerWidth)){
let was=globalThis.__roveSeen?.get(el);if(was?.told&&was.told.reply!==globalThis.__roveReply)was=was.told;
el.scrollIntoView({block:'center',inline:'center',behavior:'instant'});const to=el.getBoundingClientRect();
if(at.b.x!==to.x||at.b.y!==to.y){await Promise.race([new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))),new Promise(r=>setTimeout(r,400))]);
if(!el.isConnected)throw new Error('The page replaced this element while it was scrolled into view, so nothing was clicked. Take a fresh snapshot: it is in view now.');
if(was){const now=globalThis.__roveNow(el);if(now.name!==was.name||now.row!==was.row)throw new Error('The list reused this element for another item while it was scrolled into view: it now shows '+JSON.stringify((now.row||now.name).slice(0,80))+', so nothing was clicked. Take a fresh snapshot: the item you want should be in view now.');}}
at=look();}
const b=at.b;if(!b.width||!b.height)throw new Error('Element is not visible');
if(!args.check)return {x:b.x+b.width/2,y:b.y+b.height/2};
if(at.x!==undefined)return {x:at.x,y:at.y,link:el.closest('a[href]')?.href};
if(at.w<=0||at.h<=0)throw new Error('Element is outside the viewport after scrolling. Scroll it into view or take a fresh snapshot.');
const cover=deep(at.left+at.w/2,at.top+at.h/2);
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
  /** From a point in a frame to one in the page around it, however the frame is scaled or turned. */
  const addOwner = async (frameId, parentSessionId) => {
    const inside = await evaluate(tabId, await frameContext(tabId, frameId), "[innerWidth,innerHeight]").catch(() => null);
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
    const [x0, y0, x1, y1, , , x3, y3] = box.model.content;
    const [w, h] = inside?.[0] && inside[1] ? inside : [x1 - x0, y3 - y0];
    [x, y] = [x0 + ((x1 - x0) * x) / w + ((x3 - x0) * y) / h, y0 + ((y1 - y0) * x) / w + ((y3 - y0) * y) / h];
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
  // What the frame shows at this point can still lie under something of the page around it.
  if (check && frame.parentId) {
    const cover = await evaluate(tabId, await frameContext(tabId), `(()=>{let h=document.elementFromPoint(${x},${y});while(h?.shadowRoot){const inner=h.shadowRoot.elementFromPoint(${x},${y});if(!inner||inner===h)break;h=inner;}
return !h?'nothing, as this part of the frame is out of view':/^I?FRAME$/.test(h.tagName)?null:'<'+h.tagName.toLowerCase()+(h.id?'#'+h.id:'')+'>'+((h.getAttribute('aria-label')||h.innerText||'').trim()?' ("'+(h.getAttribute('aria-label')||h.innerText).replace(/\\s+/g,' ').trim().slice(0,80)+'")':'');})()`).catch(() => null);
    if (cover) throw new Error(`Element is covered by ${cover}, on the page around its frame, so the click would land on that instead. Close it, or scroll the page, then take a fresh snapshot.`);
  }
  return { x, y, link: result.link };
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
      // What is there: the link says which new tab is its own, and the name tells the model what it hit.
      `(()=>{let el=document.elementFromPoint(${point.x},${point.y});while(el?.shadowRoot){const inner=el.shadowRoot.elementFromPoint(${point.x},${point.y});if(!inner||inner===el)break;el=inner;}
const on=el?.closest('a[href],button,input,select,textarea,summary,label,[role],[onclick]')||el;
const name=on&&(on.getAttribute('aria-label')||(/^(INPUT|TEXTAREA|SELECT)$/.test(on.tagName)?on.name||on.placeholder:on.innerText)||on.title||on.alt||'').replace(/\\s+/g,' ').trim().slice(0,60);
return {width:innerWidth,height:innerHeight,devicePixelRatio,link:el?.closest('a[href]')?.href,hit:on&&!/^(HTML|BODY|IFRAME|FRAME)$/.test(on.tagName)?(on.getAttribute('role')||{A:'link'}[on.tagName]||on.tagName.toLowerCase())+(name?' '+JSON.stringify(name):''):undefined};})()`,
    );
    point.link = viewport.link;
    point.hit = viewport.hit;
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
const PUNCT = {
  ".": ["Period", 190], ",": ["Comma", 188], "-": ["Minus", 189], "=": ["Equal", 187], "+": ["Equal", 187],
  "/": ["Slash", 191], ";": ["Semicolon", 186], "'": ["Quote", 222], "[": ["BracketLeft", 219],
  "]": ["BracketRight", 221], "\\": ["Backslash", 220], "`": ["Backquote", 192],
};
/** "ArrowDown*3 Enter" is four keys. A space on its own is the space bar. */
export function keySequence(value) {
  const parts = String(value).trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return ["Space"];
  const keys = parts.flatMap((part) => {
    const [, key, times] = /^(.+?)\*(\d+)$/.exec(part) ?? [, part, 1];
    const n = Number(times);
    if (n < 1 || n > 100) throw new Error("Press 1 to 100 keys at a time.");
    return Array(n).fill(key);
  });
  if (!keys.length || keys.length > 100) throw new Error("Press 1 to 100 keys at a time.");
  return keys;
}
async function pressKey(tabId, key, sessionId) {
  const rawKey = String(key);
  const parts = rawKey === "+" ? ["+"] : rawKey.endsWith("++") ? [...rawKey.slice(0, -2).split("+"), "+"] : rawKey.split("+");
  const raw = parts.pop();
  let modifiers = 0;
  for (const part of parts) {
    const bit = { Alt: 1, Control: 2, Ctrl: 2, Meta: 4, Command: 4, Shift: 8 }[
      part
    ];
    if (!bit) throw new Error(`Unknown key modifier: ${part}`);
    modifiers |= bit;
  }
  const letter = raw.length === 1 && /[a-z]/i.test(raw);
  const punct = raw.length === 1 ? PUNCT[raw] : undefined;
  const shiftedLetter = letter && (modifiers & 8);
  const definition =
    keyDefinitions[raw] ||
    (raw.length === 1
      ? [
          shiftedLetter ? raw.toUpperCase() : raw,
          letter
            ? `Key${raw.toUpperCase()}`
            : /\d/.test(raw)
              ? `Digit${raw}`
              : punct ? punct[0] : raw,
          punct ? punct[1] : raw.toUpperCase().charCodeAt(0),
          shiftedLetter ? raw.toUpperCase() : raw,
        ]
      : undefined);
  if (!definition) throw new Error(`Unsupported key: ${raw}`);
  const [value, code, keyCode, text] = definition;
  const macSelectAll = (modifiers & 4) && !(modifiers & 11) && value.toLowerCase() === "a";
  const unmodifiedText = shiftedLetter ? raw.toLowerCase() : text;
  const params = {
    key: macSelectAll ? "a" : value,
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
      ...(macSelectAll
        ? { commands: ["selectAll"] }
        : text && !(modifiers & 7)
          ? { text, unmodifiedText }
          : {}),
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
const advancedTool = globalThis.__ROVE_STORE__ ? null : async function (action, tabId, args, guard) {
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
  if (args.method === "Page.navigate") {
    const refusal = typeof args.params?.url === "string" ? guard?.refusal?.(args.params.url) : undefined;
    if (refusal) throw refusal;
    if (!canControl(args.params?.url))
      throw new Error("Navigation target is restricted.");
  }
  if (args.method === "Page.navigateToHistoryEntry")
    throw new Error(
      "Use browser_navigate with direction so the destination can be checked.",
    );
  return await cdp(tabId, args.method, args.params || {}, args.sessionId);
};

// ---------- Site rules at the point of action ----------
// The caller checks the user's site rules before it queues an action, but the tab can move on while the
// action waits its turn, and a page can hold frames from other sites. So the documents are looked at
// again right before anything is done to them, and every result says which documents it comes from.
/** Actions that only look. What they saw is checked afterwards. */
const LOOKS_ONLY = new Set(["browser_logs", "browser_snapshot", "browser_screenshot", "browser_wait_for", "browser_webmcp_tools"]);
/** The page in the tab, and the frame an action names with every frame around it. */
async function documentsOf(tabId, args = {}) {
  const frames = await framesFor(tabId), found = new Set();
  const sessionFrame = args.sessionId ? attached.get(tabId)?.sessions.get(args.sessionId)?.frameId : undefined;
  const sessionFrames = args.sessionId ? frames.filter((frame) => frame.sessionId === args.sessionId).map((frame) => frame.id) : [];
  for (const id of [frames.find((frame) => !frame.parentId)?.id, args.frameId, args.toFrameId, sessionFrame, ...sessionFrames])
    for (let frame = frames.find((item) => item.id === id); frame && !found.has(frame); frame = frames.find((item) => item.id === frame.parentId)) found.add(frame);
  return { frames, urls: [...found].map((frame) => frame.url) };
}
/** Coordinates and the keyboard reach whatever frame is there: one from a site the rules hold back is off limits. */
async function checkFrameUnder(tabId, args, frames, guard) {
  const refused = frames.filter((frame) => frame.parentId && frame.id !== args.frameId && guard.refusal(frame.url));
  if (!refused.length) return;
  const points = [[args.x, args.y], [args.fromX, args.fromY], [args.toX, args.toY]].filter((point) => point.every(Number.isFinite));
  if (!args.ref && !points.length) {
    const focused = await softly(tabId, "(()=>{let el=document.activeElement;while(el?.shadowRoot?.activeElement)el=el.shadowRoot.activeElement;if(!/^I?FRAME$/.test(el?.tagName))return null;const b=el.getBoundingClientRect();return [b.x+b.width/2,b.y+b.height/2];})()");
    if (Array.isArray(focused)) points.push(focused);
  }
  for (const frame of points.length ? refused : []) {
    const parent = frames.find((item) => item.id === frame.parentId);
    const box = await cdp(tabId, "DOM.getFrameOwner", { frameId: frame.id }, parent?.sessionId)
      .then((owner) => cdp(tabId, "DOM.getBoxModel", { backendNodeId: owner.backendNodeId }, parent?.sessionId)).then((result) => result.model.border, () => null);
    // A frame inside a frame reports its place in the inner one, so when in doubt it counts as hit.
    if (!box || parent?.parentId || points.some(([x, y]) => x >= Math.min(box[0], box[2], box[4], box[6]) && x <= Math.max(box[0], box[2], box[4], box[6]) && y >= Math.min(box[1], box[3], box[5], box[7]) && y <= Math.max(box[1], box[3], box[5], box[7]))) throw guard.refusal(frame.url);
  }
}
/**
 * @param guard  signal: stops a wait with its task. refusal(url): the error to give when the user's site
 *               rules keep Rove off that address, or undefined.
 */
export async function perform(action, args = {}, claimTab = (_tabId, _info) => {}, requireTab = false, guard = {}) {
  let tabId;
  const claim = (id, info) => { tabId = id; return claimTab(id, info); };
  let result;
  try {
    result = await performNow(action, args, claim, requireTab, guard);
  } catch (error) {
    // A dialog's words are the page's, and while one is open the frames cannot be asked where they are.
    const asked = guard.refusal && tabId !== undefined ? attached.get(tabId) : undefined;
    for (const url of [asked?.dialog?.url, asked?.dismissedDialog?.url]) {
      const refusal = url && guard.refusal(url);
      if (refusal) throw refusal;
    }
    // The error itself can quote the page (the names of matching buttons).
    const now = guard.refusal && tabId !== undefined && attached.has(tabId) ? await documentsOf(tabId, args).catch(() => null) : null;
    for (const url of now?.urls ?? []) {
      const refusal = guard.refusal(url);
      if (refusal) throw refusal;
    }
    throw error;
  }
  if (tabId === undefined || !result || typeof result !== "object" || Array.isArray(result) || !attached.has(tabId)) return result;
  const { urls } = await documentsOf(tabId, args).catch(() => ({ urls: [] }));
  return { ...result, [SEEN_AT]: [...(result[SEEN_AT] ?? []), ...urls] };
}
async function performNow(action, args, claimTab, requireTab, guard) {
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
    return (await chrome.downloads.search({ limit: 20, orderBy: ["-startTime"] }))
      .flatMap(({ id, url, filename, state, bytesReceived, totalBytes, error }) => {
        const refused = guard.refusal?.(url);
        if (refused && /\bblock\b/.test(refused.message)) return [];
        const host = hostOf(url);
        // A data: URL is the whole file; its type is enough here.
        const shownUrl = refused
          ? (host ? `https://${host}/` : "[withheld]")
          : url.startsWith("data:") ? `${url.slice(0, 80).split(/[;,]/)[0]},…` : url;
        return [{
          id,
          url: shownUrl,
          filename: refused ? "[withheld]" : filename,
          state,
          bytesReceived,
          totalBytes,
          ...(error ? { error } : {}),
        }];
      });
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
    (await attach(tab.id, true)).hidden = !(await chrome.tabs.get(tab.id)).active && option('backgroundTabs');
    await whileWatching(tab.id, async (watch) => {
      const navigation = await cdp(tab.id, "Page.navigate", { url: args.url });
      if (navigation?.errorText)
        throw new Error(`Navigation failed: ${navigation.errorText}`);
      await waitForLoad(tab.id, watch);
    });
    return snapshot(tab.id);
  }
  if (requireTab && args.tabId == null)
    throw new Error('Agent browser actions require an explicit tabId.');
  const tab = await ensureTab(args.tabId),
    tabId = tab.id;
  claimTab(tabId);
  const fresh = !attached.has(tabId);
  (await attach(tabId, true)).hidden = !tab.active && option('backgroundTabs');
  if (guard.refusal && (!LOOKS_ONLY.has(action) || args.frameId || Object.values(args).some(isNamedRef))) {
    const { urls, frames } = await documentsOf(tabId, args);
    for (const url of urls) {
      const refusal = guard.refusal(url);
      if (refusal) throw refusal;
    }
    if (!LOOKS_ONLY.has(action) && !["browser_close_tab", "browser_history", "browser_dialog"].includes(action)) await checkFrameUnder(tabId, action === "browser_scroll" ? { ...args, x: args.x ?? 200, y: args.y ?? 200 } : args, frames, guard);
  }
  replies.set(tabId, guard.reply === undefined ? crypto.randomUUID() : typeof guard.reply === "symbol" ? (guard.reply.description ?? "") : guard.reply);
  const given = args;
  args = await withNamedRefs(tabId, args);
  // Looking a name up can take seconds, in which the tab can have gone elsewhere.
  if (guard.refusal && args !== given) for (const url of (await documentsOf(tabId, args)).urls) {
    const refusal = guard.refusal(url);
    if (refusal) throw refusal;
  }
  switch (action) {
    case "browser_snapshot":
      // A tab a page has just opened: read it once there is something to read.
      if (fresh && tab.status === "loading") await waitForLoad(tabId);
      return snapshot(tabId, args.frameId, args);
    case "browser_screenshot": {
      // A hidden tab paints no frames, so a plain capture hangs. Background mode wakes
      // its compositor instead of switching to the tab; the opt-out switches as before.
      const background = option('backgroundTabs');
      if (!tab.active && !background) {
        await chrome.tabs.update(tabId, { active: true });
        await settle();
      }
      // A page that moves on while its picture is taken would pass for the one before: take it again.
      for (let attempt = 0; ; attempt++) {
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
      // A smaller picture on request; what is asked for is a share of the usual size.
      const wanted = typeof args.scale === "number" ? Math.min(1, Math.max(0.2, args.scale)) : 1;
      const fit = imageScale(viewport.width * dpr, viewport.height * dpr);
      // Just over the cap (1280x900 is 1.152 megapixels) stays as it is, as in capJpeg.
      const scale = (fit > 0.98 ? 1 : fit) * wanted;
      const streamed = background && hidden ? await streamedPicture(tabId, viewport) : null;
      const captured = streamed ? { data: streamed } : await capture(tabId, {
        format: "jpeg",
        quality: 75,
        captureBeyondViewport: false,
        ...(background && hidden ? {} : {clip: {x:viewport.scrollX,y:viewport.scrollY,width:viewport.width,height:viewport.height,scale}}),
      }, background, hidden);
      const image = await capJpeg(captured.data, background && hidden ? wanted : 1);
      const now = (await framesFor(tabId)).find((frame) => !frame.parentId);
      if (now?.url !== rootFrame.url && attempt < 2) continue;
      const shown = await chrome.tabs.get(tabId);
      return {
        [SEEN_AT]: [rootFrame.url, now?.url].filter(Boolean),
        tabId,
        // A frame's address comes without the part after #, which Chrome's own address for the tab has.
        url: now?.url && !shown.url?.startsWith(now.url) ? now.url : shown.url,
        title: shown.title,
        viewport,
        imageSize: image.size,
        captureBounds: {x:0,y:0,width:viewport.width,height:viewport.height,pageX:viewport.scrollX,pageY:viewport.scrollY,coordinateSpace:'CSS pixels'},
        dataUrl: "data:image/jpeg;base64," + image.data,
      };
      }
    }
    case "browser_click":
      return withPageChange(tabId, args.frameId, async () => {
      const point = await pointFromArgs(tabId, args, "ref", "x", "y", args.frameId, true);
      const button = args.button || "left";
      if (!["left", "right", "middle"].includes(button))
        throw new Error("Button must be left, right, or middle.");
      await press(tabId, point, button);
      await settle(tabId);
      return { clicked: true, tabId, ...(point.hit ? { hit: point.hit } : {}), ...(point.link ? { [LINK]: point.link } : {}) };
      });
    case "browser_hover":
      return withPageChange(tabId, args.frameId, async () => {
        const point = await pointFromArgs(tabId, args);
        await deliverMove(tabId, point);
        await settle(tabId);
        return { hovered: true, tabId };
      });
    case "browser_drag": return whileDrawn(tabId, async () => {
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
      void movePointer(tabId, from);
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
          await deliverMove(tabId, {
            button: "left",
            buttons: 1,
            x: from.x + ((to.x - from.x) * step) / steps,
            y: from.y + ((to.y - from.y) * step) / steps,
          });
          await sleep(16);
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
      await settle(tabId);
      return { dragged: true, tabId };
    });
    case "browser_type": {
      if (args.submit !== true) await noteControls(tabId, args.frameId);
      let sessionId;
      if (args.ref) {
        const result = await elementOperation(
          tabId,
          args.frameId,
          args.ref,
          `el.focus();${FOCUS_CHECK}return true;`,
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
      const typed = { typed: true, characters: args.text.length, tabId };
      if (args.submit !== true) {
        await sleep(50); // Pages react to input at once, in the next task.
        const controls = await newControls(tabId, args.frameId, [args.ref]);
        return controls.length ? { ...typed, newControls: controls } : typed;
      }
      return withPageChange(tabId, args.frameId, async () => {
        await pressKey(tabId, "Enter", sessionId);
        await settle(tabId);
        return { ...typed, pressed: "Enter" };
      });
    }
    case "browser_press_key":
      return withPageChange(tabId, undefined, async () => {
        const keys = keySequence(args.key);
        for (const [i, key] of keys.entries()) {
          if (i) await sleep(30); // A widget reacts to one key before it gets the next.
          await pressKey(tabId, key);
        }
        await settle(tabId);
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
      if (args.until !== undefined) return whileDrawn(tabId, () => scrollUntil(tabId, point, String(args.until), guard.signal));
      const result = await withPageChange(tabId, undefined, async () => {
        await drawTab(tabId)?.catch(() => {});
        const before = await scrollPlace(tabId, point);
        await cdp(tabId, "Input.dispatchMouseEvent", { type: "mouseWheel", ...point });
        await settle(tabId);
        const now = await scrollStill(tabId, point);
        if (!now) return { scrolled: true, tabId };
        const moved = !before || before.x !== now.x || before.y !== now.y || before.page !== now.page;
        return {
          scrolled: moved, tabId, at: `${now.y} of ${now.end} px`, ...(now.y >= now.end - 2 ? { end: true } : {}),
          ...(moved ? {} : { note: "Nothing moved: this part is at its end, or it does not scroll here. Give x and y inside the list to scroll." }),
        };
      }, [40, 3000]);
      if (result.pageChange?.note) delete result.pageChange; // Scrolling need not change the page.
      return result;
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
        `${IS_DISABLED}if(el.tagName!=='SELECT')throw new Error('Element is not a select');if(isOff(el))throw new Error('Select is disabled.');if(!el.multiple&&args.values.length>1)throw new Error('Single-select accepts only one value.');const missing=args.values.filter(v=>![...el.options].some(o=>o.value===v));if(missing.length)throw new Error('Unknown option values: '+missing.join(', '));if(args.values.some(v=>{const o=[...el.options].find(opt=>opt.value===v);return o&&(o.disabled||o.matches?.(':disabled'));}))throw new Error('Selected option is disabled.');for(const option of el.options)option.selected=args.values.includes(option.value);el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}));return [...el.selectedOptions].map(o=>o.value);`,
        { values: args.values },
      );
      return { selected: result, tabId };
    }
    case "browser_wait_for":
      return waitForCondition(tabId, args, guard.signal);
    case "browser_fill_form": {
      if (args.submit === undefined) return withNewControls(tabId, args.frameId, () => fillForm(tabId, args), args.fields?.map?.((field) => field?.ref));
      const filled = await fillForm(tabId, args);
      if (filled.failed) return { ...filled, submitted: false };
      try { return await withPageChange(tabId, args.frameId, async () => {
        // The page may enable its button only once it has looked at what was filled in, often when the
        // field is left.
        await frameContext(tabId, args.frameId).then((frame) => evaluate(tabId, frame, "document.activeElement?.blur?.()")).catch(() => {});
        let point;
        for (const until = Date.now() + 1500; ; await sleep(50)) {
          try {
            point = await pointFromArgs(tabId, { ref: args.submit, frameId: args.frameId }, "ref", "x", "y", args.frameId, true);
            break;
          } catch (error) {
            if (!/is disabled/.test(errorMessage(error)) || Date.now() >= until)
              throw new NotSent(`The fields are filled, but the form was not sent: ${errorMessage(error)}`);
          }
        }
        await press(tabId, point); // From here on it may have been sent, so an error is not "not sent".
        await settle(tabId);
        const { note: _note, ...sent } = filled;
        return { ...sent, submitted: true, ...(point.link ? { [LINK]: point.link } : {}) };
      });
      } catch (error) {
        if (!(error instanceof NotSent)) throw error;
        return { ...filled, submitted: false, error: error.message };
      }
    }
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
      await whileWatching(tabId, async (watch) => {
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
        const refusal = guard.refusal?.(entry.url);
        if (refusal) throw refusal;
        if (!canControl(entry.url))
          throw new Error("History target is a restricted page.");
        await cdp(tabId, "Page.navigateToHistoryEntry", { entryId: entry.id });
      }
      await waitForLoad(tabId, watch);
      });
      return snapshot(tabId);
    }
    case "browser_logs":
      return logs.read(tabId, tab.url, args, guard.refusal);
    case "browser_evaluate":
    case "browser_cdp": {
      if (!advancedTool) throw new Error(`${action} is not part of this build of Rove.`);
      return advancedTool(action, tabId, args, guard);
    }
    case "browser_dialog": {
      const current = attached.get(tabId);
      const held = guard.refusal?.((current?.dialog ?? current?.dismissedDialog)?.url ?? "");
      if (held) throw held;
      if (!current?.dialog) {
        const dismissed = current?.dismissedDialog;
        if (dismissed && Date.now() - dismissed.at < 120000) {
          // Too late for this one: answer the next dialog of the same kind on this tab instead.
          current.dialogAnswer = { url: dismissed.url, type: dismissed.type, accept: !!args.accept, ...(args.promptText === undefined ? {} : { promptText: String(args.promptText) }), until: Date.now() + 120000 };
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
      // The action that opened it goes on only now: say what it did.
      await settle(tabId);
      const before = state?.lastDigest, inFrame = state?.lastFrame || undefined;
      let after = await digest(tabId, inFrame);
      if (before && (!after || after.doc !== before.doc)) {
        await waitForLoad(tabId);
        after = await digest(tabId, inFrame);
      }
      if (!before || !after) return { handled: true, tabId };
      state.lastDigest = after;
      const pageChange = describePageChange(before, after);
      const controls = pageChange.navigatedTo ? [] : await newControls(tabId, inFrame);
      if (controls.length) { delete pageChange.note; pageChange.newControls = controls; }
      return { handled: true, tabId, ...(inFrame ? { frameId: inFrame } : {}), pageChange, [SEEN_AT]: [before.url, after.url] };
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
        `(()=>{${IS_DISABLED}const el=globalThis.__roveRefs?.get(${JSON.stringify(args.ref)});if(!el||!el.isConnected)throw new Error('Stale reference');${RECYCLED}if(el.tagName!=='INPUT'||el.type!=='file')throw new Error('Element is not a file input');if(isOff(el))throw new Error('File input is disabled.');return el})()`,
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
/** A left click at a point. The move is not awaited: Chrome delivers it with the page's next frame, or
 *  right before the press that follows it, whichever comes first. */
async function press(tabId, point, button = "left") {
  void movePointer(tabId, point);
  for (const type of ["mousePressed", "mouseReleased"])
    await cdp(tabId, "Input.dispatchMouseEvent", { type, button, clickCount: 1, x: point.x, y: point.y }, point.sessionId);
}
/** Moves the pointer; settles when Chrome has delivered the move, which it does with a frame. */
function movePointer(tabId, { sessionId, ...point }) {
  return cdp(tabId, "Input.dispatchMouseEvent", { type: "mouseMoved", ...point }, sessionId, { soft: true }).catch(() => {});
}
/** A move nothing follows (a hover, a step of a drag): it counts once the page has drawn a frame. */
async function deliverMove(tabId, point) {
  await Promise.race([movePointer(tabId, point), sleep(1000)]);
}
// ---------- Drawing a background tab ----------
// Chrome draws a tab nobody can see about once a second, or not at all: scrolling, animations and menus
// that wait for a frame stand still, and a screenshot takes 3 to 4 seconds (measured in Chrome 159).
// While Chrome streams the tab's picture (a screencast), it draws the tab as if it were in front. Rove
// turns that on around its own work in a background tab, and takes its screenshots from the stream.
const DRAW_LINGER = 1500; // The screenshot after an action usually follows at once.
function drawTab(tabId) {
  const state = attached.get(tabId);
  if (!state?.hidden || state.dialog) return undefined;
  clearTimeout(state.cast?.timer);
  if (state.cast) return state.cast.ready;
  const cast = (state.cast = { frame: null, after: Infinity, seen: 0, prompt: false });
  cast.ready = (async () => {
    const view = await softly(tabId, "[innerWidth*devicePixelRatio,innerHeight*devicePixelRatio]");
    if (!Array.isArray(view)) throw new Error("The tab's size could not be read.");
    const fit = imageScale(view[0], view[1]);
    await cdp(tabId, "Page.startScreencast", { format: "jpeg", quality: 75, maxWidth: Math.round(view[0] * fit), maxHeight: Math.round(view[1] * fit) }, undefined, { soft: true, timeout: 3000 });
  })();
  cast.ready.catch(() => { if (state.cast === cast) state.cast = undefined; });
  return cast.ready;
}
/** A script whose answer Rove can do without: a slow page costs a moment, never the debugger session. */
async function softly(tabId, expression, timeout = 2500) {
  const { contextId } = await frameContext(tabId);
  const { result } = await cdp(tabId, "Runtime.evaluate", { expression, contextId, awaitPromise: true, returnByValue: true }, undefined, { soft: true, timeout });
  return result?.value;
}
function drewFrame(tabId, state, params) {
  const acknowledge = () => chrome.debugger.sendCommand({ tabId }, "Page.screencastFrameAck", { sessionId: params.sessionId }).catch(() => {});
  const cast = state.cast;
  if (!cast) return void acknowledge();
  cast.frame = params;
  if (params.metadata?.timestamp * 1000 > cast.after && ++cast.seen <= 2) cast.found?.(cast.seen);
  // Chrome sends the next picture once this one is acknowledged. The page draws at full speed either
  // way, so ten pictures a second are plenty until one is wanted.
  if (cast.prompt) acknowledge();
  else setTimeout(acknowledge, 100);
}
function restTab(tabId, linger = DRAW_LINGER) {
  const state = attached.get(tabId), cast = state?.cast;
  if (!cast) return;
  clearTimeout(cast.timer);
  const stop = () => {
    if (state.cast !== cast) return;
    state.cast = undefined;
    chrome.debugger.sendCommand({ tabId }, "Page.stopScreencast").catch(() => {});
  };
  if (linger) cast.timer = setTimeout(stop, linger);
  else stop();
}
/**
 * The tab's picture from the stream, or null. The newest frame can be one step behind the page, so the
 * page first draws three frames and then says what time it is; the second picture taken after that shows
 * everything it held (180 of 180 in a test that changed the page before each one; the first frame of a
 * new stream was out of date 7 times in 8).
 */
async function streamedPicture(tabId, viewport) {
  const state = attached.get(tabId);
  try {
    await drawTab(tabId);
    const cast = state?.cast;
    if (!cast) return null;
    cast.prompt = true;
    const drawn = await softly(tabId, "new Promise(done=>{let n=3;(function next(){n--?requestAnimationFrame(next):done(Date.now())})()})");
    if (typeof drawn !== "number") return null;
    const taken = new Promise((resolve) => {
      cast.found = (seen) => (seen === 2 ? resolve(cast.frame.data) : setTimeout(() => resolve(cast.frame.data), 100));
    });
    cast.seen = 0;
    cast.after = drawn;
    // Some Chromes send a picture only when the page changes. After a quiet moment an ordinary capture
    // is asked for as well, quick now that the tab is drawn, and whichever comes first is used.
    const plain = sleep(60).then(() => cast.seen ? new Promise(() => {}) : cdp(tabId, "Page.captureScreenshot", { format: "jpeg", quality: 75 }, undefined, { soft: true, timeout: 4000 }).then((shot) => shot.data));
    plain.catch(() => {});
    const data = await Promise.race([taken, plain, sleep(4500)]);
    if (!data) return null;
    const size = jpegDimensions(data);
    // A window resized since the stream began: its pictures no longer fit the page.
    if (Math.abs(size.width / size.height / (viewport.width / viewport.height) - 1) > 0.02) return null;
    return data;
  } catch (error) {
    if (error?.softTimeout || /screencast|could not be read/i.test(errorMessage(error))) return null;
    throw error;
  } finally {
    restTab(tabId, 0);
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
/** What has come since the last action reported on the page, so that a wait needs no read after it. */
async function sinceLastAction(tabId, frameId, withText) {
  const state = attached.get(tabId), after = await digest(tabId, frameId);
  const before = state?.lastFrame === (frameId ?? "") ? state.lastDigest : undefined;
  if (!before || !after) return {};
  const same = before.doc === after.doc;
  const controls = same ? await newControls(tabId, frameId) : [];
  const change = withText || !same ? describePageChange(before, after) : {};
  delete change.note;
  state.lastDigest = after;
  if (controls.length) change.newControls = controls;
  // What is gone was on the page before: that page's rules count as well.
  return Object.keys(change).length ? { pageChange: change, [SEEN_AT]: [before.url, after.url] } : {};
}
async function waitForCondition(tabId, args, signal) {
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
  const probe = `(()=>{const w=${JSON.stringify(wanted)};const norm=s=>String(s||'').replace(/\\s+/g,' ').toLowerCase();const all=(document.body||document.documentElement)?.innerText||'';const body=norm(all),raw=all.split('\\n').map(s=>s.replace(/\\s+/g,' ').trim()).filter(Boolean);const at=w.text?raw.findIndex(l=>norm(l).includes(norm(w.text))):-1;return {url:location.href,lines:at<0?[]:raw.slice(Math.max(0,at-1),at+6).map(l=>l.slice(0,200)),text:w.text?body.includes(norm(w.text)):true,gone:w.textGone?!body.includes(norm(w.textGone)):true,urlOk:w.url?location.href.includes(w.url):true,ready:document.readyState};})()`;
  const start = Date.now();
  let last;
  for (;;) {
    signal?.throwIfAborted(); // Before touching the tab: its task may have let go of it.
    try {
      const frame = await frameContext(tabId, args.frameId);
      last = await evaluate(tabId, frame, probe);
      if (last.text && last.gone && last.urlOk)
        return { matched: true, waited: Date.now() - start, url: last.url, tabId, ...(last.lines.length ? { lines: last.lines } : {}), ...(await sinceLastAction(tabId, args.frameId, !wanted.text)) };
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

class NotSent extends Error {}
// browser_fill_form: several fields in one step. Text goes in through native input (like browser_type);
// selects match an option's value or its visible label; checkboxes, radios and switches are clicked
// natively only when their state differs. Each field reports its own outcome; one failure does not
// stop the rest.
const FIELD_INFO = `${IS_DISABLED}const role=el.getAttribute('role')||'';const tag=el.tagName.toLowerCase();const type=(el.type||'').toLowerCase();const toggle=type==='checkbox'||type==='radio'||['checkbox','radio','switch','menuitemcheckbox'].includes(role);return {tag,type,role,toggle,checked:toggle?(type==='checkbox'||type==='radio'?el.checked:el.getAttribute('aria-checked')==='true'):undefined,editable:el.isContentEditable,disabled:isOff(el),readOnly:!!el.readOnly};`;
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
      const date = await fillDate(tabId, args, field, info, { frameContext, evaluate, pointForRef, press, pressKey, whileDrawn, sleep });
      if (date?.result) { results.push(date.result); continue; }
      if (info.readOnly) throw new Error("Field is read-only.");
      if (info.toggle) {
        const want = value === true || /^(true|yes|on|checked|1)$/i.test(String(value));
        if (info.type === "radio" && !want) {
          results.push({ ref, ok: true, checked: info.checked, note: "A radio button is cleared by choosing another one." });
          continue;
        }
        if (info.checked !== want) {
          const point = await pointForRef(tabId, args.frameId, ref, true);
          await press(tabId, point);
        }
        // Usually true at once; a page that redraws the control gets a moment.
        let after;
        for (const until = Date.now() + 300; ; await sleep(25)) {
          after = (await elementOperation(tabId, args.frameId, ref, FIELD_INFO)).result;
          if (after.checked === want || Date.now() >= until) break;
        }
        if (after.checked !== want) throw new Error(`Clicking did not ${want ? "check" : "uncheck"} it; the page may handle it differently. Inspect it with a snapshot.`);
        results.push({ ref, ok: true, checked: after.checked });
        continue;
      }
      if (info.tag === "select") {
        const { result } = await elementOperation(tabId, args.frameId, ref,
          "const want=String(args.value).trim().toLowerCase();const option=[...el.options].find(o=>o.value===args.value)||[...el.options].find(o=>o.label.trim().toLowerCase()===want||o.text.trim().toLowerCase()===want);if(!option)throw new Error('No option matches '+JSON.stringify(args.value)+'. Options: '+[...el.options].slice(0,30).map(o=>o.label||o.value).join(', '));if(option.disabled||option.matches?.(':disabled'))throw new Error('Option is disabled.');el.focus();el.value=option.value;el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}));return option.label||option.value;",
          { value: String(value) });
        results.push({ ref, ok: true, selected: result });
        continue;
      }
      const text = date?.text ?? String(value);
      if (info.tag === "input" && NATIVE_VALUE_TYPES.has(info.type)) {
        const { result } = await elementOperation(tabId, args.frameId, ref,
          "el.focus();const prev=el.value,setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;setter.call(el,args.value);const ok=el.value===args.value||(el.type==='color'&&el.value===args.value.toLowerCase())||((el.type==='range'||el.type==='number')&&el.value!==''&&Number(el.value)===Number(args.value))||(el.type==='time'&&el.value!==''&&args.value.startsWith(el.value)&&/^:00(\\.0+)?$/.test(args.value.slice(el.value.length)));if(!ok){setter.call(el,prev);throw new Error('The field did not accept '+JSON.stringify(args.value)+' (it reads '+JSON.stringify(prev)+'). Use its expected format.');}el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}));return el.value;",
          { value: text });
        results.push({ ref, ok: true, value: result });
        continue;
      }
      if (!["input", "textarea"].includes(info.tag) && !info.editable && !["textbox", "searchbox", "combobox"].includes(info.role))
        throw new Error(`A ${info.role || info.tag} is not a text field. Use browser_click for it.`);
      await elementOperation(tabId, args.frameId, ref, `el.scrollIntoView({block:'center'});el.focus();${FOCUS_CHECK}if(typeof el.select==='function')el.select();else{const r=document.createRange();r.selectNodeContents(el);const s=getSelection();s.removeAllRanges();s.addRange(r);}return true;`);
      const sessionId = frame.sessionId;
      // Select-all again with the keyboard: some editors ignore the programmatic selection.
      const platform = await chrome.runtime.getPlatformInfo();
      await pressKey(tabId, platform.os === "mac" ? "Meta+A" : "Control+A", sessionId);
      await pressKey(tabId, "Backspace", sessionId);
      if (text) await cdp(tabId, "Input.insertText", { text }, sessionId);
      // A field may format what it is given (1000 as 1,000, a phone number with spaces), but one that kept
      // only part of it, or something else, is not filled: a form must not be sent with it.
      const { result } = await elementOperation(tabId, args.frameId, ref, "const now=String('value' in el&&!el.isContentEditable?el.value:el.innerText);const bare=s=>s.normalize('NFKC').toLowerCase().replace(/[^\\p{L}\\p{N}]+/gu,'');const numeric=s=>/^[$€£¥]?\\s*-?[\\d,]+(?:\\.\\d+)?\\s*$/.test(s.trim());const num=s=>Number(s.replace(/[$€£¥,\\s]/g,''));const same=(bare(now)===bare(args.text)&&(bare(now)!==''||now.replace(/\\s+/g,'')===args.text.replace(/\\s+/g,'')))||((el.type==='number'||numeric(now))&&numeric(args.text)&&now.trim()!==''&&args.text.trim()!==''&&Number.isFinite(num(now))&&num(now)===num(args.text));return {same,value:el.type==='password'?null:now.slice(0,300)};", { text, again: true });
      if (!result.same) throw new Error(result.value === null ? "The field did not keep what was typed." : `The field shows ${JSON.stringify(result.value.slice(0, 100))}, which is not what was typed. It may limit or change what it takes.`);
      results.push({ ref, ok: true, ...(result.value === null ? { characters: text.length } : { value: result.value }) });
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
    note: failed
      ? "Some fields failed: fix those, then check the form with a snapshot before submitting."
      : "The values above were read back from the page. Your refs still work, so go on without a new snapshot.",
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
// The requests an action or a navigation starts, so Rove can wait for the answer a click asked for
// instead of reporting that nothing happened. Chrome reports requests only while this is on: from
// just before an action until its effect has been read.
const siteOf = (url) => { try { return new URL(url).hostname.split(".").slice(-2).join("."); } catch { return ""; } };
async function watchRequests(tabId) {
  const state = attached.get(tabId);
  const open = new Map();
  let claim; // Shared with browser_logs, which may have these events on for longer.
  const watch = {
    /** The page itself is being replaced: a link, a form or a redirect. */
    navigating: false,
    /** Whether an answer is still due. One from another site (analytics, adverts) counts only briefly. */
    waiting(since) {
      const now = Date.now(), elapsed = now - since;
      // A page that never reads an answer (a report it only sends) leaves its request open for good, so
      // one that has been answered counts only while more of it keeps coming.
      for (const request of open.values()) if (request.at - since < 400 && (request.own || elapsed < 500) && (!request.heard || now - request.heard < 150)) return true;
      return false;
    },
    saw(method, params) {
      if (method === "Network.requestWillBeSent") {
        if (params.type === "Document" && params.frameId === state.rootFrame) watch.navigating = true;
        if (params.type === "XHR" || params.type === "Fetch")
          open.set(params.requestId, { at: Date.now(), own: siteOf(params.request?.url) === siteOf(params.documentURL) });
      } else if (method === "Network.loadingFinished" || method === "Network.loadingFailed") open.delete(params.requestId);
      // A stream (a chat reply, live updates) has no end to wait for.
      else if (method === "Network.responseReceived" && /event-stream|ndjson/.test(params.response?.mimeType || "")) open.delete(params.requestId);
      else if ((method === "Network.responseReceived" || method === "Network.dataReceived") && open.has(params.requestId)) open.get(params.requestId).heard = Date.now();
    },
    stop() {
      // Not awaited: a page held by an alert answers only once it is closed.
      if (state?.watches.delete(watch)) void claim?.then((release) => release(), () => {});
    },
  };
  if (state && !state.dialog) {
    state.watches.add(watch);
    claim = network.acquire(tabId);
    await Promise.race([claim.catch(() => {}), sleep(3000)]);
  }
  return watch;
}
async function whileWatching(tabId, act) {
  void drawTab(tabId)?.catch(() => {});
  const watch = await watchRequests(tabId);
  try {
    return await act(watch);
  } finally {
    watch.stop();
    restTab(tabId);
  }
}
async function whileDrawn(tabId, act) {
  await drawTab(tabId)?.catch(() => {});
  try {
    return await act();
  } finally {
    restTab(tabId);
  }
}
// What an action changed on the page, so the model sees its effect without a new snapshot: URL,
// title, text lines that appeared or went away, and an open dialog. It reads the page's text only
// (an isolated-world read that does not touch snapshot refs). Changes inside frames, canvases or
// styling are not seen, and the note says so rather than claim nothing happened.
const DIGEST = `(()=>{let text=(document.body||document.documentElement)?.innerText||'';const into=root=>{for(const el of root.querySelectorAll('*'))if(el.shadowRoot){for(const part of el.shadowRoot.children)if(part.innerText)text+='\\n'+part.innerText;into(el.shadowRoot);}};into(document);globalThis.__roveDoc??=Math.random();const lines=[...new Set(text.split('\\n').map(s=>s.replace(/\\s+/g,' ').trim()).filter(s=>s.length>1&&s.length<400))].slice(0,2000);const d=[...document.querySelectorAll('dialog[open],[role=dialog],[role=alertdialog]')].find(el=>{const r=el.getBoundingClientRect();return r.width>0&&r.height>0&&getComputedStyle(el).visibility!=='hidden';});return {doc:globalThis.__roveDoc,url:location.href,title:document.title,lines,dialog:d?(d.getAttribute('aria-label')||d.innerText||'').replace(/\\s+/g,' ').trim().slice(0,160):null};})()`;
async function digest(tabId, frameId) {
  try {
    return await evaluate(tabId, await frameContext(tabId, frameId), DIGEST);
  } catch {
    return null;
  }
}
// Controls that were not there before an action, or could not be used: a menu that opened, the button a
// filled-in form enables. With their refs the model can use them without reading the page again.
const CONTROL_LIMIT = 40;
// What makes a control another one to the model: whether it can be used, its state, and a button's words.
const NOTE_CONTROLS = `(()=>{const sig=globalThis.__roveSig=el=>[el.disabled?1:0,...['aria-expanded','aria-selected','aria-checked','aria-pressed','aria-disabled'].map(key=>el.getAttribute(key)),'checked' in el?el.checked:'',el.getClientRects().length&&el.checkVisibility({visibilityProperty:true,opacityProperty:true})?1:0,el.matches('button,a,summary,[role]')&&el.childElementCount<4&&el.textContent.length<80?el.textContent.trim():''].join('|');const seen=globalThis.__roveBefore=new WeakMap();const note=root=>{for(const el of root.querySelectorAll('*'))if(el.shadowRoot){seen.set(el,sig(el));note(el.shadowRoot);}else if(el.tabIndex>=0||el.matches('a,area,button,input,textarea,select,summary,li,[role],[tabindex],[contenteditable]'))seen.set(el,sig(el));};note(document);return true;})()`;
async function noteControls(tabId, frameId) {
  await frameContext(tabId, frameId).then((frame) => evaluate(tabId, frame, NOTE_CONTROLS)).catch(() => {});
}
const controlLine = (element) => [
  `[${element.ref}] ${element.role} ${JSON.stringify(element.name.slice(0, 100))}`,
  ...(element.states ?? []), element.checked && "checked", element.disabled && "disabled",
].filter(Boolean).join(" ");
/** @param known  refs the result already speaks of. */
async function newControls(tabId, frameId, known = []) {
  try {
    const options = { textOffset: 0, textLimit: 0, elementOffset: 0, elementLimit: 120, query: "", viewportOnly: false, onlyNew: true };
    // Noted again afterwards: what is reported now is not new the next time.
    const { elements, totalElements } = await evaluate(tabId, await frameContext(tabId, frameId), `(()=>{${inReply(tabId)}const now=globalThis.__roveBefore?(${snapshotInPage.toString()})(${JSON.stringify(documentPrefix())},${JSON.stringify(options)}):{elements:[],totalElements:0};${NOTE_CONTROLS};return now;})()`);
    // Rows that all bring the same buttons (Pin, More) would fill the list: one stands for them.
    const alike = Map.groupBy(elements.filter((element) => !element.disabled && !known.includes(element.ref)), (element) => `${element.role} ${element.name}`);
    const lines = [...alike.values()].flatMap((group) => (group.length > 2 ? [`${controlLine(group[0])} and ${group.length - 1} more like it`] : group.map(controlLine)));
    const more = Math.max(0, lines.length - CONTROL_LIMIT) + (totalElements - elements.length);
    return lines.slice(0, CONTROL_LIMIT).concat(more > 0 ? [`…and ${more} more: take a snapshot to see them`] : []);
  } catch {
    return []; // The page is on its way out; what replaces it is read as a page.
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
export function describePageChange(before, after, [maxLines, maxChars] = [15, 900]) {
  if (!before || !after) return after ? { url: after.url, note: "Rove could not compare the page before and after this action." } : { note: "The page could not be read after this action (it may still be loading). Take a snapshot to see it." };
  const change = {};
  if (before.title !== after.title) change.title = after.title;
  const old = new Set(before.lines), now = new Set(after.lines);
  const added = clipLines(after.lines.filter((line) => !old.has(line)), maxLines, maxChars);
  const removed = clipLines(before.lines.filter((line) => !now.has(line)), 8, 400);
  if (added.lines.length) change.addedText = added.lines.concat(added.more ? [`…and ${added.more} more lines`] : []);
  if (removed.lines.length) change.removedText = removed.lines.concat(removed.more ? [`…and ${removed.more} more lines`] : []);
  if (after.dialog && after.dialog !== before.dialog) change.dialog = after.dialog;
  // A jump within the page (a contents link) moves the address but opens nothing: refs still work and
  // there is nothing new to read. An app that uses the # part for its pages shows other text.
  const replaced = !!before.doc && !!after.doc && before.doc !== after.doc; // A form can come back to its own address.
  if (before.url !== after.url || replaced) {
    const samePage = !replaced && before.url.split("#")[0] === after.url.split("#")[0] && !change.title && !change.addedText && !change.removedText;
    change[samePage ? "scrolledTo" : "navigatedTo"] = after.url;
  }
  if (!Object.keys(change).length)
    change.note = "No change to the page's URL, title or text. The action may have had no effect, the page may still be working, or the change is inside a frame or not textual. Check before repeating it.";
  return change;
}
/** For filling in fields: only which controls it woke up. */
async function withNewControls(tabId, frameId, act, known) {
  await noteControls(tabId, frameId);
  const result = await act();
  await sleep(50); // Pages react to input at once, in the next task.
  const controls = await newControls(tabId, frameId, known);
  return controls.length ? { ...result, newControls: controls } : result;
}
/** A line that says the answer is still on its way. */
const PROGRESS = /^(?:still |now )?(?:load|search|check|sav|send|process|fetch|updat|submitt|calculat|prepar|connect|verify|work)ing\b[^.…]{0,40}(?:…|\.{2,})$|^(?:loading|searching|please wait|one moment)\W*$/i;
const inProgress = (before, after) => (before && after ? after.lines.find((line) => PROGRESS.test(line) && !before.lines.includes(line)) : undefined);
async function withPageChange(tabId, frameId, act, limits) {
  void drawTab(tabId)?.catch(() => {});
  const [before, watch] = await Promise.all([digest(tabId, frameId), watchRequests(tabId), noteControls(tabId, frameId)]);
  let result, after, controls = [], unfinished;
  try {
    const started = Date.now();
    result = await act();
    // The action asked the server for something: its answer is what the model needs to see.
    let late = false;
    while (!watch.navigating && Date.now() - started < 1800 && watch.waiting(started)) {
      late = true;
      await sleep(40);
    }
    if (late) await sleep(60);
    after = watch.navigating ? null : await digest(tabId, frameId);
    // The page says itself that the answer is on its way ("Searching…"): the answer is the result.
    for (const until = Date.now() + 3000; !watch.navigating && Date.now() < until && before?.doc === after?.doc && inProgress(before, after); after = watch.navigating ? null : await digest(tabId, frameId)) await sleep(100);
    unfinished = inProgress(before, after);
    const replaced = before && after && before.doc !== after.doc;
    // A contents link only scrolls: the same page, showing the same text.
    const scrolled = !replaced && before && after && after.url !== before.url && after.url.split("#")[0] === before.url.split("#")[0] && after.lines.join() === before.lines.join();
    if (!after || replaced || (before && after.url !== before.url && !scrolled)) {
      // A navigation: let the new page load before reading it.
      await waitForLoad(tabId, watch);
      after = await digest(tabId, frameId);
      unfinished = inProgress(before, after);
    } else controls = await newControls(tabId, frameId);
  } finally {
    watch.stop();
    restTab(tabId);
  }
  // An action in a frame is judged by that frame. Only when the frame is gone (its link replaced the
  // whole page) is the tab's own page the answer; one that is merely not readable yet stays unknown.
  let inFrame = !!frameId;
  if (frameId && !after && !(await framesFor(tabId)).some((frame) => frame.id === frameId)) {
    inFrame = false;
    after = await digest(tabId);
  }
  const pageChange = describePageChange(before, after, limits);
  if (unfinished) pageChange.stillWorking = unfinished;
  const state = attached.get(tabId);
  if (state) Object.assign(state, { lastDigest: after ?? before, lastFrame: inFrame ? frameId : "" });
  if (controls.length) {
    delete pageChange.note;
    pageChange.newControls = controls;
  }
  return { ...result, ...(inFrame ? { frameId } : {}), pageChange, [SEEN_AT]: [before?.url, after?.url].filter(Boolean) };
}
// ---------- Scrolling ----------
/** What scrolls under a point, and how far it is. */
const SCROLLER = (point) => `let el=document.elementFromPoint(${point.x},${point.y});while(el?.shadowRoot){const inner=el.shadowRoot.elementFromPoint(${point.x},${point.y});if(!inner||inner===el)break;el=inner;}
const page=document.scrollingElement||document.documentElement;const scrolls=el=>{const s=getComputedStyle(el);return ${point.deltaX && !point.deltaY ? "el.scrollWidth>el.clientWidth+4&&/auto|scroll|overlay/.test(s.overflowX)" : "el.scrollHeight>el.clientHeight+4&&/auto|scroll|overlay/.test(s.overflowY)"};};
while(el&&el!==page&&!scrolls(el))el=el.parentElement||el.getRootNode().host;const box=el||page;`;
/** @param same  look at what was found the last time: scrolling can bring another list under the point. */
const scrollPlace = (tabId, point, same = false) => softly(tabId, `(()=>{let was=${same}?globalThis.__roveBox:undefined;if(!was?.isConnected){${SCROLLER(point)}was=globalThis.__roveBox=box;}const box=was,page=document.scrollingElement||document.documentElement;return {x:Math.round(box.scrollLeft),y:Math.round(box.scrollTop),page:Math.round(page.scrollTop),end:Math.max(0,Math.round(box.scrollHeight-box.clientHeight)),view:box.clientHeight};})()`);
/** Where it is once it stands still: pages scroll smoothly. */
async function scrollStill(tabId, point) {
  let last = await scrollPlace(tabId, point, true);
  for (let i = 0; i < 12; i++) {
    await sleep(50);
    const now = await scrollPlace(tabId, point, true);
    if (!now || (last && now.x === last.x && now.y === last.y && now.page === last.page)) return now ?? last;
    last = now;
  }
  return last;
}
const ROW = "li,tr,article,[role=row],[role=listitem],[role=article],[role=option],[role=treeitem]";
/** The rows on the page that hold all the words, the smallest that do. Marks the one asked for. */
const FIND_ROWS = (words, pick) => `(()=>{if(${pick}>0){const row=globalThis.__roveRow=globalThis.__roveRows?.[${pick}];return {count:globalThis.__roveRows?.length??0,text:row?.isConnected?row.innerText.replace(/\\s*\\n\\s*/g,' | ').replace(/\\s+/g,' ').trim().slice(0,500):undefined};}
const words=${JSON.stringify(words)};const has=el=>{const text=el.textContent.toLowerCase();return words.every(word=>text.includes(word));};
const body=document.body;if(!body||!has(body))return {count:0};
let level=[body],found=[];const seen=new Set();
while(level.length){const next=[];for(const el of level){const inner=[...el.children].filter(child=>!/^(SCRIPT|STYLE|TEMPLATE|NOSCRIPT)$/.test(child.tagName)&&has(child));if(inner.length)next.push(...inner);else{const row=el.closest(${JSON.stringify(ROW)})||el;if(!seen.has(row)&&row.checkVisibility({visibilityProperty:true})&&row.getClientRects().length){seen.add(row);found.push(row);}}}level=next;}
found=found.filter(row=>{if(row===body)return false;const text=row.innerText?.toLowerCase()??'';return words.every(word=>text.includes(word))&&(row.matches(${JSON.stringify(ROW)})||(text.length<1500&&row.querySelectorAll(${JSON.stringify(ROW)}).length<2));});globalThis.__roveRows=found.slice(0,5);const row=globalThis.__roveRow=found[0];
return {count:found.length,text:row?row.innerText.replace(/\\s*\\n\\s*/g,' | ').replace(/\\s+/g,' ').trim().slice(0,500):undefined};})()`;
async function rowsWith(tabId, words) {
  const frame = await frameContext(tabId), rows = [];
  let count = 0;
  for (let pick = 0; pick === 0 || pick < Math.min(count, 5); pick++) {
    const found = await evaluate(tabId, frame, FIND_ROWS(words, pick));
    if (!pick) count = found.count;
    if (!found.text) break;
    const { elements } = await evaluate(tabId, frame, `(${snapshotInPage.toString()})(${JSON.stringify(documentPrefix())},${JSON.stringify({ textOffset: 0, textLimit: 0, elementOffset: 0, elementLimit: 12, query: "", viewportOnly: false, inRow: true })})`);
    rows.push({ text: found.text, controls: elements.map(controlLine) });
  }
  if (rows.length) await evaluate(tabId, frame, "(()=>{const row=globalThis.__roveRows?.[0];if(row?.isConnected)row.scrollIntoView({block:'center',behavior:'instant'});})()"); // Last: a list that reuses its rows would show others in them.
  return { rows, count };
}
/** Scrolls on until a row with all the words is there, or there is no more. It never clicks. */
async function scrollUntil(tabId, point, wanted, signal) {
  const words = wanted.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length || wanted.length > 200) throw new Error("until needs the words to look for, at most 200 characters.");
  const start = Date.now(), up = point.deltaY < 0;
  let place = await scrollPlace(tabId, point), scrolls = 0, still = 0;
  for (;;) {
    signal?.throwIfAborted();
    const { rows, count } = await rowsWith(tabId, words);
    if (rows.length) return { found: true, tabId, scrolls, rows, ...(count > rows.length ? { more: `${count - rows.length} more rows on the page have these words` } : {}) };
    if (Date.now() - start > 25000 || scrolls >= 60) break;
    const step = Math.max(200, Math.round((place?.view ?? 600) * 0.9));
    await cdp(tabId, "Input.dispatchMouseEvent", { type: "mouseWheel", x: point.x, y: point.y, deltaX: 0, deltaY: up ? -step : step });
    scrolls++;
    const now = await scrollStill(tabId, point);
    // A list that loads as it goes grows a moment later; the real end stays the end.
    if (now && place && now.y === place.y && now.end === place.end && now.page === place.page) {
      if (++still >= 4) return { found: false, tabId, scrolls, reachedEnd: true, at: `${now.y} of ${now.end} px`, note: `No row has all of these words: ${words.join(", ")}. The ${up ? "start" : "end"} was reached. Try fewer or other words, or look elsewhere.` };
      await sleep(400);
    } else still = 0;
    place = now;
  }
  return { found: false, tabId, scrolls, reachedEnd: false, at: place ? `${place.y} of ${place.end} px` : undefined, note: "Not found yet, and there is more. Call it again to go on from here, or use the page's own search." };
}
/** Time for a page to react to an action. A page that is already being replaced has reacted. */
async function settle(tabId) {
  const watches = attached.get(tabId)?.watches;
  for (const until = Date.now() + 200; Date.now() < until; await sleep(Math.min(25, Math.max(0, until - Date.now()))))
    if (watches && [...watches].some((watch) => watch.navigating)) return;
}
/** How far the page is: its state, a mark that changes while it is still being built, whether scripts
 *  are still on their way, and whether it shows (almost) nothing or says it is loading. */
const READINESS = `(()=>{const body=document.body,all=document.getElementsByTagName('*').length;
const parsed=performance.getEntriesByType('navigation')[0]?.domContentLoadedEventEnd>0;
const scripts=document.readyState!=='complete'&&[...document.scripts].some(s=>s.src&&!performance.getEntriesByName(s.src).length);
let thin=false,empty=false,busy=false;
if(all<1500){const parts=[],into=root=>{for(const el of root.querySelectorAll('*'))if(el.shadowRoot){parts.push(el.shadowRoot);into(el.shadowRoot);}};into(document);const text=[body?.innerText||'',...parts.flatMap(root=>[...root.children].map(el=>el.innerText||''))].join(' ').replace(/\\s+/g,' ').trim();thin=text.length<600;
if(thin){empty=text.length<40&&document.scripts.length>0&&[document,...parts].reduce((n,root)=>n+root.querySelectorAll('a[href],button,input,select,textarea,canvas,img,video').length,0)<2;
busy=/(^|\\W)loading(\\W|$).{0,40}$|loading ?(…|\\.{3})|please wait/i.test(text)||!!document.querySelector('[aria-busy=true]');}}
return {state:document.readyState,parsed,scripts,thin,empty,busy,mark:location.href+' '+all+' '+(all<20000&&body?body.textContent.length:0)};})()`;
/** Whether something in view on a fuller page says it is loading: a results area, a spinner. Below the
 *  fold it does not count: an endless list always has a spinner at its end. */
const PART_LOADING = `(()=>{const seen=el=>{const b=el.getBoundingClientRect();return b.width>0&&b.height>0&&b.top<innerHeight&&b.bottom>0&&b.left<innerWidth&&b.right>0&&el.checkVisibility({visibilityProperty:true,opacityProperty:true});};
for(const el of document.querySelectorAll('[aria-busy=true],[role=progressbar]:not([aria-valuenow])'))if(seen(el))return true;
const said=document.evaluate("//body//*[not(self::script or self::style or self::button or self::option)]/text()[string-length(normalize-space())<40 and contains(translate(.,'LOADING','loading'),'loading')]",document,null,7,null);
for(let i=0;i<Math.min(said.snapshotLength,20);i++){const text=said.snapshotItem(i);if(/^(still )?loading\\b[^a-z]*(\\w+[^a-z]*){0,4}$/i.test(text.data.trim())&&/…|\\.\\.|^\\s*loading\\s*$/i.test(text.data)&&seen(text.parentElement))return true;}
return false;})()`;
async function partLoading(tabId) {
  return frameContext(tabId).then((frame) => evaluate(tabId, frame, PART_LOADING)).catch(() => false);
}
const LOAD_LIMIT = 12000, LATE_CONTENT_LIMIT = 2500;
/**
 * Waits until a page can be read: it has loaded and stopped changing, or it is complete apart from
 * slow pictures, frames and adverts. An app that is still fetching what it shows gets a little
 * longer, because reading an empty shell costs the model another step.
 */
async function waitForLoad(tabId, watch) {
  const start = Date.now();
  let mark, changed = start, loaded, shown = false;
  while (Date.now() - start < LOAD_LIMIT) {
    const state = attached.get(tabId);
    if (!state) return waitForTab(tabId, start);
    if (state.dialog) return; // The next read reports it.
    const tab = await chrome.tabs.get(tabId);
    const page = await frameContext(tabId).then((frame) => evaluate(tabId, frame, READINESS)).catch(() => null);
    const now = Date.now();
    if (page?.mark !== mark) {
      if (loaded) shown = true; // The page filled in after it loaded.
      mark = page?.mark;
      changed = now;
    }
    if (page) {
      const quiet = now - changed;
      const unfinished = (page.empty && !shown) || page.busy || (page.thin && !!watch?.waiting(start));
      if (page.state === "complete" && tab.status === "complete") {
        loaded ??= now;
        if (quiet >= 100 && (now - loaded >= LATE_CONTENT_LIMIT || (!unfinished && !(await partLoading(tabId))))) return;
      } else {
        loaded = undefined;
        if (page.state === "interactive" && page.parsed && !page.scripts && !unfinished && quiet >= 500) return;
      }
    } else if (tab.status === "complete" && now - changed >= 400) return; // A page that runs no scripts of ours, such as a PDF.
    await sleep(30);
  }
}
/** The same for a tab Rove is not attached to: Chrome's own loading state is all there is. */
async function waitForTab(tabId, start = Date.now()) {
  await settle();
  while (Date.now() - start < LOAD_LIMIT) {
    if ((await chrome.tabs.get(tabId)).status === "complete") return settle();
    await sleep(100);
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
