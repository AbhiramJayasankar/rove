import { Validator } from "@cfworker/json-schema";
import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS } from "../../shared/defaults";
import type { Settings, ToolDefinition } from "../../shared/types";
import { getModelTools, resolveCall } from "../surface";
import { getTools } from "../tools";

/**
 * Parameters that are intentionally omitted from the public tool schema while still
 * accepted by resolveCall / the action handler. Each entry must include a reason.
 */
const ACCEPTED_NOT_OFFERED: Record<string, string> = {};

/**
 * How grouped public tools map to their underlying BUILTIN_TOOLS actions.
 * Actions not listed here map 1:1 to a public tool of the same name.
 */
type ParamMapping = {
  /** Path inside the public tool's schema (supports `array[].prop` notation). */
  publicPath: string;
  /** Optional branch check when a public parameter accepts `anyOf` types. */
  matchBranch?: (schema: Record<string, any>) => boolean;
};

type ActionMapping = {
  publicName: string;
  /** Selector fields required on the public call so resolveCall routes to this action. */
  modeArgs?: Record<string, unknown>;
  /** Public parameter paths that must NOT be set when targeting this action. */
  omit?: string[];
  /** Action parameters whose public location differs from their action name. */
  paramMap?: Record<string, ParamMapping>;
  /** Build extra minimal fields needed for resolveCall to choose this action. */
  baseCall?: (pub: ToolDefinition) => Record<string, unknown>;
  /** Extra selector enum check (e.g. browser_tabs.action must offer "list"/"close"). */
  requiredEnum?: { path: string; value: unknown };
};

const isStringArray = (schema: Record<string, any>) =>
  schema?.type === "array" && schema?.items?.type === "string";

const GROUP_MAP: Record<string, ActionMapping> = {
  browser_tabs: {
    publicName: "browser_tabs",
    modeArgs: { action: "list" },
    omit: ["tabId"],
    requiredEnum: { path: "action", value: "list" },
  },
  browser_close_tab: {
    publicName: "browser_tabs",
    modeArgs: { action: "close" },
    requiredEnum: { path: "action", value: "close" },
  },
  browser_navigate: {
    publicName: "browser_navigate",
    omit: ["direction"],
    baseCall: (pub) => {
      const urlSchema = getSchemaAt(pub.parameters, "url");
      return urlSchema ? { url: sampleValue(urlSchema, "url") } : {};
    },
  },
  browser_history: {
    publicName: "browser_navigate",
    omit: ["url", "newTab"],
    baseCall: (pub) => {
      const dirSchema = getSchemaAt(pub.parameters, "direction");
      return dirSchema ? { direction: sampleValue(dirSchema, "direction") } : {};
    },
  },
  browser_wait_for: {
    publicName: "browser_wait_for",
    omit: ["milliseconds"],
    baseCall: (pub) => {
      const textSchema = getSchemaAt(pub.parameters, "text");
      return textSchema ? { text: sampleValue(textSchema, "text") } : {};
    },
  },
  browser_wait: {
    publicName: "browser_wait_for",
    omit: ["text", "textGone", "url", "timeout", "tabId", "frameId"],
  },
  browser_fill_form: {
    publicName: "browser_fill_form",
    baseCall: (pub) => {
      const fieldsSchema = getSchemaAt(pub.parameters, "fields");
      return fieldsSchema ? { fields: [sampleFormField(fieldsSchema, false)] } : {};
    },
  },
  browser_select: {
    publicName: "browser_fill_form",
    omit: ["submit"],
    paramMap: {
      ref: { publicPath: "fields[].ref" },
      values: { publicPath: "fields[].value", matchBranch: isStringArray },
    },
    baseCall: (pub) => {
      const fieldsSchema = getSchemaAt(pub.parameters, "fields");
      return fieldsSchema ? { fields: [sampleFormField(fieldsSchema, true)] } : {};
    },
  },
  browser_webmcp_tools: {
    publicName: "browser_webmcp",
    omit: ["name", "input"],
  },
  browser_webmcp_call: {
    publicName: "browser_webmcp",
    baseCall: (pub) => {
      const nameSchema = getSchemaAt(pub.parameters, "name");
      return nameSchema ? { name: sampleValue(nameSchema, "name") } : {};
    },
  },
};

