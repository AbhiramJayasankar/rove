import { Validator } from "@cfworker/json-schema";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS } from "../../shared/defaults";
import type { RunEvent, Settings, ToolDefinition } from "../../shared/types";
import { AgentEngine } from "../agent";
import { getModelTools, resolveCall } from "../surface";
import { getTools } from "../tools";
import { bodyJson } from "./body";

const target = { tabId: 7, frameId: "main" };
const multiple = { ref: "r", value: ["a", "b"] };
const single = { ref: "s", value: "one" };
const modes = [
  ["browser_tabs", "browser_tabs", {}, "browser_close_tab", { action: "close", tabId: 7 }],
  ["browser_navigate", "browser_navigate", { url: "https://example.com" }, "browser_history", { direction: "back" }],
  ["browser_wait_for", "browser_wait_for", { text: "Ready" }, "browser_wait", { milliseconds: 0 }],
  ["browser_fill_form", "browser_fill_form", { fields: [single] }, "browser_select", { fields: [multiple] }],
  ["browser_webmcp", "browser_webmcp_tools", {}, "browser_webmcp_call", { tabId: 7, name: "order" }],
] as const;
const without = (...names: string[]) => ({ ...DEFAULT_SETTINGS, disabledTools: [...DEFAULT_SETTINGS.disabledTools, ...names] });
const wire = (tools: ToolDefinition[]) => tools.map(({ name, description, parameters }) => ({
  type: "function", function: { name, description, parameters },
}));

