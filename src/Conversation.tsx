import type { RunRecord } from "../shared/types";
import { useState, useEffect, useRef, useMemo, useImperativeHandle, type Ref } from "react";
import { Pencil, X, Check, FileText } from "lucide-react";
import ExecutionLog from "./ExecutionLog";
import { AssistantMessage, CopyButton, formatTime, tokensPerSecond } from "./ui";
import { useT } from "./i18n";
import { RunImage } from "./RunImage";
import { tokenCount } from "./ModelPicker";
export type ConversationHandle = { editLatest: () => void };
type Turn = { id: number; prompt: string; events: RunRecord["events"]; time: string };
export default function Conversation({
  run,
  onEdit,
  disabled,
  onReply,
  replyPending,
  editorRef,
}: {
  run: RunRecord;
  onEdit: (id: number, message: string) => Promise<boolean>;
  disabled: boolean;
  onReply?: (message: string) => Promise<void>;
  replyPending?: boolean;
  editorRef?: Ref<ConversationHandle>;
}) {
  const [editing, setEditing] = useState<number | null>(null);
  const t = useT();
  const [draft, setDraft] = useState("");
  const editInput = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const input = editInput.current;
    if (!input) return;
    input.style.height = "0px";
    input.style.height = `${Math.min(180, Math.max(28, input.scrollHeight))}px`;
  }, [editing, draft]);
  // Split into turns once per change. A turn whose events did not change keeps the same array, so
  // its activity log keeps its own index instead of rebuilding it for every new event.
  const previousTurns = useRef<Turn[]>([]);
  const turns = useMemo(() => {
    const next: Turn[] = [{ id: 0, prompt: run.prompt, events: [], time: run.createdAt }];
    for (const event of run.events) {
      if (event.type === "user_message")
        next.push({ id: event.id, prompt: event.data.message, events: [], time: event.time });
      else next.at(-1)!.events.push(event);
    }
    const old = new Map(previousTurns.current.map((turn) => [turn.id, turn]));
    const stable = next.map((turn) => {
      const before = old.get(turn.id);
      return before &&
        before.prompt === turn.prompt &&
        before.events.length === turn.events.length &&
        before.events.at(-1) === turn.events.at(-1)
        ? before
        : turn;
    });
    previousTurns.current = stable;
    return stable;
  }, [run.events, run.prompt, run.createdAt]);
  useImperativeHandle(editorRef, () => ({
    editLatest() {
      const latest = turns.at(-1)!;
      setDraft(latest.prompt);
      setEditing(latest.id);
    },
  }));
  return (
    <>
      {turns.map((turn, index) => {
        const last = index === turns.length - 1;
        const record = {
          ...run,
          events: turn.events,
          status: last
            ? run.status
            : turn.events.findLast((event) => event.type === "status")?.data
                .status || "completed",
        };
        const sentAt = turn.time;
        return (
          <section className="conversation-turn" key={`${run.id}:${turn.id}`}>
            {editing === turn.id ? (
              <form
                className="message-editor"
                onSubmit={async (event) => {
                  event.preventDefault();
                  if (!draft.trim() || disabled) return;
                  if (await onEdit(turn.id, draft.trim())) setEditing(null);
                }}
              >
                <textarea
                  ref={editInput}
                  rows={1}
                  aria-label={t("Edit message")}
                  value={draft}
                  onChange={(event) => setDraft(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Escape") {
                      event.preventDefault();
                      setEditing(null);
                    }
                    if (
                      event.key === "Enter" &&
                      !event.shiftKey &&
                      !event.nativeEvent.isComposing
                    ) {
                      event.preventDefault();
                      event.currentTarget.form?.requestSubmit();
                    }
                  }}
                  autoFocus
                  disabled={disabled}
                />
                <div className="message-editor-footer">
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={t("Cancel edit")}
                    title={t("Cancel edit")}
                    onClick={() => setEditing(null)}
                  >
                    <X size={14} />
                  </button>
                  <button
                    type="submit"
                    className="message-confirm-button"
                    aria-label={t("Save and run")}
                    title={t("Save and run")}
                    disabled={disabled || !draft.trim()}
                  >
                    <Check size={15} />
                  </button>
                </div>
              </form>
            ) : (
              <div className="message-row user">
                <div className="user-message">
                  <span>
                    {turn.prompt}
                    {turn.events.some((event) => event.type === "attachment") && (
                      <span className="sent-attachments">
                        {turn.events
                          .filter((event) => event.type === "attachment")
                          .map((event) => (
                            <span className="attachment-chip" key={event.id}>
                              {event.data.kind === "image" && (typeof event.data.dataUrl === "string" || event.data.image) ? (
                                <RunImage source={{ ...event.data, runId: run.id, eventId: event.id }} alt="" />
                              ) : (
                                <FileText size={13} aria-hidden="true" />
                              )}
                              <span>{String(event.data.name)}</span>
                            </span>
                          ))}
                      </span>
                    )}
                  </span>
                </div>
                <div className="message-meta">
                  <CopyButton text={turn.prompt} />
                  <button
                    type="button"
                    className="message-action"
                    aria-label={t("Edit message")}
                    title={t("Edit message")}
                    disabled={disabled}
                    onClick={() => {
                      setDraft(turn.prompt);
                      setEditing(turn.id);
                    }}
                  >
                    <Pencil size={13} />
                  </button>
                  <time dateTime={sentAt} title={new Date(sentAt).toLocaleString()}>{formatTime(sentAt)}</time>
                </div>
              </div>
            )}
            <ExecutionLog
              run={record}
              onReply={onReply}
              replyPending={replyPending}
            />
            {turn.events.map((event) =>
              event.type === "model_response" &&
              !event.data.message?.tool_calls?.length &&
              event.data.message?.content ? (
                <AssistantMessage
                  key={event.id}
                  content={String(event.data.message.content)}
                  meta={{ time: event.time, speed: tokensPerSecond(event) }}
                />
              ) : event.type === "compaction_started" ? (
                run.events.some((later) => later.id > event.id && (later.type === "context_compacted" || later.type === "compaction_failed")) ||
                run.status !== "running" ? null : (
                  <div key={event.id} className="compaction-divider pending" role="status">
                    <span>{t("Compacting conversation…")}</span>
                  </div>
                )
              ) : event.type === "context_compacted" ? (
                <CompactionDivider key={event.id} data={event.data} />
              ) : event.type === "compaction_failed" ? (
                <div key={event.id} className="activity-error">
                  {t("Could not compact this chat: {message}", { message: String(event.data.message) })}
                </div>
              ) : event.type === "error" ? (
                <div
                  key={event.id}
                  className={
                    event.type === "error" ? "activity-error" : "user-message"
                  }
                >
                  {String(event.data.message)}
                </div>
              ) : null,
            )}
          </section>
        );
      })}
    </>
  );
}

/** Where the model's summary took the place of the earlier chat. Click to read the summary. */
function CompactionDivider({ data }: { data: any }) {
  const t = useT();
  const before = Number(data.tokensBefore) || 0;
  const after = Number(data.tokensAfter) || 0;
  return (
    <details className="compaction-divider">
      <summary>
        <span>
          {data.trigger === "auto" ? t("Conversation compacted automatically") : t("Conversation compacted")}
          {before > 0 && after > 0 ? ` · ${t("{before} → {after} tokens", { before: tokenCount(before), after: tokenCount(after) })}` : ""}
        </span>
      </summary>
      <div className="compaction-summary">
        {data.instructions ? (
          <p className="compaction-instructions">
            {t("Instructions: {text}", { text: String(data.instructions) })}
          </p>
        ) : null}
        <pre>{String(data.summary || "")}</pre>
      </div>
    </details>
  );
}
