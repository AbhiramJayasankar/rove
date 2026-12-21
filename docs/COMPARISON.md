# How Rove compares with other open-source browser agents

December 2026. This compares Rove 2.14 with the open-source browser agents people most often pick. Facts about the other projects come from their READMEs, docs and posts (linked below), read on 19 December 2026. Star counts are approximate. Benchmark numbers come from different benchmarks, task subsets and judges, and many are self-reported, so they cannot be ranked against each other. Rove has no score on a public benchmark yet.

## Kinds of tool

The projects fall into four kinds, and the kind decides most of the trade-offs:

- **An extension in your own Chrome:** Rove, Nanobrowser. They work in your signed-in browser and need no server. The cost is Chrome's debugging bar and the limits of the extension APIs.
- **Libraries that a developer scripts:** browser-use (Python), Stagehand (TypeScript), Magnitude (TypeScript). They are built for pipelines and usually run a separate browser.
- **MCP servers that another agent drives:** Playwright MCP, Chrome DevTools MCP, agent-browser. They have no model of their own, so their quality is the calling agent's quality.
- **Services and Chromium forks:** Skyvern (Docker service), BrowserOS and ABP (Chromium forks).

Rove is in the first group and also acts as an MCP server: Claude Code and other MCP apps can drive its tools or hand it a whole task.

## Feature by feature

| | Rove | Nanobrowser | browser-use | Stagehand v3 | Skyvern | Playwright MCP | Chrome DevTools MCP |
|---|---|---|---|---|---|---|---|
| Form | Chrome extension + MCP server | Chrome extension | Python library | TS library | Python service | MCP server | MCP server |
| Licence | MIT | Apache-2.0 | MIT | MIT | AGPL-3.0 | Apache-2.0 | Apache-2.0 |
| Page reading | DOM snapshot with refs, page text, open shadow roots, iframes (incl. out-of-process), screenshots | DOM + CDP | CDP / accessibility tree; v1 writes Python against CDP | Accessibility tree + DOM over CDP | Screenshots (vision first) | Accessibility snapshot with refs | Accessibility snapshot with uids |
| Stale ref fails instead of hitting another element | Yes | Yes | n/a | Re-resolves (self-heals) | n/a | Yes | Yes |
| Checks before a click (enabled, not covered) | **Yes (2.14)** | Yes | Unverified | Partly | n/a | Yes (Playwright actionability) | Partly |
| Wait for a condition | **Yes, `browser_wait_for` (2.14)** | Yes | Yes | Yes | Yes | `wait_for` | `wait_for` |
| Many fields in one call | **Yes, `browser_fill_form` (2.14)** | No | No | No | Workflows | `fill_form` | `fill_form` |
| WebMCP (page-provided tools) | **Yes, API and `toolname` forms (2.14)** | No | No | No | No | No | Yes (reference client, experimental flag) |
| Loop / no-progress detection | **Yes (2.14)** | Unverified | 0.x had nudges, v1 unverified | No | Validator | n/a | n/a |
| Prompt-injection handling | Untrusted-data system rule + **tripwire warnings (2.14)** | "Page text is data" rule | Guard, not a sandbox | No | No | Not a security boundary | No |
| Approvals | Ask-first mode with real arguments, per-site Allow/Ask/Block, consequential WebMCP tools always ask | Ask/Auto, payments and passwords always handed over | No | No | No | No | No |
| Secrets kept out of the model | No (keys stay out of history and exports) | No | `sensitive_data` placeholders | No | Bitwarden, TOTP | `--secrets` redaction | No |
| Done check / validator | **Answer check request, one retry (2.14)** | Reports expected state | Judge on by default | No | Planner → actor → validator | n/a | n/a |
| Page change after an action | **Text added or removed, navigation, dialog (2.14)** | Expected-state report | Unverified | Re-observes | n/a | Snapshot after action | No |
| Action caching / replay | **Guide from the last successful scheduled run (2.14); no deterministic replay** | No | No | Yes, automatic with self-heal | Scripts | Codegen | No |
| Models | Any OpenAI-compatible endpoint, Gemini, local llama.cpp / Ollama / LM Studio, per-model image and reasoning settings | OpenAI-compatible, Ollama | Many, plus own models | Any | Many through liteLLM | Calling agent's | Calling agent's |
| Runs in your own signed-in Chrome | Yes | Yes | Optional | Optional | No | `--extension` mode | Yes |
| Parallel tasks | 3, with tab leases and tab groups | Yes, tab groups | Yes | Yes | Yes | n/a | n/a |
| Schedules | Yes | No | No | No | Yes | No | No |
| Explicit plan | **`update_plan`, kept in view across compaction (2.14)** | Removed in rewrite | No | No | Planner | n/a | n/a |
| Long-chat compaction | Yes | Summaries | Yes | n/a | n/a | n/a | n/a |
| Tests | Vitest engine tests and Playwright tests against the real unpacked extension | Some | Yes | Yes | Yes | Yes | Yes |

