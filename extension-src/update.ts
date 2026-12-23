/** Rove runs from a folder, and Chrome goes on running the version it loaded when newer files are put there. This
 *  notices them. A copy from the Chrome Web Store is updated by Chrome itself and never gets here. */
export const UPDATE_ALARM = "rove-update";
const TRIED_KEY = "updateTried", SEEN_KEY = "updateSeen";
/** Copying a version into the folder takes a moment: it has to look the same twice, this far apart. */
const SETTLED_MS = 20_000;

type Manifest = { name?: string; version?: string; manifest_version?: number; permissions?: string[]; host_permissions?: string[]; background?: { service_worker?: string } };
const file = async (name: string) => {
  const response = await fetch(chrome.runtime.getURL(name), { cache: "no-store" });
  if (!response.ok) throw new Error(`${name} is missing`);
  return response.text();
};
/** The version in the folder when it is another one than the one that runs, and whether it asks for more. */
export async function versionInFolder(): Promise<{ version: string; mark: string; samePermissions: boolean } | null> {
  const running = chrome.runtime.getManifest() as Manifest & { update_url?: string };
  if (running.update_url) return null;
  try {
    const text = await file("manifest.json");
    const found = JSON.parse(text) as Manifest;
    if (!found.version || found.version === running.version || found.name !== running.name || found.manifest_version !== 3) return null;
    // Both are read whole: a half-copied version does not count, and must not look settled.
    const [worker, page] = await Promise.all([file(found.background?.service_worker ?? "runtime.js"), file("index.html")]);
    if (!worker || !page.includes("</html>")) return null;
    const asks = ({ permissions = [], host_permissions = [] }: Manifest) => [...permissions, ...host_permissions].sort().join();
    return { version: found.version, mark: `${text}\n${worker.length}\n${page}`, samePermissions: asks(found) === asks(running) };
  } catch {
    return null;
  }
}

export class Updates {
  private checking = false;
  /** idle: nothing runs, no page of Rove is open and no tab is being controlled. */
  constructor(private deps: { idle: () => boolean; restart?: () => void; now?: () => number }) {}
  async watch() {
    if ((chrome.runtime.getManifest() as { update_url?: string }).update_url) return;
    await chrome.alarms.create(UPDATE_ALARM, { periodInMinutes: 1 });
  }
  /** Restarts Rove with the version in its folder once that is complete and Rove has nothing to do. */
  async check() {
    if (this.checking || !this.deps.idle()) return;
    this.checking = true;
    try {
      const found = await versionInFolder();
      const now = (this.deps.now ?? Date.now)();
      // Kept outside the worker: with nothing to do, Chrome ends it before the next look.
      const { [SEEN_KEY]: seen } = (await chrome.storage.session.get(SEEN_KEY)) as { [SEEN_KEY]?: { mark: string; at: number } };
      if (!found) return void (seen && (await chrome.storage.session.remove(SEEN_KEY)));
      if (seen?.mark !== found.mark) return void (await chrome.storage.session.set({ [SEEN_KEY]: { mark: found.mark, at: now } }));
      // One that asks for more permissions is left to the user, who sees a notice in the panel.
      if (now - seen.at < SETTLED_MS || !found.samePermissions) return;
      const { [TRIED_KEY]: tried } = await chrome.storage.local.get(TRIED_KEY);
      if (tried === found.version) return; // It did not take. Trying every minute would never end.
      await chrome.storage.local.set({ [TRIED_KEY]: found.version });
      if (this.deps.idle()) (this.deps.restart ?? (() => chrome.runtime.reload()))();
    } finally {
      this.checking = false;
    }
  }
}
