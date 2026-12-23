import type { Settings, ToolDefinition } from "../shared/types";
import { getTools } from "./tools";

function properties(tool?: ToolDefinition): Record<string, any> {
  return (tool?.parameters.properties as Record<string, any>) ?? {};
}

/** Build the public schemas from enabled actions. Keep the action registry intact for dispatch. */
export function getModelTools(settings: Settings): ToolDefinition[] {
  const tools = new Map(getTools(settings).map((tool) => [tool.name, tool]));

  // Replace a pair in place, even when only its second action is enabled.
  function group(
    name: string,
    first: string,
    second: string,
    describe: (a?: ToolDefinition, b?: ToolDefinition) => {
      description: string;
      properties?: Record<string, unknown>;
      required?: string[];
    },
  ) {
    const a = tools.get(first), b = tools.get(second);
    const base = a ?? b;
    if (!base) return;
    const spec = describe(a, b);
    const risks = [a?.risk, b?.risk];
    tools.set(base.name, {
      name,
      description: spec.description,
      risk: risks.includes("danger") ? "danger" : risks.includes("write") ? "write" : "read",
      parameters: {
        ...base.parameters,
        properties: spec.properties ?? { ...properties(a), ...properties(b) },
        required: spec.required ?? (a && b ? [] : base.parameters.required),
      },
    });
    if (a && b) tools.delete(second);
  }

  group("browser_tabs", "browser_tabs", "browser_close_tab", (list, close) => ({
    description: list && close ? "List tabs with their IDs (default), or close one."
      : list ? list.description : "Close a tab by tabId.",
    properties: {
      action: { enum: [list && "list", close && "close"].filter(Boolean), ...(list && { default: "list" }) },
      ...properties(close),
    },
    required: list ? [] : ["action", "tabId"],
  }));
  group("browser_navigate", "browser_navigate", "browser_history", (navigate, history) => ({
    description: navigate && history
      ? "Open an HTTP(S) url (newTab for a new tab), or go back, forward or reload with direction. Returns the page."
      : (navigate ?? history)!.description,
  }));
  group("browser_wait_for", "browser_wait_for", "browser_wait", (condition, delay) => ({
    description: [
      condition && "Wait until text appears, textGone disappears, or the address contains url (timeout up to 20000 ms).",
      delay && "milliseconds alone is a fixed wait, up to 10000.",
    ].filter(Boolean).join(" "),
  }));
  group("browser_fill_form", "browser_fill_form", "browser_select", (fill, select) => {
    if (!select) return { description: fill!.description };
    const { fields, submit } = properties(fill);
    const { ref, values, ...target } = properties(select);
    const value = fill ? { anyOf: [fields.items.properties.value, values] } : values;
    return {
      description: [
        fill && "Set fields by ref: text, an option's value or label, or true/false for a checkbox, radio or switch, dates as YYYY-MM-DD, also where a calendar opens. To send the form in the same call, give submit the ref of its button.",
        "For a multiple select, one field alone with a list of option values.",
      ].filter(Boolean).join(" "),
      properties: {
        ...target,
        ...(submit ? { submit } : {}),
        fields: {
          type: "array", minItems: 1, maxItems: fields?.maxItems ?? 1,
          items: { type: "object", properties: { ref, value }, required: ["ref", "value"], additionalProperties: false },
        },
      },
      required: ["fields"],
    };
  });
  group("browser_webmcp", "browser_webmcp_tools", "browser_webmcp_call", (list, call) => ({
    description: [
      list && "Tools the page itself offers to agents (WebMCP): without name, list them; one that does the job beats clicking.",
      call && "With name and input matching its inputSchema, run one: the site's own code, which may change data there.",
    ].filter(Boolean).join(" "),
  }));
  return [...tools.values()].map((tool) => ({ ...tool, parameters: offered(tool.parameters) }));
}

