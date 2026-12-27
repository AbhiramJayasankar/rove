// What a benchmark task is made of, and the helpers its little site is written with.

export type Recorded = {
  /** Every page or file the site served, by path under /t/<id>/, in order. */
  hits: string[];
  /** Every form or request sent to /t/<id>/submit, in order. A field sent twice is a list. */
  posts: Record<string, any>[];
  /** What a task's own server code keeps for itself and its check. New for every run. */
  state: Record<string, any>;
};

/** An element as the oracle names it: its accessible name, and more only where the name is not enough. */
export type At = {
  name: string;
  role?: string;
  /** Which of several elements with exactly this name, from 0. */
  nth?: number;
  /** The frame it is in: true for the page's only child frame, or part of the frame's address. */
  frame?: boolean | string;
};
export type Step =
  /** `cross` opens the path on the task's other site (see `pages`). */
  | { tool: "navigate"; path: string; cross?: boolean; direction?: never }
  | { tool: "navigate"; direction: "back" | "forward" | "reload"; path?: never }
  | { tool: "snapshot"; frame?: boolean | string; textOffset?: number; textLimit?: number }
  | { tool: "screenshot" }
  | ({ tool: "click" | "hover"; button?: "left" | "middle" | "right" } & At)
  | { tool: "click"; x: number; y: number; button?: "left" | "middle" | "right" }
  | ({ tool: "type"; text: string; clear?: boolean } & At)
  | ({ tool: "select"; values: string[] } & At)
  | { tool: "fill"; fields: [string, string | boolean][]; frame?: boolean | string }
  | { tool: "drag"; from: At; to: At }
  | { tool: "drag"; fromX: number; fromY: number; toX: number; toY: number; steps?: number }
  | { tool: "key"; key: string }
  | { tool: "scroll"; deltaY?: number; x?: number; y?: number; until?: string }
  /** Scroll and read again until the element is listed. */
  | ({ tool: "seek"; deltaY: number } & At)
  | { tool: "wait"; ms: number }
  | { tool: "wait_for"; text?: string; textGone?: string }
  | { tool: "dialog"; accept: boolean; promptText?: string }
  | { tool: "downloads" }
  | { tool: "save_file"; filename: string; content: string }
  | { tool: "webmcp"; name: string; input: Record<string, unknown> }
  /** Starts a sub-session with this prompt. Its route is in the task's `subs`. */
  | { tool: "start_session"; prompt: (origin: string) => string }
  /** Waits until the sub-sessions have ended. */
  | { tool: "wait_sessions" }
  /** The final answer. `seen` must be in something a tool returned, so the route proves the page can be read. */
  | { tool: "answer"; text: string; seen?: string };

export type SiteRequest = { path: string; method: string; query: URLSearchParams; body: Record<string, any>; origin: string; cross: string };
export type Reply =
  | string
  | {
      body?: string;
      status?: number;
      type?: string;
      headers?: Record<string, string>;
      /** Milliseconds before the reply is sent. */
      delay?: number;
      /** Never reply: the request stays open until the tab is closed. */
      hang?: true;
    };

/** An outcome that looks close to right and must not pass. */
export type Wrong = { what: string; hits?: string[]; posts?: Record<string, any>[]; state?: Record<string, any>; answer?: string };

export type BenchTask = {
  id: string;
  /** What it tests, for the report. */
  tests: string;
  prompt: (origin: string) => string;
  /** Pages by path under /t/<id>/. "" is the start page. `cross` is the same server under another site. */
  pages?: (origin: string, cross: string) => Record<string, string>;
  /** Server code for what a fixed page cannot do. Undefined falls back to `pages`, then to the thank-you page for "submit". */
  serve?: (request: SiteRequest, recorded: Recorded) => Reply | undefined;
  check: (recorded: Recorded, answer: string) => boolean;
  wrong?: Wrong[];
  oracle: Step[];
  /**
   * Routes of the sub-sessions the oracle route starts, each under a phrase that is in that session's
   * prompt and not in the task's own. The oracle follows the route whose phrase it finds.
   */
  subs?: Record<string, Step[]>;
  /**
   * A fair route that Rove itself gets wrong today, while `oracle` takes care to avoid the problem. It is
   * run after the oracle route and reported, never required, so a fix shows up as "works now".
   */
  knownProblem?: { what: string; route: Step[] };
};

export const html = (title: string, body: string) =>
  `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title><style>body{font:16px system-ui;margin:0;padding:24px;max-width:900px}button,input,select,textarea{font:inherit;padding:6px;margin:4px}table{border-collapse:collapse}td,th{border:1px solid #ccc;padding:4px 8px}</style></head><body>${body}</body></html>`;
export const post = (id: string, fields: string, extra = "") =>
  `<form method="post" action="/t/${id}/submit" ${extra}>${fields}</form>`;
export const json = (value: unknown, delay?: number): Reply => ({ body: JSON.stringify(value), type: "application/json", ...(delay ? { delay } : {}) });
/** Where the browser goes after a form was accepted. */
export const goTo = (location: string): Reply => ({ status: 303, headers: { location } });

/** Page script written as a real function, so it is type-checked. It sees only its argument and the page. */
export const script = <T,>(run: (data: T) => void, data?: T) =>
  `<script>(${run.toString()})(${(JSON.stringify(data) ?? "").replace(/</g, "\\u003c")})</script>`;

/** The part of an answer that counts when the task asks for a last line "Answer: ...", without Markdown marks. */
export const final = (answer: string) => {
  const plain = answer.replace(/[*_`]/g, "");
  return (plain.match(/^.*answer\s*:\s*(.+)$/gim)?.at(-1)?.replace(/^.*answer\s*:\s*/i, "") ?? plain).trim();
};
export const ANSWER_LINE = "End your reply with a line that reads \"Answer: \" and then just";
