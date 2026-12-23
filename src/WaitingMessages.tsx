import { ArrowUp, X } from "lucide-react";
import type { WaitingMessage } from "../shared/types";
import { useT } from "./i18n";

/** What the user has sent during a task and Rove has not got to yet, above the message box. */
export default function WaitingMessages({ items, onChange }: {
  items: WaitingMessage[];
  onChange: (id: string, change: "remove" | "now") => void;
}) {
  const t = useT();
  if (!items.length) return null;
  return (
    <ul className="waiting-messages" aria-label={t("Waiting messages")}>
      {items.map((item) => (
        <li key={item.id}>
          <span className="waiting-text" title={item.message}>{item.message}</span>
          <span className="waiting-when">{item.when === "now" ? t("Next step") : t("When done")}</span>
          {item.when === "next" && (
            <button type="button" aria-label={t("Send now")} title={t("Send now")} onClick={() => onChange(item.id, "now")}>
              <ArrowUp size={13} />
            </button>
          )}
          <button type="button" aria-label={t("Remove message")} title={t("Remove message")} onClick={() => onChange(item.id, "remove")}>
            <X size={13} />
          </button>
        </li>
      ))}
    </ul>
  );
}
