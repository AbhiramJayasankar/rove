# Verification

Rove v2 is tested as a self-contained unpacked Chrome extension. Node runs build/test tooling and deterministic fixture servers; production browser control, model requests and persistence run in the extension worker.

## Commands

```sh
npm install
npm run build
npm test
npx playwright install chromium
npm run test:e2e
```

`npm run build` checks TypeScript and generates the loadable `extension/` directory. `npm test` covers the browser core. `npm run test:e2e` loads that generated directory into an isolated persistent Chromium profile. Use the command's exit status and reports as the current result; counts change as cases are added.

## Coverage

| Suite                                  | Checks                                                                                                                                                                           |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `extension-core/tests/agent.test.ts`   | Multi-step tool execution, approval changes/denial, cancellation, user questions, tab routing, screenshots, redaction, structured snapshots, array results, run configuration, a task past 2,000 steps with no limit, and web search in New Tab mode |
| `extension-core/tests/model.test.ts`   | Compatible endpoints, keys/errors, streaming reasoning/tool assembly, incomplete streams, generation parameters and function-call connection tests                               |
| `extension-core/tests/controls.test.ts` | Endpoint effort enums, model maxima, exact documented fallbacks, protocol selection, legacy-setting migration |
| `extension-core/tests/conversation.test.ts` | Saved chat reconstruction, retained reasoning and images, reused tool IDs, interrupted batches, same-ID follow-ups and monotonic steps |
| `extension-core/tests/usage.test.ts` | Per-chat totals across models, provider costs, pricing units, caches, unknown/interrupted usage and current context estimates |
| `extension-core/tests/context.test.ts` | Independent image budgets, intact tool groups, retained reasoning and bounded context                                                                                            |
| `extension-core/tests/attachments.test.ts` | Ordered durable attachment intent, fenced text and caption/image parts, text-only models, journal reconstruction, edit cuts, redaction and shared image budgets |
| `extension-core/tests/runtime.test.ts` | Attachment route limits, kinds, image MIME/base64 validation, display-name truncation, concurrent runtime lifecycle, per-tab chats, empty-tab reuse, which new tabs a task claims, the side panel opening per tab, web search keys and blocked results, and settings backup/restore in place |
| `extension-core/tests/search.test.ts` | Exa, Tavily and Parallel request shapes and auth headers, result reduction and excerpt bounds, key redaction in errors, credit/rate/server errors, and the tool appearing only when a search API is chosen |
| `extension-core/tests/gemini.test.ts` | Vertex AI express mode: conversation to Gemini contents (system, images, tool results), thought signatures kept and a placeholder for foreign calls, generationConfig, streamed answers, Google's wrapped errors and context limits; AI Studio keeps streamed thought signatures; Vertex's built-in and AI Studio's native model lists |
| `extension-core/tests/markdown.test.ts` | Readable transcript and attachment names associated with their messages, without file contents |
| `tests/extension/attachments.spec.ts` | Upload a text file and tiny PNG through the composer, inspect ordered parts at a deterministic model server, and render the answer |
| `extension-core/tests/family-stress.test.ts` | Sessions working together in the real worker, store and engine, with stand-ins for Chrome, the disk and the model (`family-world.ts`): random orders of starts, "start after", messages, results, waits, stops and worker kills, nothing lost and nothing twice. `STRESS_RUNS=5000` tries more orders, `STRESS_SEED=<number>` replays one and prints it |
| `extension-core/tests/browser.test.ts` | CSP-safe interpreted schemas, Unicode byte limits, hashed Chrome-storage profiles and durable pre-dispatch checkpoint failures                                                   |
| `extension-core/tests/browser-session.test.ts` | Stale attachments/dialogs, owned-client recovery, isolated iframe loss, intentional close, cancelled command deadlines and no mutation replay |
| `tests/extension/background.spec.ts` | Tabs Rove opens stay behind the user's tab and join a `Rove` group, the user's own tab is never grouped, screenshots of a background tab do not bring it forward, and the three Browsing switches save and take effect |
| `tests/extension/tabs.spec.ts` | New Tab mode beside an empty tab (`about:blank`, `chrome://newtab/`) works in that tab without opening another or grouping it; beside an ordinary page it leaves the page alone; a tab a click opens is bound to the task while it runs, joins its group and is reported as `openedTabs` |
| `tests/extension/settings-extras.spec.ts` | The fixed extension ID, saving a web search API and key from Settings (the key never in state), the step limit past 2000 and back, adding Vertex AI from the provider menu, and a backup saved and restored through the UI |
| `tests/extension/native.spec.ts`       | Actual worker/model/browser loop, streaming Stop, approvals/questions, worker restart recovery, lost debugger detection and fresh-task reconnection without replay |
| `tests/extension/tools.spec.ts`        | Cross-origin frames, refs/pagination, native pointer/keyboard operations, dialogs, navigation/history, screenshots and protected target rejection                                |
| `tests/extension/reading.spec.ts` | The page reader against the one in 2.15.0, both in the same page: nothing lost or changed without a reason on 150 generated documents, sizes and correctness on 21 pages built like real sites, each naming, state, ordering and leaving-out rule, and the time a big page takes |
| `tests/extension/names.spec.ts` | Names, roles and states against Chrome's own accessibility tree, on the 21 pages built like real sites and 3 of less usual controls, on 13 pages of the web standards' naming tests, and on plain links, buttons and fields of 60 generated pages: any difference that is not a known one fails |
| `tests/extension/panel-a11y.spec.ts` | The side panel from the keyboard and a screen reader: no unnamed control on the chat, settings and schedules pages (Chrome's accessibility tree), one polite live region from the start with the chat itself not live, approvals, questions and finished tasks announced, the attach menu and usage details reachable and left by keyboard, focus back after an approval, an answer or the message editor, the "/" menu's active option, history status, and radio groups as one Tab stop |
| `extension-core/tests/panel-a11y.test.ts` | Arrow, Home and End movement that skips disabled items, a radio group's single Tab stop, and what the live region says for each change of a task |
| `tests/extension/ui.spec.ts`           | Unsaved connection discovery, composer controls, custom keyboard menus, trace, history, light/dark persistence, 320/360/400/1280px layouts, full-browser credential persistence, key clearing, anchored menus/ring, chronological follow-ups and settings-return draft preservation                    |

The browser-core suite has been run successfully during implementation. The real extension suites use local pages and an OpenAI-compatible fixture, allowing reproducible checks without paid credentials. They exercise native browser effects and inspect the resulting page rather than substituting a fake browser transport.

## Manual handoff check

1. Load `extension/` using Chrome's **Load unpacked** control. Open Rove from its toolbar action and open Options for the full workbench.
2. Enter your endpoint/key, choose a tool-capable model, test it and save. Try a small task on an ordinary page.
3. Inspect the tool arguments/results, model request, response and screenshot. Check Stop and a task requiring a user answer.
4. Export a run and inspect its settings/history. The model API key must be absent. Check the settings contain only Model, Instructions and Tools.
5. Confirm browser/extension restart retains history and credentials, and marks an interrupted task failed without replaying it. Verify Clear key removes the credential after saving.

Chrome 125 is the minimum declared version; an automated run proves behavior on its installed Chromium version, not every supported release or website. Deterministic model fixtures prove protocol/execution behavior rather than the task quality of an arbitrary provider. Complex pages, suspended tabs, transformed frames, Chrome policy, CAPTCHA and native dialogs still need task-specific checks. Source rebuilds must be followed by extension reload before checking installed behavior.
## Background work verification

Playwright cannot show true hidden-tab behaviour, so the claims in the architecture notes were measured with a script that starts the Playwright-bundled Chromium directly, with a plain DevTools socket and none of Playwright's flags, loads `extension/`, and drives it through its own `rove-api` messages. Re-run it when this behaviour changes: create a tab with `chrome.tabs.create({active: false})`, then (1) screenshot it through `POST /api/browser`, which must return a JPEG while the tab stays inactive; (2) start a task on it against a fixture endpoint and confirm its timers run at about 10 ticks per second during the task and drop back to about 1 per second after; (3) open a tab with `browser_navigate` and `newTab`, which must stay inactive and join a group titled `Rove` while the user's own tab stays ungrouped; (4) with the settings off, confirm the next new tab is active and ungrouped. For the debugging bar, start a task that waits, press the bar's **Cancel** button (Windows UI Automation can invoke it by name) and confirm the task completes with the setting on and ends `stopped` with it off. Last run on 2026-10-21 with Chromium 1248: all checks passed.

Black or blank tab after switching to it (fixed in 2.6.2). Measured on 2026-11-19 against Chrome 157 on Windows with a real GPU, by photographing the real screen (a CDP screenshot always forces a fresh frame, so it cannot show this): open a long page in a background tab, focus-emulate it, scroll it and take Rove's clipped capture twice, then activate the tab. The page area showed one colour (blank; black on the reporter's machine) in every run, and stayed so after switching away and back. Scrolling alone, capturing alone, an unclipped capture or a screencast frame after scrolling all left the tab painted. The same check with the real extension in a visible Chromium (scripted model: new tab, scroll, screenshot, scroll, screenshot, then hold the task while the script switches to the tab) compares the 2.6.1 build with this one; see the 2.6.2 changelog entry.

