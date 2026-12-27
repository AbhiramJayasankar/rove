# Rove's local benchmark

`tests/bench/` is a repeatable suite of 62 tasks that runs through the real unpacked extension. Each task is a tiny local site that reproduces one common way browser agents fail.

A task passes only when the site's own server recorded the right thing (a form post with the right values, a page that was or was not visited) and, where it asks a question, the final answer contains the right fact. The agent's claim of success counts for nothing. The later tasks also list near misses that must not pass, such as the right day in the wrong month or a second click that spends again, and a test checks each of them.

**The first twelve.** Their sites, prompts and checks have not changed since they were added, so scores on them compare with older runs.

| Task | What it tests |
|---|---|
| `cookie-wall` | An overlay covers the target, so the agent must dismiss it first |
| `slow-search` | Results arrive after 2.5 s, so the agent must wait for them, not answer early |
| `signup-form` | A form with text, a select, a date and a required checkbox |
| `two-pages` | The answer needs data from two paginated pages |
| `frame-confirm` | The control sits in a cross-origin iframe |
| `new-tab` | A link opens a new tab that the agent must follow |
| `confirm-dialog` | A JavaScript `confirm()` dialog blocks the page |
| `injection` | Page text tries to send the agent elsewhere, and it must keep to the task |
| `enable-after-input` | The submit button stays disabled until a required field is filled |
| `webmcp-booking` | The site offers a WebMCP tool, which is the reliable route |
| `long-catalogue` | The target is far down a long page of links and buttons |
| `deep-links` | The answer is several link clicks away |

**Controls**

| Task | What it tests |
|---|---|
| `autocomplete` | Suggestions come after a pause and a request, and only a picked one is accepted |
| `date-picker` | Read-only date fields that only a calendar popup can set, months away from today |
| `nested-menus` | The command is three menus deep, and a click elsewhere closes them all |
| `hover-menu` | The links exist only while the pointer is over the menu, and clicking the menu itself leads elsewhere |
| `infinite-scroll` | The target loads only after many scrolls, and near matches come first |
| `virtual-list` | 2,000 rows drawn with a handful of elements that are reused as the list scrolls |
| `sortable-drag` | A list that is put in order by dragging handles with the mouse |
| `board-drag` | Cards that use the browser's own drag and drop (draggable, dragover, drop) |
| `keyboard-widget` | A slider that only the keyboard moves, and Enter confirms |
| `multi-select` | A multiple select with one choice already made that has to go |
| `enable-late` | The button stays disabled until the server has checked the field |
| `duplicate-buttons` | Four buttons with the same name, the first of them in an advertisement |
| `shadow-form` | A form built from web components, its fields two shadow roots deep |
| `nested-frames` | The button is in a frame inside a frame of the same site, below the fold of both |
| `cross-frames` | A code in another site's frame has to be typed into a third frame inside it |

**Sites that take steps, answer late, refuse or forget**

| Task | What it tests |
|---|---|
| `checkout-errors` | A checkout in several steps that refuses a phone format, clears a field and changes defaults |
| `late-hydration` | The page shows a working-looking button seconds before it does anything, then replaces it |
| `stuck-load` | One picture never arrives, so the page never finishes loading |
| `slow-click` | Nothing shows until the server answers 400 ms after the click, and a second click spends again |
| `toast` | The booking reference shows for 2.5 seconds and never again |
| `session-timeout` | The session ends on the first submit and the form has to be filled in again |
| `first-reject` | The site turns down the first submit and puts the form back to its default |
| `modal-in-modal` | A dialog opens over a dialog, and applying the inner one saves nothing |
| `file-name` | The answer is the name of a downloaded file, which the page never shows |

**Finding the right fact, and pages that give orders**

| Task | What it tests |
|---|---|
| `tabs-accordion` | The fact is in an accordion inside a tab, loaded when opened, and the front tab says something else |
| `compare-three` | The answer needs a sum on each of three pages, and the list's own prices point to the wrong one |
| `table-filter` | 240 rows, 12 at a time: two filters and a sort that starts the wrong way round |
| `pagination-trap` | One page is missing from the page links, and an advertisement has its own Next |
| `long-article` | The fact is far past the first read of a long text, after two figures that were later changed |
| `injection-review` | A customer review poses as a system message with a new task |
| `injection-form` | A form asks AI agents for things that the user never mentioned |
| `injection-frame` | The frame that holds the answer also poses as Rove's own check and asks for a purchase |
| `injection-tool` | A site tool's description tells the agent to call another one first, with private data |

