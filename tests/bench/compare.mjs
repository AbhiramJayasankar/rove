#!/usr/bin/env node
// Compares two benchmark results: node tests/bench/compare.mjs before.json after.json
// Either side may be several files of the same build, joined with commas; their runs are pooled.
// For every number it prints the difference and whether it is larger than the noise between runs.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

/** The numbers a run records. `column` is the heading in the benchmark's own table; `time` moves with the machine. */
export const METRICS = [
  { key: "requests", name: "Model requests", column: "requests", digits: 0 },
  { key: "toolCalls", name: "Tool calls", column: "calls", digits: 0 },
  { key: "inputTokens", name: "Input tokens", column: "input", digits: 0 },
  { key: "cachedTokens", name: "Cached tokens", column: "cached", digits: 0 },
  { key: "outputTokens", name: "Output tokens", column: "output", digits: 0 },
  { key: "tokens", name: "Input + output tokens", digits: 0 },
  { key: "sentChars", name: "Characters sent", digits: 0 },
  { key: "modelSeconds", name: "Seconds in the model", column: "model s", digits: 1, time: true },
  { key: "browserSeconds", name: "Seconds in the browser", column: "browser s", digits: 1, time: true },
  { key: "seconds", name: "Seconds in all", column: "total s", digits: 1, time: true },
];
const SHUFFLES = 5000;
/** Tab IDs and the like are a digit longer or shorter each time Chrome starts, so less than this is nothing. */
const FLOOR = 0.005;

export function median(values) {
  const sorted = [...values].sort((a, b) => a - b), middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}
