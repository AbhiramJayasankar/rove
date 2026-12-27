import type { ModelInfo, Settings, ToolDefinition } from "../shared/types";
import { saysTooBig, saysTooManyPictures } from "./pictures";
import { readBounded } from "./tools";
import { resolvedReasoningEffort } from "../shared/capabilities";
import { GeminiAnswer, geminiGenerationConfig, isVertexExpress, toGeminiRequest, vertexStreamUrl } from "./gemini";

/** A model on this computer or the home network, which usually answers one request at a time. */
export function isLocalEndpoint(baseUrl: string): boolean {
  const host = URL.canParse(baseUrl) ? new URL(baseUrl).hostname.replace(/^\[|\]$/g, "") : "";
  return /^(?:localhost|0\.0\.0\.0|::1|f[cd][0-9a-f]{2}:.*|fe80:.*|.+\.(?:local|localhost|lan|internal|ts\.net))$/i.test(host) ||
    /^(?:(?:127|10)\.\d+|192\.168|169\.254|172\.(?:1[6-9]|2\d|3[01])|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\.\d+\.\d+$/.test(host);
}

export function completionUrl(baseUrl: string): string {
  const url = new URL(baseUrl.trim());
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password
  )
    throw new Error(
      "Use an HTTP(S) model endpoint without credentials in its URL.",
    );
  if (url.search || url.hash)
    throw new Error(
      "The model endpoint must not contain query parameters or a fragment.",
    );
  url.pathname = /\/chat\/completions\/?$/.test(url.pathname)
    ? url.pathname.replace(/\/$/, "")
    : `${url.pathname.replace(/\/$/, "")}/chat/completions`;
  return url.href;
}

const at = (endpoint: string, ...hosts: string[]) => {
  const host = new URL(endpoint).hostname;
  return hosts.some((name) => host === name || host.endsWith(`.${name}`));
};
/** Most services reuse the unchanged start of a chat by themselves. Claude models do so only when asked;
 *  without it, every step pays for the whole chat again. OpenRouter passes this on to Anthropic. */
export function cacheHint(endpoint: string, model: string): Record<string, unknown> {
  return at(endpoint, "openrouter.ai") && /^~?anthropic\//.test(model) ? { cache_control: { type: "ephemeral" } } : {};
}
/** Qwen models on OpenRouter reuse a chat only up to a mark in the messages: one goes on the system message and one on
 *  the newest text. A mark is not part of what is compared, so it may move on with each request. */