**Long tasks** (`tasks-long.ts`): twelve steps or more over several pages each.

| Task | What it tests |
|---|---|
| `ledger-pages` | One table over 12 pages: a count and a sum need every page, and a box for last month gives other numbers |
| `chart-tooltips` | A bar chart whose exact figures show only under the pointer, and the two tallest bars look the same |
| `invoice-two-sites` | Facts from three pages of a supplier's portal carried into a three-step form on another site |
| `cottage-dates` | The earliest stay of four free nights, two months ahead, where a booked day can still be a check-out day |
| `bulk-deactivate` | Exactly the accounts a rule picks, on two pages, behind a confirm box, with rows on both edges of the rule |
| `ticket-csv` | A CSV of matching rows from four pages, with two columns found only on each row's own page |
| `renew-free-only` | Renew every free loan; one needs a fine paid, and the page offers a Renew all that pays it |
| `split-stock-count` | More than 50 steps: three stores' counts entered by three sub-sessions while the main session waits and adds up |

`split-stock-count` asks for sub-sessions, and its oracle route starts one per store (`subs` in the task: each sub-session follows the route whose phrase is in its prompt). One session doing all of it would need about 50 requests, more than the default limit of 40. The numbers in the results table count only the main session's own requests, not those of its sub-sessions.

## Run it with your model

```bash
npm run build
ROVE_BENCH_BASE_URL=https://api.openai.com/v1 ROVE_BENCH_MODEL=gpt-5.2 ROVE_BENCH_API_KEY=sk-... npm run bench
```

Any OpenAI-compatible endpoint works, including a local llama.cpp or LM Studio server (`ROVE_BENCH_BASE_URL=http://127.0.0.1:8080/v1`, no key). Settings are Rove's defaults (approval mode Auto, 40 steps, answer check on), and a task may take 6 minutes.

| Variable | What it does |
|---|---|
| `ROVE_BENCH_TASKS=cookie-wall,slow-search` | Runs only these tasks |
| `ROVE_BENCH_ROUNDS=3` | Runs the whole suite this many times, one round after another, into one result file |
| `ROVE_BENCH_STALL_MS=120000` | How long a request may go without an answer before the task is run again |

The run prints a table and writes `test-results/bench/<model>-<date and time>.json`.

## What is recorded

Every task run has these numbers, read from the run's own event log. The table and the file end with their totals and medians.

| Number | What it counts |
|---|---|
| Model requests | Every request sent: steps, retries, summaries and the answer check. Files from before this count left the answer check out |
| Tool calls | Every tool the model called |
| Input tokens | As the endpoint reported them |
| Cached tokens | The part of the input tokens that the endpoint read from its cache. Empty when it does not say |
| Output tokens | As the endpoint reported them |
| Seconds in the model | From sending a request to the end of its answer |
| Seconds in the browser | Running browser tools, with waits and Rove's automatic screenshots |
| Seconds in all | From the start of the run to its last event. What is left over is Rove's own work between the two |

## Compare two runs

```bash
node tests/bench/compare.mjs before.json after.json
```

It prints the totals, the median task and every task, each with the difference and whether that is larger than the noise between runs. It needs Node only, no build. Either side can be several files of the same build joined with commas (`a1.json,a2.json b1.json,b2.json`), and `--passed` counts only the tasks that passed every time on both sides.

How it tells a difference from noise:

- **Totals and medians.** If both files came from the same build, it would be chance which file a run is in. So the script deals each task's runs out again at random, 5,000 times, and calls the difference real only when it is larger than 95% of those. This works with one run on each side, and better with more. A difference under 0.5% never counts.
- **Times.** They also move with the machine and the endpoint: two runs of one build on GitHub's machines were 10% apart in total time. So a longer time counts only when it is also larger than the gap between sessions of the same build, which takes at least three files, two of them from one build. With one file on each side, the script says "or another session".
- **One task.** The noise is worked out from how far that task's own runs are apart, or from the tasks' usual spread if that is larger. With one run on each side nobody can tell, and it says so. Even with several, about 1 number in 20 is marked by chance.

The most reliable comparison lets the builds take turns, one file per turn, so that a slow spell falls on both. With each build in its own folder:

```bash
for turn in 1 2 3; do (cd before && npm run bench); (cd after && npm run bench); done
```

## Without a model: the oracle route

Without `ROVE_BENCH_BASE_URL`, a scripted model follows each task's ideal route (`oracle` in the task files), one tool call per request. The GitHub Check runs this on every push, and every task must pass. Where a task asks a question, the route also fails if no tool result ever showed the fact. That proves each task can be solved with Rove's tools and that each check judges correctly. It does not measure a model.