describe("tool surface", () => {
  it("shrinks the default offer and leaves unrelated tools and the registry unchanged", () => {
    const actions = getTools(DEFAULT_SETTINGS);
    const original = structuredClone(actions);
    const tools = getModelTools(DEFAULT_SETTINGS);
    expect(tools).toHaveLength(19);
    expect(new Set(tools.map((tool) => tool.name)).size).toBe(19);
    expect(JSON.stringify(wire(tools)).length).toBeLessThan(10128);
    expect(JSON.stringify(wire(tools)).length).toBeLessThan(JSON.stringify(wire(actions)).length);
    expect(actions).toEqual(original);
    for (const action of actions) {
      if (!modes.some(([, a, , b]) => action.name === a || action.name === b)) {
        // The same tool, without the limits that only Rove's own check needs.
        const offered = tools.find((tool) => tool.name === action.name)!;
        expect({ ...offered, parameters: undefined }).toEqual({ ...action, parameters: undefined });
        expect(Object.keys((offered.parameters as any).properties)).toEqual(Object.keys((action.parameters as any).properties));
        expect(JSON.stringify(offered)).not.toMatch(/"(?:maximum|minLength|additionalProperties)"/);
      }
    }
    expect(JSON.stringify(tools)).not.toMatch(/browser_(close_tab|history|select|wait\b|webmcp_tools|webmcp_call)/);
    const names = getModelTools({ ...DEFAULT_SETTINGS, vision: false, webSearch: "exa" }).map((t) => t.name);
    expect(names).not.toContain("browser_screenshot");
    expect(names).toContain("web_search");
  });

  for (const [name, a, first, b, second] of modes) {
    it(`offers only enabled modes of ${name}`, () => {
      for (const disabled of [[], [a], [b], [a, b]]) {
        const tool = getModelTools(without(...disabled)).find((t) => t.name === name);
        if (disabled.length === 2) {
          expect(tool).toBeUndefined();
          continue;
        }
        // Which of the two forms the definition shows: the arguments of the other one are not offered.
        const shows = (form: Record<string, unknown>) => {
          const { properties, required = [] } = tool!.parameters as any;
          return Object.keys(form).every((key) => key in properties) && required.every((key: string) => key in form) && new Validator(tool!.parameters).validate(form).valid;
        };
        expect(shows(first)).toBe(!disabled.includes(a));
        expect(shows(second)).toBe(!disabled.includes(b));
        const actions = getTools(without(...disabled)).filter((t) => t.name === a || t.name === b);
        expect(tool!.risk).toBe(actions.some((t) => t.risk === "write") ? "write" : "read");
      }
    });
  }

  it("preserves legacy actions, including the original forms of grouped names", () => {
    for (const [name, args] of [
      ["browser_tabs", {}], ["browser_close_tab", { tabId: 4 }],
      ["browser_navigate", { url: "https://example.com", newTab: true }], ["browser_history", { direction: "back" }],
      ["browser_wait", { milliseconds: 5 }], ["browser_wait_for", { text: "ok", timeout: 42 }],
      ["browser_fill_form", { fields: [single, { ref: "box", value: true }] }],
      ["browser_select", { ref: "r", values: ["a"] }], ["browser_webmcp_tools", target],
      ["browser_webmcp_call", { tabId: 7, name: "order" }], ["browser_snapshot", target],
    ] as const) expect(resolveCall(name, args)).toEqual({ name, args });
  });

  it("translates each mode without losing targets or passing public selectors to actions", () => {
    expect(resolveCall("browser_tabs", { action: "list" })).toEqual({ name: "browser_tabs", args: {} });
    expect(resolveCall("browser_tabs", { action: "close", tabId: 7 })).toEqual({ name: "browser_close_tab", args: { tabId: 7 } });
    for (const direction of ["back", "forward", "reload"]) {
      const args = { tabId: 7, direction };
      expect(resolveCall("browser_navigate", args)).toEqual({ name: "browser_history", args });
    }
    for (const condition of ["text", "textGone", "url"]) {
      const args = { ...target, [condition]: "item", timeout: 500 };
      expect(resolveCall("browser_wait_for", args)).toEqual({ name: "browser_wait_for", args });
    }
    expect(resolveCall("browser_wait_for", { milliseconds: 0 })).toEqual({ name: "browser_wait", args: { milliseconds: 0 } });
    expect(resolveCall("browser_fill_form", { ...target, fields: [multiple] })).toEqual({
      name: "browser_select", args: { ...target, ref: "r", values: ["a", "b"] },
    });
    expect(resolveCall("browser_webmcp", target)).toEqual({ name: "browser_webmcp_tools", args: target });
    const args = { ...target, name: "order", input: { count: 1 } };
    expect(resolveCall("browser_webmcp", args)).toEqual({ name: "browser_webmcp_call", args });
  });

  it("drops arguments a mode does not use instead of refusing them, and never turns them into an action", () => {
    expect(resolveCall("browser_tabs", { action: "list", tabId: 1 })).toEqual({ name: "browser_tabs", args: {} });
    expect(resolveCall("browser_navigate", { url: "https://a.example", direction: "", newTab: false })).toEqual({ name: "browser_navigate", args: { url: "https://a.example", newTab: false } });
    expect(resolveCall("browser_navigate", { url: null, direction: "back", newTab: false })).toEqual({ name: "browser_history", args: { direction: "back" } });
    expect(resolveCall("browser_wait_for", { text: "x", milliseconds: 1500 })).toEqual({ name: "browser_wait_for", args: { text: "x", timeout: 1500 } });
    expect(resolveCall("browser_wait_for", { milliseconds: 1, tabId: 7, text: "" })).toEqual({ name: "browser_wait", args: { milliseconds: 1 } });
    expect(resolveCall("browser_webmcp", { name: "", input: {} })).toEqual({ name: "browser_webmcp_tools", args: {} });
  });

  it.each([
    ["browser_tabs", { action: "close" }, /tabId/],
    ["browser_tabs", { action: "other" }, /list or close/],
    ["browser_navigate", {}, /exactly one/],
    ["browser_navigate", { url: "x", direction: "back" }, /exactly one/],
    ["browser_navigate", { direction: "reload", newTab: true }, /newTab/],
    ["browser_navigate", { direction: "left" }, /direction/],
    ["browser_wait_for", { timeout: 1 }, /text/],
    ["browser_webmcp", { input: { a: 1 } }, /name/],
    ["browser_fill_form", { fields: [single, multiple] }, /field alone/],
    ["browser_fill_form", { fields: [{ ref: "a", value: [1] }] }, /strings/],
    ["browser_fill_form", { fields: [{ ...multiple, extra: 1 }] }, /ref and value/],
  ] as const)("rejects invalid %s arguments %j", (name, args, message) => {
    expect(() => resolveCall(name, args)).toThrow(message);
  });
});

