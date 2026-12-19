import { defineConfig } from "@playwright/test";
// Rove's local benchmark (tests/bench). Without ROVE_BENCH_BASE_URL it runs the oracle route as a
// self-check of the tasks; with it, a real model does them. See docs/BENCHMARK.md.
export default defineConfig({
  testDir: "./tests/bench",
  workers: 1,
  reporter: "list",
  outputDir: "test-results/bench-runs",
});
