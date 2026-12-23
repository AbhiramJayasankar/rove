/**
 * browser_logs: a page's console messages, uncaught errors and network requests.
 *
 * Nothing here runs unless the tool is on (Settings > Tools) and Rove's debugger is attached: with the
 * tool off no extra Chrome command is sent, no buffer exists and every event returns on one Map lookup.
 * What a page logs stays raw only inside this file's bounded buffers. Every line and body that leaves
 * it is redacted first, quoted or reduced to a plain word, and checked against the user's site rules.
 */
import { hostOf, ruleFor, type SiteRule } from "../shared/siteRules";
import { NETWORK_LIMITS, type NetworkClaims, type Send } from "./network";

export const LOGS_TOOL = "browser_logs";
/** Per tab. Kept apart, so a page that polls cannot push its own errors out. */
export const MAX_MESSAGES = 300;
export const MAX_REQUESTS = 300;
/** The longest listing or response body one call returns, in characters. */
export const OUTPUT_LIMIT = 16000;
// Text is cut twice: when it is kept, and shorter when it is shown, after redaction. A secret that the
// first cut splits therefore never reaches the shown part without enough of it left to recognise.
const KEPT_TEXT = 2000, SHOWN_TEXT = 600;
const KEPT_URL = 4000, SHOWN_URL = 300;
/** Frames are forgotten when Chrome says they are gone; this holds even if it does not. */
export const MAX_FRAMES = 1000;

type Data = Record<string, any>;
type Level = "error" | "warning" | "info" | "debug";
type Place = { url: string; line: number; column: number; name?: string };
type Entry = {
  seq: number;
  /** Moves on when the entry changes (a request finishes, a message repeats), for sinceLast. */
  touched: number;
  level: Level;
  /** Every site this entry says something about. undefined: Rove could not tell. */
  hosts?: string[];
  /** The frame's site, when it is not the page itself. */
  frame?: string;
};
type Message = Entry & { label: string; text: string; places: Place[]; count: number; exceptionId?: number };
type Request = Entry & {
  id: string;
  requestId: string;
  sessionId?: string;
  /** The session it was asked for in, which a frame's navigation can leave for another. */
  askedIn?: string;
  frameId?: string;
  loaderId?: string;
  method: string;
  url: string;
  type: string;
  start?: number;
  end?: number;
  status?: number;
  size?: number;
  cached?: boolean;
  mime?: string;
  error?: string;
  redirected?: boolean;
  socket?: "open" | "closed";
};
type Frame = { url: string; parentId?: string; sessionId?: string };
type TabLog = {
  messages: Message[];
  requests: Request[];
  byRequest: Map<string, Request>;
  frames: Map<string, Frame>;
  contexts: Map<string, { frameId?: string; origin?: string; page: boolean }>;
  /** The debugger sessions being listened to, each with its claim on Chrome's Network events. */
  sessions: Map<string | undefined, { release?: () => Promise<void> }>;
  /** Which session each frame's session was opened from: when one ends, so do those inside it. */
  parents: Map<string, string | undefined>;
  top?: string;
  seq: number;
  cursor: number;
  requestCount: number;
  dropped: number;
  /** The page was loaded while collecting, so its first requests are here. */
  sawLoad: boolean;
};
export type LogOptions = { disabledTools?: string[]; siteRules?: SiteRule[] };
export type LogArgs = { filter?: string; level?: Level; limit?: number; sinceLast?: boolean; requestId?: string };

// ---------- Redaction ----------

const MARK = "[redacted]";
/** Characters nobody sees: they can reorder a line, hide text for a model in it, or split a name so it is not recognised. */
const INVISIBLE = /[\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff\u{e0000}-\u{e007f}\u{e0100}-\u{e01ef}]/gu;
const visible = (text: string) => text.replace(INVISIBLE, "");
/** "accessToken", "x-api-key" and "client_secret" as lower-case words. */
const wordsOf = (key: string) => key.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
/** How sure a name makes it that its value is a secret: 2 always, 1 unless the value is plainly not one. */
function secrecy(key: string): 0 | 1 | 2 {
  const words = wordsOf(key), joined = words.join(""), last = words.at(-1) ?? "";
  if (/passw|passphrase|passcode|passwd|secret|credential|privatekey|authorization/.test(joined) || /cookies?2?$/.test(joined) || ["pwd", "otp", "pin", "cvv", "cvc"].includes(last)) return 2;
  if (/token(?!i[zs])|apikey|(?:access|auth|app|licen[cs]e|signing|encryption|subscription|master|service|account|shared|session)key|servicerole|jwt|bearer|csrf|xsrf|signature|nonce|saml(?:request|response)|sess(?:ion)?id/.test(joined)) return 1;
  return ["auth", "session", "sess", "sid", "ssid", "sig", "hmac"].includes(last) ? 1 : 0;
}
/** The same for a name in running text, where it can be two words: "api key", "session id". */
function labelSecrecy(before: string, word: string): 0 | 1 | 2 {
  const sure = secrecy(word);
  if (sure || !/^(?:keys?|id|phrase|code|word)$/i.test(word)) return sure;
  const first = /([\w$-]{1,30})[ \t]{1,3}$/.exec(before.slice(-33))?.[1];
  return first ? secrecy(`${first} ${word}`) : 0;
}
const nothing = (value: string) => /^(?:true|false|null|undefined|none|\*+)?$/i.test(value);
/** A value that is no secret even under a name like "token": a count, a flag, a plain word. */
const plain = (value: string) => nothing(value) || /^(?:-?\d{1,9}(?:\.\d+)?|[A-Z]?[a-z]{1,15}|[A-Z]{1,12})$/.test(value);
const spares = (sure: number, value: string) => (sure === 2 ? nothing(value) : plain(value));

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
/** Long, and switching between letters, digits and capitals the way random strings do and words do not. */
function looksRandom(text: string): boolean {
  if (text.length < 25 || !/\d/.test(text) || !/[A-Za-z]/.test(text)) return false;
  let changes = 0, before = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    const kind = code >= 48 && code <= 57 ? 1 : code >= 97 && code <= 122 ? 2 : code >= 65 && code <= 90 ? 3 : 0;
    // A capital followed by small letters is how names are written, so that step does not count.
    if (kind && before && kind !== before && !(before === 3 && kind === 2)) changes++;
    before = kind;
  }
  return changes >= text.length * 0.25;
}
const redactRandom = (text: string) =>
  text.replace(/[A-Za-z0-9+/_=-]{25,}/g, (run) => {
    // Record IDs are often UUIDs and are what a log is read for; a UUID under a secret name still goes.
    if (looksRandom(run.replace(UUID, ""))) return MARK;
    return run.replace(/[A-Za-z0-9+=]{25,}/g, (part) => (looksRandom(part) ? MARK : part));
  });
