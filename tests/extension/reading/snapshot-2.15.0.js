// snapshotInPage exactly as Rove 2.15.0 sent it to pages: the reference the reading tests compare with.
// Do not edit it; it is only ever run in test pages.
export function snapshotInPage(prefix, options) {
  // A ref belongs to its element for as long as the element stays in this document, so a second
  // snapshot (a query, the next page of elements) leaves the refs already handed out working.
  // The prefix is new for every document: a ref from an earlier page can never match here.
  const refs = (globalThis.__roveRefs ??= new Map());
  const known = (globalThis.__roveKnown ??= new WeakMap());
  globalThis.__rovePrefix ??= prefix;
  globalThis.__roveCount ??= 0;
  for (const [ref, el] of refs) if (!el.isConnected) refs.delete(ref);
  // What each ref showed when it was last listed, and in which snapshot. See elementOperation.
  const shown = (globalThis.__roveSeen ??= new WeakMap());
  const turn = (globalThis.__roveTurn = (globalThis.__roveTurn ?? 0) + 1);
  const row = (el) => (el.closest("li,tr,[role=row],[role=listitem],[role=option]")?.innerText || "").replace(/\s+/g, " ").trim().slice(0, 300);
  const elements = [],
    textChunks = [],
    seen = new Set();
  let totalElements = 0;
  const visible = (el) => {
    const r = el.getBoundingClientRect(),
      s = getComputedStyle(el);
    return (
      r.width > 0 &&
      r.height > 0 &&
      s.visibility !== "hidden" &&
      s.display !== "none"
    );
  };
  // A label that wraps its field also holds the field's own text (every option of a select).
  const labelText = (el) => {
    const label = el.labels?.[0];
    if (!label) return "";
    if (!label.contains(el)) return label.textContent;
    const copy = label.cloneNode(true);
    for (const control of copy.querySelectorAll("select,textarea,input,button,script,style")) control.remove();
    return copy.textContent.trim();
  };
  const name = (el) => {
    const labelled = (el.getAttribute("aria-labelledby") || "")
      .split(/\s+/)
      .map((id) => document.getElementById(id)?.textContent || "")
      .join(" ")
      .trim();
    return (
      el.getAttribute("aria-label") ||
      labelled ||
      labelText(el) ||
      el.getAttribute("alt") ||
      el.getAttribute("title") ||
      el.getAttribute("placeholder") ||
      el.innerText ||
      el.getAttribute("name") ||
      ""
    )
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 240);
  };
  globalThis.__roveNow = (el) => ({ name: name(el), row: row(el) });
  const walk = (root) => {
    for (const el of root.querySelectorAll("*")) {
      if (seen.has(el)) continue;
      seen.add(el);
      if (el.shadowRoot) {
        if (visible(el))
          textChunks.push(el.shadowRoot.textContent?.slice(0, 4000) || "");
        walk(el.shadowRoot);
      }
      const tag = el.tagName.toLowerCase();
      if (!visible(el) || el.closest("[inert]")) continue;
      const interactive =
        el.matches(
          "a[href],button,input:not([type=hidden]),textarea,select,summary,[role=button],[role=link],[role=checkbox],[role=radio],[role=combobox],[role=textbox],[role=searchbox],[role=menuitem],[role=option],[role=tab],[role=slider],[role=switch],[role=spinbutton],[contenteditable=true]",
        ) || el.tabIndex >= 0;
      if (!interactive) continue;
      const r = el.getBoundingClientRect();
      const inViewport =
        r.bottom > 0 &&
        r.right > 0 &&
        r.top < innerHeight &&
        r.left < innerWidth;
      if (options.viewportOnly && !inViewport) continue;
      const label = name(el);
      if (
        options.query &&
        !`${label} ${el.getAttribute("href") || ""}`
          .toLowerCase()
          .includes(options.query.toLowerCase())
      )
        continue;
      const index = totalElements++;
      if (
        index < options.elementOffset ||
        elements.length >= options.elementLimit
      )
        continue;
      let ref = known.get(el);
      if (!ref) known.set(el, (ref = globalThis.__rovePrefix + ":" + ++globalThis.__roveCount));
      refs.set(ref, el);
      shown.set(el, { turn, name: label, row: row(el) });
      // The page writes this attribute: only its first word, and only if it looks like a role.
      const role =
        /^[a-z]{1,30}$/i.exec((el.getAttribute("role") || "").trim().split(/\s+/)[0])?.[0] ||
        {
          a: "link",
          button: "button",
          input:
            el.type === "checkbox"
              ? "checkbox"
              : el.type === "radio"
                ? "radio"
                : el.type === "button" || el.type === "submit"
                  ? "button"
                  : "textbox",
          textarea: "textbox",
          select: "combobox",
          summary: "button",
        }[tag] ||
        tag;
      const item = {
        ref,
        role,
        name: label,
        tag,
        x: r.x,
        y: r.y,
        width: r.width,
        height: r.height,
        inViewport,
      };
      if (tag === "a") item.href = el.href;
      if ("value" in el && el.type !== "password")
        item.value = String(el.value).slice(0, 300);
      if (el.disabled) item.disabled = true;
      if ("checked" in el) item.checked = el.checked;
      if (tag === "select")
        item.options = [...el.options].map((o) => ({
          value: o.value,
          label: o.label,
          selected: o.selected,
        }));
      elements.push(item);
    }
  };
  walk(document);
  // Mostly pictures (a map, a chart, a game, a photo): the text alone would mislead.
  let drawn = 0;
  for (const el of document.querySelectorAll("canvas,video,img,svg,embed,object")) {
    const r = el.getBoundingClientRect();
    const w = Math.min(r.right, innerWidth) - Math.max(r.left, 0), h = Math.min(r.bottom, innerHeight) - Math.max(r.top, 0);
    if (w > 0 && h > 0 && visible(el)) drawn = Math.max(drawn, w * h);
  }
  const visual = drawn > innerWidth * innerHeight * 0.3;
  const text =
    (document.body?.innerText || document.documentElement?.innerText || "") +
    "\n" +
    textChunks.join("\n");
  // WebMCP: say so when the page offers tools to agents, so the model knows to list them.
  const toolForms = document.querySelectorAll("form[toolname]").length;
  const siteTools =
    toolForms || "modelContext" in document
      ? { siteTools: `This page may offer tools to AI agents (WebMCP${toolForms ? `, ${toolForms} form tool${toolForms === 1 ? "" : "s"}` : ""}). List them with browser_webmcp; a site tool is usually more reliable than clicking.` }
      : {};
  return {
    ...siteTools,
    ...(visual ? { visual } : {}),
    url: location.href,
    title: document.title,
    viewport: {
      width: innerWidth,
      height: innerHeight,
      devicePixelRatio,
      coordinateSpace: "CSS pixels",
    },
    text: text.slice(
      options.textOffset,
      options.textOffset + options.textLimit,
    ),
    textOffset: options.textOffset,
    textLength: text.length,
    hasMoreText: options.textOffset + options.textLimit < text.length,
    elements,
    elementOffset: options.elementOffset,
    totalElements,
    hasMoreElements:
      options.elementOffset + options.elementLimit < totalElements,
  };
}
