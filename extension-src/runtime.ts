import { FAMILY_TOOLS, ORCH_TOOLS, type PeerMessage } from "../shared/peers";
import { Family } from "./family";
import { Validator } from "@cfworker/json-schema";
import { AgentEngine, MAX_CONCURRENT_RUNS, askLanding, blockedLanding, contextBaseline, withheld, type Origin } from "../extension-core/agent";
import { conversationHistory, expandedRequests, historyBeforeEdit } from "../extension-core/conversation";
import { publicEvent } from "../shared/runEvents";
import { ModelCatalogue, effectiveSettings, onlyLocalModel } from "../extension-core/catalogue";
import { BUILTIN_TOOLS, getTools } from "../extension-core/tools";
import { getModelTools, resolveCall } from "../extension-core/surface";
import { APPROVED_FOR, IN_REPLY, LINK, OPENED_BY_PAGE } from "../shared/actionNotes";
import { formatPageLogs, formatSnapshot, formatTabs, isPageLogs, isSnapshot, isTabList, screenshotNote } from "../extension-core/observation";
import { injectionWarning } from "../extension-core/guards";
import { runReport, taskState } from "../extension-core/report";
import { scheduleGuide } from "../extension-core/guide";
import { parseReasoningBody, testModel } from "../extension-core/model";
import type {
  AppState,
  ModelInfo,
  RunRecord,
  Settings,
  BrowserTransport,
  BridgeStatus,
} from "../shared/types";
import { webSearch, SEARCH_PROVIDERS, SEARCH_PROVIDER_IDS, type SearchProvider } from "../extension-core/search";
import { hostOf, ruleFor, visibleTabs } from "../shared/siteRules";
import { ExtensionStore, exportJsonParts } from "./store";
import { Scheduler } from "./schedules";
import { UPDATE_ALARM, Updates, versionInFolder } from "./update";
import { McpBridge, MCP_ALARM, MCP_PORT, type McpClient } from "./mcp";
import type { Schedule } from "../extension-core/schedule";
import { ProviderStore, providerProfilesSchema, providerKeysSchema } from "./providers";
import { settingsSchema, normalizeSettings } from "./validation";
import * as schemas from "./schemas";
import { BACKUP_FORMAT } from "./schemas";
import {
  perform as performBrowser,
  listTabs,
  detachAll,
  releaseTab,
  prepareRun as prepareBrowserRun,
  configureBrowser,
  groupTab,
  forgetGroup,
  setNotifier,
  controlsTabs,
  hasPendingDialogs,
  recoverSessions,
  isBlankPage,
} from "./browser.js";

// Registered at start-up so a click that wakes the worker is not missed.
chrome.action.onClicked.addListener((tab) => {
  if (tab.id === undefined) return;
  // open() must be called inside the click, without awaiting first. Chrome handles the two calls
  // in order, so the panel is enabled for this tab before it opens.
  void chrome.sidePanel.setOptions({ tabId: tab.id, path: "index.html", enabled: true });
  void chrome.sidePanel.open({ tabId: tab.id }).catch(() => {});
});
// Registered at start-up too, so an alarm or a notification click that wakes the worker is handled.
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === MCP_ALARM) void ready.then(() => mcp.scan()).catch(() => {});
  else if (alarm.name === UPDATE_ALARM) void ready.then(() => updates.check()).catch(() => {});
  else void ready.then(() => scheduler.onAlarm(alarm.name)).catch(() => {});
});
chrome.notifications?.onClicked.addListener((notificationId) => {
  const runId = notificationId.split("|")[1];
  void chrome.notifications.clear(notificationId);
  if (runId) void chrome.tabs.create({ url: chrome.runtime.getURL(`index.html?run=${encodeURIComponent(runId)}`) });
});
const store = new ExtensionStore();
const providers = new ProviderStore();
const catalogue = new ModelCatalogue();
const attachmentsSchema = schemas.attachments;
const ports = new Set<chrome.runtime.Port>();
let apiKey = "";
const API_KEY_STORAGE_KEY = "modelApiKey";
// Web search keys, one per search API. Each is sent only to its own provider's fixed endpoint.
const SEARCH_KEYS_STORAGE_KEY = "searchApiKeys";
let searchKeys: Partial<Record<SearchProvider, string>> = {};
const searchKeysSchema = schemas.searchKeys;
function searchKeyState() {
  return Object.fromEntries(SEARCH_PROVIDER_IDS.map((id) => [id, !!searchKeys[id]])) as Record<SearchProvider, boolean>;
}
async function runWebSearch(args: Record<string, any>, signal?: AbortSignal) {
  const provider = store.settings.webSearch;
  if (!provider || provider === "off") throw new Error("Web search is off. The user can choose a search API in Settings > Tools.");
  const found = await webSearch(provider, searchKeys[provider] ?? "", { query: String(args.query ?? ""), maxResults: args.maxResults }, signal);
  // Results on sites the user blocked are dropped, so the model is never pointed at them.
  const rules = store.settings.siteRules ?? [];
  const results = found.results.filter((result) => ruleFor(rules, hostOf(result.url))?.action !== "block");
  return { ...found, results, ...(results.length < found.results.length ? { blockedResults: found.results.length - results.length } : {}) };
}
let admissions = 0;
const admitting = new Set<string>();
// Leases are deliberately not persisted: restart fails every interrupted run.
const tabLeases = new Map<number, string>();
const mcpBatchTabs = new Map<number, symbol>();
let settingsQueue = Promise.resolve();
function changeSettings<T>(job: () => Promise<T>): Promise<T> {
  const result = settingsQueue.then(job);
  settingsQueue = result.then(() => {}, () => {});
  return result;
}
let creatingBlankTabs = 0;
async function withBlankCreation<T>(creating: boolean, job: () => Promise<T>): Promise<T> {
  if (creating) creatingBlankTabs++;
  try { return await job(); } finally { if (creating) creatingBlankTabs--; }
}
function perform(...args: Parameters<typeof performBrowser>) {
  return withBlankCreation(args[0] === "browser_navigate" && !!(args[1] as Record<string, unknown> | undefined)?.newTab, () => performBrowser(...args));
}
function prepareRun(...args: Parameters<typeof prepareBrowserRun>) {
  return withBlankCreation(true, () => prepareBrowserRun(...args));
}
let tabs: BridgeStatus["tabs"] = [];
// Browser work runs in lanes: one action at a time in each tab, different tabs side by side. Work
// that names no lane (starting or releasing a task, detaching) runs alone.
const lanes = new Map<string, Promise<void>>();
let working = 0; // Actions in lanes that have not finished.
let alone = Promise.resolve();
let runKeepAlive: ReturnType<typeof setInterval> | undefined;
async function refreshTabs() {
  tabs = (await listTabs()).filter(
    (tab): tab is typeof tab & { id: number } => typeof tab.id === "number",
  );
  return tabs;
}
function enqueue<T>(job: () => Promise<T>, names?: string[]): Promise<T> {
  const before = names ? [alone, ...names.map((name) => lanes.get(name))] : [alone, ...lanes.values()];
  if (names) working++;
  const result = Promise.all(before).then(job).finally(() => { if (names) working--; });
  const done = result.then(() => {}, () => {});
  if (!names) {
    alone = done;
    lanes.clear();
  } else for (const name of names) {
    lanes.set(name, done);
    void done.then(() => { if (lanes.get(name) === done) lanes.delete(name); });
  }
  return result;
}
/** The lanes an action needs. Actions a page can answer by opening a tab also wait for each other,
 *  so the new tab is credited to the right task. Without background mode Rove switches Chrome's
 *  visible tab, which only one action can do at a time. */
