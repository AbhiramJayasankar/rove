import { useFamily } from "./SessionLinks";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useMemo,
  type Dispatch,
  type SetStateAction,
} from "react";
import {
  AlignLeft,
  Brain,
  ShieldCheck,
  Eye,
  Search,
  ArrowUp,
  Check,
  Code2,
  FileText,
  ScanSearch,
  Globe,
  ListEnd,
  LoaderCircle,
  Maximize2,
  Monitor,
  RefreshCw,
  Square,
  X,
} from "lucide-react";
import ModelPicker from "./ModelPicker";
import UsageRing from "./UsageRing";
import ShortcutMenu, { shortcutMatches, slashQuery } from "./ShortcutMenu";
import AttachButton from "./AttachButton";
import Tooltip from "./Tooltip";
import { ToolDetails } from "./toolInfo";
import { attachmentPayload, type Attachment } from "./attachments";
import { shortcutText, useShortcuts, type Shortcut } from "./shortcuts";

const COMPACT_ID = "rove:compact";
import VoiceInput from "./VoiceInput";
import Conversation, { type ConversationHandle } from "./Conversation";
import ChoiceMenu from "./ChoiceMenu";
import {
  reasoningOptions,
  resolvedReasoningEffort,
} from "../shared/capabilities";
import { TraceView } from "./ExecutionLog";
import { RunImage } from "./RunImage";
import { downloadText } from "./transport";
import { runToMarkdown } from "../shared/markdown";
import type { AppState, RunRecord, Settings, WaitingMessage } from "../shared/types";
import WaitingMessages from "./WaitingMessages";
import { api, json, toolTitle, type Action, type Page, type Shot } from "./ui";
import { useT } from "./i18n";
import { announce, runAnnouncement, type RunPhase } from "./a11y";
import { useStable } from "./fill";
import { lastTabOf, chatTabChange, type ChatTarget } from "./homeTab";
import { scanTabShots } from "./events";
type Props = {
  newChatVersion: number;
  state: AppState;
  setState: Dispatch<SetStateAction<AppState | null>>;
  run?: RunRecord;
  /** The newest events of a long chat whose events are still being read. */
  chatEnd?: RunRecord;
  activeRun?: RunRecord;
  busy: boolean;
  pending: string;
  action: Action;
  setPage: (page: Page) => void;
  selectRun: (id: string) => void;
  mergeRun: (run: RunRecord) => void;
  streamConnected: boolean;
  changeApprovalMode: (mode: Settings["approvalMode"]) => Promise<void>;
  approvalMode: Settings["approvalMode"];
  visible: boolean;
  /** In the side panel: the tab beside it (null when none). Undefined in a full-page Rove tab. */
  homeTab?: number | null;
};
/** Grow the prompt box with its text, up to 120 px. */
function fitPrompt(input: HTMLTextAreaElement) {
  input.style.height = "auto";
  input.style.height = Math.min(input.scrollHeight, 120) + "px";
}
export default function Workbench({
  newChatVersion,
  state,
  setState,
  run,
  chatEnd,
  activeRun,
  busy,
  pending,
  action,
  setPage,
  selectRun,
  mergeRun,
  streamConnected,
  changeApprovalMode,
  approvalMode,
  visible,
  homeTab,
}: Props) {
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const t = useT();
  const [attachDrafts, setAttachDrafts] = useState<Record<string, Attachment[]>>({});
  const [attachError, setAttachError] = useState("");
  // An unsent message for a new chat belongs to the tab it was typed beside.
  const draftId = run?.id || (homeTab === undefined ? "new" : `new:${homeTab}`);
  const prompt = drafts[draftId] || "";
  const setPrompt = (value: string) =>
    setDrafts((previous) => ({ ...previous, [draftId]: value }));
  const attachments = attachDrafts[draftId] || [];
  const setAttachments = (items: Attachment[]) =>
    setAttachDrafts((previous) => ({ ...previous, [draftId]: items }));
  const tabs = useMemo(
    () =>
      state.bridge.tabs.filter((tab) => {
        try {
          const url = new URL(tab.url);
          return ["http:", "https:", "file:"].includes(url.protocol);
        } catch {
          return false;
        }
      }),
    [state.bridge.tabs],
  );
  const isOpen = (id: number | null | undefined): id is number =>
    typeof id === "number" && tabs.some((tab) => tab.id === id);
  const [tabId, setTabId] = useState<number | undefined>(
    isOpen(homeTab) ? homeTab : tabs.find((t) => t.active)?.id || tabs[0]?.id,
  );
  const [manualShot, setManualShot] = useState<Shot | null>(null);
  useEffect(() => {
    if (newChatVersion) {
      // A new chat in the side panel works on the tab beside it; elsewhere it opens a new tab.
      setTabId(isOpen(homeTab) ? homeTab : undefined);
      setManualShot(null);
      followsBrowser.current = false;
      pickedTab.current = false;
    }
  }, [newChatVersion]);
  const priorTarget = useRef<ChatTarget | undefined>(undefined);
  useEffect(() => {
    const next = {runId:run?.id,homeTab,loaded:!!run?.events.length};
    const target = chatTabChange(priorTarget.current,next,lastTabOf(run?.events),pickedTab.current,isOpen);
    priorTarget.current = next;
    if (!target.change) return;
    setTabId(target.tabId);
    if (target.reset) { setManualShot(null); pickedTab.current = false; }
  }, [run?.id, homeTab, run?.events.length]);
  // A new tab becomes usable only once it leaves the New Tab page. Until the user picks a tab
  // themselves, a fresh chat then targets the page beside the panel.
  const pickedTab = useRef(false);
  const homeOpen = isOpen(homeTab);
  useEffect(() => {
    if (homeOpen && !run && tabId === undefined && !pickedTab.current) setTabId(homeTab!);
  }, [homeOpen]);
  const [snapshot, setSnapshot] = useState<unknown>(null);
  const [activityView, setActivityView] = useState<"activity" | "trace">(
    "activity",
  );
  const [mobileView, setMobileView] = useState<"task" | "browser">("task");
  const scrollRef = useRef<HTMLDivElement>(null);
  const promptRef = useRef<HTMLTextAreaElement>(null);
  const [voiceBusy, setVoiceBusy] = useState(false);
  const shortcuts = useShortcuts();
  const [shortcutIndex, setShortcutIndex] = useState(0);
  const [slashDismissed, setSlashDismissed] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);
  const conversationRef = useRef<ConversationHandle>(null);
  /** What the boxes hold now, for calls that began with something else in it; and the message being started. */
  const latest = useRef(drafts);
  latest.current = drafts;
  const starting = useRef("");
  const family = useFamily(run, state.runs);
  const opener = useRef(selectRun);
  opener.current = selectRun;
  const openSession = useRef((id: string) => opener.current(id)); // The same function between renders.
  const [retryEditRequested, setRetryEditRequested] = useState(false);
  useEffect(() => {
    if (retryEditRequested && activityView === "activity") {
      conversationRef.current?.editLatest();
      setRetryEditRequested(false);
    }
  }, [retryEditRequested, activityView]);
  const follows = useRef(true);
  const followsBrowser = useRef(true);
  // Another chat opens at its end. Known before it renders, as that decides what it renders first.
  const followed = useRef(run?.id);
  if (followed.current !== run?.id) {
    followed.current = run?.id;
    follows.current = true;
  }
  const browserRef = useRef<HTMLElement>(null);
  // Newest screenshot of each tab, from every chat this page has loaded. Chats that are not shown
  // drop their events, so remember where their screenshots are (a few numbers each, no pictures).
  const tabShots = useRef(new Map<number | "any", Shot & { time: string }>());
  const scanned = useRef(new Map<string, { revision: number; id: number }>());
  const lastShot = useMemo(() => {
    scanTabShots(state.runs, scanned.current, tabShots.current);
    let shot: (Shot & { time: string }) | undefined;
    let count = 0;
    for (const e of run?.events ?? []) {
      if (e.type !== "screenshot") continue;
      count++;
      shot = { ...(e.data as Shot), runId: run!.id, eventId: e.id, time: e.time };
    }
    return { shot, count };
  }, [state.runs, run]);
  const runShot = lastShot.shot;
  const shots = { length: lastShot.count };
  const previousShot = tabShots.current.get(tabId ?? "any");
  const shot =
    manualShot ||
    (runShot && (!tabId || !runShot.tabId || runShot.tabId === tabId)
      ? runShot
      : previousShot);
  // A tab a running task is working in cannot be captured by hand (the task holds it). Its screenshots
  // arrive after every action, so the preview shows the newest one instead of failing.
  const workingRun = tabId !== undefined ? state.tabChats?.[String(tabId)] : undefined;
  const tabBusy = !!workingRun && state.activeRunIds.includes(workingRun);
  /** What the conversation shows. */
  const chat = chatEnd ?? run;
  // Why a chat stopped, when it was not the person's own Stop.
  const stopMessage = run?.status === "stopped"
    ? chat!.events.findLast((e) => e.type === "status" && e.data.status === "stopped")?.data.message
    : undefined;
  const stopReason = typeof stopMessage === "string" && stopMessage !== "Stopped by the user." ? stopMessage : "";
  const pause = (run?.events || [])
    .findLast((e) =>
      [
        "approval_required",
        "approval_decision",
        "user_question",
        "user_reply",
      ].includes(e.type),
    );
  const approval =
    run?.status === "awaiting_approval" && pause?.type === "approval_required"
      ? pause
      : undefined;
  const question =
    run?.status === "awaiting_approval" && pause?.type === "user_question"
      ? pause
      : undefined;
  useEffect(() => {
    if (question) {
      follows.current = true;
      setMobileView("task");
      setActivityView("activity");
    }
  }, [question?.id]);
  // Short news for screen readers: the chat itself is not a live region, or every streamed word would be read out.
  const phase = useRef<RunPhase>({});
  useEffect(() => {
    const next: RunPhase = {
      runId: run?.id,
      status: run?.status,
      pause: approval ? "approval" : question ? "question" : undefined,
      pauseId: (approval ?? question)?.id,
    };
    const news = runAnnouncement(phase.current, next);
    phase.current = next;
    if (news) announce(t(news));
  }, [run?.id, run?.status, approval?.id, question?.id]);
  // A control that goes away with focus in it (an approval, a question, a dismissed session) leaves the
  // keyboard on the page itself; the message box takes it, so a keyboard user can carry on.
  const lastFocus = useRef<HTMLElement | null>(null);
  const shown = useRef(visible);
  shown.current = visible;
  const rescueFocus = useStable(() => {
    const lost = lastFocus.current;
    if (!shown.current || !lost || lost.isConnected) return;
    if (document.activeElement && document.activeElement !== document.body) return;
    if (document.querySelector("dialog[open]")) return;
    lastFocus.current = null;
    promptRef.current?.focus();
  });
  useEffect(() => {
    const track = (event: FocusEvent) => {
      if (event.target instanceof HTMLElement) lastFocus.current = event.target;
    };
    const check = () => setTimeout(rescueFocus, 0);
    document.addEventListener("focusin", track);
    document.addEventListener("focusout", check);
    return () => {
      document.removeEventListener("focusin", track);
      document.removeEventListener("focusout", check);
    };
  }, []);
  useEffect(() => rescueFocus());
  useEffect(() => {
    const input = promptRef.current;
    if (input) fitPrompt(input);
  }, [prompt, visible]);
  // A side panel reopened mid-task lays out at a narrow width first, so the box measured then is far
  // too tall (the placeholder wraps). Measure again whenever the box's width changes.
  useEffect(() => {
    const input = promptRef.current;
    if (!input || typeof ResizeObserver === "undefined") return;
    let width = input.clientWidth;
    const observer = new ResizeObserver(() => {
      if (input.clientWidth === width) return;
      width = input.clientWidth;
      fitPrompt(input);
    });
    observer.observe(input);
    return () => observer.disconnect();
    // The box can mount after the panel does (while the chat loads); attach once it exists.
  }, [promptRef.current]);
  const slash = slashQuery(prompt);
  // Rove's own commands come before saved prompts in the "/" menu.
  const commands: Shortcut[] = run
    ? [{ id: COMPACT_ID, name: "compact", prompt: t("Summarize this chat to free up context. Add instructions after it to steer the summary.") }]
    : [];
  const menuItems = commands.length ? [...commands, ...shortcuts] : shortcuts;
  const slashMatches = slash === null ? [] : shortcutMatches(menuItems, slash);
  const slashOpen = slash !== null && !slashDismissed;
  const slashMenuId = useId();
  useEffect(() => {
    setShortcutIndex(0);
    if (slash === null) setSlashDismissed(false);
  }, [slash]);
  function pickShortcut(shortcut: Shortcut) {
    setPrompt(shortcut.id === COMPACT_ID ? "/compact " : shortcutText(shortcut));
    setSlashDismissed(true);
    requestAnimationFrame(() => promptRef.current?.focus());
  }
  const reasoningChoices = reasoningOptions(state.settings, state.modelInfo);
  async function runOptions(options: Partial<Settings> & { providerId?: string }) {
    await action("run-options", async () => {
      const result = await api<{ settings: Settings; hasApiKey: boolean }>(
        "/api/run-options",
        { method: "PUT", body: json(options) },
      );
      setState((old) => (old ? { ...old, ...result } : old));
    });
  }
  async function stopRun() {
    if (!activeRun) return;
    await action("stop", () =>
      api(`/api/runs/${activeRun.id}/stop`, { method: "POST" }),
    );
  }
  useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (
        event.key === "Escape" &&
        activeRun &&
        !document.querySelector("dialog[open]")
      ) {
        event.preventDefault();
        void stopRun();
      }
    };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [activeRun?.id]);
  useEffect(() => {
    if (tabId !== undefined && !tabs.some((t) => t.id === tabId))
      setTabId(isOpen(homeTab) ? homeTab : homeTab === undefined ? tabs.find((t) => t.active)?.id || tabs[0]?.id : undefined);
  }, [state.bridge.tabs, tabId]);
  useEffect(() => {
    setManualShot(null);
    setSnapshot(null);
    follows.current = true;
    followsBrowser.current = true;
  }, [run?.id]);
  useEffect(() => {
    setManualShot(null);
    if (!followsBrowser.current || pickedTab.current) return;
    const worked = homeTab !== undefined ? lastTabOf(run?.events) : undefined;
    if (isOpen(worked)) setTabId(worked);
    else if (isOpen(runShot?.tabId)) setTabId(runShot!.tabId);
  }, [shots.length, run?.id]);
  useLayoutEffect(() => {
    if (follows.current && scrollRef.current)
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
  }, [chat?.events.length, activityView, visible]);
  async function startRun(message = prompt, editMessageId?: number) {
    if (!message.trim()) return false;
    let saved = false;
    // New Tab beside Chrome's empty New Tab page: Rove may use that tab rather than open another.
    // The worker checks the tab is still empty before using it.
    const reuse = tabId === undefined && typeof homeTab === "number" ? { reuseTabId: homeTab } : {};
    starting.current = message.trim();
    await action("run", async () => {
      const created = await api<RunRecord>(
        run ? `/api/runs/${run.id}/messages` : "/api/runs",
        {
          method: "POST",
          body: json(
            run
              ? {
                  message: message.trim(),
                  tabId: tabId ?? null,
                  ...reuse,
                  editMessageId,
                  ...(editMessageId === undefined && attachments.length ? { attachments: attachmentPayload(attachments) } : {}),
                }
              : {
                  prompt: message.trim(),
                  tabId: tabId ?? null,
                  ...reuse,
                  ...(attachments.length ? { attachments: attachmentPayload(attachments) } : {}),
                },
          ),
        },
      );
      mergeRun(created);
      selectRun(created.id);
      // What was typed since goes on being a draft.
      if (editMessageId === undefined && (latest.current[draftId] ?? "").trim() === message.trim()) {
        setPrompt("");
        setAttachments([]);
      }
      setAttachError("");
      setManualShot(null);
      setMobileView("task");
      saved = true;
    });
    return saved;
  }
  // "/compact [instructions]": the model summarizes the chat so far (see extension-core/compaction.ts).
  // While Rove is working, the summary is made before its next step.
  async function compactChat(instructions?: string) {
    await action("compact", async () => {
      if (!run) throw new Error(t("Start a chat before compacting it."));
      const result = await api<RunRecord | { queued: true }>(`/api/runs/${run.id}/compact`, {
        method: "POST",
        body: json(instructions?.trim() ? { instructions: instructions.trim() } : {}),
      });
      if ("id" in result) mergeRun(result);
      setPrompt("");
      follows.current = true;
    });
  }
  const compactCommand = /^\/compact(?:\s+([\s\S]*))?$/i.exec(prompt.trim());
  /** A message while Rove works: for its next step, or for when it is done. */
  async function sendDuring(when: "now" | "next") {
    const message = prompt.trim();
    if (!run || !message) return;
    await action("send", async () => {
      const result = await api<{ id?: string; ended?: true }>(`/api/runs/${run.id}/send`, {
        method: "POST",
        body: json({ message, when, ...(attachments.length ? { attachments: attachmentPayload(attachments) } : {}) }),
      });
      // The task ended while the message was on its way: it is an ordinary follow-up in that same chat then.
      if (result.ended)
        mergeRun(await api<RunRecord>(`/api/runs/${run.id}/messages`, {
          method: "POST",
          body: json({ message, tabId: tabId ?? null, ...(attachments.length ? { attachments: attachmentPayload(attachments) } : {}) }),
        }));
      if ((latest.current[draftId] ?? "").trim() !== message) return;
      setPrompt("");
      setAttachments([]);
      follows.current = true;
    });
  }
  const changeWaiting = (id: string, change: "remove" | "now") =>
    void action("waiting", async () => {
      await api(`/api/runs/${run!.id}/waiting`, { method: "POST", body: json({ id, change }) });
    });
  const waitingMessages: WaitingMessage[] = busy ? chat!.events.findLast((event) => event.type === "waiting_messages")?.data.items ?? [] : [];
  // Messages the task never got to come back to the box, to be sent or changed.
  const ending = run && !busy ? run.events.findLast((event) => event.type === "status") : undefined;
  useEffect(() => {
    const unsent: string[] = ending?.data.unsent ?? [], key = `rove.givenBack:${run?.id}:${ending?.id}`;
    try {
      // Once only: what the user then did with them counts, also after a look at another chat.
      if (!unsent.length || sessionStorage.getItem(key)) return;
      sessionStorage.setItem(key, "1");
    } catch { return; }
    setPrompt([...unsent, prompt.trim()].filter(Boolean).join("\n\n"));
  }, [run?.id, ending?.id]);
  // Also in the moment after a task was started, while its start is still being confirmed.
  const canSendDuring = busy && !question && !!prompt.trim() && (!pending || (pending === "run" && prompt.trim() !== starting.current)) && !compactCommand;
  function submit() {
    if (canSendDuring) void sendDuring("now");
    else if (compactCommand && !pending) void compactChat(compactCommand[1]);
    else if (question && prompt.trim() && !pending) void answerQuestion();
    else if (canRun) startRun();
  }
  async function capture(inspect = false) {
    if (tabBusy) return;
    await action(inspect ? "snapshot" : "screenshot", async () => {
      const result = await api<any>("/api/browser", {
        method: "POST",
        body: json({
          action: inspect ? "browser_snapshot" : "browser_screenshot",
          args: { tabId },
        }),
      });
      if (inspect) setSnapshot(result);
      else {
        if (!result.dataUrl) throw new Error("No screenshot returned.");
        setManualShot(result);
      }
    });
  }
  // While Rove waits on a question, the main box answers it too, so a reply typed there is not lost.
  async function answerQuestion() {
    if (!run || !question) return;
    const message = prompt.trim();
    await action("reply", async () => {
      await api(`/api/runs/${run.id}/reply`, { method: "POST", body: json({ message }) });
      setPrompt("");
    });
  }
  // The chat and the trace render only when what they show changes: what they are given has to stay
  // the same while someone types.
  const editMessage = useStable((id: number, message: string) => startRun(message, id));
  const reply = useStable((message: string) =>
    action("reply", async () => {
      await api(`/api/runs/${run!.id}/reply`, {
        method: "POST",
        body: json({ message }),
      });
    }),
  );
  const exportMarkdown = useStable(() => {
    void action("export-markdown", async () => {
      const record = await api<RunRecord>(`/api/runs/${run!.id}?compact=1`);
      await downloadText(
        runToMarkdown(record, (name, args) => toolTitle(name, args, t), { app: "Rove", version: __APP_VERSION__ }),
        `rove-chat-${record.id.slice(0, 8)}.md`,
        "text/markdown",
      );
    });
  });
  const exportRun = useStable(() => {
    void action("export-run", async () => {
      const record = await api<string>(
        `/api/runs/${run!.id}/export`, { rawJson: true },
      );
      await downloadText(record, `rove-run-${run!.id}.json`, "application/json");
    });
  });
  const selectModel = useStable((model: string, _context?: number, providerId?: string) => runOptions({ model, providerId }));
  const compactNow = useStable(() => void compactChat());
  const canRun =
    !!prompt.trim() &&
    !!state.settings.model &&
    !busy &&
    !voiceBusy &&
    !pending;
  return (
    <div className={`workspace view-${mobileView}`}>
      <div className="context-strip">
        <ChoiceMenu
          className="target-picker"
          label={t("Chrome tab")}
          icon={<Globe size={14} />}
          value={String(tabId ?? "")}
          options={[
            { value: "", label: t("New Tab") },
            ...tabs.map((tab) => ({
              value: String(tab.id),
              label: tab.title || tab.url,
              description: tab.url,
            })),
          ]}
          onChange={(value) => {
            followsBrowser.current = false;
            pickedTab.current = true;
            setTabId(value ? Number(value) : undefined);
            setManualShot(null);
          }}
        />
        <div className="panel-toolbar">
          <div
            className="view-switch"
            role="group"
            aria-label={t("View")}
            style={
              {
                "--view-index":
                  mobileView === "browser"
                    ? 0
                    : activityView === "activity"
                      ? 1
                      : 2,
              } as React.CSSProperties
            }
          >
            <span className="view-switch-thumb" aria-hidden="true" />
            <button
              type="button"
              aria-label={t("Browser preview")}
              title={t("Browser preview")}
              aria-pressed={mobileView === "browser"}
              disabled={!tabId}
              onClick={() => {
                setMobileView("browser");
                if (!shot) void capture();
              }}
            >
              <Eye size={15} />
            </button>
            <button
              type="button"
              aria-label={t("Activity")}
              title={t("Activity")}
              aria-pressed={
                mobileView === "task" && activityView === "activity"
              }
              onClick={() => {
                setMobileView("task");
                setActivityView("activity");
              }}
            >
              <AlignLeft size={15} />
            </button>
            <button
              type="button"
              aria-label={t("Trace")}
              title={t("Trace")}
              aria-pressed={mobileView === "task" && activityView === "trace"}
              onClick={() => {
                setMobileView("task");
                setActivityView("trace");
              }}
            >
              <Code2 size={15} />
            </button>
          </div>
        </div>
      </div>
      <section className="task-panel" aria-label={t("Task and activity")}>
        {approval && (
          <div
            className="decision-panel"
            role="region"
            aria-label={t("Approval required")}
          >
            <>
              <strong>
                {toolTitle(approval.data.tool, approval.data.args, t)}
                {state.tools.find((tool) => tool.name === approval.data.tool) && (
                  <Tooltip label={t("About {name}", { name: toolTitle(approval.data.tool, {}, t) })} width={320}>
                    <ToolDetails tool={state.tools.find((tool) => tool.name === approval.data.tool)!} t={t} />
                  </Tooltip>
                )}
              </strong>
              {approval.data.reason === "site rule" && (
                <p className="decision-note">{t("Your site rules ask before acting on {site}.", { site: String(approval.data.site) })}</p>
              )}
              <details>
                <summary>{t("Action details")}</summary>
                <pre>
                  {json({
                    tool: approval.data.tool,
                    args: approval.data.args,
                  })}
                </pre>
              </details>
              <div className="decision-actions">
                <button
                  className="button primary"
                  disabled={!!pending}
                  onClick={() =>
                    action("approve", async () => {
                      await api(`/api/runs/${run!.id}/approval`, {
                        method: "POST",
                        body: json({
                          approvalId: approval.data.id,
                          approved: true,
                        }),
                      });
                    })
                  }
                >
                  <Check size={14} />
                  {t("Approve once")}
                </button>
                <button
                  className="button secondary"
                  disabled={!!pending}
                  onClick={() =>
                    action("deny", async () => {
                      await api(`/api/runs/${run!.id}/approval`, {
                        method: "POST",
                        body: json({
                          approvalId: approval.data.id,
                          approved: false,
                        }),
                      });
                    })
                  }
                >
                  {t("Deny")}
                </button>
              </div>
              {approval.data.reason !== "site rule" && (
                <button
                  className="text-button"
                  disabled={!!pending}
                  onClick={() => changeApprovalMode("never")}
                >
                  {t("Auto-approve and continue")}
                </button>
              )}
            </>
          </div>
        )}
        <div
          className="activity-scroll"
          ref={scrollRef}
          onScroll={() => {
            const el = scrollRef.current;
            if (el)
              follows.current =
                el.scrollHeight - el.scrollTop - el.clientHeight < 60;
          }}
        >
          {run ? (
            <>
              {activityView === "trace" ? (
                <TraceView
                  events={run.events}
                  runId={run.id}
                  exportPending={!!pending}
                  onExportMarkdown={exportMarkdown}
                  onExport={exportRun}
                  scroller={scrollRef}
                  follows={follows}
                />
              ) : (
                <Conversation
                  editorRef={conversationRef}
                  // Anew once the events are here: until then there is only the first message.
                  key={`${run.id}:${run.revision || 0}:${chat!.events.length ? "" : "reading"}`}
                  run={chat!}
                  partial={!!chatEnd}
                  disabled={busy || !!pending}
                  onEdit={editMessage}
                  replyPending={!!pending}
                  onReply={reply}
                  scroller={scrollRef}
                  follows={follows}
                  family={family}
                  onOpen={openSession.current}
                />
              )}
              {run.status === "stopped" && (
                <div className="stopped-message">
                  {t("Stopped")}{" "}
                  <button
                    type="button"
                    className="text-button"
                    onClick={() => {
                      setActivityView("activity");
                      setRetryEditRequested(true);
                    }}
                  >
                    {t("Edit & retry")}
                  </button>
                </div>
              )}
              {run.status === "stopped" && stopReason && (
                <p className="stopped-reason">{stopReason}</p>
              )}
              <div ref={bottomRef} />
            </>
          ) : (
            <div className="task-empty">
              <h1>{t("What’s the task?")}</h1>
              {!state.settings.model ? (
                <button
                  className="setup-model"
                  onClick={() => setPage("model")}
                >
                  {t("Connect a model")}
                  <ArrowUp size={14} />
                </button>
              ) : (
                <div className="quick-actions">
                  {[
                    [AlignLeft, "Summarize this page", "Summarize the current page. Read its content and give me the key points."],
                    [Search, "Find something on this page", "Find "],
                    [Globe, "Open a site and do something", "Open "],
                  ].map(([Icon, label, text]) => (
                    <button
                      key={label as string}
                      onClick={() => {
                        setPrompt(t(text as string));
                        promptRef.current?.focus();
                      }}
                    >
                      <Icon size={15} aria-hidden="true" />
                      {t(label as string)}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
        <form
          className={`task-composer ${canSendDuring ? "sending" : ""}`}
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <WaitingMessages items={waitingMessages} onChange={changeWaiting} />
          {attachments.length > 0 && (
            <div className="attachment-chips" role="group" aria-label={t("Attachments")}>
              {attachments.map((item) => (
                <span className="attachment-chip" key={item.id}>
                  {item.kind === "image" && item.dataUrl ? <img src={item.dataUrl} alt="" /> : <FileText size={13} aria-hidden="true" />}
                  <span>{item.name}</span>
                  <button type="button" aria-label={t("Remove {name}", { name: item.name })} onClick={() => setAttachments(attachments.filter((other) => other.id !== item.id))}>
                    <X size={12} />
                  </button>
                </span>
              ))}
            </div>
          )}
          {attachments.some((item) => item.kind === "image") && state.modelInfo?.supportsVision === false && (
            <div className="attach-note">{t("This model cannot see images, so image attachments will be left out.")}</div>
          )}
          {attachError && (
            <div className="voice-error attach-error" role="alert">
              {attachError}
            </div>
          )}
          {slashOpen && (
            <ShortcutMenu
              id={slashMenuId}
              shortcuts={menuItems}
              query={slash!}
              index={shortcutIndex}
              onPick={pickShortcut}
              onSettings={() => setPage("instructions")}
            />
          )}
          <textarea
            ref={promptRef}
            aria-label={t("Task prompt")}
            aria-autocomplete="list"
            aria-controls={slashOpen ? slashMenuId : undefined}
            aria-activedescendant={slashOpen && slashMatches.length ? `${slashMenuId}-${shortcutIndex}` : undefined}
            placeholder={question ? t("Answer Rove’s question…") : busy ? t("Add to this task, or say what comes next…") : run ? t("Reply to Rove…") : t("Ask Rove…")}
            rows={1}
            readOnly={voiceBusy}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={(e) => {
              if (slashOpen && slashMatches.length) {
                if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                  e.preventDefault();
                  setShortcutIndex((index) => (index + (e.key === "ArrowDown" ? 1 : -1) + slashMatches.length) % slashMatches.length);
                  return;
                }
                if ((e.key === "Enter" || e.key === "Tab") && !e.shiftKey) {
                  e.preventDefault();
                  pickShortcut(slashMatches[shortcutIndex] ?? slashMatches[0]);
                  return;
                }
              }
              if (slashOpen && e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                setSlashDismissed(true);
                return;
              }
              if (
                e.key === "Enter" &&
                !e.shiftKey &&
                !e.nativeEvent.isComposing
              ) {
                e.preventDefault();
                if (e.altKey && canSendDuring) void sendDuring("next");
                else submit();
              }
            }}
          />
          <div className="composer-controls">
            <ModelPicker
              providerId={state.activeProviderId}
              model={state.settings.model}
              label={
                state.modelInfo?.id === state.settings.model
                  ? state.modelInfo.name
                  : undefined
              }
              disabled={busy || pending === "run-options"}
              onSelect={selectModel}
            />

            {reasoningChoices.length > 1 && <ChoiceMenu
              label={t("Reasoning level")}
              icon={<Brain size={14} />}
              placement="top"
              value={resolvedReasoningEffort(state.settings, state.modelInfo)}
              options={reasoningChoices.map((option) => ({ ...option, label: t(option.label), ...(option.description ? { description: t(option.description) } : {}) }))}
              onChange={(reasoningEffort) => runOptions({ reasoningEffort })}
              disabled={busy || pending === "run-options"}
            />}
            <ChoiceMenu
              label={t("Approval mode")}
              icon={<ShieldCheck size={13} />}
              placement="top"
              value={
                approvalMode === "never" ? "never" : "risky"
              }
              displayLabel={
                approvalMode === "never" ? t("Auto-approve") : t("Ask first")
              }
              options={[
                {
                  value: "never",
                  label: t("Auto-approve"),
                  description: t("Run enabled tools without pausing."),
                },
                {
                  value: "risky",
                  label: t("Ask permission"),
                  description: t("Review browser changes before they run."),
                },
              ]}
              onChange={(mode) =>
                changeApprovalMode(mode as Settings["approvalMode"])
              }
              disabled={pending === "approval-mode"}
            />
            <UsageRing
              run={run}
              model={state.modelInfo}
              connected={streamConnected}
              baseline={state.contextBaseline}
              autoCompact={state.settings.autoCompact}
              onCompact={run && !pending ? compactNow : undefined}
            />
            <AttachButton
              tabId={tabId}
              count={attachments.length}
              disabled={voiceBusy}
              onAdd={(items) => {
                setAttachError("");
                setAttachments([...attachments, ...items]);
              }}
              onError={setAttachError}
            />
            <VoiceInput input={promptRef} value={prompt} onChange={setPrompt} context={`${draftId}:${newChatVersion}`} visible={visible} onBusy={setVoiceBusy} />
            {question && prompt.trim() ? (
              <button
                className="run-button"
                type="submit"
                aria-label={t("Send answer")}
                title={t("Send answer (Enter)")}
                disabled={!!pending}
              >
                <ArrowUp size={18} />
              </button>
            ) : busy ? (
              <>
              {canSendDuring && (
                <button className="run-button queue-message" type="button" aria-label={t("Send when done")} title={t("Send when done (Alt+Enter)")} onClick={() => void sendDuring("next")}>
                  <ListEnd size={16} />
                </button>
              )}
              <button
                className="run-button stop-generation"
                type="button"
                aria-label={t("Stop generation")}
                title={t("Stop (Escape)")}
                disabled={pending === "stop"}
                onClick={stopRun}
              >
                <Square size={16} fill="currentColor" />
              </button>
              {canSendDuring && (
                <button className="run-button" type="submit" aria-label={t("Send now")} title={t("Send now (Enter)")}>
                  <ArrowUp size={18} />
                </button>
              )}
              </>
            ) : (
              <button
                className="run-button"
                type="submit"
                aria-label={t("Run task")}
                title={t("Run task (Enter)")}
                disabled={!canRun}
              >
                {pending === "run" ? (
                  <LoaderCircle size={17} className="spin" />
                ) : (
                  <ArrowUp size={18} />
                )}
              </button>
            )}
          </div>
        </form>
      </section>
      <section
        className="browser-stage"
        aria-label={t("Browser view")}
        ref={browserRef}
      >
        <div className="browser-toolbar">
          <Globe size={15} />
          <h2>{t("Preview")}</h2>
          <div className="browser-actions">
            <button
              className="icon-button"
              aria-label={t("Inspect page")}
              title={
                busy ? t("Stop the task before inspecting refs") : t("Inspect page")
              }
              disabled={!tabId || !!pending || busy || tabBusy}
              onClick={() => capture(true)}
            >
              <ScanSearch size={16} />
            </button>
            <button
              className="icon-button"
              aria-label={t("Take browser screenshot")}
              title={tabBusy ? t("Rove is working in this tab. A new screenshot arrives after each action.") : t("Refresh screenshot")}
              disabled={!tabId || !!pending || tabBusy}
              onClick={() => capture()}
            >
              <RefreshCw
                size={16}
                className={pending === "screenshot" ? "spin" : ""}
              />
            </button>
            <button
              className="icon-button"
              aria-label={t("Expand browser view")}
              title={t("Expand browser view")}
              onClick={() => {
                if (document.fullscreenElement)
                  document.exitFullscreen().catch(() => {});
                else browserRef.current?.requestFullscreen().catch(() => {});
              }}
            >
              <Maximize2 size={16} />
            </button>
          </div>
        </div>
        {tabBusy && (
          <p className="browser-note" role="status">
            {t("Rove is working in this tab. A new screenshot arrives after each action.")}
          </p>
        )}
        {shot?.url && (
          <div className="browser-url" title={shot.url}>
            {shot.url}
          </div>
        )}
        <div className={`browser-viewport ${shot ? "has-shot" : ""}`}>
          {shot ? (
            <RunImage
              source={shot}
              alt={t("Chrome view: {title}", { title: shot.title || t("current page") })}
            />
          ) : (
            <div className="browser-empty">
              <Monitor size={30} strokeWidth={1.25} />
              <p>{tabId ? t("No screenshot yet") : t("Choose a tab to preview it")}</p>
              <button
                className="button secondary"
                disabled={!tabId || !!pending || tabBusy}
                onClick={() => capture()}
              >
                <RefreshCw size={14} />
                {t("Take screenshot")}
              </button>
            </div>
          )}
        </div>
        {snapshot !== null && (
          <div className="snapshot-drawer">
            <div className="panel-toolbar">
              <strong>{t("Page snapshot")}</strong>
              <button
                className="icon-button"
                aria-label={t("Close snapshot")}
                onClick={() => setSnapshot(null)}
              >
                <X size={16} />
              </button>
            </div>
            <pre>{json(snapshot)}</pre>
          </div>
        )}
      </section>
    </div>
  );
}