## Page reading (after 2.15.0)

`npx playwright test reading` runs the reader and a copy of 2.15.0's (`tests/extension/reading/snapshot-2.15.0.js`) in two isolated worlds of the same page and prints both tables. `SHOW_PAGES=1` also prints what a model is sent for each sample page.

- **Speed:** milliseconds inside the page for one read, median of 15 in turns with the old reader, each sent as new text as Rove does. `big.ts` builds the pages. Timings of one GitHub runner vary by 10 to 20% between runs; the ratio is what to compare.
- **Samples:** `pages.ts` holds 21 pages written by hand to be built like common sites (search results, mail, docs, shop, tables, forums, app shells, a long article, web components, pop-ups just opened). They are not downloads of real sites. In each, the controls a person would name are marked with that name and the states that show; a control counts as right when one line of the list that is it, holds it or goes where it goes has the name and every state. The characters are the whole read as a model gets it, each reader with its own version's formatting.

`npx playwright test names` compares what the reader says about each control with Chrome's accessibility tree (`Accessibility.getFullAXTree`).

- **When it fails,** it prints each new difference with the element and what is around it. Fix the reader, or, if a model is better served by what Rove says, add the kind and the reason to `KEPT` in `tests/extension/reading/chrome.ts`. `reading/kept.json` counts the known ones on each page; when those counts change for a good reason, the test prints the new content to paste. A new Chrome can change them too.
- **Pages:** 13 files of web-platform-tests, unchanged, with their licence and source in `tests/extension/reading/wpt`. To run against all of its `accname` and `html-aam` pages, check that repository out and set `WPT=<folder>`.

