import { useEffect, useRef, useState } from "react";
import {
  Check,
  ChevronRight,
  CircleAlert,
  Copy,
  LoaderCircle,
  MousePointer2,
} from "lucide-react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { RunEvent } from "../shared/types";
import { useT } from "./i18n";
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
/** Time of day for today, with the date for anything older. */
export function formatTime(iso?: string): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const today = new Date().toDateString() === date.toDateString();
  return today
    ? date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
    : date.toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}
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
export type SettingsSection = "model" | "instructions" | "browsing" | "tools" | "search" | "apps" | "appearance" | "backup";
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
type Translate = (text: string, vars?: Record<string, string | number>) => string;
export function toolTitle(
  name: string,
  args: Record<string, any> = {},
  t: Translate = (text, vars) => (vars ? text.replace(/\{(\w+)\}/g, (m, key) => String(vars[key] ?? m)) : text),
): string {
  if (name === "browser_type")
    return args.text ? t("Type “{text}”", { text: String(args.text).slice(0, 80) }) : t("Type text");
  if (name === "browser_navigate") {
    try {
      return t("Open {host}", { host: new URL(args.url).hostname });
    } catch {
      return t("Open page");
    }
  }
  if (name === "web_search")
    return args.query ? t("Search “{query}”", { query: String(args.query).slice(0, 80) }) : t("Search the web");
  if (name === "browser_press_key")
    return args.key ? t("Press {key}", { key: args.key }) : t("Press key");
  const titles: Record<string, string> = {
    browser_snapshot: "Read page",
    browser_screenshot: "Capture screenshot",
    browser_click: "Click element",
    browser_scroll: "Scroll page",
    browser_tabs: "Read tabs",
    browser_select: "Select option",
    browser_history: "Navigate history",
    browser_close_tab: "Close tab",
    browser_wait: "Wait",
    browser_wait_for: "Wait for page",
    update_plan: "Update plan",
    browser_fill_form: "Fill form",
    browser_webmcp_tools: "List site tools",
    browser_webmcp_call: "Use site tool",
    browser_hover: "Hover element",
    browser_drag: "Drag element",
    browser_downloads: "Check downloads",
    browser_save_file: args.filename ? t("Save {name}", { name: String(args.filename).slice(0, 60) }) : "Save file",
    browser_dialog: "Handle dialog",
    browser_upload: "Upload file",
    browser_logs: "Read console and network",
    browser_evaluate: "Run page script",
    browser_cdp: "Run browser command",
    ask_user: "Ask a question",
  };
  return titles[name] ? t(titles[name]) : name;
}
export function AssistantMessage({ content, meta }: { content: string; meta?: { time?: string; speed?: number | null } }) {
  const t = useT();
  return (
    <div className="assistant-block">
      <div className="assistant-message">
        <span className="assistant-mark">
          <MousePointer2 size={15} />
        </span>
        <div className="markdown">
          <Markdown
            remarkPlugins={[remarkGfm]}
            components={{
              a: (props) => (
                <a {...props} target="_blank" rel="noreferrer noopener" />
              ),
              // Rove's pages never load remote images (a model could be steered into leaking data
              // through an image URL), so show those as links rather than broken pictures.
              img: ({ src, alt }) =>
                typeof src === "string" && /^data:image\//.test(src) ? (
                  <img src={src} alt={alt || ""} />
                ) : (
                  <a href={typeof src === "string" ? src : undefined} target="_blank" rel="noreferrer noopener">
                    {t("Image: {name}", { name: alt || (typeof src === "string" ? src : "") })}
                  </a>
                ),
            }}
          >
            {content}
          </Markdown>
        </div>
      </div>
      {meta && (
        <div className="message-meta">
          {meta.time && <time dateTime={meta.time} title={new Date(meta.time).toLocaleString()}>{formatTime(meta.time)}</time>}
          {meta.speed != null && <span className="message-speed" title={t("Output speed")}>{t("{n} tok/s", { n: speedText(meta.speed) })}</span>}
          <CopyButton text={content} />
        </div>
      )}
    </div>
  );
}
export function ToolActivity({
  event,
  result,
  working,
}: {
  event: RunEvent;
  result?: RunEvent;
  working: boolean;
}) {
  const t = useT();
  const [expanded, setExpanded] = useState(false);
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
        <span>{toolTitle(event.data.name, event.data.args, t)}</span>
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
}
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
