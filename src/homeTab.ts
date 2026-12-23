import { useSyncExternalStore } from "react";

export type HomeTab = {
  /** False until Rove knows where it is running. */
  ready: boolean;
  /** True in Chrome's side panel; false in a full-page Rove tab. */
  panel: boolean;
  /** The active tab of the side panel's window: the page the panel sits beside. */
  tabId?: number;
};

let home: HomeTab = { ready: false, panel: false };
const watchers = new Set<() => void>();
function become(next: HomeTab) {
  home = next;
  for (const watcher of watchers) watcher();
}
let looking: Promise<void> | undefined;
/** Finds out where this Rove page lives, once. main.tsx asks before the page is built. The side panel
 *  then follows the active tab of its own window, so each tab can show its own chat; a full-page Rove
 *  tab has no single page beside it. */
export function locate(): Promise<void> {
  return (looking ??= (async () => {
    try {
      if (typeof chrome === "undefined" || !chrome.tabs || (await chrome.tabs.getCurrent()))
        return become({ ready: true, panel: false });
      const windowId = (await chrome.windows.getCurrent()).id;
      chrome.tabs.onActivated.addListener((info) => {
        if (info.windowId === windowId) become({ ready: true, panel: true, tabId: info.tabId });
      });
      const [tab] = await chrome.tabs.query({ active: true, windowId });
      become({ ready: true, panel: true, tabId: tab?.id });
    } catch {
      become({ ready: true, panel: false });
    }
  })());
}
function watch(watcher: () => void) {
  void locate();
  watchers.add(watcher);
  return () => watchers.delete(watcher);
}
export const useHomeTab = (): HomeTab => useSyncExternalStore(watch, () => home);

/** The tab a chat last worked in, from its recorded tool calls, results and screenshots. */
export function lastTabOf(events: { data: Record<string, any> }[] | undefined): number | undefined {
  for (let i = (events?.length ?? 0) - 1; i >= 0; i--) {
    const event = events![i];
    const id = event.data?.tabId ?? event.data?.args?.tabId ?? event.data?.result?.tabId;
    if (Number.isInteger(id)) return id;
  }
  return undefined;
}