function validatorFor(schema: Record<string, any>) {
  return new Validator(
    schema,
    String(schema.$schema || "").includes("2020-12")
      ? "2020-12"
      : String(schema.$schema || "").includes("2019-09")
        ? "2019-09"
        : "7",
    false,
  );
}

/** Retrieve a nested property schema using `a.b` or `fields[].ref` path notation. */
function getSchemaAt(
  root: Record<string, any>,
  path: string,
  matchBranch?: (schema: Record<string, any>) => boolean,
): Record<string, any> | undefined {
  let current: Record<string, any> | undefined = root;
  for (const segment of path.split(".")) {
    if (!current) return undefined;
    if (segment.endsWith("[]")) {
      const key = segment.slice(0, -2);
      const arr = current.properties?.[key];
      if (!arr || arr.type !== "array" || !arr.items || typeof arr.items !== "object") return undefined;
      current = arr.items as Record<string, any>;
    } else {
      current = current.properties?.[segment];
    }
  }
  if (!current) return undefined;
  if (matchBranch) {
    if (Array.isArray(current.anyOf)) return current.anyOf.find(matchBranch);
    return matchBranch(current) ? current : undefined;
  }
  return current;
}

/** Collect every property path (including nested objects and array item objects) in a JSON schema. */
function collectParams(
  schema: Record<string, any>,
  prefix = "",
): Array<{ path: string; key: string; schema: Record<string, any> }> {
  const out: Array<{ path: string; key: string; schema: Record<string, any> }> = [];
  const props = schema.properties as Record<string, Record<string, any>> | undefined;
  if (!props) return out;
  for (const [key, prop] of Object.entries(props)) {
    const path = prefix ? `${prefix}.${key}` : key;
    out.push({ path, key, schema: prop });
    if (prop.type === "object" && prop.properties) {
      out.push(...collectParams(prop, path));
    } else if (prop.type === "array" && prop.items?.type === "object" && prop.items.properties) {
      out.push(...collectParams(prop.items, `${path}[]`));
    }
  }
  return out;
}

function sampleFormField(fieldsSchema: Record<string, any>, multiSelect: boolean): Record<string, unknown> {
  const itemProps = fieldsSchema?.items?.properties ?? {};
  const ref = itemProps.ref ? sampleValue(itemProps.ref, "ref") : "r1";
  const valueSchema = itemProps.value;
  if (multiSelect) {
    const arrSchema = Array.isArray(valueSchema?.anyOf)
      ? valueSchema.anyOf.find(isStringArray)
      : isStringArray(valueSchema)
        ? valueSchema
        : undefined;
    return { ref, value: arrSchema ? sampleValue(arrSchema, "value") : ["a"] };
  }
  const scalarSchema = Array.isArray(valueSchema?.anyOf)
    ? valueSchema.anyOf.find((s: Record<string, any>) => !isStringArray(s))
    : valueSchema;
  return { ref, value: scalarSchema ? sampleValue(scalarSchema, "value") : "x" };
}

function sampleValue(schema: Record<string, any>, key: string): any {
  if (Array.isArray(schema.enum) && schema.enum.length > 0) return schema.enum[0];
  if (Array.isArray(schema.anyOf) && schema.anyOf.length > 0) {
    const nonArray = schema.anyOf.find((s: Record<string, any>) => s.type !== "array");
    return sampleValue(nonArray ?? schema.anyOf[0], key);
  }
  const types = Array.isArray(schema.type) ? schema.type : schema.type ? [schema.type] : [];
  if (types.includes("string")) {
    if (key === "url") return "https://example.com";
    if (key === "requestId") return "r1"; // Its form is described in words; the pattern is not sent to the model.
    if (schema.pattern === "^r[0-9]{1,9}$") return "r1";
    return "x".repeat(Math.max(1, schema.minLength ?? 1));
  }
  if (types.includes("integer")) {
    const min = typeof schema.minimum === "number" ? schema.minimum : 0;
    const max = typeof schema.maximum === "number" ? schema.maximum : Infinity;
    return Math.min(max, Math.max(1, min));
  }
  if (types.includes("number")) {
    const min = typeof schema.minimum === "number" ? schema.minimum : 0;
    const max = typeof schema.maximum === "number" ? schema.maximum : Infinity;
    return Math.min(max, Math.max(1, min));
  }
  if (types.includes("boolean")) return true;
  if (types.includes("array")) {
    const count = Math.max(1, schema.minItems ?? 1);
    const items = (schema.items as Record<string, any>) ?? { type: "string" };
    return Array.from({ length: count }, () => sampleValue(items, key));
  }
  if (types.includes("object")) {
    const obj: Record<string, unknown> = {};
    for (const req of (schema.required ?? []) as string[]) {
      const prop = schema.properties?.[req];
      obj[req] = prop ? sampleValue(prop, req) : "x";
    }
    return obj;
  }
  return "x";
}

