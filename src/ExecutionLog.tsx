import { memo, useState, useEffect, useLayoutEffect, useMemo, useRef, type ReactNode, type RefObject } from "react";
import { flushSync } from "react-dom";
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
import { useFill } from "./fill";
import { chosenActions, EventFacts, eventTitle, missed, percentText, tookText, type CacheUse, type Facts } from "./eventTitles";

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
/** One tool call with what came of it. */
type Call = {
  event: RunEvent;
  result?: RunEvent;
  /** For ask_user: what Rove asked, and the reply. */
  question?: RunEvent;
  answer?: RunEvent;
  facts?: Facts;
};
/** One request to the model, and everything that followed until the next one. */
type Step = {
  request: RunEvent;
  response?: RunEvent;
  rejected?: RunEvent;
  /** Text streamed so far, while there is no response. */
  streamed: RunEvent[];
  calls: Call[];
  cache?: CacheUse;
};
const keyOf = (event: RunEvent) => `${event.data.step}:${event.data.attempt || 1}`;
const sameCall = (a: Call, b: Call) =>
  a.event === b.event && a.result === b.result && a.question === b.question && a.answer === b.answer && a.facts === b.facts;
const sameStep = (a: Step, b: Step) =>
  a.request === b.request &&
  a.response === b.response &&
  a.rejected === b.rejected &&
  a.streamed.length === b.streamed.length &&
  a.streamed.at(-1) === b.streamed.at(-1) &&
  a.calls.length === b.calls.length &&
  a.calls.every((call, index) => sameCall(call, b.calls[index]));

/** One pass over the events. A step that did not change keeps the object it had in `before`, so it
 *  does not render again. */
export function stepsOf(events: RunEvent[], before: Step[], about?: EventFacts): Step[] {
  about?.read(events);
  const responses = new Map<string, RunEvent>();
  const rejections = new Map<string, RunEvent>();
  const deltas = new Map<string, RunEvent[]>();
  const steps: Step[] = [];
  let call: Call | undefined;
  for (const e of events) {
    switch (e.type) {
      case "model_request": steps.push({ request: e, streamed: [], calls: [] }); break;
      case "tool_call": steps.at(-1)?.calls.push((call = { event: e, facts: about?.of(e) })); break;
      case "tool_result": {
        const item = steps.at(-1)?.calls.findLast(c => c.event.data.callId === e.data.callId && !c.result);
        if (item) item.result = e;
        break;
      }
      case "model_response": responses.set(keyOf(e), e); break;
      case "model_error": {
        const key = `${e.data.step}:${e.data.attempt}`;
        if (!rejections.has(key)) rejections.set(key, e);
        break;
      }
      case "model_delta": {
        const list = deltas.get(keyOf(e));
        if (list) list.push(e);
        else deltas.set(keyOf(e), [e]);
        break;
      }
      // A question belongs to the ask_user call before it, and a reply to its question.
      case "user_question": if (call && !call.question) call.question = e; break;
      case "user_reply": if (call?.question && !call.answer) call.answer = e; break;
    }
  }
  return steps.map((step, index) => {
    step.response = responses.get(keyOf(step.request));
    step.rejected = rejections.get(`${step.request.data.step}:${step.request.data.attempt}`);
    step.cache = step.response && about?.of(step.response).cache;
    if (!step.response) step.streamed = deltas.get(keyOf(step.request)) ?? step.streamed;
    const known = before[index];
    return known && sameStep(known, step) ? known : step;
  });
}
/** How much of a request the service had cached, and, when it read again what it had already been sent, how much. */
function CacheNote({ cache }: { cache: CacheUse }) {
  const t = useT();
  const fresh = cache.input - cache.cached, again = Math.min(cache.again ?? 0, fresh);
  const miss = Math.min(missed(cache), fresh);
  const title = [
    t("{n} of {m} input tokens came from the cache.", { n: cache.cached.toLocaleString(), m: cache.input.toLocaleString() }),
    ...(cache.again == null ? [] : [t("{n} were new.", { n: (fresh - again).toLocaleString() }), ...(again ? [t("{n} had been sent before and were read again.", { n: again.toLocaleString() })] : [])]),
  ].join(" ");
  return (
    <span className={`cache-note ${miss ? "missed" : ""}`} title={title}>
      {t("{percent} cached", { percent: percentText(cache.cached / cache.input) })}
      {miss > 0 && <b>{t("{n} re-read", { n: tokenCount(miss) })}</b>}
    </span>
  );
}
/** Steps that fill the tallest window; the rest of a long list follows a moment later. */
const FIRST_STEPS = 16;
export default memo(function ExecutionLog({
  events,
  status,
  onReply,
  replyPending,
}: {
  events: RunEvent[];
  status: RunRecord["status"];
  onReply?: (message: string) => Promise<void>;
  replyPending?: boolean;
}) {
  const t = useT();
  const [expanded, setExpanded] = useState(false);
  const pendingQuestion =
    status === "awaiting_approval"
      ? events.findLast((event) =>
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
  const { requests, actions } = useMemo(() => {
    let requests = 0, actions = 0;
    for (const event of events) {
      if (event.type === "model_request") requests++;
      else if (event.type === "tool_call") actions++;
    }
    return { requests, actions };
  }, [events]);
  const running = ["running", "awaiting_approval"].includes(status);
  if (!running && !requests && !actions) return null;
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
            {actions
              ? t(actions === 1 ? "{n} action" : "{n} actions", { n: actions })
              : running
                ? t("Working…")
                : t("Model response")}
          </strong>
        </span>
        <ChevronDown size={16} className={expanded ? "" : "collapsed"} />
      </button>
      {expanded && (
        <Steps events={events} running={running} questionId={questionId} onReply={onReply} replyPending={replyPending} />
      )}
    </section>
  );
});

