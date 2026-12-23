import type { AppState } from "../shared/types";
import { locate } from "./homeTab";
import { api } from "./transport";

/** How long the page stays empty for its first answers before it shows "Connecting…". */
const PATIENCE = 120;
let asked: Promise<AppState> | undefined;
let known: AppState | undefined;
/** Asks what the first screen needs before React builds anything: Rove's state, and which tab the
 *  panel is beside. Both nearly always come back at once, and then the first thing drawn is the chat,
 *  not a "Connecting…" screen that takes as long to draw. */
export async function start() {
  asked = api<AppState>("/api/state");
  await Promise.race([
    Promise.allSettled([asked.then((state) => { known = state; }), locate()]),
    new Promise((resolve) => setTimeout(resolve, PATIENCE)),
  ]);
}
/** The state, if it was here in time. */
export const startState = () => known;
/** The same answer for a page that did not wait for it. */
export const awaitState = () => asked ?? api<AppState>("/api/state");