## Voice input verification

- Current verification: typecheck, 85 unit tests, production build, and all 28 unpacked-extension browser tests. Light/dark settings, provider configuration/model lists, and a 320 px recording composer were visually inspected. Real microphone/service accuracy and live provider credentials remain manual checks.
- Run `npm run typecheck`, `npm test`, `npm run build`, and `npm run test:e2e`.
- Unit coverage: multipart file/model/JSON response format, separate bearer credential, endpoint validation, no redirects/retries/fallbacks, 25 MB/empty audio/60-second OpenRouter guards, empty transcripts, network/timeout/cancellation and HTTP 401/403/429/413/408/504 errors. Provider error bodies are not echoed into UI or history.
- `tests/extension/voice.spec.ts` uses a mocked recognizer and microphone in an isolated unpacked extension: click-to-start/stop, live insertion at cursor, no auto-send/history, Escape rollback, denied-permission inline error and narrow-panel width. No live audio leaves the test browser.
- Manual real-device check: reload extension and reopen panel; choose Web Speech, click the mic, Allow if first-time permission setup appears, then speak inside Rove. Check the live waveform/interim text and stop from the composer; repeat and confirm no new window opens. Repeat with selected text, Escape, switching chats/settings, and a running agent. Check Enter/Shift+Enter after completion, focus, keyboard navigation, light/dark and reduced motion. Deny permission and verify recovery instructions; test a missing/busy mic. Chromium test builds may not include Google’s recognition service, so mocked tests cannot establish real speech accuracy or service availability.
- API check with your own key: save independent voice settings, dictate, stop, inspect the one multipart request to your endpoint and review the returned draft without sending. Verify the model key is untouched, keys/audio are absent from run exports, cancellation halts capture/upload, and no request reaches a different backend. Test OpenRouter with a paid transcription model and short clip. Quotas and provider credentials are not exercised by automated tests.

