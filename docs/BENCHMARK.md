# Rove's local benchmark

`tests/bench/` is a small, repeatable task suite that runs through the real unpacked extension. Each task is a tiny local site that reproduces one common way browser agents fail:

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

A task passes only when the site's own server recorded the right thing (a form post with the right values, a page that was or was not visited) and, where it asks a question, the final answer contains the right fact. The agent's claim of success counts for nothing.

## Run it with your model

```bash
npm run build
ROVE_BENCH_BASE_URL=https://api.openai.com/v1 ROVE_BENCH_MODEL=gpt-5.2 ROVE_BENCH_API_KEY=sk-... npm run bench
```

Any OpenAI-compatible endpoint works, including a local llama.cpp or LM Studio server (`ROVE_BENCH_BASE_URL=http://127.0.0.1:8080/v1`, no key). `ROVE_BENCH_TASKS=cookie-wall,slow-search` runs a subset. The run prints a table and writes `test-results/bench/<model>-<date>.json` with each task's result, steps, model requests, time, tokens and final answer. Settings are Rove's defaults (approval mode Auto, 40 steps, answer check on).

## Without a model: the oracle route

Without `ROVE_BENCH_BASE_URL`, a scripted model follows each task's ideal route (`oracle` in `tasks.ts`), one tool call per request. The GitHub Check runs this on every push, and it must score 10/10. That proves each task can be solved with Rove's tools and that each check judges correctly. It does not measure a model.

## Scores

| Date | Rove | Model | Score | Notes |
|---|---|---|---|---|
| 2026-12-20 | 2.14.0 | oracle route | 10/10 | Harness self-check on GitHub Actions, not a model score |

No real-model score is recorded yet: the environment that built this suite had no model endpoint or key. Add a row when you run it, with the model, its endpoint and the date. The tasks are small and local on purpose, so a score here is not comparable with WebVoyager or Online-Mind2Web numbers. A public Online-Mind2Web subset would be the next step for that kind of comparison.