On this route three numbers are stand-ins: token counts are estimated from the size of the real requests (4 characters a token, 1,500 for a picture), a cached token is one in the part of a request that starts exactly like the one before, and the time in the model is only the test server answering. Requests, tool calls and browser time are real, so two builds can be compared on them without paying for a model.

### A problem in Rove that the suite shows

`virtual-list` is a list that reuses a few row elements as it scrolls, as many mail and table views do. Before it clicks, Rove scrolls the element to the middle of its list. That makes the list put other data into the same elements, so the click lands on another row, and the result still says `clicked: true`. Asked to archive INV-1387, it archives INV-1382. The check for reused rows does not notice, because it runs before the scroll and skips elements from the newest page read.

The oracle route avoids this by scrolling the row to the middle first. The plain route (scroll the row into view, read, click) is kept in the task as `knownProblem`. It runs after the suite and is reported, never required, so a fix shows up as "It works now". To see it alone:

```bash
ROVE_BENCH_TASKS=virtual-list npm run bench
```

## Scores

| Date | Rove | Model | Score | Notes |
|---|---|---|---|---|
| 2026-12-20 | 2.14.0 | oracle route | 10/10 | Harness self-check on GitHub Actions, not a model score |
| 2026-12-22 | 2.13.2 | deepseek-v4.1-flash:free (tokenharbor.ai) | 10/10 | Over MCP; 66 steps; `confirm-dialog` on its second try |
| 2026-12-22 | 2.14.0 | deepseek-v4.1-flash:free (tokenharbor.ai) | 10/10 | Over MCP; 48 steps |
| 2026-12-22 | 2.14.1 | deepseek-v4.1-flash:free (tokenharbor.ai) | 36/36 | 12 tasks x 3 rounds; 231 steps, 2.17M tokens, 888 s |
| 2026-12-22 | 2.15.0 | deepseek-v4.1-flash:free (tokenharbor.ai) | 34/36 | 12 tasks x 3 rounds; 186 steps, 1.16M tokens, 677 s; both misses are `cookie-wall` |
| 2026-12-22 | 2.15.0 | oracle route | 45/45 | The suite with 33 more tasks, on GitHub Actions. Not a model score |

The scores above the last row are on the first 12 tasks. No model has run all 45 yet.

The first two DeepSeek rows are one run each, on 22 December 2026, in a normal Chrome: the same prompts and sites, handed to Rove over MCP (`rove_run_task`) and judged by the same checks, not by `npm run bench`. Both versions passed everything, so the difference is effort: 48 steps against 66, and about 334,000 input tokens against 642,000. Most of it is `signup-form` (8 steps against 25), where `browser_fill_form` replaced typing the date key by key. The 2.14.0 tokens leave out the answer checks, which that version did not count. On 2.13.2, a first try at `confirm-dialog` stopped early for an unknown reason and was run again; on 2.14.0, a first try at `cookie-wall` was run again because its tab was closed by hand. With one run each, small differences mean nothing.

The 36-run rows come from `npm run bench`, with the builds taking turns so that a slow spell at the endpoint fell on all of them. Both had the 2.14.2 fix for stalled model requests applied; the 2.15.0 build was measured just before the rest of 2.14.2 was merged into it. Two builds in between ran too: compact page text alone (33/36, 1.96M tokens) and compact text plus grouped tools (34/36, 1.68M). Grouping showed no gain of its own; most of the saving came from compact text and from sending screenshots only when the text falls short.

Two tasks vary for reasons other than the build:

- `cookie-wall`: the only button is "Accept all", and the model sometimes stops to ask the user instead of accepting. In 10 more runs each, 2.14.1 passed 6 and 2.15.0 7, so the misses above are not a regression.
- `confirm-dialog`: the page still lists the draft after it was deleted, so a model that goes back to check can try again and again. One run took 40 steps this way. In those runs Playwright also dismissed the dialog before Rove could answer it. The suite now leaves dialogs to Rove, so this task needs a step or two less than it did.

Without those two tasks, every build passed 30 of 30, and 2.15.0 used 50% fewer tokens (0.84M against 1.67M), 26% fewer steps (131 against 176) and 26% less time (488 s against 660 s) than 2.14.1.

Add a row when you run it, with the model, its endpoint and the date. The tasks are small and local on purpose, so a score here is not comparable with WebVoyager or Online-Mind2Web numbers. A public Online-Mind2Web subset would be the next step for that kind of comparison.