Others worth knowing about: **Magnitude** (pure vision with a grounded model, 94% on WebVoyager, self-reported), **agent-browser** from Vercel Labs (Rust CLI, semantic `find`, snapshot `diff`, clicks that fail loudly), **BrowserOS** (a Chromium fork that now mostly hosts MCP agents) and **ABP** (a Chromium fork that freezes JavaScript and virtual time after each action; 90.5% on Online-Mind2Web, self-reported).

## Where Rove stands

**What Rove does better than most:**
- It lives in the user's real Chrome, needs no server or account, and works with any OpenAI-compatible endpoint, including local models.
- It is the only agent here with all of these together: ask-first approvals, per-site rules, three parallel tasks with tab leases, schedules that learn their route, compaction, an MCP server, and journaled recovery after a worker restart.
- 2.14 also brings the self-checks that the strongest agents use: checking the answer before finishing, a working plan, loop detection and checked clicks.
- With 2.14, it is one of the first agents outside Chrome DevTools MCP that can use WebMCP. It is the only one that also reads declarative `toolname` forms without the Chrome flag, and that maps `consequentialHint` to a required approval.

**Where it is behind:**
1. **Verifying the result.** Skyvern's validator was worth about 17 points on WebVoyager in its own ablation, and browser-use runs a judge by default. Rove 2.14 adds an answer check (one short request, one retry). It is not yet measured, and it judges from the newest results rather than re-reading the page itself.
2. **Planning.** In Skyvern's ablation, adding a planner took it from about 45% to 68.7% on WebVoyager. Rove 2.14 adds a model-kept checklist that stays in view, but there is no separate planner model or forced re-plan after failures.
3. **Replaying actions.** Stagehand caches resolved actions and replays them without the model. Rove 2.14 gives a scheduled run the route of its last success as guidance, which saves exploring, but every step still costs a model call.
4. **Secrets.** Rove has no placeholder that gets typed into the page but is never shown to the model.
5. **Page reading.** The snapshot is built from the DOM, not a full accessibility tree, and screenshots have no numbered marks. Since 2.14, actions report what changed in the page text (`pageChange`), but there is no structural diff of the element list.
6. **Proof.** 2.14 adds a ten-task local benchmark (`docs/BENCHMARK.md`) whose harness checks itself on every push, and one free model scores 10/10 on it, but the tasks are small and there is nothing comparable with WebVoyager or Online-Mind2Web.

## Roadmap

These are ordered by how much each should raise the task success rate per unit of work.

1. ~~Check before finishing~~ and ~~working plan~~: done in 2.14. Next is to measure them, and to let the check take a fresh snapshot of its own.
2. **Deterministic replay for schedules, carefully.** The 2.14 guide gives a scheduled run the route that worked last time, but the model still decides every step. Replaying clicks without the model would save requests, but a scheduled run is unattended and works in the user's signed-in Chrome, so a replayed click that lands on a changed page (a new "Buy now" where "Search" used to be) has no judgment behind it. If built, it should replay only read-only and navigation steps, check each re-resolved element's role, label and URL, and hand any write step back to the model.
3. **Element diffs.** 2.14 reports text changes after an action. The next step is to report the interactive elements that were added or removed too, with fresh refs, so the model can act on a menu that just opened without a new snapshot.
4. **Secret placeholders.** Add values in Settings that the model sees as `{{secret:name}}`. `browser_type` and `browser_fill_form` would fill them in inside the worker, and they would be scrubbed from results.
5. **Find by description.** `browser_find("the checkout button")` would rank snapshot elements by text, then by a small model call when text matching is unclear.
6. **Set-of-marks screenshots** for vision models: numbered boxes that match the snapshot refs.
7. **Benchmark scores.** Run `npm run bench` with two or three models and record the scores in `docs/BENCHMARK.md`, then add a public Online-Mind2Web subset.

## Sources

- browser-use: https://github.com/browser-use/browser-use, https://docs.browser-use.com/open-source/customize/agent/all-parameters.md
- Stagehand v3: https://browserbase.com/blog/stagehand-v3
- Skyvern: https://www.skyvern.com/blog/skyvern-2-0-state-of-the-art-web-navigation-with-85-8-on-webvoyager-eval/
- Nanobrowser: https://github.com/nanobrowser/nanobrowser
- BrowserOS: https://github.com/browseros-ai/BrowserOS
- Playwright MCP: https://github.com/microsoft/playwright-mcp
- Chrome DevTools MCP tool reference: https://chromium.googlesource.com/devtools/devtools-frontend/+/main/for_agents/docs/tool-reference.md
- Magnitude: https://github.com/magnitudedev/browser-agent
- agent-browser: https://github.com/vercel-labs/agent-browser
- Online-Mind2Web leaderboard (Steel): https://leaderboard.steel.dev/leaderboards/online-mind2web.md
- WebMCP: https://developer.chrome.com/docs/ai/webmcp, https://developer.chrome.com/docs/ai/webmcp/updates, https://developer.chrome.com/docs/modern-web-guidance/guides/webmcp/agentic-javascript-tools.md.txt, https://developer.chrome.com/docs/ai/webmcp/declarative-api.md.txt
