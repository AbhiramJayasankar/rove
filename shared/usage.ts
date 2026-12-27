import type { ModelInfo, RunEvent } from "./types";
const number = (value: unknown): number | undefined =>
  value !== null &&
  value !== undefined &&
  value !== "" &&
  Number.isFinite(Number(value)) &&
  Number(value) >= 0
    ? Number(value)
    : undefined;
function requestCost(usage: any, model?: ModelInfo | null): number | undefined {
  const reported = number(usage?.cost);
  if (reported != null) return reported;
  if (model?.free) return 0;
  const pricing = model?.pricing;
  if (!pricing) return;
  const input = number(usage?.prompt_tokens ?? usage?.input_tokens),
    output = number(usage?.completion_tokens ?? usage?.output_tokens);
  if (input == null || output == null) return;
  const prompt =
    number(pricing.prompt) ??
    (number(pricing.input_usd_per_1m) != null
      ? Number(pricing.input_usd_per_1m) / 1_000_000
      : undefined);
  const completion =
    number(pricing.completion) ??
    (number(pricing.output_usd_per_1m) != null
      ? Number(pricing.output_usd_per_1m) / 1_000_000
      : undefined);
  if (prompt == null || completion == null) return;
  const cached = Math.min(
    input,
    number(
      usage.prompt_tokens_details?.cached_tokens ??
        usage.input_tokens_details?.cached_tokens,
    ) || 0,
  );
  const cacheRate =
    number(pricing.input_cache_read) ??
    number(pricing.cached_prompt) ??
    (number(pricing.cached_input_usd_per_1m) != null
      ? Number(pricing.cached_input_usd_per_1m) / 1_000_000
      : prompt);
  const writes = Math.min(
    input - cached,
    number(usage.prompt_tokens_details?.cache_write_tokens) || 0,
  );
  const writeRate = number(pricing.input_cache_write) ?? prompt;
  return (
    (input - cached - writes) * prompt +
    cached * cacheRate +
    writes * writeRate +
    output * completion
  );
}
export function chatUsage(events: RunEvent[], fallback?: ModelInfo | null, baseline?: number) {
  let model = fallback,
    input = 0,
    output = 0,
    cached = 0,
    cacheInput = 0,
    reasoning = 0,
    cost = 0,
    responses = 0,
    extraCalls = 0,
    inputReports = 0,
    outputReports = 0,
    costReports = 0;
  for (const event of events) {
    if (event.type === "model_metadata") model = event.data.model || null;
    // A compaction's summary and the answer check are model calls too. A check that failed to run has
    // no response to count, like a failed model request.
    if (event.type === "answer_check" ? event.data.verdict === "error" : !["model_response", "context_compacted", "summary_unused"].includes(event.type)) continue;
    responses++;
    if (event.type !== "model_response") extraCalls++;
    const usage = event.data.usage;
    const inTokens = number(usage?.prompt_tokens ?? usage?.input_tokens),
      outTokens = number(usage?.completion_tokens ?? usage?.output_tokens);
    if (inTokens != null) {
      input += inTokens;
      inputReports++;
    }
    if (outTokens != null) {
      output += outTokens;
      outputReports++;
    }
    const fromCache = number(
      usage?.prompt_tokens_details?.cached_tokens ??
        usage?.input_tokens_details?.cached_tokens,
    );
    cached += fromCache || 0;
    // Only requests that say how much came from the cache count toward its hit rate.
    if (fromCache != null) cacheInput += inTokens ?? 0;
    reasoning +=
      number(
        usage?.completion_tokens_details?.reasoning_tokens ??
          usage?.output_tokens_details?.reasoning_tokens,
      ) || 0;
    const estimate = requestCost(usage, model);
    if (estimate != null) {
      cost += estimate;
      costReports++;
    }
  }
  const contextEvent = events.findLast((event) => event.type === "context_usage");
  const context = contextEvent?.data;
  const lastResponse = events.findLast(
    (event) => event.type === "model_response" && number(event.data.usage?.prompt_tokens ?? event.data.usage?.input_tokens) != null,
  );
  // What the chat holds now. After a response, the provider's own count of that request plus the
  // answer it produced (which the next request carries). Before a response, Rove's calibrated
  // estimate of the request it is sending. A new chat already holds its system message and tools.
  const reported =
    lastResponse && (!contextEvent || lastResponse.id > contextEvent.id)
      ? number(lastResponse.data.usage?.prompt_tokens ?? lastResponse.data.usage?.input_tokens)! +
        (number(lastResponse.data.usage?.completion_tokens ?? lastResponse.data.usage?.output_tokens) ?? 0)
      : undefined;
  // Right after a compaction, the size of what is left: nothing has been sent since.
  const compaction = events.findLast((event) => event.type === "context_compacted");
  const compacted =
    compaction && compaction.id > Math.max(contextEvent?.id ?? 0, lastResponse?.id ?? 0)
      ? number(compaction.data.tokensAfter)
      : undefined;
  const used = compacted ?? reported ?? number(context?.estimatedTokens) ?? (events.length ? 0 : number(baseline) ?? 0);
  // Count compaction and answer-check calls alongside model_request events so a failed request cannot hide behind them.
  const requests = Math.max(
    responses,
    events.filter((event) => event.type === "model_request").length + extraCalls,
  );
  return {
    input,
    output,
    cached,
    /** Share of the input that the service read from its cache, 0 to 1. Undefined when it does not say. */
    cacheHitRate: cacheInput > 0 ? Math.min(1, cached / cacheInput) : undefined,
    reasoning,
    cost: costReports === requests ? cost : undefined,
    requests,
    responses,
    inputReports,
    outputReports,
    current: used,
    estimated: compacted != null || reported == null,
    contextWindow:
      number(context?.contextWindow) ??
      model?.contextWindow ??
      fallback?.contextWindow ??
      32768,
    inputBudget: number(context?.inputBudget),
    outputBudget: number(context?.reservedOutputTokens),
  };
}
