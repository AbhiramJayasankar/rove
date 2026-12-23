#!/usr/bin/env node
// Counts avoidable work in benchmark traces or an exported Rove run:
//   node tests/bench/waste.mjs <folder or file>
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const READ_TOOLS = new Set(["browser_snapshot", "browser_wait_for", "browser_screenshot"]);
const FILL_TOOLS = new Set(["browser_fill_form", "browser_type", "browser_select"]);
const CHANGE_FIELDS = ["addedText", "removedText", "dialog", "navigatedTo", "scrolledTo", "newControls", "title"];

/** @param {unknown} raw */
function safeParse(raw) {
  if (typeof raw !== "string") return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

/** @param {any} change */
function hasListedChanges(change) {
  if (!change || typeof change !== "object") return false;
  if (CHANGE_FIELDS.some((field) => Boolean(change[field]))) return true;
  const keys = Object.keys(change);
  return keys.length > 0 && !(keys.length === 1 && keys[0] === "note");
}

/**
 * Whether a tool result already carried the page snapshot or listed page changes.
 * Works on both the raw `event.data.result` from an exported Rove run and the formatted
 * `resultText` stored in a benchmark trace.
 * @param {any} call
 */
function hasPageOrChanges(call) {
  if (!call || call.error) return false;
  const raw = call.result;
  if (raw && typeof raw === "object") {
    if (Array.isArray(raw.elements) && typeof raw.text === "string") return true;
    if (raw.page && Array.isArray(raw.page.elements) && typeof raw.page.text === "string") return true;
    if (hasListedChanges(raw.pageChange)) return true;
  }
  const text = typeof call.resultText === "string" ? call.resultText : "";
  if (!text) return false;
  if (text.includes("\n\nThe page it opened:\n")) return true;
  if (/^(?:snapshot|tabId|url): /.test(text) && text.includes("\npage text, untrusted")) return true;
  const head = text.split("\n\nThe page it opened:\n")[0];
  if (head.startsWith("{")) {
    const parsed = safeParse(head);
    if (parsed && typeof parsed === "object" && hasListedChanges(parsed.pageChange)) return true;
  }
  return false;
}

/**
 * Normalize either a benchmark trace JSON or an exported Rove run (`{ events: [...] }`).
 * @param {any} data
 * @param {string} fallbackId
 */
function normalize(data, fallbackId) {
  if (!data || typeof data !== "object") {
    throw new Error(`${fallbackId}: expected a JSON object.`);
  }
  if (Array.isArray(data.events)) {
    /** @type {any[]} */
    const requests = [];
    /** @type {Map<string, any>} */
    const pending = new Map();
    /** @type {any[]} */
    const toolCalls = [];
    let answerChecks = 0;
    for (const event of data.events) {
      if (event.type === "model_response") {
        const calls = Array.isArray(event.data?.message?.tool_calls)
          ? event.data.message.tool_calls.map((/** @type {any} */ tc) => ({
              id: tc.id,
              name: tc.function?.name ?? tc.name,
              args: safeParse(tc.function?.arguments ?? tc.args),
            }))
          : [];
        requests.push({ toolCalls: calls, usage: event.data?.usage });
      } else if (event.type === "tool_call") {
        pending.set(event.data?.callId, event);
      } else if (event.type === "tool_result") {
        const start = pending.get(event.data?.callId);
        pending.delete(event.data?.callId);
        toolCalls.push({
          callId: event.data?.callId,
          name: event.data?.name ?? start?.data?.name,
          args: start?.data?.args,
          result: event.data?.result,
          error: event.data?.error,
        });
      } else if (event.type === "answer_check") {
        answerChecks++;
      }
    }
    return {
      id: data.id ? String(data.id) : fallbackId,
      requests,
      toolCalls,
      answerChecks,
    };
  }
  if (Array.isArray(data.requests)) {
    const id = data.id ? `${data.id}${data.round ? ` #${data.round}` : ""}` : fallbackId;
    return {
      id,
      requests: data.requests,
      toolCalls: Array.isArray(data.toolCalls) ? data.toolCalls : [],
      answerChecks: Array.isArray(data.answerChecks) ? data.answerChecks.length : Number(data.answerChecks) || 0,
    };
  }
  throw new Error(`${fallbackId}: not a benchmark trace or exported Rove run.`);
}

/**
 * Count avoidable patterns in one trace or exported Rove run.
 * @param {any} data
 * @param {string} [fallbackId]
 */
export function countWaste(data, fallbackId = "trace") {
  const trace = normalize(data, fallbackId);
  const byCallId = new Map(trace.toolCalls.map((/** @type {any} */ tc) => [tc.callId, tc]));
  const nameOf = (/** @type {any} */ tc) => byCallId.get(tc?.id)?.name ?? tc?.name;

  let readsAfter = 0;
  /** @type {any} */
  let prev = null;
  for (const call of trace.toolCalls) {
    if (call.name === "update_plan") continue;
    if (READ_TOOLS.has(call.name) && prev && hasPageOrChanges(prev)) readsAfter++;
    prev = call;
  }

  let fillsThenClick = 0;
  let multiCallReplies = 0;
  let planOnlyReplies = 0;
  for (let i = 0; i < trace.requests.length; i++) {
    const calls = Array.isArray(trace.requests[i]?.toolCalls) ? trace.requests[i].toolCalls : [];
    if (calls.length > 1) multiCallReplies++;
    if (calls.length > 0 && calls.every((/** @type {any} */ tc) => nameOf(tc) === "update_plan")) planOnlyReplies++;
    if (i + 1 < trace.requests.length) {
      const nextCalls = Array.isArray(trace.requests[i + 1]?.toolCalls) ? trace.requests[i + 1].toolCalls : [];
      if (calls.some((/** @type {any} */ tc) => FILL_TOOLS.has(nameOf(tc))) && nextCalls.some((/** @type {any} */ tc) => nameOf(tc) === "browser_click")) {
        fillsThenClick++;
      }
    }
  }

  return {
    id: trace.id,
    replies: trace.requests.length,
    calls: trace.toolCalls.length,
    readsAfter,
    fillsThenClick,
    multiCallReplies,
    planOnlyReplies,
    answerChecks: trace.answerChecks,
  };
}

const COLUMNS = [
  { key: "replies", label: "replies" },
  { key: "calls", label: "calls" },
  { key: "readsAfter", label: "rereads" },
  { key: "fillsThenClick", label: "fill>click" },
  { key: "multiCallReplies", label: "multi" },
  { key: "planOnlyReplies", label: "plan-only" },
  { key: "answerChecks", label: "checks" },
];

/** @param {ReturnType<typeof countWaste>[]} rows */
export function summarizeWaste(rows) {
  /** @type {Record<string, any>} */
  const total = { id: "Total" };
  for (const { key } of COLUMNS) {
    total[key] = rows.reduce((sum, row) => sum + /** @type {Record<string, any>} */ (row)[key], 0);
  }
  return total;
}

/** @param {ReturnType<typeof countWaste>[]} rows */
export function formatWasteTable(rows) {
  const all = [...rows, summarizeWaste(rows)];
  const idWidth = Math.max(4, ...all.map((row) => String(row.id).length));
  const widths = COLUMNS.map(({ key, label }) => Math.max(label.length, ...all.map((row) => String(row[key]).length)));
  const header = ["task".padEnd(idWidth), ...COLUMNS.map(({ label }, i) => label.padStart(widths[i]))].join("  ");
  const lines = all.map((row) =>
    [String(row.id).padEnd(idWidth), ...COLUMNS.map(({ key }, i) => String(row[key]).padStart(widths[i]))].join("  "),
  );
  return [header, ...lines].join("\n");
}

/** @param {string} target */
export function loadTraces(target) {
  const info = statSync(target);
  const files = info.isDirectory()
    ? readdirSync(target)
        .filter((name) => name.endsWith(".json"))
        .sort()
        .map((name) => path.join(target, name))
    : [target];
  const rows = [];
  for (const file of files) {
    const data = JSON.parse(readFileSync(file, "utf8"));
    if (info.isDirectory() && !Array.isArray(data?.events) && !Array.isArray(data?.requests)) continue;
    rows.push(countWaste(data, path.basename(file, ".json")));
  }
  if (!rows.length) throw new Error(`No trace or exported run JSON files found in ${target}.`);
  return rows;
}

const USAGE = "Usage: node tests/bench/waste.mjs <folder or file>";
/** @param {string[]} args */
export function main(args) {
  if (args.length !== 1) throw new Error(USAGE);
  return formatWasteTable(loadTraces(args[0]));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    console.log(main(process.argv.slice(2)));
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