/** Keywords that only Rove's own check needs: executeTool still holds every call to them. */
const OWN_KEYWORDS = new Set(["minimum", "maximum", "minLength", "maxLength", "minItems", "maxItems", "additionalProperties", "pattern"]);
function offered(schema: any): any {
  if (Array.isArray(schema)) return schema.map(offered);
  if (!schema || typeof schema !== "object") return schema;
  return Object.fromEntries(Object.entries(schema)
    .filter(([key, value]) => !OWN_KEYWORDS.has(key) && !(key === "required" && Array.isArray(value) && !value.length))
    .map(([key, value]) => [key, key === "properties" ? Object.fromEntries(Object.entries(value as object).map(([name, item]) => [name, offered(item)])) : offered(value)]));
}

const blank = (value: unknown) => value === undefined || value === null || value === "";

/** Translate only the public syntax. Callers check availability and validate the resolved action.
 *  Models often send a mode's unused arguments as "", null or false: those are dropped, not refused. */
export function resolveCall(name: string, args: Record<string, any>): { name: string; args: Record<string, any> } {
  if (["browser_navigate", "browser_wait_for", "browser_webmcp", "browser_fill_form", "browser_logs"].includes(name))
    args = Object.fromEntries(Object.entries(args).filter(([, value]) => !blank(value)));
  switch (name) {
    case "browser_tabs": {
      const { action = "list", ...rest } = args;
      if (action === "close") {
        if (!Number.isInteger(args.tabId) || args.tabId < 1)
          throw new Error("Closing a tab requires a positive integer tabId.");
        return { name: "browser_close_tab", args: rest };
      }
      if (action !== "list") throw new Error("browser_tabs action must be list or close.");
      return { name, args: {} };
    }
    case "browser_navigate":
      if (("url" in args) === ("direction" in args))
        throw new Error("Provide exactly one of url or direction.");
      if ("direction" in args) {
        if (args.newTab === true) throw new Error("Use newTab only with url.");
        if (!["back", "forward", "reload"].includes(args.direction))
          throw new Error("direction must be back, forward or reload.");
        const { newTab: _, ...rest } = args;
        return { name: "browser_history", args: rest };
      }
      break;
    case "browser_wait_for":
      {
        // With a condition, a stray milliseconds can only mean how long to wait for it.
        const { milliseconds, ...rest } = args;
        if ("text" in args || "textGone" in args || "url" in args)
          return { name, args: milliseconds === undefined || "timeout" in args ? rest : { ...rest, timeout: milliseconds } };
        if (milliseconds === undefined) throw new Error("Provide text, textGone, url or milliseconds.");
        return { name: "browser_wait", args: { milliseconds } };
      }
    case "browser_fill_form": {
      const { fields, ...target } = args;
      if (!Array.isArray(fields) || !fields.some((field) => Array.isArray(field?.value))) break;
      if (fields.length !== 1) throw new Error("Send the multiple-select field alone.");
      const [field] = fields;
      if (Object.keys(target).some((key) => key !== "tabId" && key !== "frameId") ||
          Object.keys(field).some((key) => key !== "ref" && key !== "value"))
        throw new Error("Use only ref and value for the field, with optional tabId and frameId.");
      if (!field.value.length || !field.value.every((item: unknown) => typeof item === "string"))
        throw new Error("A multiple select needs a non-empty array of strings.");
      return { name: "browser_select", args: { ...target, ref: field.ref, values: field.value } };
    }
    case "browser_webmcp":
      if ("name" in args) {
        if (typeof args.name !== "string" || !args.name.trim())
          throw new Error("Provide a non-empty WebMCP tool name or omit name to list tools.");
        return { name: "browser_webmcp_call", args };
      }
      if (Object.keys(args.input ?? {}).length) throw new Error("WebMCP input requires a tool name.");
      {
        const { input: _, ...rest } = args;
        return { name: "browser_webmcp_tools", args: rest };
      }
  }
  return { name, args };
}
