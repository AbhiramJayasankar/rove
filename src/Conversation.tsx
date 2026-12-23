import type { RunRecord } from "../shared/types";
import { memo, useState, useEffect, useLayoutEffect, useRef, useMemo, useImperativeHandle, type Ref, type RefObject } from "react";
import { Pencil, X, Check, FileText } from "lucide-react";
import ExecutionLog from "./ExecutionLog";
import { AssistantMessage, CopyButton, MessageTime, tokensPerSecond } from "./ui";
import { useT } from "./i18n";
import { RunImage } from "./RunImage";
import { tokenCount } from "./ModelPicker";
export type ConversationHandle = { editLatest: () => void };
type Turn = { id: number; prompt: string; events: RunRecord["events"]; time: string };
/** Turns that fill the tallest window; the rest of a long chat follows a moment later. */
const FIRST_TURNS = 3;
export default memo(function Conversation({
  run,
  partial,
  onEdit,
  disabled,
  onReply,
  replyPending,
  editorRef,
  scroller,
  follows,
}: {
  run: RunRecord;
  /** Only the newest events are here; the earlier ones follow. */
  partial?: boolean;
  /** The functions and refs must stay the same between renders. */
  onEdit: (id: number, message: string) => Promise<boolean>;
  disabled: boolean;
  onReply?: (message: string) => Promise<void>;
  replyPending?: boolean;
  editorRef?: Ref<ConversationHandle>;
  /** The box this chat scrolls in, and whether that is held at its end. */
  scroller: RefObject<HTMLElement | null>;
  follows: RefObject<boolean>;
}) {
  const [editing, setEditing] = useState<number | null>(null);
  // Split into turns once per change. A turn whose events did not change keeps the same array, so
  // it does not render again for every new event of the turn that is being written.
  const previousTurns = useRef<Turn[]>([]);
  const turns = useMemo(() => {
    const next: Turn[] = [{ id: 0, prompt: run.prompt, events: [], time: run.createdAt }];
    for (const event of run.events) {
      if (event.type === "user_message")
        next.push({ id: event.id, prompt: event.data.message, events: [], time: event.time });
      else next.at(-1)!.events.push(event);
    }
    // The first of the newest events are the end of a turn whose start is not here yet.
    if (partial) next.shift();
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
  }, [run.events, run.prompt, run.createdAt, partial]);
  // The newest compaction that ended, well or not. One started after it is still going.
  const compacted = useMemo(
    () => run.events.findLast((event) => event.type === "context_compacted" || event.type === "compaction_failed")?.id ?? 0,
    [run.events],
  );
  useImperativeHandle(editorRef, () => ({
    editLatest() {
      setEditing(turns.at(-1)!.id);
    },
  }));
  // A chat opens at its end, so its newest turns are what is on screen. Earlier ones are added above
  // them a few at a time, while the page stays responsive, until the chat is whole; the view must not
  // move while that happens. (A chat that opens elsewhere has all its turns from the start.) Nothing is
  // taken off again, so scrolling, find-in-page, copying and screen readers work on all of it.
  const [oldest, setOldest] = useState<number | null>(() =>
    follows.current && (partial || turns.length > FIRST_TURNS) ? turns[Math.max(0, turns.length - FIRST_TURNS)].id : null,
  );
  const missing = oldest === null ? 0 : Math.max(0, turns.findIndex((turn) => turn.id === oldest));
  const pace = useRef({ size: 1, began: 0 });
  function addEarlier() {
    pace.current.began = performance.now();
    const next = Math.max(0, missing - pace.current.size);
    setOldest(next || partial ? turns[next].id : null);
  }
  const height = useRef(0);
  useLayoutEffect(() => {
    const box = scroller.current;
    if (!box) return;
    if (follows.current) box.scrollTop = box.scrollHeight;
    // Chrome keeps the view in place by itself, except at the very top.
    else if (box.scrollTop < 1 && height.current) box.scrollTop = box.scrollHeight - height.current;
    height.current = missing || partial ? box.scrollHeight : 0;
    // Short turns: go on until the screen is full, before anything is drawn.
    if (missing && box.scrollHeight < box.clientHeight * 1.5) {
      pace.current.size *= 2;
      addEarlier();
    }
  }, [missing, partial]);
  useEffect(() => {
    if (!missing) return;
    // Adding some should take about a frame, whatever the turns and the computer are like.
    if (pace.current.began) {
      const took = performance.now() - pace.current.began;
      if (took > 24) pace.current.size = Math.max(1, Math.floor(pace.current.size / 2));
      else if (took < 10) pace.current.size *= 2;
    }
    const timer = setTimeout(addEarlier, 1);
    return () => clearTimeout(timer);
  }, [missing, turns]);
  return (
    <>
      {turns.slice(missing).map((turn, index, shown) => {
        const last = index === shown.length - 1;
        return (
          <TurnView
            key={`${run.id}:${turn.id}`}
            runId={run.id}
            turn={turn}
            runStatus={last ? run.status : undefined}
            compacted={run.status === "running" ? compacted : Infinity}
            editing={editing === turn.id}
            setEditing={setEditing}
            disabled={disabled}
            onEdit={onEdit}
            onReply={onReply}
            replyPending={last && replyPending}
          />
        );
      })}
    </>
  );
});

