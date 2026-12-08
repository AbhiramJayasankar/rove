import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build as viteBuild } from 'vite';
import { build as bundle, context } from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const destination = path.resolve(root, 'extension');
if (path.dirname(destination) !== root || path.basename(destination) !== 'extension')
  throw new Error('Refusing to build outside the Rove extension directory.');
const { version } = JSON.parse(await fs.readFile(path.join(root,'package.json'),'utf8'));
const watch = process.argv.includes('--watch');
// --store: the Chrome Web Store build, without the two tools that run model-written code or raw commands.
const store = process.argv.includes('--store');
const flags = {'globalThis.__ROVE_STORE__': JSON.stringify(store)};
// This is generated output, bounded to the verified extension directory above.
await fs.mkdir(destination, { recursive: true });
await viteBuild({root, base:'./', define:{__APP_VERSION__:JSON.stringify(version), ...flags}, build:{outDir:destination, emptyOutDir:true, ...(watch ? {watch:{}} : {})}});
// Zod's namespace export pulls in its error messages for 40+ languages (about 250 KB). Rove shows
// its own messages and never picks a Zod language, so only English is bundled.
const zodEnglishOnly = {
  name: 'zod-english-only',
  setup(build) {
    build.onResolve({ filter: /locales\/index\.js$/ }, (args) =>
      /[/\\]zod[/\\]/.test(args.importer)
        ? { path: path.resolve(path.dirname(args.importer), '../locales/en.js'), namespace: 'zod-locales' }
        : undefined);
    build.onLoad({ filter: /.*/, namespace: 'zod-locales' }, (args) => ({
      contents: `export { default as en } from ${JSON.stringify(args.path.split(path.sep).join('/'))};`,
      loader: 'js', resolveDir: root,
    }));
  },
};
const workerOptions = {
  absWorkingDir: root, entryPoints: ['extension-src/runtime.ts'], outfile: 'extension/runtime.js',
  bundle: true, format: 'esm', platform: 'browser', target: 'chrome125',
  sourcemap: true, legalComments: 'eof',
  // Chrome stops an idle worker after 30 s and starts it again on the next event: a smaller file
  // parses faster on every one of those starts. No keepNames: it wraps functions in a helper, and
  // snapshotInPage is sent to pages as source text, where that helper does not exist.
  minify: !watch, plugins: [zodEnglishOnly], define: flags,
};
if (watch) { const worker = await context(workerOptions); await worker.watch(); }
else await bundle(workerOptions);
// package.json is the single source of the version shown in Chrome and in the app.
const manifest = JSON.parse(await fs.readFile(path.join(root,'extension-src/manifest.json'),'utf8'));
manifest.version = version;
await fs.writeFile(path.join(destination,'manifest.json'), JSON.stringify(manifest, null, 2));
await fs.cp(path.join(root,'extension-src/icons'),path.join(destination,'icons'),{recursive:true});
// The MCP server that apps like Claude Code start; it ships inside the extension folder.
await fs.cp(path.join(root,'extension-src/mcp'),path.join(destination,'mcp'),{recursive:true});
console.log(`${store ? 'Chrome Web Store build (run npm run build to go back): ' : 'Load unpacked: '}${destination}`);