Implementation: recognition, recording and a Web Audio analyser waveform run directly in the composer. A permission-only page (`index.html?voice=<random session>`) is opened when microphone permission is still at prompt; it grants the extension origin access and closes. Its random extension-origin BroadcastChannel carries only the permission result. No recording windows open once permission is granted. Escape, pagehide and chat/view cleanup stop capture and release audio tracks/AudioContext. The dedicated voice settings/key remain outside agent settings and the run journal; manifest/CSP remain unchanged. Browser coverage includes inline capture without new windows, control order, waveform visibility, and first-time-only permission setup.
## Multiple provider verification

Provider-store unit tests cover migration of existing endpoint/key, independent credentials and remembered models across reloads, failed-write rollback, and removing one credential while retaining another. Browser tests combine two catalogues with identical model IDs, select models through the UI, check actual endpoint/bearer routing on consecutive messages, and verify keys are absent from state and run exports. They also exercise partial catalogue failures, adding the OpenRouter preset through Settings, saving its own key, persistence and narrow layouts. Fixture servers replace external providers; no paid credentials are required.

## Long tasks: memory, transfer and storage (2.11.0)

`tests/perf/long-run.perf.ts` drives the built extension in Playwright's Chromium through a scripted model (streamed reasoning, a content-heavy page, clicks and reads with automatic screenshots) with Rove's page open on the task, and records the heap of the worker and the page after garbage collection, what crosses the page/worker ports, storage, and how long reading the finished chat takes. `tests/perf/upgrade.perf.ts` records a chat with an older committed build and opens it with this one in the same profile. Neither is part of `npm run test:e2e`.

```
STEPS=150 LABEL=after npx playwright test -c playwright.perf.config.ts long-run
OLD_REF=c87fe05 npx playwright test -c playwright.perf.config.ts upgrade
```

Both builds run back to back, twice each, alternating (`EXT=<folder>` points the benchmark at an older build unpacked with `git archive`); where the two runs differ, both are given.

| 150 steps                            | 2.10.1            | 2.11.2          |
| ------------------------------------ | ----------------- | --------------- |
| Page heap, end of task               | 175 MB            | 8.7 MB          |
| Worker heap, peak                    | 78-79 MB          | 6-7.6 MB        |
| Received by the page during the task | 747-867 MB        | 0.9-1.7 MB      |
| Reading the finished chat            | 177 MB, 2.4-3.1 s | 4.4 MB, 0.16-0.2 s |
| Storage                              | 88 MB             | 60 MB           |
| Time per step (model time excluded)  | 607 ms            | 335 ms          |

