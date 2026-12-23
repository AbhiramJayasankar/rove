import type { PeerMessage } from "./peers";
export type JsonSchema = Record<string, unknown>;
/** One step of a user-defined reasoning control. `body` is a JSON object merged into the request. */
export interface ReasoningLevel {
  value: string;
  label: string;
  body: string;
}
/** Per-model choices that replace or refine what the endpoint advertises. */
export interface ModelOverride {
  /** "on" always sends images, "off" never does; absent follows the endpoint. */
  images?: "on" | "off";
  /** Levels, lowest first, replacing the endpoint's reasoning control. */
  reasoning?: ReasoningLevel[];
}
export interface ModelInfo {
  providerId?: string;
  providerName?: string;
  id: string;
  name: string;
  owner?: string;
  contextWindow?: number;
  maxInputTokens?: number;
  maxOutputTokens?: number;
  supportsTools?: boolean;
  supportsVision?: boolean;
  /** What the endpoint said before any user override was applied. */
  endpointVision?: boolean;
  override?: ModelOverride;
  customReasoning?: ReasoningLevel[];
  inputModalities?: string[];
  outputModalities?: string[];
  supportedParameters?: string[];
  reasoningFormat?:
    | "reasoning_effort"
    | "thinking"
    | "enable_thinking"
    | "reasoning";
  reasoningEfforts?: string[];
  reasoningAliases?: Record<string, string>;
  reasoningToggle?: boolean;
  capabilitySources?: string[];
  outputTokenParameter?: "max_tokens" | "max_completion_tokens";
  free: boolean;
  pricing?: Record<string, unknown>;
  metadata: Record<string, any>;
  source: string;
  fetchedAt: string;
  workingInputBudget?: number;
  workingMaxImages?: number;
}
export interface Settings {
  baseUrl: string;
  model: string;
  systemPrompt: string;
  /** Standing notes appended to the instructions of every task. */
  memory: string;
  /** Per-site overrides of the approval mode. A rule for a host also covers its subdomains. */
  siteRules: { pattern: string; action: "allow" | "ask" | "block" }[];
  /** Model turns per task; 0 means no limit. */
  maxSteps: number;
  /** Whether Rove can start, search, read, message, wait for, and stop other sessions. */
  orchestration: boolean;
  /** Sessions that may work at the same time (1 to 20). */
  maxAtOnce: number;
  /** Sessions that may be started for one message of the user's across the whole tree. 0: no limit. */
  maxSessions: number;
  /** How often messages may set a finished session going again. 0: no limit. */
  maxSessionRestarts: number;
  contextWindow: number;
  contextMode: "auto";
  maxOutputTokens: number;
  maxImages: number;
  reasoningEffort: string;
  reasoningFormat: "auto";
  stream: boolean;
  modelTimeoutSeconds: number;
  approvalMode: "always" | "risky" | "never";
  vision: boolean;
  disabledTools: string[];
  /** Set by the agent, never saved: the tools for other sessions that this one has a use for now. */
  familyTools?: string[];
  /** Which tools added after the first release and off by default `disabledTools` already accounts for.
   *  A list saved before one existed gets it switched off once (extension-src/validation.ts). */
  toolDefaults: number;
  /** Open and drive tabs without switching to them, so the user can keep working elsewhere. */
  backgroundTabs: boolean;
  /** Collect the tabs Rove opens in one Chrome tab group per task. */
  groupTabs: boolean;
  /** Carry on if the user closes Chrome's "started debugging this browser" bar; Rove reconnects on its next action. */
  keepGoingOnBarClose: boolean;
  /** Summarize a long chat with the model when it nears the context limit. */
  autoCompact: boolean;
  /** Before a task that acted on pages is reported done, check the answer against the evidence with one short request. */
  checkAnswers: boolean;
  /** Which search API the web_search tool uses; "off" hides the tool. Keys are stored separately. */
  webSearch: "off" | "exa" | "tavily" | "parallel";
  /** Let MCP clients (Claude Code and others) connect through Rove's MCP server. Off by default. */
  mcpEnabled: boolean;
  /** Connected apps may use the browser tools themselves. */
  mcpBrowserTools: boolean;
  /** Connected apps may hand whole tasks to Rove's own model. */
  mcpRunTasks: boolean;
}
export interface TabInfo {
  id: number;
  title: string;
  url: string;
  active?: boolean;
  windowId?: number;
  /** Relative to the requesting task; manual callers see any active lease as busy. */
  busyWithAnotherTask?: boolean;
}
export interface BridgeStatus {
  connected: boolean;
  browser?: string;
  tabs: TabInfo[];
}
export interface ToolDefinition {
  name: string;
  description: string;
  parameters: JsonSchema;
  risk: "read" | "write" | "danger";
}
export type RunStatus =
  | "queued"
  | "running"
  | "awaiting_approval"
  | "completed"
  | "failed"
  | "stopped";
