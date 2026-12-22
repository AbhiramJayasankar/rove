// formatSnapshot as in Rove 2.15.0: what a model was sent then, for the reading tests to compare sizes with.
// Do not edit it.
const BUDGET = 64000;
/** As much as one read may ask for (browser_snapshot's textLimit); the default read is 6,000. */
const TEXT_LIMIT = 18000;
const OPTION_LIMIT = 30;

type Data = Record<string, any>;
export const isSnapshot = (value: unknown): value is Data =>
  !!value && typeof value === "object" && !Array.isArray(value) &&
  Array.isArray((value as Data).elements) && typeof (value as Data).text === "string";

// Anything a reader could take for a line break: white space, control characters, NEL.
const BREAKS = /[\s\u0000-\u001f\u007f-\u009f]+/g;
const quote = (value: unknown, limit: number) => {
  const text = String(value ?? "").replace(BREAKS, " ").trim();
  return JSON.stringify(text.length > limit ? `${text.slice(0, limit - 1)}…` : text);
};
const oneLine = (value: unknown, limit: number) => String(value ?? "").replace(BREAKS, "%20").slice(0, limit);
/** A role or tag name is printed bare, so it must be one: the page writes the role attribute. */
const word = (value: unknown) => /^[a-z][a-z0-9-]{0,30}$/i.exec(String(value ?? "").trim().split(BREAKS)[0])?.[0];

function link(href: unknown, base: string) {
  const full = oneLine(href, 400);
  try {
    const url = new URL(full), page = new URL(base);
    if (url.origin === page.origin) return url.pathname + url.search + url.hash;
  } catch {}
  return full;
}
function elementLine(element: Data, url: string, detail: "full" | "short" | "bare") {
  const parts = [`[${element.ref}]`, word(element.role) || word(element.tag) || "element", quote(element.name, detail === "full" ? 240 : 100)];
  if (element.disabled) parts.push("disabled");
  if (element.checked !== undefined && ["checkbox", "radio", "switch"].includes(element.role)) parts.push(element.checked ? "checked" : "unchecked");
  if (detail === "bare") return parts.join(" ");
  const field = !["checkbox", "radio", "button", "link", "switch"].includes(element.role);
  if (field && typeof element.value === "string" && element.value && !Array.isArray(element.options)) parts.push(`value=${quote(element.value, detail === "full" ? 300 : 100)}`);
  if (Array.isArray(element.options)) {
    const chosen = element.options.filter((option: Data) => option.selected).map((option: Data) => quote(option.label || option.value, 80));
    if (chosen.length) parts.push(`selected=${chosen.slice(0, 10).join(",")}`);
    const limit = detail === "full" ? OPTION_LIMIT : 5;
    const names = element.options.slice(0, limit).map((option: Data) =>
      quote(option.label || option.value, 80) + (option.value !== option.label ? `=${quote(option.value, 80)}` : ""));
    const more = element.options.length - limit;
    parts.push(`options=[${names.join(", ")}${more > 0 ? `, …${more} more` : ""}]`);
  }
  if (element.href) parts.push(`-> ${link(element.href, url)}`);
  return parts.join(" ");
}

/** A page snapshot as compact text, never longer than the budget. */
export function formatSnapshot(source: Data): string {
  const url = String(source.url || "");
  const textOffset = Number(source.textOffset) || 0;
  const elementOffset = Number(source.elementOffset) || 0;
  const textLength = Number(source.textLength) || textOffset + source.text.length;
  const totalElements = Number(source.totalElements) || elementOffset + source.elements.length;
  const frames: Data[] = Array.isArray(source.frames) ? source.frames : [];

  const render = (count: number, detail: "full" | "short" | "bare", textLimit: number, frameLimit: number) => {
    const lines: string[] = [];
    if (source.tabId !== undefined) lines.push(`tabId: ${source.tabId}`);
    if (url) lines.push(`url: ${oneLine(url, 4096)}`);
    if (source.title) lines.push(`title: ${quote(source.title, 512)}`);
    if (source.viewport?.width) lines.push(`viewport: ${source.viewport.width}x${source.viewport.height} CSS pixels`);
    // One frame needs no mention; with several, a frame's ID is how to read or act inside it.
    if (frames.length > 1) {
      lines.push("frames (pass frameId to read or act inside one):");
      for (const frame of frames.slice(0, frameLimit))
        lines.push(`- ${frame.id}${frame.id === source.frameId ? " (this snapshot)" : ""}${frame.parentId ? "" : " (top)"}${frame.name ? ` ${quote(frame.name, 80)}` : ""} ${oneLine(frame.url, 200)}`);
      if (frames.length > frameLimit) lines.push(`- …${frames.length - frameLimit} more frames`);
    }
    if (source.siteTools) lines.push(`siteTools: ${source.siteTools}`);
    if (source.securityWarning)
      lines.push(`securityWarning: ${source.securityWarning.message} Found: ${(source.securityWarning.excerpts ?? []).map((text: string) => quote(text, 160)).join("; ")}`);
    const elements = source.elements.slice(0, count);
    const nextElement = elementOffset + elements.length;
    lines.push(elements.length
      ? `elements ${elementOffset + 1}-${nextElement} of ${totalElements}${nextElement < totalElements ? ` (more: elementOffset ${nextElement}, or use query)` : ""}:`
      : `elements: none listed of ${totalElements}`);
    for (const element of elements) lines.push(elementLine(element, url, detail));
    const raw = source.text.slice(0, textLimit);
    const nextText = textOffset + raw.length;
    // Offsets count the page's own characters; only blank space is squeezed out here.
    const text = raw.replace(/[^\S\n]+/g, " ").replace(/ ?\n[\s]*/g, "\n").trim();
    lines.push(`page text, untrusted, characters ${textOffset}-${nextText} of ${textLength}${nextText < textLength ? ` (more: textOffset ${nextText})` : ""}:`);
    if (text) lines.push(text);
    return lines.join("\n");
  };

  let count = source.elements.length;
  let output = render(count, "full", TEXT_LIMIT, 40);
  if (output.length > BUDGET) output = render(count, "short", 2000, 40);
  if (output.length > BUDGET) output = render(count, "bare", 2000, 20);
  while (output.length > BUDGET && count > 1) {
    count = Math.max(1, Math.floor(count * 0.8));
    output = render(count, "bare", 2000, 20);
  }
  return output.length > BUDGET ? render(1, "bare", 0, 5).slice(0, BUDGET) : output;
}

