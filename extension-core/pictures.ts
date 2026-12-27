/*
 * How many pictures a request carries.
 *
 * What was sent before stays as it is, pictures included, so a provider can read it from its prompt cache:
 * changing one early message makes it read everything after that message again. Pictures therefore stay until
 * they pass a limit, and then the oldest go in one batch, down to well below it, so that the next cut is many
 * pictures away. A service with a lower limit says so by refusing a request; Rove learns it and tries again.
 *
 * The approach and its numbers follow opencode (packages/core/src/session/model-request.ts and media-limit.ts).
 */

/** Pictures are cut down to `target` once they pass `trigger`. */
export type Window = { trigger: number; target: number };
export type PictureLimits = { bytes?: Window; count?: Window };

const MIB = 1024 * 1024;
export const PICTURE_BYTES: Window = { trigger: 25 * MIB, target: 15 * MIB };

export const PICTURE_REMOVED =
  "[This picture was removed to keep the request small and can no longer be seen. Do not describe it from memory. If you need it, take a new screenshot, or ask the user to attach the picture again.]";

const isPicture = (part: any) => part?.type === "image_url";
const bytesOf = (part: any) => String(part.image_url?.url ?? "").length;

export function measurePictures(messages: readonly any[]): { count: number; bytes: number } {
  let count = 0, bytes = 0;
  for (const message of messages) {
    if (!Array.isArray(message?.content)) continue;
    for (const part of message.content) if (isPicture(part)) { count++; bytes += bytesOf(part); }
  }
  return { count, bytes };
}

/** Takes out the oldest pictures, in place, when there are more than the limits allow. Captions and all other text
 *  stay. Messages are replaced, never edited, so recorded requests keep what they sent. Returns how many went. */
export function limitPictures(messages: any[], limits: PictureLimits = {}): number {
  let { count, bytes } = measurePictures(messages);
  const most = Math.min(PICTURE_BYTES.trigger, limits.bytes?.trigger ?? Infinity);
  const overBytes = bytes > most, overCount = count > (limits.count?.trigger ?? Infinity);
  if (!overBytes && !overCount) return 0;
  const toBytes = overBytes ? Math.min(PICTURE_BYTES.target, limits.bytes?.target ?? Infinity) : Infinity;
  const toCount = overCount ? limits.count!.target : Infinity;
  // The newest one shows where the task is: it goes only when it is over a limit by itself.
  const enough = () => (bytes <= toBytes && count <= toCount) || (count === 1 && bytes <= most && (limits.count?.trigger ?? 1) >= 1);
  let removed = 0;
  for (let index = 0; index < messages.length && !enough(); index++) {
    const message = messages[index];
    if (!Array.isArray(message?.content)) continue;
    let content: any[] | undefined;
    message.content.forEach((part: any, at: number) => {
      if (!isPicture(part) || enough()) return;
      bytes -= bytesOf(part);
      count--;
      removed++;
      content ??= [...message.content];
      content[at] = { type: "text", text: PICTURE_REMOVED };
    });
    if (content) messages[index] = { ...message, content };
  }
  return removed;
}

// Not "3 images of 4 pixels" or "20 images pages": the number must count pictures.
const NOT_A_COUNT = String.raw`(?!\s*(?:pixels?|px|mb|mib|kb|kib|gb|gib|bytes?|pages?|tokens?))`;
const TOO_MANY = [
  new RegExp(String.raw`\btoo[ _]many[ _](?:images?|media files?)\b${NOT_A_COUNT}`, "i"),
  /\btoo much media\b/i,
  /\bimage count exceeds (?:the )?(?:max(?:imum)?|limit)\b/i,
  /\brequest contains \d+ images?,?\s*exceeding (?:the )?(?:max(?:imum)?|limit)\b/i,
  new RegExp(String.raw`\b(?:total )?number of (?:the )?(?:input )?images?\b${NOT_A_COUNT}.{0,20}\bexceeds?\b.{0,25}\b(?:max(?:imum)?|limit)\b`, "i"),
  new RegExp(String.raw`\bexceed(?:s|ed|ing) (?:the )?max(?:imum)? (?:allowed )?(?:number|count) of images?\b${NOT_A_COUNT}`, "i"),
  new RegExp(String.raw`\bat most \d+ (?:new )?image(?:s|\(s\))?\b${NOT_A_COUNT}`, "i"),
  /\bimages? exceed(?:s|ed)? the api limit\b/i,
  /\ba request may include (?:one|\d+) images?\b/i,
];
/** Whether an error says that a request had too many pictures. */
export const saysTooManyPictures = (message: string) => TOO_MANY.some((pattern) => pattern.test(message));