/** Set a value on a call object following `a.b` or `fields[].ref` notation. */
function setAt(target: Record<string, any>, path: string, value: unknown): void {
  const parts = path.split(".");
  let current: any = target;
  for (let i = 0; i < parts.length - 1; i++) {
    const part = parts[i];
    if (part.endsWith("[]")) {
      const key = part.slice(0, -2);
      if (!Array.isArray(current[key]) || !current[key].length) current[key] = [{}];
      current = current[key][0];
    } else {
      const key = part;
      if (!current[key] || typeof current[key] !== "object") current[key] = {};
      current = current[key];
    }
  }
  current[parts.at(-1)!] = value;
}

/** Read a value from a resolved action args object using `a.b` or `fields[].ref` notation. */
function getAt(target: Record<string, any>, path: string): { found: boolean; value: unknown } {
  const parts = path.split(".");
  let current: any = target;
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (current == null || typeof current !== "object") return { found: false, value: undefined };
    if (part.endsWith("[]")) {
      const key = part.slice(0, -2);
      if (!Array.isArray(current[key]) || !current[key].length) return { found: false, value: undefined };
      current = current[key][0];
    } else {
      if (!(part in current)) return { found: false, value: undefined };
      current = current[part];
    }
  }
  return { found: true, value: current };
}

