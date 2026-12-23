import type { Page } from "@playwright/test";
import type { openWorld } from "./harness";

/**
 * What Rove says about each control next to what Chrome's own accessibility tree says (the tree screen readers
 * get, read with Accessibility.getFullAXTree). Every difference is either a mistake or one of the kinds in KEPT.
 */
export type Seen = { role: string; name: string; states: string[] };
type Facts = {
  tag: string; html: string; inside: string; attributes: Record<string, string>; box: boolean; boxInside: boolean; tiny: boolean; idle: boolean; asleep: boolean; faded: boolean; readersOnlyHidden: boolean; pointer: boolean;
  /** Listed controls around it, in it, and links to the same address. */ around: string[]; inner: string[]; sameLink: boolean;
  /** Its own text, what pictures in it say, words added by a style sheet to it or its label, states its attributes or its wrapper's give. */
  text: string; pictures: string[]; css: boolean; claims: string[]; missing: boolean; expected?: string;
};
export type Pair = { n: string; chrome?: Seen; rove?: Seen; facts?: Facts };
export type Difference = { kind: string; pair: Pair; what: string };

/** Differences kept on purpose, in the order they are tried. The keys are the ones counted in kept.json. */
export const KEPT: Record<string, string> = {
  // Controls in Chrome's tree that Rove leaves out.
  "in a closed shadow root": "Neither Rove nor the page's own scripts can reach it.",
  "nothing to click": "It has no box: display: contents, or empty.",
  "one pixel wide": "Skip links and focus traps are for the keyboard.",
  "faded out": "A closed menu, invisible and without pointer events.",
  "link beside its twin": "A picture and a title link to the same address side by side. One is enough.",
  "wrapper or wrapped": "Another entry speaks for it: a list item around a link, a grid row around its controls.",
  "second summary": "Only the first <summary> opens its <details>.",
  "takes focus only": "A scroll box, region or grid cell the keyboard can land on, with nothing to press.",
  // Entries that are no control in Chrome's tree.
  "hidden from screen readers": "On the screen and usable, whatever aria-hidden says.",
  "pointing hand only": "An <a> without an address or an entry of a plain list. The hand on it says it can be pressed.",
  "out of view": "Chrome puts a part with content-visibility: auto in its tree when it is scrolled near. A model should know what is there.",
  "frame": "An iframe is listed so that a model sees where it is.",
  // Roles.
  "file field": "Chrome says button. A model has to know that it takes a file.",
  "role Chrome drops": "An option outside a list, an editable box without a role: Chrome says generic, a model can still use it.",
  "role of its wrapper": "The one entry for both has the wrapper's role: menuitem for the link in it, combobox for its text box.",
  "role set by script": "A custom element's own role and name (ElementInternals) are not in the page's DOM.",
  // Names.
  "cut short": "Names end after 100 characters, 240 for fields.",
  "words from a style sheet": "Text that CSS puts before or after. Asking for it took 3 to 8% of a read; it is asked for only where nothing else names a control.",
  "gaps between words": "Where hidden text stands between two words, Chrome glues them together.",
  "picture that repeats the words": "\"Share Share\" is said once.",
  "card without its controls": "What the links and buttons in a card say is in their own entries.",
  "title that says more": "\"Edit section: History\" instead of \"edit\", \"Next page\" instead of \"»\", and before what a picture in it is called.",
  "nameless in Chrome": "A tooltip attribute, a hidden label, the placeholder, or text hidden from screen readers says what it is.",
  "text names it": "A card or list entry is known by its text. Chrome names neither.",
  // States.
  "state Chrome leaves out": "The page says current, selected, required, expanded or active where Chrome's tree has no place for it.",
  "empty but required": "Chrome calls an unticked required box invalid from the start. Rove says required.",
  "media player": "Rove lists the player and leaves out what Chrome says about its file.",
};