function lanesFor(action: string, tabId?: number): string[] | undefined {
  if (!store.settings.backgroundTabs) return undefined;
  // Without a tab: a new one, or none at all. Anything else falls to the tab in front, which is not known yet.
  if (tabId === undefined) return action === "browser_navigate" || MCP_NO_TAB.has(action) ? [`new:${crypto.randomUUID()}`] : undefined;
  return OPENS_TABS.has(action) ? [`tab:${tabId}`, "opens-tabs"] : [`tab:${tabId}`];
}
async function releaseIdleBrowser() {
  await store.flush();
  await catalogue.flush();
  // Letting go of the browser waits for every tab, so while one is busy it is left to whoever finishes last.
  if (working) return;
  await enqueue(cleanupIdleBrowser);
}
/** The lanes of the tabs a task holds. */
function lanesOfRun(runId: string): string[] | undefined {
  return store.settings.backgroundTabs ? [`run:${runId}`, ...[...tabLeases].flatMap(([tabId, owner]) => (owner === runId ? [`tab:${tabId}`] : []))] : undefined;
}
/** The lease callback browser.js receives: claims the tab for the run and groups the tabs Rove itself opens. */
function leaseFor(runId?: string, signal?: AbortSignal) {
  return (tabId: number, info?: { created?: boolean }) => {
    signal?.throwIfAborted();
    claimTab(tabId, runId);
    if (info?.created) void groupTab(runId ?? "manual", tabId);
  };
}
const MAX_RUN_TABS = 40;
const usedLast = new Map<string, number>();
/** Keeps what the panel shows of a running task's tabs: which ones, what they show, and the one in use. */
function noteTab(runId: string, tabId: number, inUse: boolean) {
  // A tab opened a moment ago has no page yet: that it is the one in use is kept until it has.
  if (inUse) usedLast.set(runId, tabId);
  const run = engine.record(runId), tab = tabs.find((item) => item.id === tabId);
  if (!run || !tab || isBlankPage(tab.url)) return;
  const known = run.tabs?.find((item) => item.tabId === tabId);
  const next = { tabId, title: tab.title, url: tab.url };
  const current = usedLast.get(runId) ?? run.currentTab ?? tabId;
  if (known && known.title === next.title && known.url === next.url && run.currentTab === current) return;
  run.tabs = known ? run.tabs!.map((item) => (item === known ? next : item)) : [...(run.tabs ?? []), next].slice(-MAX_RUN_TABS);
  run.currentTab = current;
  broadcast("run_tabs", { id: runId, tabs: run.tabs, currentTab: run.currentTab });
}
/** Brings a tab of a task to the front, or opens its page again when the tab is gone. */
async function showRunTab(run: Pick<RunRecord, "id" | "tabs">, tabId: number) {
  const known = run.tabs?.find((item) => item.tabId === tabId);
  if (!known) throw new Error("That tab is not one of this task's tabs.");
  const tab = await chrome.tabs.get(tabId).catch(() => undefined);
  // Chrome gives the numbers of closed tabs out again after a restart.
  const site = hostOf(known.url);
  if (tab && (tabLeases.get(tabId) === run.id || (site ? hostOf(tab.url ?? "") === site : tab.url === known.url))) {
    await chrome.tabs.update(tabId, { active: true });
    await chrome.windows.update(tab.windowId, { focused: true });
    return { tabId };
  }
  if (!/^https?:/.test(known.url)) throw new Error("That tab is closed.");
  return { tabId: (await chrome.tabs.create({ url: known.url })).id };
}
function claimTab(tabId: number, runId?: string) {
  if (mcpBatchTabs.has(tabId)) throw new Error("A connected app has a batch running in this tab.");
  const owner = tabLeases.get(tabId);
  if (owner && owner !== runId && (engine.isActive(owner) || admitting.has(owner)))
    throw new Error(runId
      ? `Tab ${tabId} is owned by another task. Choose an unleased tab or navigate with newTab:true.`
      : "Rove is working in this tab right now. Its screenshots appear in the task's activity; try again when it finishes.");
  if (runId) {
    tabLeases.set(tabId, runId);
    bindTabChat(tabId, runId);
    noteTab(runId, tabId, true);
  }
}
// Which chat the side panel shows on each tab. A task binds every tab it works in; the panel binds
// the tab a chat was started or opened from. Session storage clears when Chrome restarts, so a
// reused tab ID never brings back an unrelated old chat.
const TAB_CHATS_KEY = "tabChats";
let tabChats: Record<string, string> = {};
let tabChatsWrite = Promise.resolve();
function bindTabChat(tabId: number, runId: string | null) {
  const key = String(tabId);
  if (runId === null ? !(key in tabChats) : tabChats[key] === runId) return;
  tabChats = { ...tabChats };
  if (runId === null) delete tabChats[key];
  else tabChats[key] = runId;
  const snapshot = tabChats;
  tabChatsWrite = tabChatsWrite
    .then(() => chrome.storage.session.set({ [TAB_CHATS_KEY]: snapshot }))
    .catch(() => {});
  broadcast("tab_chats", snapshot);
}
chrome.tabs.onRemoved.addListener((tabId) => {
  bindTabChat(tabId, null);
  mcpBatchTabs.delete(tabId);
  for (const [client, id] of mcpTabs) if (id === tabId) mcpTabs.delete(client);
  recentActions.delete(tabId);
  openedTabs.delete(tabId);
  surelyOpened.delete(tabId);
  headedFor.delete(tabId);
  frontBefore.delete(tabId);
});
/** Starting or continuing a chat on a tab another task is using: say so in the user's terms. */
async function prepareChat(tabId: number | undefined, runId: string) {
  try {
    return await enqueue(() => prepareRun(tabId, leaseFor(runId)), tabId === undefined || !store.settings.backgroundTabs ? undefined : [`tab:${tabId}`]);
  } catch (error) {
    if (error instanceof Error && /is owned by another task/.test(error.message))
      throw new Error("Another Rove task is working in this tab. Wait for it to finish or stop it, or choose New Tab in the tab picker.");
    throw error;
  }
}
// New Tab mode started beside an empty tab (Chrome's New Tab page): the task's first new tab is
// that tab instead of another one. Used once per message; browser.js checks it is still empty.
const blankTabs = new Map<string, number>();
function busyWithAnotherRun(tabId: number, runId?: string) {
  const owner = tabLeases.get(tabId);
  return !!owner && owner !== runId && (engine.isActive(owner) || admitting.has(owner));
}
function rememberBlankTab(runId: string, tabId: number | undefined) {
  blankTabs.delete(runId);
  if (tabId === undefined) return;
  const tab = tabs.find((item) => item.id === tabId);
  if (tab && isBlankPage(tab.url) && !busyWithAnotherRun(tabId, runId)) blankTabs.set(runId, tabId);
}
// Tabs a page opens from a tab a task is driving (a link with target=_blank, window.open) belong to
// that task straight away, so the side panel there shows the task instead of an empty chat.
// target=_blank links are noopener, so Chrome may report no opener or another one: a tab created in the same
// window while the task's action runs, or just after it, counts too. A blank tab is the user's own
// (Ctrl+T), never the page's.
type RecentAction = { runId: string; windowId?: number; started: number; until: number };
const recentActions = new Map<number, RecentAction>();
const OPENED_TAB_WINDOW_MS = 2000;
// Actions through which a page can open a tab. Reads, screenshots and navigation of the tab itself cannot.
const OPENS_TABS = new Set(["browser_click", "browser_press_key", "browser_type", "browser_select", "browser_drag", "browser_evaluate", "browser_cdp", "browser_dialog", "browser_upload", "browser_fill_form", "browser_webmcp_call"]);
const openedTabs = new Map<number, number[]>();
/** Tabs a task's page opened, as Chrome says itself (its opener) rather than by the timing rule, and where each was headed. */
const surelyOpened = new Set<number>();
const headedFor = new Map<number, string>();
/** Which tab was in front when one of those appeared. */
const frontBefore = new Map<number, number>();
function openerOf(tab: chrome.tabs.Tab): number | undefined {
  const now = Date.now();
  const live = (recent?: RecentAction) => !!recent && recent.until >= now && engine.isActive(recent.runId);
  // Chrome's opener is not always the page that opened the tab (a tab Rove created reports the tab
  // that was active then), so a mismatch falls through to the timing rule.
  const url = tab.pendingUrl || tab.url;
  // Chrome may report the active tab as opener even for tabs created by Rove or the user.
  if ((isBlankPage(url) && url !== "about:blank") || (creatingBlankTabs && (!url || isBlankPage(url)))) return undefined;
  if (typeof tab.openerTabId === "number" && live(recentActions.get(tab.openerTabId))) return tab.openerTabId;
  if (isBlankPage(url)) return undefined;
  let best: number | undefined;
  for (const [tabId, recent] of recentActions)
    if (live(recent) && recent.windowId === tab.windowId && (best === undefined || recent.started > recentActions.get(best)!.started))
      best = tabId;
  return best;
}
/** The tab in front of each window, so that a page Rove works in behind it cannot push its own new tab there. */
const inFront = new Map<number, number>();
chrome.tabs.onActivated.addListener(({ windowId, tabId }) => { inFront.set(windowId, tabId); });
async function giveBackFront(tabId: number, opener: number) {
  const before = frontBefore.get(tabId);
  frontBefore.delete(tabId);
  // Watching the page Rove works in, the user expects to follow it.
  if (!store.settings.backgroundTabs || before === undefined || before === opener || before === tabId) return;
  const tab = await chrome.tabs.get(tabId).catch(() => undefined);
  if (tab?.active) await chrome.tabs.update(before, { active: true }).catch(() => {});
}
chrome.tabs.onCreated.addListener((tab) => {
  if (typeof tab.id !== "number") return;
  const opener = openerOf(tab);
  const recent = opener === undefined ? undefined : recentActions.get(opener);
  if (opener === undefined || !recent) return;
  if (tabLeases.get(opener) !== recent.runId || busyWithAnotherRun(tab.id, recent.runId)) return;
  try {
    claimTab(tab.id, recent.runId);
    // A tab opened from one of the user's own groups stays in that group.
    if ((tab.groupId ?? -1) === -1) void groupTab(recent.runId, tab.id);
    openedTabs.set(opener, [...(openedTabs.get(opener) ?? []), tab.id]);
    const front = inFront.get(tab.windowId) ?? tabs.find((item) => item.active && item.windowId === tab.windowId)?.id;
    if (tab.active && front !== undefined) frontBefore.set(tab.id, front);
    if (tab.openerTabId === opener) {
      surelyOpened.add(tab.id);
      void giveBackFront(tab.id, opener);
    }
    if (tab.pendingUrl || tab.url) headedFor.set(tab.id, tab.pendingUrl || tab.url!);
  } catch {
    // Claiming is a convenience; the task can still pick the tab with browser_tabs.
  }
});
async function releaseRun(runId: string) {
  usedLast.delete(runId);
  blankTabs.delete(runId);
  for (const [tabId, recent] of recentActions) if (recent.runId === runId) recentActions.delete(tabId);
  forgetGroup(runId);
  for (const [tabId, owner] of tabLeases) {
    if (owner === runId) openedTabs.delete(tabId);
    if (owner === runId && await releaseTab(tabId)) tabLeases.delete(tabId);
  }
}
async function cleanupIdleBrowser() {
  if (working || mcpBatchTabs.size || Date.now() - mcpLastAction < MCP_IDLE_MS) return;
  if (!engine.activeRunIds.length && admissions === 0 && !hasPendingDialogs()) {
    await detachAll();
    tabLeases.clear();
  }
}
function tabsFor(runId?: string) {
  return tabs.map(tab => {
    const owner = tabLeases.get(tab.id);
    return { ...tab, busyWithAnotherTask: !!owner && owner !== runId && (engine.isActive(owner) || admitting.has(owner)) };
  });
}
function broadcast(type: string, data: unknown) {
  for (const port of ports) {
    try {
      port.postMessage({ type, data });
    } catch {
      ports.delete(port);
    }
  }
}
/** The saved key belongs to the saved provider's server. Discovery and tests run while another
 * address is being typed get no key unless one is typed for it, so a half-typed or mistyped
 * address never receives the credential. */
function savedKeyFor(baseUrl: string) {
  try {
    return new URL(baseUrl).origin === new URL(store.settings.baseUrl).origin ? apiKey : "";
  } catch {
    return "";
  }
}
function redact(message: string) {
  return apiKey ? message.split(apiKey).join("[redacted]") : message;
}
/** Why the user's site rules keep an action off an address, or undefined. */
function ruleRefusal(url: string, approvedPattern?: string): Error | undefined {
  const host = hostOf(url), rule = ruleFor(store.settings.siteRules ?? [], host);
  if (rule?.action === "block") return new Error(`This is on ${host}, which the user's site rules block, so nothing was done there and its content is withheld. Do not retry it or look for another way to reach this site.`);
  if (rule?.action === "ask" && rule.pattern !== approvedPattern) return new Error(`This is now on ${host}. The user's site rules say to ask before acting on or reading that site, so nothing was done there. If the task needs it, call the tool again: the user is asked then.`);
  return undefined;
}
/** What only a task's own model can use: a connected app has its own ways to ask, plan and start tasks. */
const AGENT_ONLY = ["ask_user", "update_plan", ...ORCH_TOOLS];
const currentMaxAtOnce = () => Math.max(1, Math.min(20, store.settings.maxAtOnce || MAX_CONCURRENT_RUNS));
const isTabWakeError = (error: unknown) =>
  error instanceof Error && /owned by another task|working in this tab|Invalid selected tab|tab.*closed|Cannot attach|debugger|No tab with id/i.test(error.message);