function valuesEqual(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Check that every action in `actions`, every parameter (including nested object/array
 * fields), and every enum value can be reached through a public call built from `publicTools`
 * and translated by `resolveCall`, and that every resulting call passes the action's own
 * JSON Schema validation.
 *
 * Returns a list of human-readable failure messages; empty means everything is reachable.
 */
export function checkReach(
  actions: ToolDefinition[],
  publicTools: ToolDefinition[],
  allowList: Record<string, string> = ACCEPTED_NOT_OFFERED,
): string[] {
  const failures: string[] = [];

  // 1. Every public tool name must be unique.
  const seenNames = new Set<string>();
  for (const pub of publicTools) {
    if (seenNames.has(pub.name)) failures.push(`Duplicate public tool name: ${pub.name}`);
    seenNames.add(pub.name);
  }

  const byName = new Map(publicTools.map((t) => [t.name, t]));

  const buildBaseCall = (action: ToolDefinition, pub: ToolDefinition, mapping: ActionMapping): Record<string, any> => {
    const call: Record<string, any> = {};
    if (mapping.modeArgs) Object.assign(call, structuredClone(mapping.modeArgs));
    if (mapping.baseCall) Object.assign(call, mapping.baseCall(pub));
    // Fill required action parameters from what the public tool offers.
    for (const req of ((action.parameters.required ?? []) as string[])) {
      const mapped = mapping.paramMap?.[req];
      const pubPath = mapped?.publicPath ?? req;
      const existing = getAt(call, pubPath);
      if (existing.found) continue;
      const pubSchema = getSchemaAt(pub.parameters, pubPath, mapped?.matchBranch);
      if (pubSchema) setAt(call, pubPath, sampleValue(pubSchema, req));
    }
    for (const omitted of mapping.omit ?? []) delete call[omitted];
    return call;
  };

  // 2. Check every action, parameter, and enum value.
  for (const action of actions) {
    const mapping: ActionMapping = GROUP_MAP[action.name] ?? { publicName: action.name };
    const pub = byName.get(mapping.publicName);
    if (!pub) {
      failures.push(`Lost action ${action.name}: public tool ${mapping.publicName} is not offered`);
      continue;
    }

    if (mapping.requiredEnum) {
      const enumSchema = getSchemaAt(pub.parameters, mapping.requiredEnum.path);
      if (!Array.isArray(enumSchema?.enum) || !enumSchema.enum.includes(mapping.requiredEnum.value)) {
        failures.push(
          `Lost action ${action.name}: enum value ${mapping.requiredEnum.path}=${JSON.stringify(mapping.requiredEnum.value)} is not offered by public tool ${pub.name}`,
        );
        continue;
      }
    }

    const actionValidator = validatorFor(action.parameters);

    // Base call reaches the action and validates against its schema.
    const baseCall = buildBaseCall(action, pub, mapping);
    try {
      const resolved = resolveCall(pub.name, structuredClone(baseCall));
      if (resolved.name !== action.name) {
        failures.push(`Lost action ${action.name}: base call on ${pub.name} resolved to ${resolved.name}`);
      } else {
        const validation = actionValidator.validate(resolved.args);
        if (!validation.valid) {
          failures.push(
            `Invalid resolved base call for ${action.name}: ${validation.errors.map((e) => `${e.instanceLocation || "/"} ${e.error}`).join("; ")}`,
          );
        }
      }
    } catch (error) {
      failures.push(
        `Lost action ${action.name}: base call on ${pub.name} threw (${error instanceof Error ? error.message : String(error)})`,
      );
    }

    // Check every parameter and enum value defined on the action.
    for (const param of collectParams(action.parameters)) {
      const mapped = mapping.paramMap?.[param.path];
      const pubPath = mapped?.publicPath ?? param.path;
      const pubSchema = getSchemaAt(pub.parameters, pubPath, mapped?.matchBranch);

      if (!pubSchema) {
        // Test whether resolveCall still accepts this parameter even though it isn't offered.
        const probeCall = buildBaseCall(action, pub, mapping);
        setAt(probeCall, pubPath, sampleValue(param.schema, param.key));
        let stillAccepted = false;
        try {
          const resolved = resolveCall(pub.name, probeCall);
          stillAccepted =
            resolved.name === action.name &&
            getAt(resolved.args, param.path).found &&
            actionValidator.validate(resolved.args).valid;
        } catch {
          stillAccepted = false;
        }
        const allowKey = `${action.name}.${param.path}`;
        const reason = allowList[allowKey];
        if (stillAccepted) {
          if (!reason?.trim()) {
            failures.push(
              `Lost parameter ${allowKey}: not offered by public tool ${pub.name} (still accepted by resolveCall; list it in ACCEPTED_NOT_OFFERED with a reason if intentional)`,
            );
          }
        } else {
          failures.push(`Lost parameter ${allowKey}: not offered by public tool ${pub.name}`);
        }
        continue;
      }

      if (Array.isArray(param.schema.enum)) {
        for (const enumValue of param.schema.enum) {
          if (!Array.isArray(pubSchema.enum) || !pubSchema.enum.includes(enumValue)) {
            failures.push(
              `Lost enum value ${action.name}.${param.path}=${JSON.stringify(enumValue)}: not offered by public tool ${pub.name}`,
            );
            continue;
          }
          const call = buildBaseCall(action, pub, mapping);
          setAt(call, pubPath, enumValue);
          try {
            const resolved = resolveCall(pub.name, structuredClone(call));
            if (resolved.name !== action.name) {
              failures.push(
                `Lost enum value ${action.name}.${param.path}=${JSON.stringify(enumValue)}: resolved to ${resolved.name}`,
              );
              continue;
            }
            const got = getAt(resolved.args, param.path);
            if (!got.found || !valuesEqual(got.value, enumValue)) {
              failures.push(
                `Lost enum value ${action.name}.${param.path}=${JSON.stringify(enumValue)}: missing or altered in resolved args`,
              );
              continue;
            }
            const validation = actionValidator.validate(resolved.args);
            if (!validation.valid) {
              failures.push(
                `Invalid resolved call for ${action.name}.${param.path}=${JSON.stringify(enumValue)}: ${validation.errors.map((e) => `${e.instanceLocation || "/"} ${e.error}`).join("; ")}`,
              );
            }
          } catch (error) {
            failures.push(
              `Lost enum value ${action.name}.${param.path}=${JSON.stringify(enumValue)}: resolveCall threw (${error instanceof Error ? error.message : String(error)})`,
            );
          }
        }
        continue;
      }

      // Non-enum parameter: build a call from what the public definition offers.
      const value =
        action.name === "browser_select" && param.path === "values"
          ? sampleValue(pubSchema, param.key)
          : sampleValue(pubSchema, param.key);
      const call = buildBaseCall(action, pub, mapping);
      // Wait conditions are mutually exclusive in typical usage, though resolveCall allows one.
      if (action.name === "browser_wait_for" && ["text", "textGone", "url"].includes(param.path)) {
        delete call.text;
        delete call.textGone;
        delete call.url;
      }
      setAt(call, pubPath, value);
      try {
        const resolved = resolveCall(pub.name, structuredClone(call));
        if (resolved.name !== action.name) {
          failures.push(
            `Lost parameter ${action.name}.${param.path}: call on ${pub.name} resolved to ${resolved.name}`,
          );
          continue;
        }
        const got = getAt(resolved.args, param.path);
        if (!got.found) {
          failures.push(
            `Lost parameter ${action.name}.${param.path}: missing from resolved ${action.name} args`,
          );
          continue;
        }
        const validation = actionValidator.validate(resolved.args);
        if (!validation.valid) {
          failures.push(
            `Invalid resolved call for ${action.name}.${param.path}: ${validation.errors.map((e) => `${e.instanceLocation || "/"} ${e.error}`).join("; ")}`,
          );
        }
      } catch (error) {
        failures.push(
          `Lost parameter ${action.name}.${param.path}: resolveCall threw (${error instanceof Error ? error.message : String(error)})`,
        );
      }
    }
  }

  return failures;
}

describe("tool reachability", () => {
  it("reaches every default-enabled action, parameter, and enum value through getModelTools", () => {
    const actions = getTools(DEFAULT_SETTINGS);
    const publicTools = getModelTools(DEFAULT_SETTINGS);
    expect(checkReach(actions, publicTools)).toEqual([]);
  });

  it("reaches the four off-by-default tools when switched on", () => {
    const allOn: Settings = { ...DEFAULT_SETTINGS, disabledTools: [] };
    const offByDefault = DEFAULT_SETTINGS.disabledTools;
    expect(offByDefault).toHaveLength(4);
    const actions = getTools(allOn).filter((t) => offByDefault.includes(t.name));
    expect(actions.map((t) => t.name).sort()).toEqual([...offByDefault].sort());
    const publicTools = getModelTools(allOn);
    expect(checkReach(actions, publicTools)).toEqual([]);
  });

  it("reaches web_search when enabled", () => {
    const withSearch: Settings = { ...DEFAULT_SETTINGS, webSearch: "exa" };
    const actions = getTools(withSearch).filter((t) => t.name === "web_search");
    expect(actions).toHaveLength(1);
    expect(checkReach(actions, getModelTools(withSearch))).toEqual([]);
  });

  it("fails with clear messages when a parameter or enum value is removed from a public tool", () => {
    const actions = getTools(DEFAULT_SETTINGS);

    const missingParam = structuredClone(getModelTools(DEFAULT_SETTINGS));
    const snapshot = missingParam.find((t) => t.name === "browser_snapshot")!;
    delete (snapshot.parameters.properties as Record<string, unknown>).viewportOnly;
    const paramFailures = checkReach(actions, missingParam, {});
    expect(paramFailures.some((m) => m.includes("browser_snapshot.viewportOnly") && m.includes("ACCEPTED_NOT_OFFERED"))).toBe(true);
    // Listing it in the allow-list with a reason explicitly permits it.
    expect(checkReach(actions, missingParam, { "browser_snapshot.viewportOnly": "kept for compatibility" })).toEqual([]);

    const missingEnum = structuredClone(getModelTools(DEFAULT_SETTINGS));
    const click = missingEnum.find((t) => t.name === "browser_click")!;
    (click.parameters.properties as Record<string, any>).button.enum = ["left", "right"];
    const enumFailures = checkReach(actions, missingEnum, {});
    expect(enumFailures.some((m) => m.includes("browser_click.button") && m.includes("middle"))).toBe(true);

    const dup = [...getModelTools(DEFAULT_SETTINGS), getModelTools(DEFAULT_SETTINGS)[0]];
    expect(checkReach(actions, dup).some((m) => m.includes("Duplicate public tool name"))).toBe(true);
  });
});
