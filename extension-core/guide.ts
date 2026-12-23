import type { RunEvent } from "../shared/types";

/**
 * A plain-language outline of the browser steps a finished run took, for the next run of the same
 * scheduled task. It is guidance, not a replay: element refs are per snapshot and pages change, so
 * the steps name elements by role and label and the model still checks each one on the page.
 */
const MAX_STEPS = 25;
const SKIP = new Set([
  "browser_snapshot",
  "browser_screenshot",
  "browser_tabs",
  "browser_wait",
  "browser_webmcp_tools",
  "browser_downloads",
  "update_plan",
  "ask_user",
]);

type Element = { role?: string; name?: string };
const quote = (text: unknown, limit = 60) => {
  const value = String(text ?? "").replace(/\s+/g, " ").trim();
  return `"${value.length > limit ? `${value.slice(0, limit - 1)}…` : value}"`;
};
const label = (element?: Element) =>
  element?.name ? `the ${element.role || "element"} ${quote(element.name)}` : element?.role ? `a ${element.role}` : "an element";

/** One line for a successful tool call, or undefined when it is not worth repeating. */
function describe(name: string, args: Record<string, any>, refs: Map<string, Element>, result: any): string | undefined {
  const target = args.ref ? label(refs.get(String(args.ref))) : undefined;
  switch (name) {
    case "browser_navigate":
      return `Open ${String(args.url).slice(0, 200)}${args.newTab ? " in a new tab" : ""}`;
    case "browser_click":
      return target ? `Click ${target}` : "Click a point on the page (by coordinates)";
    case "browser_hover":
      return target ? `Hover over ${target}` : undefined;
    case "browser_type":
      return `Type ${quote(args.text, 40)}${target ? ` into ${target}` : ""}${args.clear ? ", replacing what was there" : ""}`;
    case "browser_fill_form": {
      const fields = (Array.isArray(args.fields) ? args.fields : []).map((field: any) => refs.get(String(field?.ref))?.name).filter((name: unknown): name is string => !!name);
      const sent = args.submit ? `, then press ${label(refs.get(String(args.submit)))}` : "";
      return (fields.length ? `Fill the form fields ${fields.slice(0, 8).map((field: string) => quote(field, 30)).join(", ")}` : "Fill a form") + sent;
    }
    case "browser_select":
      return `Choose ${(args.values ?? []).map((value: unknown) => quote(value, 30)).join(", ")} in ${target ?? "a list"}`;
    case "browser_press_key":
      return `Press ${args.key}`;
    case "browser_scroll":
      return (args.deltaY ?? 600) < 0 ? "Scroll up" : "Scroll down";
    case "browser_history":
      return args.direction === "reload" ? "Reload the page" : `Go ${args.direction}`;
    case "browser_wait_for":
      return args.text ? `Wait for ${quote(args.text)} to appear` : args.textGone ? `Wait for ${quote(args.textGone)} to disappear` : `Wait for the URL to contain ${quote(args.url)}`;
    case "browser_webmcp_call":
      return `Use the site's tool ${quote(args.name, 40)}`;
    case "web_search":
      return `Search the web for ${quote(args.query, 80)}`;
    case "browser_save_file":
      return `Save the result as ${quote(args.filename, 60)}`;
    case "browser_close_tab":
      return "Close the tab";
    case "browser_dialog":
      return args.accept ? "Accept the page's dialog" : "Dismiss the page's dialog";
    default:
      return result === undefined ? undefined : `Use ${name}`;
  }
}

/** The steps of a run's successful tool calls, in order, with repeats collapsed. */
export function runSteps(events: RunEvent[]): string[] {
  const refs = new Map<string, Element>();
  const calls = new Map<string, { name: string; args: Record<string, any> }>();
  const steps: string[] = [];
  for (const event of events) {
    if (event.type === "tool_call") calls.set(event.data.callId, { name: event.data.name, args: event.data.args ?? {} });
    if (event.type !== "tool_result" || event.data.error) continue;
    const result = event.data.result;
    const seen = result?.elements ?? result?.page?.elements;
    if (Array.isArray(seen))
      for (const element of seen) if (element?.ref) refs.set(String(element.ref), { role: element.role, name: element.name });
    const call = calls.get(event.data.callId);
    if (!call || SKIP.has(call.name) || result?.denied || result?.blocked) continue;
    const line = describe(call.name, call.args, refs, result);
    if (line && steps.at(-1) !== line) steps.push(line);
  }
  return steps;
}

/** The note added to a scheduled task's prompt, or undefined when the last run took no useful steps. */
export function scheduleGuide(events: RunEvent[], finishedAt?: string): string | undefined {
  const steps = runSteps(events);
  if (!steps.length) return undefined;
  const shown = steps.slice(0, MAX_STEPS);
  const when = finishedAt ? ` (${finishedAt.slice(0, 10)})` : "";
  return [
    `Notes from Rove: the last time this scheduled task finished successfully${when}, it took these steps. Use them as a guide to save time, not as a script: pages change, so check each step on the page and adapt.`,
    ...shown.map((step, index) => `${index + 1}. ${step}`),
    ...(steps.length > shown.length ? [`(and ${steps.length - shown.length} more steps)`] : []),
  ].join("\n");
}
