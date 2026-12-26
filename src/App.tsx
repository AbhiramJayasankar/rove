import { useEffect, useLayoutEffect, useRef, useState } from "react";
import DataNotice, { useDataNotice } from "./DataNotice";
import {
  ArrowLeft,
  CalendarClock,
  Check,
  CircleAlert,
  History,
  LoaderCircle,
  Plus,
  RefreshCw,
  Route,
  Settings2,
  Moon,
  Sun,
  X,
} from "lucide-react";
import type { AppState, RunEvent, RunRecord, Settings, TabInfo } from "../shared/types";
import { DEFAULT_SETTINGS, GEMINI_STUDIO_BASE_URL, VERTEX_EXPRESS_BASE_URL } from "../shared/defaults";
import { api, json, type Action, type Page, type SettingsPage } from "./ui";
import { RuntimeEventSource as EventSource } from "./transport";
import Workbench from "./Workbench";
import HistoryPanel, { type HistoryHandle } from "./HistoryDialog";
import { lazy, whenIdle } from "./lazy";
import { markdown } from "./markdown";
import { awaitState, startState } from "./start";
import { joinEnd, shareTools, mergeEvents, mergeRunRecord, evictRunEvents, overlayTabChats } from "./events";
import { useAppearance } from "./theme";
import { readVisibleModels } from "./modelVisibility";
import Sessions from "./Sessions";
import { useHomeTab } from "./homeTab";
import { useT } from "./i18n";
import { announce, useAnnouncement } from "./a11y";

/** A chat with more events than this first shows its newest ones, while the rest is read. */
const LONG_CHAT = 400;
const CHAT_END = 200;
const providerNameOf = (state: Pick<AppState, "providers" | "activeProviderId">) =>
  state.providers.find((provider) => provider.id === state.activeProviderId)?.name || "Provider";
/** Settings and the schedule list are read when they are first opened, or once the page is idle. */
const configuration = lazy(() => import("./Configuration"));
const schedules = lazy(() => import("./Schedules"));
const partOf = (page: Page) => (page === "workbench" ? undefined : page === "schedules" ? schedules : configuration);
/** JSON with sorted keys, to compare a settings draft with the saved settings. */
function stableJson(value: unknown): string {
  return JSON.stringify(value, (_key, item) =>
    item && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b)))
      : item,
  );
}
/** A full-page Rove tab keeps its chat across reloads of that tab only. */
const PAGE_CHAT_KEY = "rove.pageChat";
const activeIdsOf = (state: Pick<AppState, "activeRunId"> & Partial<Pick<AppState, "activeRunIds">> | null | undefined): string[] =>
  state ? state.activeRunIds ?? (state.activeRunId ? [state.activeRunId] : []) : [];
/** Add or remove one task from the active set, keeping the single-id alias in step. */
function withActive(old: AppState, id: string, running: boolean): Pick<AppState, "activeRunIds" | "activeRunId"> {
  const current = activeIdsOf(old);
  const ids = running ? (current.includes(id) ? current : [...current, id]) : current.filter((other) => other !== id);
  return { activeRunIds: ids, activeRunId: ids.at(-1) ?? null };
}