function Steps({
  events,
  running,
  questionId,
  onReply,
  replyPending,
}: {
  events: RunEvent[];
  running: boolean;
  questionId?: number;
  onReply?: (message: string) => Promise<void>;
  replyPending?: boolean;
}) {
  const before = useRef<Step[]>([]);
  const about = useRef(new EventFacts());
  const steps = useMemo(() => (before.current = stepsOf(events, before.current, about.current)), [events]);
  // The list opens at its start. One that opens for a question goes straight to that, at the end.
  const missing = useFill(steps.length, FIRST_STEPS, questionId !== undefined);
  return (
    <div className="execution-steps">
      {steps.slice(0, steps.length - missing).map((step) => {
        const asked = questionId !== undefined && step.calls.some((call) => call.question?.id === questionId);
        return (
          <StepView
            key={step.request.id}
            step={step}
            running={running}
            questionId={asked ? questionId : undefined}
            onReply={onReply}
            replyPending={asked && replyPending}
          />
        );
      })}
    </div>
  );
}

const StepView = memo(function StepView({
  step: { request, response, rejected, streamed, calls, cache },
  running,
  questionId,
  onReply,
  replyPending,
}: {
  step: Step;
  running: boolean;
  /** The question in this step that waits for a reply. */
  questionId?: number;
  onReply?: (message: string) => Promise<void>;
  replyPending?: boolean;
}) {
  const t = useT();
  const reason = response
    ? reasoningText(response.data.message)
    : streamed.map((e) => e.data.reasoning || "").join("");
  const content =
    response?.data.message?.content ||
    (response ? "" : streamed.map((e) => e.data.content || "").join(""));
  return (
    <div className="execution-step">
      <div className="step-heading">
        <span className="step-number">
          {String(request.data.step).padStart(2, "0")}
        </span>
        <strong>
          {response
            ? calls.length
              ? t("Model chose: {name}", { name: chosenActions(calls.map((call) => call.event.data), t) })
              : t("Response")
            : rejected
              ? t("Context adjusted")
              : running
                ? t("Generating")
                : t("Interrupted")}
        </strong>
        {response?.data.durationMs > 0 && (
          <span title={t("Time the model took")}>{tookText(response!.data.durationMs)}</span>
        )}
        {tokensPerSecond(response) != null && (
          <span className="step-speed" title={t("Output speed")}>{t("{n} tok/s", { n: speedText(tokensPerSecond(response)!) })}</span>
        )}
        {response?.data.usage?.prompt_tokens != null && (
          <span title={t("Input tokens reported by provider")}>
            {t("{n} in", { n: tokenCount(response.data.usage.prompt_tokens) })}
          </span>
        )}
        {cache && <CacheNote cache={cache} />}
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
          <AssistantMessage content={String(content)} growing={!response} />
        )}
      {calls.length > 0 && (
        <div className="step-tools">
          {calls.map((call) =>
            call.event.data.name === "ask_user" ? (
              <QuestionActivity
                key={call.event.id}
                question={String(
                  call.question?.data.question ||
                    call.event.data.args.question,
                )}
                answer={call.answer?.data.message}
                waiting={
                  call.question?.id === questionId &&
                  questionId !== undefined
                }
                disabled={replyPending}
                onReply={onReply}
              />
            ) : (
              <ToolActivity
                key={call.event.id}
                event={call.event}
                result={call.result}
                facts={call.facts}
                working={running}
              />
            ),
          )}
        </div>
      )}
    </div>
  );
});

