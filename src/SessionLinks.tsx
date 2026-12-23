import { useMemo } from "react";
import { Check, CornerLeftUp, ExternalLink, TriangleAlert } from "lucide-react";
import type { RunRecord } from "../shared/types";
import { api } from "./transport";
import { useT } from "./i18n";
import { useWaitsFor } from "./Sessions";

type Kin = Pick<RunRecord, "id" | "handle" | "kind" | "status" | "after" | "asks" | "createdAt"> & { name: string };
/** The sessions around one: where it comes from, and those it started. As text, so that a chat renders again
 *  only when something about them has changed. */
export type Family = { from?: Kin; started: Kin[] };
export function useFamily(run: RunRecord | null | undefined, runs: RunRecord[]): string {
  return useMemo(() => {
    if (!run) return "";
    const kin = ({ id, handle, kind, status, after, asks, createdAt, prompt }: RunRecord): Kin => ({ id, handle, kind, status, after, asks, createdAt, name: prompt.replace(/\s+/g, " ").slice(0, 90) });
    const from = run.startedBy ? runs.find((other) => other.id === run.startedBy) : undefined;
    const started = runs.filter((other) => other.startedBy === run.id).sort((a, b) => a.createdAt.localeCompare(b.createdAt)).map(kin);
    return from || started.length ? JSON.stringify({ ...(from ? { from: kin(from) } : {}), started }) : "";
  }, [run?.id, run?.startedBy, runs]);
}

/** Above a chat that another session started: whose work it is, and the way back there. */
export function CameFrom({ from, kind, onOpen }: { from: Kin; kind?: RunRecord["kind"]; onOpen: (id: string) => void }) {
  const t = useT();
  const separate = kind === "separate";
  return (
    <button type="button" className="came-from" onClick={() => onOpen(from.id)}>
      {separate ? <ExternalLink size={13} aria-hidden="true" /> : <CornerLeftUp size={13} aria-hidden="true" />}
      <span>{separate ? t("Started from") : t("Working for")}</span>
      <u>{from.name}</u>
    </button>
  );
}

/** The sessions started in one turn. A sub shows where it stands, and what it asks can be answered right here. */
export function SessionCards({ started, all, onOpen }: { started: Kin[]; all: Kin[]; onOpen: (id: string) => void }) {
  const t = useT(), waitsFor = useWaitsFor();
  if (!started.length) return null;
  const answer = (kin: Kin, approved: boolean) =>
    void api(`/api/runs/${kin.id}/approval`, { method: "POST", body: JSON.stringify({ approvalId: kin.asks!.id, approved }) }).catch(() => onOpen(kin.id));
  return (
    <ul className="session-cards" aria-label={t("Sessions started here")}>
      {started.map((kin) => {
        const running = kin.status === "running", asks = kin.status === "awaiting_approval";
        if (kin.kind === "separate")
          return (
            <li key={kin.id}>
              <button type="button" className="came-from" onClick={() => onOpen(kin.id)}>
                <ExternalLink size={13} aria-hidden="true" />
                <span>{t("Started a separate session")}</span>
                <u>{kin.name}</u>
              </button>
            </li>
          );
        const note = asks ? t("Needs you") : running ? t("Working") : kin.status === "queued" ? waitsFor(kin, all) : kin.status === "completed" ? t("Finished") : kin.status === "stopped" ? t("Stopped") : t("Did not finish");
        return (
          <li key={kin.id} className={`session-card session ${asks ? "waiting" : running ? "running" : kin.status === "queued" ? "queued" : kin.status === "completed" ? "finished" : "failed"}`}>
            <button type="button" className="session-card-open" onClick={() => onOpen(kin.id)}>
              <span className="session-state" aria-hidden="true">{kin.status === "completed" ? <Check size={13} /> : ["failed", "stopped"].includes(kin.status) ? <TriangleAlert size={13} /> : null}</span>
              <span className="session-handle">{kin.handle}</span>
              <span className="session-card-name">{kin.name}</span>
              <small>{note}</small>
            </button>
            {asks && kin.asks && (
              <div className="session-asks">
                <p>{kin.asks.text}</p>
                {kin.asks.kind === "approval" ? (
                  <>
                    <button type="button" className="session-allow" onClick={() => answer(kin, true)}>{t("Allow")}</button>
                    <button type="button" onClick={() => answer(kin, false)}>{t("Deny")}</button>
                  </>
                ) : <button type="button" className="session-allow" onClick={() => onOpen(kin.id)}>{t("Answer")}</button>}
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
