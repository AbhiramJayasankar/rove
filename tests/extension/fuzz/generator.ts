/**
 * Seeded HTML page generator for Rove reading/clicking fuzz tests.
 * Same seed always produces the exact same HTML document (and child frame HTML).
 * Every interactive control carries a `data-hit-id` and records clicks to `window.top.__hits`.
 */

export const FEATURE_NAMES = [
  "iframe",
  "shadow",
  "recycled",
  "sticky",
  "overlay",
  "transform",
  "moving",
  "disabled",
  "hidden",
  "duplicates",
  "labels",
  "imageLink",
  "belowFold",
  "nestedScroller",
  "rtl",
] as const;

export type Feature = (typeof FEATURE_NAMES)[number];

export interface GeneratedPage {
  seed: number;
  html: string;
  frames: Record<string, string>;
  features: Feature[];
}

function makeRng(seed: number) {
  let state = (seed * 2654435761 + 1) | 0;
  const random = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const chance = (p: number) => random() < p;
  const int = (min: number, max: number) => min + Math.floor(random() * (max - min + 1));
  const pick = <T,>(list: readonly T[]): T => list[Math.floor(random() * list.length)];
  return { random, chance, int, pick };
}

function esc(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

const ENGLISH_WORDS = [
  "Save", "Delete", "Open", "Close", "Edit", "Apply", "Cancel", "Submit",
  "Next", "Back", "Copy", "Share", "Archive", "Reply", "Send", "Filter",
  "Reset", "Confirm", "Download", "Preview", "Update", "Remove",
];
const RTL_WORDS = [
  "حفظ", "إلغاء", "فتح", "إغلاق", "تعديل", "بحث", "إرسال", "تأكيد",
  "שמירה", "ביטול", "פתיחה", "סגירה", "עריכה", "חיפוש",
];
const DUPLICATE_NAMES = ["Save", "Delete", "Open", "Apply", "Edit"];

function imgDataUri(color: string, label: string): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="80" height="40"><rect width="80" height="40" fill="${color}"/><text x="40" y="24" font-size="11" fill="#fff" text-anchor="middle">${esc(label)}</text></svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

/** Shared script injected into both top documents and same-origin frames. */
const HIT_SCRIPT = `
window.__hits = window.__hits || [];
function __recordHit(id) {
  try {
    if (window.top && window.top !== window) {
      window.top.__hits = window.top.__hits || [];
      window.top.__hits.push(id);
    }
  } catch (e) {}
  window.__hits.push(id);
}
function __wireHits(root) {
  if (!root || !root.querySelectorAll) return;
  for (const el of root.querySelectorAll('[data-hit-id]')) {
    if (el.__hitWired) continue;
    el.__hitWired = true;
    el.addEventListener('click', (e) => {
      const tag = el.tagName;
      if (tag === 'A' || (tag === 'INPUT' && (el.type === 'submit' || el.type === 'reset' || el.type === 'image')) || tag === 'BUTTON') {
        e.preventDefault();
      }
      e.stopPropagation();
      __recordHit(el.getAttribute('data-hit-id'));
    });
  }
  for (const form of root.querySelectorAll('form')) {
    if (form.__submitWired) continue;
    form.__submitWired = true;
    form.addEventListener('submit', (e) => e.preventDefault());
  }
  for (const el of root.querySelectorAll('*')) {
    if (el.shadowRoot) __wireHits(el.shadowRoot);
  }
}
`;

export function generatePage(seed: number): GeneratedPage {
  const rng = makeRng(seed);
  const features = new Set<Feature>();

  // Guarantee broad, even coverage across all 120 seeds while staying randomized.
  const forced = FEATURE_NAMES[seed % FEATURE_NAMES.length];
  const forced2 = FEATURE_NAMES[(seed * 5 + 3) % FEATURE_NAMES.length];
  features.add(forced);
  features.add(forced2);
  for (const feat of FEATURE_NAMES) {
    const p = feat === "iframe" ? 0.42 : feat === "recycled" ? 0.38 : feat === "moving" ? 0.35 : 0.45;
    if (rng.chance(p)) features.add(feat);
  }
  const has = (f: Feature) => features.has(f);

  let nextId = 0;
  const cid = (prefix = "c") => `${prefix}${++nextId}`;
  let domId = 0;
  const uid = (prefix = "id") => `${prefix}-${seed}-${++domId}`;

  const word = () => (has("rtl") && rng.chance(0.45) ? rng.pick(RTL_WORDS) : rng.pick(ENGLISH_WORDS));
  const phrase = () => {
    const base = word();
    if (has("rtl") && rng.chance(0.25)) return `${base} ${rng.pick(ENGLISH_WORDS)} ${rng.int(1, 99)}`;
    if (rng.chance(0.35)) return `${base} ${rng.int(1, 99)}`;
    return base;
  };

  const labelSnippets: string[] = [];
  const shadowInitScripts: string[] = [];
  const frames: Record<string, string> = {};
  const recycledDefs: { listId: string; mode: string }[] = [];

  const maybeTransformStyle = (allowLarge = false): string => {
    if (!has("transform") || !rng.chance(0.5)) return "";
    const kind = rng.pick(allowLarge ? ["translate", "rotate", "scale", "skew", "combo"] : ["translate", "rotate", "scale", "skew"]);
    if (kind === "translate") return `transform:translate(${rng.int(-14, 18)}px,${rng.int(-8, 12)}px);`;
    if (kind === "rotate") return `transform:rotate(${rng.int(-12, 12)}deg);transform-origin:center;`;
    if (kind === "scale") return `transform:scale(${(0.85 + rng.random() * 0.4).toFixed(2)});transform-origin:left top;`;
    if (kind === "skew") return `transform:skewX(${rng.int(-8, 8)}deg);`;
    return `transform:translate(10px,6px) rotate(${rng.int(-8, 8)}deg) scale(1.05);`;
  };

  const maybeMovingClass = (): string => {
    if (!has("moving") || !rng.chance(0.35)) return "";
    return rng.pick(["fuzz-drift-x", "fuzz-drift-y", "fuzz-pulse"]);
  };

  // Build one interactive control with optional transform/moving/rtl/disabled decorations.
  const makeControl = (opts: { label?: string; kind?: string; prefix?: string; extraStyle?: string; forceEnabled?: boolean } = {}): string => {
    const id = cid(opts.prefix ?? "c");
    const kind = opts.kind ?? rng.pick([
      "button", "button", "link", "link", "inputText", "checkbox", "radio", "summary", "ariaButton", "submit", "reset",
    ]);
    const label = opts.label ?? phrase();
    const isDisabled = !opts.forceEnabled && has("disabled") && rng.chance(0.18);
    const disabledType = isDisabled ? rng.pick(["attr", "aria", "fieldset"]) : "";
    const extraClass = maybeMovingClass();
    const style = `${maybeTransformStyle()}${opts.extraStyle ?? ""}`;
    const styleAttr = style ? ` style="${esc(style)}"` : "";
    const classAttr = extraClass ? ` class="${extraClass}"` : "";
    const disAttr = disabledType === "attr" ? " disabled" : disabledType === "aria" ? ' aria-disabled="true"' : "";

    let html = "";
    if (kind === "button") {
      html = `<button type="button" data-hit-id="${id}"${classAttr}${styleAttr}${disAttr}>${esc(label)}</button>`;
    } else if (kind === "ariaButton") {
      html = `<div role="button" tabindex="0" data-hit-id="${id}"${classAttr}${styleAttr}${disAttr}>${esc(label)}</div>`;
    } else if (kind === "link") {
      html = `<a href="#target-${id}" data-hit-id="${id}"${classAttr}${styleAttr}${disAttr}>${esc(label)}</a>`;
    } else if (kind === "submit") {
      html = `<input type="submit" value="${esc(label)}" data-hit-id="${id}"${classAttr}${styleAttr}${disAttr}>`;
    } else if (kind === "reset") {
      html = `<input type="reset" value="${esc(label)}" data-hit-id="${id}"${classAttr}${styleAttr}${disAttr}>`;
    } else if (kind === "imageInput") {
      html = `<input type="image" src="${imgDataUri("#2c5f2d", label)}" alt="${esc(label)}" width="80" height="40" data-hit-id="${id}"${classAttr}${styleAttr}${disAttr}>`;
    } else if (kind === "checkbox") {
      html = `<label${styleAttr}${classAttr}><input type="checkbox" data-hit-id="${id}"${disAttr}> ${esc(label)}</label>`;
    } else if (kind === "radio") {
      html = `<label${styleAttr}${classAttr}><input type="radio" name="rg-${seed}" data-hit-id="${id}"${disAttr}> ${esc(label)}</label>`;
    } else if (kind === "summary") {
      html = `<details><summary data-hit-id="${id}"${classAttr}${styleAttr}${disAttr}>${esc(label)}</summary><p>Details for ${esc(label)}</p></details>`;
    } else if (kind === "inputText") {
      const fid = uid("inp");
      html = `<label for="${fid}">${esc(label)}</label> <input id="${fid}" type="text" data-hit-id="${id}"${classAttr}${styleAttr}${disAttr}>`;
    } else {
      html = `<button type="button" data-hit-id="${id}"${classAttr}${styleAttr}${disAttr}>${esc(label)}</button>`;
    }

    if (disabledType === "fieldset") {
      html = `<fieldset disabled style="border:1px dashed #aaa;padding:4px"><legend>Disabled group</legend>${html}</fieldset>`;
    }
    return html;
  };

  // Labels in every form.
  const makeLabelVariant = (variant: number): string => {
    const id = cid("lbl");
    const fid = uid("fld");
    const label = phrase();
    const style = maybeTransformStyle();
    const styleAttr = style ? ` style="${esc(style)}"` : "";
    switch (variant % 10) {
      case 0: // label for
        return `<span><label for="${fid}">${esc(label)}</label><input id="${fid}" type="text" data-hit-id="${id}"${styleAttr}></span>`;
      case 1: // wrapping label
        return `<label${styleAttr}>${esc(label)} <input type="checkbox" data-hit-id="${id}"></label>`;
      case 2: // multiple labels for one input
        return `<span><label for="${fid}">${esc(word())}</label> <label for="${fid}">${esc(label)}</label><input id="${fid}" type="text" data-hit-id="${id}"${styleAttr}></span>`;
      case 3: // aria-label
        return `<button type="button" aria-label="${esc(label)}" data-hit-id="${id}"${styleAttr}>·</button>`;
      case 4: { // aria-labelledby (including hidden target)
        const lid1 = uid("lby"), lid2 = uid("lby");
        const hidden = rng.chance(0.5) ? ' style="display:none"' : "";
        labelSnippets.push(`<span id="${lid1}"${hidden}>${esc(word())}</span><span id="${lid2}">${esc(label)}</span>`);
        return `<button type="button" aria-labelledby="${lid1} ${lid2}" data-hit-id="${id}"${styleAttr}>Icon</button>`;
      }
      case 5: { // aria-labeledby typo
        const lid = uid("lby");
        labelSnippets.push(`<span id="${lid}">${esc(label)}</span>`);
        return `<button type="button" aria-labeledby="${lid}" data-hit-id="${id}"${styleAttr}>?</button>`;
      }
      case 6: // title & tooltip
        return rng.chance(0.5)
          ? `<button type="button" title="${esc(label)}" data-hit-id="${id}"${styleAttr}>×</button>`
          : `<button type="button" data-tooltip="${esc(label)}" data-hit-id="${id}"${styleAttr}><svg width="16" height="16"><rect width="16" height="16" fill="#555"/></svg></button>`;
      case 7: // placeholder / aria-placeholder
        return rng.chance(0.5)
          ? `<input type="text" placeholder="${esc(label)}" data-hit-id="${id}"${styleAttr}>`
          : `<div role="textbox" contenteditable="true" tabindex="0" aria-placeholder="${esc(label)}" data-hit-id="${id}" style="min-width:120px;min-height:24px;border:1px solid #999;${esc(style)}"></div>`;
      case 8: // svg title
        return `<button type="button" data-hit-id="${id}"${styleAttr}><svg width="24" height="24"><title>${esc(label)}</title><circle cx="12" cy="12" r="10" fill="#2b6cb0"/></svg></button>`;
      default: { // aria-describedby
        const did = uid("desc");
        labelSnippets.push(`<span id="${did}" hidden>${esc(label)}</span>`);
        return `<button type="button" aria-describedby="${did}" data-hit-id="${id}"${styleAttr}><svg width="16" height="16"><path d="M2 2h12v12H2z" fill="#777"/></svg></button>`;
      }
    }
  };

  // Links around pictures (including absolute-positioned image inside zero-box link and duplicate pic+text links).
  const makeImageLink = (): string => {
    const mode = rng.pick(["plain", "svg", "absolute", "pair"]);
    const label = phrase();
    const id = cid("img");
    const style = maybeTransformStyle();
    const styleAttr = style ? ` style="${esc(style)}"` : "";
    if (mode === "plain") {
      return `<a href="#pic-${id}" data-hit-id="${id}"${styleAttr}><img src="${imgDataUri("#3b82f6", label)}" alt="${esc(label)}" width="80" height="40"></a>`;
    }
    if (mode === "svg") {
      return `<a href="#svg-${id}" data-hit-id="${id}"${styleAttr}><svg width="64" height="28"><title>${esc(label)}</title><rect width="64" height="28" fill="#10b981"/><text x="32" y="18" font-size="11" fill="#fff" text-anchor="middle">${esc(label)}</text></svg></a>`;
    }
    if (mode === "absolute") {
      // Zero-height anchor with absolutely-positioned image (tests stand-in ref handling!).
      return `<div style="position:relative;width:120px;height:48px;display:inline-block;vertical-align:top"><a href="#abs-${id}" data-hit-id="${id}" style="display:block;${esc(style)}"><img src="${imgDataUri("#8b5cf6", label)}" alt="${esc(label)}" width="120" height="48" style="position:absolute;inset:0;display:block"></a></div>`;
    }
    // Side-by-side image link + text link to same href.
    const id2 = cid("txt");
    const href = `#card-${id}`;
    return `<span style="display:inline-flex;align-items:center;gap:6px"><a href="${href}" data-hit-id="${id}"><img src="${imgDataUri("#f59e0b", "Pic")}" alt="${esc(label)}" width="50" height="30"></a><a href="${href}" data-hit-id="${id2}">${esc(label)}</a></span>`;
  };

  const parts: string[] = [];

  // Optional sticky header.
  if (has("sticky")) {
    const h = rng.int(44, 68);
    parts.push(`<header style="position:sticky;top:0;z-index:20;height:${h}px;background:#1e293b;color:#fff;display:flex;align-items:center;gap:12px;padding:0 16px" data-hit-id="overlay:sticky-header">
      <strong>Header ${seed}</strong>
      ${makeControl({ label: "Header Action", kind: "button", prefix: "hdr", forceEnabled: true })}
      ${makeControl({ label: "Home", kind: "link", prefix: "hdr", forceEnabled: true })}
    </header>`);
  }

  // Optional fixed overlay (sometimes blocking part of the page, sometimes pointer-events:none).
  if (has("overlay")) {
    const kind = rng.pick(["banner", "corner", "passthrough", "modalish"]);
    if (kind === "banner") {
      parts.push(`<div data-hit-id="overlay:banner" style="position:fixed;bottom:0;left:0;right:0;height:68px;background:rgba(220,38,38,0.88);color:#fff;z-index:50;display:flex;align-items:center;gap:12px;padding:0 16px">
        <span>Cookie Banner</span>
        ${makeControl({ label: "Accept Banner", kind: "button", prefix: "ov", forceEnabled: true })}
      </div>`);
    } else if (kind === "corner") {
      parts.push(`<div data-hit-id="overlay:corner" style="position:fixed;top:${rng.int(10, 140)}px;left:${rng.int(10, 220)}px;width:220px;height:90px;background:rgba(234,88,12,0.85);color:#fff;z-index:40;padding:8px">
        Floating notice
      </div>`);
    } else if (kind === "passthrough") {
      parts.push(`<div style="position:fixed;inset:0;pointer-events:none;background:rgba(0,0,0,0.03);z-index:30"></div>`);
    } else {
      parts.push(`<div data-hit-id="overlay:card" style="position:fixed;top:210px;left:180px;width:240px;height:110px;background:rgba(79,70,229,0.9);color:#fff;z-index:45;padding:12px">
        <p style="margin:0 0 8px">Overlay card</p>
        ${makeControl({ label: "Dismiss Overlay", kind: "button", prefix: "ov", forceEnabled: true })}
      </div>`);
    }
  }

  // Main controls row.
  const mainCount = rng.int(4, 8);
  const mainControls: string[] = [];
  for (let i = 0; i < mainCount; i++) {
    mainControls.push(makeControl());
  }
  parts.push(`<section class="row">${mainControls.join("\n")}</section>`);

  // Duplicate names section.
  if (has("duplicates")) {
    const dupName = rng.pick(DUPLICATE_NAMES);
    const dupCount = rng.int(2, 4);
    const dupKind = rng.pick(["button", "link", "checkbox"]);
    const dups: string[] = [];
    for (let i = 0; i < dupCount; i++) {
      dups.push(makeControl({ label: dupName, kind: dupKind, prefix: "dup", forceEnabled: true }));
    }
    // Also add one with a different role and same name sometimes.
    if (rng.chance(0.5)) {
      dups.push(makeControl({ label: dupName, kind: dupKind === "button" ? "link" : "button", prefix: "dup", forceEnabled: true }));
    }
    parts.push(`<section class="row"><h3>Duplicates</h3>${dups.join("\n")}</section>`);
  }

  // Labels in every form.
  if (has("labels")) {
    const count = rng.int(3, 6);
    const start = rng.int(0, 9);
    const items: string[] = [];
    for (let i = 0; i < count; i++) items.push(makeLabelVariant(start + i));
    parts.push(`<section class="row"><h3>Labels</h3>${items.join("\n")}</section>`);
  }

  // Links around pictures.
  if (has("imageLink")) {
    const count = rng.int(2, 4);
    const items: string[] = [];
    for (let i = 0; i < count; i++) items.push(makeImageLink());
    parts.push(`<section class="row"><h3>Pictures</h3>${items.join("\n")}</section>`);
  }

  // Hidden / inert / clipped / zero-size controls.
  if (has("hidden")) {
    const h1 = cid("hid"), h2 = cid("hid"), h3 = cid("hid"), h4 = cid("hid"), h5 = cid("hid");
    parts.push(`<section class="row">
      <button type="button" data-hit-id="${h1}" style="display:none">Hidden Display</button>
      <button type="button" data-hit-id="${h2}" style="visibility:hidden">Hidden Visibility</button>
      <button type="button" data-hit-id="${h3}" hidden>Hidden Attr</button>
      <div inert><button type="button" data-hit-id="${h4}">Inert Button</button></div>
      <button type="button" data-hit-id="${h5}" style="opacity:0;pointer-events:none">Faded Disabled</button>
    </section>`);
  }

  // Open shadow roots (including nested shadow roots & slotted content).
  if (has("shadow")) {
    const hostId = uid("sh");
    const nested = rng.chance(0.5);
    const sh1 = cid("sh"), sh2 = cid("sh"), sh3 = cid("sh");
    const shLabel1 = phrase();
    const shLabel2 = has("duplicates") && rng.chance(0.4) ? rng.pick(DUPLICATE_NAMES) : phrase();
    const shLabel3 = phrase();
    const innerHtml = nested
      ? `<div id="inner-host"></div>`
      : `<a href="#sh-${sh3}" data-hit-id="${sh3}">${esc(shLabel3)}</a>`;
    const slotText = phrase();
    parts.push(`<section class="row"><div id="${hostId}" class="shadow-host"><button type="button" slot="act" data-hit-id="${cid("sl")}">${esc(slotText)}</button></div></section>`);
    shadowInitScripts.push(`(() => {
      const host = document.getElementById(${JSON.stringify(hostId)});
      const root = host.attachShadow({ mode: 'open' });
      root.innerHTML = '<style>:host{display:block;border:1px solid #64748b;padding:8px;${esc(maybeTransformStyle())}} button{margin:4px;}</style>'
        + '<button type="button" data-hit-id="${sh1}">${esc(shLabel1)}</button>'
        + '<label>Shadow <input type="text" data-hit-id="${sh2}" aria-label="${esc(shLabel2)}"></label>'
        + '<slot name="act"></slot>'
        + ${JSON.stringify(innerHtml)};
      const inner = root.getElementById('inner-host');
      if (inner) {
        const sr2 = inner.attachShadow({ mode: 'open' });
        sr2.innerHTML = '<button type="button" data-hit-id="${sh3}">${esc(shLabel3)}</button>';
      }
      __wireHits(root);
    })();`);
  }

  // Right-to-left section.
  if (has("rtl")) {
    const rtlDir = rng.chance(0.7) ? "rtl" : "ltr";
    parts.push(`<section class="row" dir="${rtlDir}" style="text-align:start;border:1px solid #cbd5e1;padding:10px">
      <h3>${esc(rng.pick(RTL_WORDS))}</h3>
      ${makeControl({ label: rng.pick(RTL_WORDS), kind: "button", prefix: "rtl" })}
      ${makeControl({ label: `${rng.pick(RTL_WORDS)} ${rng.pick(ENGLISH_WORDS)}`, kind: "link", prefix: "rtl" })}
      ${makeControl({ label: rng.pick(RTL_WORDS), kind: "checkbox", prefix: "rtl" })}
    </section>`);
  }

  // Nested scrollers (vertical and horizontal).
  if (has("nestedScroller")) {
    const dir = has("rtl") && rng.chance(0.5) ? "rtl" : "ltr";
    const sc1 = cid("sc"), sc2 = cid("sc"), sc3 = cid("sc");
    parts.push(`<section class="row" dir="${dir}">
      <h3>Nested Scrollers</h3>
      <div style="width:360px;height:180px;overflow:auto;border:2px solid #0284c7;padding:8px">
        <div style="height:260px">Outer top ${makeControl({ label: phrase(), kind: "button", prefix: "sc" })}</div>
        <div style="width:460px;height:120px;overflow:auto;border:2px solid #7c3aed;padding:8px">
          <div style="width:650px;height:260px;padding-top:140px;padding-inline-start:260px">
            <button type="button" data-hit-id="${sc1}">Deep Scroller ${seed}</button>
            <a href="#sc-${sc2}" data-hit-id="${sc2}">Scroller Link ${seed}</a>
            <input type="text" aria-label="Scroller Field ${seed}" data-hit-id="${sc3}">
          </div>
        </div>
        <div style="height:220px">Outer bottom</div>
      </div>
    </section>`);
  }

  // Recycled list: swaps row labels and data-hit-id on scroll (like a virtual scroller).
  if (has("recycled")) {
    const listId = uid("vlist");
    const mode = rng.pick(["below", "scroll"]);
    const rows: string[] = [];
    for (let i = 0; i < 6; i++) {
      const item = `Item-${seed}-${i}`;
      rows.push(`<li data-row="${i}" style="padding:8px;border-bottom:1px solid #e2e8f0;display:flex;gap:8px;align-items:center">
        <span class="row-label">${esc(item)}</span>
        <button type="button" class="row-btn" data-hit-id="r${i}:v0:${esc(item)}">Open ${esc(item)}</button>
      </li>`);
    }
    const spacer = mode === "below" ? `<div style="height:${rng.int(900, 1200)}px"></div>` : "";
    parts.push(`${spacer}<section class="row"><h3>Recycled List</h3><ul id="${listId}" style="list-style:none;margin:0;padding:0;border:1px solid #94a3b8">${rows.join("")}</ul></section>`);
    recycledDefs.push({ listId, mode });
  }

  // Same-origin iframes (1 or 2, sometimes bordered/padded/scrolled/transformed).
  if (has("iframe")) {
    const count = rng.chance(0.3) ? 2 : 1;
    for (let f = 0; f < count; f++) {
      const fid = `f${f + 1}`;
      const f1 = cid(`${fid}_`), f2 = cid(`${fid}_`), f3 = cid(`${fid}_`);
      const fl1 = phrase(), fl2 = phrase(), fl3 = phrase();
      const border = rng.int(0, 14);
      const pad = rng.int(0, 12);
      const fStyle = maybeTransformStyle(false);
      const fSpacer = rng.chance(0.4) ? `<div style="height:${rng.int(650, 950)}px"></div>` : "";
      frames[fid] = `<!doctype html><html dir="${has("rtl") && rng.chance(0.4) ? "rtl" : "ltr"}"><head><meta charset="utf-8"><style>
        body{margin:0;padding:8px;font-family:sans-serif;font-size:14px}
        button,a,input{margin:4px}
      </style></head><body>
        <div>Frame ${fid} (seed ${seed})</div>
        <button type="button" data-hit-id="${f1}">${esc(fl1)}</button>
        <a href="#fr-${f2}" data-hit-id="${f2}">${esc(fl2)}</a>
        <label>${esc(fl3)} <input type="checkbox" data-hit-id="${f3}"></label>
        <script>${HIT_SCRIPT} __wireHits(document);</script>
      </body></html>`;
      parts.push(`${fSpacer}<section class="row"><h3>Frame ${fid}</h3><iframe name="${fid}" src="/frame?seed=${seed}&fid=${fid}" width="420" height="140" style="border:${border}px solid #334155;padding:${pad}px;${esc(fStyle)}"></iframe></section>`);
    }
  }

  // Controls below the fold.
  if (has("belowFold")) {
    const gap = rng.int(950, 1500);
    parts.push(`<div style="height:${gap}px;background:linear-gradient(#f8fafc,#e2e8f0);padding:8px">Spacer ${gap}px</div>`);
    const below: string[] = [];
    for (let i = 0; i < rng.int(2, 4); i++) {
      below.push(makeControl({ prefix: "bf" }));
    }
    parts.push(`<section class="row"><h3>Below Fold</h3>${below.join("\n")}</section>`);
  }

  // Hidden label target container.
  if (labelSnippets.length) {
    parts.push(`<div class="label-sources">${labelSnippets.join("\n")}</div>`);
  }

  const pageDir = has("rtl") && rng.chance(0.35) ? "rtl" : "ltr";
  const movingCss = has("moving")
    ? `
      @keyframes fuzzDriftX { 0%,100% { transform: translateX(0px); } 50% { transform: translateX(8px); } }
      @keyframes fuzzDriftY { 0%,100% { transform: translateY(0px); } 50% { transform: translateY(5px); } }
      @keyframes fuzzPulse  { 0%,100% { transform: scale(1); } 50% { transform: scale(1.06); } }
      .fuzz-drift-x { animation: fuzzDriftX 1.4s ease-in-out infinite; }
      .fuzz-drift-y { animation: fuzzDriftY 1.6s ease-in-out infinite; }
      .fuzz-pulse   { animation: fuzzPulse  1.5s ease-in-out infinite; }
    `
    : "";

  const recycleScript = recycledDefs.length
    ? `
      window.__recycleCount = 0;
      const __recycledLists = ${JSON.stringify(recycledDefs)};
      function __recycleAll() {
        window.__recycleCount++;
        const v = window.__recycleCount;
        for (const def of __recycledLists) {
          const ul = document.getElementById(def.listId);
          if (!ul) continue;
          for (const li of ul.querySelectorAll('li')) {
            const idx = li.getAttribute('data-row');
            const item = 'Reused-' + idx + '-v' + v;
            const span = li.querySelector('.row-label');
            const btn = li.querySelector('.row-btn');
            if (span) span.textContent = item;
            if (btn) {
              btn.textContent = 'Open ' + item;
              btn.setAttribute('data-hit-id', 'r' + idx + ':v' + v + ':' + item);
            }
          }
        }
      }
      let __scrolledOnce = false;
      window.addEventListener('scroll', () => {
        if (__scrolledOnce) return;
        if (window.scrollY > 40) {
          __scrolledOnce = true;
          __recycleAll();
        }
      }, { passive: true });
    `
    : "";

  const html = `<!doctype html>
<html dir="${pageDir}">
<head>
  <meta charset="utf-8">
  <title>Fuzz ${seed}</title>
  <style>
    body { margin: 0; padding: 12px; font-family: system-ui, sans-serif; font-size: 14px; }
    .row { margin: 12px 0; padding: 8px; border: 1px solid #e2e8f0; display: flex; flex-wrap: wrap; gap: 10px; align-items: center; }
    .row h3 { width: 100%; margin: 0 0 4px; font-size: 13px; color: #475569; }
    button, a, input { font-size: 14px; padding: 6px 10px; }
    ${movingCss}
  </style>
</head>
<body>
  ${parts.join("\n")}
  <script>
    ${HIT_SCRIPT}
    __wireHits(document);
    ${shadowInitScripts.join("\n")}
    ${recycleScript}
  </script>
</body>
</html>`;

  return { seed, html, frames, features: [...features] };
}
