import { useSyncExternalStore, type KeyboardEvent } from "react";

/** Where an arrow, Home or End key moves in a list of `count` items, skipping disabled ones.
 *  `from` is the item that has focus now (-1 for none). Returns null for any other key, or when nothing can take focus. */
export function nextIndex(count: number, disabled: (index: number) => boolean, from: number, key: string): number | null {
  const forward = key === "ArrowDown" || key === "ArrowRight" || key === "Home";
  if (!["ArrowDown", "ArrowRight", "ArrowUp", "ArrowLeft", "Home", "End"].includes(key)) return null;
  const start = key === "Home" ? -1 : key === "End" ? count : from < 0 ? (forward ? -1 : count) : from;
  for (let step = 1; step <= count; step++) {
    const index = key === "Home" || key === "End"
      ? start + (forward ? step : -step)
      : (((start + (forward ? step : -step)) % count) + count) % count;
    if (index < 0 || index >= count) break;
    if (!disabled(index)) return index;
  }
  return null;
}

/** Arrow keys, Home and End inside a menu: moves focus between its items, like a native menu. */
export function menuKeyDown(event: KeyboardEvent<HTMLElement>) {
  const items = [...event.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]')];
  const next = nextIndex(items.length, (index) => items[index].matches(":disabled, [aria-disabled='true']"), items.indexOf(document.activeElement as HTMLElement), event.key);
  if (next === null) return;
  event.preventDefault();
  items[next].focus();
}

/** Arrow keys, Home and End inside a radio group made of buttons: moves to the next choice and picks it,
 *  as native radio buttons do. Only the chosen one is a Tab stop (see `radioTabIndex`). */
export function radioKeyDown(event: KeyboardEvent<HTMLElement>) {
  const radios = [...event.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]')];
  const next = nextIndex(radios.length, (index) => radios[index].matches(":disabled"), radios.indexOf(document.activeElement as HTMLElement), event.key);
  if (next === null) return;
  event.preventDefault();
  radios[next].focus();
  radios[next].click();
}
/** A radio group is one Tab stop: its chosen radio, or its first when none is chosen yet. */
export const radioTabIndex = (checked: boolean, index: number, anyChecked: boolean) => (checked || (!anyChecked && index === 0) ? 0 : -1);

/** What a screen reader hears about a task without reading the whole chat out as it streams. */
export type RunPhase = { runId?: string; status?: string; pause?: "approval" | "question"; pauseId?: number };
export function runAnnouncement(before: RunPhase, after: RunPhase): string {
  // Opening another chat, or the panel itself, is not news.
  if (!after.runId || before.runId !== after.runId) return "";
  if (after.pause && after.pauseId !== before.pauseId)
    return after.pause === "approval" ? "Rove is waiting for your approval." : "Rove asked you a question.";
  if (after.status === before.status) return "";
  switch (after.status) {
    case "running":
      return before.status === "awaiting_approval" ? "" : "Rove is working on it.";
    case "completed":
      return "Rove finished the task.";
    case "failed":
      return "The task did not finish.";
    case "stopped":
      return "The task stopped.";
    default:
      return "";
  }
}

/** One polite live region for the whole panel. It is on the page from the start, so what is put in it is read out. */
let message = { text: "", serial: 0 };
const listeners = new Set<() => void>();
export function announce(text: string) {
  if (!text) return;
  // The same words again are a new message: the serial changes the node, so they are read again.
  message = { text, serial: message.serial + 1 };
  listeners.forEach((listener) => listener());
}
export function useAnnouncement() {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => message,
  );
}
