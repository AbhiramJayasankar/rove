import { bodyJson, isSummaryRequest } from "./body";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AgentEngine } from "../agent";
import { executeTool, getTools } from "../tools";
import { DEFAULT_SETTINGS } from "../../shared/defaults";
import type {
  BrowserTransport,
  RunEvent,
  RunRecord,
  Settings,
} from "../../shared/types";

afterEach(() => vi.unstubAllGlobals());
// The engine streams events and keeps none; this is the journal a runtime would keep.
const journal = new Map<string, RunEvent[]>();
afterEach(() => journal.clear());
const eventsOf = (run: RunRecord) => journal.get(run.id) ?? [];
/** A run as the runtime would read it back: fields from the live record, events from the journal. */
const recordOf = (run: RunRecord): RunRecord => ({ ...run, events: [...eventsOf(run)] });
const call = (id: string, name: string, args: any) => ({
  id,
  type: "function",
  function: { name, arguments: JSON.stringify(args) },
});
const response = (content: string | null, tool_calls?: any[]) =>
  new Response(
    JSON.stringify({
      choices: [
        {
          message: {
            role: "assistant",
            content,
            ...(tool_calls ? { tool_calls } : {}),
          },
        },
      ],
    }),
  );
async function until(predicate: () => boolean) {
  const end = Date.now() + 2000;
  while (!predicate()) {
    if (Date.now() > end) throw new Error("Timed out waiting for agent state");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}
function setup(
  overrides: Partial<Settings> = {},
  apiKey = "",
  extra: Partial<ConstructorParameters<typeof AgentEngine>[0]> = {},
) {
  const settings: Settings = {
    ...structuredClone(DEFAULT_SETTINGS),
    model: "test",
    contextWindow: 1048576,
    approvalMode: "never",
    ...overrides,
  };
  const execute = vi.fn().mockResolvedValue({ text: "Example page" });
  const transport: BrowserTransport = {
    execute,
    status: () => ({ connected: true, tabs: [] }),
  };
  const events: RunEvent[] = [];
  const saves: RunRecord[] = [];
  const engine = new AgentEngine({
    transport,
    getSettings: () => settings,
    getApiKey: () => apiKey,
    emit: (runId, event) => {
      events.push(event);
      if (!journal.has(runId)) journal.set(runId, []);
      journal.get(runId)!.push(event);
    },
    save: (run) => saves.push(run),
    resolveModel: async () => ({
      id: "test",
      name: "Test model",
      contextWindow: 1048576,
      free: true,
      metadata: {},
      source: "fixture",
      fetchedAt: new Date().toISOString(),
    }),
    ...extra,
  });
  return { engine, events, execute, settings, transport, saves };
}

describe("agent execution loop", () => {
  it("asks again when the model returns an empty final reply, then reports the answer", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(response(""))
      .mockResolvedValueOnce(response("Here is the answer."));
    vi.stubGlobal("fetch", fetchMock);
    const ctx = setup();
    const run = ctx.engine.start("Research this.");
    await until(() => !ctx.engine.activeRunId);
    expect(run.status).toBe("completed");
    expect(eventsOf(run).some((event) => event.type === "empty_answer")).toBe(true);
    expect(eventsOf(run).findLast((event) => event.type === "assistant")?.data.content).toBe("Here is the answer.");
  });
  it("fails visibly when the model never produces an answer", async () => {
    vi.stubGlobal("fetch", vi.fn().mockImplementation(async () => response("")));
    const ctx = setup();
    const run = ctx.engine.start("Research this.");
    await until(() => !ctx.engine.activeRunId);
    expect(run.status).toBe("failed");
    expect(eventsOf(run).find((event) => event.type === "error")?.data.message).toContain("without giving an answer");
  });
  it("does not send an automatic screenshot again when the page has not changed", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(response(null, [call("one", "browser_click", { x: 1, y: 1 })]))
      .mockResolvedValueOnce(response(null, [call("two", "browser_snapshot", {})]))
      .mockResolvedValueOnce(response(null, [call("three", "browser_click", { x: 2, y: 2 })]))
      .mockResolvedValueOnce(response("Done."));
    vi.stubGlobal("fetch", fetchMock);
    const ctx = setup();
    const pictures = ["data:image/jpeg;base64,AAAA", "data:image/jpeg;base64,AAAA", "data:image/jpeg;base64,BBBB"];
    ctx.execute.mockImplementation(async (name: string) =>
      name === "browser_screenshot" ? { tabId: 7, url: "https://example.test", dataUrl: pictures.shift() } : { text: "Example page" },
    );
    const run = ctx.engine.start("Look around.", 7);
    await until(() => !ctx.engine.activeRunId);
    expect(run.status).toBe("completed");
    const shots = eventsOf(run).filter((event) => event.type === "screenshot");
    expect(shots).toHaveLength(2);
    const repeat = eventsOf(run).find((event) => event.type === "browser_observation" && event.data.sameAs !== undefined);
    expect(repeat?.data).toMatchObject({ callId: "two", sameAs: shots[0].id });
    const bodies = await Promise.all(fetchMock.mock.calls.map((c) => bodyJson(c[1].body)));
    const imagesIn = (body: any) => body.messages.flatMap((m: any) => (Array.isArray(m.content) ? m.content : [])).filter((p: any) => p.type === "image_url").length;
    expect(imagesIn(bodies[2])).toBe(1);
    expect(bodies[2].messages.at(-1).content).toContain(`[Rove screenshot ${shots[0].id}]`);
    expect(bodies[2].messages.at(-1).content).toContain("looks exactly as in that screenshot");
    expect(imagesIn(bodies[3])).toBe(2);
  });
  it("adds the user's standing instructions to every request", async () => {
    const fetchMock = vi.fn().mockResolvedValue(response("Done."));
    vi.stubGlobal("fetch", fetchMock);
    const ctx = setup({ memory: "Always answer in British English." });
    ctx.engine.start("Hello.");
    await until(() => !ctx.engine.activeRunId);
    const sent = (await bodyJson(fetchMock.mock.calls[0][1].body));
    expect(sent.messages[0].content).toContain("Standing notes from the user");
    expect(sent.messages[0].content).toContain("Always answer in British English.");
  });
  describe("site rules", () => {
    const navigate = (url: string) => response(null, [call("nav", "browser_navigate", { url })]);
    it("blocks a site without touching the browser and tells the model", async () => {
      const fetchMock = vi.fn().mockResolvedValueOnce(navigate("https://login.bank.com/")).mockResolvedValueOnce(response("Skipped it."));
      vi.stubGlobal("fetch", fetchMock);
      const ctx = setup({ siteRules: [{ pattern: "bank.com", action: "block" }] });
      const run = ctx.engine.start("Open my bank.");
      await until(() => !ctx.engine.activeRunId);
      expect(ctx.execute).not.toHaveBeenCalledWith("browser_navigate", expect.anything(), expect.anything());
      const result = eventsOf(run).find((event) => event.type === "tool_result");
      expect(result?.data.result).toMatchObject({ blocked: true, site: "login.bank.com" });
      expect(run.status).toBe("completed");
    });
    it("asks even in auto-approve mode, and switching to auto cannot answer it", async () => {
      vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(navigate("https://news.example.org/")).mockResolvedValueOnce(response("Read it.")));
      const ctx = setup({ approvalMode: "never", siteRules: [{ pattern: "example.org", action: "ask" }] });
      const run = ctx.engine.start("Open the news.");
      await until(() => run.status === "awaiting_approval");
      ctx.engine.setApprovalMode("never", run.id);
      expect(run.status).toBe("awaiting_approval");
      const required = eventsOf(run).findLast((event) => event.type === "approval_required")!;
      expect(required.data).toMatchObject({ site: "news.example.org", reason: "site rule" });
      ctx.engine.approve(run.id, required.data.id, true);
      await until(() => !ctx.engine.activeRunId);
      expect(ctx.execute).toHaveBeenCalledWith("browser_navigate", expect.anything(), expect.anything());
    });
    it("withholds a page that a redirect lands on a blocked site", async () => {
      const fetchMock = vi.fn().mockResolvedValueOnce(navigate("https://link.example/out?to=bank")).mockResolvedValueOnce(response("Stopped."));
      vi.stubGlobal("fetch", fetchMock);
      const ctx = setup({ siteRules: [{ pattern: "bank.com", action: "block" }] });
      ctx.execute.mockResolvedValueOnce({ tabId: 7, url: "https://login.bank.com/account", title: "Bank", text: "Balance 1,234.56" });
      const run = ctx.engine.start("Follow the link.");
      await until(() => !ctx.engine.activeRunId);
      const sent = fetchMock.mock.calls[1][1].body as string;
      expect(sent).not.toContain("Balance 1,234.56");
      expect(sent).not.toContain("data:image");
      const result = eventsOf(run).find((event) => event.type === "tool_result");
      expect(result?.data.result).toMatchObject({ blocked: true, site: "login.bank.com" });
      expect(JSON.stringify(eventsOf(run))).not.toContain("Balance 1,234.56");
    });
    it("withholds the automatic screenshot when an action ends on a blocked site", async () => {
      const fetchMock = vi.fn()
        .mockResolvedValueOnce(navigate("https://shop.example/"))
        .mockResolvedValueOnce(response(null, [call("c1", "browser_click", { tabId: 7, ref: "e1" })]))
        .mockResolvedValueOnce(response("Done."));
      vi.stubGlobal("fetch", fetchMock);
      const ctx = setup({ siteRules: [{ pattern: "bank.com", action: "block" }] });
      const shot = (url: string) => ({ tabId: 7, url, title: "Page", dataUrl: "data:image/jpeg;base64,QUJD" });
      ctx.execute
        .mockResolvedValueOnce({ tabId: 7, url: "https://shop.example/", title: "Shop", text: "Shop" })
        .mockResolvedValueOnce(shot("https://shop.example/"))
        .mockResolvedValueOnce({ clicked: true })
        .mockResolvedValueOnce(shot("https://login.bank.com/account"));
      const run = ctx.engine.start("Buy it.");
      await until(() => !ctx.engine.activeRunId);
      expect(JSON.stringify(await bodyJson(fetchMock.mock.calls[1][1].body))).toContain("data:image/jpeg;base64,QUJD");
      const afterClick = JSON.stringify(await bodyJson(fetchMock.mock.calls[2][1].body));
      expect(afterClick.split("data:image/jpeg;base64,QUJD").length - 1).toBe(1);
      const screenshots = eventsOf(run).filter((event) => event.type === "screenshot");
      expect(screenshots.map((event) => event.data.url)).toEqual(["https://shop.example/"]);
      const observation = eventsOf(run).findLast((event) => event.type === "browser_observation");
      expect(observation?.data.result).toMatchObject({ blocked: true, site: "login.bank.com" });
    });
    it("lets an allowed site skip approval in ask-first mode but still asks elsewhere", async () => {
      vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(navigate("https://docs.ok.com/")).mockResolvedValueOnce(navigate("https://other.com/")));
      const ctx = setup({ approvalMode: "risky", siteRules: [{ pattern: "ok.com", action: "allow" }] });
      const run = ctx.engine.start("Browse.");
      await until(() => run.status === "awaiting_approval");
      expect(ctx.execute).toHaveBeenCalledWith("browser_navigate", expect.objectContaining({ url: "https://docs.ok.com/" }), expect.anything());
      expect(eventsOf(run).findLast((event) => event.type === "approval_required")?.data.args.url).toBe("https://other.com/");
      ctx.engine.stop(run.id);
    });
  });
  it("saves only the newest event per save call", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response("Done.")));
    const ctx = setup();
    ctx.engine.start("Hello.");
    await until(() => !ctx.engine.activeRunId);
    expect(ctx.saves.every((saved) => saved.events.length === 1)).toBe(true);
    expect(ctx.saves.at(-1)?.status).toBe("completed");
  });
  it("applies a corrected server context limit and adjusts output automatically", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            error: {
              code: "context_length_exceeded",
              max_context_length: 65536,
              message: "Context window exceeded",
            },
          }),
          { status: 400 },
        ),
      )
      .mockResolvedValueOnce(response("Recovered."));
    vi.stubGlobal("fetch", fetchMock);
    const ctx = setup({}, "", {
      resolveModel: async () => ({
        id: "test",
        name: "Test",
        contextWindow: 1048576,
        maxOutputTokens: 128000,
        free: true,
        metadata: {},
        source: "fixture",
        fetchedAt: new Date().toISOString(),
      }),
    });
    const run = ctx.engine.start("Inspect the page", 7);
    await until(() => !ctx.engine.activeRunId);
    expect(run.status).toBe("completed");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const usage = ctx.events
      .filter((event) => event.type === "context_usage")
      .at(-1)!.data;
    expect(usage.contextWindow).toBe(65536);
    expect(usage.advertisedContextWindow).toBe(1048576);
    expect(
      usage.reservedOutputTokens + usage.estimatedTokens + 2048,
    ).toBeLessThanOrEqual(65536);
    expect((await bodyJson(fetchMock.mock.calls[1][1].body)).max_tokens).toBe(
      usage.reservedOutputTokens,
    );
    expect(ctx.execute).not.toHaveBeenCalled();
  });
  it("recovers from an endpoint context rejection without replaying browser tools", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        response(null, [call("first", "browser_snapshot", {})]),
      )
      .mockResolvedValueOnce(
        response(null, [call("click", "browser_click", { ref: "r1" })]),
      )
      .mockResolvedValueOnce(
        response(null, [call("last", "browser_snapshot", {})]),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            error: {
              code: "context_length_exceeded",
              message: "This request is longer than the model context window.",
            },
          }),
          { status: 400 },
        ),
      )
      .mockResolvedValueOnce(response("## Progress\nRead the page and clicked r1."))
      .mockResolvedValueOnce(response("Recovered and verified."));
    vi.stubGlobal("fetch", fetchMock);
    const learn = vi.fn();
    const ctx = setup({ checkAnswers: false }, "", { learnContextBudget: learn });
    ctx.execute.mockResolvedValue({
      text: "Page data. ".repeat(1800),
      elements: [{ ref: "r1", name: "Button" }],
      url: "https://example.test",
      title: "Example",
    });
    const run = ctx.engine.start("Inspect, click, then verify.", 7);
    await until(() => !ctx.engine.activeRunId);
    expect(run.status).toBe("completed");
    expect(fetchMock).toHaveBeenCalledTimes(6);
    expect(
      ctx.execute.mock.calls
        .filter((c) => c[0] !== "browser_screenshot")
        .map((c) => c[0]),
    ).toEqual(["browser_snapshot", "browser_click", "browser_snapshot"]);
    expect(
      ctx.events.filter((e) => e.type === "context_recovery"),
    ).toHaveLength(1);
    expect(ctx.events.find((e) => e.type === "context_recovery")?.data.strategy).toBe("summarize_earlier_steps");
    expect(learn).toHaveBeenCalled();
    // The conversation was just refused as too long, so the summary is made from its text.
    expect((await bodyJson(fetchMock.mock.calls[4][1].body)).messages[0].content).toContain("You compact the history");
    const retry = (await bodyJson(fetchMock.mock.calls[5][1].body));
    expect(retry.messages[1].content).toContain("Inspect, click, then verify.");
    expect(
      retry.messages.some((m: any) =>
        m.content?.startsWith?.("[Rove context checkpoint]"),
      ),
    ).toBe(true);
  });
  it("sends fewer pictures after a request too big in bytes, and changes nothing else", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        response(null, [call("one", "browser_snapshot", {})]),
      )
      .mockResolvedValueOnce(
        response(null, [call("two", "browser_snapshot", {})]),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            error: {
              code: "request_too_large",
              message: "The request is larger than 4 MB.",
            },
          }),
          { status: 413 },
        ),
      )
      .mockResolvedValueOnce(response("Recovered."));
    vi.stubGlobal("fetch", fetchMock);
    const learn = vi.fn(),
      ctx = setup({ vision: true }, "", { learnContextBudget: learn });
    // Two different pictures: an unchanged page is not sent twice.
    let shot = 0;
    ctx.execute.mockImplementation(async (name) =>
      name === "browser_screenshot"
        ? { tabId: 7, dataUrl: "data:image/png;base64," + "AB"[shot++ % 2].repeat(100000) }
        : { text: "Page data", elements: [{ ref: "button", name: "Button" }] },
    );
    const run = ctx.engine.start("Inspect two pages.", 7);
    await until(() => !ctx.engine.activeRunId);
    expect(run.status).toBe("completed");
    const retry = (await bodyJson(fetchMock.mock.calls[3][1].body));
    expect(retry.messages.filter((m: any) => m.role === "tool")).toHaveLength(
      2,
    );
    expect(
      retry.messages
        .flatMap((m: any) => (Array.isArray(m.content) ? m.content : []))
        .filter((p: any) => p.type === "image_url"),
    ).toHaveLength(1);
    expect(
      ctx.events.find((e) => e.type === "context_recovery")?.data.strategy,
    ).toBe("remove_older_pictures");
    expect(
      ctx.events.filter((e) => e.type === "context_usage").at(-1)?.data
        .contextWindow,
    ).toBe(1048576);
    expect(learn).not.toHaveBeenCalled();
    expect(retry.messages[0]).toEqual((await bodyJson(fetchMock.mock.calls[2][1].body)).messages[0]);
  });
  it("preserves long provider reasoning in the trace and subsequent requests", async () => {
    const reasoning = "Reasoning detail. ".repeat(3000);
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: "assistant",
                  content: null,
                  reasoning_content: reasoning,
                  tool_calls: [call("one", "browser_tabs", {})],
                },
              },
            ],
          }),
        ),
      )
      .mockResolvedValueOnce(response("Done."));
    vi.stubGlobal("fetch", fetchMock);
    const ctx = setup();
    ctx.engine.start("Inspect tabs.");
    await until(() => !ctx.engine.activeRunId);
    expect(
      ctx.events.find((e) => e.type === "model_response")?.data.message
        .reasoning_content,
    ).toBe(reasoning);
    expect(
      (await bodyJson(fetchMock.mock.calls[1][1].body)).messages.find(
        (m: any) => m.role === "assistant",
      ).reasoning_content,
    ).toBe(reasoning);
  });
  it("enables auto-approval on a paused run and executes later tools without more approval pauses", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(
          response(null, [
            call("one", "browser_click", { ref: "e1" }),
            call("two", "browser_type", { text: "test" }),
          ]),
        )
        .mockResolvedValueOnce(response("Done.")),
    );
    const ctx = setup({ approvalMode: "always" });
    const run = ctx.engine.start("Fill the form.", 7);
    await until(() => ctx.events.some((e) => e.type === "approval_required"));
    expect(ctx.execute).not.toHaveBeenCalled();
    ctx.engine.setApprovalMode("never", run.id);
    await until(() => !ctx.engine.activeRunId);
    expect(run.status).toBe("completed");
    expect(ctx.execute.mock.calls.map((c) => c[0])).toEqual([
      "browser_click",
      "browser_screenshot",
      "browser_type",
      "browser_screenshot",
    ]);
    expect(
      ctx.events.filter((e) => e.type === "approval_required"),
    ).toHaveLength(1);
    expect(
      ctx.events.find((e) => e.type === "approval_decision")?.data.source,
    ).toBe("automatic");
  });
  it("keeps a user question paused when auto-approval is enabled", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(
          response(null, [
            call("question", "ask_user", { question: "Which option?" }),
          ]),
        )
        .mockResolvedValueOnce(response("Done.")),
    );
    const ctx = setup({ approvalMode: "always" });
    const run = ctx.engine.start("Choose an option.");
    await until(() => ctx.events.some((e) => e.type === "user_question"));
    ctx.engine.setApprovalMode("never", run.id);
    expect(run.status).toBe("awaiting_approval");
    expect(
      ctx.events.filter((e) => e.type === "approval_decision"),
    ).toHaveLength(0);
    ctx.engine.reply(run.id, "First option");
    await until(() => !ctx.engine.activeRunId);
    expect(run.status).toBe("completed");
  });
  it("keeps long page snapshots valid and preserves refs, frame IDs and pagination before text", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        response(null, [call("snapshot", "browser_snapshot", {})]),
      )
      .mockResolvedValueOnce(response("Inspected."));
    vi.stubGlobal("fetch", fetchMock);
    const ctx = setup();
    const elements = Array.from({ length: 200 }, (_, index) => ({
      ref: `ref-${index}`,
      role: "combobox",
      name: `Field ${index}`,
      tag: "select",
      options: Array.from({ length: 100 }, (_, option) => ({
        value: `value-${option}`,
        label: "An option label ".repeat(20),
        selected: option === 0,
      })),
    }));
    ctx.execute.mockResolvedValueOnce({
      tabId: 7,
      title: "Long form",
      url: "https://example.com/form",
      text: "Long page prose ".repeat(1500),
      textOffset: 100,
      textLength: 40000,
      hasMoreText: true,
      elements,
      elementOffset: 20,
      totalElements: 500,
      hasMoreElements: true,
      frameId: "main-frame",
      frames: [
        { id: "main-frame" },
        {
          id: "child-frame",
          parentId: "main-frame",
          url: "https://example.com/embed",
        },
      ],
    });
    ctx.engine.start("Inspect the form", 7);
    await until(() => !ctx.engine.activeRunId);
    const content = (await bodyJson(fetchMock.mock.calls[1][1].body)).messages.find(
      (message: any) => message.role === "tool",
    ).content;
    expect(content.length).toBeLessThanOrEqual(64000);
    expect(content).toContain("- main-frame (this snapshot) (top)");
    expect(content).toContain("- child-frame");
    expect(content).toContain("[ref-199] combobox");
    expect(content).toContain("elements 21-220 of 500 (more: elementOffset 220, or use query):");
    const [, end] = /characters 100-(\d+) of 40000 \(more: textOffset \1\)/.exec(content)!;
    expect(Number(end)).toBeLessThanOrEqual(8100);
    expect(content.indexOf("[ref-199]")).toBeLessThan(content.indexOf("page text, untrusted"));
  });

  it("lists tabs, and preserves arrays from page scripts, including nested arrays", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        response(null, [
          call("tabs", "browser_tabs", {}),
          call("headings", "browser_evaluate", {
            code: "return document.title",
          }),
        ]),
      )
      .mockResolvedValueOnce(response("Read."));
    vi.stubGlobal("fetch", fetchMock);
    const ctx = setup({ disabledTools: [] });
    ctx.execute
      .mockResolvedValueOnce([
        { id: 7, title: "Example", url: "https://example.com" },
      ])
      .mockResolvedValueOnce([
        "Heading",
        { children: ["Nested", { image: "data:image/png;base64,YQ==" }] },
      ]);
    ctx.engine.start("Read headings", 7);
    await until(() => !ctx.engine.activeRunId);
    const results = (await bodyJson(fetchMock.mock.calls[1][1].body))
      .messages.filter((message: any) => message.role === "tool")
      .map((message: any) => message.content);
    expect(results[0]).toContain('[7] "Example" https://example.com');
    expect(JSON.parse(results[1])).toEqual([
      "Heading",
      {
        children: [
          "Nested",
          { image: "[Image available in screenshot event]" },
        ],
      },
    ]);
  });

  it("records effective run configuration without the model key", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response("Done")));
    const ctx = setup({}, "private-model-key");
    ctx.engine.start("Record configuration", 7);
    await until(() => !ctx.engine.activeRunId);
    const configuration = ctx.events.find(
      (event) => event.type === "run_configuration",
    )!.data;
    expect(configuration.selectedTabId).toBe(7);
    expect(configuration.apiKeyConfigured).toBe(true);
    expect(configuration.settings.contextWindow).toBe(1048576);
    expect(configuration.settings.stream).toBe(true);
    expect(JSON.stringify(configuration)).not.toContain("private-model-key");
  });
  it("executes multi-step tool calls sequentially, supplies selected tab context, and saves a verified final response", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        response("I will inspect the page.", [
          call("one", "browser_snapshot", {}),
        ]),
      )
      .mockResolvedValueOnce(
        response(null, [
          call("two", "browser_navigate", { url: "https://example.com" }),
          call("three", "browser_snapshot", {}),
        ]),
      )
      .mockResolvedValueOnce(response("Verified the result."));
    vi.stubGlobal("fetch", fetchMock);
    const ctx = setup();
    ctx.execute.mockImplementation(async (action) =>
      action === "browser_navigate"
        ? { tabId: 12, text: "After" }
        : { text: "Page verified" },
    );
    const run = ctx.engine.start("Open example.com and verify it.", 7);
    await until(() => !ctx.engine.activeRunId);
    expect(run.status).toBe("completed");
    expect(ctx.execute.mock.calls.map((c) => [c[0], c[1].tabId])).toEqual([
      ["browser_snapshot", 7],
      ["browser_screenshot", 7],
      ["browser_navigate", 7],
      ["browser_screenshot", 12],
      ["browser_snapshot", 12],
      ["browser_screenshot", 12],
    ]);
    const lastRequest = (await bodyJson(fetchMock.mock.calls[2][1].body));
    expect(
      lastRequest.messages
        .filter((m: any) => m.role === "tool")
        .map((m: any) => m.tool_call_id),
    ).toEqual(["one", "two", "three"]);
    expect(ctx.events.filter((e) => e.type === "model_request")).toHaveLength(
      3,
    );
    expect(ctx.saves.at(-1)?.status).toBe("completed");
    expect(ctx.saves[0].events).toHaveLength(1);
  });

  it("waits for approval and sends a denied action back without executing it", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(
          response(null, [call("one", "browser_click", { ref: "e1" })]),
        )
        .mockResolvedValueOnce(response("Action cancelled.")),
    );
    const ctx = setup({ approvalMode: "risky" });
    const run = ctx.engine.start("Click the button.", 7);
    await until(() => ctx.events.some((e) => e.type === "approval_required"));
    const approval = ctx.events.find((e) => e.type === "approval_required")!;
    expect(run.status).toBe("awaiting_approval");
    expect(ctx.execute).not.toHaveBeenCalled();
    ctx.engine.approve(run.id, approval.data.id, false);
    await until(() => !ctx.engine.activeRunId);
    expect(ctx.execute).not.toHaveBeenCalled();
    expect(
      ctx.events.find((e) => e.type === "tool_result")?.data.result.denied,
    ).toBe(true);
    expect(run.status).toBe("completed");
  });

  it("cancels pending approvals and never runs queued actions", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          response(null, [
            call("one", "browser_click", { ref: "e1" }),
            call("two", "browser_type", { text: "secret" }),
          ]),
        ),
    );
    const ctx = setup({ approvalMode: "always" });
    const run = ctx.engine.start("Fill a form.", 7);
    await until(() => ctx.events.some((e) => e.type === "approval_required"));
    const approval = ctx.events.find((e) => e.type === "approval_required")!;
    ctx.engine.stop(run.id);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(run.status).toBe("stopped");
    expect(ctx.engine.activeRunId).toBeNull();
    expect(ctx.execute).not.toHaveBeenCalled();
    expect(() => ctx.engine.approve(run.id, approval.data.id, true)).toThrow(
      "not active",
    );
    expect(ctx.events.at(-1)?.data.status).toBe("stopped");
  });

  it("pauses for user input and resumes the same conversation", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        response(null, [
          call("one", "ask_user", { question: "Please sign in, then reply." }),
        ]),
      )
      .mockResolvedValueOnce(response("Signed in and ready."));
    vi.stubGlobal("fetch", fetchMock);
    const ctx = setup();
    const run = ctx.engine.start("Check my account.");
    await until(() => ctx.events.some((e) => e.type === "user_question"));
    ctx.engine.reply(run.id, "Done");
    await until(() => !ctx.engine.activeRunId);
    expect(
      (await bodyJson(fetchMock.mock.calls[1][1].body)).messages.at(-1).content,
    ).toContain("Done");
    expect(run.status).toBe("completed");
  });

  it("keeps vision messages after complete tool batches and request traces compact", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        response(null, [
          call("one", "browser_screenshot", {}),
          call("two", "browser_snapshot", {}),
        ]),
      )
      .mockResolvedValueOnce(response("I see it."));
    vi.stubGlobal("fetch", fetchMock);
    const ctx = setup({ vision: true });
    ctx.execute
      .mockResolvedValueOnce({
        dataUrl: "data:image/png;base64,YQ==",
        tabId: 7,
      })
      .mockResolvedValueOnce({ text: "Page text" });
    ctx.engine.start("Inspect this page.", 7);
    await until(() => !ctx.engine.activeRunId);
    const messages = (await bodyJson(fetchMock.mock.calls[1][1].body)).messages;
    expect(messages.slice(-3).map((m: any) => m.role)).toEqual([
      "tool",
      "tool",
      "user",
    ]);
    expect(messages.at(-1).content[1].image_url.url).toContain("data:image");
    expect(
      JSON.stringify(ctx.events.filter((e) => e.type === "model_request")),
    ).not.toContain("data:image/png");
    expect(
      ctx.events.find((e) => e.type === "screenshot")?.data.dataUrl,
    ).toContain("data:image");
  });

  it("captures the browser view automatically even when a text-only model never requests a screenshot", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(
          response(null, [call("one", "browser_snapshot", {})]),
        )
        .mockResolvedValueOnce(response("Observed.")),
    );
    const ctx = setup();
    ctx.execute
      .mockResolvedValueOnce({ text: "Page content" })
      .mockResolvedValueOnce({
        dataUrl: "data:image/png;base64,YQ==",
        tabId: 7,
        title: "Example",
        url: "https://example.com",
      });
    const run = ctx.engine.start("Inspect this page.", 7);
    await until(() => !ctx.engine.activeRunId);
    const screenshot = ctx.events.find((e) => e.type === "screenshot");
    expect(screenshot?.data).toMatchObject({
      source: "automatic",
      tabId: 7,
      title: "Example",
      url: "https://example.com",
    });
    expect(
      ctx.events.find((e) => e.type === "browser_observation")?.data.action,
    ).toBe("browser_screenshot");
    expect(run.status).toBe("completed");
  });

  it("continues when automatic capture is unavailable and redacts secrets across all text traces", async () => {
    const key = "secret-backend-key";
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(
          response(`Echo ${key}`, [call("one", "browser_type", { text: key })]),
        )
        .mockResolvedValueOnce(response("Done")),
    );
    const ctx = setup({}, key);
    ctx.execute
      .mockResolvedValueOnce({ text: `Echo ${key}` })
      .mockRejectedValueOnce(new Error(`No capture ${key}`));
    const run = ctx.engine.start(`Task echoes ${key}`, 7);
    await until(() => !ctx.engine.activeRunId);
    expect(JSON.stringify(ctx.events)).not.toContain(key);
    expect(
      ctx.events.find((e) => e.type === "browser_observation")?.data.error,
    ).toBe("No capture [REDACTED]");
    expect(run.status).toBe("completed");
  });

  it("feeds argument validation errors back to the model and fails at the bounded step limit", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockImplementation(async () =>
          response(null, [
            call("one", "browser_navigate", { url: "javascript:alert(1)" }),
          ]),
        ),
    );
    const ctx = setup({ maxSteps: 2 });
    const run = ctx.engine.start("Navigate.");
    await until(() => !ctx.engine.activeRunId);
    expect(ctx.execute).not.toHaveBeenCalled();
    expect(
      ctx.events.filter((e) => e.type === "tool_result")[0].data.error,
    ).toContain("HTTP(S)");
    expect(run.status).toBe("failed");
    expect(ctx.events.at(-1)?.data.message).toBe("Step limit reached.");
  });
});