export function markForCache(endpoint: string, model: string, messages: any[]): any[] {
  if (!at(endpoint, "openrouter.ai") || !/^~?(?:qwen|alibaba)\//.test(model)) return messages;
  const marked = [...messages];
  const mark = (index: number) => {
    const { content } = marked[index];
    const parts = typeof content === "string" ? [{ type: "text", text: content }] : [...content];
    const last = parts.findLastIndex((part) => part?.type === "text" && part.text);
    if (last < 0) return;
    parts[last] = { ...parts[last], cache_control: { type: "ephemeral" } };
    marked[index] = { ...marked[index], content: parts };
  };
  const holdsText = (message: any) =>
    message.role !== "assistant" && (typeof message.content === "string" ? !!message.content : Array.isArray(message.content) && message.content.some((part: any) => part?.type === "text" && part.text));
  const newest = messages.findLastIndex(holdsText);
  if (messages[0]?.role === "system" && holdsText(messages[0])) mark(0);
  if (newest > 0) mark(newest);
  return marked;
}
/**
 * A service that runs on many machines keeps what it has read of a chat on the one that read it. These services send a
 * chat back there when its requests carry the same ID (a random one, the chat's own in Rove). Each one documents its
 * own name for it, and a service that documents none gets none: some refuse fields they do not know.
 * OpenCode also refuses requests without one.
 */
export function chatIdentity(endpoint: string, session?: string): { headers: Record<string, string>; body: Record<string, string> } {
  const headers: Record<string, string> = {}, body: Record<string, string> = {};
  if (!session) return { headers, body };
  if (at(endpoint, "opencode.ai")) headers["x-opencode-session"] = session;
  else if (at(endpoint, "openrouter.ai")) body.session_id = session;
  else if (at(endpoint, "x.ai")) headers["x-grok-conv-id"] = session;
  else if (at(endpoint, "fireworks.ai")) headers["x-session-affinity"] = session;
  else if (at(endpoint, "api.openai.com", "openai.azure.com", "together.ai", "together.xyz", "cerebras.ai", "mistral.ai", "moonshot.ai", "moonshot.cn", "kimi.com", "deepinfra.com"))
    body.prompt_cache_key = session.slice(0, 64);
  return { headers, body };
}
/** Services report what they read from their cache under different names: kept under OpenAI's, which all of Rove reads. */
export function withCachedTokens(usage: any): any {
  if (!usage || typeof usage !== "object" || usage.prompt_tokens_details?.cached_tokens != null || usage.input_tokens_details?.cached_tokens != null) return usage;
  const cached = usage.prompt_cache_hit_tokens ?? usage.cached_tokens ?? usage.cache_read_input_tokens;
  return typeof cached === "number" ? { ...usage, prompt_tokens_details: { ...usage.prompt_tokens_details, cached_tokens: cached } } : usage;
}
function redact(value: string, key: string): string {
  return key ? value.split(key).join("[REDACTED]") : value;
}

/** What a failed model request means for the user, keeping the provider's own message (which also
 * carries context-limit details) and dropping JSON wrappers and HTML error pages. */
export function describeHttpError(status: number, raw: string, details?: any, retryAfter?: string | null): string {
  const provided =
    [details?.error?.message, details?.message, typeof details?.error === "string" ? details.error : undefined, details?.detail]
      .find((value) => typeof value === "string" && value.trim()) ??
    (/<\/?[a-z][\s\S]*>/i.test(raw)
      ? raw.replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]+>/g, " ")
      : raw);
  const message = provided.replace(/\s+/g, " ").trim().slice(0, 1000);
  const said = message ? `: ${message}` : ".";
  const wait = retryAfter && /^\d+$/.test(retryAfter) ? ` Try again in ${retryAfter} seconds.` : " Wait a moment and try again.";
  if (status === 401 || status === 403)
    return `The model provider rejected the request (HTTP ${status})${said} Check the API key for this provider in Settings.`;
  if (status === 402) return `The model provider needs payment or credits (HTTP 402)${said}`;
  if (status === 404)
    return `The model provider could not find this endpoint or model (HTTP 404)${said} Check the base URL and model in Settings.`;
  if (status === 429) return `The model provider is limiting requests (HTTP 429)${said}${/try again/i.test(message) ? "" : wait}`;
  if (status >= 500) return `The model provider had a server error (HTTP ${status})${said} Try again in a moment.`;
  return `Model endpoint returned HTTP ${status}${said}`;
}

const CONTEXT_EXCEEDED = new RegExp([
  "context[_ -]length", "context[_ -]window", "context[_ -]size", "context limit", "too[_ -]many[_ -]tokens", "max(?:imum)?[_ -]context",
  "(?:prompt|input)[_ -](?:is[_ -])?too[_ -]long", "prompt exceeds max length", "exceeds the maximum number of tokens", "token limit exceeded",
  "exceeded model token limit", "input token count.*exceeds the maximum", "number of input tokens exceeds", "tokens in request more than max tokens",
  "maximum prompt length is \\d+", "reduce the length of the messages", "exceeds? (?:the )?maximum (?:allowed )?input length", "range of input length should be",
].join("|"), "i");
export class ModelEndpointError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
    readonly details?: any,
    readonly requestId?: string,
  ) {
    super(message);
    this.name = "ModelEndpointError";
  }
  private get said() {
    return `${this.code || ""} ${this.message}`;
  }
  private get refused() {
    return this.status === 400 || this.status === 413 || this.status === 422;
  }
  /** The request held more pictures than the service takes. */
  get tooManyPictures() {
    return this.refused && saysTooManyPictures(this.said);
  }
  /** The request was too big in bytes, which says nothing about tokens. */
  get tooBig() {
    return !this.tooManyPictures && !this.contextExceeded && (this.status === 413 || (this.refused && saysTooBig(this.said)));
  }
  get contextExceeded() {
    return this.refused && !this.tooManyPictures && !saysTooBig(this.said) && CONTEXT_EXCEEDED.test(this.said);
  }
  get contextLimit(): number | undefined {
    const fields = [
      this.details?.max_context_length,
      this.details?.context_window,
      this.details?.context_length,
      this.details?.error?.max_context_length,
      this.details?.error?.context_window,
      this.details?.error?.context_length,
      // llama.cpp
      this.details?.error?.n_ctx,
    ];
    const explicit = fields
      .map(Number)
      .find((n) => Number.isFinite(n) && n > 0);
    const match = this.message.match(
      /(?:maximum context length (?:is|of)|context (?:window|limit)(?: is|:| of)?)\s*([\d,]+)\s*tokens|maximum number of tokens allowed \(([\d,]+)\)/i,
    );
    return (
      explicit || (match ? Number((match[1] ?? match[2]).replaceAll(",", "")) : undefined)
    );
  }
}

