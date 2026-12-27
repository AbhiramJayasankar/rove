import { memo, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from "react";
import { Search, X } from "lucide-react";
import type { RunRecord } from "../shared/types";
import { statusLabels } from "./ui";
import { useT } from "./i18n";

export type HistoryHandle = { open: () => void };
/** While it is closed it does not follow the list of chats, which changes with every step of a task. */
const History = memo(HistoryDialog, (before, after) => !after.open && !before.open);
export default function HistoryPanel({ handle, ...props }: {
  handle: Ref<HistoryHandle>;
  runs: RunRecord[];
  selectedId: string | null;
  onSelect: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  useImperativeHandle(handle, () => ({ open: () => setOpen(true) }), []);
  return <History {...props} open={open} onClosed={() => setOpen(false)} />;
}
function HistoryDialog({
  open,
  onClosed,
  runs,
  selectedId,
  onSelect,
}: {
  open: boolean;
  onClosed: () => void;
  runs: RunRecord[];
  selectedId: string | null;
  onSelect: (id: string) => void;
}) {
  const [query, setQuery] = useState("");
  const dialogRef = useRef<HTMLDialogElement>(null);
  // Its content is made the first time it opens, and stays, with its place in the list.
  const used = useRef(false);
  used.current ||= open;
  useLayoutEffect(() => {
    if (open && !dialogRef.current?.open) dialogRef.current?.showModal();
  }, [open]);
  const t = useT();
  const filtered = runs.filter((run) =>
    run.prompt.toLowerCase().includes(query.toLowerCase()),
  );
  return (
    <dialog
      ref={dialogRef}
      className="history-dialog"
      aria-label={t("Task history")}
      onClose={() => {
        setQuery("");
        onClosed();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) dialogRef.current?.close();
      }}
    >
      {used.current && <>
      <div className="dialog-heading">
        <h2>{t("History")}</h2>
        <button
          className="icon-button"
          aria-label={t("Close history")}
          onClick={() => dialogRef.current?.close()}
        >
          <X size={18} />
        </button>
      </div>
      <label className="history-search">
        <Search size={16} />
        <input
          autoFocus
          aria-label={t("Search tasks")}
          placeholder={t("Search tasks")}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      </label>
      <div className="history-list">
        {filtered.map((run) => (
          <button
            key={run.id}
            className="history-item"
            aria-label={run.prompt}
            aria-describedby={`history-${run.id}-state history-${run.id}-time`}
            aria-current={selectedId === run.id ? "page" : undefined}
            onClick={() => {
              onSelect(run.id);
              dialogRef.current?.close();
            }}
          >
            <span
              className={`status-dot ${run.status}`}
              title={t(statusLabels[run.status])}
            />
            {/* The dot's colour says where the task stands; this says it to a screen reader. */}
            <span id={`history-${run.id}-state`} className="visually-hidden">{t(statusLabels[run.status] ?? run.status)}</span>
            <span className="history-item-title">{run.prompt}</span>
            <time id={`history-${run.id}-time`} dateTime={run.updatedAt}>
              {new Date(run.updatedAt).toLocaleDateString(undefined, {
                month: "short",
                day: "numeric",
              })}
            </time>
          </button>
        ))}
        {!filtered.length && (
          <p className="history-empty">
            {query ? t("No matching tasks.") : t("Your tasks will appear here.")}
          </p>
        )}
      </div>
      </>}
    </dialog>
  );
}