/** The same role under two names. Chrome's own tree has some that ARIA does not. */
const SAME_ROLE: Record<string, string> = { DisclosureTriangle: "button", DisclosureTriangleGrouped: "button", Date: "date", InputTime: "time", ColorWell: "color", Iframe: "iframe", Video: "video", Audio: "audio", listitem: "li" };
const DATE_TIMES = /^(datetime-local|month|week)$/;
const CONTROL = /^(button|link|checkbox|radio|switch|combobox|textbox|searchbox|listbox|slider|spinbutton|menuitem|menuitemcheckbox|menuitemradio|option|tab|treeitem|scrollbar|DisclosureTriangle.*|Date|InputTime|DateTime|ColorWell)$/;
const TICKED = /^(checkbox|radio|switch|menuitemcheckbox|menuitemradio)$/;
/** Letters of an icon font are in Chrome's names; they mean nothing in text. */
const tidy = (text: unknown) => String(text ?? "").replace(/[\ue000-\uf8ff]/g, "").replace(/\s+/g, " ").trim();
const isSign = (text: string) => !/[\p{L}\p{N}].*[\p{L}\p{N}]/u.test(text);

export async function compare(page: Page, world: Awaited<ReturnType<typeof openWorld>>, snapshot: any) {
  // Number every element, so that both sides can speak of the same ones. An entry can stand for the element around the one its ref is.
  const entries = snapshot.elements.map(({ ref, tag }: any) => [ref, tag]);
  const numbers: Record<string, string> = await world.evaluate(`(()=>{let n=0;const of=new Map();
    const number=root=>{for(const el of root.querySelectorAll("*")){el.setAttribute("data-node",++n);of.set(el,String(n));if(el.shadowRoot)number(el.shadowRoot)}};number(document);
    return Object.fromEntries(${JSON.stringify(entries)}.map(([ref,tag])=>{let el=__roveRefs.get(ref);while(el&&el.localName!==tag)el=el.parentElement??el.getRootNode().host;return [ref,of.get(el)]}))})()`);
  const cdp = await page.context().newCDPSession(page);
  const { root } = await cdp.send("DOM.getDocument", { depth: -1, pierce: true });
  const known = new Map<number, string>(), closed = new Set<string>(), native = new Set<string>();
  const collect = (node: any, inClosed: boolean) => {
    const at = node.attributes?.indexOf("data-node") ?? -1, n = at >= 0 ? node.attributes[at + 1] : `~${node.backendNodeId}`;
    known.set(node.backendNodeId, n);
    // Without a number: in a closed root of the page's own, or a part Chrome draws inside a field or player.
    if (at < 0) (inClosed ? closed : native).add(n);
    if (node.localName === "option" || node.localName === "optgroup") native.add(n); // In the select's own options=[...].
    for (const child of node.children ?? []) collect(child, inClosed);
    for (const child of node.shadowRoots ?? []) collect(child, child.shadowRootType === "closed");
  };
  collect(root, false);
  const { nodes } = await cdp.send("Accessibility.getFullAXTree");
  await cdp.detach();

  const chrome = new Map<string, Seen>();
  for (const node of nodes as any[]) {
    const n = known.get(node.backendDOMNodeId);
    if (!n || native.has(n) || node.ignored) continue;
    const said = Object.fromEntries((node.properties ?? []).map(({ name, value }: any) => [name, value.value]));
    const own = node.role?.value ?? "", role = SAME_ROLE[own] ?? own, on = (value: unknown) => value === true || value === "true";
    if (role === "RootWebArea" || !(CONTROL.test(own) || said.focusable)) continue;
    const states = [
      ...["disabled", "expanded", "selected", "pressed", "required", "readonly"].filter((state) => on(said[state])),
      ...(on(said.checked) ? [role === "option" ? "selected" : "checked"] : []), // One word for both in a list.
      ...(said.checked === "mixed" || said.pressed === "mixed" ? ["mixed"] : []),
      ...(said.invalid && said.invalid !== "false" ? ["invalid"] : []),
    ];
    chrome.set(n, { role, name: tidy(node.name?.value), states: [...new Set(states)].sort() });
  }
  const rove = new Map<string, Seen>(snapshot.elements.map((element: any) => [numbers[element.ref], {
    role: element.role, name: tidy(element.name),
    states: [...(element.states ?? []), ...(element.disabled ? ["disabled"] : []), ...(element.checked && TICKED.test(element.role) ? ["checked"] : [])].sort(),
  }]));

  const all = [...new Set([...chrome.keys(), ...rove.keys()])];
  const facts: Record<string, Facts> = await world.evaluate(`((wanted,listed)=>{
    const all=new Map(),collect=root=>{for(const el of root.querySelectorAll("*")){all.set(el.dataset?.node??el.getAttribute("data-node"),el);if(el.shadowRoot)collect(el.shadowRoot)}};collect(document);
    const up=el=>el.parentElement??el.getRootNode().host??null,chain=el=>{const out=[];for(let at=el;at;at=up(at))out.push(at);return out},on=listed.map(n=>all.get(n)),id=el=>el.getAttribute("data-node");
    const box=el=>{const{width:w,height:h}=el.getBoundingClientRect();return w>0&&h>0},drawn=el=>["::before","::after"].some(which=>!/^(none|normal|)$/.test(getComputedStyle(el,which).content));
    return Object.fromEntries(wanted.filter(n=>all.has(n)).map(n=>{
      const el=all.get(n),above=chain(el),css=getComputedStyle(el),r=el.getBoundingClientRect(),inside=[...el.querySelectorAll("*")],from=[el,...inside.slice(0,40),...[...el.labels??[]].flatMap(label=>[label,...label.querySelectorAll("*")]),...(el.getAttribute("aria-labelledby")||"").split(" ").map(id=>id&&document.getElementById(id)).filter(Boolean)];
      const says=(key,value="true")=>[el,up(el)].some(at=>at?.getAttribute(key)===value),set=key=>!["false","",null].includes(el.getAttribute(key));
      const copy=el.cloneNode(true);copy.removeAttribute("data-node");
      return [n,{tag:el.localName,html:copy.outerHTML.replace(/ data-node="\\d+"/g,"").replace(/\\s+/g," ").slice(0,300),inside:above.slice(1,7).map(at=>at.cloneNode(false).outerHTML.replace(/ data-n(ode)?="\\d+"|<\\/.*/g,"")).join(" < "),attributes:Object.fromEntries([...el.attributes].map(({name,value})=>[name,value])),
        box:box(el),boxInside:inside.some(box),tiny:r.width<=1&&r.height<=1,asleep:!el.checkVisibility({contentVisibilityAuto:true}),idle:!el.matches("details>summary:first-of-type"),faded:!el.checkVisibility({opacityProperty:true,visibilityProperty:true})&&css.pointerEvents==="none",readersOnlyHidden:above.some(at=>at.getAttribute("aria-hidden")==="true"),pointer:css.cursor==="pointer",
        around:on.filter(o=>o!==el&&above.includes(o)).map(id),inner:on.filter(o=>o!==el&&chain(o).includes(el)).map(id),sameLink:on.some(o=>o!==el&&el.hasAttribute("href")&&o.getAttribute("href")===el.getAttribute("href")),
        text:el.innerText??el.textContent,pictures:from.flatMap(at=>[at.getAttribute("alt"),at.localName==="title"?at.textContent:null,/^(svg|span|i)$/.test(at.localName)?at.getAttribute("aria-label"):null]).filter(Boolean),css:from.some(drawn),
        claims:[set("aria-current")&&"current",says("aria-selected")&&"selected",(el.required||says("aria-required"))&&"required",says("aria-expanded")&&"expanded",says("aria-pressed")&&"pressed",says("aria-checked","mixed")&&"mixed",[...document.querySelectorAll("[aria-activedescendant]")].some(at=>at.getAttribute("aria-activedescendant")===el.id)&&"active"].filter(Boolean),
        missing:!!el.validity?.valueMissing,expected:el.getAttribute("data-expectedlabel")??undefined}]}));
  })(${JSON.stringify(all)},${JSON.stringify([...rove.keys()])})`);
  const pairs: Pair[] = all.map((n) => ({ n, chrome: chrome.get(n), rove: rove.get(n), facts: facts[n] }));
  const kept: Difference[] = [], wrong: Difference[] = [];
  for (const pair of pairs)
    for (const { reason, what } of differences(pair, (n) => rove.get(n)!, closed)) (reason ? kept : wrong).push({ kind: reason ?? "new", pair, what });
  return { pairs, kept, wrong };
}