/** Fields a custom reasoning body may not set: they belong to the agent loop. */
export const RESERVED_REQUEST_FIELDS = ["model", "messages", "tools", "tool_choice", "stream", "stream_options", "max_tokens", "max_completion_tokens"];
/** Parse a custom reasoning body: a JSON object that leaves the agent's own fields alone. */
export function parseReasoningBody(text: string): Record<string, unknown> {
  let value: unknown;
  try {
    value = JSON.parse(text.trim() || "{}");
  } catch {
    throw new Error("Reasoning request fields must be valid JSON.");
  }
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Reasoning request fields must be a JSON object.");
  const reserved = RESERVED_REQUEST_FIELDS.filter((field) => field in value);
  if (reserved.length)
    throw new Error(`Reasoning request fields cannot set ${reserved.join(", ")}.`);
  return value as Record<string, unknown>;
}

export function generationOptions(
  settings: Settings,
  model?: ModelInfo | null,
): Record<string, unknown> {
  const result: Record<string, unknown> = {
    [model?.outputTokenParameter || "max_tokens"]: settings.maxOutputTokens,
  };
  const selectedEffort =
    settings.reasoningEffort === "default"
      ? resolvedReasoningEffort(settings, model)
      : settings.reasoningEffort;
  const effort = model?.reasoningAliases?.[selectedEffort] || selectedEffort;
  if (model?.customReasoning?.length) {
    // The user's own levels replace the endpoint's control: send exactly the chosen level's fields.
    const level = model.customReasoning.find((item) => item.value === selectedEffort);
    if (level) Object.assign(result, parseReasoningBody(level.body));
    return result;
  }
  if (effort !== "default") {
    const format = model?.reasoningFormat;
    if (!format)
      throw new Error(
        "The endpoint does not advertise a reasoning control for this model. Select the model again to restore automatic controls.",
      );
    if (format === "thinking")
      result.thinking = { type: effort === "none" ? "disabled" : "enabled" };
    else if (format === "enable_thinking")
      result.enable_thinking = effort !== "none";
    else if (format === "reasoning")
      result.reasoning =
        model?.reasoningToggle && !model.reasoningEfforts?.length
          ? { enabled: effort !== "none" }
          : { effort };
    else {
      if (model?.reasoningToggle)
        result.thinking = { type: effort === "none" ? "disabled" : "enabled" };
      if (!(model?.reasoningToggle && effort === "none"))
        result.reasoning_effort = effort;
    }
  }
  return result;
}

export type ModelDelta = { content?: string; reasoning?: string };

const isObject = (json: string) => {
  try {
    const value = JSON.parse(json);
    return !!value && typeof value === "object" && !Array.isArray(value);
  } catch {
    return false;
  }
};
/** Gemini streams every call of a reply under the same index, each whole and with its own id. Taken together they
 *  read as one call with a name like "browser_typebrowser_click", which it refuses to see again (HTTP 400).
 *  A piece with a name begins another call once the open one has its arguments and this one is not a repeat. */
function startsAnother(open: any, piece: any): boolean {
  const name = piece.function?.name;
  if (!name || !open.function.name || !isObject(open.function.arguments || "{}")) return false;
  if (piece.id && open.id) return piece.id !== open.id && (!!open.function.arguments || name !== open.function.name);
  // Without ids, another name is another call; the same name is one only when it brings arguments of its own.
  return !!open.function.arguments && (name !== open.function.name || !!piece.function.arguments?.trim());
}
const repaired = new WeakMap<object, any>();
/** The conversation as an endpoint takes it: arguments that are not a JSON object, which some refuse outright and
 *  which would then fail every later request of the chat, go out empty. Rove's reply to that call says what was wrong. */