At 500 steps 2.11.0 peaks at 19.7 MB (page) and 8.4 MB (worker); reading the chat takes 0.46 s. What is left of a step's time is Chrome's work. Since 2.11.1 the screenshot after an action takes about 75 ms: a background tab gets a throwaway capture first, and the real one goes as soon as Chrome answers it (or after 300 ms if it does not). A click takes about 255 ms, 200 ms of it a fixed wait so the page can react before the screenshot; it is kept, since any shorter wait could show the model a page that has not finished reacting. Page loads end on Chrome's own load event. Rove's own work between steps is about 1 ms. Screenshots are nearly all of the storage (about 370 KB each, JPEG at quality 75).

### Waking the worker (2.11.2)

Chrome stops the worker after 30 s idle and starts it for the next event. Measured by stopping it through CDP (`ServiceWorker.stopAllWorkers`) and timing one `GET /api/state` over the RPC port from an extension page, median of 12 wakes, each build run twice in alternation: 2.10.1 about 107 ms, 2.11.1 about 82 ms, 2.11.2 about 47 ms. An empty extension worker answers in about 9 ms on the same machine, and a warm one in about 1 ms. A CPU profile of a wake showed Zod's chained API setting itself up as the largest single cost; 2.11.2 builds the same schemas with `zod/mini` (`extension-src/schemas.ts`, `validation.ts`, `providers.ts`). Before the switch, both versions of every schema were run on 6,287 generated inputs (valid values, each field missing, each field replaced by numbers, strings, URLs, arrays and objects at and around every limit), giving the same parsed data, the same error messages and the same throws. Reading the start-up values in one batch instead of one at a time made no measurable difference and was left out.

The side panel's script and styles are unchanged in size; the page is ready in about 130 ms in 2.10.1 and 2.11.2 alike. The fonts are WOFF2 made with `scripts/compress-fonts.py`, with Commissioner's unused slant, flair and volume axes pinned at their defaults; screenshots of the home page, Settings and every weight upright and italic in both fonts were pixel-identical before and after.

In Playwright's Chromium, an unpacked extension loaded again with a newer build in the same profile keeps running its old worker script until it is reloaded; the upgrade check drops the worker registration to stand in for the Reload button.

### Screenshots (2.12.1)

