/**
 * Fills the page with a random document made from the parts that have ever mattered to page reading.
 * Runs in the page, so it must not use anything outside itself. The same seed gives the same page.
 * Every element gets a data-n number, so two readers can be compared element by element.
 */
export function generate(seed: number) {
  let state = seed * 2654435761 + 1;
  const random = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const chance = (p: number) => random() < p;
  const pick = <T,>(list: readonly T[]): T => list[Math.floor(random() * list.length)];
  const words = () => Array.from({ length: 1 + Math.floor(random() * 4) }, () => pick(["alpha", "Beta", "gamma  ray", "Delta\n", "open", "Save", "ΣΑΣ", "ünï", "\"quoted\"", "price 12", "x"])).join(" ");
  const used: Record<string, number> = {};
  const count = (what: string) => { used[what] = (used[what] || 0) + 1; };
  const SVG = "http://www.w3.org/2000/svg", MATH = "http://www.w3.org/1998/Math/MathML";
  const make = (tag: string, attributes: Record<string, string> = {}, ...children: (Node | string)[]) => {
    const el = document.createElement(tag);
    for (const [name, value] of Object.entries(attributes)) el.setAttribute(name, value);
    el.append(...children);
    return el;
  };
  const roles = ["button", "link", "checkbox", "radio", "combobox", "textbox", "searchbox", "menuitem", "option", "tab", "slider", "switch", "spinbutton", "row", "listitem", "group", "presentation", "BUTTON", "button evil", "", "not a role!", "treeitem", "gridcell", "menuitemcheckbox", "listbox"];
  const ids = ["name-a", "name-b", "name-c", "missing"];
  // Attributes and styles any element may carry.
  const decorate = (el: Element) => {
    if (chance(0.1)) el.setAttribute("role", pick(roles));
    if (chance(0.08)) el.setAttribute("tabindex", pick(["0", "-1", "3", "x"]));
    if (chance(0.06)) el.setAttribute("aria-label", chance(0.2) ? "" : words());
    if (chance(0.05)) { el.setAttribute("aria-labelledby", chance(0.5) ? pick(ids) : `${pick(ids)}  ${pick(ids)}`); count("labelledby"); }
    if (chance(0.05)) el.setAttribute("title", words());
    if (chance(0.03)) { el.setAttribute("inert", ""); count("inert"); }
    if (chance(0.03)) { el.setAttribute("contenteditable", pick(["", "true", "false", "plaintext-only", "TRUE"])); count("editable"); }
    if (chance(0.03)) el.setAttribute("hidden", pick(["", "until-found"]));
    if (chance(0.04)) el.setAttribute("aria-hidden", "true");
    if (chance(0.03)) el.setAttribute(pick(["aria-expanded", "aria-selected", "aria-pressed", "aria-required", "aria-invalid", "aria-disabled", "aria-checked"]), pick(["true", "false", "mixed"]));
    if (chance(0.14)) {
      const style = pick(["display:none", "visibility:hidden", "visibility:visible", "visibility:collapse", "opacity:0", "width:0;height:0", "width:0;overflow:hidden", "display:contents", "position:fixed;top:4px;left:4px", "position:absolute;left:-9999px", "transform:scale(0)", "transform:rotate(9deg)", "content-visibility:hidden", "content-visibility:auto", "display:inline-block;height:0", "margin-top:1500px", "cursor:pointer", "float:right", "clip-path:inset(50%)"]);
      el.setAttribute("style", style);
      if (/none|hidden/.test(style)) count("hidden");
    }
    return el;
  };
  let fields = 0;
  const field = () => {
    const kind = pick(["input", "input", "input", "textarea", "select", "select"]);
    const id = `field-${++fields}`;
    let el: HTMLElement;
    if (kind === "input") el = make("input", { type: pick(["text", "search", "checkbox", "radio", "password", "hidden", "submit", "button", "reset", "image", "file", "range", "date", "number", "email", "color"]), ...(chance(0.5) ? { value: "7" } : {}), ...(chance(0.3) ? { checked: "" } : {}), ...(chance(0.3) ? { alt: words() } : {}) });
    else if (kind === "textarea") el = make("textarea", {}, words());
    else {
      const options = Array.from({ length: Math.floor(random() * 5) }, () => make("option", chance(0.5) ? { value: words() } : {}, words()));
      el = make("select", chance(0.3) ? { multiple: "" } : {}, ...(chance(0.3) ? [make("optgroup", { label: words() }, ...options)] : options));
      count("select");
    }
    if (chance(0.3)) el.setAttribute("placeholder", words());
    if (chance(0.3)) el.setAttribute("name", words());
    if (chance(0.15)) el.setAttribute("disabled", "");
    if (chance(0.15)) el.setAttribute("required", "");
    decorate(el);
    if (chance(0.3)) { count("wrapping label"); return decorate(make("label", {}, words(), el, chance(0.5) ? make("button", {}, "?") : "")); }
    if (chance(0.4)) { count("label for"); el.id = id; const span = make("span"); span.append(make("label", { for: id }, words(), ...(chance(0.2) ? [make("style", {}, "b{}")] : [])), el); return span; }
    return el;
  };
  const picture = () => {
    const kind = pick(["img", "svg", "canvas", "video", "object", "embed", "iframe", "map", "math"]);
    if (kind === "svg") {
      const svg = document.createElementNS(SVG, "svg");
      svg.setAttribute("width", "40"); svg.setAttribute("height", "20");
      const link = document.createElementNS(SVG, "a"), title = document.createElementNS(SVG, "title"), rect = document.createElementNS(SVG, "rect");
      if (chance(0.5)) link.setAttribute("href", "#svg");
      title.textContent = words(); rect.setAttribute("width", "20"); rect.setAttribute("height", "10");
      link.append(rect); svg.append(title, link);
      return svg;
    }
    if (kind === "math") {
      const math = document.createElementNS(MATH, "math"), link = document.createElementNS(MATH, "a"), number = document.createElementNS(MATH, "mn");
      number.textContent = "42"; link.setAttribute("href", "#math"); link.append(number); math.append(link);
      return math;
    }
    if (kind === "map") {
      const map = make("map", { name: "m" }, make("area", { href: "#area", shape: "rect", coords: "0,0,20,20", alt: words() }));
      const span = make("span"); span.append(make("img", { usemap: "#m", width: "40", height: "20", alt: "map" }), map); return span;
    }
    if (kind === "video") return make("video", { width: "60", height: "40", ...(chance(0.5) ? { controls: "" } : {}) });
    return make(kind, { width: chance(0.1) ? "1100" : "50", height: chance(0.1) ? "700" : "20", ...(chance(0.5) ? { alt: words() } : {}), ...(chance(0.5) ? { title: words() } : {}) });
  };
  const inside = (depth: number, amount: number) => Array.from({ length: 1 + Math.floor(random() * amount) }, () => part(depth + 1));
  const part = (depth: number): Node => {
    if (depth > 6 || chance(0.25)) return chance(0.5) ? document.createTextNode(` ${words()} `) : decorate(make(pick(["p", "span", "b", "h2", "pre"]), {}, words()));
    const kind = pick(["box", "box", "box", "link", "link", "button", "button", "field", "field", "picture", "rows", "table", "details", "shadow", "dialog", "fieldset", "script"]);
    if (kind === "link") return decorate(make("a", chance(0.85) ? { href: pick(["#", "", "/a?b=Save", "https://example.org/Alpha", "javascript:void(0)"]) } : {}, ...(chance(0.8) ? [words()] : []), ...(chance(0.3) ? [picture()] : [])));
    if (kind === "button") return decorate(make("button", chance(0.2) ? { disabled: "" } : {}, ...(chance(0.8) ? [words()] : [picture()])));
    if (kind === "field") return field();
    if (kind === "picture") return decorate(picture());
    if (kind === "rows") { count("rows"); return decorate(make(pick(["ul", "ol"]), {}, ...Array.from({ length: 2 + Math.floor(random() * 3) }, () => decorate(make("li", {}, make("span", { class: "item" }, words()), make("button", {}, "Delete"), ...(chance(0.3) ? inside(depth, 2) : [])))))); }
    if (kind === "table") { count("rows"); return decorate(make("table", {}, make("tbody", {}, ...Array.from({ length: 2 }, () => decorate(make("tr", {}, make("td", { class: "item" }, words()), make("td", {}, ...inside(depth, 2)))))))); }
    if (kind === "details") return decorate(make("details", chance(0.5) ? { open: "" } : {}, ...(chance(0.8) ? [decorate(make("summary", {}, words()))] : []), ...inside(depth, 3), ...(chance(0.2) ? [make("summary", {}, words())] : [])));
    if (kind === "dialog") return decorate(make("dialog", chance(0.6) ? { open: "" } : {}, ...inside(depth, 3)));
    if (kind === "fieldset") return decorate(make("fieldset", chance(0.5) ? { disabled: "" } : {}, make("legend", {}, words()), ...inside(depth, 3)));
    if (kind === "script") return make(pick(["style", "template", "noscript"]), {}, "i{color:red}");
    if (kind === "shadow") {
      const host = decorate(make(pick(["div", "span", "section", "x-card", "p"]), {}, ...(chance(0.6) ? inside(depth, 2) : [])));
      const root = host.attachShadow({ mode: chance(0.85) ? "open" : "closed" });
      root.append(make("style", {}, "button{padding:2px}"), ...(chance(0.7) ? [make("slot")] : []), ...inside(depth, 3));
      count("shadow root");
      return host;
    }
    return decorate(make(pick(["div", "div", "section", "article", "nav", "main", "form"]), {}, ...inside(depth, 5)));
  };
  document.title = `Generated ${seed}`;
  document.body.replaceChildren(...ids.slice(0, 3).map((id) => make("span", { id, ...(chance(0.3) ? { style: "display:none" } : {}) }, words())), ...Array.from({ length: 25 }, () => part(0)));
  let n = 0;
  const number = (root: ParentNode) => { for (const el of root.querySelectorAll("*")) { el.setAttribute("data-n", String(++n)); if (el.shadowRoot) number(el.shadowRoot); } };
  number(document.body);
  return { used, elements: n };
}

/** What a live page does between two reads: rows recycled for other items, parts shown, hidden, moved, removed. */
export function mutate(seed: number) {
  const all: Element[] = [];
  const collect = (root: ParentNode) => { for (const el of root.querySelectorAll("*")) { all.push(el); if (el.shadowRoot) collect(el.shadowRoot); } };
  collect(document.body);
  let turn = seed;
  for (const el of all) {
    turn = (turn * 1103515245 + 12345) & 0x7fffffff;
    const act = (turn >> 8) % 100;
    if (el.matches(".item") && act < 50) el.textContent = `Recycled ${act}`;
    else if (act === 51) el.toggleAttribute("hidden");
    else if (act === 52) el.toggleAttribute("inert");
    else if (act === 53) el.remove();
    else if (act === 54) document.body.prepend(el);
    else if (act === 55) el.setAttribute("aria-label", `Renamed ${act}`);
    else if (act < 60 && el.matches("details,dialog")) el.toggleAttribute("open");
    else if (act < 70 && el instanceof HTMLInputElement && el.type === "text") el.value = "typed";
  }
  scrollTo(0, (seed % 5) * 300);
}
