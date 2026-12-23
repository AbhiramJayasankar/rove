import { Check, TriangleAlert, X } from "lucide-react";
import type { RunRecord } from "../shared/types";
import { useT } from "./i18n";

/** Finished tasks shown before the row says how many more there are. */
const FINISHED = 12;

/** One row for every task that wants the user's eye: those running now, so that one in the background is
 *  never out of sight, and those that ended and have not been looked at. Opening a finished one, or
 *  putting it away, takes it out of the row; it stays in the history. */
export default function ActiveTasks({
  runs,
  activeIds,
  selectedId,
  onOpen,
  onSeen,
}: {
  runs: RunRecord[];
  activeIds: string[];
  selectedId: string | null;
  onOpen: (id: string) => void;
  onSeen: (ids: string[]) => void;
}) {
  const t = useT();
  const active = activeIds.map((id) => runs.find((run) => run.id === id)).filter((run): run is RunRecord => !!run);
  const finished = runs.filter((run) => run.unseen && !activeIds.includes(run.id)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  // One task on screen needs no row; it appears when there is anything else to see.
  if (!finished.length && active.length < 2 && !(active.length === 1 && active[0].id !== selectedId)) return null;
  return (
    <nav className="active-tasks" aria-label={t("Tasks")}>
      {active.map((run) => {
        const waiting = run.status === "awaiting_approval";
        return (
          <button
            key={run.id}
            type="button"
            className={`active-task ${run.id === selectedId ? "selected" : ""} ${waiting ? "waiting" : ""}`}
            aria-current={run.id === selectedId ? "true" : undefined}
            title={run.prompt}
            onClick={() => onOpen(run.id)}
          >
            <span className={`status-dot ${run.status}`} aria-hidden="true" />
            <span className="active-task-name">{run.prompt}</span>
            {waiting && <em>{t("Needs you")}</em>}
          </button>
        );
      })}
      {finished.slice(0, FINISHED).map((run) => {
        const done = run.status === "completed";
        return (
          <div key={run.id} className={`active-task finished ${done ? "" : "failed"}`}>
            <button type="button" className="finished-open" title={run.prompt} onClick={() => onOpen(run.id)}>
              {done ? <Check size={13} aria-hidden="true" /> : <TriangleAlert size={13} aria-hidden="true" />}
              <span className="active-task-name">{run.prompt}</span>
              <span className="visually-hidden">{done ? t("Finished") : t("Did not finish")}</span>
            </button>
            <button type="button" className="finished-dismiss" aria-label={t("Dismiss {name}", { name: run.prompt.slice(0, 60) })} title={t("Dismiss")} onClick={() => onSeen([run.id])}>
              <X size={12} />
            </button>
          </div>
        );
      })}
      {finished.length > FINISHED && <span className="active-tasks-more">{t("{n} more in the history", { n: finished.length - FINISHED })}</span>}
      {finished.length > 1 && (
        <button type="button" className="active-tasks-clear" onClick={() => onSeen(finished.map((run) => run.id))}>
          {t("Dismiss all")}
        </button>
      )}
    </nav>
  );
}
