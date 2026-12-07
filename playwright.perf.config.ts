import { defineConfig } from "@playwright/test";
// Benchmarks only; not part of `npm run test:e2e`. See tests/perf/long-run.perf.ts.
export default defineConfig({
  testDir: "./tests/perf",
  testMatch: /.*\.perf\.ts$/,
  workers: 1,
  timeout: 30 * 60_000,
  reporter: "list",
  outputDir: "test-results/perf-runs",
});
