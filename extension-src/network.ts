/**
 * Chrome's Network events, shared. They are switched on and off per debugger session, and a plain
 * Network.disable from one user of them silences every other one. So each user holds a claim:
 *
 *   const release = await network.acquire(tabId, sessionId);
 *   try { … } finally { await release(); }
 *
 * The first claim on a session sends Network.enable, the last one released sends Network.disable.
 */
export type Send = (tabId: number, method: string, params: Record<string, unknown>, sessionId?: string) => Promise<any>;
export type NetworkClaims = ReturnType<typeof createNetworkClaims>;

/** Chrome's own store of response bodies, which Network.enable would otherwise size for DevTools. One size
 *  for everyone: only the first claim sends it. */
export const NETWORK_LIMITS = { maxTotalBufferSize: 10_000_000, maxResourceBufferSize: 2_000_000 };

type Session = { claims: number; enabled: Promise<unknown> };

export function createNetworkClaims(send: Send) {
  const tabs = new Map<number, Map<string, Session>>();
  const get = (tabId: number, sessionId?: string) => tabs.get(tabId)?.get(sessionId ?? "");
  function drop(tabId: number, sessionId?: string) {
    const sessions = tabs.get(tabId);
    sessions?.delete(sessionId ?? "");
    if (!sessions?.size) tabs.delete(tabId);
  }
  const disable = (tabId: number, sessionId?: string) => send(tabId, "Network.disable", {}, sessionId).then(() => {}, () => {});

  /** Resolves once Chrome sends Network events for this session. Rejects, holding nothing, if it will not. */
  async function acquire(tabId: number, sessionId?: string): Promise<() => Promise<void>> {
    let session = get(tabId, sessionId);
    if (!session) {
      session = { claims: 0, enabled: send(tabId, "Network.enable", NETWORK_LIMITS, sessionId) };
      if (!tabs.has(tabId)) tabs.set(tabId, new Map());
      tabs.get(tabId)!.set(sessionId ?? "", session);
    }
    const mine = session;
    mine.claims++;
    let held = true;
    // Safe to call twice, and after the tab or frame is gone: a claim never touches the session that replaced its own.
    const release = async () => {
      if (!held) return;
      held = false;
      if (--mine.claims > 0 || get(tabId, sessionId) !== mine) return;
      drop(tabId, sessionId);
      await disable(tabId, sessionId);
    };
    try {
      await mine.enabled;
    } catch (error) {
      await release(); // Chrome may still act on a command it was slow to answer.
      throw error;
    }
    return release;
  }
  /** The debugger let go of a tab, or of one session in it: Chrome has switched the events off itself. */
  function forget(tabId: number, sessionId?: string) {
    if (sessionId === undefined) tabs.delete(tabId);
    else drop(tabId, sessionId);
  }
  return { acquire, forget };
}