export type MessageAttachment = {
  name: string;
  mime: string;
  size: number;
} & (
  | { kind: "image"; dataUrl: string }
  | { kind: "text"; text: string }
);
export interface RunEvent {
  id: number;
  time: string;
  type: string;
  data: Record<string, any>;
}
/** A message sent while a task runs: for before its next step, or for when it is done. */
export type WaitingMessage = { id: string; message: string; when: "now" | "next" };
/** A tab a task has worked in, with what it showed last. */
export type RunTab = { tabId: number; title: string; url: string };
export interface RunRecord {
  /** The tabs it has worked in, in the order it came to them, and the one it used last. */
  tabs?: RunTab[];
  currentTab?: number;
  /** When the message it works on, or worked on last, was sent. */
  turnAt?: string;
  /** It ended and stays in the panel's list of sessions until the user dismisses it. */
  listed?: boolean;
  /** "sub": nested under its main session, reports back; "separate": stands alone. */
  kind?: "sub" | "separate";
  /** What the session that started this one calls it: "s1", "s1.1", "x1". */
  handle?: string;
  /** The last number given to a session it started, for each kind. */
  lastHandle?: { sub?: number; separate?: number };
  /** How many sessions it has started (legacy/counter). */
  started?: number;
  /** Session IDs that receive this session's next result. */
  reportTo?: string[];
  /** Session IDs this queued session waits for before starting. */
  after?: string[];
  /** Nesting depth of a sub-session (0 when absent or separate). */
  level?: number;
  /** Messages not delivered to this session yet. */
  mail?: PeerMessage[];
  /** Copied conversation text from the session that started this one. */
  brief?: string;
  /** Model id chosen when starting this session. */
  modelChoice?: string;
  /** Effective approval mode floor for this session (never looser than starter's). */
  approvalMode?: Settings["approvalMode"];
  /** Set while the session waits for the user to approve an action or answer a question. */
  asks?: { id: string; kind: "approval" | "question"; text: string };
  /** Set when the user stopped it by hand: other sessions leave it alone then. */
  endedBy?: "user" | "restart";
  /** What it did among sessions since the user last wrote in it. */
  auto?: { started: number; woken: number };
  /** The task that started this one, when the user asked it to. */
  startedBy?: string;
  /** It ended and nobody has looked at it yet. */
  unseen?: boolean;
  /** Its result goes to a connected app, not to the user: it never counts as unseen. */
  quiet?: boolean;
  revision?: number;
  /** Set on summaries, which omit events: the newest stored event, so clients can detect gaps. */
  lastEventId?: number;
  id: string;
  prompt: string;
  status: RunStatus;
  createdAt: string;
  updatedAt: string;
  events: RunEvent[];
}
export interface Approval {
  id: string;
  tool: string;
  args: Record<string, unknown>;
}
export interface AppState {
  providers: { id: string; name: string; baseUrl: string; model: string; hasApiKey: boolean }[];
  activeProviderId: string;
  modelInfo?: ModelInfo | null;
  settings: Settings;
  hasApiKey: boolean;
  /** Which web search APIs have a saved key. */
  searchKeys?: Partial<Record<"exa" | "tavily" | "parallel", boolean>>;
  bridge: BridgeStatus;
  runs: RunRecord[];
  activeRunId: string | null;
  activeRunIds: string[];
  tools: ToolDefinition[];
  /** Scheduled tasks, soonest first is up to the UI. */
  schedules?: import("../extension-core/schedule").Schedule[];
  /** Connected apps (MCP): whether Rove is connected to its MCP server, and what used it lately. */
  mcp?: { connected: boolean; clients: string[]; activity: { client: string; tool: string; at: number; ok: boolean; error?: string }[] };
  /** Chrome tab ID -> the chat the side panel shows on that tab; "" means a fresh chat. Cleared when Chrome restarts. */
  tabChats?: Record<string, string>;
  /** Estimated tokens a new chat starts with: the system message and the tool definitions. */
  contextBaseline?: number;
}
export interface BrowserTransport {
  execute(
    action: string,
    args: Record<string, any>,
    signal?: AbortSignal,
  ): Promise<any>;
  status(): BridgeStatus;
}