/** How an earlier turn ended. One that a message sent during the task came after has no end of its own. */
const endedAs = (status?: RunRecord["status"]): RunRecord["status"] =>
  !status || status === "running" || status === "awaiting_approval" ? "completed" : status;
/** One message of the user's and everything Rove did about it. */
const TurnView = memo(function TurnView({
  runId,
  turn,
  runStatus,
  compacted,
  editing,
  setEditing,
  disabled,
  onEdit,
  onReply,
  replyPending,
}: {
  runId: string;
  turn: Turn;
  /** The chat's status, for its last turn; an earlier turn has the one it ended with. */
  runStatus?: RunRecord["status"];
  /** Compactions started after this event are still going. */
  compacted: number;
  editing: boolean;
  setEditing: (id: number | null) => void;
  disabled: boolean;
  onEdit: (id: number, message: string) => Promise<boolean>;
  onReply?: (message: string) => Promise<void>;
  replyPending?: boolean;
}) {
  const t = useT();
  const { events } = turn;
  const status: RunRecord["status"] =
    runStatus ?? endedAs(events.findLast((event) => event.type === "status")?.data.status);
  const attachments = events.filter((event) => event.type === "attachment");
  // An answer that Rove's own check sent back, once a new one stands in its place: the user asked once.
  const replaced = useMemo(() => {
    const answers = events.filter((event) => event.type === "model_response" && !event.data.message?.tool_calls?.length && event.data.message?.content);
    return new Set(events.flatMap((event) => {
      if (event.type !== "answer_check" || event.data.verdict !== "fail") return [];
      const before = answers.findLast((answer) => answer.id < event.id);
      return before && answers.some((answer) => answer.id > event.id) ? [before.id] : [];
    }));
  }, [events]);
  return (
    <section className="conversation-turn">
      {editing ? (
        <MessageEditor turn={turn} disabled={disabled} onEdit={onEdit} close={() => setEditing(null)} />
      ) : (
        <div className="message-row user">
          <div className="user-message">
            <span>
              {turn.prompt}
              {attachments.length > 0 && (
                <span className="sent-attachments">
                  {attachments.map((event) => (
                    <span className="attachment-chip" key={event.id}>
                      {event.data.kind === "image" && (typeof event.data.dataUrl === "string" || event.data.image) ? (
                        <RunImage source={{ ...event.data, runId, eventId: event.id }} alt="" />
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
              onClick={() => setEditing(turn.id)}
            >
              <Pencil size={13} />
            </button>
            <MessageTime time={turn.time} />
          </div>
        </div>
      )}
      <ExecutionLog
        events={events}
        status={status}
        onReply={onReply}
        replyPending={replyPending}
      />
      {events.map((event) =>
        event.type === "model_response" &&
        !event.data.message?.tool_calls?.length &&
        event.data.message?.content ? replaced.has(event.id) ? (
          <details key={event.id} className="replaced-answer">
            <summary>{t("First answer, revised after a check")}</summary>
            <AssistantMessage content={String(event.data.message.content)} time={event.time} speed={tokensPerSecond(event)} />
          </details>
        ) : (
          <AssistantMessage
            key={event.id}
            content={String(event.data.message.content)}
            time={event.time}
            speed={tokensPerSecond(event)}
          />
        ) : event.type === "compaction_started" ? (
          event.id < compacted ? null : (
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
          <div key={event.id} className="activity-error">
            {String(event.data.message)}
          </div>
        ) : null,
      )}
    </section>
  );
});

/** The user's message, being changed. */
function MessageEditor({ turn, disabled, onEdit, close }: {
  turn: Turn;
  disabled: boolean;
  onEdit: (id: number, message: string) => Promise<boolean>;
  close: () => void;
}) {
  const t = useT();
  const [draft, setDraft] = useState(turn.prompt);
  const editInput = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const input = editInput.current;
    if (!input) return;
    input.style.height = "0px";
    input.style.height = `${Math.min(180, Math.max(28, input.scrollHeight))}px`;
  }, [draft]);
  return (
    <form
      className="message-editor"
      onSubmit={async (event) => {
        event.preventDefault();
        if (!draft.trim() || disabled) return;
        if (await onEdit(turn.id, draft.trim())) close();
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
            close();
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
          onClick={close}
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
