import { useState, useEffect, useMemo } from "react";
import QuestionActivity from "./QuestionActivity";
import {
  Brain,
  ArrowDownToLine,
  Check,
  ChevronDown,
  Copy,
  FileText,
  LoaderCircle,
  Wrench,
} from "lucide-react";
import type { RunEvent, RunRecord } from "../shared/types";
import { AssistantMessage, json, speedText, ToolActivity, tokensPerSecond } from "./ui";
import { tokenCount } from "./ModelPicker";
import { useT } from "./i18n";
import { RunImage } from "./RunImage";

function reasoningText(message: any): string {
  const parts = [message?.reasoning_content, message?.reasoning];
  if (message?.reasoning_details)
    parts.push(
      typeof message.reasoning_details === "string"
        ? message.reasoning_details
        : json(message.reasoning_details),
    );
  return parts.filter((part) => typeof part === "string" && part).join("\n\n");
}
/** Calls with ids strictly between two ids; `calls` is in id order. */
function callsBetween(calls: RunEvent[], from: number, to: number) {
  let lo = 0, hi = calls.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (calls[mid].id <= from) lo = mid + 1;
    else hi = mid;
  }
  const found: RunEvent[] = [];
  for (let i = lo; i < calls.length && calls[i].id < to; i++) found.push(calls[i]);
  return found;
}
function indexEvents(events: RunEvent[]) {
  const requests: RunEvent[] = [];
  const calls: RunEvent[] = [];
  const questions: RunEvent[] = [];
  const replies: RunEvent[] = [];
  const results = new Map<unknown, RunEvent>();
  const responses = new Map<string, RunEvent>();
  const rejections = new Map<string, RunEvent>();
  const deltas = new Map<string, RunEvent[]>();
  for (const e of events) {
    switch (e.type) {
      case "model_request": requests.push(e); break;
      case "tool_call": calls.push(e); break;
      case "tool_result": results.set(e.data.callId, e); break;
      case "model_response": responses.set(`${e.data.step}:${e.data.attempt || 1}`, e); break;
      case "model_error": {
        const key = `${e.data.step}:${e.data.attempt}`;
        if (!rejections.has(key)) rejections.set(key, e);
        break;
      }
      case "model_delta": {
        const key = `${e.data.step}:${e.data.attempt || 1}`;
        const list = deltas.get(key);
        if (list) list.push(e);
        else deltas.set(key, [e]);
        break;
      }
      case "user_question": questions.push(e); break;
      case "user_reply": replies.push(e); break;
    }
  }
  return { requests, calls, results, responses, rejections, deltas, questions, replies };
}
export default function ExecutionLog({
  run,
  onReply,
  replyPending,
}: {
  run: RunRecord;
  onReply?: (message: string) => Promise<void>;
  replyPending?: boolean;
}) {
  const t = useT();
  const [expanded, setExpanded] = useState(false);
  const pendingQuestion =
    run.status === "awaiting_approval"
      ? run.events.findLast((event) =>
          [
            "user_question",
            "user_reply",
            "approval_required",
            "approval_decision",
          ].includes(event.type),
        )
      : undefined;
  const questionId =
    pendingQuestion?.type === "user_question" ? pendingQuestion.id : undefined;
  useEffect(() => {
    if (questionId !== undefined) setExpanded(true);
  }, [questionId]);
  // One pass over the events, redone only when they change; each step then looks up its parts.
  const { requests, calls, results, responses, rejections, deltas, questions, replies } = useMemo(
    () => indexEvents(run.events),
    [run.events],
  );
  const running = ["running", "awaiting_approval"].includes(run.status);
  if (!running && !requests.length && !calls.length) return null;
  return (
    <section className="execution-ledger">
      <button
        className="execution-summary"
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
      >
        <span className="execution-symbol">
          {running ? (
            <LoaderCircle size={17} className="spin" />
          ) : (
            <Wrench size={17} />
          )}
        </span>
        <span>
          <strong>
            {calls.length
              ? t(calls.length === 1 ? "{n} action" : "{n} actions", { n: calls.length })
              : running
                ? t("Working…")
                : t("Model response")}
          </strong>
        </span>
        <ChevronDown size={16} className={expanded ? "" : "collapsed"} />
      </button>
      {expanded && (
        <div className="execution-steps">
          {requests.map((request, index) => {
            const response = responses.get(
              `${request.data.step}:${request.data.attempt || 1}`,
            );
            const rejected = rejections.get(`${request.data.step}:${request.data.attempt}`);
            const next = requests[index + 1]?.id || Infinity;
            const stepCalls = callsBetween(calls, request.id, next);
            const streamed = response ? [] : deltas.get(`${request.data.step}:${request.data.attempt || 1}`) || [];
            const reason = response
              ? reasoningText(response.data.message)
              : streamed.map((e) => e.data.reasoning || "").join("");
            const content =
              response?.data.message?.content ||
              (response ? "" : streamed.map((e) => e.data.content || "").join(""));
            return (
              <div className="execution-step" key={request.id}>
                <div className="step-heading">
                  <span className="step-number">
                    {String(request.data.step).padStart(2, "0")}
                  </span>
                  <strong>
                    {response
                      ? stepCalls.length
                        ? t("Tools selected")
                        : t("Response")
                      : rejected
                        ? t("Context adjusted")
                        : running
                          ? t("Generating")
                          : t("Interrupted")}
                  </strong>
                  <span>
                    {response?.data.durationMs
                      ? `${(response.data.durationMs / 1000).toFixed(1)}s`
                      : ""}
                  </span>
                  {tokensPerSecond(response) != null && (
                    <span title={t("Output speed")}>{t("{n} tok/s", { n: speedText(tokensPerSecond(response)!) })}</span>
                  )}
                  {response?.data.usage?.prompt_tokens != null && (
                    <span title={t("Input tokens reported by provider")}>
                      {t("{n} in", { n: tokenCount(response.data.usage.prompt_tokens) })}
                    </span>
                  )}
                </div>
                {rejected && (
                  <div className="context-adjustment">
                    {t("The endpoint rejected the context. Rove compacted observations and retried this request.")}
                  </div>
                )}
                {reason && (
                  <details className="reasoning-block" open={!response}>
                    <summary>
                      <Brain size={14} />
                      {t("Reasoning")}
                      {!response && running && (
                        <LoaderCircle size={12} className="spin" />
                      )}
                    </summary>
                    <div className="reasoning-text">{reason}</div>
                  </details>
                )}
                {content &&
                  (!response ||
                    response.data.message?.tool_calls?.length > 0) && (
                    <AssistantMessage content={String(content)} />
                  )}
                {stepCalls.length > 0 && (
                  <div className="step-tools">
                    {stepCalls.map((call) => {
                      if (call.data.name === "ask_user") {
                        const nextCall =
                          calls.find((item) => item.id > call.id)?.id ??
                          Infinity;
                        const question = questions.find(
                          (event) => event.id > call.id && event.id < nextCall,
                        );
                        const answer =
                          question &&
                          replies.find(
                            (event) => event.id > question.id && event.id < nextCall,
                          );
                        return (
                          <QuestionActivity
                            key={call.id}
                            question={String(
                              question?.data.question ||
                                call.data.args.question,
                            )}
                            answer={answer?.data.message}
                            waiting={
                              question?.id === questionId &&
                              questionId !== undefined
                            }
                            disabled={replyPending}
                            onReply={onReply}
                          />
                        );
                      }
                      return (
                        <ToolActivity
                          key={call.id}
                          event={call}
                          result={results.get(call.data.callId)}
                          working={running}
                        />
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

export function TraceView({
  events,
  runId,
  onExport,
  onExportMarkdown,
  exportPending,
}: {
  events: RunEvent[];
  runId?: string;
  onExport?: () => void;
  onExportMarkdown?: () => void;
  exportPending?: boolean;
}) {
  const t = useT();
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const visible = events.filter(
    (e) =>
      !query ||
      `${e.type} ${e.type === "screenshot" ? e.data.title || "" : json(e.data)}`
        .toLowerCase()
        .includes(query.toLowerCase()),
  );
  return (
    <div className="trace-view">
      <div className="trace-controls">
        <input
          aria-label={t("Search trace")}
          placeholder={t("Filter trace…")}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        {onExportMarkdown && (
          <button
            type="button"
            className="icon-button"
            aria-label={t("Export chat as Markdown")}
            title={t("Export chat as Markdown")}
            disabled={exportPending}
            onClick={onExportMarkdown}
          >
            <FileText size={15} />
          </button>
        )}
        {onExport && (
          <button
            type="button"
            className="icon-button"
            aria-label={t("Export run")}
            title={t("Export run")}
            disabled={exportPending}
            onClick={onExport}
          >
            <ArrowDownToLine size={15} />
          </button>
        )}
        <button
          type="button"
          className="text-button"
          onClick={() => setOpen(!open)}
        >
          {open ? t("Collapse all") : t("Expand all")}
        </button>
        <button
          type="button"
          className="icon-button"
          aria-label={t("Copy trace")}
          title={t("Copy full trace")}
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(json(events));
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            } catch {
              setCopied(false);
            }
          }}
        >
          {copied ? <Check size={14} /> : <Copy size={14} />}
        </button>
      </div>
      {visible.map((e) => (
        <TraceRecord event={e} expanded={open} runId={runId} key={`${e.id}-${open}`} />
      ))}
    </div>
  );
}
const traceKind = (type: string) =>
  type.startsWith("model") || type === "run_configuration" || type === "context_usage"
    ? "model"
    : type.startsWith("tool") || type === "screenshot" || type.startsWith("approval")
      ? "tool"
      : type === "error" || type === "model_error"
        ? "error"
        : type.startsWith("user")
          ? "user"
          : "status";
function TraceBody({ event, runId }: { event: RunEvent; runId?: string }) {
  const picture = event.data?.image || typeof event.data?.dataUrl === "string";
  const data = picture
    ? {
        ...event.data,
        dataUrl: "[See screenshot below or download complete trace]",
      }
    : event.data;
  return (
    <>
      {picture && (
        <RunImage
          className="trace-screenshot"
          source={{ ...event.data, runId, eventId: event.id }}
          alt={event.data.title || "Browser observation"}
        />
      )}
      <pre>{json(data)}</pre>
    </>
  );
}
function TraceRecord({
  event,
  expanded,
  runId,
}: {
  event: RunEvent;
  expanded: boolean;
  runId?: string;
}) {
  // A closed record renders no body: a long trace would otherwise format every event's data.
  const [open, setOpen] = useState(expanded);
  return (
    <details
      className={`trace-event kind-${traceKind(event.type)}`}
      open={open}
      onToggle={(e) => setOpen(e.currentTarget.open)}
    >
      <summary>
        <span>{event.type.replaceAll("_", " ")}</span>
        <time>{new Date(event.time).toLocaleTimeString()}</time>
      </summary>
      {open && <TraceBody event={event} runId={runId} />}
    </details>
  );
}
