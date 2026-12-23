// Compares runs of panel.perf.ts: node tests/perf/compare-panel.mjs <before label> <after label>
// Labels are prefixes: "before" takes panel-before.json, panel-before-2.json and so on.
import fs from "node:fs";
const [before, after] = process.argv.slice(2);
if (!before || !after) throw new Error("Usage: node tests/perf/compare-panel.mjs <before label> <after label>");
const load = (label) => {
  const all = {};
  const files = fs.readdirSync("perf-results").filter((name) => new RegExp(`^panel-${label}(-\\d+)?\\.json$`).test(name));
  if (!files.length) throw new Error(`No perf-results/panel-${label}*.json.`);
  for (const file of files)
    for (const [name, values] of Object.entries(JSON.parse(fs.readFileSync(`perf-results/${file}`, "utf8")))) (all[name] ??= []).push(...values);
  return all;
};
const at = (values, share) => [...values].sort((x, y) => x - y)[Math.min(values.length - 1, Math.floor(values.length * share))];
const shown = (value) => (value >= 100 ? Math.round(value).toLocaleString("en-US") : String(Math.round(value * 10) / 10));
const a = load(before), b = load(after);
console.log(`| Measure | ${before} | ${after} | Change |\n| --- | ---: | ---: | ---: |`);
for (const name of new Set([...Object.keys(a), ...Object.keys(b)])) {
  const cell = (values) => (values ? `${shown(at(values, 0.5))} (${shown(at(values, 0.1))} to ${shown(at(values, 0.9))})` : "-");
  const [x, y] = [a[name] && at(a[name], 0.5), b[name] && at(b[name], 0.5)];
  const change = !x || !y ? "-" : x / y >= 1.1 ? `${(x / y).toFixed(1)}x less` : y / x >= 1.1 ? `${(y / x).toFixed(1)}x more` : "same";
  console.log(`| ${name} | ${cell(a[name])} | ${cell(b[name])} | ${change} |`);
}