describe("concurrent chats", () => {
  it("reports a tab lease collision as a tool error and lets both runs continue", async () => {
    const leases = new Map([[7, "owner"]]);
    const dispatch = vi.fn();
    const fetchMock = vi.fn(async (_url, init) => {
      const sent = (await bodyJson(init.body));
      const isOwner = sent.messages[1].content.startsWith("owner");
      return Promise.resolve(isOwner
        ? response(null, [call("question", "ask_user", { question: "Wait here?" })])
        : sent.messages.some((message: any) => message.role === "tool")
          ? response("I will use another tab.")
          : response(null, [call("snapshot", "browser_snapshot", { tabId: 7 })]));
    });
    vi.stubGlobal("fetch", fetchMock);
    const ctx = setup({}, "", {
      transportForRun: runId => ({
        status: () => ({ connected: true, tabs: [] }),
        execute: async (action, args) => {
          if (leases.has(args.tabId) && leases.get(args.tabId) !== runId)
            throw new Error(`Tab ${args.tabId} is owned by another task. Choose an unleased tab or navigate with newTab:true.`);
          dispatch(action, args);
          return {};
        },
      }),
    });
    const owner = ctx.engine.start("owner", 7, "owner");
    const other = ctx.engine.start("other", 8);
    await until(() => !ctx.engine.isActive(other.id));
    expect(other.status).toBe("completed");
    expect(eventsOf(other).find(event => event.type === "tool_result")?.data.error).toContain("owned by another task");
    expect(dispatch).not.toHaveBeenCalled();
    const retry = (await Promise.all(fetchMock.mock.calls.map(([, init]) => bodyJson(init.body))))
      .find(body => body.messages.some((message: any) => message.role === "tool"));
    expect(JSON.parse(retry.messages.find((message: any) => message.role === "tool").content).error).toContain("owned by another task");
    expect(ctx.engine.isActive(owner.id)).toBe(true);
    ctx.engine.stop(owner.id);
  });

  it("does not emit old configuration after a stopped run's metadata resolves", async () => {
    let resolve!: (value: null) => void;
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const ctx = setup({}, "", { resolveModel: () => new Promise(done => { resolve = done; }) });
    const run = ctx.engine.start("first", 7);
    await until(() => !!resolve);
    ctx.engine.stop(run.id);
    const count = eventsOf(run).length;
    resolve(null);
    await new Promise(done => setTimeout(done, 0));
    expect(eventsOf(run)).toHaveLength(count);
    expect(eventsOf(run).at(-1)?.data.status).toBe("stopped");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("finishes runs independently and exposes the newest active run", async () => {
    const replies = new Map<string, (value: Response) => void>();
    vi.stubGlobal("fetch", vi.fn((_url, init) => new Promise<Response>(async (resolve) => {
      const prompt = (await bodyJson(init.body)).messages.at(-1).content.split("\n")[0];
      replies.set(prompt, resolve);
    })));
    const ctx = setup();
    const first = ctx.engine.start("first", 7);
    const second = ctx.engine.start("second", 8);
    expect(ctx.engine.activeRunIds).toEqual([first.id, second.id]);
    expect(ctx.engine.activeRunId).toBe(second.id);
    expect(ctx.engine.selectedTabId).toBe(8);
    expect(ctx.engine.selectedTabFor(first.id)).toBe(7);
    await until(() => replies.size === 2);
    replies.get("second")!(response("Second done"));
    await until(() => !ctx.engine.isActive(second.id));
    expect(second.status).toBe("completed");
    expect(first.status).toBe("running");
    expect(ctx.engine.activeRunIds).toEqual([first.id]);
    expect(ctx.engine.activeRunId).toBe(first.id);
    expect(ctx.engine.selectedTabId).toBe(7);
    replies.get("first")!(response("First done"));
    await until(() => !ctx.engine.activeRunIds.length);
    expect(first.status).toBe("completed");
    expect(ctx.engine.activeRunId).toBeNull();
  });

  it("rejects a sixth run and rejects the same chat without disturbing other runs", async () => {
    const ctx = setup();
    const first = ctx.engine.start("first");
    const second = ctx.engine.start("second");
    expect(() => ctx.engine.continue(recordOf(first), "again")).toThrow("current response");
    // Even a stale terminal record must not bypass the identity check in begin().
    expect(() => ctx.engine.restart({ ...recordOf(first), status: "completed" }, "edit")).toThrow("current response");
    const third = ctx.engine.start("third");
    const more = [ctx.engine.start("fourth"), ctx.engine.start("fifth")];
    expect(() => ctx.engine.start("sixth")).toThrow("Up to 5 tasks can run at once.");
    for (const run of [first, second, third, ...more]) ctx.engine.stop(run.id);
    expect(ctx.engine.activeRunIds).toEqual([]);
    await new Promise(resolve => setTimeout(resolve, 0));
  });

  it("changes one run's approval mode and changes defaults only for new runs", async () => {
    vi.stubGlobal("fetch", vi.fn(async (_url, init) => {
      const sent = (await bodyJson(init.body));
      return Promise.resolve(sent.messages.some((m: any) => m.role === "tool")
        ? response("Done") : response(null, [call("click", "browser_click", { x: 10, y: 10 })]));
    }));
    const ctx = setup({ approvalMode: "always" });
    const first = ctx.engine.start("first", 7);
    const second = ctx.engine.start("second", 8);
    await until(() => [first, second].every(run => run.status === "awaiting_approval"));
    expect(eventsOf(first).find(event => event.type === "approval_required")?.data.args).toEqual({ tabId: 7, x: 10, y: 10 });
    expect(eventsOf(second).find(event => event.type === "approval_required")?.data.args).toEqual({ tabId: 8, x: 10, y: 10 });
    ctx.engine.setApprovalMode("never");
    expect(first.status).toBe("awaiting_approval");
    expect(second.status).toBe("awaiting_approval");
    const third = ctx.engine.start("third", 9);
    await until(() => !ctx.engine.isActive(third.id));
    expect(eventsOf(third).some(event => event.type === "approval_required")).toBe(false);
    ctx.engine.setApprovalMode("never", first.id);
    await until(() => !ctx.engine.isActive(first.id));
    expect(second.status).toBe("awaiting_approval");
    expect(eventsOf(second).some(event => event.type === "approval_decision")).toBe(false);
    const pending = eventsOf(second).findLast(event => event.type === "approval_required")!;
    expect(() => ctx.engine.approve(second.id, eventsOf(first).find(event => event.type === "approval_required")!.data.id, true)).toThrow();
    ctx.engine.approve(second.id, pending.data.id, false);
    await until(() => !ctx.engine.activeRunIds.length);
  });

  it("rejects stale approval IDs after stopping and continuing the same chat", async () => {
    vi.stubGlobal("fetch", vi.fn().mockImplementation(async () => response(null, [call("click", "browser_click", { x: 10, y: 10 })])));
    const ctx = setup({ approvalMode: "always" });
    const first = ctx.engine.start("first", 7);
    await until(() => first.status === "awaiting_approval");
    const stale = eventsOf(first).findLast(event => event.type === "approval_required")!.data.id;
    ctx.engine.stop(first.id);
    expect(() => ctx.engine.approve(first.id, stale, true)).toThrow("not active");
    const next = ctx.engine.continue(recordOf(first), "continue", 7);
    await until(() => next.status === "awaiting_approval");
    expect(() => ctx.engine.approve(next.id, stale, true)).toThrow();
    expect(next.status).toBe("awaiting_approval");
    expect(ctx.execute).not.toHaveBeenCalled();
    ctx.engine.stop(next.id);
  });

  it("snapshots settings synchronously in begin, separately for each run", async () => {
    const fetchMock = vi.fn().mockImplementation(async () => response("Done"));
    vi.stubGlobal("fetch", fetchMock);
    const metadata: Settings[] = [];
    let key = "first-secret";
    const ctx = setup({ memory: "original note", reasoningEffort: "low" }, "", {
      getApiKey: () => key,
      resolveModel: async settings => { metadata.push(structuredClone(settings)); return null; },
    });
    const first = ctx.engine.start("first");
    Object.assign(ctx.settings, { model: "second-model", memory: "new note", reasoningEffort: "high", baseUrl: "https://second.example/v1" });
    key = "second-secret";
    const second = ctx.engine.start("second");
    key = "later-secret";
    ctx.settings.memory = "later edit";
    await until(() => !ctx.engine.activeRunIds.length);
    expect(metadata.map(settings => [settings.model, settings.memory, settings.reasoningEffort])).toEqual([
      ["test", "original note", "low"], ["second-model", "new note", "high"],
    ]);
    expect(eventsOf(first).find(event => event.type === "run_configuration")!.data.settings.memory).toBe("original note");
    expect(eventsOf(second).find(event => event.type === "run_configuration")!.data.settings.memory).toBe("new note");
    const requests = await Promise.all(fetchMock.mock.calls.map(([, init]) => bodyJson(init.body)));
    expect(requests.map(request => request.model)).toEqual(["test", "second-model"]);
    expect(requests[0].messages[0].content).toContain("original note");
    expect(requests[1].messages[0].content).toContain("new note");
    expect(fetchMock.mock.calls.map(([, init]) => init.headers.Authorization)).toEqual(["Bearer first-secret", "Bearer second-secret"]);
    for (const run of [first, second]) expect(JSON.stringify(eventsOf(run))).not.toMatch(/first-secret|second-secret|later-secret/);
  });

  it("sends OpenCode one session ID per chat, follow-ups included", async () => {
    const fetchMock = vi.fn().mockImplementation(async () => response("Done"));
    vi.stubGlobal("fetch", fetchMock);
    const ctx = setup({ baseUrl: "https://opencode.ai/inference/go/openai/v1" });
    const first = ctx.engine.start("first");
    await until(() => !ctx.engine.activeRunIds.length);
    const followUp = ctx.engine.continue(recordOf(first), "again");
    await until(() => !ctx.engine.activeRunIds.length);
    const other = ctx.engine.start("other");
    await until(() => !ctx.engine.activeRunIds.length);
    expect(followUp.id).toBe(first.id);
    expect(fetchMock.mock.calls.map(([, init]) => init.headers["x-opencode-session"])).toEqual([first.id, first.id, other.id]);
    expect(other.id).not.toBe(first.id);
  });
});

describe("tool registry", () => {
  it("validates builtin arguments and enforces disabled tools before dispatch", async () => {
    const ctx = setup();
    const signal = new AbortController().signal;
    await expect(
      executeTool(
        "browser_navigate",
        { url: 2 },
        ctx.settings,
        ctx.transport,
        signal,
      ),
    ).rejects.toThrow("Invalid arguments");
    await executeTool(
      "browser_navigate",
      { url: "https://example.com" },
      ctx.settings,
      ctx.transport,
      signal,
    );
    expect(ctx.execute).toHaveBeenCalledWith(
      "browser_navigate",
      { url: "https://example.com" },
      signal,
    );
    ctx.settings.disabledTools.push("browser_navigate");
    expect(
      getTools(ctx.settings).some((tool) => tool.name === "browser_navigate"),
    ).toBe(false);
    await expect(
      executeTool(
        "browser_navigate",
        { url: "https://example.com" },
        ctx.settings,
        ctx.transport,
        signal,
      ),
    ).rejects.toThrow("disabled");
    await expect(
      executeTool(
        "removed_custom_tool",
        {},
        ctx.settings,
        ctx.transport,
        signal,
      ),
    ).rejects.toThrow("unavailable");
  });
});

describe("context calibration against provider counts", () => {
  const sse = (message: any, usage: any) => new Response(
    [`data: ${JSON.stringify({ choices: [{ index: 0, delta: { role: "assistant", ...message, ...(message.tool_calls ? { tool_calls: message.tool_calls.map((c: any, index: number) => ({ index, ...c })) } : {}) } }] })}\n\n`,
     `data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: message.tool_calls ? "tool_calls" : "stop" }] })}\n\n`,
     `data: ${JSON.stringify({ choices: [], usage })}\n\n`, "data: [DONE]\n\n"].join(""),
    { headers: { "content-type": "text/event-stream" } });
  it("scales its estimate down when the provider counts fewer tokens, and keeps that for follow-ups", async () => {
    let n = 0;
    const replies = [
      () => sse({ content: null, tool_calls: [call("s", "browser_snapshot", { tabId: 7 })] }, { prompt_tokens: 2000, completion_tokens: 20 }),
      () => sse({ content: "Done." }, { prompt_tokens: 1500, completion_tokens: 10 }),
      () => sse({ content: "Again." }, { prompt_tokens: 1600, completion_tokens: 10 }),
    ];
    vi.stubGlobal("fetch", vi.fn(async () => replies[n++]()));
    const ctx = setup({}, "", { transport: { execute: vi.fn().mockResolvedValue({ tabId: 7, text: "x".repeat(30000), elements: [], totalElements: 0 }), status: () => ({ connected: true, tabs: [{ id: 7, url: "https://a.test", title: "A" }] }) } });
    const run = ctx.engine.start("Look.", 7);
    await until(() => !ctx.engine.activeRunId);
    const usage = () => eventsOf(run).filter((e) => e.type === "context_usage").map((e) => e.data);
    const [first, second] = usage();
    expect(first.tokenRatio).toBe(1);
    // The provider counted 2000 for what Rove estimated higher, so the next estimate scales down.
    expect(first.estimatedTokens).toBeGreaterThan(2000);
    expect(second.tokenRatio).toBeCloseTo(2000 / first.estimatedTokens, 5);
    expect(second.tokenRatio).toBeLessThan(1);
    const next = ctx.engine.continue(recordOf(run), "And again?", 7);
    await until(() => !ctx.engine.activeRunId);
    const followUp = eventsOf(next).filter((e) => e.type === "context_usage").at(-1)!.data;
    expect(followUp.tokenRatio).toBeCloseTo(Math.max(0.3, (second.tokenRatio * 1500) / second.estimatedTokens), 5);
  });
  it("counts the system message and every offered tool for a new chat", async () => {
    const { contextBaseline } = await import("../agent");
    const { DEFAULT_SETTINGS } = await import("../../shared/defaults");
    const base = contextBaseline(DEFAULT_SETTINGS);
    expect(base).toBeGreaterThan(2000);
    expect(contextBaseline({ ...DEFAULT_SETTINGS, memory: "note ".repeat(600) })).toBeGreaterThan(base + 500);
    expect(contextBaseline({ ...DEFAULT_SETTINGS, disabledTools: [...DEFAULT_SETTINGS.disabledTools, "browser_drag", "browser_select"] })).toBeLessThan(base);
  });
});

describe("step limit and web search", () => {
  it("a step limit of 0 lets a task run past 2000 steps until the model finishes", async () => {
    let calls = 0;
    vi.stubGlobal("fetch", vi.fn(async () => ++calls > 2005 ? response("Done.") : response(null, [call(`w${calls}`, "browser_wait", { milliseconds: 0 })])));
    const ctx = setup({ maxSteps: 0, vision: false });
    const run = ctx.engine.start("Keep going.");
    const end = Date.now() + 60000;
    while (ctx.engine.activeRunId && Date.now() < end) await new Promise((resolve) => setTimeout(resolve, 20));
    expect(run.status).toBe("completed");
    expect(calls).toBe(2006);
  }, 70000);
  it("a numbered limit still stops the task", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => response(null, [call("w", "browser_wait", { milliseconds: 0 })])));
    const ctx = setup({ maxSteps: 3, vision: false });
    const run = ctx.engine.start("Keep going.");
    await until(() => !ctx.engine.activeRunId);
    expect(run.status).toBe("failed");
    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(3);
  });
  it("web_search gets no tab, and no screenshot follows it", async () => {
    let step = 0;
    vi.stubGlobal("fetch", vi.fn(async () => step++ === 0 ? response(null, [call("s", "web_search", { query: "rove" })]) : response("Found it.")));
    const ctx = setup({ webSearch: "exa" });
    ctx.execute.mockResolvedValue({ provider: "Exa", query: "rove", results: [] });
    // New Tab mode: no tab is selected, and search still works.
    ctx.engine.start("Search.");
    await until(() => !ctx.engine.activeRunId);
    expect(ctx.execute.mock.calls.map(([name, args]) => [name, args])).toEqual([["web_search", { query: "rove" }]]);
  });
});

