import { memo, useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  Check,
  ChevronRight,
  CircleAlert,
  Copy,
  LoaderCircle,
  MousePointer2,
} from "lucide-react";
import type { RunEvent } from "../shared/types";
import { useT } from "./i18n";
import Markdown from "./markdown";
import { tookText, toolTitle, type Facts } from "./eventTitles";
export const statusLabels: Record<string, string> = {
  running: "Working",
  awaiting_approval: "Waiting for you",
  completed: "Completed",
  failed: "Failed",
  stopped: "Stopped",
};
export const json = (value: unknown) => JSON.stringify(value, null, 2);
export const time = (value: string) =>
  new Date(value).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
  });
// Made once: setting up a format costs far more than using it.
const timeOfDay = new Intl.DateTimeFormat([], { hour: "numeric", minute: "2-digit" });
const dayAndTime = new Intl.DateTimeFormat([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
/** Time of day for today, with the date for anything older. */
export function formatTime(iso?: string): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const today = new Date().toDateString() === date.toDateString();
  return (today ? timeOfDay : dayAndTime).format(date);
}
/** Messages render once and stay, so the day changing has to reach the times on them. */
const dayWatchers = new Set<() => void>();
let midnight: number | undefined;
const dayChanged = () => dayWatchers.forEach((watcher) => watcher());
function awaitMidnight() {
  const next = new Date();
  next.setHours(24, 0, 1, 0);
  midnight = window.setTimeout(() => { dayChanged(); awaitMidnight(); }, next.getTime() - Date.now());
}
function watchDay(watcher: () => void) {
  if (!dayWatchers.size) {
    awaitMidnight();
    // A computer that slept through midnight finds out when the page is looked at again.
    document.addEventListener("visibilitychange", dayChanged);
  }
  dayWatchers.add(watcher);
  return () => {
    dayWatchers.delete(watcher);
    if (dayWatchers.size) return;
    window.clearTimeout(midnight);
    document.removeEventListener("visibilitychange", dayChanged);
  };
}
const useToday = () => useSyncExternalStore(watchDay, () => new Date().toDateString());
/** Output speed of one model response: completion tokens over the time the request took. */
export function tokensPerSecond(response?: RunEvent): number | null {
  const tokens = Number(response?.data.usage?.completion_tokens);
  const seconds = Number(response?.data.durationMs) / 1000;
  return tokens > 0 && seconds > 0 ? tokens / seconds : null;
}
export const speedText = (speed: number) => (speed >= 100 ? Math.round(speed) : speed.toFixed(1)).toString();
export { api } from "./transport";

async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.append(area);
    area.select();
    document.execCommand("copy");
    area.remove();
  }
}
/** Copies a message and confirms with a check for a moment. */
export function CopyButton({ text, label }: { text: string; label?: string }) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  return (
    <button
      type="button"
      className="message-action"
      aria-label={copied ? t("Copied") : label ?? t("Copy message")}
      title={copied ? t("Copied") : label ?? t("Copy message")}
      onClick={async () => {
        await copyText(text);
        setCopied(true);
        window.clearTimeout(timer.current);
        timer.current = window.setTimeout(() => setCopied(false), 1500);
      }}
    >
      {copied ? <Check size={13} /> : <Copy size={13} />}
    </button>
  );
}
/** The settings sections, each its own page under the Settings overview ("settings"). */
export type SettingsSection = "model" | "instructions" | "browsing" | "orchestration" | "tools" | "search" | "apps" | "appearance" | "backup";
export type SettingsPage = "settings" | SettingsSection;
export type Page = "workbench" | "schedules" | SettingsPage;
export type Shot = {
  /** Set for a screenshot taken by hand; a stored one is loaded by run and event. */
  dataUrl?: string;
  runId?: string;
  eventId?: number;
  image?: unknown;
  url?: string;
  title?: string;
  tabId?: number;
};
export type Action = (name: string, task: () => Promise<void>) => Promise<void>;
export { toolTitle };
/** The time a message was sent, with its date once that day is over. */
export function MessageTime({ time }: { time: string }) {
  useToday();
  return <time dateTime={time} title={new Date(time).toLocaleString()}>{formatTime(time)}</time>;
}
export const AssistantMessage = memo(function AssistantMessage({ content, growing, time, speed }: {
  content: string;
  /** Still being written: more of the same text will follow. */
  growing?: boolean;
  /** A finished answer shows when it came, how fast, and a copy button. */
  time?: string;
  speed?: number | null;
}) {
  const t = useT();
  return (
    <div className="assistant-block">
      <div className="assistant-message">
        <span className="assistant-mark">
          <MousePointer2 size={15} />
        </span>
        <Markdown content={content} growing={growing} />
      </div>
      {time && (
        <div className="message-meta">
          <MessageTime time={time} />
          {speed != null && <span className="message-speed" title={t("Output speed")}>{t("{n} tok/s", { n: speedText(speed) })}</span>}
          <CopyButton text={content} />
        </div>
      )}
    </div>
  );
});
export const ToolActivity = memo(function ToolActivity({
  event,
  result,
  facts,
  working,
}: {
  event: RunEvent;
  result?: RunEvent;
  /** What the chat says about this call: the control it used, how long it took. */
  facts?: Facts;
  working: boolean;
}) {
  const t = useT();
  const [expanded, setExpanded] = useState(false);
  const title = toolTitle(event.data.name, event.data.args, t, facts);
  return (
    <div className={`tool-activity ${result?.data.error ? "has-error" : ""}`}>
      <button
        className="tool-activity-summary"
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
      >
        {result?.data.error ? (
          <CircleAlert size={14} />
        ) : result ? (
          <Check size={14} />
        ) : working ? (
          <LoaderCircle size={14} className="spin" />
        ) : (
          <ChevronRight size={14} />
        )}
        <span className="tool-title" title={title}>{title}</span>
        {facts?.ms != null && <span className="took">{tookText(facts.ms)}</span>}
        <code className="tool-name">{event.data.name}</code>
        <ChevronRight size={13} className={expanded ? "rotated" : ""} />
      </button>
      {expanded && (
        <pre>
          {json({
            tool: event.data.name,
            args: event.data.args,
            ...(result
              ? { result: result.data.result, error: result.data.error }
              : {}),
          })}
        </pre>
      )}
    </div>
  );
});
export function TimelineEvent({ event }: { event: RunEvent }) {
  const data =
    event.type === "screenshot"
      ? { ...event.data, dataUrl: "[Image shown in browser view]" }
      : event.data;
  return (
    <details className="trace-event">
      <summary>
        <span>{event.type.replaceAll("_", " ")}</span>
        <time>{time(event.time)}</time>
      </summary>
      <pre>{json(data)}</pre>
    </details>
  );
}
