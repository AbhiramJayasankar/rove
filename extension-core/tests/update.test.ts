import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Updates, versionInFolder } from "../../extension-src/update";

// A newer version in Rove's own folder: noticed once it is complete, loaded when Rove has nothing to do.
const running = { name: "Rove", version: "2.17.0", manifest_version: 3, permissions: ["tabs"], host_permissions: ["https://*/*"], background: { service_worker: "runtime.js" } };
let session: Record<string, unknown>, folder: Record<string, string>, stored: Record<string, unknown>, manifest: Record<string, unknown>;
const put = (change: object = {}) => { folder["manifest.json"] = JSON.stringify({ ...running, version: "2.18.0", ...change }); };
beforeEach(() => {
  folder = { "manifest.json": JSON.stringify(running), "runtime.js": "worker", "index.html": "<html></html>" };
  stored = {}; session = {}; manifest = { ...running };
  vi.stubGlobal("chrome", {
    runtime: { getManifest: () => manifest, getURL: (name: string) => name },
    storage: { session: { get: async (key: string) => ({ [key]: session[key] }), set: async (value: object) => void Object.assign(session, value), remove: async (key: string) => void delete session[key] }, local: { get: async (key: string) => ({ [key]: stored[key] }), set: async (value: object) => void Object.assign(stored, value) } },
  });
  vi.stubGlobal("fetch", async (name: string) => (name in folder ? new Response(folder[name]) : new Response("", { status: 404 })));
});
afterEach(() => vi.unstubAllGlobals());
function setup() {
  const at = { now: 0, idle: true };
  const restart = vi.fn();
  // A new worker for every look, as when Chrome has ended the last one.
  const updates = { check: () => new Updates({ idle: () => at.idle, restart, now: () => at.now }).check() };
  return { at, restart, minute: async () => { at.now += 60_000; await updates.check(); } };
}

describe("a new version in the folder", () => {
  it("is loaded once it has looked the same for a while, and tried only once", async () => {
    const { restart, minute } = setup();
    await minute(); await minute();
    expect(restart).not.toHaveBeenCalled(); // The same version.
    put();
    await minute();
    expect(restart).not.toHaveBeenCalled();
    folder["runtime.js"] = "worker, longer"; // Still being copied.
    await minute();
    expect(restart).not.toHaveBeenCalled();
    await minute();
    expect(restart).toHaveBeenCalledOnce();
    await minute(); await minute(); await minute();
    expect(restart).toHaveBeenCalledOnce();
  });
  it("waits while Rove has something to do", async () => {
    const { at, restart, minute } = setup();
    put();
    at.idle = false;
    await minute(); await minute(); await minute();
    expect(restart).not.toHaveBeenCalled();
    at.idle = true;
    await minute(); await minute();
    expect(restart).toHaveBeenCalledOnce();
  });
  it("is left to the user when it asks for more permissions", async () => {
    const { restart, minute } = setup();
    put({ permissions: ["tabs", "history"] });
    await minute(); await minute(); await minute();
    expect(restart).not.toHaveBeenCalled();
    expect(await versionInFolder()).toMatchObject({ version: "2.18.0", samePermissions: false });
  });
  it.each([
    ["a half-copied page", () => { put(); folder["index.html"] = "<html>"; }],
    ["a missing worker", () => { put(); delete folder["runtime.js"]; }],
    ["a broken manifest", () => { folder["manifest.json"] = '{"name":"Rove","ver'; }],
    ["another extension", () => put({ name: "Other" })],
    ["a copy from the store", () => { put(); manifest.update_url = "https://clients2.google.com/service/update2/crx"; }],
  ])("%s does not count", async (_label, change) => {
    change();
    expect(await versionInFolder()).toBeNull();
  });
});