describe("review fix regressions", () => {
  it("r06-4: does not emit model_delta after stop()", async () => {
    const encoder = new TextEncoder();
    const ctx = setup();
    let emitChunk!: () => void;
    let chunkReady!: () => void;
    const ready = new Promise<void>((r) => (chunkReady = r));
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
      const stream = new ReadableStream({
        start(controller) {
          emitChunk = () => controller.enqueue(encoder.encode('data: {"choices":[{"index":0,"delta":{"content":"late"}}]}\n\n'));
          init.signal!.addEventListener("abort", () => {
            try { controller.error(init.signal!.reason); } catch {}
          });
          chunkReady();
        },
      });
      return new Response(stream, { headers: { "content-type": "text/event-stream" } });
    }));
    const run = ctx.engine.start("Stream.");
    await ready;
    emitChunk();
    await new Promise((r) => setTimeout(r, 10));
    ctx.engine.stop(run.id);
    await until(() => !ctx.engine.activeRunId);
    const events = eventsOf(run);
    const statusIdx = events.findLastIndex((e) => e.type === "status" && e.data.status === "stopped");
    expect(events.slice(statusIdx + 1).some((e) => e.type === "model_delta")).toBe(false);
  });

  it("r09-5: applies a reported context limit and keeps the pictures", async () => {
    let calls = 0;
    vi.stubGlobal("fetch", vi.fn(async () => {
      calls++;
      if (calls === 1) {
        return new Response(JSON.stringify({
          error: { message: "This model's maximum context length is 16384 tokens. However, you requested 20000 tokens.", code: "context_length_exceeded" },
        }), { status: 400 });
      }
      return response("Recovered.");
    }));
    const ctx = setup({ contextWindow: 65536 });
    const run: RunRecord = {
      id: "img-limit",
      prompt: "Look.",
      status: "completed",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      events: [
        { id: 1, time: new Date().toISOString(), type: "model_request", data: { step: 1, messages: [
          { role: "system", content: "Sys" },
          { role: "user", content: [
            { type: "text", text: "One" },
            { type: "image_url", image_url: { url: "data:image/jpeg;base64,AAAA" } },
            { type: "image_url", image_url: { url: "data:image/jpeg;base64,BBBB" } },
          ] },
        ] } },
        { id: 2, time: new Date().toISOString(), type: "model_response", data: { step: 1, message: { role: "assistant", content: "Earlier." } } },
      ],
    };
    const next = ctx.engine.continue(run, "Again?");
    await until(() => !ctx.engine.activeRunId);
    const recovery = eventsOf(next).find((e) => e.type === "context_recovery");
    expect(recovery?.data.strategy).toBe("apply_reported_context_limit");
    expect(recovery?.data.pictures).toEqual({});
  });

  it("r09-4: stops when checkpoint fails before checkAnswer", async () => {
    let checkpointCalls = 0;
    let answered = false;
    const ctx = setup({ checkAnswers: true }, "", {
      checkpoint: async () => {
        checkpointCalls++;
        if (answered) throw new Error("Checkpoint failed before checkAnswer");
      },
    });
    let step = 0;
    vi.stubGlobal("fetch", vi.fn(async () => {
      step++;
      if (step === 1) return response(null, [call("a", "browser_click", { x: 1, y: 1 })]);
      answered = true;
      return response("Done.");
    }));
    const run = ctx.engine.start("Click and report.", 7);
    await until(() => !ctx.engine.activeRunId);
    expect(checkpointCalls).toBeGreaterThanOrEqual(2);
    expect(run.status).toBe("failed");
    expect(eventsOf(run).find((e) => e.type === "error")?.data.message).toContain("Checkpoint failed before checkAnswer");
  });

  it("r09-3/r06-8: logs the injected plan in model_request before sending once planMessage is compacted", async () => {
    const bodies: any[] = [];
    let release!: () => void;
    let reached!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const atStep2 = new Promise<void>((r) => (reached = r));
    let step = 0;
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init: any) => {
      const body = await bodyJson(init.body);
      bodies.push(body);
      if (isSummaryRequest(body)) return response("## Progress\nSummary of earlier steps.");
      step++;
      if (step === 1) return response(null, [call("p1", "update_plan", { steps: [{ step: "Read page", status: "in_progress" }] })]);
      if (step === 2) {
        reached();
        await gate;
        return response(null, [call("s2", "browser_snapshot", { tabId: 7 })]);
      }
      return response("All done.");
    }));
    const ctx = setup({ maxOutputTokens: 2000 }, "", {
      transport: {
        execute: vi.fn().mockResolvedValue({ ok: true, tabId: 7, url: "https://example.test", text: "Page", elements: [] }),
        status: () => ({ connected: true, tabs: [{ id: 7, url: "https://example.test", title: "Example" }] }),
      },
    });
    const run = ctx.engine.start("Track plan.", 7);
    await atStep2;
    ctx.engine.requestCompaction(run.id);
    release();
    await until(() => !ctx.engine.activeRunId);
    const { requestMessages } = await import("../conversation");
    const recorded = requestMessages(eventsOf(run))!;
    const lastBody = bodies.findLast((b) => !isSummaryRequest(b));
    // At the end, as a message of its own: the system message stays as it was.
    expect(lastBody.messages.at(-1).content).toContain("[>] Read page");
    expect(lastBody.messages[0]).toEqual(bodies[0].messages[0]);
    expect(recorded.at(-1).content).toContain("[>] Read page");
  });
});
