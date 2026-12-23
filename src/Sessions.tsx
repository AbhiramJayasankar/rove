import { useEffect, useState } from "react";
import { Check, ChevronDown, CornerDownRight, Square, TriangleAlert, X } from "lucide-react";
import type { RunRecord, RunTab, TabInfo } from "../shared/types";
import { api } from "./transport";
import { useLanguage, useT } from "./i18n";

/** Finished sessions already looked at that stay in the list; the history has the rest. */
const RECENT = 5;
const CLOSED_KEY = "rove.sessions.closed";
const isRunning = (run: RunRecord) => run.status === "running" || run.status === "awaiting_approval";
const siteOf = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
};

/** The time, renewed often enough for what is shown with it. */
function useNow(every: number) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), every);
    return () => clearInterval(timer);
  }, [every]);
  return now;
}
function Elapsed({ since }: { since: string }) {
  const seconds = Math.max(0, Math.floor((useNow(1000) - Date.parse(since)) / 1000));
  const parts = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60];
  const shown = parts[0] ? parts : parts.slice(1);
  return <time>{shown.map((part, index) => (index ? String(part).padStart(2, "0") : part)).join(":")}</time>;
}
function Ago({ time, language }: { time: string; language: string }) {
  const minutes = Math.floor((useNow(20_000) - Date.parse(time)) / 60_000);
  const format = new Intl.RelativeTimeFormat(language, { style: "narrow", numeric: "auto" });
  return (
    <time dateTime={time} title={new Date(time).toLocaleString()}>
      {minutes < 1 ? format.format(0, "second") : minutes < 60 ? format.format(-minutes, "minute") : minutes < 1440 ? format.format(-Math.floor(minutes / 60), "hour") : format.format(-Math.floor(minutes / 1440), "day")}
    </time>
  );
}