export const TraceView = memo(function TraceView({
  events,
  runId,
  onExport,
  onExportMarkdown,
  exportPending,
  scroller,
  follows,
}: {
  events: RunEvent[];
  runId?: string;
  /** The functions and refs must stay the same between renders. */
  onExport?: () => void;
  onExportMarkdown?: () => void;
  exportPending?: boolean;
  /** The box the trace scrolls in, and whether that is held at its end. */
  scroller: RefObject<HTMLElement | null>;
  follows: RefObject<boolean>;
}) {
  const t = useT();
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const facts = useRef(new EventFacts());
  const about = useMemo(() => facts.current.read(events), [events]);
  const visible = useMemo(() => {
    if (!query) return events;
    const wanted = query.toLowerCase();
    return events.filter((e) =>
      `${e.type} ${eventTitle(e, about.of(e), t)} ${e.type === "screenshot" ? e.data.title || "" : json(e.data)}`.toLowerCase().includes(wanted),
    );
  }, [events, query, about, t]);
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
      {/* Another chat, and one whose events have just come, start anew: the records in view first. */}
      <TraceList key={`${open}:${runId}:${events.length > 0}`} events={visible} about={about} expanded={open} runId={runId} scroller={scroller} follows={follows} />
    </div>
  );
});
/** Records are put on the page this many at a time. */
const BLOCK = 40;
/** From one closed record to the next, in px. Measured, as it depends on the font. */
let recordHeight = 48;
export function measuredTraceHeight(measured: number, height: number) { return measured > 0 && Math.abs(measured - height) > 0.01 ? measured : height; }
/** The records of a trace. Closed ones are all equally high, so those out of sight can start as empty
 *  space of the right size: the scrollbar and the view are right from the first frame, and the
 *  records follow, nearest first, while the page stays responsive. */
