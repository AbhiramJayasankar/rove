import { useEffect, useRef, useState, type ReactNode } from "react";
import { Check, ChevronDown, Square, TriangleAlert, X } from "lucide-react";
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
  const running = isRunning(run);
  const inUseChip = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    void inUseChip.current?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [running, run.currentTab]);
  if (!run.tabs?.length) return null;
  // Chrome gives the numbers of closed tabs out again, so an ended session's tab has to show the same site still.
  const isOpen = (tab: RunTab) => open.some((item) => item.id === tab.tabId && (running || (siteOf(tab.url) ? siteOf(item.url) === siteOf(tab.url) : item.url === tab.url)));
  const show = (tab: RunTab) => {
    // The panel belongs to single tabs: it goes along, which Chrome allows only within the click itself.
    if (inPanel && isOpen(tab)) {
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
        const gone = !isOpen(tab);
        const name = tab.title || site || tab.url;
        return (
          <li key={tab.tabId}>
            <button
              type="button"
              className={`session-tab ${inUse ? "in-use" : ""} ${gone ? "gone" : ""}`}
              title={`${name}\n${tab.url}${gone ? `\n${t("Closed. Press to open it again.")}` : ""}`}
              aria-current={inUse ? "true" : undefined}
              ref={inUse ? inUseChip : undefined}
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

/** What a queued session waits for. */
export function useWaitsFor() {
  const t = useT();
  return (run: Pick<RunRecord, "after">, runs: readonly Pick<RunRecord, "id" | "handle" | "status">[]) => {
    const names = (run.after ?? []).map((id) => runs.find((other) => other.id === id)).filter((other) => other && other.status !== "completed").map((other) => other!.handle).filter(Boolean);
    return names.length ? t("Waits for {names}", { names: names.join(", ") }) : t("Waits for a free place");
  };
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
  // Subs fold away by themselves once all of them have ended, unless the user opened or folded them.
  const [folds, setFolds] = useState<Record<string, boolean>>({});
  const waitsFor = useWaitsFor();
  const active = activeIds.map((id) => runs.find((run) => run.id === id)).filter((run): run is RunRecord => !!run);
  const queued = runs.filter((run) => run.status === "queued");
  const ended = runs.filter((run) => run.listed && !activeIds.includes(run.id) && run.status !== "queued").sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const fresh = ended.filter((run) => run.unseen);
  const finished = ended.filter((run) => run.unseen || ended.filter((other) => !other.unseen).indexOf(run) < RECENT);
  const all = [...active, ...queued, ...finished];
  if (!all.some((run) => run.id !== selectedId)) {
    // Only the session on screen, which the chat below already shows: just its tabs, while it works.
    const only = active[0];
    return only?.tabs?.length ? <div className="sessions only-tabs"><SessionTabs run={only} open={tabs} inPanel={inPanel} onError={onError} /></div> : null;
  }
  // A sub-session stands under the one it works for. A separate one stands alone, whoever started it.
  const childOf = (run: RunRecord) => (run.startedBy && run.kind !== "separate" && all.some((other) => other.id === run.startedBy) ? run.startedBy : undefined);
  const subsOf = (run: RunRecord) => all.filter((one) => childOf(one) === run.id).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const under = (run: RunRecord): RunRecord[] => subsOf(run).flatMap((sub) => [sub, ...under(sub)]);
  const isEnded = (run: RunRecord) => !isRunning(run) && run.status !== "queued";
  const asking = active.filter((run) => run.status === "awaiting_approval").length;
  const summary = [
    active.length - asking > 0 && t("{n} working", { n: active.length - asking }),
    asking > 0 && t("{n} waiting for you", { n: asking }),
    queued.length > 0 && t("{n} queued", { n: queued.length }),
    finished.length > 0 && t("{n} finished", { n: finished.length }),
  ].filter(Boolean).join(", ");
  const toggle = () => {
    setClosed(!closed);
    try { localStorage.setItem(CLOSED_KEY, closed ? "0" : "1"); } catch {}
  };
  const row = (run: RunRecord, depth: number): ReactNode => {
    const running = isRunning(run), waiting = run.status === "awaiting_approval", done = run.status === "completed", held = run.status === "queued";
    const state = waiting ? "waiting" : running ? "running" : held ? "queued" : done ? "finished" : "failed";
    const short = run.prompt.slice(0, 60);
    const subs = subsOf(run), busy = subs.filter((sub) => !isEnded(sub)).length;
    const folded = folds[run.id] ?? (subs.length > 0 && !busy && !under(run).some((sub) => sub.id === selectedId));
    return (
      <li key={run.id} className="session-group">
        <div className={`session ${state} ${run.unseen ? "fresh" : ""} ${run.id === selectedId ? "selected" : ""}`}>
          <div className="session-line">
            <button type="button" className="session-open" title={run.prompt} aria-current={run.id === selectedId ? "true" : undefined} onClick={() => onOpen(run.id)}>
              <span className="session-state" aria-hidden="true">{running || held ? null : done ? <Check size={13} /> : <TriangleAlert size={13} />}</span>
              {depth > 0 && run.handle && <span className="session-handle" aria-hidden="true">{run.handle}</span>}
              <span className="session-name">{run.prompt}</span>
              <span className="visually-hidden">{waiting || held ? "" : running ? t("Working") : done ? t("Finished") : t("Did not finish")}</span>
              {waiting ? <em>{t("Needs you")}</em> : held ? <span className="session-waits">{waitsFor(run, runs)}</span> : running ? <Elapsed since={run.turnAt ?? run.createdAt} /> : <Ago time={run.updatedAt} language={language} />}
            </button>
            {running || held ? (
              <button type="button" className="session-act" aria-label={t("Stop {name}", { name: short })} title={t("Stop")} onClick={() => onStop(run.id)}>
                <Square size={10} fill="currentColor" />
              </button>
            ) : (
              <button type="button" className="session-act" aria-label={t("Dismiss {name}", { name: short })} title={t("Dismiss")} onClick={() => onDismiss([run, ...under(run).filter(isEnded)].map((one) => one.id))}>
                <X size={13} />
              </button>
            )}
          </div>
          <SessionTabs run={run} open={tabs} inPanel={inPanel} onError={onError} />
        </div>
        {subs.length > 0 && (
          <>
            <button type="button" className="session-fold" aria-expanded={!folded} onClick={() => setFolds({ ...folds, [run.id]: !folded })}>
              <ChevronDown size={12} aria-hidden="true" />
              {subs.length === 1 ? t("1 sub-session") : t("{n} sub-sessions", { n: subs.length })}
              {folded && busy > 0 && `, ${t("{n} working", { n: busy })}`}
            </button>
            {!folded && <ul className="session-subs">{subs.map((sub) => row(sub, depth + 1))}</ul>}
          </>
        )}
      </li>
    );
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
          {all.filter((run) => !childOf(run)).map((run) => row(run, 0))}
        </ul>
      )}
    </nav>
  );
}