function differences(pair: Pair, listed: (n: string) => Seen, closed: Set<string>): { reason?: keyof typeof KEPT; what: string }[] {
  const { n, chrome, rove, facts: f } = pair;
  if (!f) return [{ reason: closed.has(n) ? "in a closed shadow root" : undefined, what: `not listed: ${chrome?.role} "${chrome?.name}"` }];
  if (!rove) {
    const others = [...f.inner, ...f.around].map(listed), control = CONTROL.test(chrome!.role) || /^(date|time|color)$/.test(chrome!.role);
    const reason = f.tag === "summary" && f.idle ? "second summary"
      : !f.box && !f.boxInside ? "nothing to click"
      : f.tiny ? "one pixel wide"
      : f.faded ? "faded out"
      : f.sameLink ? "link beside its twin"
      : others.length && (!control || /^(listbox|combobox)$/.test(chrome!.role) || others.some((other) => other.name === chrome!.name)) ? "wrapper or wrapped"
      : !control || (!f.attributes.tabindex && /^(listbox|scrollbar)$/.test(chrome!.role)) ? "takes focus only"
      : undefined;
    return [{ reason, what: `not listed: ${chrome!.role} "${chrome!.name}"` }];
  }
  if (!chrome) {
    const reason = f.readersOnlyHidden ? "hidden from screen readers"
      : f.asleep ? "out of view"
      : (f.tag === "a" && !("href" in f.attributes) && (f.pointer || "onclick" in f.attributes)) || (/^(li|div|span)$/.test(rove.role) && f.pointer) ? "pointing hand only"
      : f.tag === "iframe" ? "frame"
      : f.attributes.role === rove.role ? "role Chrome drops" : undefined;
    return [{ reason, what: `listed, not in Chrome's tree: ${rove.role} "${rove.name}"` }];
  }
  const out: { reason?: keyof typeof KEPT; what: string }[] = [], file = f.tag === "input" && f.attributes.type === "file", media = /^(video|audio)$/.test(f.tag);
  if (rove.role !== chrome.role && !(chrome.role === "DateTime" && DATE_TIMES.test(rove.role)))
    out.push({ what: `role ${rove.role}, Chrome ${chrome.role}`, reason: file ? "file field" : f.tag.includes("-") ? "role set by script" : chrome.role === "generic" ? "role Chrome drops" : f.inside.includes(`role="${rove.role}"`) && f.attributes.role !== rove.role ? "role of its wrapper" : undefined });
  if (rove.name !== chrome.name) {
    const short = rove.name.endsWith("…") ? rove.name.slice(0, -1) : "", title = tidy(f.attributes.title ?? ""), inOrder = (words: string, of: string) => { let at = 0; return words.split(" ").every((word) => (at = of.indexOf(word, at) + 1) > 0); };
    out.push({ what: `name "${rove.name}", Chrome "${chrome.name}"`, reason: media ? "media player"
      : f.tag.includes("-") ? "role set by script"
      : file && /^(Choose File|No file chosen)/.test(chrome.name) ? "file field"
      : f.css && inOrder(rove.name, chrome.name) ? "words from a style sheet"
      : rove.name.replaceAll(" ", "") === chrome.name.replaceAll(" ", "") ? "gaps between words"
      : short && chrome.name.startsWith(short) ? "cut short"
      : f.pictures.some((words) => rove.name.toLowerCase().includes(tidy(words).toLowerCase()) && chrome.name.split(tidy(words)).some((_, i, all) => i > 0 && tidy([all.slice(0, i).join(tidy(words)), all.slice(i).join(tidy(words))].join("")) === rove.name)) ? "picture that repeats the words"
      : f.inner.length && chrome.name && inOrder(rove.name, chrome.name) ? "card without its controls"
      : chrome.name && title === rove.name && (isSign(chrome.name) || f.pictures.some((words) => tidy(words) === chrome.name) || chrome.name === "Submit" || chrome.name === "Reset" || title.toLowerCase().includes(chrome.name.replace(/…$/, "").toLowerCase())) ? "title that says more"
      : !chrome.name && /^(article|li|generic|option|gridcell|row)$/.test(chrome.role) ? "text names it"
      : !chrome.name && (f.readersOnlyHidden || rove.name !== tidy(f.text) || !/^(textbox|searchbox|combobox|slider|spinbutton|listbox|grid|tree|menu)$/.test(chrome.role)) ? "nameless in Chrome" : undefined });
  }
  const more = rove.states.filter((state) => !chrome.states.includes(state)), less = chrome.states.filter((state) => !rove.states.includes(state));
  if (more.length) out.push({ what: `only Rove says ${more.join(", ")}`, reason: more.every((state) => f.claims.includes(state)) ? "state Chrome leaves out" : undefined });
  if (less.length) out.push({ what: `only Chrome says ${less.join(", ")}`, reason: media ? "media player" : less.join() === "invalid" && f.missing ? "empty but required" : undefined });
  return out;
}