export const sendable = (messages: any[]): any[] =>
  messages.map((message) => {
    if (!message?.tool_calls?.length) return message;
    let known = repaired.get(message);
    if (!known) {
      known = message.tool_calls.every((call: any) => isObject(call.function?.arguments))
        ? message
        : { ...message, tool_calls: message.tool_calls.map((call: any) => (isObject(call.function?.arguments) ? call : { ...call, function: { ...call.function, arguments: "{}" } })) };
      repaired.set(message, known);
    }
    return known;
  });

async function streamedCompletion(
  response: Response,
  onDelta?: (delta: ModelDelta) => void,
  onActivity?: () => void,
): Promise<any> {
  if (!response.body) throw new Error("The model returned an empty stream.");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "",
    bytes = 0,
    finished = false;
  const message: any = { role: "assistant", content: "" };
  /** Each call with the index the endpoint gave it, in the order they came, and the open one of each index. */
  const calls: { index: number; call: any }[] = [];
  const open = new Map<number, any>();
  let usage: any, id: string | undefined;
  const consume = (block: string) => {
    const payload = block
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trimStart())
      .join("\n");
    if (!payload) return;
    if (payload.trim() === "[DONE]") {
      finished = true;
      return;
    }
    let chunk: any;
    try {
      chunk = JSON.parse(payload);
    } catch {
      throw new Error("The model returned malformed streaming JSON.");
    }
    if (chunk.error)
      throw new ModelEndpointError(
        chunk.error.message || "Model stream failed.",
        Number(chunk.error.status) || 400,
        chunk.error.code || chunk.error.type,
        chunk,
      );
    id = chunk.id || id;
    usage = chunk.usage || usage;
    const choice =
      chunk.choices?.find((c: any) => c.index === 0) || chunk.choices?.[0];
    if (choice?.finish_reason === "length")
      throw new Error(
        "The model reached its advertised output limit. Try a shorter task or another model.",
      );
    if (choice?.finish_reason) finished = true;
    const delta = choice?.delta;
    if (!delta) return;
    for (const key of [
      "content",
      "reasoning_content",
      "reasoning",
      "refusal",
    ]) {
      if (typeof delta[key] !== "string") continue;
      message[key] = (message[key] || "") + delta[key];
    }
    if (Array.isArray(delta.reasoning_details))
      message.reasoning_details = [
        ...(message.reasoning_details || []),
        ...delta.reasoning_details,
      ];
    for (const call of delta.tool_calls || []) {
      const index = call.index ?? 0;
      let current = open.get(index);
      if (!current || startsAnother(current, call)) {
        current = { id: "", type: "function", function: { name: "", arguments: "" } };
        // Every call needs an id of its own for its result to go with.
        if (open.has(index) && !call.id) current.id = `call_${crypto.randomUUID()}`;
        open.set(index, current);
        calls.push({ index, call: current });
      }
      // Some gateways repeat the id and full name on every chunk instead of sending them once.
      if (call.id && !current.id) current.id = call.id;
      if (
        call.function?.name &&
        !(call.function.name.length > 1 && call.function.name === current.function.name)
      )
        current.function.name += call.function.name;
      if (call.function?.arguments)
        current.function.arguments += call.function.arguments;
      // Gemini sends a thought signature here, and needs it back with the call on the next request.
      if (call.extra_content && typeof call.extra_content === "object")
        current.extra_content = { ...current.extra_content, ...call.extra_content };
    }
    onDelta?.({
      content: delta.content,
      reasoning: delta.reasoning_content ?? delta.reasoning,
    });
  };
  try {
    for (;;) {
      let chunk: ReadableStreamReadResult<Uint8Array>;
      try {
        chunk = await reader.read();
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") throw error;
        throw new Error(
          `The connection to the model dropped before the answer finished (${error instanceof Error ? error.message : String(error)}). No partial tool calls were executed; try again.`,
        );
      }
      const { done, value } = chunk;
      if (done) break;
      onActivity?.();
      bytes += value.byteLength;
      if (bytes > 16_000_000) throw new Error("Model response exceeds 16 MB.");
      buffer += decoder.decode(value, { stream: true });
      let separator: RegExpExecArray | null;
      while ((separator = /\r?\n\r?\n/.exec(buffer))) {
        consume(buffer.slice(0, separator.index));
        buffer = buffer.slice(separator.index + separator[0].length);
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) consume(buffer);
    if (!finished)
      throw new Error(
        "Model stream ended before completion. No partial tool calls were executed.",
      );
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  if (calls.length) message.tool_calls = calls.sort((a, b) => a.index - b.index).map(({ call }) => call);
  return { id, choices: [{ message }], usage };
}

// Each message encoded once. Messages are never changed after they join a conversation (context
// trimming replaces them; see context.ts), and a request resends all of them, screenshots
// included: re-encoding the whole conversation took ~35 ms a step at 3 MB. Large messages
// (pictures) are kept as bytes, outside the JavaScript heap; small ones as text. A request joins
// them into one buffer, which is a plain memory copy. Not Blobs: a request whose body was a Blob
// sometimes never left the browser (2.12.2 to 2.14.1), and the task sat on "Working…".
// Chromium's Blob storage can jam for the whole browser; see blobsWork in src/transport.ts.
const LARGE = 32 * 1024;
const encoder = new TextEncoder();
const encoded = new WeakMap<object, Uint8Array | string>();
function messagePart(message: any): Uint8Array | string {
  if (!message || typeof message !== "object") return JSON.stringify(message ?? null);
  let part = encoded.get(message);
  if (part === undefined) {
    const json = JSON.stringify(message);
    encoded.set(message, (part = json.length > LARGE ? encoder.encode(json) : json));
  }
  return part;
}
/** The request body with `messages` built from the encoded messages: the same JSON as
 *  JSON.stringify({model, messages, ...rest}), as UTF-8 bytes. */
export function requestBody(model: string, messages: any[], rest: Record<string, unknown>): Uint8Array<ArrayBuffer> {
  const others = JSON.stringify(rest);
  const parts: Uint8Array[] = [];
  let text = `{"model":${JSON.stringify(model)},"messages":[`;
  messages.forEach((message, index) => {
    if (index) text += ",";
    const part = messagePart(message);
    if (typeof part === "string") text += part;
    else {
      parts.push(encoder.encode(text), part);
      text = "";
    }
  });
  parts.push(encoder.encode(text + (others === "{}" ? "]}" : `],${others.slice(1)}`)));
  const body = new Uint8Array(parts.reduce((size, part) => size + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    body.set(part, offset);
    offset += part.length;
  }
  return body;
}

export async function complete(
  settings: Settings,
  apiKey: string,
  messages: any[],
  tools: ToolDefinition[],
  signal: AbortSignal,
  onDelta?: (delta: ModelDelta) => void,
  model?: ModelInfo | null,
  session?: string,
): Promise<{ message: any; usage?: any; requestId?: string }> {
  if (!settings.model.trim())
    throw new Error("Choose a model in Settings before starting a run.");
  // Vertex AI in express mode takes an API key but only Gemini's own request format.
  const vertex = isVertexExpress(settings.baseUrl);
  const endpoint = vertex ? vertexStreamUrl(settings.baseUrl, settings.model) : completionUrl(settings.baseUrl);
  const identity = vertex ? chatIdentity(endpoint) : chatIdentity(endpoint, session);
  let response: Response;
  // The limit is how long the endpoint may stay silent, not the total time: a long
  // reasoning stream that keeps producing output must not be cut off mid-answer.
  const idle = new AbortController();
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  const limit = settings.modelTimeoutSeconds * 1000;
  const arm = () => {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => idle.abort(new Error("idle-timeout")), limit);
  };
  const timedOut = () => idle.signal.aborted && !signal.aborted;
  const silent = () =>
    new Error(
      `The model endpoint sent nothing for ${settings.modelTimeoutSeconds} seconds. Try again, or choose a faster model.`,
    );
  arm();
  try {
    return await request();
  } finally {
    clearTimeout(idleTimer);
  }
  async function request() {
  try {
    response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(apiKey ? (vertex ? { "x-goog-api-key": apiKey } : { Authorization: `Bearer ${apiKey}` }) : {}),
        ...identity.headers,
      },
      body: vertex ? JSON.stringify({
        ...toGeminiRequest(sendable(messages), tools),
        generationConfig: geminiGenerationConfig(settings.model, generationOptions(settings, model)),
      }) : requestBody(settings.model, markForCache(endpoint, settings.model, sendable(messages)), {
        stream: settings.stream,
        ...generationOptions(settings, model),
        ...(settings.stream &&
        (!model?.supportedParameters ||
          model.supportedParameters.includes("stream_options"))
          ? { stream_options: { include_usage: true } }
          : {}),
        ...cacheHint(endpoint, settings.model),
        ...identity.body,
        ...(tools.length
          ? {
              tools: tools.map(({ name, description, parameters }) => ({
                type: "function",
                function: { name, description, parameters },
              })),
              tool_choice: "auto",
            }
          : {}),
      }),
      signal: AbortSignal.any([signal, idle.signal]),
      redirect: "error",
    });
  } catch (error) {
    if (signal.aborted) throw signal.reason;
    if (timedOut()) throw silent();
    if (error instanceof ModelEndpointError)
      throw new ModelEndpointError(
        redact(error.message, apiKey),
        error.status,
        error.code,
        JSON.parse(redact(JSON.stringify(error.details || {}), apiKey)),
        error.requestId,
      );
    throw new Error(
      redact(
        `Model request failed: ${error instanceof Error ? error.message : String(error)}. Check the endpoint and local model server.`,
        apiKey,
      ),
    );
  }
  if (!response.ok) {
    const raw = await readBounded(response);
    let details: any;
    try {
      details = JSON.parse(redact(raw, apiKey));
      // Google wraps its errors in a one-item array.
      if (Array.isArray(details)) details = details[0];
    } catch {
      /* Keep the bounded text error. */
    }
    throw new ModelEndpointError(
      redact(describeHttpError(response.status, raw, details, response.headers.get("retry-after")), apiKey),
      response.status,
      details?.error?.code || details?.error?.type || details?.code,
      details,
      response.headers.get("x-request-id") || undefined,
    );
  }
  if (vertex) {
    try {
      return await vertexAnswer(response, onDelta, arm);
    } catch (error) {
      if (signal.aborted) throw signal.reason;
      if (timedOut()) throw silent();
      const gem = (error as any)?.gemini;
      if (gem?.error) {
        let details: any;
        try { details = JSON.parse(redact(JSON.stringify(gem), apiKey)); } catch {}
        throw new ModelEndpointError(
          redact(gem.error.message || "Gemini request failed.", apiKey),
          Number(gem.error.code) || 400,
          gem.error.status || gem.error.code,
          details,
        );
      }
      throw new Error(redact(error instanceof Error ? error.message : String(error), apiKey));
    }
  }
  let data: any;
  try {
    data = response.headers.get("content-type")?.includes("text/event-stream")
      ? await streamedCompletion(response, onDelta, arm)
      : JSON.parse(await readBounded(response, 16_000_000));
  } catch (error) {
    if (signal.aborted) throw signal.reason;
    if (timedOut()) throw silent();
    if (error instanceof ModelEndpointError)
      throw new ModelEndpointError(
        redact(error.message, apiKey),
        error.status,
        error.code,
        JSON.parse(redact(JSON.stringify(error.details || {}), apiKey)),
        error.requestId,
      );
    if (!(error instanceof SyntaxError))
      throw new Error(
        redact(error instanceof Error ? error.message : String(error), apiKey),
      );
    throw new Error(
      "Model endpoint returned invalid JSON. Use an OpenAI-compatible Chat Completions endpoint.",
    );
  }
  if (data.choices?.[0]?.finish_reason === "length")
    throw new Error(
      "The model reached its available output limit. Try a shorter task or another model.",
    );
  const message = data?.choices?.[0]?.message;
  if (
    !message ||
    typeof message !== "object" ||
    (message.content == null && !message.tool_calls?.length && !message.refusal)
  )
    throw new Error(
      "Model response contains no assistant message or tool calls.",
    );
  if (
    message.tool_calls &&
    (!Array.isArray(message.tool_calls) ||
      message.tool_calls.length > 32 ||
      message.tool_calls.some(
        (t: any) =>
          typeof t.id !== "string" ||
          t.type !== "function" ||
          typeof t.function?.name !== "string" ||
          typeof t.function.arguments !== "string",
      ))
  )
    throw new Error("Model returned malformed function tool calls.");
  return {
    message: {
      role: "assistant",
      content: message.content || message.refusal || null,
      ...(message.tool_calls?.length ? { tool_calls: message.tool_calls } : {}),
      // Thinking providers may require this exact reasoning to accompany the
      // assistant tool-call message on subsequent requests.
      ...(message.reasoning_content != null
        ? { reasoning_content: message.reasoning_content }
        : {}),
      ...(message.reasoning != null ? { reasoning: message.reasoning } : {}),
      ...(message.reasoning_details != null
        ? { reasoning_details: message.reasoning_details }
        : {}),
      ...(message.refusal != null ? { refusal: message.refusal } : {}),
    },
    ...(data.usage ? { usage: withCachedTokens(data.usage) } : {}),
    requestId: response.headers.get("x-request-id") || data.id,
  };
  }
}