afterEach(() => vi.unstubAllGlobals());

// Exercise a complete model batch. Deny every approval so no unexpected write can go unnoticed.
async function batch(calls: [string, object][], overrides: Partial<Settings> = {}) {
  const settings = { ...DEFAULT_SETTINGS, model: "fixture", vision: false, checkAnswers: false, ...overrides };
  const tool_calls = calls.map(([name, args], i) => ({
    id: String(i), type: "function", function: { name, arguments: JSON.stringify(args) },
  }));
  const response = (message: object) => new Response(JSON.stringify({ choices: [{ message: { role: "assistant", ...message } }] }));
  const fetchMock = vi.fn()
    .mockResolvedValueOnce(response({ content: null, tool_calls }))
    .mockResolvedValueOnce(response({ content: "Done." }));
  vi.stubGlobal("fetch", fetchMock);
  const execute = vi.fn(async (name: string, _args: object) => name === "browser_webmcp_tools"
    ? { tools: [{ name: "order", annotations: { consequentialHint: true } }] }
    : { ok: true });
  const events: RunEvent[] = [];
  const engine = new AgentEngine({
    transport: { execute, status: () => ({ connected: true, tabs: [{ id: 7, title: "Shop", url: "https://shop.test" }] }) },
    getSettings: () => settings,
    getApiKey: () => "",
    resolveModel: async () => ({
      id: "fixture", name: "Fixture", supportsVision: settings.vision,
      free: true, metadata: {}, source: "fixture", fetchedAt: new Date().toISOString(),
    }),
    save: () => {},
    emit: (id, event) => {
      events.push(event);
      if (event.type === "approval_required") queueMicrotask(() => engine.approve(id, event.data.id, false));
    },
  });
  const run = engine.start("Use the browser.", 7);
  await vi.waitFor(() => expect(engine.activeRunId).toBeFalsy(), { interval: 5 });
  expect(run.status).toBe("completed");
  const request = await bodyJson(fetchMock.mock.calls[1][1].body);
  expect(request.tools).toEqual(wire(getModelTools(settings)));
  expect(request.messages.find((message: any) => message.role === "assistant").tool_calls).toEqual(tool_calls);
  const data = (type: string) => events.filter((e) => e.type === type).map((e) => e.data);
  return { execute, approvals: data("approval_required"), actions: data("tool_call"), results: data("tool_result"), notices: data("notice") };
}