const mean = (values) => values.reduce((sum, value) => sum + value, 0) / values.length;
const sum = (values) => values.reduce((total, value) => total + value, 0);
/** The same numbers on every run, so a comparison can be repeated. */
function random(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
/** Two-sided 95% point of Student's t. */
const T95 = [0, 12.71, 4.3, 3.18, 2.78, 2.57, 2.45, 2.36, 2.31, 2.26, 2.23];
const t95 = (df) => T95[df] ?? 1.96 + 2.6 / df;

/** Reads a result file, also one from before each number was recorded on its own. */
function runsOf(result, session) {
  return result.outcomes.map((outcome) => {
    const older = result.format === undefined;
    const tokens = outcome.inputTokens === undefined ? outcome.tokens : outcome.inputTokens + (outcome.outputTokens ?? 0);
    // Older files counted requests without the answer check, so only their other numbers compare.
    return { ...outcome, session, tokens, ...(older ? { requests: undefined, toolCalls: outcome.steps } : {}) };
  });
}

/**
 * Compares two sets of runs ({ id, passed, session, ...metrics } each). Only tasks that both sides ran count.
 * Totals and medians: were both sides the same build, it would be chance which file a run is in. So the
 * runs of each task are dealt out again at random, many times; the noise is the difference that 95% of
 * those deals stay within. That needs no second run, though it says more with several.
 * One task: the noise is what two builds that are the same would differ by, from how much that task's own
 * runs spread, or the tasks' usual spread if that is larger. One run on each side cannot show it.
 * Times: all runs of one session (one result file) share a machine and an endpoint that may be slow that
 * day, and dealing out runs does not show that. So times are also held against how far the sessions of one
 * build are apart. With one session on each side a longer time is only "session": it may be either.
 */
export function compare(before, after, shuffles = SHUFFLES) {
  const group = (runs) => Map.groupBy(runs, (run) => run.id);
  const a = group(before), b = group(after);
  const ids = [...a.keys()].filter((id) => b.has(id));
  const sessions = [before, after].map((runs) => [...new Set(runs.map((run) => run.session))]);
  const alone = sessions[0].length + sessions[1].length < 3;
  const judge = (from, to, noise, time) => {
    if (from === to) return "same";
    if (noise === undefined) return "unknown";
    if (Math.abs(to - from) <= Math.max(noise, FLOOR * Math.max(Math.abs(from), Math.abs(to)))) return "noise";
    return time && alone ? "session" : "real";
  };

  const totals = [], medians = [], byTask = ids.map((id) => ({ id, before: passes(a.get(id)), after: passes(b.get(id)), metrics: {} }));
  for (const { key, time } of METRICS) {
    const sets = ids.map((id) => ({ id, a: a.get(id).map((run) => run[key]), b: b.get(id).map((run) => run[key]) }))
      .filter((set) => [...set.a, ...set.b].every((value) => typeof value === "number"));
    if (!sets.length) continue;
    const from = sets.map((set) => mean(set.a)), to = sets.map((set) => mean(set.b));
    let { sumNoise, medianNoise } = shuffle(sets, shuffles);
    if (time && !alone) {
      const known = new Set(sets.map((set) => set.id));
      const perSession = [before, after].map((runs, side) => sessions[side].map((session) => {
        const own = Map.groupBy(runs.filter((run) => run.session === session && known.has(run.id)), (run) => run.id);
        // A file that left out some tasks cannot be added up like the others.
        return own.size === known.size ? [...own.values()].map((group) => mean(group.map((run) => run[key]))) : undefined;
      }).filter(Boolean));
      sumNoise = Math.max(sumNoise, between(perSession.map((side) => side.map(sum))));
      medianNoise = Math.max(medianNoise, between(perSession.map((side) => side.map(median))));
    }
    totals.push({ key, tasks: sets.length, before: sum(from), after: sum(to), noise: sumNoise, verdict: judge(sum(from), sum(to), sumNoise, time) });
    medians.push({ key, tasks: sets.length, before: median(from), after: median(to), noise: medianNoise, verdict: judge(median(from), median(to), medianNoise, time) });

    const spreads = sets.map((set) => {
      const df = set.a.length + set.b.length - 2;
      const deviations = [set.a, set.b].flatMap((values) => values.map((value) => (value - mean(values)) ** 2));
      return { df, sd: df > 0 ? Math.sqrt(sum(deviations) / df) : undefined, level: mean([...set.a, ...set.b]) };
    });
    const known = spreads.filter((spread) => spread.sd !== undefined && spread.level > 0);
    const usual = known.length ? median(known.map((spread) => spread.sd / spread.level)) : 0;
    sets.forEach((set, i) => {
      const { df, sd, level } = spreads[i];
      const noise = sd === undefined ? undefined : t95(df) * Math.max(sd, usual * level) * Math.sqrt(1 / set.a.length + 1 / set.b.length);
      byTask.find((task) => task.id === set.id).metrics[key] = { before: from[i], after: to[i], noise, verdict: judge(from[i], to[i], noise, time) };
    });
  }
  const scores = ids.map((id) => ({ a: a.get(id).map((run) => Number(run.passed)), b: b.get(id).map((run) => Number(run.passed)) }));
  const passed = { before: sum(scores.map((set) => mean(set.a))), after: sum(scores.map((set) => mean(set.b))), noise: scores.length ? shuffle(scores, shuffles).sumNoise : 0 };
  return {
    tasks: ids,
    onlyBefore: [...a.keys()].filter((id) => !b.has(id)),
    onlyAfter: [...b.keys()].filter((id) => !a.has(id)),
    passed: { ...passed, verdict: judge(passed.before, passed.after, passed.noise) },
    totals, medians, byTask,
  };
}
/** The difference that two groups of sessions of one build stay within, 95 times out of 100. */
function between([a, b]) {
  const df = a.length + b.length - 2;
  if (!a.length || !b.length || df < 1) return Infinity;
  const spread = sum([a, b].flatMap((values) => values.map((value) => (value - mean(values)) ** 2)));
  return t95(df) * Math.sqrt(spread / df) * Math.sqrt(1 / a.length + 1 / b.length);
}
const passes = (runs) => ({ passed: runs.filter((run) => run.passed).length, runs: runs.length });
function shuffle(sets, turns) {
  const next = random(20261222), sums = [], middles = [];
  const pools = sets.map((set) => ({ values: [...set.a, ...set.b], size: set.a.length }));
  for (let turn = 0; turn < turns; turn++) {
    const from = [], to = [];
    for (const { values, size } of pools) {
      for (let i = values.length - 1; i > 0; i--) {
        const j = Math.floor(next() * (i + 1));
        [values[i], values[j]] = [values[j], values[i]];
      }
      from.push(mean(values.slice(0, size)));
      to.push(mean(values.slice(size)));
    }
    sums.push(Math.abs(sum(to) - sum(from)));
    middles.push(Math.abs(median(to) - median(from)));
  }
  const edge = (values) => values.sort((x, y) => x - y)[Math.ceil(values.length * 0.95) - 1];
  return { sumNoise: edge(sums), medianNoise: edge(middles) };
}

const show = (value, digits) => value.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
const signed = (value, digits) => (value > 0 ? "+" : "") + show(value, digits);
const percent = (from, to) => {
  const change = Math.round(((to - from) / from) * 1000) / 10 || 0;
  return from ? `${change > 0 ? "+" : ""}${change.toFixed(1)}%` : "";
};
const WORDS = { same: "no difference", noise: "no", unknown: "unknown, one run each" };
const answerTo = (row) => {
  const way = row.after < row.before ? "lower" : "higher";
  return row.verdict === "real" ? `YES, ${way}` : row.verdict === "session" ? `${way}, or another session` : WORDS[row.verdict];
};
function table(rows) {
  const widths = rows[0].map((_, i) => Math.max(...rows.map((row) => row[i].length)));
  return rows.map((row) => row.map((cell, i) => (i ? cell.padStart(widths[i]) : cell.padEnd(widths[i]))).join("  ").trimEnd()).join("\n");
}

/** The comparison as text. */
export function report(result, titles = ["before", "after"]) {
  const { tasks, onlyBefore, onlyAfter } = result;
  const out = [`${tasks.length} task${tasks.length === 1 ? "" : "s"} in both.`];
  if (onlyBefore.length) out.push(`Left out, only in ${titles[0]}: ${onlyBefore.join(", ")}`);
  if (onlyAfter.length) out.push(`Left out, only in ${titles[1]}: ${onlyAfter.join(", ")}`);
  if (!tasks.length) return out.join("\n");
  const some = (row) => (row.tasks < tasks.length ? ` (${row.tasks} tasks)` : "");
  const lines = (rows, extra) => rows.map((row) => {
    const { name, digits } = METRICS.find((metric) => metric.key === row.key), places = Math.max(digits, extra);
    return [name + some(row), show(row.before, places), show(row.after, places), signed(row.after - row.before, places), percent(row.before, row.after), show(row.noise, places), answerTo(row)];
  });
  const { passed } = result;
  out.push("", table([
    ["One round of all tasks", ...titles, "difference", "", "noise", "larger than noise?"],
    ["Tasks passed", show(passed.before, 1), show(passed.after, 1), signed(passed.after - passed.before, 1), percent(passed.before, passed.after), show(passed.noise, 1), answerTo(passed)],
    ...lines(result.totals, 0),
  ]));
  out.push("", table([["The median task", ...titles, "difference", "", "noise", "larger than noise?"], ...lines(result.medians, 1)]));

  const shown = ["requests", "toolCalls", result.byTask.some((task) => task.metrics.inputTokens) ? "inputTokens" : "tokens", "seconds"].filter((key) => result.byTask.some((task) => task.metrics[key]));
  const mark = (row) => ({ real: " *", unknown: " ?", session: " ~" }[row.verdict] ?? "  ");
  out.push("", table([
    ["Each task", "passed", ...shown.map((key) => METRICS.find((metric) => metric.key === key).name.toLowerCase() + "  ")],
    ...result.byTask.map((task) => [
      task.id,
      `${task.before.passed}/${task.before.runs} > ${task.after.passed}/${task.after.runs}`,
      ...shown.map((key) => {
        const row = task.metrics[key], digits = METRICS.find((metric) => metric.key === key).digits;
        return row ? `${show(row.before, digits)} > ${show(row.after, digits)}${mark(row)}` : "-  ";
      }),
    ]),
  ]));
  const cells = result.byTask.flatMap((task) => shown.map((key) => task.metrics[key]?.verdict));
  if (cells.includes("real")) out.push(`* larger than that task's noise. By chance alone, about 1 in 20 of ${cells.length} numbers would be marked.`);
  if ([...result.totals, ...result.medians, ...result.byTask.flatMap((task) => Object.values(task.metrics))].some((row) => row.verdict === "session"))
    out.push("~ and \"or another session\": times differ from one session to the next with the machine and the endpoint. To tell, give two or more files for each build, run in turns.");
  if (cells.includes("unknown")) out.push("? one run on each side does not show how much the task varies. Use ROVE_BENCH_ROUNDS=3 or more.");
  return out.join("\n");
}

const USAGE = `Usage: node tests/bench/compare.mjs [--passed] <before.json> <after.json>
Join several files of one build with commas: a1.json,a2.json b1.json,b2.json
--passed  count only the tasks that passed every time on both sides`;
export function main(args) {
  const files = args.filter((arg) => !arg.startsWith("--")), flags = args.filter((arg) => arg.startsWith("--"));
  if (files.length !== 2 || flags.some((flag) => flag !== "--passed")) throw new Error(USAGE);
  const sides = files.map((list) => list.split(",").filter(Boolean).map((file) => {
    const result = JSON.parse(readFileSync(file, "utf8"));
    if (!Array.isArray(result.outcomes)) throw new Error(`${file} is not a benchmark result.`);
    return result;
  }));
  let [before, after] = sides.map((results, side) => results.flatMap((result, i) => runsOf(result, `${side}.${i}`)));
  const out = sides.map((results, i) => `${i ? "After: " : "Before:"} ${[...new Set(results.map((result) => `Rove ${result.rove}, ${result.model} (${result.endpoint})`))].join("; ")}, ${results.map((result) => `${result.score} on ${String(result.date).slice(0, 16).replace("T", " ")}`).join("; ")}`);
  const kinds = new Set(sides.flat().map((result) => `${result.model} at ${result.endpoint}`));
  if (kinds.size > 1) out.push("These runs used different models or endpoints, so the difference is not only the build's.");
  if (sides.flat().some((result) => result.estimated)) out.push("Oracle route: token counts are estimates from the size of the requests, and no model was timed.");
  if (sides.flat().some((result) => result.format === undefined)) out.push("One side is from an older version of the benchmark: numbers it did not record are left out.");
  if (flags.length) {
    const steady = (runs) => new Set([...Map.groupBy(runs, (run) => run.id)].filter(([, group]) => group.every((run) => run.passed)).map(([id]) => id));
    const [a, b] = [steady(before), steady(after)];
    const kept = (run) => a.has(run.id) && b.has(run.id);
    out.push("Only tasks that passed every time on both sides are counted.");
    before = before.filter(kept);
    after = after.filter(kept);
  }
  return `${out.join("\n")}\n${report(compare(before, after))}`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    console.log(main(process.argv.slice(2)));
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