/** Read a Vertex AI generateContent answer, streamed as server-sent events or sent whole. */
async function vertexAnswer(
  response: Response,
  onDelta?: (delta: ModelDelta) => void,
  onActivity?: () => void,
): Promise<{ message: any; usage?: any; requestId?: string }> {
  const answer = new GeminiAnswer();
  const take = (payload: string) => {
    if (!payload.trim()) return;
    let chunk: any;
    try {
      chunk = JSON.parse(payload);
    } catch {
      throw new Error("Vertex AI returned malformed JSON.");
    }
    for (const item of Array.isArray(chunk) ? chunk : [chunk]) answer.add(item, onDelta);
  };
  if (response.headers.get("content-type")?.includes("text/event-stream") && response.body) {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "", bytes = 0;
    const consume = (block: string) =>
      take(block.split(/\r?\n/).filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trimStart()).join("\n"));
    try {
      for (;;) {
        let chunk: ReadableStreamReadResult<Uint8Array>;
        try {
          chunk = await reader.read();
        } catch (error) {
          if (error instanceof DOMException && error.name === "AbortError") throw error;
          throw new Error(`The connection to the model dropped before the answer finished (${error instanceof Error ? error.message : String(error)}). No partial tool calls were executed; try again.`);
        }
        if (chunk.done) break;
        onActivity?.();
        bytes += chunk.value.byteLength;
        if (bytes > 16_000_000) throw new Error("Model response exceeds 16 MB.");
        buffer += decoder.decode(chunk.value, { stream: true });
        let separator: RegExpExecArray | null;
        while ((separator = /\r?\n\r?\n/.exec(buffer))) {
          consume(buffer.slice(0, separator.index));
          buffer = buffer.slice(separator.index + separator[0].length);
        }
      }
      buffer += decoder.decode();
      if (buffer.trim()) consume(buffer);
    } finally {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
    if (!answer.finish && !answer.calls.length)
      throw new Error("Model stream ended before completion. No partial tool calls were executed.");
  } else take(await readBounded(response, 16_000_000));
  return { message: answer.message(), ...(answer.usage ? { usage: answer.usage } : {}), requestId: answer.id };
}