function TraceList({ events, about, expanded, runId, scroller, follows }: {
  events: RunEvent[];
  about: EventFacts;
  expanded: boolean;
  runId?: string;
  scroller: RefObject<HTMLElement | null>;
  follows: RefObject<boolean>;
}) {
  const list = useRef<HTMLDivElement>(null);
  const [missing, setMissing] = useState<ReadonlySet<number>>(
    () => new Set(expanded || events.length <= BLOCK * 2 ? [] : Array.from({ length: Math.ceil(events.length / BLOCK) }, (_, block) => block)),
  );
  const [height, setHeight] = useState(recordHeight);
  const pace = useRef({ size: 1, began: 0 });
  const add = (blocks: number[]) => {
    if (blocks.length) setMissing((old) => new Set([...old].filter((block) => !blocks.includes(block))));
  };
  /** How far down the list the top of the view is, in blocks. */
  const position = () =>
    scroller.current && list.current
      ? (scroller.current.getBoundingClientRect().top - list.current.getBoundingClientRect().top) / (BLOCK * height)
      : 0;
  const inView = () => {
    const from = position(), rows = ((scroller.current?.clientHeight ?? 0) + 200) / (BLOCK * height);
    return [...missing].filter((block) => block > from - 1.2 && block < from + rows);
  };
  useLayoutEffect(() => {
    if (!missing.size || !scroller.current) return;
    const second = list.current?.querySelector(".trace-event:not([open]) + .trace-event:not([open])");
    if (second && scroller.current.clientHeight > 0) {
      const measured = second.getBoundingClientRect().top - second.previousElementSibling!.getBoundingClientRect().top;
      const next = measuredTraceHeight(measured, height);
      if (next !== height) setHeight((recordHeight = next));
    }
    if (follows.current) scroller.current.scrollTop = scroller.current.scrollHeight;
    add(inView());
  }, [missing, height]);
  useEffect(() => {
    if (!missing.size) return;
    const box = scroller.current;
    const show = () => {
      const blocks = inView();
      if (blocks.length) flushSync(() => add(blocks));
    };
    box?.addEventListener("scroll", show, { passive: true });
    // The rest: a few blocks at a time, about a frame's work each, starting with the nearest.
    if (pace.current.began) {
      const took = performance.now() - pace.current.began;
      if (took > 24) pace.current.size = Math.max(1, Math.floor(pace.current.size / 2));
      else if (took < 10) pace.current.size *= 2;
    }
    const timer = setTimeout(() => {
      pace.current.began = performance.now();
      const at = position();
      add([...missing].sort((a, b) => Math.abs(a - at) - Math.abs(b - at)).slice(0, pace.current.size));
    }, 1);
    return () => {
      box?.removeEventListener("scroll", show);
      clearTimeout(timer);
    };
  }, [missing, height]);
  const rows: ReactNode[] = [];
  for (let from = 0; from < events.length; from += BLOCK) {
    const block = events.slice(from, from + BLOCK);
    if (missing.has(from / BLOCK)) rows.push(<div key={`space-${from}`} style={{ height: block.length * height }} />);
    else for (const event of block) rows.push(<TraceRecord event={event} facts={about.of(event)} expanded={expanded} runId={runId} key={event.id} />);
  }
  return <div ref={list}>{rows}</div>;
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
const TraceRecord = memo(function TraceRecord({
  event,
  facts,
  expanded,
  runId,
}: {
  event: RunEvent;
  facts: Facts;
  expanded: boolean;
  runId?: string;
}) {
  // A closed record renders no body: a long trace would otherwise format every event's data.
  const [open, setOpen] = useState(expanded);
  const t = useT();
  const title = eventTitle(event, facts, t);
  const tool = event.type.startsWith("tool_") && facts.call?.data.name;
  return (
    <details
      className={`trace-event kind-${facts.failed ? "error" : traceKind(event.type)}`}
      open={open}
      onToggle={(e) => setOpen(e.currentTarget.open)}
    >
      <summary>
        <span className="trace-title" title={title}>{title}</span>
        {facts.ms != null && <i className="took">{tookText(facts.ms)}</i>}
        {tool && <code className="tool-name">{tool}</code>}
        {facts.cache && <CacheNote cache={facts.cache} />}
        <time>{new Date(event.time).toLocaleTimeString()}</time>
      </summary>
      {open && <TraceBody event={event} runId={runId} />}
    </details>
  );
});
