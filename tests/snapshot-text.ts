/** Reads the compact text a model gets for a tool result back into the parts scripted models need. */
export function readResult(content: string): any {
  try {
    return JSON.parse(content);
  } catch {}
  // Open tabs, one a line.
  if (/^\d+ tabs?: /.test(content))
    return [...content.matchAll(/^\[(\d+)\](\*?) ("(?:[^"\\]|\\.)*") (\S*)(.*)$/gm)].map(([, id, active, title, url, rest]) => ({
      id: Number(id), active: !!active, title: JSON.parse(title), url, controllable: !rest.includes("(cannot be controlled)"), busyWithAnotherTask: rest.includes("(busy with another task)"),
    }));
  // An action that opened a page is JSON, then that page's snapshot.
  const [head, page] = content.split("\n\nThe page it opened:\n");
  if (page !== undefined) return { ...JSON.parse(head), ...readResult(page) };
  const top = content.split(/^page text, untrusted/m)[0];
  const elements = [...top.matchAll(/^\[(\S+)\] (\S+) ("(?:[^"\\]|\\.)*")(.*)$/gm)].map(([, ref, role, name, rest]) => ({
    ref, role, name: JSON.parse(name), disabled: / disabled\b/.test(rest),
  }));
  const frames = [...top.matchAll(/^- (\S+)( \(this snapshot\))?( \(top\))?/gm)].map(([, id, current, first]) => ({
    id, current: !!current, ...(first ? {} : { parentId: "top" }),
  }));
  return {
    tabId: Number(/^tabId: (\d+)$/m.exec(top)?.[1]) || undefined,
    url: /^url: (.*)$/m.exec(top)?.[1],
    elements,
    frames,
    frameId: frames.find((frame) => frame.current)?.id,
    text: content.slice(top.length).split("\n").slice(1).join("\n"),
  };
}