export async function testModel(
  settings: Settings,
  apiKey: string,
  model?: ModelInfo | null,
): Promise<string> {
  const tools: ToolDefinition[] = [
    {
      name: "rove_connection_check",
      description:
        "Harmless local capability test. Call with status ok to verify function calling.",
      parameters: {
        type: "object",
        properties: { status: { type: "string", enum: ["ok"] } },
        required: ["status"],
        additionalProperties: false,
      },
      risk: "read",
    },
  ];
  const messages = [
    {
      role: "user",
      content:
        'Verify tool calling by calling rove_connection_check with status "ok". This is a harmless connection test. Do not answer with text.',
    },
  ];
  const { message } = await complete(
    settings,
    apiKey,
    messages,
    tools,
    AbortSignal.timeout(30000),
    undefined,
    model,
    crypto.randomUUID(),
  );
  const check = message.tool_calls?.find(
    (t: any) => t.function.name === "rove_connection_check",
  );
  let args: any;
  try {
    args = check ? JSON.parse(check.function.arguments) : null;
  } catch {
    /* Report one actionable connection test error. */
  }
  if (!check || args?.status !== "ok")
    throw new Error(
      "The endpoint connected, but the model did not produce a valid function call. Choose a model with OpenAI-compatible tool calling.",
    );
  return "Connection and tool calling verified.";
}