/** Match a requested model name/id against the active provider's listed models. */
async function resolveActiveProviderModel(requested: string) {
  const models = await catalogue.list(store.settings, apiKey, false);
  const needle = requested.trim().toLowerCase();
  const exact = models.find((m) => m.id.toLowerCase() === needle);
  if (exact) return { id: exact.id, modelChoice: exact.id };
  const partial = models.find((m) => m.id.toLowerCase().includes(needle) || m.name.toLowerCase().includes(needle));
  if (partial) return { id: partial.id, modelChoice: partial.id };
  const sample = models.slice(0, 8).map((m) => m.id).join(", ");
  throw new Error(
    sample
      ? `Model ${JSON.stringify(requested)} was not found on the active provider. Available models: ${sample}.`
      : `Model ${JSON.stringify(requested)} was not found on the active provider.`,
  );
}
/** Sessions that start others, search/read history, write to each other and get each other's results. */
const family: Family = new Family({
  record: (id) => engine.record(id),
  meta: (id) => engine.record(id) ?? (store.meta(id) as RunRecord | undefined),
  all: () => store.summaries().map((run) => engine.record(run.id) ?? run),
  save: (changes) => store.patchAll(changes),
  createQueued: async (record) => {
    const made = await store.createQueued(record);
    const { mail: _mail, brief: _brief, ...shown } = { ...store.meta(record.id)!, events: [] } as unknown as RunRecord;
    broadcast("run", shown); // The panel lists it while it waits.
    return made;
  },
  broadcastFields: (id, fields) => broadcast("run_fields", { id, ...fields }),
  startQueued: (run, after, check) =>
    route(
      "/api/runs",
      "POST",
      { prompt: run.prompt, tabId: null },
      false,
      check,
      {
        startedBy: run.startedBy,
        handle: run.handle,
        kind: run.kind,
        level: run.level,
        reportTo: run.reportTo,
        approvalMode: run.approvalMode,
        brief: run.brief,
        modelChoice: run.modelChoice,
      },
      undefined,
      { id: run.id, after },
    ),
  receive: (id, message) => engine.receive(id, message),
  wake: async (id, mail, check) => {
    // On in the tab it used last, if that is still there and free; retry without a tab if that tab fails.
    const last = store.meta(id)?.currentTab;
    const tabId = last !== undefined && tabs.some((tab) => tab.id === last) && !busyWithAnotherRun(last, id) ? last : null;
    try {
      return await route(`/api/runs/${id}/messages`, "POST", { message: mail[0]?.message ?? "Continue.", tabId }, false, check, undefined, mail);
    } catch (error) {
      if (tabId !== null && isTabWakeError(error)) {
        return route(`/api/runs/${id}/messages`, "POST", { message: mail[0]?.message ?? "Continue.", tabId: null }, false, check, undefined, mail);
      }
      throw error;
    }
  },
  stop: (id, message) => engine.stop(id, message ?? "Stopped by the session that started it."),
  outcome: async (id) => {
    await store.flush();
    // Of the turn that ended: what it said before the newest message is no answer to that.
    const latest = async (type: string) => { const [event] = await store.lastEvents(id, [type, "user_message"]); return event?.type === type ? event : undefined; };
    const answer = await latest("assistant"), error = await latest("error");
    const status = store.meta(id)?.status;
    return {
      ...(typeof answer?.data.content === "string" && (status === "completed" || !error) ? { answer: answer.data.content } : {}),
      ...(status === "failed" && error ? { error: String(error.data.message) } : {}),
    };
  },
  brief: (id) => store.briefFor(id),
  resolveModel: resolveActiveProviderModel,
  find: (askingId, query, limit) => store.findSessions(askingId, query, limit),
  read: (targetId, args) => store.readSession(targetId, args),
  hasNews: (id) => engine.hasNews(id),
  onlyAsked: (id) => engine.isOnlyAsked(id),
  approvalMode: (id) => engine.approvalModeFor(id) ?? engine.record(id)?.approvalMode ?? store.settings.approvalMode,
  noteError: async (id, message) => {
    broadcast("browser_notice", { event: "error", message: `${id.slice(0, 8)}: ${redact(message)}` });
  },
  freeSlots: () => Math.max(0, currentMaxAtOnce() - engine.activeRunIds.length - admitting.size),
  warn: (value) => injectionWarning(value),
  settings: () => ({
    orchestration: store.settings.orchestration,
    maxAtOnce: currentMaxAtOnce(),
    maxSessions: store.settings.maxSessions,
    maxSessionRestarts: store.settings.maxSessionRestarts,
  }),
});
function transportForRun(runId?: string): BrowserTransport {
  return {
    status: () => ({ connected: true, browser: "Chrome", tabs: tabsFor(runId) }),
    execute: (action, args, signal) => {
      if (action === "start_session") return family.start(runId ?? "", args as any);
      if (action === "find_sessions") return family.find(runId ?? "", args as any);
      if (action === "read_session") return family.read(runId ?? "", args as any);
      if (action === "message_session") return family.message(runId ?? "", args as any);
      if (action === "wait_for_sessions") return family.wait(runId ?? "", args as any, signal);
      if (action === "stop_session") return family.stop(runId ?? "", args as any);
      // Web search talks to a search API, not the browser, so it does not wait for browser work.
      if (action === "web_search") return runWebSearch(args, signal);
      const job = async () => {
        signal?.throwIfAborted();
        await store.flush(runId);
        signal?.throwIfAborted();
        if (runId && !engine.isActive(runId)) throw new Error("Run is not active.");
        let actual = args;
        if (runId && action === "browser_navigate" && args.newTab && blankTabs.has(runId)) {
          const blank = blankTabs.get(runId)!;
          blankTabs.delete(runId);
          if (!busyWithAnotherRun(blank, runId)) actual = { ...args, reuseTabId: blank };
        }
        const target = Number.isInteger(args.tabId) ? Number(args.tabId) : undefined;
        const tracks = !!runId && target !== undefined && OPENS_TABS.has(action);
        // The tab list can lag behind a tab Rove has just opened, so ask Chrome when it has no window.
        const windowId = !tracks ? undefined
          : tabs.find((tab) => tab.id === target)?.windowId ?? (await chrome.tabs.get(target!).catch(() => undefined))?.windowId;
        const tracked = tracks ? { runId: runId!, windowId, started: Date.now(), until: Infinity } : undefined;
        if (tracked) recentActions.set(target!, tracked);
        if (runId && target !== undefined) noteTab(runId, target, true);
        let result: any;
        try {
          // A run's site rules are held to here as well, where the action meets the page.
          const approved = (args as any)[APPROVED_FOR];
          result = await perform(action, actual, leaseFor(runId, signal), !!runId, {
            signal,
            ...(runId ? { refusal: (url: string) => ruleRefusal(url, approved), reply: `${runId}:${(args as any)[IN_REPLY]}` } : {}),
          });
        } finally {
          if (tracked && recentActions.get(target!) === tracked) tracked.until = Date.now() + OPENED_TAB_WINDOW_MS;
        }
        // A new tab is listed once it has a page, and Chrome says so a moment later: by then the task may be over.
        if (runId && action === "browser_navigate" && Number.isInteger(result?.tabId) && !engine.record(runId)?.tabs?.some((tab) => tab.tabId === result.tabId)) {
          await refreshTabs();
          noteTab(runId, result.tabId, true);
        }
        signal?.throwIfAborted();
        const opened = target !== undefined ? openedTabs.get(target) : undefined;
        // The timing rule can also catch a tab the user opened at that moment. It is only listed; what is
        // in it is read unasked only when it is certain that the page opened it.
        // Chrome names no opener for a noopener link (any target=_blank one), but it went where the link says.
        for (const id of (result?.[LINK] && opened) || []) {
          if (surelyOpened.has(id)) continue;
          const tab = await chrome.tabs.get(id).catch(() => undefined);
          if (![headedFor.get(id), tab?.pendingUrl, tab?.url].includes(result[LINK])) continue;
          surelyOpened.add(id);
          await giveBackFront(id, target!);
        }
        const sure = opened?.filter((id) => surelyOpened.has(id)).at(-1);
        if (opened?.length && result && typeof result === "object" && !Array.isArray(result)) {
          openedTabs.delete(target!);
          // Tell the model where the click went: the page opened a new tab, which this task now owns.
          // The page itself staying as it was is then no sign that nothing happened.
          const { note: _note, ...pageChange } = result.pageChange ?? {};
          result = { ...result, ...(result.pageChange ? { pageChange } : {}), openedTabs: opened, ...(sure !== undefined ? { [OPENED_BY_PAGE]: sure } : {}) };
        }
        if (action === "browser_tabs") {
          tabs = result;
          return visibleTabs(tabsFor(runId), store.settings.siteRules ?? []);
        }
        return result;
      };
      // Waits hold no command slot: browser_wait_for polls its own leased tab between short reads.
      if (action === "browser_wait" || action === "browser_wait_for") {
        working++; // Still busy, so the browser is not let go meanwhile.
        return job().finally(() => { working--; });
      }
      const names = action === "browser_navigate" && !args.newTab && !Number.isInteger(args.tabId) ? undefined : lanesFor(action, Number.isInteger(args.tabId) ? Number(args.tabId) : undefined);
      return enqueue(job, names && runId ? [...names, `run:${runId}`] : names);
    },
  };
}
const transport = transportForRun();
const engine: AgentEngine = new AgentEngine({
  transport,
  transportForRun,
  getSettings: () => structuredClone(store.settings),
  getApiKey: () => apiKey,
  checkpoint: (runId) => store.flush(runId),
  familyState: (runId) => ({
    hasFound: family.hasFound(runId),
    hasChildren: family.hasChildren(runId),
    hasSubs: family.hasSubs(runId),
  }),
  onAsks: (runId, asks) => {
    broadcast("run_asks", { id: runId, asks });
    broadcast("run_fields", { id: runId, asks });
  },
  mail: (runId) => store.meta(runId)?.mail,
  onUserMessage: (runId) => {
    family.clearWakeFailure(runId);
    const root = family.rootOf(runId);
    if (root && root.id !== runId) {
      const live = engine.record(root.id);
      if (live) live.auto = { started: 0, woken: 0 };
      else void store.patch(root.id, { auto: { started: 0, woken: 0 } });
    }
  },
  resolveModel: (settings, key, signal) =>
    catalogue.resolve(settings, key, signal),
  learnContextBudget: (settings, key, budget) => {
    catalogue.learn(settings, key, budget);
    broadcast("model_info", catalogue.peek(store.settings, apiKey));
  },
  emit: (runId, event) => {
    // Pages fetch pictures when they show them; the stream carries only a marker.
    broadcast("event", { runId, event: publicEvent(event) });
    if (scheduler.owns(runId) && event.type === "user_question") scheduler.onRunStatus(runId, "awaiting_user", String(event.data.question ?? ""));
    if (scheduler.owns(runId) && event.type === "approval_required") scheduler.onRunStatus(runId, "awaiting_approval");
    if (event.type === "status") {
      if (engine.activeRunIds.length) {
        // New Tab mode has no debugger until the model opens a destination.
        // Keep pending model I/O alive without manufacturing a browser tab.
        runKeepAlive ??= setInterval(() => {
          void chrome.runtime.getPlatformInfo().catch(() => {});
        }, 20000);
      } else {
        clearInterval(runKeepAlive);
        runKeepAlive = undefined;
      }
      broadcast("run_status", {
        id: runId,
        status: event.data.status,
        updatedAt: event.time,
        ...(event.data.unseen === undefined ? {} : { unseen: event.data.unseen }),
        ...(engine.isActive(runId) ? { turnAt: engine.record(runId)!.turnAt } : {}),
        activeRunIds: engine.activeRunIds,
        activeRunId: engine.activeRunId,
      });
      if (scheduler.owns(runId) && event.data.status !== "awaiting_approval") {
        if (["completed", "failed", "stopped"].includes(event.data.status)) void runSummary(runId, event.data.status, event.data.message).then(summary => scheduler.onRunStatus(runId, event.data.status, summary));
        else scheduler.onRunStatus(runId, event.data.status);
      }
      if (["completed", "failed", "stopped"].includes(event.data.status)) {
        queueMicrotask(() => {
          void enqueue(async () => {
            try {
              await store.flush();
              await catalogue.flush();
              // A follow-up may have begun before this queued cleanup executes.
              if (!engine.isActive(runId) && !admitting.has(runId)) await releaseRun(runId);
            } catch (error) {
              broadcast("browser_notice", {
                event: "error",
                message: redact(String(error)),
              });
            }
          }, lanesOfRun(runId)).then(releaseIdleBrowser);
          void family.onEnd(runId).catch((error: unknown) => broadcast("browser_notice", { event: "error", message: redact(String(error)) }));
        });
      }
    }
  },
  save: (run: RunRecord) => {
    const first = !store.hasRun(run.id);
    store.saveRun(run);
    if (first) broadcast("run", { ...run, events: run.events.map(publicEvent) });
  },
});
/** What a scheduled task's notification says: the answer when it finished, the error when it failed. */
async function runSummary(runId: string, status: string, message?: string) {
  if (status === "failed" && message) return clip(message);
  if (status !== "completed") return undefined;
  const answer = (await store.lastEvents(runId, ["assistant"]))[0]?.data.content;
  return typeof answer === "string" ? clip(answer) : undefined;
}
function clip(text: string, length = 240) {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > length ? `${flat.slice(0, length - 1)}…` : flat;
}
/** Starts Rove again from its folder. Which chat belongs to which tab lives only as long as Rove runs, so it is
 *  put aside for the new version. */
