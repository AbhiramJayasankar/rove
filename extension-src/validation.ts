import * as z from "zod/mini";
import { DEFAULT_PROMPT, DEFAULT_SETTINGS, MAX_AT_ONCE_LIMIT, MAX_SESSION_LIMIT, MAX_SESSION_RESTART_LIMIT, MAX_STEP_LIMIT, PREVIOUS_PROMPTS } from "../shared/defaults";
import type { Settings } from "../shared/types";
const automaticSettings = {
  contextMode: "auto",
  reasoningFormat: "auto",
  stream: true,
  vision: true,
  maxImages: DEFAULT_SETTINGS.maxImages,
} as const;
const intBetween = (min: number, max: number) => z.int().check(z.gte(min), z.lte(max));
const REASONING_ID = /^[a-z][a-z0-9_-]{0,39}$/;
/** Tools that came later and start switched off, by the `toolDefaults` value that says a list knows them. */
const OFF_WHEN_NEW: [number, string][] = [[1, "browser_logs"]];
/** `disabledTools` names what is off, so a tool the saved list has never heard of would start switched on. */
function withNewToolsOff(settings: Record<string, unknown>) {
  if (!Array.isArray(settings.disabledTools)) return settings;
  // Saved lists from the first orchestration version used start_task.
  const mapped = (settings.disabledTools as unknown[]).map((name) => (name === "start_task" ? "start_session" : name));
  const deduped = [...new Set(mapped)];
  const known = Number(settings.toolDefaults) || 0;
  const added = OFF_WHEN_NEW.filter(([since, name]) => since > known && !deduped.includes(name)).map(([, name]) => name);
  return { ...settings, disabledTools: [...deduped, ...added], toolDefaults: DEFAULT_SETTINGS.toolDefaults };
}
// zod/mini, like the request schemas in schemas.ts: same checks as Zod's chained API, a fraction of its size.
export const settingsSchema = z.pipe(
  z.transform((value: unknown) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? withNewToolsOff({ ...value, ...automaticSettings })
      : value,
  ),
  z.object({
    baseUrl: z.url().check(
      z.refine(
        (url: string) =>
          ["http:", "https:"].includes(new URL(url).protocol) &&
          !new URL(url).username &&
          !new URL(url).password,
        "Use an HTTP(S) endpoint without embedded credentials.",
      ),
    ),
    model: z.string().check(z.maxLength(200)),
    systemPrompt: z.string().check(z.minLength(1), z.maxLength(100000)),
    memory: z._default(z.string().check(z.maxLength(20000)), ""),
    siteRules: z._default(
      z.array(
        z.object({
          pattern: z.string().check(z.regex(/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/), z.maxLength(253)),
          action: z.enum(["allow", "ask", "block"]),
        }),
      ).check(z.maxLength(200)),
      [],
    ),
    // 0 means no step limit.
    maxSteps: intBetween(0, MAX_STEP_LIMIT),
    orchestration: z._default(z.boolean(), DEFAULT_SETTINGS.orchestration),
    maxAtOnce: z._default(intBetween(1, MAX_AT_ONCE_LIMIT), DEFAULT_SETTINGS.maxAtOnce),
    maxSessions: z._default(intBetween(0, MAX_SESSION_LIMIT), DEFAULT_SETTINGS.maxSessions),
    maxSessionRestarts: z._default(intBetween(0, MAX_SESSION_RESTART_LIMIT), DEFAULT_SETTINGS.maxSessionRestarts),
    contextMode: z._default(z.literal("auto"), "auto"),
    contextWindow: z._default(intBetween(4096, 4000000), DEFAULT_SETTINGS.contextWindow),
    maxOutputTokens: z._default(intBetween(256, 256000), DEFAULT_SETTINGS.maxOutputTokens),
    maxImages: z._default(intBetween(0, 20), DEFAULT_SETTINGS.maxImages),
    reasoningEffort: z._default(z.string().check(z.regex(REASONING_ID)), "default"),
    reasoningFormat: z._default(z.literal("auto"), "auto"),
    stream: z._default(z.literal(true), true),
    modelTimeoutSeconds: z._default(intBetween(15, 1800), 300),
    approvalMode: z.enum(["always", "risky", "never"]),
    vision: z._default(z.literal(true), true),
    disabledTools: z.array(z.string()).check(z.maxLength(100)),
    toolDefaults: z._default(intBetween(0, 1000), DEFAULT_SETTINGS.toolDefaults),
    backgroundTabs: z._default(z.boolean(), DEFAULT_SETTINGS.backgroundTabs),
    groupTabs: z._default(z.boolean(), DEFAULT_SETTINGS.groupTabs),
    keepGoingOnBarClose: z._default(z.boolean(), DEFAULT_SETTINGS.keepGoingOnBarClose),
    autoCompact: z._default(z.boolean(), DEFAULT_SETTINGS.autoCompact),
    checkAnswers: z._default(z.boolean(), DEFAULT_SETTINGS.checkAnswers),
    webSearch: z._default(z.enum(["off", "exa", "tavily", "parallel"]), "off"),
    mcpEnabled: z._default(z.boolean(), DEFAULT_SETTINGS.mcpEnabled),
    mcpBrowserTools: z._default(z.boolean(), DEFAULT_SETTINGS.mcpBrowserTools),
    mcpRunTasks: z._default(z.boolean(), DEFAULT_SETTINGS.mcpRunTasks),
  }),
);

/** Read/save migration: keep compatible model settings, discard removed options. */
export function normalizeSettings(value: unknown): Settings {
  const saved: Record<string, unknown> =
    value && typeof value === "object" && !Array.isArray(value) ? { ...value } : {};
  // The app was renamed from Relay to Rove. An untouched saved default prompt follows the rename.
  if ([DEFAULT_PROMPT, ...PREVIOUS_PROMPTS].some((prompt) => saved.systemPrompt === prompt || saved.systemPrompt === prompt.replaceAll("Rove", "Relay")))
    saved.systemPrompt = DEFAULT_PROMPT;
  return settingsSchema.parse({
    ...structuredClone(DEFAULT_SETTINGS),
    // The defaults know every tool; a saved list knows only what it says it does.
    ...(saved.disabledTools === undefined ? {} : { toolDefaults: 0 }),
    ...saved,
  }) as Settings;
}

