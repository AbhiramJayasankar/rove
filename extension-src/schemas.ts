import * as z from "zod/mini";
import { parseReasoningBody } from "../extension-core/model";

/*
 * What the worker accepts from Rove's page, connected apps and saved storage.
 *
 * Written with zod/mini: the same checks and messages as Zod's chained API, but only the parts
 * used here are bundled. The chained API pulls in all of Zod (about 190 KB), which Chrome loads
 * again every time it wakes the worker.
 */

export const record = z.record(z.string(), z.unknown());
const text = (max: number) => z.string().check(z.maxLength(max));
const trimmed = (max: number, empty?: string) => z.string().check(z.trim(), z.minLength(1, empty), z.maxLength(max));
const positiveInt = () => z.int().check(z.positive());
const SEARCH_PROVIDERS = ["exa", "tavily", "parallel"] as const;
const REASONING_ID = /^[a-z][a-z0-9_-]{0,39}$/;

const attachmentFields = {
  name: z.pipe(
    z.string().check(z.trim(), z.minLength(1, "Attachment names cannot be empty.")),
    z.transform((name: string) => name.slice(0, 120)),
  ),
  size: z.int().check(z.nonnegative()),
};
export const attachments = z.optional(
  z.array(z.discriminatedUnion("kind", [
    z.strictObject({
      ...attachmentFields,
      kind: z.literal("image"),
      mime: z.enum(["image/png", "image/jpeg", "image/webp", "image/gif"]),
      dataUrl: z.string().check(z.maxLength(6_000_000, "Attachment image data must be at most 6,000,000 characters.")),
    }).check(z.refine(({ mime, dataUrl }: { mime: string; dataUrl: string }) => {
      const prefix = `data:${mime};base64,`;
      if (!dataUrl.startsWith(prefix)) return false;
      const base64 = dataUrl.slice(prefix.length);
      return base64.length > 0 && base64.length % 4 === 0 && /^[A-Za-z0-9+/]*={0,2}$/.test(base64);
    }, "Attachment images must be base64 data URLs matching their MIME type.")),
    z.strictObject({
      ...attachmentFields,
      kind: z.literal("text"),
      mime: z.string(),
      text: z.string().check(z.maxLength(200_000, "Attachment text must be at most 200,000 characters.")),
    }),
  ])).check(z.maxLength(5, "At most 5 attachments are allowed per message.")),
);

export const searchKeys = z.strictObject({
  exa: z.optional(z.string().check(z.trim(), z.maxLength(1000))),
  tavily: z.optional(z.string().check(z.trim(), z.maxLength(1000))),
  parallel: z.optional(z.string().check(z.trim(), z.maxLength(1000))),
});

export const repeat = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("once"), at: positiveInt() }),
  z.strictObject({
    kind: z.literal("days"),
    time: z.string().check(z.regex(/^([01]?\d|2[0-3]):[0-5]\d$/, "Use a time like 09:00.")),
    days: z.array(z.int().check(z.gte(0), z.lte(6))).check(z.maxLength(7)),
  }),
  z.strictObject({ kind: z.literal("hours"), hours: z.int().check(z.gte(1), z.lte(168)), start: positiveInt() }),
]);
export const schedule = z.strictObject({
  id: z.optional(z.uuid()),
  name: z._default(text(120), ""),
  prompt: trimmed(50000, "Write what Rove should do."),
  repeat,
  enabled: z._default(z.boolean(), true),
});

export const BACKUP_FORMAT = "rove-settings-backup";
export const backup = z.object({
  format: z.literal(BACKUP_FORMAT, "This file is not a Rove settings backup."),
  version: z.literal(1),
  storage: record,
});

export const tabChat = z.strictObject({ tabId: z.int().check(z.nonnegative()), runId: text(100) });
export const apiKey = text(10000);
export const providerName = trimmed(80);
export const approvalMode = z.enum(["always", "risky", "never"]);
export const anyString = z.string();
export const runId = z.string().check(z.minLength(1));
export const optionalRunId = z.optional(runId);
export const modelId = text(200);
export const taskText = trimmed(50000);

export const runOptions = z.strictObject({
  providerId: z.optional(text(100)),
  model: z.optional(z.string().check(z.minLength(1), z.maxLength(200))),
  reasoningEffort: z.optional(z.string().check(z.regex(REASONING_ID))),
});
export const modelsRequest = z.object({
  baseUrl: z.string(),
  apiKey: z.optional(text(10000)),
  refresh: z.optional(z.boolean()),
});
export const modelOverride = z.object({
  baseUrl: text(2000),
  model: z.string().check(z.minLength(1), z.maxLength(200)),
  override: z.nullable(z.object({
    images: z.optional(z.enum(["on", "off"])),
    reasoning: z.optional(
      z.array(z.object({
        value: z.string().check(z.regex(REASONING_ID)),
        label: trimmed(40),
        body: text(4000).check(z.superRefine((body: string, ctx) => {
          try {
            parseReasoningBody(body);
          } catch (error) {
            ctx.addIssue({ code: "custom", message: error instanceof Error ? error.message : String(error) });
          }
        })),
      })).check(
        z.maxLength(8),
        z.refine((levels: { value: string }[]) => new Set(levels.map((level) => level.value)).size === levels.length, "Reasoning level IDs must be unique."),
      ),
    ),
  })),
});
export const searchKey = z.strictObject({
  provider: z.enum(SEARCH_PROVIDERS),
  apiKey: z.string().check(z.trim(), z.maxLength(1000)),
});
export const searchTest = z.strictObject({
  provider: z.enum(SEARCH_PROVIDERS),
  apiKey: z.optional(z.string().check(z.trim(), z.maxLength(1000))),
});
export const mcpPort = z.int().check(z.gte(1024), z.lte(65535));
export const idBody = z.object({ id: z.string() });
export const compactRequest = z.object({ instructions: z.optional(text(2000)) });
export const approval = z.object({ approvalId: z.string(), approved: z.boolean() });
export const browserAction = z.object({ action: z.string(), args: z._default(record, {}) });
export const newRun = z.object({
  prompt: taskText,
  tabId: z.optional(z.nullable(positiveInt())),
  reuseTabId: z.optional(positiveInt()),
  attachments,
});
/** A message for a task that is running. */
export const duringMessage = z.object({ message: taskText, when: z._default(z.enum(["now", "next"]), "now"), attachments });
export const changeWaiting = z.object({ id: text(100), change: z.enum(["remove", "now"]) });
export const newMessage = z.object({
  message: taskText,
  editMessageId: z.optional(z.int().check(z.nonnegative())),
  tabId: z.optional(z.nullable(positiveInt())),
  reuseTabId: z.optional(positiveInt()),
  attachments,
}).check(z.refine(
  (input: { editMessageId?: number; attachments?: unknown }) => input.editMessageId === undefined || input.attachments === undefined,
  "Attachments cannot be supplied when editing a message.",
));