function appendEvent(events: RunEvent[], event: RunEvent): RunEvent[] {
  if (event.type !== "model_response") return [...events, event];
  const key = `${event.data.step}:${event.data.attempt || 1}`;
  const kept = events.filter(
    (item) => item.type !== "model_delta" || `${item.data.step}:${item.data.attempt || 1}` !== key,
  );
  kept.push(event);
  return kept;
}
/** Read a chat: only the events after those this page has, when it has the same version of it. */
function runPath(id: string, mine?: RunRecord, revision?: number) {
  const after =
    mine?.events.length && (revision === undefined || (mine.revision || 0) === (revision || 0))
      ? mine.events.at(-1)!.id
      : 0;
  return `/api/runs/${id}?compact=1${after ? `&after=${after}` : ""}`;
}
export default function App() {
  const dataNotice = useDataNotice();
  const appearance = useAppearance();
  const theme = appearance.mode;
  const t = useT();
  const historyDialog = useRef<HistoryHandle>(null);
  // Usually here before the first render; otherwise "Connecting…" shows until it is.
  const [atStart] = useState(startState);
  const [state, setState] = useState<AppState | null>(atStart ?? null);
  const pendingTabChats = useRef(new Map<string, string>());
  const tabChatVersions = useRef(new Map<string, symbol>());
  const tabChatWrites = useRef(Promise.resolve());
  const [draft, setDraft] = useState<Settings>(atStart?.settings ?? DEFAULT_SETTINGS);
  const [providerName, setProviderName] = useState(() => (atStart ? providerNameOf(atStart) : ""));
  const providerRef = useRef<string | undefined>(atStart?.activeProviderId);
  const [page, showPage] = useState<Page>("workbench");
  const nextPage = useRef<Page>("workbench");
  /** Shows a page, keeping the present one on screen for the moment the new one takes to read. */
  function setPage(next: Page) {
    nextPage.current = next;
    const part = partOf(next);
    if (!part || part.get()) return showPage(next);
    part.load().then(
      () => { if (nextPage.current === next) showPage(next); },
      (e) => setError(e instanceof Error ? e.message : String(e)),
    );
  }
  const Configuration = configuration.get()?.default;
  const Schedules = schedules.get()?.default;
  const settingsOpen = page !== "workbench" && page !== "schedules";
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [newChatVersion, setNewChatVersion] = useState(0);
  const [error, setError] = useState("");
  const [newVersion, setNewVersion] = useState<string | null>(null);
  // Newer files in Rove's folder: looked for when a page opens, when it comes back into view and every minute.
  useEffect(() => {
    const look = () => {
      if (document.visibilityState === "visible")
        void api<{ version: string | null }>("/api/update").then(({ version }) => setNewVersion(version)).catch(() => {});
    };
    look();
    const timer = setInterval(look, 60_000);
    document.addEventListener("visibilitychange", look);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", look);
    };
  }, []);
  const [notice, setNotice] = useState("");
  const [pending, setPending] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [keyChanged, setKeyChanged] = useState(false);
  const [streamConnected, setStreamConnected] = useState(false);
  const home = useHomeTab();
  const homeRef = useRef(home);
  homeRef.current = home;
  const stateRef = useRef<AppState | null>(null);
  const selectedRef = useRef<string | null>(null);
  const reconciling = useRef(false);
  const reconcileRef = useRef<() => Promise<void>>(async () => {});
  useLayoutEffect(() => {
    stateRef.current = state;
    selectedRef.current = selectedId;
  });
  const run = state?.runs.find((r) => r.id === selectedId);
  /** The newest part of a long chat, on screen until the whole of it is here. */
  const [chatEnd, setChatEnd] = useState<RunRecord | null>(null);
  /** The chat being read right now, and whether something asked to compare it meanwhile. */
  const reading = useRef<{ id: string; again: boolean } | null>(null);
  const activeIds = activeIdsOf(state);
  const busy = !!run && activeIds.includes(run.id) && ["running", "awaiting_approval"].includes(run.status);
  const activeRun = busy ? run : undefined;
  const atCapacity = activeIds.length >= (state?.settings.maxAtOnce ?? 5);
  const [runModes, setRunModes] = useState<Record<string, Settings["approvalMode"]>>({});
  function mergeRun(incoming: RunRecord) {
    whenIdle(() => shareTools(incoming.events));
    setState((previous) => {
      if (!previous) return previous;
      const existing = previous.runs.find((r) => r.id === incoming.id);
      if ((incoming.revision || 0) < (existing?.revision || 0)) return previous;
      const merged = mergeRunRecord(existing, incoming);
      return {
        ...previous,
        ...withActive(previous, merged.id, ["running", "awaiting_approval"].includes(merged.status)),
        runs: [
          merged,
          ...previous.runs.filter((r) => r.id !== incoming.id),
        ].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
      };
    });
  }
  // The live event port can drop or stall (the worker restarts, Chrome closes the port, the panel
  // was hidden). Events sent meanwhile are not replayed, so compare against the stored run and
  // re-fetch whatever is missing instead of trusting the stream alone.
  async function reconcile() {
    if (reconciling.current) return;
    reconciling.current = true;
    try {
      const fresh = await api<AppState>("/api/state");
      const local = stateRef.current;
      if (!local) return;
      const wanted = new Set(
        [selectedRef.current, ...activeIdsOf(fresh), ...activeIdsOf(local)].filter(
          (id): id is string => !!id,
        ),
      );
      for (const id of wanted) {
        const stored = fresh.runs.find((r) => r.id === id);
        if (!stored) continue;
        // On its way already: look again when it is here, rather than read a long chat twice.
        if (reading.current?.id === id) {
          reading.current.again = true;
          continue;
        }
        const mine = local.runs.find((r) => r.id === id);
        if (
          !mine ||
          mine.status !== stored.status ||
          (mine.revision || 0) !== (stored.revision || 0) ||
          (stored.lastEventId ?? 0) > (mine.events.at(-1)?.id ?? 0)
        )
          mergeRun(await api<RunRecord>(runPath(id, mine, stored.revision)));
      }
      setState((old) =>
        old && activeIdsOf(old).join() !== activeIdsOf(fresh).join()
          ? { ...old, activeRunIds: activeIdsOf(fresh), activeRunId: activeIdsOf(fresh).at(-1) ?? null }
          : old,
      );
    } catch {
      /* the next tick retries */
    } finally {
      reconciling.current = false;
    }
  }
  reconcileRef.current = reconcile;
  const watching =
    !!state &&
    (activeIds.length > 0 ||
      (!!run && ["running", "awaiting_approval"].includes(run.status)));
  useEffect(() => {
    if (!watching) return;
    const timer = setInterval(() => void reconcileRef.current(), 4000);
    return () => clearInterval(timer);
  }, [watching]);
  // Coming back to the panel (switching tabs, refocusing the window) re-syncs runs and the tab
  // list, which a dropped event connection would otherwise leave stale until a reload.
  useEffect(() => {
    const back = () => {
      if (document.visibilityState !== "visible") return;
      void reconcileRef.current();
      api<TabInfo[]>("/api/tabs")
        .then((tabs) =>
          setState((old) =>
            old ? { ...old, bridge: { ...old.bridge, tabs } } : old,
          ),
        )
        .catch(() => {});
    };
    document.addEventListener("visibilitychange", back);
    window.addEventListener("focus", back);
    return () => {
      document.removeEventListener("visibilitychange", back);
      window.removeEventListener("focus", back);
    };
  }, []);
  // Everything the first screen can do without: read it while nobody is waiting for it, so that it is
  // there when it is asked for.
  useEffect(() => {
    if (!state) return;
    return whenIdle(() => {
      for (const part of [markdown, configuration, schedules]) void part.load().catch(() => {});
    });
  }, [!!state]);
  useEffect(() => {
    let source: EventSource | undefined;
    let cancelled = false;
    (atStart ? Promise.resolve() : awaitState().then((initial) => {
      if (cancelled) return;
      setState(initial);
      providerRef.current = initial.activeProviderId;
      setDraft(initial.settings);
      setProviderName(providerNameOf(initial));
    }))
      .then(() => {
        if (cancelled) return;
        source = new EventSource("/api/events");
        source.onopen = () => setStreamConnected(true);
        source.onerror = () => setStreamConnected(false);
        source.addEventListener("state", (event) => {
          const incoming: AppState = event.data;
          setTimeout(() => void reconcileRef.current(), 0);
          setState((old) => ({
            ...incoming,
            tabChats: overlayTabChats(incoming.tabChats ?? {}, pendingTabChats.current),
            runs: incoming.runs.map((record) => {
              const previous = old?.runs.find((item) => item.id === record.id);
              return previous?.events.length && previous.revision === record.revision
                ? { ...record, events: mergeEvents(previous.events, record.events) }
                : record;
            }),
          }));
        });
        source.addEventListener("bridge", (event) =>
          setState((old) =>
            old
              ? { ...old, bridge: (event as MessageEvent).data }
              : old,
          ),
        );
        source.addEventListener("run", (event) => {
          const record: RunRecord = (event as MessageEvent).data;
          mergeRun(record);
          // A full-page Rove tab with no chat open shows a newly started task. One the user is reading is
          // never replaced: the new one is in the row of tasks. The side panel follows its tab's chat.
          if (!selectedRef.current && record.events.length === 1 && homeRef.current.ready && !homeRef.current.panel) {
            setSelectedId(record.id);
            try { sessionStorage.setItem(PAGE_CHAT_KEY, record.id); } catch {}
          }
        });
        source.addEventListener("settings", (event) => {
          const settings = (event as MessageEvent).data;
          if (settings.activeProviderId !== providerRef.current) {
            setApiKey(""); setKeyChanged(false); setDraft(settings.settings);
            providerRef.current = settings.activeProviderId;
          }
          setState((old) => (old ? { ...old, ...settings } : old));
          setProviderName(settings.providers?.find((provider: { id: string }) => provider.id === settings.activeProviderId)?.name || "Provider");
          setDraft((old) => ({
            ...old,
            baseUrl: settings.settings.baseUrl,
            approvalMode: settings.settings.approvalMode,
            model: settings.settings.model,
            reasoningEffort: settings.settings.reasoningEffort,
            contextWindow: settings.settings.contextWindow,
          }));
        });
        source.addEventListener("mcp", (event) => {
          const mcp = (event as MessageEvent).data;
          setState((old) => (old ? { ...old, mcp } : old));
        });
        source.addEventListener("schedules", (event) => {
          const schedules = (event as MessageEvent).data;
          setState((old) => (old ? { ...old, schedules } : old));
        });
        source.addEventListener("tab_chats", (event) => {
          const tabChats = overlayTabChats((event as MessageEvent).data, pendingTabChats.current);
          setState((old) => (old ? { ...old, tabChats } : old));
        });
        source.addEventListener("model_info", (event) =>
          setState((old) =>
            old
              ? { ...old, modelInfo: (event as MessageEvent).data }
              : old,
          ),
        );
        source.addEventListener("seen", (event) => {
          const { id, dismissed } = (event as MessageEvent).data;
          setState((old) => (old ? { ...old, runs: old.runs.map((r) => (r.id === id ? { ...r, unseen: false, listed: dismissed ? false : r.listed } : r)) } : old));
        });
        // Queued, asking, linked: what changes about a session outside its own events.
        for (const type of ["run_fields", "run_asks"])
          source.addEventListener(type, (event) => {
            const { id, ...fields } = (event as MessageEvent).data;
            setState((old) => (old ? { ...old, runs: old.runs.map((r) => (r.id === id ? { ...r, ...fields } : r)) } : old));
          });
        source.addEventListener("run_tabs", (event) => {
          const { id, tabs, currentTab } = (event as MessageEvent).data;
          setState((old) => (old ? { ...old, runs: old.runs.map((r) => (r.id === id ? { ...r, tabs, currentTab } : r)) } : old));
        });
        source.addEventListener("run_status", (event) => {
          const update = (event as MessageEvent).data;
          setState((old) =>
            old
              ? {
                  ...old,
                  ...(Array.isArray(update.activeRunIds)
                    ? { activeRunIds: update.activeRunIds, activeRunId: update.activeRunIds.at(-1) ?? null }
                    : withActive(old, update.id, ["running", "awaiting_approval"].includes(update.status))),
                  runs: old.runs.map((r) =>
                    r.id === update.id ? ["running", "awaiting_approval"].includes(update.status)
                      ? { ...r, status: update.status, updatedAt: update.updatedAt, turnAt: update.turnAt ?? r.turnAt, unseen: false, listed: false }
                      : { ...r, status: update.status, updatedAt: update.updatedAt, unseen: update.unseen ?? r.unseen, listed: update.unseen ?? r.listed } : r,
                  ),
                }
              : old,
          );
        });
        // Streamed text arrives in many small events. Apply them together, at most once a frame,
        // so a fast model does not re-render the page for every few characters.
        let queued: { runId: string; event: RunEvent }[] = [];
        let flushing = 0;
        const flush = () => {
          flushing = 0;
          const updates = queued;
          queued = [];
          let gap = false;
          setState((old) => {
            if (!old) return old;
            let next = old;
            for (const update of updates) {
              const index = next.runs.findIndex((r) => r.id === update.runId);
              if (index < 0) continue;
              const r = next.runs[index];
              const status =
                update.event.type === "status"
                  ? (update.event.data.status as RunRecord["status"])
                  : undefined;
              const last = r.events.at(-1)?.id ?? 0;
              // Events arrive in order. One already here is skipped; one after a gap (missed while
              // the port was down, or a chat whose events this page dropped) waits for a re-read.
              const fits = r.events.length ? update.event.id === last + 1 : update.event.id === 1;
              if (update.event.id > last && !fits) gap = true;
              const runs = next.runs.slice();
              runs[index] = {
                ...r,
                ...(status ? { status } : {}),
                ...(fits ? { events: appendEvent(r.events, update.event) } : {}),
                updatedAt: update.event.time,
              };
              next = {
                ...next,
                ...(status ? withActive(next, update.runId, ["running", "awaiting_approval"].includes(status)) : {}),
                runs,
              };
            }
            return next;
          });
          if (gap) setTimeout(() => void reconcileRef.current(), 0);
        };
        source.addEventListener("event", (event) => {
          const update: { runId: string; event: RunEvent } = (event as MessageEvent).data;
          shareTools([update.event]);
          queued.push(update);
          flushing ||= window.setTimeout(flush, 16);
        });
      })
      .catch((e) => setError(e.message));
    return () => {
      cancelled = true;
      source?.close();
    };
  }, []);
  useEffect(() => {
    if (!state?.settings.baseUrl || !state.settings.model) return;
    let cancelled = false;
    api<{ modelInfo: AppState["modelInfo"] }>("/api/models")
      .then((result) => {
        if (!cancelled)
          setState((old) =>
            old ? { ...old, modelInfo: result.modelInfo } : old,
          );
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [state?.settings.baseUrl, state?.settings.model]);
  // Only the chat on screen and running tasks keep their events in memory. The others go back to
  // summaries, and are read again (without their pictures) when opened.
  const keepIds = [selectedId, ...activeIds].join();
  useEffect(() => {
    const keep = new Set(keepIds.split(",").filter(Boolean));
    setState((old) =>
      old && old.runs.some((r) => r.events.length && !keep.has(r.id))
        ? { ...old, runs: old.runs.map((r) => (r.events.length && !keep.has(r.id) ? evictRunEvents(r) : r)) }
        : old,
    );
  }, [keepIds]);
  useLayoutEffect(() => {
    if (!selectedId) return;
    let cancelled = false;
    const mine = stateRef.current?.runs.find((r) => r.id === selectedId);
    const read = (reading.current = { id: selectedId, again: false });
    // An answer needs the Markdown parser: read both at once, and show the chat when both are here.
    const parser = markdown.get() ? undefined : markdown.load().catch(() => {});
    void (async () => {
      try {
        let end: RunRecord | undefined;
        const last = mine?.lastEventId ?? 0;
        if (!mine?.events.length && last > LONG_CHAT) {
          end = await api<RunRecord>(`/api/runs/${selectedId}?compact=1&after=${last - CHAT_END}`);
          await parser;
          if (cancelled) return;
          // It has to hold at least one whole turn, or there is nothing to show yet.
          if (end.events.some((event) => event.type === "user_message")) setChatEnd(end);
        }
        const record = await api<RunRecord>(runPath(selectedId, mine));
        await parser;
        if (cancelled) return;
        mergeRun(joinEnd(record, end));
        setChatEnd(null);
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e));
      } finally {
        if (reading.current === read) reading.current = null;
        if (read.again && !cancelled) setTimeout(() => void reconcileRef.current(), 0);
      }
    })();
    return () => {
      cancelled = true;
      if (reading.current === read) reading.current = null;
      setChatEnd(null);
    };
  }, [selectedId]);
  // Which chat to show. The side panel shows the chat bound to the tab beside it, or a fresh chat for
  // that tab; switching tabs switches chats. A full-page Rove tab starts fresh and restores only its
  // own chat after a reload.
  const boundRaw = home.panel && home.tabId !== undefined ? state?.tabChats?.[String(home.tabId)] : undefined;
  const boundId = boundRaw && state?.runs.some((r) => r.id === boundRaw) ? boundRaw : null;
  const pagePlaced = useRef(false);
  useLayoutEffect(() => {
    if (!state || !home.ready) return;
    if (home.panel) {
      if (boundId !== selectedRef.current) {
        setSelectedId(boundId);
        if (!boundId) setNewChatVersion((value) => value + 1);
      }
    } else if (!pagePlaced.current) {
      pagePlaced.current = true;
      let saved: string | null = null;
      try { saved = sessionStorage.getItem(PAGE_CHAT_KEY); } catch {}
      // A notification about a scheduled task opens Rove in a tab with ?run=<id>.
      const linked = new URLSearchParams(location.search).get("run");
      if (linked && state.runs.some((r) => r.id === linked)) saved = linked;
      setSelectedId(saved && state.runs.some((r) => r.id === saved) ? saved : null);
    }
  }, [!!state, home.ready, home.panel, home.tabId, boundId]);
  // An error belongs to what was on screen when it happened: drop it when the chat or tab changes,
  // and drop the task-limit error as soon as a slot frees up.
  useEffect(() => setError(""), [selectedId, home.tabId]);
  useEffect(() => {
    if (activeIds.length < (state?.settings.maxAtOnce ?? 5)) setError((old) => (/tasks can run at once/.test(old) ? "" : old));
  }, [activeIds.length, state?.settings.maxAtOnce]);
  /** Looked at, or put away for good: then it leaves the list of sessions and is only in the history. */
  function markSeen(ids: string[], dismiss = false) {
    setState((old) => (old ? { ...old, runs: old.runs.map((r) => (ids.includes(r.id) ? { ...r, unseen: false, listed: dismiss ? false : r.listed } : r)) } : old));
    for (const id of ids) void api(`/api/runs/${id}/seen`, { method: "POST", body: JSON.stringify({ dismiss }) }).catch(() => {});
  }
  // A finished task counts as looked at once its chat is on a page the user can see.
  const [onScreen, setOnScreen] = useState(() => document.visibilityState === "visible");
  useEffect(() => {
    const change = () => setOnScreen(document.visibilityState === "visible");
    document.addEventListener("visibilitychange", change);
    return () => document.removeEventListener("visibilitychange", change);
  }, []);
  useEffect(() => {
    if (run?.unseen && onScreen && page === "workbench") markSeen([run.id]);
  }, [run?.id, run?.unseen, onScreen, page]);
  function chooseChat(id: string | null) {
    setSelectedId(id);
    if (home.panel && home.tabId !== undefined) {
      const tabId = home.tabId;
      setState((old) => (old ? { ...old, tabChats: { ...old.tabChats, [String(tabId)]: id ?? "" } } : old));
      const key = String(tabId), value = id ?? "", version = Symbol();
      pendingTabChats.current.set(key, value);
      tabChatVersions.current.set(key, version);
      tabChatWrites.current = tabChatWrites.current.then(async () => {
        try {
          const result = await api<{ tabChats: Record<string, string> }>("/api/tab-chat", { method: "PUT", body: json({ tabId, runId: value }) });
          if (tabChatVersions.current.get(key) === version) {
            pendingTabChats.current.delete(key);
            tabChatVersions.current.delete(key);
          }
          setState(old => old ? { ...old, tabChats: overlayTabChats(result.tabChats, pendingTabChats.current) } : old);
        } catch (error) {
          if (tabChatVersions.current.get(key) !== version) return;
          pendingTabChats.current.delete(key);
          tabChatVersions.current.delete(key);
          const current = await api<AppState>("/api/state").catch(() => undefined);
          if (current) setState(old => old ? { ...old, tabChats: overlayTabChats(current.tabChats ?? {}, pendingTabChats.current) } : old);
          setError(error instanceof Error ? error.message : String(error));
        }
      });
    } else if (home.ready && !home.panel) {
      try {
        if (id) sessionStorage.setItem(PAGE_CHAT_KEY, id);
        else sessionStorage.removeItem(PAGE_CHAT_KEY);
      } catch {}
    }
  }
  useEffect(() => {
    if (!notice) return;
    // The toast comes and goes; the panel's live region is there from the start, so it is read out.
    announce(t(notice));
    const timer = setTimeout(() => setNotice(""), 3000);
    return () => clearTimeout(timer);
  }, [notice]);
  const action: Action = async (name, task) => {
    setPending(name);
    setError("");
    try {
      await task();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setPending("");
    }
  };
  function update<K extends keyof Settings>(key: K, value: Settings[K]) {
    setDraft((old) => ({ ...old, [key]: value }));
  }
  async function saveSettings(saveVoice?: () => Promise<void>): Promise<boolean> {
    let saved = false;
    await action("save", async () => {
      await saveVoice?.();
      const result = await api<{ settings: Settings; hasApiKey: boolean }>(
        "/api/settings",
        {
          method: "PUT",
          body: json({
            ...draft,
            providerName,
            providerId: state?.activeProviderId,

            ...(keyChanged ? { apiKey } : {}),
          }),
        },
      );
      setDraft(result.settings);
      setState((old) => (old ? { ...old, ...result } : old));
      setApiKey("");
      setKeyChanged(false);
      setNotice("Saved");
      saved = true;
    });
    return saved;
  }
  // Settings edits are drafts until Save. Leaving with unsaved edits asks first instead of dropping them.
  const localUnsaved = useRef<{ unsaved: boolean; save: () => Promise<void> }>({ unsaved: false, save: async () => {} });
  const leaveDialog = useRef<HTMLDialogElement>(null);
  const pendingLeave = useRef<(() => void) | null>(null);
  const savedProviderName = state?.providers.find((provider) => provider.id === state.activeProviderId)?.name;
  function settingsUnsaved() {
    if (page === "workbench" || page === "schedules" || !state) return false;
    return (
      keyChanged ||
      localUnsaved.current.unsaved ||
      (savedProviderName !== undefined && providerName !== savedProviderName) ||
      stableJson(draft) !== stableJson(state.settings)
    );
  }
  function leaveSettings(next: () => void) {
    if (!settingsUnsaved()) return next();
    pendingLeave.current = next;
    leaveDialog.current?.showModal();
  }
  function discardSettings() {
    if (state) setDraft(state.settings);
    setApiKey("");
    setKeyChanged(false);
    if (savedProviderName !== undefined) setProviderName(savedProviderName);
    localUnsaved.current = { unsaved: false, save: async () => {} };
  }
  async function finishLeave(choice: "save" | "discard") {
    leaveDialog.current?.close();
    if (choice === "save" && !(await saveSettings(localUnsaved.current.save))) return;
    if (choice === "discard") discardSettings();
    const next = pendingLeave.current;
    pendingLeave.current = null;
    next?.();
  }
  async function changeApprovalMode(mode: Settings["approvalMode"]) {
    const runId = busy && run ? run.id : undefined;
    const previous = state?.settings.approvalMode || "never";
    // While a task runs the switch is for that task only; otherwise it sets the default for new tasks.
    if (runId) setRunModes((old) => ({ ...old, [runId]: mode }));
    else {
      setState((old) =>
        old ? { ...old, settings: { ...old.settings, approvalMode: mode } } : old,
      );
      update("approvalMode", mode);
    }
    await action("approval-mode", async () => {
      try {
        const result = await api<{ settings: Settings; hasApiKey: boolean }>(
          "/api/approval-mode",
          { method: "PUT", body: json({ mode, ...(runId ? { runId } : {}) }) },
        );
        if (!runId) setState((old) => (old ? { ...old, ...result } : old));
      } catch (error) {
        if (runId) setRunModes((old) => { const next = { ...old }; delete next[runId]; return next; });
        else {
          setState((old) =>
            old
              ? { ...old, settings: { ...old.settings, approvalMode: previous } }
              : old,
          );
          update("approvalMode", previous);
        }
        throw error;
      }
    });
  }
  async function changeProvider(id: string, model?: string) {
    // Each "+ Add" entry in the provider menu starts from one of these.
    const PROVIDER_PRESETS: Record<string, { name: string; baseUrl: string }> = {
      "add:openrouter": { name: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1" },
      "add:gemini": { name: "Google AI Studio", baseUrl: GEMINI_STUDIO_BASE_URL },
      "add:vertex": { name: "Vertex AI", baseUrl: VERTEX_EXPRESS_BASE_URL },
      "add:custom": { name: "New provider", baseUrl: "https://api.openai.com/v1" },
    };
    await action("provider", async () => {
      const add = id.startsWith("add:");
      const result = await api<Pick<AppState, "settings" | "providers" | "activeProviderId" | "hasApiKey" | "modelInfo">>("/api/providers", {
        method: id === "remove" ? "DELETE" : add ? "POST" : "PUT",
        body: json(id === "remove" ? { id: state?.activeProviderId } : add ? (PROVIDER_PRESETS[id] ?? PROVIDER_PRESETS["add:custom"]) : { id, model }),
      });
      if (id === "remove" && state?.activeProviderId) {
        // Drop the removed provider's saved "models in chat" choice with it.
        const removed = state.activeProviderId;
        const saved = await readVisibleModels();
        if (removed in saved) {
          delete saved[removed];
          await chrome.storage.local.set({ visibleModels: saved });
        }
      }
      setState(old => old ? { ...old, ...result } : old); setDraft(result.settings);
      setProviderName(result.providers.find(provider => provider.id === result.activeProviderId)?.name || "Provider");
      setApiKey(""); setKeyChanged(false);
    });
  }

  // Before the first model is connected nothing can be sent, so this is where a new user is asked.
  if (state && !state.settings.model && dataNotice.agreed !== true)
    return <div className="app-shell">{dataNotice.agreed === false && <DataNotice onAgree={dataNotice.agree} />}</div>;
  return (
    <div className="app-shell">
      <header className="extension-header">
        <button
          className={page === "workbench" ? "brand" : "back-to-chat"}
          aria-label={page === "workbench" ? t("Rove workbench") : t("Back to chat")}
          onClick={() => leaveSettings(() => setPage("workbench"))}
        >
          {page === "workbench" ? (
            <>
              <Route size={20} />
              <span>Rove</span>
            </>
          ) : (
            <>
              <ArrowLeft size={17} />
              <span>{t("Back to chat")}</span>
            </>
          )}
        </button>
        <div className="header-actions">
          <button
            className="icon-button"
            aria-label={theme === "light" ? t("Use dark mode") : t("Use light mode")}
            title={theme === "light" ? t("Dark mode") : t("Light mode")}
            onClick={() => appearance.setPreference(theme === "light" ? "dark" : "light")}
          >
            {theme === "light" ? <Moon size={17} /> : <Sun size={17} />}
          </button>
          <button
            className={`icon-button ${page === "schedules" ? "selected" : ""}`}
            aria-label={t("Scheduled tasks")}
            title={t("Scheduled tasks")}
            aria-pressed={page === "schedules"}
            onClick={() => (page === "schedules" ? setPage("workbench") : leaveSettings(() => setPage("schedules")))}
          >
            <CalendarClock size={18} />
          </button>
          <button
            className="icon-button"
            aria-label={t("Task history")}
            title={t("History")}
            onClick={() => historyDialog.current?.open()}
          >
            <History size={18} />
          </button>
          {(
            <button
              className="icon-button"
              aria-label={t("New task")}
              title={atCapacity ? t("Up to {n} tasks can run at once.", { n: state?.settings.maxAtOnce ?? 5 }) : t("New task")}
              onClick={() =>
                leaveSettings(() => {
                  chooseChat(null);
                  setNewChatVersion((value) => value + 1);
                  setPage("workbench");
                })
              }
            >
              <Plus size={20} />
            </button>
          )}
          <button
            className={`icon-button ${settingsOpen ? "selected" : ""}`}
            aria-label={t("Settings")}
            title={t("Settings")}
            onPointerEnter={() => void configuration.load().catch(() => {})}
            aria-pressed={settingsOpen}
            onClick={() =>
              !settingsOpen ? setPage("settings") : leaveSettings(() => setPage("workbench"))
            }
          >
            <Settings2 size={18} />
          </button>
        </div>
      </header>
      {state && (
        <Sessions
          tabs={state.bridge.tabs}
          inPanel={home.panel}
          runs={state.runs}
          activeIds={activeIds}
          selectedId={selectedId}
          onDismiss={(ids) => markSeen(ids, true)}
          onStop={(id) => void api(`/api/runs/${id}/stop`, { method: "POST" }).catch((e) => setError(e.message))}
          onError={setError}
          onOpen={(id) =>
            leaveSettings(() => {
              chooseChat(id);
              setPage("workbench");
            })
          }
        />
      )}
      <main className="main-shell">
        {newVersion && (
          <div className="message update" role="status">
            <RefreshCw size={16} />
            <span>{t("Rove {version} is ready.", { version: newVersion })}</span>
            <button
              type="button"
              className="text-button"
              disabled={activeIds.length > 0}
              title={activeIds.length ? t("Available once the running tasks are done") : undefined}
              onClick={() => leaveSettings(() => void api("/api/update", { method: "POST" }).catch((e) => setError(e.message)))}
            >
              {t("Restart Rove")}
            </button>
          </div>
        )}
        {error && (
          <div className="message error" role="alert">
            <CircleAlert size={17} />
            <span>{error}</span>
            <button
              className="icon-button"
              aria-label={t("Dismiss error")}
              onClick={() => setError("")}
            >
              <X size={15} />
            </button>
          </div>
        )}
        {notice && (
          <div className="toast">
            <Check size={15} />
            {t(notice)}
          </div>
        )}
        {!state ? (
          <div className="loading-state">
            <LoaderCircle size={22} className="spin" />
            <span>{t("Connecting…")}</span>
          </div>
        ) : (
          <>
            <div className="workbench-slot" hidden={page !== "workbench"}>
              <Workbench
                newChatVersion={newChatVersion}
                state={state}
                setState={setState}
                run={run}
                chatEnd={run && !run.events.length && chatEnd?.id === run.id ? chatEnd : undefined}
                activeRun={activeRun}
                busy={busy}
                pending={pending}
                action={action}
                setPage={setPage}
                selectRun={chooseChat}
                homeTab={home.panel ? home.tabId ?? null : undefined}
                mergeRun={mergeRun}
                streamConnected={streamConnected}
                changeApprovalMode={changeApprovalMode}
                approvalMode={(run && runModes[run.id]) || state.settings.approvalMode}
                visible={page === "workbench"}
              />
            </div>
            {page === "schedules" && Schedules && (
              <Schedules
                state={state}
                openRun={(id) => {
                  chooseChat(id);
                  setPage("workbench");
                }}
              />
            )}
            {settingsOpen && Configuration && (
              <Configuration
                appearance={appearance}
                providerName={providerName}
                setProviderName={setProviderName}
                changeProvider={changeProvider}
                state={state}
                draft={draft}
                update={update}
                page={page as SettingsPage}
                setPage={setPage}
                pending={pending}
                action={action}
                saveSettings={saveSettings}
                apiKey={apiKey}
                setApiKey={(value) => {
                  setApiKey(value);
                  setKeyChanged(true);
                }}
                keyChanged={keyChanged}
                notice={setNotice}
                reportUnsaved={(unsaved, save) => {
                  localUnsaved.current = { unsaved, save };
                }}
              />
            )}
          </>
        )}
      </main>
      <dialog
        ref={leaveDialog}
        className="history-dialog leave-dialog"
        aria-labelledby="leave-title"
      >
        <h2 id="leave-title">{t("Unsaved changes")}</h2>
        <p>{t("Your settings changes are not saved yet.")}</p>
        <div className="leave-actions">
          <button type="button" className="button secondary" onClick={() => leaveDialog.current?.close()}>
            {t("Keep editing")}
          </button>
          <button type="button" className="button secondary" onClick={() => void finishLeave("discard")}>
            {t("Discard")}
          </button>
          <button type="button" className="button primary" onClick={() => void finishLeave("save")}>
            {t("Save")}
          </button>
        </div>
      </dialog>
      <Announcer />
      <HistoryPanel
        handle={historyDialog}
        runs={state?.runs || []}
        selectedId={selectedId}
        onSelect={(id) =>
          leaveSettings(() => {
            chooseChat(id);
            setPage("workbench");
          })
        }
      />
    </div>
  );
}
/** The panel's one polite live region: short news, such as a task finishing, without reading the chat out. */
function Announcer() {
  const { text, serial } = useAnnouncement();
  return (
    <div className="visually-hidden" role="status" aria-live="polite" aria-atomic="true" data-announcer>
      <span key={serial}>{text}</span>
    </div>
  );
}