const TOO_BIG = [
  /request[ _]entity[ _]too[ _]large/i,
  /payload[ _]too[ _]large/i,
  /request[ _]too[ _]large/i,
  /\bdecoded body exceeds \d+ bytes\b/i,
  /\brequest bodies must be at most \d+(?:\.\d+)?\s*(?:b|bytes|kb|kib|mb|mib|gb|gib)\b/i,
  /\bmessage size \(\d+ bytes\) exceeds [\d.]+\s*mb limit\b/i,
  /\brequest body(?: is)? too large\b/i,
  /\brequest size exceeds the limit of\b/i,
  /\bexceeds the body size limit\b/i,
  /\brequest exceeds the maximum (?:size|number of bytes)\b/i,
  /\buse a smaller request size\b/i,
];
/** Whether an error says that a request was too big in bytes, which is not about tokens. */
export const saysTooBig = (message: string) => TOO_BIG.some((pattern) => pattern.test(message));

const MOST = [
  /\bmax(?:imum)?(?:\s+allowed)?(?:\s+(?:number\s+of\s+)?images?)?(?:\s+for\s+model\s+\S+)?(?:\s+(?:of|is))?(?:\s*:\s*|\s*\(\s*|\s+)(\d+)\b/i,
  /\bat most (\d+) (?:new )?image(?:s|\(s\))?\b/i,
  /\b(?:\d+|images?)\s*>\s*(\d+)\b/i,
  /\blimit\s*(?:of\s+|\(\s*)(\d+)\b/i,
  /\bmay include (one|\d+) images?\b/i,
];
/** The most pictures a service says it takes, when it says so. */
export function namedMost(message: string): number | undefined {
  const raw = MOST.map((pattern) => pattern.exec(message)?.[1]).find((value) => value !== undefined);
  return raw === undefined ? undefined : raw.toLowerCase() === "one" ? 1 : Number(raw);
}

/** About a quarter below a learned count, so that the next pictures do not each move the cut. */
const windowFor = (trigger: number): Window => ({ trigger, target: trigger <= 1 ? trigger : Math.max(1, Math.floor(trigger * 0.75)) });

/**
 * What services turned out to accept. A number that a service names holds for that model everywhere; a guess, or a size
 * in bytes, only for the chat it came from. Kept while Rove's worker runs.
 */
export class LearnedPictureLimits {
  private readonly models = new Map<string, Window>();
  private readonly chats = new Map<string, PictureLimits>();

  private static readonly chatKey = (chat: string, model: string) => `${chat}\0${model}`;

  for(chat: string, model: string): PictureLimits {
    const shared = this.models.get(model), own = this.chats.get(LearnedPictureLimits.chatKey(chat, model));
    const count = shared && own?.count ? (own.count.trigger < shared.trigger ? own.count : shared) : own?.count ?? shared;
    return { ...(own?.bytes ? { bytes: own.bytes } : {}), ...(count ? { count } : {}) };
  }

  /** After "too many images". Returns whether the next try will send fewer. */
  tooMany(chat: string, model: string, message: string, sent: number): boolean {
    if (sent < 1) return false;
    const named = namedMost(message);
    const before = this.for(chat, model).count?.trigger ?? Infinity;
    if (named !== undefined && named < sent && named < before) {
      if (/\bper (?:turn|message)\b/i.test(message)) this.keep(chat, model, { count: windowFor(named) });
      else this.models.set(model, windowFor(named));
      return true;
    }
    const half = sent <= 1 ? (named === 0 && before > 0 ? 0 : undefined) : Math.max(1, Math.floor(Math.min(sent, before) / 2));
    if (half === undefined || half >= before) return false;
    this.keep(chat, model, { count: windowFor(half) });
    return true;
  }

  /** After a request that was too big in bytes. Returns whether the next try will be smaller. */
  tooBig(chat: string, model: string, sent: number): boolean {
    if (sent < 1) return false;
    const trigger = Math.min(this.for(chat, model).bytes?.trigger ?? Infinity, sent) - 1;
    if (trigger < 0) return false;
    this.keep(chat, model, { bytes: { trigger, target: Math.floor(trigger / 2) } });
    return true;
  }

  private keep(chat: string, model: string, limits: PictureLimits) {
    const key = LearnedPictureLimits.chatKey(chat, model);
    this.chats.set(key, { ...this.chats.get(key), ...limits });
  }
}
