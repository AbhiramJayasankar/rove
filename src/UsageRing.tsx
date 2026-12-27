import { memo, useId, useEffect, useMemo } from "react";
import { createPortal } from "react-dom";
import type { ModelInfo, RunRecord } from "../shared/types";
import { chatUsage } from "../shared/usage";
import { tokenCount } from "./ModelPicker";
import { usePopover } from "./Popover";
import { speedText } from "./ui";
import { useT } from "./i18n";
const format = (value: number) => value.toLocaleString();
/** Rounded down, so that 100% means all of it. */
const hitRate = (share: number) => `${(Math.floor(share * 1000) / 10).toLocaleString(undefined, { minimumFractionDigits: 1 })}%`;
export default memo(function UsageRing({
  run,
  model,
  connected,
  baseline,
  autoCompact,
  onCompact,
}: {
  run?: RunRecord;
  model?: ModelInfo | null;
  connected: boolean;
  /** Tokens a new chat starts with (system message and tools). */
  baseline?: number;
  autoCompact?: boolean;
  /** Present when the chat can be compacted now. */
  onCompact?: () => void;
}) {
  const id = useId();
  const t = useT();
  const popup = usePopover({ width: 270, height: 520 });
  useEffect(() => {
    if (popup.open) popup.panel.current?.focus();
  }, [popup.open]);
  const events = run?.events;
  const usage = useMemo(() => chatUsage(events || [], model, baseline), [events, model, baseline]);
  const speed = useMemo(() => {
    const responses = (events || []).filter((event) => event.type === "model_response");
    const outTokens = responses.reduce((sum, event) => sum + (Number(event.data.usage?.completion_tokens) || 0), 0);
    const outSeconds = responses.reduce((sum, event) => sum + (Number(event.data.usage?.completion_tokens) > 0 ? Number(event.data.durationMs) || 0 : 0), 0) / 1000;
    return outTokens > 0 && outSeconds > 0 ? outTokens / outSeconds : null;
  }, [events]);
  const percent = Math.min(100, (usage.current / usage.contextWindow) * 100);
  const total = (value: number, reports: number) =>
    usage.requests && !reports
      ? "Not reported"
      : `${reports < usage.requests ? "≥ " : ""}${format(value)}`;
  return (
    <>
      <button
        ref={popup.trigger}
        type="button"
        className={`usage-ring ${percent > 85 ? "near-limit" : ""} ${!connected ? "disconnected" : ""}`}
        aria-label={t("Chat usage")}
        title={
          connected
            ? t("{percent}% context used", { percent: Math.round(percent) })
            : t("Reconnecting to Rove")
        }
        aria-haspopup="dialog"
        aria-expanded={popup.open}
        aria-controls={popup.open ? id : undefined}
        onClick={() => popup.setOpen(!popup.open)}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <circle className="ring-track" cx="12" cy="12" r="10.8" />
          <circle
            className="ring-fill"
            cx="12"
            cy="12"
            r="10.8"
            pathLength="100"
            strokeDasharray={`${percent} 100`}
            transform="rotate(-90 12 12)"
          />
        </svg>
      </button>
      {popup.open &&
        createPortal(
          <div
            ref={popup.panel}
            id={id}
            role="dialog"
            aria-label={t("Chat usage")}
            tabIndex={-1}
            className="usage-popover anchored-popover"
            style={popup.style}
          >
            <div className="usage-heading">
              <strong>{t("Context")}</strong>
              <span>{Math.round(percent)}%</span>
            </div>
            <div className="usage-context">
              {usage.estimated && usage.current > 0 ? "~" : ""}
              {tokenCount(usage.current)}{" "}
              <span>{t("of {n}", { n: tokenCount(usage.contextWindow) })}</span>
            </div>
            <div className="usage-bar">
              <i style={{ width: `${percent}%` }} />
            </div>
            <dl className="usage-totals">
              <dt>{t("Total input tokens")}</dt>
              <dd>{total(usage.input, usage.inputReports)}</dd>
              <dt>{t("Total output tokens")}</dt>
              <dd>{total(usage.output, usage.outputReports)}</dd>
              {usage.cached > 0 && (
                <>
                  <dt>{t("Cached input")}</dt>
                  <dd>{format(usage.cached)}</dd>
                </>
              )}
              {usage.cacheHitRate != null && (
                <>
                  <dt>{t("Cache hit rate")}</dt>
                  <dd>{hitRate(usage.cacheHitRate)}</dd>
                </>
              )}
              {usage.reasoning > 0 && (
                <>
                  <dt>{t("Reasoning tokens")}</dt>
                  <dd>{format(usage.reasoning)}</dd>
                </>
              )}
              {speed != null && (
                <>
                  <dt>{t("Output speed")}</dt>
                  <dd>{t("{n} tok/s", { n: speedText(speed) })}</dd>
                </>
              )}
              <dt>{t("Estimated cost")}</dt>
              <dd>
                {usage.cost == null
                  ? t("Not available")
                  : new Intl.NumberFormat("en-US", {
                      style: "currency",
                      currency: "USD",
                      maximumFractionDigits:
                        usage.cost > 0 && usage.cost < 0.01 ? 6 : 4,
                      minimumFractionDigits: 2,
                    }).format(usage.cost)}
              </dd>
            </dl>
            {(usage.inputBudget != null || usage.outputBudget != null) && (
              <dl className="usage-limits">
                {usage.inputBudget != null && (
                  <>
                    <dt>{t("Input budget")}</dt>
                    <dd>{tokenCount(usage.inputBudget)}</dd>
                  </>
                )}
                {usage.outputBudget != null && (
                  <>
                    <dt>{t("Output reserve")}</dt>
                    <dd>{tokenCount(usage.outputBudget)}</dd>
                  </>
                )}
              </dl>
            )}
            {run && (
              <div className="usage-compact">
                <span>
                  {autoCompact
                    ? t("Compacts automatically at {percent}% of the input budget.", { percent: 100 })
                    : t("Automatic compaction is off.")}
                </span>
                <button
                  type="button"
                  className="text-button"
                  disabled={!onCompact}
                  onClick={() => {
                    popup.setOpen(false);
                    onCompact?.();
                  }}
                >
                  {t("Compact now")}
                </button>
              </div>
            )}
            <p className="usage-note">
              {t(usage.requests === 1 ? "{n} request in this chat" : "{n} requests in this chat", { n: usage.requests })}
              {!connected ? ` · ${t("Reconnecting")}` : ""}
            </p>
          </div>,
          document.body,
        )}
    </>
  );
});