`tests/perf/long-run.perf.ts` now takes `DPR=1.5` (Chromium's `--force-device-scale-factor`, as on a laptop at 150% display scaling) and serves a page whose heading changes on every click, so only page reads leave the picture unchanged (`STATIC=1` serves the earlier page, on which every screenshot was identical). Runs below were taken back to back against 2.12.0 (`EXT=` an unpacked copy from git), 150 steps, CI runners idle.

| 150 steps | 2.12.0 at 150% | 2.12.1 at 150% | 2.12.0 at 100% | 2.12.1 at 100% |
| --- | --- | --- | --- | --- |
| Time per step (model not counted) | 374-377 ms | 326-334 ms | 291-293 ms | 288-289 ms |
| Uploaded per model request | 5.0 MB | 2.75 MB | 3.35 MB | 3.22 MB |
| Screenshots stored | 100, 87 MB | 50, 23 MB | 100, 56 MB | 50, 28 MB |
| Storage | 91.5 MB | 27.1 MB | 60.1 MB | 31.8 MB |
| Background script heap, peak | 7.5-7.6 MB | 7.7-9.1 MB | 5.8-6.4 MB | 6.5-6.6 MB |

- Screenshots are capped at 1.15 megapixels and 1,568 px a side, the size above which Anthropic scales an image down before its model sees it. A tab in front is rendered at that size by Chrome (`clip.scale`); a hidden tab, captured without a clip, is scaled in the worker (decode and resize about 50 ms, encode about 35 ms at 1278x899; canvas quality 0.75 gives about the same bytes as Chrome's own 75). Base64 to bytes with a per-character callback took about 100 ms per picture; `Uint8Array.fromBase64` takes about 1 ms. The last scaled picture is kept, so an unchanged page is not scaled twice; that is the extra ~1 MB of heap.
- An automatic screenshot identical to the newest picture of the same tab is not sent or stored again; the model gets a line naming the earlier one. The newest picture is never one the image limit leaves out.
- `tests/perf/screenshot.perf.ts` times single screenshots. Back-to-back captures of a hidden tab whose page keeps changing take about 1 s each in every version: Chrome gives such a tab about one new frame a second (raw CDP: ~850 ms with 300 ms between captures, ~100 ms with 1 s between). A real model's time between steps is usually longer, so this was left alone.

### Request bodies and compaction pacing (2.12.2)

`PROFILE=1` saves CPU profiles of the worker and the panel for the whole task (`perf-results/<label>-worker.cpuprofile`, `-panel.cpuprofile`). At 2.12.1 the worker was busy about 6 s of a 41 s, 150-step task, two thirds of it building model requests: `JSON.stringify` of the ~3.3 MB body (~7 ms a step) and `fetch` copying it (~26 ms a step). `requestBody` in `extension-core/model.ts` now builds the body from each message's JSON, made once per message (messages are never changed once added); messages over 32 KB (pictures) are Blobs that `fetch` sends without another copy, smaller ones are joined as text (a Blob of hundreds of pieces cost ~7 ms a step to build). The body is byte-for-byte the same JSON (unit test). The panel was idle 95% of the time (about 13 ms of rendering a step at 150 steps, 8 ms at 500), and neither process's work per step grows with the length of the task.

The benchmark's fake model used to report a prompt size that grew every step whatever was sent; Rove's learned token ratio then kept the chat "near the limit", and 2.12.0 compacted 108 times in 500 steps. It now reports ~4 characters a token plus 1,500 a picture. Automatic compaction is now at most once every 10 steps, and not again in that reply after a summary that left the chat as near the limit (unit test: a provider counting 10 times what it was sent gave 9 summaries in 40 steps, now at most 4).

| Back to back, realistic token counts | 2.12.1 | 2.12.2 |
| --- | --- | --- |
| Time per step, 150 steps (3 runs) | 219-228 ms | 173-174 ms |
| Time per step, 500 steps | 216 ms | 166 ms |
| Request recorded to first token, per step | 56-58 ms | 23-24 ms |
| Automatic compactions, 150 / 500 steps | 4 / 14 | 4 / 14 |
| Worker heap peak, 150 steps | 5.9-6.0 MB | 6.3-7.3 MB |
| Worker wake-up (median of 12) | 31.7-34.8 ms | 28.8-30.4 ms |


### Pictures and large events in small rows (2.15.1)

Chromium's Blob storage jammed in 5 of 85 launches of Playwright's Chromium on 22 December 2026 (after opening Settings), then in none of about 440 later the same day; the trigger is still unknown. Reading a Blob hung in all five, for about 20 seconds or for the whole 50 seconds watched. In three of them `createImageBitmap(blob)` and reading a canvas's `convertToBlob` were checked in the worker, and hung too. In two, IndexedDB writes of 70 KB and more hung while 60 KB ones went through, whether or not they held a Blob: Chrome wraps a value over 64 KB in one.

Since the jam could not be brought back, the fix was checked with those hangs imitated in the worker, on otherwise unchanged builds: a nine-request task with screenshots, given 40 seconds.

| Imitated | 2.15.0 | 2.15.1 |
| --- | --- | --- |
| Blob reads, a tab large enough to need scaling | stuck on the first step | done in 7.4 s, full-size pictures |
| Writes over 64 KB, screenshots only | stuck on the first screenshot | done in 3.1 s |
| Writes over 64 KB, a 120 KB text attachment | stuck before the first request | done in 3.0 s |

`tests/perf/long-run.perf.ts` at 150% scaling, builds taking turns: 150 steps took 317-372 ms a step on 2.15.0 and 321-339 ms on 2.15.1 (3 runs each), worker heap peak 7.6-9.2 and 7.7-9.3 MB, storage 26.8 and 25.2 MB. One 500-step run each: 318 and 337 ms, 8.9 and 9.2 MB, 82.0 and 82.4 MB. `tests/perf/upgrade.perf.ts` from 2.10.0 passed.

### Speed (2.16.4)

**One action**, through the real MCP server and extension, in a background tab of Playwright's Chromium at 150% scaling (`tests/perf/actions.perf.ts`, median of 8):

| | 2.15.1 | 2.16.4 |
| --- | --- | --- |
| Click | 3,021 ms | 218 ms |
| Click that opens a page | 677 ms | 160 ms |
| Open, read, fill in, press, read again | 3,713 ms | 513 ms |
| Open a page with one picture that takes 6 s | 6,254 ms | 574 ms |
| Click while another tab loads that page | 8,390 ms | 245 ms |
| Read a page of 12,000 elements | 113 ms | 23 ms |
| Open an app whose content comes after 0.7 s | 437 ms, content missed 8 times in 8 | 864 ms, content there 8 times in 8 |
| Click whose answer comes after 350 ms | 254 ms, answer missed 8 times in 8 | 470 ms, answer there 8 times in 8 |

Filling in a field takes about 60 ms longer than before, for the look at which controls it woke up.

**Chrome itself.** Playwright's Chromium draws hidden tabs more willingly than everyday Chrome, so the causes were measured in Chrome 159 with a throwaway profile, a background tab and plain DevTools commands: the acknowledgement of a pointer move took 0.6 to 0.7 s, two animation frames 1.2 to 1.7 s, a wheel event 0.8 to 1.8 s, and a screenshot 3 to 4 s or no answer at all. With a screencast on, a frame came within 10 ms and a wheel event took about 6. The first frame of a new screencast showed the page as it was before its last change 7 times in 8; the rule Rove uses (three frames drawn, then the second picture stamped later) was right 180 times in 180, typically after 60 to 90 ms and at most 0.8 s. `tests/extension/speed.spec.ts` repeats the check through Rove.

**Whole tasks.** The 45 benchmark tasks with a scripted model that follows the same route on both versions, two rounds each: all passed on both; 246 model requests instead of 291, 8% fewer input tokens. With a real model (deepseek-v4.1-flash:free, through the author's own Chrome, one run per task, ten tasks that do not vary for other reasons): 65 requests and 298,000 input tokens on 2.15.1, 46 and 196,000 on an early build of 2.16. A later build took 53 requests, most of the difference in one task, so read these as a direction, not a score.

**The panel**, on a GitHub-hosted runner with the processor slowed down four times, 2.15.0 and this version in the same job, on a chat of 40 turns, 2,000 events and 150 screenshots (`tests/perf/panel.perf.ts`; `compare-panel.mjs` puts two runs side by side):

| | 2.15.0 | Now |
| --- | --- | --- |
| Type while a task writes: key to screen | 350 ms | 20 ms |
| Switch to the long chat: newest answer shown | 906 ms | 128 ms |
| Open the panel on the long chat | 1,414 ms | 470 ms |
| Open Settings | 252 ms | 43 ms |
| Open the trace of 2,000 events | 601 ms | 33 ms |
| Main-thread work per second of writing | 991 ms | 74 ms |

Scrolling did not get faster. On the author's laptop, with the same slowdown and 3 rounds, switching to the long chat went from 1,980 to 285 ms, opening the panel on it from 2,666 to 1,081, and Settings from 636 to 179. A key press while a task writes took 40 ms there; 2.15.1 did not finish that test in four minutes.

`tests/perf/panel-screens.perf.ts` takes 80 screens in light and dark, narrow and wide. All 320 were the same to the pixel before and after the panel change alone. Between 2.15.1 and 2.16.4 the differences are the `browser_logs` switch, the tool count, the version, the release notes, the context ring (a few pixels, as the tool list grew), and a chat that ends in errors, which now scrolls the last 5 pixels to its end.

**Beside other MCP servers** (`tests/perf/compare.mjs`, median of 8, two runs, all in headless Chromium on one laptop, each with its documented defaults):

| | Rove 2.16.4 | Playwright MCP 0.0.88 | Chrome DevTools MCP 1.17.0 |
| --- | --- | --- | --- |
| Fill in and send a form | 519 ms, 4 calls | 685-698 ms, 5 calls | 760-768 ms, 4 calls |
| Click that opens a page | 157 ms | 597-610 ms | 177-179 ms |
| Page with a slow picture | 563 ms | 5,075 ms | 6,146 ms |
| Read a page of 12,000 elements | 8,229 characters | 187,630 | 183,118 |
| Open a small page | 167-172 ms | 59-67 ms | 146 ms |
| Screenshot | 220 ms | 50-53 ms | 37 ms |

Rove works in a background tab of a browser with other tabs, the others in the only tab of their own browser, which is where the last two rows come from. The other two return the whole page where Rove returns the first 60 controls and 6,000 characters, with a way to ask for more.

## Chrome Web Store build (2.13.0)

`npm run package:store` was unzipped into an empty folder and loaded in Playwright's Chromium with no other extension:

- `manifest.json` is at the root of the zip, with no `key` and version 2.13.0; 17 files, 470 KB, no `.map` files.
- The ID Chromium gave it differs from the unpacked ID, as a store install's will.
- `runtime.js` contains neither the `browser_evaluate` description nor the `browser_cdp` checks, and the MCP tool list (22 tools) has neither tool. `npm run package:store` refuses to zip a build that still has them.
- Settings > Connected apps shows `-e ROVE_EXTENSION_ID=<that ID>` in the command, and `rove-mcp.mjs` started with that variable connected within the 30-second check.
- `tests/extension/settings-extras.spec.ts` checks Save the script: the copy matches the packaged script and its path goes into the command. Playwright and Chrome's own download setting both ignore the `Rove/mcp/` folder Rove asks for, which is why the field also takes the file's own path.

## Console and network (browser_logs)

`tests/perf/logs.perf.ts` loads one busy page through a connected app: 2,000 console messages with an object each, 400 requests and 50 uncaught errors within a second. Main at 2.15.0 (`EXT=`) and this build with the tool off and on took turns on one GitHub runner, three runs each of 10 loads; the ranges are the medians of the runs.

| Median per load | Main | Tool off | Tool on |
| --- | --- | --- | --- |
| Page's own time to finish | 733-743 ms | 746-762 ms | 839-897 ms |
| `browser_navigate` | 699-712 ms | 692-712 ms | 947-1,002 ms |
| Worker busy | 3.3-6.6 ms | 3.5-6.2 ms | 81-90 ms |
| Commands sent to Chrome, attaching included | 9 | 9 | 12 |
| Events from Chrome | 2,064 (1.3 MB) | 2,064 (1.3 MB) | 4,499-4,508 (2.8 MB) |
| Worker heap after a collection | 1.84 MB | 1.89 MB | 2.31 MB, buffer full |
| Worker wake-up (median of 15) | 32.3-33.3 ms | 33.6-33.9 ms | 34.1-34.4 ms |

- Off, Chrome gets the same commands and sends the same events as before the tool existed; a unit test compares the command list exactly. An event returns after one lookup in an empty `Map`, about 20 ns (Node 22). The page's own time was up to 29 ms higher than main's in this measurement and up to 16 ms lower in the one before it, so read that row as noise.
- Off is not free of size: `runtime.js` grew from 258 KB to 282 KB (85 to 95 KB gzipped), the worker's heap by 0.05 MB and its wake-up by about 1 ms.
- On, the added events are Chrome's own network events. The buffer held its limit of 300 messages and 300 requests, and the 1,852 older ones were dropped. Filled with messages and addresses of 100,000 characters each, it takes about 2 MB (Node 22), because each is cut to 2,000 or 4,000 characters when it is kept.
- Reading takes 5-8 ms end to end for 50 of the 600 entries (3,900 characters) and for 200 of them (15,000 characters). The worst case, 600 entries at full length, took about 65 ms to redact and print (Node 22).
- Offering the tool adds 908 characters to a model request, only while it is on.
