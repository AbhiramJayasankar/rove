// Compares the pictures of two runs of panel-screens.perf.ts, pixel by pixel:
//   node tests/perf/compare-screens.mjs <before label> <after label>
// Exits with an error, and leaves a picture of every difference in perf-results/screens/diff/, if any pixel differs.
import fs from "node:fs";
import path from "node:path";
import { chromium } from "@playwright/test";
const [before, after] = process.argv.slice(2);
if (!before || !after) throw new Error("Usage: node tests/perf/compare-screens.mjs <before label> <after label>");
const root = path.resolve("perf-results/screens");
const list = (label) => fs.readdirSync(path.join(root, label), { recursive: true }).map(String).filter((name) => name.endsWith(".png")).sort();
const names = [...new Set([...list(before), ...list(after)])].sort();
const differ = [];
let pixels = 0, browser, page;
for (const name of names) {
  const [a, b] = [before, after].map((label) => path.join(root, label, name));
  if (!fs.existsSync(a) || !fs.existsSync(b)) { differ.push(`${name}: only in ${fs.existsSync(a) ? before : after}`); continue; }
  const [first, second] = [fs.readFileSync(a), fs.readFileSync(b)];
  pixels += first.readUInt32BE(16) * first.readUInt32BE(20);
  if (first.equals(second)) continue;
  browser ??= await chromium.launch({ channel: "chromium" });
  page ??= await browser.newPage();
  const result = await page.evaluate(async ([a, b]) => {
    const [x, y] = await Promise.all([a, b].map(async (data) => createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob())));
    if (x.width !== y.width || x.height !== y.height) return { size: `${x.width}x${x.height} and ${y.width}x${y.height}` };
    const read = (image) => { const canvas = new OffscreenCanvas(x.width, x.height), draw = canvas.getContext("2d"); draw.drawImage(image, 0, 0); return draw.getImageData(0, 0, x.width, x.height); };
    const [p, q] = [read(x), read(y)];
    let count = 0, most = 0, top = x.height, bottom = 0;
    for (let i = 0; i < p.data.length; i += 4) {
      const gap = Math.max(...[0, 1, 2, 3].map((c) => Math.abs(p.data[i + c] - q.data[i + c])));
      if (gap) { count++; most = Math.max(most, gap); const row = Math.floor(i / 4 / x.width); top = Math.min(top, row); bottom = Math.max(bottom, row); q.data[i] = 255; q.data[i + 1] = q.data[i + 2] = 0; }
    }
    const canvas = new OffscreenCanvas(x.width, x.height);
    canvas.getContext("2d").putImageData(q, 0, 0);
    const bytes = new Uint8Array(await (await canvas.convertToBlob()).arrayBuffer());
    let text = "";
    for (let i = 0; i < bytes.length; i += 32768) text += String.fromCharCode(...bytes.subarray(i, i + 32768));
    return { count, most, rows: `${top} to ${bottom}`, picture: btoa(text) };
  }, [first.toString("base64"), second.toString("base64")]);
  if (result.count === 0) continue; // The same pixels in different files.
  differ.push(result.size ? `${name}: sizes ${result.size}` : `${name}: ${result.count} pixels, by up to ${result.most} of 255, rows ${result.rows}`);
  for (const [file, data] of [["before", first], ["after", second], ...(result.picture ? [["diff", Buffer.from(result.picture, "base64")]] : [])]) {
    const target = path.join(root, "diff", `${name.replaceAll(path.sep, "-").replace(/\.png$/, "")}.${file}.png`);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, data);
  }
}
await browser?.close();
console.log(`${names.length} pictures, ${(pixels / 1e6).toFixed(0)} million pixels: ${differ.length ? `${differ.length} differ` : "all identical"}.`);
for (const line of differ) console.log(`  ${line}`);
if (differ.length) process.exitCode = 1;