async function restart() {
  await Promise.all([store.flush(), catalogue.flush(), settingsQueue, tabChatsWrite]).catch(() => {});
  await chrome.storage.local.set({ [TAB_CHATS_KEY]: tabChats });
  if (engine.activeRunIds.length || admissions || working) return; // Something began meanwhile: the next look tries again.
  chrome.runtime.reload();
}
const updates = new Updates({ idle: () => !engine.activeRunIds.length && !admissions && !working && !mcpBatchTabs.size && !ports.size && !controlsTabs(), restart: () => void restart() });
const scheduler = new Scheduler({
  startRun: (prompt, register) => route("/api/runs", "POST", { prompt, tabId: null }, false, register),
  guideFor: async (runId) => {
    const run = await store.getRun(runId);
    return run?.status === "completed" ? scheduleGuide(run.events, run.updatedAt) : undefined;
  },
  canStart: () => engine.activeRunIds.length + admissions < currentMaxAtOnce(),
  changed: (schedules) => broadcast("schedules", schedules),
  notify: (schedule, title, message, runId) => {
    void chrome.notifications?.create(`${schedule.id}|${runId ?? ""}|${Date.now()}`, {
      type: "basic",
      iconUrl: chrome.runtime.getURL("icons/128.png"),
      title,
      message: message || " ",
      priority: 1,
    }).catch(() => {});
  },
});
const scheduleSchema = schemas.schedule;
// ---------- Connected apps (MCP) ----------
const MCP_TOKEN_KEY = "mcpToken";
let mcpToken = "";
// Another port for the MCP server, for a clash with something else on 47821 (and for tests).
const MCP_PORT_KEY = "mcpPort";
let mcpPort = MCP_PORT;
const newToken = () => [...crypto.getRandomValues(new Uint8Array(18))].map((b) => b.toString(16).padStart(2, "0")).join("");
// Tools an app can use without a tab. Everything else needs a tabId, or acts in the app's last tab.
const MCP_NO_TAB = new Set(["browser_tabs", "browser_wait", "browser_downloads", "browser_save_file", "web_search"]);
const mcpTabs = new Map<string, number>(); // app name -> the tab it last worked in
let mcpLastAction = 0;
let mcpCleanup: ReturnType<typeof setTimeout> | undefined;
const MCP_IDLE_MS = 60_000;
const RUN_TOOLS = [
  {
    name: "rove_run_task",
    description: "Hand a whole browsing task to Rove, which does it in a new Chrome tab with the user's chosen model and settings, and returns its answer with a report: how long it took, the model, steps and tools used, tokens, cost when the provider reports prices, and the pages it visited. Waits up to waitSeconds; if the task is still going, call rove_task_status with the runId. If Rove asks a question, answer it with rove_reply. The task appears in Rove's history, and the user's Rove approval setting applies to it.",
    inputSchema: { type: "object", properties: {
      prompt: { type: "string", minLength: 1, maxLength: 50000, description: "The task, as you would type it to Rove." },
      waitSeconds: { type: "integer", minimum: 0, maximum: 600, default: 120, description: "How long to wait for the answer." },
    }, required: ["prompt"], additionalProperties: false },
  },
  {
    name: "rove_task_status",
    description: "The status, answer and report (time, model, steps, tokens, cost, pages) of a Rove task. Can wait for it to finish. Status is checked against what Rove is actually doing: interrupted means it stopped working on the task without finishing, stalled means no progress for longer than its own timeouts allow. answer is only given once the task completed; before that, latestMessage is progress narration, and waitingOn says what it is waiting for.",
    inputSchema: { type: "object", properties: {
      runId: { type: "string" },
      waitSeconds: { type: "integer", minimum: 0, maximum: 600, default: 0 },
    }, required: ["runId"], additionalProperties: false },
  },
  {
    name: "rove_reply",
    description: "Answer a question Rove asked during a task (status awaiting_user), then wait for the task to go on. Approvals of actions are for the user in Rove's side panel, not for this tool.",
    inputSchema: { type: "object", properties: {
      runId: { type: "string" },
      message: { type: "string", minLength: 1, maxLength: 50000 },
      waitSeconds: { type: "integer", minimum: 0, maximum: 600, default: 120 },
    }, required: ["runId", "message"], additionalProperties: false },
  },
  {
    name: "rove_list_tasks",
    description: "Rove's most recent tasks, newest first: runId, the first prompt, status and times. Includes tasks the user started in Rove.",
    inputSchema: { type: "object", properties: {
      limit: { type: "integer", minimum: 1, maximum: 50, default: 10 },
    }, additionalProperties: false },
  },
  {
    name: "rove_stop_task",
    description: "Stop a running Rove task.",
    inputSchema: { type: "object", properties: { runId: { type: "string" } }, required: ["runId"], additionalProperties: false },
  },
];
/** Several browser calls in one: each round trip through an app's model takes seconds, the calls themselves
 *  milliseconds. Every call is checked, and refused, exactly as if it had come alone. */
const BATCH_LIMIT = 20;
const BATCH_TOOL = {
  name: "browser_batch",
  description: `Run up to ${BATCH_LIMIT} browser_* calls in order, in one round trip, for example fill a form, press its button, wait for the result, then read the page. Much faster than separate calls: use it whenever you know the next steps. It stops at the first call that fails, or when an action before the last call opens another page and the next call uses a ref from the old one. Calls without tabId act in the tab of the call before. A ref may also be a control as snapshots list it, such as button "Send order" or textbox "City", if it is the only one on the page, so a page you know needs no snapshot first.`,
  inputSchema: { type: "object", properties: {
    calls: { type: "array", minItems: 1, maxItems: BATCH_LIMIT, items: { type: "object", properties: {
      tool: { type: "string", description: "A browser_* tool or web_search." },
      args: { type: "object", description: "Its arguments." },
    }, required: ["tool"], additionalProperties: false } },
  }, required: ["calls"], additionalProperties: false },
};
/** The user's site rules for connected apps. Rove cannot ask the user mid-call, so "Ask" refuses. */
function mcpRefusal(url: string): Error | undefined {
  const host = hostOf(url), rule = ruleFor(store.settings.siteRules ?? [], host);
  if (rule?.action === "block") return new Error(`The user's site rules in Rove block ${host}. Do not retry it or look for another way to reach this site.`);
  if (rule?.action === "ask") return new Error(`The user's site rules in Rove say to ask before acting on ${host}. Ask the user to allow ${host} in Rove (Settings > Tools > Sites) first.`);
  return undefined;
}
async function mcpBatch(args: Record<string, any>, client: McpClient) {
  const calls = args.calls;
  if (!Array.isArray(calls) || !calls.length || calls.length > BATCH_LIMIT) throw new Error(`calls must be a list of 1 to ${BATCH_LIMIT} {tool, args} entries.`);
  const parts: string[] = [], images: string[] = [];
  // The batch's own current tab: another call of the same app may move on to another one meanwhile.
  const own = { tab: mcpTabs.get(client.name), id: Symbol(`batch ${crypto.randomUUID()}`) };
  const replaced = new Set<number | undefined>(); // Tabs whose page changed since the batch began.
  let failed = false;
  try {
  for (const [index, call] of calls.entries()) {
    const tool = String(call?.tool ?? "");
    try {
      if (tool === "browser_batch" || !(tool.startsWith("browser_") || tool === "web_search")) throw new Error("A batch takes browser_* tools and web_search only.");
      if (call.args !== undefined && (!call.args || typeof call.args !== "object" || Array.isArray(call.args))) throw new Error("args must be an object.");
      const target = Number.isInteger(call.args?.tabId) ? call.args.tabId : own.tab;
      if (replaced.has(target) && ["x", "fromX", "toX"].some((key) => call.args?.[key] !== undefined))
        throw new Error("An earlier call in this batch opened another page in this tab, so coordinates from before it no longer point at the same thing. Take a screenshot first.");
      const result: any = await mcpCall(tool, call.args ?? {}, client, own);
      if (["browser_navigate", "browser_history"].includes(tool) || result?.pageChange?.navigatedTo) replaced.add(own.tab);
      if (result?.mcpImages) {
        images.push(...result.mcpImages);
        parts.push(`${index + 1}. ${tool}: image ${images.length}. ${result.mcpText}`);
      } else parts.push(`${index + 1}. ${tool}: ${typeof result === "string" ? `\n${result}` : JSON.stringify(result)}`);
      // A form that is only partly filled must not be sent.
      if (result?.failed > 0 && index < calls.length - 1) throw new Error("Some fields could not be filled, so the calls after it were not run.");
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (parts.length > index) parts.push(message);
      else parts.push(`${index + 1}. ${tool || "(no tool)"} failed: ${message}`);
      failed = true;
      if (index < calls.length - 1) parts.push(`Stopped there: ${calls.length - 1 - index} later ${calls.length - 1 - index === 1 ? "call was" : "calls were"} not run.`);
      break;
    }
  }
  return { mcpText: parts.join("\n"), mcpImages: images, ...(failed ? { mcpError: true } : {}) };
  } finally { for (const [tabId, owner] of mcpBatchTabs) if (owner === own.id) mcpBatchTabs.delete(tabId); }
}
/** Connected apps pay for every character they are sent, so opening a page returns only what it is
 *  unless the app asks to read it too. Rove's own agent always gets the snapshot. */
const withSnapshotOption = (parameters: Record<string, any>) => ({
  ...parameters,
  properties: { ...parameters.properties, snapshot: { type: "boolean" } },
});
/** An app pays for a picture by its size, and often only needs to see the layout. */
const withScaleOption = (parameters: Record<string, any>) => ({
  ...parameters,
  properties: { ...parameters.properties, scale: { type: "number", minimum: 0.2, maximum: 1 } },
});
function forConnectedApp(tool: string, result: any, wantsSnapshot: boolean) {
  if (tool === "browser_screenshot" && typeof result?.dataUrl === "string") return { mcpText: screenshotNote(result), mcpImages: [result.dataUrl] };
  if (isTabList(result)) return formatTabs(result);
  if (isPageLogs(result)) {
    const warning = injectionWarning(result);
    return formatPageLogs(warning ? { ...result, securityWarning: warning } : result);
  }
  if (!isSnapshot(result)) return result;
  const warning = injectionWarning(result);
  if (["browser_navigate", "browser_history"].includes(tool) && !wantsSnapshot)
    return {
      tabId: result.tabId, url: result.url, title: result.title,
      elements: result.totalElements, textLength: result.textLength,
      textStart: result.text.replace(/\s+/g, " ").trim().slice(0, 300),
      ...(result.siteTools ? { siteTools: result.siteTools } : {}),
      ...(warning ? { securityWarning: warning } : {}),
    };
  return formatSnapshot(warning ? { ...result, securityWarning: warning } : result);
}
/** Where a tool answers a connected app differently from Rove's own agent, its description says so. */
function describeForApp(name: string, description: string) {
  if (name === "browser_click")
    return description.replace("If it opens another page, the result includes that page's snapshot.", "The result says what changed; if it opened another page, take a snapshot to read it.");
  if (name === "browser_webmcp")
    return `${description} A tool listed with annotations.consequentialHint is one the site marks consequential: get the user's explicit go-ahead before calling it, because Rove cannot ask them here.`;
  return description;
}
function mcpTools() {
  const settings = store.settings;
  const browser = settings.mcpBrowserTools
    ? getModelTools(settings).filter((tool) => !AGENT_ONLY.includes(tool.name)).map((tool) => ({
        name: tool.name,
        description: tool.name === "browser_navigate"
          ? `${tool.description.replace(" Returns a snapshot of the page, so no separate browser_snapshot is needed.", "")} Returns the tab, final URL, title and the start of the text; pass snapshot:true to also get the page's elements and text in the same call.`
          : MCP_NO_TAB.has(tool.name) || tool.name === "browser_wait_for"
          ? tool.description
          : `${describeForApp(tool.name, tool.description)} Without tabId, acts in the tab you last used.`,
        inputSchema: tool.name === "browser_navigate" ? withSnapshotOption(tool.parameters)
          : tool.name === "browser_screenshot" ? withScaleOption(tool.parameters) : tool.parameters,
        annotations: { readOnlyHint: tool.risk === "read", destructiveHint: tool.risk === "danger" },
      }))
    : [];
  return [
    ...(settings.mcpRunTasks ? RUN_TOOLS : []),
    ...(browser.length ? [{ ...BATCH_TOOL, annotations: { readOnlyHint: false, destructiveHint: browser.some((tool) => tool.annotations.destructiveHint) } }] : []),
    ...browser,
  ];
}
/** How long a live task may go without any event before it counts as stuck, by what it is waiting on.
 *  A model may stay silent (a reasoning model thinking) until Rove's own model timeout aborts it, so
 *  allow that plus a minute; browser commands time out after 15 s, browser_wait lasts at most 10 s and browser_wait_for at most 20 s. */