/** The tabs a session works in. The one in use is marked; a press brings a tab to the front. */
function SessionTabs({ run, open, inPanel, onError }: { run: RunRecord; open: TabInfo[]; inPanel: boolean; onError: (message: string) => void }) {
  const t = useT();
  if (!run.tabs?.length) return null;
  const running = isRunning(run);
  const show = (tab: RunTab) => {
    // The panel belongs to single tabs: it goes along, which Chrome allows only within the click itself.
    if (inPanel && open.some((item) => item.id === tab.tabId)) {
      void chrome.sidePanel.setOptions({ tabId: tab.tabId, path: "index.html", enabled: true });
      void chrome.sidePanel.open({ tabId: tab.tabId }).catch(() => {});
    }
    void api(`/api/runs/${run.id}/tab`, { method: "POST", body: JSON.stringify({ tabId: tab.tabId }) }).catch((error: Error) => onError(error.message));
  };
  return (
    <ul className="session-tabs" aria-label={t("Tabs")}>
      {run.tabs.map((tab) => {
        const site = siteOf(tab.url);
        const inUse = running && tab.tabId === run.currentTab;
        const gone = !open.some((item) => item.id === tab.tabId && (running || siteOf(item.url) === site));
        const name = tab.title || site || tab.url;
        return (
          <li key={tab.tabId}>
            <button
              type="button"
              className={`session-tab ${inUse ? "in-use" : ""} ${gone ? "gone" : ""}`}
              title={`${name}\n${tab.url}${gone ? `\n${t("Closed. Press to open it again.")}` : ""}`}
              aria-current={inUse ? "true" : undefined}
              ref={inUse ? (chip) => chip?.scrollIntoView?.({ block: "nearest", inline: "nearest" }) : undefined}
              onClick={() => show(tab)}
            >
              <span className="site-letter" aria-hidden="true">{(site || name).charAt(0)}</span>
              <span className="session-tab-name">{name}</span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/** Everything Rove works on, and what it has finished, at the top of every chat: what each session is, where it
 *  stands and which tabs it works in. A finished one stays until it is dismissed; the history keeps all of them. */
export default function Sessions({
  runs,
  activeIds,
  selectedId,
  tabs,
  inPanel,
  onOpen,
  onDismiss,
  onStop,
  onError,
}: {
  runs: RunRecord[];
  activeIds: string[];
  selectedId: string | null;
  tabs: TabInfo[];
  inPanel: boolean;
  onOpen: (id: string) => void;
  onDismiss: (ids: string[]) => void;
  onStop: (id: string) => void;
  onError: (message: string) => void;
}) {
  const t = useT(), { language } = useLanguage();
  const [closed, setClosed] = useState(() => {
    try { return localStorage.getItem(CLOSED_KEY) === "1"; } catch { return false; }
  });
  const active = activeIds.map((id) => runs.find((run) => run.id === id)).filter((run): run is RunRecord => !!run);
  const ended = runs.filter((run) => run.listed && !activeIds.includes(run.id)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const fresh = ended.filter((run) => run.unseen);
  const finished = ended.filter((run) => run.unseen || ended.filter((other) => !other.unseen).indexOf(run) < RECENT);
  const all = [...active, ...finished];
  if (!all.some((run) => run.id !== selectedId)) {
    // Only the session on screen, which the chat below already shows: just its tabs, while it works.
    const only = active[0];
    return only?.tabs?.length ? <div className="sessions only-tabs"><SessionTabs run={only} open={tabs} inPanel={inPanel} onError={onError} /></div> : null;
  }
  // A session that another one started stands under it.
  const childOf = (run: RunRecord) => (run.startedBy && all.some((other) => other.id === run.startedBy) ? run.startedBy : undefined);
  const ordered = all.filter((run) => !childOf(run)).flatMap((run) => [run, ...all.filter((other) => childOf(other) === run.id)]);
  const asking = active.filter((run) => run.status === "awaiting_approval").length;
  const summary = [
    active.length - asking > 0 && t("{n} working", { n: active.length - asking }),
    asking > 0 && t("{n} waiting for you", { n: asking }),
    finished.length > 0 && t("{n} finished", { n: finished.length }),
  ].filter(Boolean).join(", ");
  const toggle = () => {
    setClosed(!closed);
    try { localStorage.setItem(CLOSED_KEY, closed ? "0" : "1"); } catch {}
  };
  return (
    <nav className="sessions" aria-label={t("Sessions")}>
      <div className="sessions-head">
        <button type="button" className="sessions-toggle" aria-expanded={!closed} onClick={toggle}>
          <ChevronDown size={14} aria-hidden="true" />
          <span>{summary}</span>
          {closed && fresh.length > 0 && <span className="fresh-dot" title={t("Not looked at yet")} />}
        </button>
        {finished.length > 1 && !closed && (
          <button type="button" className="sessions-clear" onClick={() => onDismiss(finished.map((run) => run.id))}>
            {t("Dismiss finished")}
          </button>
        )}
      </div>
      {!closed && (
        <ul className="session-list">
          {ordered.map((run) => {
            const running = isRunning(run), waiting = run.status === "awaiting_approval", done = run.status === "completed";
            const state = waiting ? "waiting" : running ? "running" : done ? "finished" : "failed";
            const short = run.prompt.slice(0, 60);
            return (
              <li key={run.id} className={`session ${state} ${run.unseen ? "fresh" : ""} ${childOf(run) ? "child" : ""} ${run.id === selectedId ? "selected" : ""}`}>
                <div className="session-line">
                  <button type="button" className="session-open" title={run.prompt} aria-current={run.id === selectedId ? "true" : undefined} onClick={() => onOpen(run.id)}>
                    {childOf(run) && <CornerDownRight className="child-mark" size={13} aria-hidden="true" />}
                    <span className="session-state" aria-hidden="true">{running ? null : done ? <Check size={13} /> : <TriangleAlert size={13} />}</span>
                    <span className="session-name">{run.prompt}</span>
                    <span className="visually-hidden">{waiting ? "" : running ? t("Working") : done ? t("Finished") : t("Did not finish")}</span>
                    {waiting ? <em>{t("Needs you")}</em> : running ? <Elapsed since={run.turnAt ?? run.createdAt} /> : <Ago time={run.updatedAt} language={language} />}
                  </button>
                  {running ? (
                    <button type="button" className="session-act" aria-label={t("Stop {name}", { name: short })} title={t("Stop")} onClick={() => onStop(run.id)}>
                      <Square size={10} fill="currentColor" />
                    </button>
                  ) : (
                    <button type="button" className="session-act" aria-label={t("Dismiss {name}", { name: short })} title={t("Dismiss")} onClick={() => onDismiss([run.id])}>
                      <X size={13} />
                    </button>
                  )}
                </div>
                <SessionTabs run={run} open={tabs} inPanel={inPanel} onError={onError} />
              </li>
            );
          })}
        </ul>
      )}
    </nav>
  );
}
