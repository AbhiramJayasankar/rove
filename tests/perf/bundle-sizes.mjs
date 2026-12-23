// What the panel's scripts are made of, in minified bytes, from the build's own source map:
//   node tests/perf/bundle-sizes.mjs [folder with the sources, default this one]
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createRequire } from "node:module";
const root = path.resolve(process.argv[2] || ".");
const { build } = await import(pathToFileURL(path.join(path.dirname(createRequire(path.join(root, "package.json")).resolve("vite/package.json")), "dist/node/index.js")).href);
const out = fs.mkdtempSync(path.join(os.tmpdir(), "rove-sizes-"));
const { version } = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
await build({ root, base: "./", logLevel: "error", define: { __APP_VERSION__: JSON.stringify(version), "globalThis.__ROVE_STORE__": "false" }, build: { outDir: out, emptyOutDir: true, sourcemap: true } });

const DIGITS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
/** Gives every stretch of the output line to the source file its mapping names. */
function bySource(code, map) {
  const sizes = {};
  const lines = code.split("\n");
  let source = 0;
  map.mappings.split(";").forEach((segments, index) => {
    const line = lines[index] ?? "";
    let column = 0;
    const marks = segments ? segments.split(",").map((segment) => {
      const fields = [];
      let value = 0, shift = 0;
      for (const char of segment) {
        const digit = DIGITS.indexOf(char);
        value += (digit & 31) << shift;
        if (digit & 32) shift += 5;
        else { fields.push(value & 1 ? -(value >> 1) : value >> 1); value = shift = 0; }
      }
      column += fields[0];
      if (fields.length > 1) source += fields[1];
      return { column, source: fields.length > 1 ? map.sources[source] : undefined };
    }) : [];
    marks.forEach((mark, i) => {
      const size = Buffer.byteLength(line.slice(mark.column, marks[i + 1]?.column ?? line.length));
      sizes[mark.source ?? "(joins)"] = (sizes[mark.source ?? "(joins)"] ?? 0) + size;
    });
  });
  return sizes;
}
const group = (source) => {
  const modules = source.lastIndexOf("node_modules/");
  if (modules < 0) return source.replace(/^(\.\.\/)+/, "").replace(/^.*?(src|shared|extension-core|CHANGELOG)/, "$1");
  const name = source.slice(modules + 13).split("/");
  const pack = name[0].startsWith("@") ? `${name[0]}/${name[1]}` : name[0];
  if (/^(react-markdown|remark|micromark|mdast|unist|hast|unified|vfile|property-information|comma-|space-|html-url|style-to|inline-style|estree|decode-named|character-ent|ccount|devlop|longest-streak|markdown-table|trim-lines|trough|bail|is-plain-obj|extend|zwitch|escape-string)/.test(pack)) return "markdown (react-markdown, remark-gfm, micromark and what they use)";
  return pack;
};
const assets = path.join(out, "assets");
for (const file of fs.readdirSync(assets).filter((name) => name.endsWith(".js")).sort((a, b) => fs.statSync(path.join(assets, b)).size - fs.statSync(path.join(assets, a)).size)) {
  const code = fs.readFileSync(path.join(assets, file), "utf8");
  const total = {};
  for (const [source, size] of Object.entries(bySource(code, JSON.parse(fs.readFileSync(path.join(assets, `${file}.map`), "utf8"))))) total[group(source)] = (total[group(source)] ?? 0) + size;
  const kb = (bytes) => `${(bytes / 1000).toFixed(1)} KB`;
  console.log(`\n${file}: ${kb(Buffer.byteLength(code) - `\n//# sourceMappingURL=${file}.map`.length)}`);
  const parts = Object.entries(total).sort((a, b) => b[1] - a[1]);
  for (const [name, size] of parts.slice(0, 22)) console.log(`  ${kb(size).padStart(9)}  ${name}`);
  if (parts.length > 22) console.log(`  ${kb(parts.slice(22).reduce((sum, [, size]) => sum + size, 0)).padStart(9)}  ${parts.length - 22} smaller files`);
}
fs.rmSync(out, { recursive: true, force: true });