// Tokens whose issuers gave them a recognisable start.
const ISSUED = /\b(?:[spr]k[-_][\w-]{10,}|gh[pousr]_\w{10,}|github_pat_\w{10,}|glpat-[\w-]{10,}|xox[a-z]-[\w-]{8,}|(?:AKIA|ASIA|AROA)[A-Z0-9]{12,}|AIza[\w-]{20,}|ya29\.[\w.-]{10,}|hf_\w{10,}|npm_\w{10,}|SG\.[\w.-]{10,}|shp[a-z]{2}_\w{10,}|whsec_\w{8,}|dop_v1_\w{10,})/g;
const redactTokens = (text: string) =>
  redactRandom(
    text
      .replace(/\beyJ[\w-]{8,}(?:\.[\w-]*){0,4}/g, MARK)
      .replace(ISSUED, (token) => (/\d/.test(token) ? MARK : token)),
  );

/** Where the value that starts at `from` ends, and whether it is wrapped in quotes or brackets. */
function valueAt(text: string, from: number, toLineEnd: boolean): { start: number; end: number; bracket?: boolean } {
  const quote = /^\\{0,8}["'`]/.exec(text.slice(from, from + 9))?.[0];
  if (quote) {
    const start = from + quote.length;
    let end = text.indexOf(quote, start);
    while (end > 0 && text[end - 1] === "\\") end = text.indexOf(quote, end + 1);
    return { start, end: end < 0 ? text.length : end };
  }
  if (toLineEnd) {
    const stop = /\\[rn]|[\r\n]|"\s{0,5}[,}\]]/g;
    stop.lastIndex = from;
    return { start: from, end: stop.exec(text)?.index ?? text.length };
  }
  if (text[from] === "{" || text[from] === "[") {
    let depth = 0, end = from;
    for (; end < text.length; end++) {
      if (text[end] === "{" || text[end] === "[") depth++;
      else if ((text[end] === "}" || text[end] === "]") && --depth === 0) break;
    }
    return { start: from, end: Math.min(text.length, end + 1), bracket: true };
  }
  const stop = /[\s&;,"'`<>()[\]{}\\]/g;
  stop.lastIndex = from;
  return { start: from, end: stop.exec(text)?.index ?? text.length };
}
/** Values under a secret name: `token=…`, `"apiKey": "…"`, `Cookie: a=b; c=d`, `["authorization", "…"]`. */
function redactNamed(text: string): string {
  // A quoted name may hold anything ("api key"); a bare one may have brackets (user[password], tokens[0]).
  // A bare one starts only where a word starts, so a long run of letters is tried once and not at every letter.
  const name = /(?:(\\{0,8}["'`])([^"'`\\\r\n]{1,100})\1|(?<![\w$])([A-Za-z_$][\w$.-]{0,100}(?:\[["'\w$ .-]{0,60}\]){0,5}))(\]{0,3}\s{0,20}(?::|=>|=(?!=)|\\{1,8}u003[ad])\s{0,20}|\s{0,5},\s{0,5}(?:\\{0,8}["']value\\{0,8}["']\s{0,5}:\s{0,5})?)/gi;
  let out = "", done = 0;
  for (let match = name.exec(text); match; match = name.exec(text)) {
    const [, quote, quotedKey, bareKey, separator] = match, key = quotedKey ?? bareKey, from = name.lastIndex;
    const sure = quote ? secrecy(key) : labelSecrecy(text.slice(Math.max(0, match.index - 33), match.index), key);
    if (!sure) continue;
    // A comma pairs a name with its value only between quoted strings, as in a list of headers.
    const paired = separator.trimStart().startsWith(",");
    if (paired && (!quote || !/^\\{0,8}["']/.test(text.slice(from, from + 9)))) continue;
    // A session or auth object holds more than its secret, so it is read on inside.
    if (/^(?:session|auth)$/i.test(key) && /[{[]/.test(text[from] ?? "")) continue;
    const header = separator.includes(":") && /(?:authorization|cookie2?)["'\]]{0,2}$/i.test(key);
    const value = valueAt(text, from, header && !(quote && /[{[]/.test(text[from] ?? "")));
    const raw = text.slice(value.start, value.end);
    if (spares(sure, raw.trim())) continue;
    // {"type":"password","label":"…"}: what follows the comma is the next name, not a value.
    if (paired && !separator.includes(":") && /^\\{0,8}["'`]\s{0,5}:/.test(text.slice(value.end, value.end + 16))) continue;
    if (value.bracket) {
      // Token counts are only numbers.
      if (raw.length < 2000 && /^[\s\d.,{}[\]-]*$/.test(raw.replace(/["']?[\w$-]{1,60}["']?\s{0,5}:/g, "").replace(/\b(?:true|false|null)\b/g, ""))) continue;
    }
    out += text.slice(done, value.start) + MARK;
    done = name.lastIndex = value.end;
  }
  return out + text.slice(done);
}
/** Percent-decoded as far as it goes: a stray % or a broken sequence stays as it is and stops nothing else. */
const decoded = (text: string) => visible(text.replace(/\+/g, " ").replace(/(?:%[0-9a-f]{2})+/gi, (run) => {
  try { return decodeURIComponent(run); } catch { return run.replace(/%[0-7][0-9a-f]/gi, (code) => String.fromCharCode(parseInt(code.slice(1), 16))); }
}));
const ENCODED = /%[0-9a-f]{2}/i;
/** Text with percent-encoded parts, such as an address inside another one. Read decoded; if that shows a secret, none of it is kept. */
const redactEncoded = (text: string, depth: number) =>
  text.replace(/[^\s"'<>\\]+/g, (run) => {
    if (!ENCODED.test(run)) return run;
    if (depth >= 4) return MARK; // Encoded over and over: nothing on a page needs that to be read.
    const clean = redactTokens(redactNamed(run)), text = decoded(clean);
    return text === clean || redactText(text, depth + 1) === text ? clean : MARK;
  });
/** Names that hold a secret in an address and are ordinary words elsewhere. */
const URL_ONLY = /^(?:code|state|key|ticket)$/i;
function redactPairs(query: string, depth: number): string {
  return query.split("&").map((part) => {
    const at = part.indexOf("=");
    const key = decoded(at < 0 ? "" : part.slice(0, at)), value = decoded(part.slice(at + 1));
    const sure = secrecy(key) || (URL_ONLY.test(key) ? 1 : 0);
    const hide = sure ? !spares(sure, value) : redactText(value, depth + 1) !== value;
    return hide ? part.slice(0, at + 1) + MARK : part;
  }).join("&");
}
/** An address without its credentials: user info, secret parameters, and random-looking parts. */
export function redactUrl(address: string, depth = 0): string {
  const raw = visible(address);
  const parts = raw.length <= 8000 && depth < 4 ? /^([a-z][a-z0-9+.-]*:\/\/)([^/?#]*)([^?#]*)(\?[^#]*)?(#.*)?$/is.exec(raw) : null;
  if (!parts) return redactTokens(redactNamed(raw.replace(/:\/\/[^/@\s]{1,2000}@/g, `://${MARK}@`)));
  const [, scheme, authority, path, query, hash] = parts;
  let before = "";
  const cleanPath = path.split("/").map((segment) => {
    const text = decoded(segment), named = secrecy(before) > 0 && /\d/.test(text) && !plain(text);
    before = text;
    const clean = named ? MARK : redactText(text, depth + 1);
    // Part of an encoded segment cannot be put back in its place without decoding the rest.
    return clean === text ? segment : text === segment ? clean : MARK;
  }).join("/");
  return scheme + authority.replace(/^.*@/s, `${MARK}@`) + cleanPath +
    (query ? `?${redactPairs(query.slice(1), depth)}` : "") +
    (hash ? `#${redactPairs(hash.slice(1), depth)}` : "");
}
/** Text without anything that looks like a credential. Best effort: docs/browser-tools.md lists what it misses. */
export function redactText(text: string, depth = 0): string {
  if (text.length < 4) return visible(text);
  let out = visible(text);
  if (out.includes("PRIVATE KEY-----"))
    out = out.replace(/-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]{0,40}PRIVATE KEY-----|$)/g, MARK);
  if (out.includes("://"))
    out = out
      .replace(/\b(?:https?|wss?):\/\/[^\s"'<>\\`]+/gi, (url) => redactUrl(url, depth))
      .replace(/\b([a-z][a-z0-9+.-]{1,20}:\/\/)[^\s/@"'<>[\]]{1,500}@/gi, `$1${MARK}@`);
  if (ENCODED.test(out)) out = redactEncoded(out, depth);
  // <input name="csrf_token" value="…"> and <meta name="csrf-token" content="…">.
  if (/<(?:input|meta)\b/i.test(out))
    out = out.replace(/<(?:input|meta)\b[^<>]{0,2000}>/gi, (tag) => {
      const names = [...tag.matchAll(/\b(?:name|id|property|type)\s*=\s*["']?([\w$.:-]{1,100})/gi)];
      return names.some(([, name]) => secrecy(name)) ? tag.replace(/\b(value|content)(\s*=\s*)(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, `$1$2"${MARK}"`) : tag;
    });
  out = out.replace(/\b(Bearer|Basic|Digest|Negotiate|NTLM|ApiKey|Token)(\s{1,5})([A-Za-z0-9+/_.~=:-]{8,})/gi, (all, scheme, space, value) =>
    /^[A-Z]?[a-z_-]{1,19}[.:]?$/.test(value) ? all : `${scheme}${space}${MARK}`);
  return redactTokens(redactNamed(out));
}

// ---------- Turning Chrome's events into text ----------

/** The start of a text. A plain slice() of a long string keeps all of it in memory, so a cut one is copied. */
const cut = (text: unknown, limit: number): string => {
  const whole = String(text ?? "");
  return whole.length > limit ? JSON.parse(JSON.stringify(whole.slice(0, limit))) : whole;
};
const SPACE = /[\s\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g;
/** Page text on one line, in quotes, so it cannot pass for the lines Rove writes. */
const quoted = (text: string, limit: number) => {
  const line = text.replace(SPACE, " ").trim();
  return JSON.stringify(line.length > limit ? `${line.slice(0, limit - 1)}…` : line);
};
const withoutStack = (text: string) => text.split("\n").filter((line) => !/^\s+at\s/.test(line)).join("\n");

function previewText(preview: Data): string {
  const value = (item: Data) => (item.type === "string" ? JSON.stringify(item.value ?? "") : item.valuePreview ? previewText(item.valuePreview) : String(item.value ?? item.type));
  const more = preview.overflow ? ["…"] : [];
  if (preview.subtype === "array") return `[${[...(preview.properties ?? []).map(value), ...more].join(", ")}]`;
  const item = (entry: Data) => (entry.type === "string" ? JSON.stringify(entry.value ?? entry.description ?? "") : argText(entry));
  if (Array.isArray(preview.entries))
    return `${preview.description ?? ""} {${[...preview.entries.map((entry: Data) => (entry.key ? `${item(entry.key)} => ` : "") + item(entry.value)), ...more].join(", ")}}`.trim();
  const kind = preview.description && preview.description !== "Object" ? `${preview.description} ` : "";
  return `${kind}{${[...(preview.properties ?? []).map((item: Data) => `${item.name}: ${value(item)}`), ...more].join(", ")}}`;
}
/** One console argument, as DevTools would show it. */
function argText(arg: Data): string {
  if (!arg || typeof arg !== "object") return "";
  if (arg.type === "string") return cut(arg.value ?? arg.description, KEPT_TEXT);
  if (arg.unserializableValue) return String(arg.unserializableValue);
  if (arg.type === "undefined") return "undefined";
  if (arg.subtype === "null") return "null";
  if (arg.subtype === "error") return withoutStack(cut(arg.description, KEPT_TEXT));
  if (arg.preview) return previewText(arg.preview);
  if (arg.value !== undefined) return typeof arg.value === "object" ? cut(JSON.stringify(arg.value), KEPT_TEXT) : String(arg.value);
  return cut(arg.description ?? arg.type, arg.type === "function" ? 80 : KEPT_TEXT);
}
export function consoleText(args: Data[]): string {
  const rest = [...args];
  let out = "";
  if (rest[0]?.type === "string" && /%[sdifoOc]/.test(String(rest[0].value).slice(0, KEPT_TEXT))) {
    const format = cut(rest.shift()!.value, KEPT_TEXT);
    out = format.replace(/%([sdifoOc%])/g, (all, kind) => {
      if (kind === "%") return "%";
      if (!rest.length) return all;
      const value = argText(rest.shift()!);
      return kind === "c" ? "" : value;
    });
  }
  for (const arg of rest) {
    if (out.length >= KEPT_TEXT) break;
    // console.log("api key", value): the name in one argument says what the next one is.
    const so = visible(out.slice(-100)).trimEnd(), word = /[\w$.[\]-]{2,60}$/.exec(so)?.[0];
    out += (out ? (word && labelSecrecy(so.slice(0, -word.length), word) ? ": " : " ") : "") + argText(arg);
  }
  return cut(out, KEPT_TEXT);
}
const LABELS: Record<string, [Level, string]> = {
  error: ["error", "error"], assert: ["error", "assert"], warning: ["warning", "warning"], verbose: ["debug", "debug"], debug: ["debug", "debug"], info: ["info", "info"],
};
const SEVERITY: Record<Level, number> = { error: 0, warning: 1, info: 2, debug: 3 };
const placesOf = (trace: Data | undefined, limit: number): Place[] =>
  (trace?.callFrames ?? []).filter((frame: Data) => frame.url).slice(0, limit)
    .map((frame: Data) => ({ url: cut(frame.url, KEPT_URL), line: Number(frame.lineNumber) + 1, column: Number(frame.columnNumber) + 1, name: cut(frame.functionName, 60) }));

/** The site an address belongs to: null when it has none of its own (about:blank, srcdoc, file). */
function siteOf(url: string | undefined): string | null {
  if (!url) return null;
  // Addresses that carry the one they were made on, in whatever case they were written.
  const inner = /^(?:blob|filesystem):(.*)$/is.exec(url)?.[1];
  if (inner !== undefined) return siteOf(inner);
  return hostOf(url.replace(/^ws(s?):/i, "http$1:")) ?? null;
}
const sizeText = (bytes: number) => (bytes < 1000 ? `${bytes} B` : bytes < 1_000_000 ? `${(bytes / 1000).toFixed(1)} KB` : `${(bytes / 1_000_000).toFixed(1)} MB`);
const timeText = (seconds: number) => (seconds < 10 ? `${Math.max(0, Math.round(seconds * 1000))} ms` : `${seconds.toFixed(1)} s`);
const TEXT_TYPES = /^(?:text\/|application\/(?:[\w.+-]*(?:json|xml|javascript|ecmascript|yaml|graphql|csv|x-ndjson)|x-www-form-urlencoded)|image\/svg)/i;

/** An address as a log line shows it: redacted, without the page's own origin, and with nothing in it that breaks a line. */
function shownUrl(url: string, origin: string | undefined): string {
  let text = redactUrl(url).replace(SPACE, "%20");
  if (origin && text.startsWith(`${origin}/`)) text = text.slice(origin.length);
  return text.length > SHOWN_URL ? `${text.slice(0, SHOWN_URL - 1)}…` : text;
}
function messageLine(entry: Message, origin?: string): string {
  const places = entry.places.map((place) => {
    const name = /^[\w$.<> ]{1,60}$/.test(place.name ?? "") ? `${place.name} ` : "";
    return `${entry.label === "uncaught" ? name : ""}${shownUrl(place.url, origin)}:${place.line}:${place.column}`;
  });
  return `${entry.label} ${quoted(redactText(entry.text), SHOWN_TEXT)}${entry.count > 1 ? ` x${entry.count}` : ""}${places.length ? ` at ${places.join(" < ")}` : ""}${entry.frame ? ` in frame ${entry.frame}` : ""}`;
}
function requestLine(entry: Request, origin?: string): string {
  const parts = [`[${entry.id}]`, /^[A-Za-z-]{1,20}$/.test(entry.method) ? entry.method : "?"];
  parts.push(entry.error ? "failed" : entry.status !== undefined ? String(entry.status) : "pending");
  parts.push(shownUrl(entry.url, origin), entry.type.toLowerCase());
  if (entry.error) parts.push(`(${entry.error})`);
  if (entry.socket) parts.push(entry.socket);
  if (entry.cached) parts.push("cached");
  else if (entry.size !== undefined && !entry.error) parts.push(sizeText(entry.size));
  if (entry.start !== undefined && entry.end !== undefined) parts.push(timeText(entry.end - entry.start));
  if (entry.frame) parts.push(`in frame ${entry.frame}`);
  return parts.join(" ");
}

// ---------- Collecting ----------

const newLog = (): TabLog => ({
  messages: [], requests: [], byRequest: new Map(), frames: new Map(), contexts: new Map(), sessions: new Map(), parents: new Map(),
  seq: 0, cursor: 0, requestCount: 0, dropped: 0, sawLoad: false,
});
/** Context and request ids are only unique within their session: a frame in another process counts from 1 again. */
const inSession = (sessionId: string | undefined, id: unknown) => `${sessionId ?? ""}:${id}`;
const OWN = /^(?:chrome|chrome-extension|devtools|edge):/i;
const LISTED = /^(?:https?|wss?|file):/i;

export function createPageLogs(send: Send, options: () => LogOptions | undefined, network: NetworkClaims) {
  const tabs = new Map<number, TabLog>();
  const allows = (settings: LogOptions | undefined) => Array.isArray(settings?.disabledTools) && !settings.disabledTools.includes(LOGS_TOOL);
  // Saved settings are announced a moment before the worker's own copy changes. Off counts from the first of the two.
  let savedOff = false;
  const isOn = () => !savedOff && allows(options());

  /** The site a frame shows: its own, else the one that wrote it. undefined: not known. */
  function frameHost(log: TabLog, frameId: string | undefined): string | null | undefined {
    for (let id = frameId, steps = 0; id && steps < 50; steps++) {
      const frame = log.frames.get(id);
      if (!frame || !frame.url) return undefined;
      const host = siteOf(frame.url);
      if (host) return host;
      if (!frame.parentId) return frame.sessionId ? undefined : null;
      id = frame.parentId;
    }
    return undefined;
  }
  /** Chrome does not always say which frame an event is about. Then it may be about any of them. */
  function sessionHosts(log: TabLog, sessionId: string | undefined): string[] | undefined {
    const hosts = new Set<string>();
    let known = false;
    for (const [id, frame] of log.frames) {
      if (frame.sessionId !== sessionId) continue;
      const host = frameHost(log, id);
      if (host === undefined) return undefined;
      known = true;
      if (host) hosts.add(host);
    }
    return known ? [...hosts] : undefined;
  }
  const joinHosts = (...groups: (string[] | string | null | undefined)[]): string[] | undefined =>
    groups.includes(undefined) ? undefined : [...new Set(groups.flat().filter((host): host is string => !!host))];
  const frameLabel = (log: TabLog, frameId: string | undefined, host: string | null | undefined) =>
    frameId && log.top && frameId !== log.top && host ? host : undefined;

  function addMessage(log: TabLog, entry: Omit<Message, "seq" | "touched" | "count">) {
    const last = log.messages.at(-1);
    if (last && last.text === entry.text && last.label === entry.label && last.frame === entry.frame &&
        last.places[0]?.url === entry.places[0]?.url && last.places[0]?.line === entry.places[0]?.line &&
        String(last.hosts) === String(entry.hosts)) {
      last.count++;
      last.touched = ++log.seq;
      return;
    }
    const seq = ++log.seq;
    log.messages.push({ ...entry, seq, touched: seq, count: 1 });
    if (log.messages.length > MAX_MESSAGES) { log.messages.shift(); log.dropped++; }
  }
  function addRequest(log: TabLog, entry: Omit<Request, "seq" | "touched" | "id" | "level">) {
    const seq = ++log.seq;
    const request: Request = { ...entry, seq, touched: seq, id: `r${++log.requestCount}`, level: "info" };
    log.requests.push(request);
    log.byRequest.set(inSession(entry.sessionId, entry.requestId), request);
    if (log.requests.length > MAX_REQUESTS) {
      const old = log.requests.shift()!;
      const key = inSession(old.sessionId, old.requestId);
      if (log.byRequest.get(key) === old) log.byRequest.delete(key);
      log.dropped++;
    }
  }
  /** The request an event is about. Another session's request with the same id is another request, with one
   *  exception: a frame that navigates to another process is asked for in the session it leaves and answered
   *  in its new one. That is a page load still under way, whose id is its loader's, in the frame that this
   *  session now shows (or that the event names). It then belongs to the new session, body included. */
  function requestFor(log: TabLog, params: Data, sessionId: string | undefined): Request | undefined {
    const own = log.byRequest.get(inSession(sessionId, params.requestId));
    if (own) return own;
    const moved = log.requests.find((request) => request.requestId === params.requestId && request.loaderId === request.requestId && request.end === undefined && !!request.frameId &&
      (params.frameId === request.frameId || log.frames.get(request.frameId)?.sessionId === sessionId || request.askedIn === sessionId));
    if (!moved || (moved.askedIn === sessionId && params.frameId === undefined)) return moved;
    log.byRequest.delete(inSession(moved.sessionId, moved.requestId));
    moved.sessionId = sessionId;
    log.byRequest.set(inSession(sessionId, moved.requestId), moved);
    return moved;
  }
  function setFrame(log: TabLog, id: string, frame: Frame) {
    log.frames.set(id, { ...frame, url: cut(frame.url, KEPT_URL) });
    if (log.frames.size > MAX_FRAMES)
      for (const old of log.frames.keys()) if (old !== log.top && old !== id) { log.frames.delete(old); break; }
  }
  /** A frame that is gone, with the frames inside it. */
  function dropFrame(log: TabLog, id: string) {
    const gone = [id];
    for (let next = gone.pop(); next !== undefined; next = gone.pop()) {
      log.frames.delete(next);
      for (const [child, frame] of log.frames) if (frame.parentId === next) gone.push(child);
    }
  }
  function applyResponse(log: TabLog, request: Request, response: Data) {
    request.status = Number(response.status) || 0;
    request.mime = cut(response.mimeType, 100);
    if (response.fromDiskCache || response.fromPrefetchCache) request.cached = true;
    if (Number.isFinite(response.encodedDataLength)) request.size = response.encodedDataLength;
    // A service worker can answer with what it fetched elsewhere.
    if (response.url && response.url !== request.url) request.hosts = joinHosts(request.hosts, siteOf(response.url));
    request.level = request.status >= 400 ? "error" : "info";
    request.touched = ++log.seq;
  }
  function seedFrames(log: TabLog, node: Data | undefined, sessionId: string | undefined, parentId?: string) {
    const frame = node?.frame;
    if (!frame?.id) return;
    const parent = frame.parentId || parentId || log.frames.get(frame.id)?.parentId;
    setFrame(log, frame.id, { url: frame.url, parentId: parent, sessionId });
    if (!parent && !sessionId) log.top = frame.id;
    for (const child of node!.childFrames ?? []) seedFrames(log, child, sessionId, frame.id);
  }

  const handlers: Record<string, (log: TabLog, params: Data, sessionId: string | undefined, tabId: number) => void> = {
    "Runtime.executionContextCreated"(log, { context }, sessionId) {
      log.contexts.set(inSession(sessionId, context.id), {
        frameId: context.auxData?.frameId, origin: context.origin,
        // Rove's own isolated world and other extensions' content scripts are not the page.
        page: !!context.auxData?.isDefault && !OWN.test(context.origin ?? ""),
      });
    },
    "Runtime.executionContextDestroyed"(log, params, sessionId) {
      log.contexts.delete(inSession(sessionId, params.executionContextId));
    },
    "Runtime.executionContextsCleared"(log, _params, sessionId) {
      for (const key of log.contexts.keys()) if (key.startsWith(`${sessionId ?? ""}:`)) log.contexts.delete(key);
    },
    "Runtime.consoleAPICalled"(log, params, sessionId) {
      const context = log.contexts.get(inSession(sessionId, params.executionContextId));
      if (!context?.page || ["clear", "endGroup", "profile", "profileEnd"].includes(params.type)) return;
      const places = placesOf(params.stackTrace, 1);
      const host = siteOf(context.origin) ?? frameHost(log, context.frameId);
      const [level, label] = LABELS[params.type] ?? ["info", "log"];
      addMessage(log, {
        level, label, text: consoleText(params.args ?? []), places,
        hosts: joinHosts(host, siteOf(places[0]?.url)), frame: frameLabel(log, context.frameId, host),
      });
    },
    "Runtime.exceptionThrown"(log, { exceptionDetails: details }, sessionId) {
      const context = log.contexts.get(inSession(sessionId, details.executionContextId));
      if (context && !context.page) return;
      const places = placesOf(details.stackTrace, 3);
      if (!places.length && details.url) places.push({ url: cut(details.url, KEPT_URL), line: Number(details.lineNumber) + 1, column: Number(details.columnNumber) + 1 });
      if (places.some((place) => OWN.test(place.url))) return;
      const host = context ? siteOf(context.origin) ?? frameHost(log, context.frameId) : undefined;
      const thrown = details.exception ? argText(details.exception) : "";
      addMessage(log, {
        level: "error", label: "uncaught", places, exceptionId: details.exceptionId,
        text: cut(`${String(details.text ?? "").replace(/^Uncaught ?/, "")} ${thrown}`.trim() || "Uncaught error", KEPT_TEXT),
        hosts: joinHosts(host ?? (context ? host : sessionHosts(log, sessionId)), ...places.map((place) => siteOf(place.url))),
        frame: frameLabel(log, context?.frameId, host),
      });
    },
    // A rejected promise that was handled after all.
    "Runtime.exceptionRevoked"(log, params) {
      log.messages = log.messages.filter((entry) => entry.exceptionId === undefined || entry.exceptionId !== params.exceptionId);
    },
    "Log.entryAdded"(log, { entry }, sessionId) {
      // "Failed to load resource" repeats a request that is listed with its status.
      if (entry.source === "network" && entry.networkRequestId && log.byRequest.has(inSession(sessionId, entry.networkRequestId))) return;
      if (OWN.test(entry.url ?? "")) return;
      const [level, label] = LABELS[entry.level] ?? ["info", "info"];
      const places = placesOf(entry.stackTrace, 1);
      if (!places.length && entry.url && entry.lineNumber !== undefined) places.push({ url: cut(entry.url, KEPT_URL), line: Number(entry.lineNumber) + 1, column: 1 });
      addMessage(log, {
        level, label, text: cut(entry.text, KEPT_TEXT), places,
        hosts: joinHosts(sessionHosts(log, sessionId), siteOf(entry.url), siteOf(places[0]?.url)),
      });
    },
    "Page.frameAttached"(log, params, sessionId) {
      setFrame(log, params.frameId, { url: "about:blank", parentId: params.parentFrameId, sessionId });
    },
    "Page.frameNavigated"(log, { frame }, sessionId) {
      const isTop = !frame.parentId && !sessionId;
      if (isTop) {
        // A new page: only its own requests, which began before Chrome committed to it, stay.
        log.messages = [];
        log.requests = log.requests.filter((request) => request.loaderId === frame.loaderId);
        log.byRequest = new Map(log.requests.map((request) => [inSession(request.sessionId, request.requestId), request]));
        log.frames.clear();
        log.top = frame.id;
        log.dropped = 0;
        log.sawLoad = true;
      }
      setFrame(log, frame.id, { url: frame.url, parentId: frame.parentId || log.frames.get(frame.id)?.parentId, sessionId });
    },
    "Page.navigatedWithinDocument"(log, params) {
      const frame = log.frames.get(params.frameId);
      if (frame) frame.url = cut(params.url, KEPT_URL);
    },
    "Page.frameDetached"(log, params) {
      // "swap": the frame lives on in another process, under another session.
      if (params.reason !== "swap") dropFrame(log, params.frameId);
    },
    "Target.attachedToTarget"(log, params, sessionId) {
      log.parents.set(params.sessionId, sessionId);
      const id = params.targetInfo?.targetId;
      if (id) setFrame(log, id, { url: params.targetInfo.url, parentId: log.frames.get(id)?.parentId, sessionId: params.sessionId });
    },
    "Target.detachedFromTarget"(log, params, _sessionId, tabId) {
      const gone = [params.sessionId as string];
      for (let id = gone.pop(); id !== undefined; id = gone.pop()) {
        log.sessions.delete(id);
        log.parents.delete(id);
        network.forget(tabId, id);
        handlers["Runtime.executionContextsCleared"](log, {}, id, tabId);
        // A frame that went on to another session is already filed under that one, and stays.
        for (const [frameId, frame] of log.frames) if (frame.sessionId === id) log.frames.delete(frameId);
        for (const [child, parent] of log.parents) if (parent === id) gone.push(child);
      }
    },
    "Network.requestWillBeSent"(log, params, sessionId) {
      const earlier = params.redirectResponse ? requestFor(log, params, sessionId) : undefined;
      if (earlier) {
        applyResponse(log, earlier, params.redirectResponse);
        earlier.end = params.timestamp;
        earlier.redirected = true;
      }
      const url = cut(params.request?.url, KEPT_URL);
      // data: and blob: addresses never leave the page.
      if (!LISTED.test(url)) return;
      const host = siteOf(params.documentURL) ?? frameHost(log, params.frameId);
      // What a redirect asks for was written by the site before it, so every earlier stop counts. One that
      // began before Rove listened has stops nobody saw.
      const stops = params.redirectResponse ? joinHosts(earlier?.hosts, siteOf(params.redirectResponse.url)) : [];
      addRequest(log, {
        requestId: params.requestId, sessionId, askedIn: sessionId, frameId: params.frameId, loaderId: params.loaderId, url,
        method: cut(params.request?.method ?? "GET", 30), type: params.type ?? "Other", start: params.timestamp,
        hosts: joinHosts(host, siteOf(url), stops), frame: frameLabel(log, params.frameId, host),
      });
    },
    "Network.requestServedFromCache"(log, params, sessionId) {
      const request = requestFor(log, params, sessionId);
      if (request) request.cached = true;
    },
    "Network.responseReceived"(log, params, sessionId) {
      const request = requestFor(log, params, sessionId);
      if (!request) return;
      if (params.type) request.type = params.type;
      applyResponse(log, request, params.response ?? {});
    },
    "Network.loadingFinished"(log, params, sessionId) {
      const request = requestFor(log, params, sessionId);
      if (!request) return;
      request.end = params.timestamp;
      if (Number.isFinite(params.encodedDataLength)) request.size = params.encodedDataLength;
      request.touched = ++log.seq;
    },
    "Network.loadingFailed"(log, params, sessionId) {
      const request = requestFor(log, params, sessionId);
      if (!request) return;
      request.end = params.timestamp;
      const why = params.blockedReason ? `blocked: ${params.blockedReason}` : params.corsErrorStatus ? `CORS: ${params.corsErrorStatus.corsError}` : params.canceled ? "canceled" : params.errorText;
      request.error = String(why || "failed").replace(/[^\w:. -]/g, "").slice(0, 100);
      request.level = params.canceled && !params.blockedReason && !params.corsErrorStatus ? "info" : "error";
      request.touched = ++log.seq;
    },
    "Network.webSocketCreated"(log, params, sessionId) {
      // Chrome does not say which frame opened it.
      const url = cut(params.url, KEPT_URL);
      addRequest(log, { requestId: params.requestId, sessionId, url, method: "GET", type: "WebSocket", hosts: joinHosts(sessionHosts(log, sessionId), siteOf(url)) });
    },
    "Network.webSocketWillSendHandshakeRequest"(log, params, sessionId) {
      const request = requestFor(log, params, sessionId);
      if (request) request.start = params.timestamp;
    },
    "Network.webSocketHandshakeResponseReceived"(log, params, sessionId) {
      const request = requestFor(log, params, sessionId);
      if (!request) return;
      applyResponse(log, request, params.response ?? {});
      request.size = undefined;
      request.socket = "open";
    },
    "Network.webSocketFrameError"(log, params, sessionId) {
      const request = requestFor(log, params, sessionId);
      if (!request) return;
      request.error = "connection failed";
      request.level = "error";
      request.touched = ++log.seq;
    },
    "Network.webSocketClosed"(log, params, sessionId) {
      const request = requestFor(log, params, sessionId);
      if (!request) return;
      request.end = params.timestamp;
      request.socket = "closed";
      request.touched = ++log.seq;
    },
  };

  function forget(tabId: number) { tabs.delete(tabId); }
  /** The tool was switched off while attached. */
  function stop(tabId: number, log: TabLog) {
    tabs.delete(tabId);
    for (const [sessionId, session] of log.sessions) {
      void session.release?.();
      void send(tabId, "Log.disable", {}, sessionId).catch(() => {});
    }
  }
  /** Begin on one debugger session, before Runtime.enable replays what the page already logged. */
  async function start(tabId: number, sessionId?: string): Promise<void> {
    if (!isOn()) return;
    let log = tabs.get(tabId);
    if (!log) tabs.set(tabId, (log = newLog()));
    if (log.sessions.has(sessionId)) return;
    const into = log, session: { release?: () => Promise<void> } = {};
    into.sessions.set(sessionId, session);
    const current = () => tabs.get(tabId) === into && into.sessions.get(sessionId) === session;
    await Promise.all([
      // Off, or gone, by the time Chrome answers: nobody else would give this claim back.
      network.acquire(tabId, sessionId).then((release) => { if (current()) session.release = release; else return release(); }),
      send(tabId, "Log.enable", {}, sessionId),
      send(tabId, "Page.getFrameTree", {}, sessionId).then((result) => { if (current()) seedFrames(into, result?.frameTree, sessionId); }),
    ].map((job) => job.catch(() => {}))); // Logs are an extra: a failure here never costs the tab its session.
    if (tabs.get(tabId) === into && !isOn()) stop(tabId, into);
  }
  /** Settings were saved. Switching the tool off reaches tabs that sit idle, not only the next one to do something. */
  function settingsSaved(settings: LogOptions | undefined) {
    savedOff = !allows(settings);
    if (savedOff) for (const [tabId, log] of [...tabs]) stop(tabId, log);
  }
  /** Follow the switch in Settings on a tab that is already attached. */
  async function sync(tabId: number, state: { sessions: Map<string, any>; contexts: Map<string, Data>; dialog?: unknown }): Promise<void> {
    const log = tabs.get(tabId);
    if (log ? isOn() : !isOn() || state.dialog) return;
    if (log) return stop(tabId, log);
    const fresh = newLog();
    tabs.set(tabId, fresh);
    for (const [sessionId, session] of state.sessions) fresh.parents.set(sessionId, session?.parentSessionId);
    for (const [frameId, context] of state.contexts)
      fresh.contexts.set(inSession(context.sessionId, context.contextId), { frameId, page: true });
    await Promise.all([undefined, ...state.sessions.keys()].map((sessionId) => start(tabId, sessionId)));
  }
  function event(source: { tabId?: number; sessionId?: string }, method: string, params: Data) {
    const tabId = source.tabId!, log = tabs.get(tabId);
    if (!log) return;
    if (!isOn()) return stop(tabId, log);
    const handle = Object.hasOwn(handlers, method) ? handlers[method] : undefined;
    try { handle?.(log, params, source.sessionId, tabId); } catch { /* An event Chrome shaped differently is skipped, never passed on as a failure. */ }
  }

  // ---------- Reading ----------

  /** Whether the user's site rules keep an entry back. When the caller passes `refusal`, it carries the approved rule. */
  function ruleCheck(rules: SiteRule[], topUrl: string, refusal?: (url: string) => Error | undefined) {
    const approved = refusal ? undefined : ruleFor(rules, siteOf(topUrl) ?? undefined)?.pattern;
    const strict = rules.some((rule) => rule.action !== "allow");
    return (entry: Entry) => entry.hosts === undefined ? strict : entry.hosts.some((host) => {
      if (refusal) return !!refusal(`https://${host}/`);
      const rule = ruleFor(rules, host);
      return rule?.action === "block" || (rule?.action === "ask" && rule.pattern !== approved);
    });
  }
  function view(tabId: number, tabUrl: string, refusal?: (url: string) => Error | undefined) {
    const log = tabs.get(tabId);
    if (!isOn()) throw new Error(`${LOGS_TOOL} is off. The user can turn it on in Settings > Tools.`);
    if (!log) throw new Error("Rove is not collecting this tab's logs yet. If the page shows a dialog, answer it with browser_dialog, then try again.");
    const url = (log.top && log.frames.get(log.top)?.url) || tabUrl;
    let origin: string | undefined;
    try { origin = new URL(url).origin; } catch {}
    return { log, url, origin: origin === "null" ? undefined : origin, held: ruleCheck(options()?.siteRules ?? [], url, refusal) };
  }

  function list(tabId: number, tabUrl: string, args: LogArgs, refusal?: (url: string) => Error | undefined) {
    const { log, url, origin, held } = view(tabId, tabUrl, refusal);
    const denied = refusal?.(url);
    if (denied) throw denied;
    const limit = Math.min(200, Math.max(1, args.limit ?? 50));
    const wanted = args.level ? SEVERITY[args.level] : 3;
    const filter = (args.filter ?? "").trim().toLowerCase();
    const recent = [...log.messages, ...log.requests].filter((entry) => !args.sinceLast || entry.touched > log.cursor);
    // Counted before the filter: a count that moved with the filter would answer questions about what is held back.
    const open = recent.filter((entry) => !held(entry)), withheld = recent.length - open.length;
    // The filter sees only redacted text, for the same reason.
    const lines = open.filter((entry) => SEVERITY[entry.level] <= wanted).sort((a, b) => a.seq - b.seq)
      .map((entry) => ("requestId" in entry ? requestLine(entry, origin) : messageLine(entry, origin)))
      .filter((line) => !filter || line.toLowerCase().includes(filter));
    let first = lines.length, used = 0;
    while (first > 0 && lines.length - first < limit && used + lines[first - 1].length + 1 <= OUTPUT_LIMIT) used += lines[--first].length + 1;
    log.cursor = log.seq;
    const shown = lines.slice(first);
    const notes = [
      lines.length
        ? `${shown.length} of ${lines.length} ${args.sinceLast ? "new or changed " : ""}entries, oldest first.${first ? ` ${first} older ones are not shown: use filter or level, or raise limit.` : ""}`
        : `No ${args.sinceLast ? "new " : ""}entries${filter || args.level ? " match" : ""}.`,
      withheld && `${withheld} left out: they involve a site the user's rules block or ask about.`,
      log.dropped && `${log.dropped} oldest were dropped: Rove keeps ${MAX_MESSAGES} messages and ${MAX_REQUESTS} requests.`,
      !log.sawLoad && "Rove attached after this page loaded: reload it to see its earlier requests.",
    ];
    return { tabId, url: redactUrl(url), shown: notes.filter(Boolean).join(" "), logs: shown };
  }

  async function body(tabId: number, tabUrl: string, id: string, refusal?: (url: string) => Error | undefined) {
    const before = view(tabId, tabUrl, refusal);
    const denied = refusal?.(before.url);
    if (denied) throw denied;
    const request = before.log.requests.find((entry) => entry.id === id);
    if (!request) throw new Error(`No request ${id} on this page. List the requests again: they are cleared when the page navigates.`);
    if (before.held(request)) throw new Error(`Request ${id} involves a site the user's site rules block or ask about, so it is held back. Do not look for another way to read it.`);
    if (request.type === "WebSocket") throw new Error(`${id} is a WebSocket, which has no response body.`);
    if (request.redirected) throw new Error(`${id} was a redirect, which has no body. Read the request after it.`);
    if (request.error) throw new Error(`${id} failed (${request.error}), so it has no body.`);
    // Chrome keeps such a document only for a debugger that held the new process up while it attached, and Rove holds up no page.
    const notKept = `Chrome does not keep the body of ${id}: it is the document of a frame from another site. Read that frame with browser_snapshot. The requests the frame makes after it has loaded can be read here.`;
    const frame = request.loaderId === request.requestId && request.frameId ? before.log.frames.get(request.frameId) : undefined;
    // The frame can finish loading before Rove listens to its process, so the end may never be seen: do not ask to wait for it.
    if (request.end === undefined) throw new Error(frame && frame.sessionId !== request.askedIn ? notKept : `${id} has not finished yet. Try again in a moment.`);
    const about = { tabId, url: redactUrl(before.url), request: requestLine(request, before.origin) };
    const binary = { ...about, shown: `The body is ${/^[\w.+-]+\/[\w.+-]+$/.test(request.mime ?? "") ? request.mime : "binary data"}, not text, so it is not shown.`, responseBody: "" };
    if (request.mime && !TEXT_TYPES.test(request.mime) && !/^application\/octet-stream$/i.test(request.mime)) return binary;
    let result: Data;
    try {
      result = await send(tabId, "Network.getResponseBody", { requestId: request.requestId }, request.sessionId);
    } catch (error) {
      if (request.askedIn !== request.sessionId) throw new Error(notKept);
      throw new Error(`Chrome no longer has the body of ${id} (${cut(error instanceof Error ? error.message : error, 200)}). It keeps bodies up to ${sizeText(NETWORK_LIMITS.maxResourceBufferSize)}, for the current page only.`);
    }
    // The page may have moved on, or a rule may have changed, while Chrome answered.
    const after = view(tabId, tabUrl, refusal);
    const deniedAfter = refusal?.(after.url);
    if (deniedAfter) throw deniedAfter;
    if (after.log !== before.log || !after.log.requests.includes(request)) throw new Error(`The page navigated while Rove was reading ${id}, so its body is gone.`);
    if (after.held(request)) throw new Error(`Request ${id} is held back by the user's site rules.`);
    let text = String(result?.body ?? "");
    if (result?.base64Encoded) {
      if (!TEXT_TYPES.test(request.mime ?? "")) return binary;
      text = new TextDecoder().decode(Uint8Array.from(atob(text), (char) => char.charCodeAt(0)));
    }
    // Redacted whole, then cut, so the cut cannot leave half a secret that no longer looks like one.
    const clean = redactText(text);
    return {
      ...about,
      shown: clean.length > OUTPUT_LIMIT ? `The first ${OUTPUT_LIMIT} of ${clean.length} characters of the body.` : clean ? `The whole body, ${clean.length} characters.` : "The body is empty.",
      responseBody: clean.slice(0, OUTPUT_LIMIT),
    };
  }
  /** What is held for a tab besides its entries, for tests. undefined: nothing is. */
  function sizes(tabId: number) {
    const log = tabs.get(tabId);
    return log && { frames: log.frames.size, contexts: log.contexts.size, sessions: log.sessions.size };
  }
  async function read(tabId: number, tabUrl: string, args: LogArgs = {}, refusal?: (url: string) => Error | undefined) {
    return args.requestId ? body(tabId, tabUrl, args.requestId, refusal) : list(tabId, tabUrl, args, refusal);
  }
  return { start, sync, settingsSaved, event, forget, read, sizes };
}