function stallSeconds(runId: string) {
  return engine.activity(runId)?.doing === "model_request" ? store.settings.modelTimeoutSeconds + 60 : 120;
}
/** Status as a connected app should see it: the saved record checked against the loop that runs it. */
function liveState(run: Pick<RunRecord, "id" | "status" | "updatedAt" | "createdAt">) {
  return taskState(run, engine.isActive(run.id), stallSeconds(run.id));
}
async function taskReport(runId: string, waitSeconds: number) {
  const until = Date.now() + Math.max(0, Math.min(600, waitSeconds)) * 1000;
  for (;;) {
    const live = store.meta(runId);
    if (!engine.isActive(runId) || live?.status === "awaiting_approval" || Date.now() >= until) break;
    if (live && liveState(live).stale) break;
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  await store.flush();
  // Streamed text is repeated by each response, and pictures are not needed for a report.
  const run = await store.getRun(runId, { compact: true });
  if (!run) throw new Error("No Rove task with that runId.");
  const state = liveState(run);
  const activity = engine.activity(runId);
  const message = [...run.events].reverse().find((event) => event.type === "assistant")?.data.content;
  // Mid-run text is narration ("Now opening the page"), not a result: only a finished task has an answer.
  const final = ["completed", "failed", "stopped"].includes(run.status);
  // Only a completed task has an answer; a failed or stopped one ends on whatever it last said.
  const answer = run.status === "completed" ? message : undefined;
  const latestMessage = answer === undefined ? message : undefined;
  const error = run.status === "failed" ? [...run.events].reverse().find((event) => event.type === "status" && event.data.message)?.data.message : undefined;
  // Rove waits the same way for an approval and for an answer to its own question; tell them apart.
  const waiting = run.status === "awaiting_approval"
    ? run.events.findLast((event) => ["approval_required", "user_question"].includes(event.type))
    : undefined;
  const question = waiting?.type === "user_question" ? String(waiting.data.question ?? "") : undefined;
  const minutes = (seconds: number) => seconds < 120 ? `${seconds} s` : `${Math.round(seconds / 60)} min`;
  const doing = activity?.doing === "model_request" ? "a model response"
    : activity?.doing === "tool_call" ? `the ${activity.tool || "browser"} tool` : "its next step";
  const waitingFor = activity ? minutes(Math.max(0, Math.round((Date.now() - Date.parse(activity.since)) / 1000))) : undefined;
  return {
    runId,
    status: state.stale ? state.status : question !== undefined ? "awaiting_user" : run.status,
    lastActivityAt: state.lastActivityAt,
    ...(final ? {} : { idleSeconds: state.idleSeconds }),
    ...(activity && !final ? { waitingOn: { what: activity.doing, ...(activity.tool ? { tool: activity.tool } : {}), since: activity.since } } : {}),
    ...(typeof answer === "string" && answer ? { answer } : {}),
    ...(typeof latestMessage === "string" && latestMessage ? { latestMessage } : {}),
    ...(error ? { error } : {}),
    ...(state.stale === "interrupted"
      ? { note: `Rove is no longer working on this task: it stopped without finishing (last activity ${minutes(state.idleSeconds)} ago), for example because Chrome or the extension restarted. latestMessage is not a final answer. Check the page, or start a new task.` }
      : state.stale === "stalled"
        ? { note: `This task has made no progress for ${minutes(state.idleSeconds)}, longer than Rove's own timeouts allow, so it is probably stuck. Stop it with rove_stop_task, or ask the user to check Rove's side panel.` }
        : question !== undefined ? { question, note: "Rove asked a question. Answer it with rove_reply, or ask the user." }
        : run.status === "awaiting_approval"
          ? { note: `Rove is waiting for the user to approve ${waiting?.data.tool ?? "an action"} in its side panel.` }
          : run.status === "running"
            ? { note: `Still running: waiting on ${doing} for ${waitingFor ?? "a moment"}. latestMessage is progress, not the answer. Call rove_task_status with this runId to wait for it.` }
            : {}),
    report: runReport(run, engine.isActive(runId)),
  };
}
async function mcpCall(tool: string, args: Record<string, any>, client: McpClient, own?: { tab?: number; id: symbol }) {
  const settings = store.settings;
  if (RUN_TOOLS.some((item) => item.name === tool)) {
    if (!settings.mcpRunTasks) throw new Error("Rove's settings do not let connected apps start Rove tasks.");
    if (tool === "rove_run_task") {
      const prompt = schemas.taskText.parse(args.prompt);
      const run = await route("/api/runs", "POST", { prompt, tabId: null }, false, undefined, { quiet: true });
      return taskReport(run.id, Number.isFinite(args.waitSeconds) ? Number(args.waitSeconds) : 120);
    }
    if (tool === "rove_list_tasks") {
      const limit = Math.max(1, Math.min(50, Number.isInteger(args.limit) ? Number(args.limit) : 10));
      return [...store.summaries()]
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, limit)
        .map((run) => {
          const state = liveState(run);
          return { runId: run.id, prompt: run.prompt.length > 200 ? `${run.prompt.slice(0, 199)}…` : run.prompt, status: state.status, createdAt: run.createdAt, lastActivityAt: state.lastActivityAt };
        });
    }
    const runId = schemas.runId.parse(args.runId);
    if (tool === "rove_reply") {
      const run = store.summaries().find((item) => item.id === runId);
      if (!run || !engine.isActive(runId)) throw new Error("That Rove task is not running.");
      const [waiting] = await store.lastEvents(runId, ["approval_required", "user_question"]);
      if (run.status !== "awaiting_approval" || waiting?.type !== "user_question")
        throw new Error("Rove has not asked a question in that task. Approvals are for the user in Rove's side panel.");
      engine.reply(runId, schemas.taskText.parse(args.message));
      await store.flush();
      // Let the task move off the question before waiting on it.
      await new Promise((resolve) => setTimeout(resolve, 300));
      return taskReport(runId, Number.isFinite(args.waitSeconds) ? Number(args.waitSeconds) : 120);
    }
    if (tool === "rove_stop_task") {
      engine.stop(runId);
      return taskReport(runId, 0);
    }
    return taskReport(runId, Number.isFinite(args.waitSeconds) ? Number(args.waitSeconds) : 0);
  }
  if (!settings.mcpBrowserTools) throw new Error("Rove's settings do not let connected apps use the browser tools.");
  if (tool === "browser_batch") return mcpBatch(args, client);
  // Options of this server, not of the browser action: taken out before the action is checked.
  let pictureScale: number | undefined;
  if (tool === "browser_screenshot" && args.scale !== undefined) {
    const { scale, ...others } = args;
    if (typeof scale !== "number" || !(scale >= 0.2 && scale <= 1)) throw new Error("scale must be a number from 0.2 to 1.");
    pictureScale = scale;
    args = others;
  }
  const { snapshot: wanted, ...rest } = args;
  const wantsSnapshot = wanted === true;
  ({ name: tool, args } = resolveCall(tool, tool === "browser_navigate" && typeof wanted === "boolean" ? rest : args));
  const definition = getTools(settings).find((item) => item.name === tool && !AGENT_ONLY.includes(item.name));
  if (!definition) throw new Error(`${tool} is not available. It may be switched off in Rove's settings.`);
  const actual: Record<string, any> = { ...args };
  const remembered = own ? own.tab : mcpTabs.get(client.name);
  if (!MCP_NO_TAB.has(tool) && actual.tabId == null && !(tool === "browser_navigate" && actual.newTab)) {
    if (remembered === undefined)
      throw new Error("No tab yet. Open one with browser_navigate and newTab:true, or pick one from browser_tabs and pass its tabId.");
    actual.tabId = remembered;
  }
  const validation = new Validator(definition.parameters).validate(actual);
  if (!validation.valid) throw new Error(`Invalid arguments: ${JSON.stringify(validation.errors.map((error) => error.error))}`);
  if (tool === "web_search") return runWebSearch(actual);
  // The user's site rules apply to connected apps too. Rove cannot ask the user mid-call, so "Ask" refuses.
  await refreshTabs();
  const host = tool === "browser_navigate" ? hostOf(String(actual.url ?? ""))
    : MCP_NO_TAB.has(tool) ? undefined
    : hostOf(tabs.find((tab) => tab.id === actual.tabId)?.url ?? "");
  const refused = host && mcpRefusal(`https://${host}/`);
  if (refused) throw refused;
  mcpLastAction = Date.now();
  clearTimeout(mcpCleanup);
  try {
    const result: any = await enqueue(() => perform(tool, pictureScale === undefined ? actual : { ...actual, scale: pictureScale }, (tabId: number, info?: { created?: boolean }) => {
      if (busyWithAnotherRun(tabId)) throw new Error(`A Rove task is working in tab ${tabId}. Use another tab, or newTab:true.`);
      const batchOwner = mcpBatchTabs.get(tabId);
      if (batchOwner && batchOwner !== own?.id) throw new Error("Another connected app batch is working in this tab.");
      if (own) mcpBatchTabs.set(tabId, own.id);
      if (info?.created) void groupTab(`mcp:${client.name}`, tabId);
    }, !MCP_NO_TAB.has(tool), { refusal: mcpRefusal, reply: own?.id }), lanesFor(tool, Number.isInteger(actual.tabId) && !actual.newTab ? actual.tabId : undefined));
    const used = result && typeof result === "object" && Number.isInteger(result.tabId) ? result.tabId : Number.isInteger(actual.tabId) ? actual.tabId : undefined;
    if (used !== undefined) {
      if (tool === "browser_close_tab") {
        for (const [name, id] of mcpTabs) if (id === used) mcpTabs.delete(name);
        if (own && own.tab === used) own.tab = undefined;
      } else {
        mcpTabs.set(client.name, used);
        if (own) own.tab = used;
      }
    }
    if (tool === "browser_tabs") {
      tabs = result;
      return forConnectedApp(tool, visibleTabs(result, settings.siteRules ?? []), wantsSnapshot);
    }
    // A redirect or a click can land on a site other than the one the rule was checked for.
    const landed = tool === "browser_tabs" ? undefined : blockedLanding(settings, result);
    if (landed)
      throw new Error(`This action ended on ${landed}, which the user's site rules in Rove block, so its content was withheld. Do not retry it or look for another way to reach this site.`);
    const unasked = tool === "browser_tabs" ? undefined : askLanding(settings, result);
    if (unasked)
      return { ...withheld(result, unasked), message: `The action worked and ended on ${unasked}. The user's site rules in Rove say to ask before acting on or reading that site, so its content is held back. Ask the user to allow ${unasked} in Rove (Settings > Tools > Sites) first.` };
    return forConnectedApp(tool, result, wantsSnapshot);
  } finally {
    mcpLastAction = Date.now();
    // Keep the debugger attached between an app's actions; let go a minute after the last one.
    mcpCleanup = setTimeout(() => void releaseIdleBrowser(), MCP_IDLE_MS + 1000);
  }
}
const mcp = new McpBridge({
  enabled: () => store.settings.mcpEnabled,
  port: () => mcpPort,
  token: () => mcpToken,
  tools: mcpTools,
  call: mcpCall,
  changed: (status) => broadcast("mcp", status),
});
// Browser behaviour settings apply to the next action of every task, not just to tasks admitted afterwards.
configureBrowser(() => store.settings);
setNotifier((type: string, data: any) => {
  if (type === "tabs") {
    tabs = data;
    broadcast("bridge", transport.status());
    // Titles and addresses change as pages load, and a new tab is listed once it has a page.
    for (const [tabId, owner] of tabLeases) noteTab(owner, tabId, false);
  } else {
    broadcast(type, data);
    if (type === "browser_notice" && data.event === "detached") {
      const owner = tabLeases.get(data.tabId);
      // Closing Chrome's debugging bar detaches every tab. By default the tasks carry on: the next
      // browser action attaches again (the bar returns with it), and an action already sent
      // when the bar closed reports an ordinary tool error instead of being replayed.
      const stopped = data.reason === "canceled_by_user" ? (store.settings.keepGoingOnBarClose ? [] : engine.activeRunIds)
        : ["target_closed", "connection_lost"].includes(data.reason) && owner && engine.isActive(owner) ? [owner] : [];
      const reason = data.reason === "target_closed"
        ? "The tab this task was working in was closed, so the task stopped. No browser action was replayed."
        : data.reason === "canceled_by_user"
          ? "Chrome's debugging bar was closed, so the task stopped. Start it again to reconnect. No browser action was replayed."
          : "Chrome disconnected the browser debugger. Check the page, then start a new task to reconnect. No browser action was replayed.";
      for (const runId of stopped) engine.stop(runId, reason);
    }
    if (type === "browser_notice" && data.event === "dialog_closed")
      void enqueue(async () => {
        await store.flush();
        for (const owner of new Set(tabLeases.values()))
          if (!engine.isActive(owner) && !admitting.has(owner)) await releaseRun(owner);
        await cleanupIdleBrowser();
      });
  }
});
const ready = (async () => {
  await chrome.storage.local.setAccessLevel({
    accessLevel: "TRUSTED_CONTEXTS",
  });
  await chrome.storage.session.setAccessLevel({
    accessLevel: "TRUSTED_CONTEXTS",
  });
  const saved = await chrome.storage.local.get(API_KEY_STORAGE_KEY);
  const legacy = (await chrome.storage.session.get("apiKey")).apiKey;
  if (typeof saved[API_KEY_STORAGE_KEY] === "string")
    apiKey = saved[API_KEY_STORAGE_KEY];
  else {
    apiKey = typeof legacy === "string" ? legacy : "";
    await chrome.storage.local.set({ [API_KEY_STORAGE_KEY]: apiKey });
  }
  await chrome.storage.session.remove("apiKey");
  const savedSearchKeys = searchKeysSchema.safeParse((await chrome.storage.local.get(SEARCH_KEYS_STORAGE_KEY))[SEARCH_KEYS_STORAGE_KEY]);
  searchKeys = savedSearchKeys.success ? savedSearchKeys.data : {};
  const keptTabChats = (await chrome.storage.local.get(TAB_CHATS_KEY))[TAB_CHATS_KEY];
  if (keptTabChats) await chrome.storage.local.remove(TAB_CHATS_KEY);
  const savedTabChats = (await chrome.storage.session.get(TAB_CHATS_KEY))[TAB_CHATS_KEY] ?? keptTabChats;
  if (savedTabChats && typeof savedTabChats === "object") {
    const open = new Set((await chrome.tabs.query({})).map((tab) => String(tab.id)));
    tabChats = Object.fromEntries(
      Object.entries(savedTabChats).filter(([tabId, runId]) => open.has(tabId) && typeof runId === "string"),
    ) as Record<string, string>;
  }
  await store.init();
  // Pictures and talk rows saved inside older events move to their own stores in the background.
  setTimeout(() => void store.migrateImages().catch(() => {}), 3000);
  setTimeout(() => void store.migrateTalk().catch(() => {}), 4500);
  await providers.init(store.settings, apiKey);
  await catalogue.init();
  await recoverSessions();
  tabLeases.clear();
  await refreshTabs();
  // Rove's side panel belongs to the tabs it was opened on: off everywhere else, so switching
  // to another tab closes it there, and coming back shows it again.
  await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: false });
  await chrome.sidePanel.setOptions({ enabled: false });
  await scheduler.load();
  const savedToken = (await chrome.storage.local.get(MCP_TOKEN_KEY))[MCP_TOKEN_KEY];
  mcpToken = typeof savedToken === "string" && savedToken.length >= 32 ? savedToken : newToken();
  if (mcpToken !== savedToken) await chrome.storage.local.set({ [MCP_TOKEN_KEY]: mcpToken });
  const savedPort = Number((await chrome.storage.local.get(MCP_PORT_KEY))[MCP_PORT_KEY]);
  if (Number.isInteger(savedPort) && savedPort >= 1024 && savedPort <= 65535) mcpPort = savedPort;
  await mcp.refresh();
  await updates.watch();
  // Report interrupted sub-sessions to their recipients and resume queued/mail work.
  void family.onStartup().catch((error: unknown) => broadcast("browser_notice", { event: "error", message: redact(String(error)) }));
})();
function state(): AppState {
  return {
    providers: providers.summaries(), activeProviderId: providers.activeId,
    settings: normalizeSettings(store.settings),
    modelInfo: catalogue.peek(store.settings, apiKey),
    hasApiKey: !!apiKey,
    searchKeys: searchKeyState(),
    bridge: transport.status(),
    runs: store.summaries().map(({ mail: _mail, brief: _brief, ...rest }) => rest),
    activeRunId: engine.activeRunId,
    activeRunIds: engine.activeRunIds,
    tools: BUILTIN_TOOLS.filter((tool) => !FAMILY_TOOLS.includes(tool.name)),
    tabChats,
    contextBaseline: contextBaseline(store.settings),
    schedules: scheduler.schedules,
    mcp: mcp.status(),
  };
}
function ownPage(sender: chrome.runtime.MessageSender) {
  return (
    sender.id === chrome.runtime.id &&
    !!sender.url &&
    sender.url.startsWith(chrome.runtime.getURL(""))
  );
}
function settingsResult() {
  return {
    providers: providers.summaries(), activeProviderId: providers.activeId,
    settings: normalizeSettings(store.settings),
    hasApiKey: !!apiKey,
    searchKeys: searchKeyState(),
    modelInfo: catalogue.peek(store.settings, apiKey),
    activeRunIds: engine.activeRunIds,
    activeRunId: engine.activeRunId,
    contextBaseline: contextBaseline(store.settings),
  };
}
function reserveAdmission(runId: string) {
  const maxAtOnce = currentMaxAtOnce();
  if (engine.isActive(runId) || admitting.has(runId))
    throw new Error("Stop the current response before continuing this chat.");
  // Connection probes also hold idle cleanup, but do not consume a task slot.
  if (engine.activeRunIds.length + admitting.size >= maxAtOnce)
    throw new Error(`Up to ${maxAtOnce} tasks can run at once.`);
  admitting.add(runId);
  admissions++;
}
function endAdmission(runId: string) {
  admitting.delete(runId);
  admissions--;
}
async function listProviderModels(refresh: boolean, override?: { settings: Settings; key: string }) {
  const snapshot = [...providers.profiles];
  const results = await Promise.allSettled(snapshot.map(async profile => {
    const connection = providers.connection(profile.id);
    const settings = override && profile.id === providers.activeId ? override.settings : { ...store.settings, baseUrl: profile.baseUrl, model: profile.model };
    const key = override && profile.id === providers.activeId ? override.key : connection.key;
    try {
      const models = await catalogue.list(settings, key, refresh);
      return models.map(model => ({ ...model, providerId: profile.id, providerName: profile.name }));
    } catch (error) { throw new Error(key ? String(error).split(key).join("[redacted]") : String(error)); }
  }));
  const models: ModelInfo[] = [], warnings: string[] = [];
  results.forEach((result, index) => {
    if (result.status === "fulfilled") models.push(...result.value);
    else warnings.push(`Could not load ${snapshot[index].name} models.`);
  });
  if (results.every(result => result.status === "rejected")) throw new Error(warnings.join(" "));
  return { models, warnings };
}
/** What a settings backup carries: everything in Settings, but not chat history. */
const BACKUP_KEYS = [
  "settings", "modelProviders", "activeModelProviderId", "visibleModels", "shortcuts", "voiceSettings",
  "relay.modelProfiles.v1", "rove.modelOverrides.v1",
];
const BACKUP_SECRET_KEYS = [API_KEY_STORAGE_KEY, "modelProviderKeys", "voiceApiKey", SEARCH_KEYS_STORAGE_KEY];
async function backup(includeKeys: boolean) {
  const keys = includeKeys ? [...BACKUP_KEYS, ...BACKUP_SECRET_KEYS] : BACKUP_KEYS;
  return {
    format: BACKUP_FORMAT,
    version: 1,
    app: chrome.runtime.getManifest().version,
    exportedAt: new Date().toISOString(),
    includesKeys: includeKeys,
    storage: await chrome.storage.local.get(keys),
  };
}
function sameOrigin(a: unknown, b: unknown) {
  try {
    return new URL(String(a)).origin === new URL(String(b)).origin;
  } catch {
    return false;
  }
}
/** Read settings, keys and providers from storage again, as start-up does, after a restore. */
async function loadSavedState() {
  const saved = await chrome.storage.local.get([API_KEY_STORAGE_KEY, SEARCH_KEYS_STORAGE_KEY, "settings"]);
  store.settings = normalizeSettings(saved.settings);
  apiKey = typeof saved[API_KEY_STORAGE_KEY] === "string" ? saved[API_KEY_STORAGE_KEY] : "";
  const keys = searchKeysSchema.safeParse(saved[SEARCH_KEYS_STORAGE_KEY]);
  searchKeys = keys.success ? keys.data : {};
  // A restored search API without its key here would offer a tool that cannot work.
  if (store.settings.webSearch !== "off" && !searchKeys[store.settings.webSearch])
    store.settings = { ...store.settings, webSearch: "off" };
  await providers.init(store.settings, apiKey);
  await catalogue.reload();
  engine.setApprovalMode(store.settings.approvalMode);
}
async function restore(body: unknown) {
  const input = schemas.backup.parse(body);
  const allowed = new Set([...BACKUP_KEYS, ...BACKUP_SECRET_KEYS]);
  const values = Object.fromEntries(Object.entries(input.storage).filter(([key]) => allowed.has(key)));
  // Reject a backup the worker could not start from, before anything is written.
  try {
    if ("settings" in values) values.settings = normalizeSettings(values.settings);
  } catch {
    throw new Error("This backup's settings are not valid for this version of Rove.");
  }
  if (values[SEARCH_KEYS_STORAGE_KEY] !== undefined && !searchKeysSchema.safeParse(values[SEARCH_KEYS_STORAGE_KEY]).success)
    throw new Error("This backup's web search keys are not valid.");
  if ("modelProviderKeys" in values && !providerKeysSchema.safeParse(values.modelProviderKeys).success) throw new Error("This backup's provider keys are not valid.");
  if ("modelProviders" in values && !providerProfilesSchema.safeParse(values.modelProviders).success) throw new Error("This backup's providers are not valid.");
  // A backup without keys keeps the keys saved here, but only for the same provider at the same
  // address: a key must never follow a provider whose address the backup changed.
  const current = await chrome.storage.local.get(["modelProviders", "modelProviderKeys", "activeModelProviderId", "voiceSettings"]);
  if (!("modelProviderKeys" in values)) {
    const before: any[] = Array.isArray(current.modelProviders) ? current.modelProviders : [];
    const after: any[] = Array.isArray(values.modelProviders) ? values.modelProviders : before;
    const oldKeys = (current.modelProviderKeys ?? {}) as Record<string, string>;
    values.modelProviderKeys = Object.fromEntries(after.flatMap((profile) => {
      const old = before.find((item) => item?.id === profile?.id);
      return old && oldKeys[profile.id] && sameOrigin(old.baseUrl, profile.baseUrl) ? [[profile.id, oldKeys[profile.id]]] : [];
    }));
  }
  if (!(API_KEY_STORAGE_KEY in values)) {
    const active = String(values.activeModelProviderId ?? current.activeModelProviderId ?? "");
    const profiles: any[] = Array.isArray(values.modelProviders) ? values.modelProviders : Array.isArray(current.modelProviders) ? current.modelProviders : [];
    const profile = profiles.find(p => p?.id === active) ?? profiles[0];
    const keys = values.modelProviderKeys as Record<string, string>;
    const destination = values.settings === undefined ? store.settings.baseUrl : normalizeSettings(values.settings).baseUrl;
    if (profile && !sameOrigin(profile.baseUrl, destination)) delete keys[profile.id];
    values[API_KEY_STORAGE_KEY] = profile && sameOrigin(profile.baseUrl, destination) ? keys[profile.id] ?? "" : "";
  }
  if (!("voiceApiKey" in values) && values.voiceSettings !== undefined && !sameOrigin((current.voiceSettings as any)?.baseUrl, (values.voiceSettings as any)?.baseUrl))
    values.voiceApiKey = "";
  await chrome.storage.local.set(values);
}
/** A chat read a moment ago, with its fields as they are now: other sessions change them at any time. */
function asItIs(run: RunRecord): RunRecord {
  const { lastEventId: _, ...now } = { lastEventId: 0, ...(store.meta(run.id) ?? run) };
  return { ...now, events: run.events };
}
async function route(path: string, method: string, body: any, settingsLocked = false, onStart?: (id: string) => void, origin?: Origin, peer?: PeerMessage | PeerMessage[], queued?: { id: string; after: PeerMessage[] }): Promise<any> {
  const url = new URL(path, "https://rove.invalid");
  path = url.pathname;
  if (!settingsLocked && ((method === "PUT" && ["/api/settings", "/api/approval-mode", "/api/run-options"].includes(path)) ||
      (path === "/api/providers" && ["POST", "PUT", "DELETE"].includes(method)) ||
      (method === "POST" && path === "/api/backup")))
    return changeSettings(() => route(path, method, body, true));
  if (method === "GET" && path === "/api/state") return state();
  if (path === "/api/update" && method === "GET") return { version: (await versionInFolder())?.version ?? null };
  if (path === "/api/update" && method === "POST") {
    if (engine.activeRunIds.length || admissions) throw new Error("Wait until the running tasks are done, or stop them first.");
    if (!(await versionInFolder())) throw new Error("There is no other version in Rove's folder.");
    setTimeout(() => void restart(), 100); // After the answer.
    return { ok: true };
  }
  if (method === "GET" && path === "/api/health")
    return { ok: true, version: "2.0.0", runtime: "chrome-extension" };
  if (method === "GET" && path === "/api/tabs") {
    await refreshTabs();
    return tabsFor();
  }
  if (method === "GET" && path === "/api/settings") return settingsResult();
  if (method === "PUT" && path === "/api/tab-chat") {
    const input = schemas.tabChat.parse(body);
    if (input.runId && !store.hasRun(input.runId)) throw new Error("Chat not found.");
    await chrome.tabs.get(input.tabId);
    bindTabChat(input.tabId, input.runId);
    return { tabChats };
  }
  if (method === "PUT" && path === "/api/settings") {
    if (engine.activeRunIds.length || admissions)
      throw new Error("Stop the active tasks before changing settings.");
    if (body.providerId !== undefined && body.providerId !== providers.activeId) throw new Error("Provider changed in another window. Reload settings before saving.");
    const settings = settingsSchema.parse(body) as Settings;
    const nextKey =
      body.apiKey === undefined
        ? apiKey
        : schemas.apiKey.parse(body.apiKey);
    if (settings.webSearch !== "off" && !searchKeys[settings.webSearch])
      throw new Error(`Add an API key for ${SEARCH_PROVIDERS[settings.webSearch].name} to use it for web search, or turn web search off.`);
    await providers.saveCurrent(settings, nextKey, body.providerName === undefined ? undefined : schemas.providerName.parse(body.providerName));
    store.settings = settings;
    apiKey = nextKey;
    engine.setApprovalMode(settings.approvalMode);
    await mcp.refresh();
    mcp.toolsChanged();
    const result = settingsResult();
    broadcast("settings", result);
    void family.kick();
    return result;
  }
  if (method === "PUT" && path === "/api/approval-mode") {
    const mode = schemas.approvalMode.parse(body.mode);
    const runId = schemas.optionalRunId.parse(body.runId);
    if (runId !== undefined) {
      engine.setApprovalMode(mode, runId);
      // A main made stricter while its subs run makes them stricter too.
      for (const subId of family.subIds(runId)) engine.tightenApprovalMode(subId, mode);
    } else {
      await store.saveSettings({ ...store.settings, approvalMode: mode });
      engine.setApprovalMode(mode);
    }
    const result = { ...settingsResult(), ...(runId ? { runId, approvalMode: mode } : {}) };
    broadcast("settings", result);
    return result;
  }
  if (path === "/api/providers" && ["POST", "PUT", "DELETE"].includes(method)) {
    if (engine.activeRunIds.length || admissions) throw new Error("Stop the active tasks before changing settings.");
      const result = method === "POST" ? await providers.add(body, store.settings)
        : method === "DELETE" ? await providers.remove(schemas.anyString.parse(body.id), store.settings)
        : await providers.select(schemas.anyString.parse(body.id), store.settings, body.model === undefined ? undefined : schemas.modelId.parse(body.model));
      store.settings = result.settings; apiKey = result.key;
      const updated = settingsResult(); broadcast("settings", updated); return updated;
  }
  if (method === "PUT" && path === "/api/run-options") {
    const options = schemas.runOptions.parse(body);
    if (options.providerId && options.providerId !== providers.activeId) {
        const selected = await providers.select(options.providerId, store.settings, options.model);
        store.settings = selected.settings; apiKey = selected.key;
        const result = settingsResult(); broadcast("settings", result); return result;
    }
    const settings = settingsSchema.parse({
      ...store.settings,
      ...options,
      ...(options.model && options.model !== store.settings.model
        ? { reasoningEffort: "default" }
        : {}),
    }) as Settings;
    await providers.saveCurrent(settings, apiKey);
    store.settings = settings;
    const result = settingsResult();
    broadcast("settings", result);
    return result;
  }
  if (method === "GET" && path === "/api/models") {
    const { models, warnings } = await listProviderModels(url.searchParams.has("refresh"));
    const mine = models.filter((model) => model.providerId === providers.activeId && model.source.startsWith(store.settings.baseUrl.replace(/\/+$/, "")));
    const renamed = store.settings.model && !mine.some((model) => model.id === store.settings.model) ? onlyLocalModel(mine) : null;
    if (renamed) {
      const settings = { ...store.settings, model: renamed.id };
      await providers.saveCurrent(settings, apiKey);
      store.settings = settings;
      broadcast("settings", settingsResult());
    }
    const modelInfo = catalogue.peek(store.settings, apiKey);
    broadcast("model_info", modelInfo);
    return { models, modelInfo, warnings };
  }
  if (method === "POST" && path === "/api/models") {
    const input = schemas.modelsRequest.parse(body);
    const candidate = settingsSchema.parse({
      ...store.settings,
      baseUrl: input.baseUrl,
    }) as Settings;
    const key = input.apiKey === undefined ? savedKeyFor(candidate.baseUrl) : input.apiKey;
    try {
      const { models, warnings } = await listProviderModels(input.refresh ?? url.searchParams.has("refresh"), { settings: candidate, key });
      return { models, modelInfo: catalogue.peek(candidate, key), warnings };
    } catch (error) {
      throw new Error(
        key ? String(error).split(key).join("[redacted]") : String(error),
      );
    }
  }
  if (method === "PUT" && path === "/api/model-override") {
    const input = schemas.modelOverride.parse(body);
    await catalogue.setOverride(input.baseUrl, input.model, input.override);
    // Refresh what the active model looks like, and every provider list the picker shows.
    const modelInfo = catalogue.peek(store.settings, apiKey);
    broadcast("model_info", modelInfo);
    return { modelInfo, model: catalogue.find(input.baseUrl, input.model) };
  }
  if (method === "POST" && path === "/api/model/test") {
    const candidate = settingsSchema.parse({
      ...store.settings,
      ...body,
    }) as Settings;
    const key =
      body.apiKey === undefined
        ? savedKeyFor(candidate.baseUrl)
        : schemas.apiKey.parse(body.apiKey);
    admissions++;
    try {
      await enqueue(async () => {
        if (!engine.activeRunIds.length) await prepareRun(undefined, leaseFor());
      });
      const info = await catalogue.resolve(candidate, key).catch(() => null);
      return {
        ok: true,
        message: await testModel(effectiveSettings(candidate, info), key, info),
      };
    } catch (error) {
      throw new Error(
        key ? String(error).split(key).join("[redacted]") : String(error),
      );
    } finally {
      admissions--;
      await releaseIdleBrowser();
    }
  }
  if (method === "PUT" && path === "/api/search-key") {
    // Saved on its own, before the settings that choose the provider, like the voice key.
    const input = schemas.searchKey.parse(body);
    const next = { ...searchKeys };
    if (input.apiKey) next[input.provider] = input.apiKey;
    else delete next[input.provider];
    await chrome.storage.local.set({ [SEARCH_KEYS_STORAGE_KEY]: next });
    searchKeys = next;
    const result = settingsResult();
    broadcast("settings", result);
    return result;
  }
  if (method === "POST" && path === "/api/search/test") {
    const input = schemas.searchTest.parse(body);
    const key = input.apiKey || searchKeys[input.provider] || "";
    const found = await webSearch(input.provider, key, { query: "Chrome extension side panel", maxResults: 2 });
    return { ok: true, message: `${found.provider} answered with ${found.results.length} result${found.results.length === 1 ? "" : "s"}.` };
  }
  if (method === "GET" && path === "/api/backup") return backup(url.searchParams.get("keys") === "1");
  if (method === "POST" && path === "/api/backup") {
    if (engine.activeRunIds.length || admissions) throw new Error("Stop the active tasks before restoring settings.");
    admissions++;
    try {
      await restore(body);
      await loadSavedState();
      await mcp.refresh();
      mcp.toolsChanged();
      const result = settingsResult();
      broadcast("settings", result);
      void family.kick();
      return { ok: true, ...result };
    } finally { admissions--; }
  }
  if (method === "GET" && path === "/api/mcp") return { token: mcpToken, port: mcpPort, ...mcp.status() };
  if (method === "PUT" && path === "/api/mcp/port") {
    mcpPort = schemas.mcpPort.parse(body.port);
    if (mcpPort === MCP_PORT) await chrome.storage.local.remove(MCP_PORT_KEY);
    else await chrome.storage.local.set({ [MCP_PORT_KEY]: mcpPort });
    await mcp.refresh(true);
    return { port: mcpPort };
  }
  if (method === "POST" && path === "/api/mcp/token") {
    mcpToken = newToken();
    await chrome.storage.local.set({ [MCP_TOKEN_KEY]: mcpToken });
    await mcp.refresh(true);
    return { token: mcpToken };
  }
  if (method === "GET" && path === "/api/schedules") return scheduler.schedules;
  if (method === "PUT" && path === "/api/schedules") return scheduler.save(scheduleSchema.parse(body));
  if (method === "DELETE" && path === "/api/schedules") {
    await scheduler.remove(schemas.idBody.parse(body).id);
    return { ok: true };
  }
  if (method === "POST" && path === "/api/schedules/run") return scheduler.runNow(schemas.idBody.parse(body).id);
  if (method === "POST" && path === "/api/browser") {
    const input = schemas.browserAction.parse(body);
    const definition = BUILTIN_TOOLS.find((tool) => tool.name === input.action);
    if (!definition || AGENT_ONLY.includes(input.action))
      throw new Error("Unknown browser action.");
    const validation = new Validator(definition.parameters).validate(
      input.args,
    );
    if (!validation.valid) throw new Error(JSON.stringify(validation.errors));
    try {
      return await transport.execute(input.action, input.args);
    } finally {
      await releaseIdleBrowser();
    }
  }
  if (method === "POST" && path === "/api/runs") {
    const input = schemas.newRun.parse(body);
    const runId = queued?.id ?? crypto.randomUUID();
    reserveAdmission(runId);
    let reserved = true;
    try {
      await settingsQueue;
      if (!store.settings.model.trim()) throw new Error("Choose a model in settings first.");
      const selected = input.tabId === null
        ? {tabId:undefined}
        : await prepareChat(input.tabId ?? undefined, runId);
      await refreshTabs();
      if (input.tabId === null) rememberBlankTab(runId, input.reuseTabId);
      // Snapshot settings and key only after any concurrent picker commit finishes.
      const run = await changeSettings(async () => {
        if (!store.settings.model.trim()) throw new Error("Choose a model in settings first.");
        onStart?.(runId);
        const run = engine.start(input.prompt, selected.tabId, runId, input.attachments, origin, queued?.after);
        endAdmission(runId); reserved = false;
        return run;
      });
      await store.flush();
      return run;
    } catch (error) {
      if (!engine.isActive(runId)) await enqueue(() => releaseRun(runId), lanesOfRun(runId));
      throw error;
    } finally {
      if (reserved) endAdmission(runId);
      await releaseIdleBrowser();
    }
  }
  const picture = path.match(/^\/api\/runs\/([^/]+)\/images\/(\d+)$/);
  if (picture && method === "GET") {
    const dataUrl = await store.image(picture[1], Number(picture[2]));
    if (!dataUrl) throw new Error("Picture not found.");
    return { dataUrl };
  }
  const match = path.match(
    /^\/api\/runs\/([^/]+)(?:\/(export|stop|approval|reply|messages|compact|send|waiting|seen|tab))?$/,
  );
  if (match) {
    const [, id, action] = match;
    if (method === "POST" && action === "compact") {
      const input = schemas.compactRequest.parse(body);
      // A running task compacts before its next step.
      if (engine.isActive(id)) {
        engine.requestCompaction(id, input.instructions);
        return { queued: true };
      }
      reserveAdmission(id);
      let reserved = true;
      try {
        await settingsQueue;
        if (!store.settings.model.trim()) throw new Error("Choose a model in settings first.");
        let previous = await store.getRun(id);
        if (!previous) throw new Error("Chat not found.");
        // The pictures the kept part of the chat still shows go with the compacted conversation.
        const used = new Set<number>();
        conversationHistory(previous, used);
        previous = await store.withImages(previous, used);
        const run = await changeSettings(async () => {
          const run = engine.compact(asItIs(previous!), input.instructions);
          endAdmission(id); reserved = false;
          return run;
        });
        await store.flush();
        return run;
      } finally {
        if (reserved) endAdmission(id);
      }
    }
    if (method === "POST" && action === "messages") {
      const input = schemas.newMessage.parse(body);
      reserveAdmission(id);
      let reserved = true;
      try {
        await family.settle(id);
        await settingsQueue;
        if (!store.settings.model.trim()) throw new Error("Choose a model in settings first.");
        let previous = await store.getRun(id);
        if (!previous) throw new Error("Chat not found.");
        if (input.editMessageId !== undefined)
          previous = historyBeforeEdit(previous, input.editMessageId, input.message);
        if (input.editMessageId !== 0) {
          // Load only the pictures the rebuilt conversation uses (at most a few), not every one.
          const used = new Set<number>();
          conversationHistory(previous, used);
          previous = await store.withImages(previous, used);
        }
        const selected = input.tabId === null
          ? {tabId:undefined}
          : await prepareChat(input.tabId ?? undefined, id);
        await refreshTabs();
        if (input.tabId === null) rememberBlankTab(id, input.reuseTabId);
        else blankTabs.delete(id);
        if (input.editMessageId !== undefined) {
          await store.replaceRun(previous);
          broadcast("run", { ...previous, events: previous.events.map(publicEvent) });
        }
        const run = await changeSettings(async () => {
          if (!store.settings.model.trim()) throw new Error("Choose a model in settings first.");
          onStart?.(id);
          const latest = asItIs(previous!);
          const run = input.editMessageId === 0
            ? engine.restart(latest, input.message, selected.tabId)
            : engine.continue(latest, input.message, selected.tabId, input.attachments, peer);
          endAdmission(id); reserved = false;
          return run;
        });
        await store.flush();
        return run;
      } catch (error) {
        if (!engine.isActive(id)) await enqueue(() => releaseRun(id), lanesOfRun(id));
        throw error;
      } finally {
        if (reserved) endAdmission(id);
        await releaseIdleBrowser();
      }
    }
    if (method === "GET" && !action) {
      // after=<event id>: only newer events, for keeping a page in step without re-reading all.
      const after = Number(url.searchParams.get("after"));
      const run = await store.getRun(id, {
        after: Number.isInteger(after) && after > 0 ? after : undefined,
        compact: url.searchParams.get("compact") === "1",
      });
      if (!run) throw new Error("Task not found.");
      return run;
    }
    if (method === "GET" && action === "export") {
      // The complete trace: every event, with its pictures and every request's full message list.
      const run = await store.getRun(id);
      if (!run) throw new Error("Task not found.");
      const full = await store.withImages(run, run.events.filter((event) => event.data?.image).map((event) => event.id));
      return { ...full, events: expandedRequests(full.events) };
    }
    if (method === "POST" && action === "send") {
      const input = schemas.duringMessage.parse(body);
      if (!engine.isActive(id)) return { ended: true }; // It has just finished: the page sends it as a follow-up.
      const item = engine.send(id, input.message, input.when, input.attachments);
      await store.flush(id);
      return item;
    }
    if (method === "POST" && action === "tab") {
      const run = engine.record(id) ?? store.meta(id);
      if (!run) throw new Error("Chat not found.");
      return showRunTab(run, Number(body?.tabId));
    }
    if (method === "POST" && action === "seen") {
      const dismissed = body?.dismiss === true;
      await store.markSeen(id, dismissed);
      broadcast("seen", { id, dismissed });
      return { ok: true };
    }
    if (method === "POST" && action === "waiting") {
      const input = schemas.changeWaiting.parse(body);
      engine.changeWaiting(id, input.id, input.change);
    } else if (method === "POST" && action === "stop") {
      if (await family.stopWaiting(id)) await family.stopSubs(id);
      else {
        engine.stop(id);
        // Stopping a main by hand stops its subs at every depth, queued ones too, without reporting.
        void family.stopSubs(id).catch((error: unknown) => broadcast("browser_notice", { event: "error", message: redact(String(error)) }));
      }
    } else if (method === "POST" && action === "approval") {
      const input = schemas.approval.parse(body);
      engine.approve(id, input.approvalId, input.approved);
    } else if (method === "POST" && action === "reply")
      engine.reply(id, schemas.taskText.parse(body.message));
    else throw new Error("Unknown task action.");
    await store.flush();
    return { ok: true };
  }
  throw new Error("Unknown Rove operation.");
}
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (!ownPage(sender) || message?.type !== "rove-api") return false;
  void ready
    .then(() => {
      if (typeof message.path !== "string" || !message.path.startsWith("/api/"))
        throw new Error("Invalid operation.");
      return route(message.path, message.method || "GET", message.body || {});
    })
    .then(
      (data) => respond({ ok: true, data: data ?? null }),
      (error) =>
        respond({
          ok: false,
          error: redact(error instanceof Error ? error.message : String(error)),
        }),
    );
  return true;
});
chrome.runtime.onConnect.addListener((port) => {
  if (port.name === "rove-rpc" && port.sender && ownPage(port.sender)) {
    // Chrome messages have a size ceiling. Chunk transfers so complete journals
    // cross the same API boundary without truncating their trace.
    let parts: string[] = [],
      submitted = false,
      disconnected = false;
    port.onDisconnect.addListener(() => {
      disconnected = true;
      parts = [];
    });
    const post = (message: unknown) => {
      if (!disconnected)
        try {
          port.postMessage(message);
        } catch {
          disconnected = true;
        }
    };
    port.onMessage.addListener((message) => {
      if (submitted) return;
      if (message?.type === "chunk" && typeof message.data === "string") {
        parts.push(message.data);
        return;
      }
      if (message?.type !== "end") {
        post({ type: "error", error: "Invalid request transfer." });
        submitted = true;
        return;
      }
      submitted = true;
      void ready
        .then(async () => {
          const request = JSON.parse(parts.join(""));
          parts = [];
          if (
            typeof request.path !== "string" ||
            !request.path.startsWith("/api/")
          )
            throw new Error("Invalid operation.");
          const exported = request.method === "GET" || request.method === undefined ? new URL(request.path, "https://rove.invalid").pathname.match(/^\/api\/runs\/([^/]+)\/export$/) : null;
          if (exported) {
            const run = await store.getRun(exported[1]);
            if (!run) throw new Error("Task not found.");
            for await (const part of exportJsonParts(run, (id, eventId) => store.image(id, eventId))) {
              if (disconnected) return;
              for (let offset = 0; offset < part.length && !disconnected; offset += 1_000_000) post({ type: "chunk", data: part.slice(offset, offset + 1_000_000) });
            }
            post({ type: "end" });
            return;
          }
          const value = await route(
            request.path,
            request.method || "GET",
            request.body || {},
          );
          const serialized = JSON.stringify(value ?? null);
          for (
            let offset = 0;
            offset < serialized.length && !disconnected;
            offset += 1_000_000
          )
            post({
              type: "chunk",
              data: serialized.slice(offset, offset + 1_000_000),
            });
          post({ type: "end" });
        })
        .catch((error) =>
          post({
            type: "error",
            error: redact(
              error instanceof Error ? error.message : String(error),
            ),
          }),
        );
    });
    return;
  }
  if (port.name !== "rove-events" || !port.sender || !ownPage(port.sender)) {
    port.disconnect();
    return;
  }
  ports.add(port);
  port.onDisconnect.addListener(() => ports.delete(port));
  void ready
    .then(() => {
      if (ports.has(port)) port.postMessage({ type: "state", data: state() });
    })
    .catch((error) => {
      try {
        port.postMessage({
          type: "browser_notice",
          data: { event: "error", message: redact(String(error)) },
        });
      } catch {}
    });
});