describe("arguments a model fills in for nothing", () => {
  it("drops an empty submit, and keeps an empty text that clears a field", async () => {
    const { resolveCall } = await import("../surface");
    expect(resolveCall("browser_fill_form", { fields: [{ ref: "a", value: "" }], submit: "" })).toEqual({ name: "browser_fill_form", args: { fields: [{ ref: "a", value: "" }] } });
    expect(resolveCall("browser_type", { ref: "a", text: "", clear: true }).args.text).toBe("");
  });
});
describe("resolved actions in the agent loop", () => {
  const writes: [string, object][] = [
    ["browser_tabs", { action: "close", tabId: 7 }],
    ["browser_webmcp", { name: "save", input: { item: 1 } }],
    ["browser_navigate", { direction: "reload" }],
    ["browser_fill_form", { fields: [multiple] }],
  ];
  const resolved = [
    { tool: "browser_close_tab", args: { tabId: 7 } },
    { tool: "browser_webmcp_call", args: { tabId: 7, name: "save", input: { item: 1 } } },
    { tool: "browser_history", args: { tabId: 7, direction: "reload" } },
    { tool: "browser_select", args: { tabId: 7, ref: "r", values: ["a", "b"] } },
  ];

  it.each(["always", "risky"] as const)("shows the actual action and arguments for %s approvals", async (approvalMode) => {
    const { execute, approvals, actions, results } = await batch(writes, { approvalMode });
    expect(approvals).toMatchObject(resolved);
    expect(actions.map(({ name, args }) => ({ tool: name, args }))).toEqual(resolved);
    expect(results.every((r) => r.result.denied)).toBe(true);
    // The only thing Rove does by itself is read whether the site marks the WebMCP tool consequential.
    expect(execute.mock.calls.map(([name]) => name)).toEqual(["browser_webmcp_tools"]);
  });

  it("uses the tab's site for close, WebMCP, history and select", async () => {
    const blocked = await batch(writes, { siteRules: [{ pattern: "shop.test", action: "block" }] });
    expect(blocked.execute).not.toHaveBeenCalled();
    expect(blocked.results.map((r) => r.result)).toMatchObject(writes.map(() => ({ blocked: true, site: "shop.test" })));
    const asked = await batch(writes, { siteRules: [{ pattern: "shop.test", action: "ask" }] });
    expect(asked.approvals).toMatchObject(resolved.map((r) => ({ ...r, reason: "site rule" })));
    expect(asked.execute).not.toHaveBeenCalled();
  });

  it("confirms consequential WebMCP calls even on allowed sites in auto mode", async () => {
    const { execute, approvals } = await batch([
      ["browser_webmcp", {}], ["browser_webmcp", { name: "order" }],
    ], { approvalMode: "never", siteRules: [{ pattern: "shop.test", action: "allow" }] });
    expect(approvals).toMatchObject([{ tool: "browser_webmcp_call", reason: "the site marks this action consequential" }]);
    // The model's own listing, then Rove's check before the call. Never the call itself.
    expect(execute.mock.calls.map(([name]) => name)).toEqual(["browser_webmcp_tools", "browser_webmcp_tools"]);
  });

  it("lists and waits without risky approvals or automatic screenshots, then dispatches a legacy call", async () => {
    const { execute, approvals, results } = await batch([
      ["browser_tabs", { action: "list" }], ["browser_wait_for", { milliseconds: 0 }],
      ["browser_webmcp", {}], ["browser_webmcp_tools", target],
    ], { approvalMode: "risky", vision: true });
    expect(approvals).toEqual([]);
    expect(execute.mock.calls.map(([name]) => name)).toEqual(["browser_tabs", "browser_webmcp_tools", "browser_webmcp_tools"]);
    expect(results[1]).toMatchObject({ name: "browser_wait", result: { waited: 0 } });
  });

  it("counts grouped and legacy calls together and captures after writes only", async () => {
    const { execute, notices } = await batch([
      ["browser_webmcp", { name: "save" }],
      ["browser_webmcp_call", { name: "save" }],
      ["browser_webmcp", { name: "save" }],
    ], { vision: true });
    expect(execute.mock.calls.map(([name]) => name)).toEqual(Array(3).fill(["browser_webmcp_tools", "browser_webmcp_call", "browser_screenshot"]).flat());
    expect(notices).toContainEqual(expect.objectContaining({ kind: "repeated_action", count: 3 }));
  });

  it("refuses a missing close target before defaulting to the selected tab", async () => {
    const { execute, approvals, results } = await batch([["browser_tabs", { action: "close" }]], { approvalMode: "always" });
    expect(execute).not.toHaveBeenCalled();
    expect(approvals).toEqual([]);
    expect(results[0].error).toContain("tabId");
  });

  it("checks the resolved mode even when a group shares a disabled action's name", async () => {
    for (const disableFirst of [true, false]) {
      const { disabledTools } = without(...modes.map(([, a, , b]) => disableFirst ? a : b));
      const calls: [string, object][] = modes.map(([name, , first, , second]) => [name, disableFirst ? first : second]);
      const denied = await batch(calls, { disabledTools, approvalMode: "always" });
      expect(denied.execute).not.toHaveBeenCalled();
      expect(denied.approvals).toEqual([]);
      expect(denied.results.map((r) => r.error)).toEqual(calls.map(() => expect.stringContaining("disabled")));
      const order = [...modes.slice(1), modes[0]]; // Closing the tab comes last: the calls after it would have none.
      const enabled = await batch(order.map(([name, , first, , second]) => [name, disableFirst ? second : first]),
        { disabledTools });
      expect(enabled.results.map((r) => r.name)).toEqual(order.map(([, a, , b]) => disableFirst ? b : a));
      expect(enabled.results.flatMap((r) => r.error ?? [])).toEqual([]);
    }
  });
});
