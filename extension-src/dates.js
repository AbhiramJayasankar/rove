/* Dates for browser_fill_form: one ISO date in, a calendar widget worked like a person would, the field read back.
 * The page only says what it shows (calendarInPage); what that means is decided here, so it can be tested alone. */

// ---------- What a text says ----------
const plain = (text) => String(text ?? "").normalize("NFKC").replace(/\s+/g, " ").trim();
const bare = (text) => plain(text).toLowerCase().normalize("NFD").replace(/\p{M}+/gu, "").normalize("NFC");
const pad = (number, length = 2) => String(number).padStart(length, "0");
const daysIn = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();
const monthIndex = ({ y, m }) => y * 12 + m - 1;

/** "2027-02-27" as numbers; undefined for anything else. exists: whether there is such a day. */
export function isoDate(value) {
  const parts = typeof value === "string" && /^\s*(\d{4})-(\d{2})-(\d{2})\s*$/.exec(value);
  if (!parts) return undefined;
  const [y, m, d] = parts.slice(1).map(Number);
  return { y, m, d, exists: y > 0 && m >= 1 && m <= 12 && d >= 1 && d <= daysIn(y, m) };
}

const vocabularies = new Map();
/** Month and weekday names of a language: on their own ("luty") and in a date ("27 lutego"). */
function vocabulary(lang) {
  let known = vocabularies.get(lang);
  if (known !== undefined) return known;
  known = null;
  try {
    const months = Array.from({ length: 12 }, () => new Set()), weekdays = new Set();
    const word = (options, date, type) => bare(new Intl.DateTimeFormat(lang, { ...options, calendar: "gregory", numberingSystem: "latn", timeZone: "UTC" }).formatToParts(date).find((part) => part.type === type)?.value).replace(/\.$/, "");
    for (let m = 0; m < 12; m++)
      for (const month of ["long", "short"]) for (const extra of [{}, { day: "numeric" }]) {
        const name = word({ month, ...extra }, Date.UTC(2027, m, 15), "month");
        if (/^\p{L}+$/u.test(name)) months[m].add(name);
      }
    for (let d = 1; d <= 7; d++) for (const weekday of ["long", "short"]) weekdays.add(word({ weekday }, Date.UTC(2027, 1, d), "weekday"));
    known = { months: months.map((names) => [...names]), weekdays };
  } catch { /* Not a language Chrome knows. */ }
  vocabularies.set(lang, known);
  return known;
}
const languages = (langs) => [...new Set([langs, "en"].flat().filter(Boolean))].map(vocabulary).filter(Boolean);
/** 1 to 12 for a month's name, its short form or a longer cut of it ("Sept"). */
function monthWord(word, langs) {
  if (word.length < 2) return undefined;
  for (const { months } of languages(langs)) {
    const exact = months.findIndex((names) => names.includes(word));
    if (exact >= 0) return exact + 1;
    if (word.length < 3) continue;
    const cut = months.flatMap((names, i) => (names.some((name) => name.startsWith(word)) ? [i + 1] : []));
    if (cut.length === 1) return cut[0];
  }
  return undefined;
}
/** The words that are months. "mar 2 feb" is a Tuesday in Spanish: a weekday counts only when nothing else does. */
function monthWords(tokens, langs) {
  const found = tokens.flatMap((token, at) => { const m = /^\p{L}/u.test(token) ? monthWord(token, langs) : undefined; return m ? [{ at, m }] : []; });
  const days = languages(langs);
  const sure = found.filter(({ at }) => !days.some(({ weekdays }) => weekdays.has(tokens[at])));
  return sure.length ? sure : found;
}

/** The months a calendar's heading names: "February 2027", "Februar 2027", "02/2027", "2027年2月", "Feb – Mar 2027". */
export function readMonths(text, langs) {
  const t = bare(text);
  let parts = /^\D{0,3}(\d{1,2})\s*[/.\-\s]\s*(\d{4})\D{0,3}$/.exec(t);
  if (parts) parts = [, parts[2], parts[1]];
  parts ??= /^\D{0,3}(\d{4})\s*[/.\-\s年년]\s*(\d{1,2})\s*[月월.]?\D{0,3}$/.exec(t);
  if (parts) return parts[2] >= 1 && parts[2] <= 12 ? [{ y: Number(parts[1]), m: Number(parts[2]) }] : [];
  const tokens = t.match(/\p{L}+|\d+/gu) ?? [];
  const months = monthWords(tokens, langs), years = tokens.flatMap((token, at) => (/^\d{4}$/.test(token) ? [{ at, y: Number(token) }] : []));
  if (!months.length || !years.length || (years.length !== 1 && years.length !== months.length)) return [];
  // Anything else in it makes it another kind of text: a chosen day, a sentence, a price.
  const rest = tokens.filter((_, at) => ![...months, ...years].some((one) => one.at === at));
  if (rest.some((token) => /\d/.test(token)) || rest.join("").length > 6) return [];
  if (years.length === months.length) return months.map(({ m }, i) => ({ y: years[i].y, m }));
  let y = years[0].y;
  const out = [];
  for (let i = months.length - 1; i >= 0; i--) {
    if (out.length && months[i].m > out[0].m) y--; // "Dec – Jan 2027"
    out.unshift({ y, m: months[i].m });
  }
  return out;
}

/** Every date in a text. y is missing when it shows none; unclear: day and month could be the other way round. */
export function readDates(text, langs, order) {
  let t = bare(text);
  const out = [];
  const take = (pattern, read) => { t = t.replace(pattern, (...found) => { const date = read(...found); if (!date) return found[0]; out.push(date); return " | "; }); };
  const real = (y, m, d) => (m >= 1 && m <= 12 && d >= 1 && d <= daysIn(y ?? 2028, m) ? { y, m, d } : undefined);
  take(/(?<!\d)(\d{4})\s?[-/.年년]\s?(\d{1,2})\s?[-/.月월]\s?(\d{1,2})(?!\d)[日일]?/g, (_, y, m, d) => real(+y, +m, +d));
  take(/(?<![\d年])(\d{1,2})[月월]\s?(\d{1,2})[日일]/g, (_, m, d) => real(undefined, +m, +d));
  take(/(?<!\d)(\d{1,2})\s?([-/.])\s?(\d{1,2})\s?\2\s?(\d{4}|\d{2})(?!\d)/g, (_, a, _sign, b, year) => {
    const y = year.length === 2 ? 2000 + +year : +year;
    const dayFirst = real(y, +b, +a), monthFirst = real(y, +a, +b);
    if (order === "dmy" || order === "mdy") return order === "dmy" ? dayFirst : monthFirst;
    if (dayFirst && monthFirst && a !== b) return { ...dayFirst, unclear: monthFirst };
    return dayFirst ?? monthFirst;
  });
  const tokens = t.match(/\p{L}+|\d+(?::\d+)*|\|/gu) ?? [], used = new Set();
  const isDay = (at) => /^\d{1,2}$/.test(tokens[at] ?? "") && +tokens[at] >= 1 && +tokens[at] <= 31 && !used.has(at);
  const months = monthWords(tokens, langs), lone = tokens.filter((token) => /^\d{4}$/.test(token));
  months.forEach(({ at, m }, i) => {
    // "27 February", "27 de febrero", "27. Februar", "February 27", "Feb the 27th"
    const filler = (n) => /^\p{L}{1,3}$/u.test(tokens[n] ?? "") && !months.some((other) => other.at === n);
    const day = [at - 1, filler(at - 1) ? at - 2 : -1, at + 1, filler(at + 1) ? at + 2 : -1].find(isDay);
    if (day === undefined) return;
    used.add(day);
    const until = months[i + 1]?.at ?? tokens.length;
    let year = tokens.findIndex((token, n) => n > Math.max(at, day) && n < until && /^\d{4}$/.test(token));
    if (year < 0 && /^\d{4}$/.test(tokens[Math.min(at, day) - 1] ?? "") && !used.has(Math.min(at, day) - 1)) year = Math.min(at, day) - 1;
    if (year < 0 && day < at && /^\d{2}$/.test(tokens[at + 1] ?? "")) year = at + 1;
    if (year >= 0) used.add(year);
    const y = year >= 0 ? (tokens[year].length === 2 ? 2000 : 0) + +tokens[year] : lone.length === 1 && months.length === 1 ? +lone[0] : undefined;
    const date = real(y, m, +tokens[day]);
    if (date) out.push(date);
  });
  return out;
}
/** Does a text show this date? "yes", "no", "no year" (the rest is right) or "unclear" (day or month first). */
export function showsDate(text, want, langs, order) {
  const dates = readDates(text, langs, order);
  const is = (date) => date.d === want.d && date.m === want.m && date.y === want.y;
  if (dates.some((date) => !date.unclear && is(date))) return "yes";
  if (dates.some((date) => date.unclear && (is(date) || is(date.unclear)))) return "unclear";
  return dates.some((date) => date.y === undefined && date.d === want.d && date.m === want.m) ? "no year" : "no";
}
/** The order the page's language writes numbers in, if it says enough: "en" alone is both. */
function localOrder(lang) {
  if (!lang || /^en$/i.test(lang)) return undefined;
  try {
    const order = new Intl.DateTimeFormat(lang).formatToParts(0).map(({ type }) => ({ day: "d", month: "m", year: "y" })[type] ?? "").join("");
    return order === "dmy" || order === "mdy" ? order : undefined;
  } catch { return undefined; }
}

// ---------- The form a text field asks for ----------
const MARKS = "[^\\p{L}\\p{N}_]{1,3}";
const LETTERS = new RegExp(`(?<!\\p{L})((\\p{L})\\2{0,3})(${MARKS})((\\p{L})\\5{0,3})(${MARKS})((\\p{L})\\8{0,3})(?!\\p{L})`, "gu");
function letterOrder(groups) {
  const kinds = groups.map((group) => (/^(m+|м+|月)$/.test(group) ? "m" : group.length === 4 || /^(年|y+)$/.test(group) ? "y" : group.length <= 2 && /^[dtjgдp日]+$/.test(group) ? "d" : "?"));
  if (!kinds.includes("m") && groups.includes("aa") && groups.includes("gg")) kinds[groups.indexOf("aa")] = "m"; // Turkish
  // "TT.MM.JJ", "JJ/MM/AA": two letters for the year, which then comes last.
  if (!kinds.includes("y") && kinds.includes("m") && groups[2].length === 2 && kinds[2] !== "m") kinds[2] = "y";
  if (kinds.filter((kind) => kind === "?").length === 1) { const left = ["d", "m", "y"].filter((kind) => !kinds.includes(kind)); if (left.length === 1 && left[0] === "d") kinds[kinds.indexOf("?")] = "d"; }
  return [...kinds].sort().join("") === "dmy" ? kinds.join("") : undefined;
}
/**
 * The date in the form the field's hints ask for: {text, order}, {unclear: hint} when day and month could be
 * either way round, or null when no hint speaks of a form. hints are what the field says; pattern is its regular expression.
 */
export function dateForm({ y, m, d }, hints, pattern, langs) {
  const write = (kinds, lengths, signs) => kinds.map((kind, i) => {
    const part = kind === "y" ? (lengths[i] === 2 ? pad(y % 100) : String(y))
      : kind === "m" && lengths[i] > 2 ? new Intl.DateTimeFormat([langs].flat().filter((lang) => vocabulary(lang)).concat("en"), { month: lengths[i] > 3 ? "long" : "short", timeZone: "UTC" }).format(Date.UTC(y, m - 1, 15))
      : pad(kind === "m" ? m : d, Math.min(lengths[i], 2));
    return part + (signs[i] ?? "");
  }).join("");
  let unclear;
  for (const hint of hints.map(plain).filter(Boolean)) {
    for (const [, a, , s1, b, , s2, c] of hint.toLowerCase().matchAll(LETTERS)) {
      const order = letterOrder([a, b, c]);
      if (order) return { order, text: write([...order], [a, b, c].map((part) => (/^[年月日]$/.test(part) ? (part === "年" ? 4 : 2) : part.length)), [s1, s2]) };
    }
    const example = /(?<![\d_])(\d{1,4}|_{1,4})\s?([-/.])\s?(\d{1,2}|_{1,2})\s?\2\s?(\d{4}|\d{2}|_{4}|_{2})(?![\d_])/.exec(hint);
    if (example) {
      const [, a, sign, b, c] = example, signs = [sign, sign];
      if (a.length === 4) return { order: "ymd", text: write(["y", "m", "d"], [4, b.length, c.length], signs) };
      const order = +a > 12 ? "dmy" : +b > 12 ? "mdy" : undefined;
      if (order || d === m) return { order, text: write([...(order ?? "dmy")], [a.length, b.length, c.length], signs) };
      unclear ??= example[0];
    }
  }
  if (pattern) {
    if (new RegExp("^\\^?\\(?(\\\\d|\\[0-9\\])\\{4\\}\\)?-").test(pattern)) return { order: "ymd", text: write(["y", "m", "d"], [4, 2, 2], ["-", "-"]) };
    const day = pattern.search(/3\[0-?1\]|\[0-3\]/), month = pattern.search(/1\[0-?1?-?2\]|\[0-?1\]\\d|\[0-?1\]\[0-9\]/);
    const sign = ["/", ".", "-"].find((one) => pattern.includes(one === "-" ? "}-" : one) || pattern.includes(`)${one}`));
    const fits = (text) => { try { return new RegExp(`^(?:${pattern})$`, "u").test(text); } catch { return false; } };
    if (sign) {
      const forms = ["dmy", "mdy"].map((order) => ({ order, text: write([...order], [2, 2, 4], [sign, sign]) })).filter(({ text }) => fits(text));
      if (day >= 0 && month >= 0 && day !== month) { const known = forms.find(({ order }) => (order === "dmy") === (day < month)); if (known) return known; }
      if (forms.length && d === m) return { ...forms[0], order: undefined };
      if (forms.length) unclear ??= pattern;
    }
  }
  return unclear ? { unclear } : null;
}

// ---------- What the calendar shows ----------
/** The month of each grid of days, or undefined: from the days' own full dates, else from the headings. */
export function calendarMonths(calendar, langs) {
  const heads = [];
  for (let i = 0; i < calendar.items.length; i++)
    for (let size = 1; size <= 4 && i + size <= calendar.items.length; size++) {
      const found = readMonths(calendar.items.slice(i, i + size).map((item) => item.text).join(" "), langs);
      if (!found.length) continue;
      heads.push(...found.map((month) => ({ ...month, after: calendar.items[i].after })));
      i += size - 1;
      break;
    }
  return calendar.grids.map((grid, g) => {
    const named = grid.cells.map((cell) => cellDate(cell, langs)).filter(Boolean);
    if (named.length * 2 > grid.cells.length && named.every((date) => monthIndex(date) === monthIndex(named[0]))) return { y: named[0].y, m: named[0].m };
    const own = heads.length === calendar.grids.length ? heads[g] : heads.length === 1 ? { y: heads[0].y + Math.floor((heads[0].m - 1 + g) / 12), m: ((heads[0].m - 1 + g) % 12) + 1 } : heads.filter(({ after }) => after <= g).at(-1);
    // The number of days has to fit, or the heading speaks of something else (or the days are still to come).
    return own && daysIn(own.y, own.m) === grid.cells.length ? { y: own.y, m: own.m } : undefined;
  });
}
/** The full date a day carries, if it is about that day: an attribute in UTC can be a day off. */
function cellDate(cell, langs) {
  const iso = isoDate(cell.iso);
  if (iso?.exists && iso.d === cell.day) return iso;
  const dates = cell.label ? readDates(cell.label, langs).filter((date) => date.y && !date.unclear) : [];
  return dates.length === 1 && dates[0].d === cell.day ? dates[0] : undefined;
}

const NEXT = /\b(next|forward|later|weiter|vor\b|siguiente|proxim[oa]|suivant|successiv[oa]|avanti|volgende|nasta|n[æa]ste|neste|seuraava|nastepny|dalsi|sonraki|kovetkezo)|nachst|следующ|вперед|下|次|다음/;
const BACK = /\b(prev|previous|back|earlier|zuruck|vorig|vorherig|anterior|precedent|indietro|vorige|foregaende|forrige|edellinen|poprzedni|predchozi|onceki|elozo)|предыдущ|назад|上|前|이전/;
const YEAR = /\b(year|jahr|ano|annee|anno|jaar|rok|ar|yil|decade|century)\b|год|年|년/;
const MONTH = /month|monat|\bmes\b|\bmois\b|\bmese\b|maand|manad|maned|kuukausi|miesiac|mesic|\bay\b|месяц|月|월/;
const RIGHT = /^(›|>|→|▶|►|▸|❯|⟩|⏵|➔|➜|⇒)$|^(chevron|arrow|keyboard_arrow|navigate)_?(right|forward|next)(_ios)?$/, LEFT = /^(‹|<|←|◀|◄|◂|❮|⟨|⏴|⇐)$|^(chevron|arrow|keyboard_arrow|navigate)_?(left|back|before)(_ios)?(_new)?$/;
const FAR = /^(»|>>|››|⏩|⇉|≫)$/, FAR_BACK = /^(«|<<|‹‹|⏪|⇇|≪)$/;
/** The controls that turn the calendar, best first: {id, key, by: +1 or -1, year}. */
export function turners(calendar) {
  if (!calendar.grids.length) return [];
  const top = Math.min(...calendar.grids.map(({ box }) => box.y)), bottom = Math.max(...calendar.grids.map(({ box }) => box.y + box.h));
  const left = Math.min(...calendar.grids.map(({ box }) => box.x)), right = Math.max(...calendar.grids.map(({ box }) => box.x + box.w));
  const times = new Map(), out = [], mute = [];
  for (const control of calendar.controls) {
    const name = bare(control.name), cls = control.cls.toLowerCase(), base = `${name}|${cls}`;
    times.set(base, (times.get(base) ?? 0) + 1);
    const about = { id: control.id, off: control.off, key: `${base}|${times.get(base)}` };
    const cx = control.x + control.w / 2, cy = control.y + control.h / 2;
    const beside = cy < top + 4 || (cy < bottom && (cx < left || cx > right)); // Not a "Next" under the days: that leaves the calendar.
    const month = MONTH.test(name);
    if (NEXT.test(name) !== BACK.test(name) && name.length < 80) {
      if (month || beside) out.push({ ...about, by: NEXT.test(name) ? 1 : -1, year: YEAR.test(name) && !month, rank: month ? 0 : 1 });
    } else if (!beside) continue;
    else if (RIGHT.test(name) || LEFT.test(name)) out.push({ ...about, by: RIGHT.test(name) ? 1 : -1, year: /year|super/.test(cls), rank: 2 });
    else if (FAR.test(name) || FAR_BACK.test(name)) out.push({ ...about, by: FAR.test(name) ? 1 : -1, year: true, far: true, rank: 3 });
    else if (!/[\p{L}\p{N}]/u.test(name)) {
      const next = /next|right|forward/.test(cls), back = /prev|left|back/.test(cls);
      if (next !== back) out.push({ ...about, by: next ? 1 : -1, year: /year|super|double/.test(cls), rank: 4 });
      else if (cy < top + 4) mute.push({ ...about, cx, cy });
    }
  }
  // Double arrows turn a year where there are single ones too, and a month where there are not.
  for (const one of out) if (one.far && !out.some((other) => !other.year && other.by === one.by)) one.year = false;
  // Two unnamed pictures beside the heading: which is which shows when one is pressed.
  if (!out.some(({ year }) => !year) && mute.length >= 2) {
    mute.sort((a, b) => a.cx - b.cx);
    const [first, last] = calendar.rtl ? [mute.at(-1), mute[0]] : [mute[0], mute.at(-1)];
    if (Math.abs(first.cy - last.cy) < 12) out.push({ ...first, by: -1, year: false, rank: 5 }, { ...last, by: 1, year: false, rank: 5 });
  }
  return out.sort((a, b) => a.rank - b.rank);
}
/** A month or year select of the calendar that can be set to the wanted one. */
function selectStep(calendar, months, want, langs, dropped) {
  const shown = months.find(Boolean);
  for (const kind of ["both", "y", "m"])
    for (const [i, item] of calendar.items.entries()) {
      if (!item.options || item.off || dropped.has(`select ${i}`)) continue;
      const read = item.options.map(({ text }) => {
        const [both] = readMonths(text, langs);
        if (both) return { kind: "both", is: monthIndex(both) };
        if (/^\d{4}$/.test(plain(text))) return { kind: "y", is: +plain(text) };
        const m = monthWord(bare(text).replace(/\.$/, ""), langs) ?? (/^\d{1,2}[月월]?$/.test(plain(text)) && item.options.length <= 12 ? parseInt(plain(text)) : undefined);
        return m >= 1 && m <= 12 ? { kind: "m", is: m } : null;
      });
      if (!read.length || !read.every((one) => one?.kind === kind)) continue;
      const wanted = kind === "both" ? monthIndex(want) : want[kind];
      if (read[item.chosen]?.is === wanted || (shown && (kind === "y" ? shown.y === want.y : kind === "m" && shown.y !== want.y))) continue;
      const at = read.findIndex((one, n) => one.is === wanted && !item.options[n].off);
      if (at >= 0) return { id: item.id, option: at, key: `select ${i}` };
    }
  return undefined;
}

// ---------- In the page ----------
/** Runs in the field's frame (isolated world), sent as source text: it can use nothing from outside itself. */
export function calendarInPage(ref, op, args) {
  const state = (globalThis.__roveDates ??= { shown: new WeakSet(), ours: new WeakSet(), els: [], seen: new Map(), homes: new Map() });
  const refs = globalThis.__roveRefs, AIM = "date:aim";
  let field = refs?.get(ref);
  if (field && !field.isConnected) { // Drawn anew by the page: the same id is the same field.
    const home = state.homes.get(ref), again = home?.id ? home.root.getElementById?.(home.id) : null;
    if (again) refs.set(ref, (field = again));
  }
  if (!field?.isConnected) throw new Error("The page replaced this field. Take a fresh snapshot.");
  const up = (node) => { const parent = node.parentNode; return parent?.nodeType === 11 ? parent.host : parent?.nodeType === 1 ? parent : null; };
  const holds = (outer, node) => { for (let n = node; n; n = up(n)) if (n === outer) return true; return false; };
  const nearest = (node, selector) => { for (let n = node; n; n = up(n)) if (n.matches(selector)) return n; return null; };
  const clean = (text) => (text ?? "").replace(/\s+/g, " ").trim();
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    return r.width > 1 && r.height > 1 && r.right + scrollX > 0 && r.bottom + scrollY > 0 && el.checkVisibility({ visibilityProperty: true, opacityProperty: true });
  };
  const box = (el) => { const r = el.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }; };
  /** Every element and text in document order, shadow roots included. visit returns false to pass over what is inside. */
  const walk = (node, visit) => {
    for (const child of node.childNodes) {
      if (child.nodeType !== 1 && child.nodeType !== 3) continue;
      if (visit(child) === false || child.nodeType === 3) continue;
      if (child.shadowRoot) walk(child.shadowRoot, visit);
      walk(child, visit);
    }
  };
  const fieldText = () => clean("value" in field && field.localName !== "button" ? field.value : field.innerText || field.getAttribute("aria-label"));
  const restore = () => { for (const [el, was] of state.seen) globalThis.__roveSeen?.set(el, was); state.seen.clear(); refs.delete(AIM); };
  const DAY = /^\s*(\d{1,2})\s*(?:\.|日|일|st|nd|rd|th)?\s*$/;

  /** Runs of days 1 to 28..31 that show: days of the months before and after, and week numbers, are not part of them. */
  const findGrids = () => {
    const tokens = [];
    walk(document.body ?? document.documentElement, (node) => {
      if (node.nodeType === 1) return !/^(script|style|select|template|noscript)$/.test(node.localName);
      const day = DAY.exec(node.data);
      if (day && node.parentElement && !node.parentElement.closest("th,[role=rowheader],[role=columnheader]") && visible(node.parentElement)) tokens.push({ el: node.parentElement, node, day: Number(day[1]) });
    });
    const grids = [];
    for (let i = 0; i < tokens.length; i++) {
      if (tokens[i].day !== 1) continue;
      const cells = [];
      let end = i;
      for (let j = i, skipped = 0; j < tokens.length && cells.length < 31; j++) {
        if (tokens[j].day !== cells.length + 1) { if (++skipped > 1) break; continue; }
        if (tokens[j + 1]?.day === tokens[j].day) continue; // A week number just before the day it looks like.
        skipped = 0;
        cells.push({ ...tokens[j], before: tokens[j - 1]?.el, after: tokens[j + 1]?.el });
        end = j;
      }
      if (cells.length < 28) continue;
      let around = cells[0].el;
      while (around && !(holds(around, cells[14].el) && holds(around, cells.at(-1).el))) around = up(around);
      if (!around) continue;
      // Months a slider keeps outside of its frame have a box but cannot be seen.
      const cut = [cells[0].el, cells[27].el].every((el) => {
        const r = el.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2;
        for (let n = up(el); n && n !== document.body; n = up(n)) {
          const css = getComputedStyle(n), b = n.getBoundingClientRect();
          if ((/hidden|clip/.test(css.overflowX) && (x < b.left || x > b.right)) || (/hidden|clip/.test(css.overflowY) && (y < b.top || y > b.bottom))) return true;
        }
        return false;
      });
      i = end;
      if (!cut) grids.push({ cells, around });
    }
    for (const { cells, around } of grids)
      for (const cell of cells) {
        cell.top = cell.el;
        for (let n = up(cell.top); n && n !== around && !(cell.before && holds(n, cell.before)) && !(cell.after && holds(n, cell.after)); n = up(n)) cell.top = n;
      }
    return grids;
  };
  /** Whether something in it beside the days names a year. */
  const headed = (root, grids) => {
    let found = false;
    walk(root, (node) => {
      if (found || (node.nodeType === 1 && grids.some(({ cells }) => cells.some(({ top }) => top === node)))) return false;
      if (node.nodeType === 3 ? /\d{4}/.test(node.data) && !!node.parentElement && !/^(script|style)$/.test(node.parentElement.localName) : /^(input|select)$/.test(node.localName) && /\d{4}/.test(node.localName === "select" ? node.selectedOptions[0]?.text : node.value)) found = true;
      return true;
    });
    return found;
  };
  const LAYER = "[role=dialog],dialog,[popover],[aria-modal=true]";
  /** The calendar that belongs to the field now: one that came up, one Rove opened before, or one the page ties to it. */
  const findCalendar = () => {
    const all = findGrids();
    if (!all.length) return null;
    const outside = (n) => n && n !== document.body && n !== document.documentElement && !holds(n, field);
    const linked = (field.getAttribute("aria-controls") || field.getAttribute("aria-owns") || "").split(/\s+/).map((id) => id && field.getRootNode().getElementById?.(id)).filter(Boolean);
    const about = ({ around }) => {
      if (linked.some((el) => holds(el, around))) return 3;
      if (!state.shown.has(around)) return 2;
      for (let n = around; n; n = up(n)) if (state.ours.has(n)) return 1;
      for (let n = around; outside(n); n = up(n)) if (n.matches(LAYER) || /absolute|fixed/.test(getComputedStyle(n).position)) return 0;
      return -1;
    };
    const ranked = all.map((grid) => ({ ...grid, rank: about(grid) })).filter(({ rank }) => rank >= 0);
    if (!ranked.length) return null;
    const best = Math.max(...ranked.map(({ rank }) => rank)), mine = ranked.filter(({ rank }) => rank === best);
    let root = mine[0].around;
    if (!outside(root)) return null;
    // All of what came up, not more: nothing that was there before, and never the field's own surroundings.
    for (let n = up(root); outside(n) && !state.shown.has(n); n = up(n)) root = n;
    for (let n = root, i = 0; i < 5 && outside(n); n = up(n), i++) if (mine.every(({ around }) => holds(n, around)) && headed(n, mine)) { root = n; break; }
    for (let n = root; outside(n); n = up(n)) if (n.matches(LAYER) && best < 2) { root = n; break; }
    if (best > 0) state.ours.add(root);
    return { root, rank: best, grids: mine.filter(({ around }) => holds(root, around)) };
  };

  if (op === "begin") {
    restore();
    state.homes.set(ref, { root: field.getRootNode(), id: field.id });
    state.shown = new WeakSet();
    walk(document, (node) => { if (node.nodeType === 1 && visible(node)) state.shown.add(node); });
    const open = findCalendar(); // A popup that is open already: the press may close it.
    const text = (id) => clean(field.getRootNode().getElementById?.(id)?.textContent);
    const ids = (key) => (field.getAttribute(key) || "").split(/\s+/).filter(Boolean).map(text).join(" ");
    const near = field.parentElement && field.parentElement.querySelectorAll("input,select,textarea").length === 1 ? clean(field.parentElement.innerText) : "";
    return {
      text: fieldText(), open: !!open,
      hints: [field.placeholder, ...["aria-placeholder", "data-placeholder", "data-date-format", "data-format", "data-dateformat", "title", "aria-description", "aria-label"].map((key) => field.getAttribute(key)), ids("aria-describedby"), ids("aria-labelledby"), ...[...(field.labels ?? [])].map((label) => clean(label.innerText)), near].map((hint) => clean(hint).slice(0, 200)).filter(Boolean),
      pattern: field.getAttribute("pattern") || "",
      words: clean([field.name, field.id, field.innerText].join(" ")).slice(0, 200),
      popup: field.getAttribute("aria-haspopup") || "",
      inDialog: !!nearest(field, "[role=dialog],[role=alertdialog],dialog"),
      lang: nearest(field, "[lang]")?.lang || navigator.language,
    };
  }
  if (op === "field") return fieldText();
  if (op === "end") { restore(); state.els = []; return true; }
  if (op === "aim") {
    const el = state.els[args.id];
    if (!el?.isConnected || (args.day && Number(DAY.exec(el.textContent)?.[1]) !== args.day)) return false;
    const link = nearest(el, "a[href]");
    if (link && !/^\s*javascript:/i.test(link.getAttribute("href")) && link.href.split("#")[0] !== location.href.split("#")[0]) throw new Error("The calendar's days or arrows are links to other pages. Use browser_click for them.");
    // What a snapshot said this element was does not matter here: it was read just now.
    restore();
    const was = globalThis.__roveSeen?.get(el);
    if (was) { state.seen.set(el, was); globalThis.__roveSeen.delete(el); }
    refs.set(AIM, el);
    return true;
  }
  if (op === "select") {
    const el = state.els[args.id];
    if (!el?.isConnected) return false;
    el.focus();
    el.selectedIndex = args.option;
    for (const type of ["input", "change"]) el.dispatchEvent(new Event(type, { bubbles: true, composed: true }));
    return true;
  }
  // "read"
  const calendar = findCalendar();
  if (!calendar) return null;
  const { root, grids } = calendar;
  state.els = [];
  const keep = (el) => state.els.push(el) - 1;
  // Marks on a day, on what is around it and on what is in it. Classes like "disabled:opacity-50" say nothing.
  const DEAD = /disabled|unavailable|notavailable|blocked|blackout|soldout|notallowed/;
  const dead = (el) => el.disabled === true || el.getAttribute("aria-disabled") === "true" || ["data-disabled", "data-unavailable", "data-blocked"].some((key) => el.hasAttribute(key) && el.getAttribute(key) !== "false") ||
    (el.getAttribute("class") || "").split(/\s+/).some((name) => !/[:[]/.test(name) && !/not?-?(disabled|blocked)|enabled/i.test(name) && DEAD.test(name.toLowerCase().replace(/[-_]/g, "")));
  const chain = (cell) => { const out = []; for (let n = cell.el; n; n = up(n)) { out.push(n); if (n === cell.top) break; } return out; };
  const dayCells = new Map();
  const outGrids = grids.map(({ cells, around }) => ({
    box: box(around),
    cells: cells.map((cell) => {
      const line = chain(cell), css = getComputedStyle(cell.el);
      dayCells.set(cell.top, true);
      let iso = "", label = "";
      for (const el of [...line, ...cell.top.querySelectorAll("[aria-label],[title],time,[data-date],[data-iso]")].slice(0, 12)) {
        for (const { name, value } of el.attributes) if (!iso && /^(data-|datetime|value|date)/.test(name)) iso = /^\d{4}-\d{2}-\d{2}(?!\d)/.exec(value)?.[0] ?? "";
        label ||= clean(el.getAttribute("aria-label") || el.getAttribute("title")).slice(0, 120);
      }
      const off = line.some(dead) || css.pointerEvents === "none" && line.every((el) => getComputedStyle(el).pointerEvents === "none") || css.cursor === "not-allowed" || /\b(not available|unavailable|nicht verfügbar)\b/i.test(label);
      return { id: keep(cell.el), day: cell.day, ...(off ? { off } : {}), ...(iso ? { iso } : {}), ...(label ? { label } : {}) };
    }),
  }));
  const items = [], controls = [], firsts = grids.map(({ cells }) => cells[0].top);
  let after = 0;
  walk(root, (node) => {
    if (node.nodeType === 3) {
      const text = clean(node.data);
      const el = node.parentElement;
      if (!text || text.length > 80 || !el || !visible(el) || (DAY.test(text) && grids.some(({ around }) => holds(around, el)))) return true;
      if (items.length < 200) items.push({ text, after });
      return true;
    }
    if (dayCells.has(node)) { if (firsts.includes(node)) after++; return false; }
    if (/^(script|style|template)$/.test(node.localName) || !(node.checkVisibility())) return false;
    if (node.localName === "select") {
      if (visible(node)) items.push({ text: clean(node.selectedOptions[0]?.text), after, id: keep(node), off: node.disabled, chosen: node.selectedIndex, options: [...node.options].slice(0, 300).map((option) => ({ text: clean(option.text), off: option.disabled })) });
      return false;
    }
    if (node.localName === "input") { if (/^\s*\d{1,4}\s*$/.test(node.value) && visible(node)) items.push({ text: clean(node.value), after }); return false; }
    if (controls.length > 80 || grids.some(({ around }) => holds(node, around))) return true;
    const names = [node.getAttribute("class"), node.id, node.getAttribute("data-testid"), node.getAttribute("data-action")].filter(Boolean).join(" ");
    const pressable = node.matches("button,a,[role=button],[onclick],[tabindex]") || /prev|next/i.test(names) || (getComputedStyle(node).cursor === "pointer" && getComputedStyle(up(node)).cursor !== "pointer");
    if (!pressable || !visible(node)) return true;
    const said = clean(node.getAttribute("aria-label") || node.getAttribute("title") || node.innerText || node.querySelector("svg title,[alt],[aria-label],[title]")?.textContent || node.querySelector("[alt],[aria-label],[title]")?.getAttribute("aria-label") || node.querySelector("[alt]")?.alt).slice(0, 100);
    const inner = [...node.querySelectorAll("[class]")].slice(0, 4).map((el) => el.getAttribute("class")).join(" ");
    controls.push({ id: keep(node), name: said, cls: `${names} ${inner}`.trim().slice(0, 160), ...box(node), off: dead(node) || !!nearest(node, "fieldset[disabled]"), sends: node.type === "submit" && !!node.form });
    return true;
  });
  return {
    grids: outGrids, items, controls,
    opened: calendar.rank >= 1, fresh: calendar.rank >= 2,
    modal: !!nearest(root, "[aria-modal=true]") || !!nearest(root, "dialog")?.matches(":modal"),
    busy: !!nearest(root, "[aria-busy=true]") || !!root.querySelector("[aria-busy=true]") || items.some(({ text }) => /^(loading|lädt|chargement|cargando)\b/i.test(text)),
    rtl: getComputedStyle(root).direction === "rtl",
    lang: nearest(root, "[lang]")?.lang || "",
  };
}

// ---------- Filling one field ----------
/** Words that make a button or box a date field. Only for things that are not text fields: those can be pressed safely. */
const DATE_WORDS = /\bdat(e|es|um|a|o)\b|dated|fecha|calend|kalend|\bdays?\b|\btag\b|check[\s-]?(in|out)|arriv|depart|anreise|abreise|hinflug|ruckflug|return|birth|geburt|\bwhen\b|\bwann\b|дата|日期|日付|날짜|(dd|tt|jj|mm|yy)\W(dd|mm|tt)/;
const FINISH = /^(ok|okay|apply|done|set|set date|select|use date|fertig|ubernehmen|anwenden|auswahlen|aplicar|aceptar|listo|appliquer|valider|terminer|applica|fatto|toepassen|klaar|применить|готово|确定|確定|完了|확인)$/;
const PRESSES = 40, PATIENCE = 10_000;
/** The calendar could not be made out; nothing was chosen in it, so a text field can still be typed in. */
class Unread extends Error {}
/** The dates one call has filled in so far: a range picker can undo the first while the second is chosen. */
const earlier = new WeakMap();

/**
 * Sets an ISO date in a field that opens a calendar. Returns null when this is not such a field (it is then
 * filled as any other), {text} when it is to be typed, or {result} for the field. Throws what went wrong.
 * tools: frameContext, evaluate, pointForRef, press, pressKey, whileDrawn and sleep of the browser controller.
 */
export async function fillDate(tabId, args, field, info, tools) {
  const want = isoDate(field.value);
  if (!want || info.toggle || info.editable || info.tag === "select" || info.tag === "textarea") return null;
  const isText = info.tag === "input" && ["text", "tel", "search"].includes(info.type);
  if (info.tag === "input" && !isText && info.type !== "button") return null;
  const { sleep } = tools, { ref } = field, frame = await tools.frameContext(tabId, args.frameId);
  const page = (op, extra = {}) => tools.evaluate(tabId, frame, `(${calendarInPage.toString()})(${JSON.stringify(ref)},${JSON.stringify(op)},${JSON.stringify(extra)})`);
  const about = await page("begin");
  const langs = [about.lang, "en"];
  if (!isText && !/^(dialog|grid|true)$/.test(about.popup) && !DATE_WORDS.test(bare([...about.hints, about.words].join(" ")))) return null;
  const said = `${want.d} ${new Intl.DateTimeFormat("en", { month: "long", timeZone: "UTC" }).format(Date.UTC(2027, (want.m || 1) - 1, 15))} ${want.y}`;
  const form = want.exists ? dateForm(want, about.hints, about.pattern, about.lang) : null;
  const before = earlier.get(args) ?? [];
  earlier.set(args, before);
  const order = form?.order ?? before.map(({ order }) => order).find(Boolean);
  const shows = (text) => {
    const answer = showsDate(text, want, langs, order);
    return answer === "unclear" && localOrder(about.lang) && showsDate(text, want, langs, localOrder(about.lang)) === "yes" ? "yes" : answer;
  };
  const typed = () => {
    if (form?.unclear) throw new Error(`The field takes a date in the form ${JSON.stringify(form.unclear.slice(0, 60))}, which does not say whether the day or the month comes first, so nothing was typed. Find that out on the page, then send the date written that way.`);
    return { text: form?.text ?? field.value };
  };
  if (!want.exists) {
    if (isText && !info.readOnly) return null;
    throw new Error(`${field.value.trim()} is not a day that exists.`);
  }
  const more = args.fields.slice(args.fields.indexOf(field) + 1).some((next) => isoDate(next?.value));

  // Goes by the way a person's click goes: hit-tested, native, and only on what the last reading listed.
  const pressIt = async (id, day) => {
    if (!(await page("aim", { id, day }))) return false;
    await tools.press(tabId, await tools.pointForRef(tabId, args.frameId, "date:aim", true));
    return true;
  };
  const escape = async () => { await tools.pressKey(tabId, "Escape", frame.sessionId); await sleep(80); };
  const until = async (limit, look, pause = 25) => {
    for (const end = Date.now() + limit; ; await sleep(pause)) {
      const found = await look();
      if (found || Date.now() >= end) return found;
    }
  };

  /** Presses the field and waits for its calendar; null when none comes up. */
  const open = async (again = false) => {
    const started = Date.now();
    try {
      await tools.press(tabId, await tools.pointForRef(tabId, args.frameId, ref, true));
    } catch (error) {
      if (!/is covered by|outside the viewport/.test(error.message)) throw error;
      const there = await page("read");
      if (there?.opened && there.modal) return there; // A range picker over the whole page, waiting for the next date.
      if (!there?.opened || again || about.inDialog) { if (isText && !info.readOnly) return null; throw error; }
      await escape();
      return open(true);
    }
    // One that was open before may be on its way out, or about to be used for this field too.
    const found = await until(isText && !info.readOnly ? 500 : 2000, async () => {
      const there = await page("read");
      return there && (there.fresh || Date.now() - started > 300) ? there : null;
    });
    // It was open already, and the press closed it.
    return found || !about.open || again ? found : open(true);
  };

  /** Turns the calendar to the month. Returns the reading that shows it, and which grid it is. */
  const turn = async (calendar) => {
    const end = Date.now() + PATIENCE, dropped = new Set(), idle = new Map();
    const read = (from) => calendarMonths(from, [from.lang, ...langs]);
    const place = (from) => read(from).map((month) => (month ? monthIndex(month) : "?")).join();
    for (let presses = 0; ; ) {
      let months = read(calendar);
      if (!months.some(Boolean)) {
        calendar = await until(1500, async () => { const now = await page("read"); return now && read(now).some(Boolean) ? now : null; });
        if (!calendar) throw new Unread("A calendar opened, but Rove cannot tell which month it shows. Use browser_click in it.");
        months = read(calendar);
      }
      const at = months.findIndex((month) => month && monthIndex(month) === monthIndex(want));
      if (at >= 0) return { calendar, at };
      const shown = months.filter(Boolean).map(monthIndex), goal = monthIndex(want);
      const away = goal < Math.min(...shown) ? goal - Math.min(...shown) : goal > Math.max(...shown) ? goal - Math.max(...shown) : goal - shown[0];
      const names = months.filter(Boolean).map(({ y, m }) => `${y}-${pad(m)}`).join(" and ");
      if (presses >= PRESSES || Date.now() >= end) throw new Error(`The calendar shows ${names} after ${presses} presses, and not the month of ${said}. Gave up; use browser_click in it.`);
      const picked = selectStep(calendar, months, want, [calendar.lang, ...langs], dropped);
      const ways = turners(calendar).filter((way) => way.by === Math.sign(away) && !dropped.has(way.key));
      const way = picked ?? ways.find((one) => !one.off && one.year && Math.abs(away) >= 12) ?? ways.find((one) => !one.off && !one.year);
      if (!way) throw new (ways.some((one) => one.off) ? Error : Unread)(ways.some((one) => one.off) ? `The calendar goes no further than ${names}, so ${said} cannot be chosen.` : `The calendar shows ${names}, and Rove found no button in it that leads to ${said}. Use browser_click in it.`);
      if (!picked && !way.year && Math.abs(away) > PRESSES && !ways.some((one) => one.year)) throw new Unread(`The calendar shows ${names}: ${said} is ${Math.abs(away)} months away, too far to go one by one. Look for a way to choose the year in it.`);
      const was = place(calendar);
      presses++;
      if (picked) await page("select", way);
      else await pressIt(way.id);
      let gone = true;
      const next = await until(Math.max(100, Math.min(2500, end - Date.now())), async () => {
        const now = await page("read");
        gone = !now;
        return now && read(now).some(Boolean) && place(now) !== was ? now : null;
      });
      if (!next) {
        if (gone) throw new Error("The calendar closed while Rove was turning it to the right month.");
        // A press during an animation can get lost. Twice is no accident.
        idle.set(way.key, (idle.get(way.key) ?? 0) + 1);
        if (picked || idle.get(way.key) > 1) dropped.add(way.key);
        calendar = (await page("read")) ?? calendar;
        continue;
      }
      calendar = next;
      const now = read(next).filter(Boolean).map(monthIndex), moved = away > 0 ? Math.max(...now) - Math.max(...shown) : Math.min(...now) - Math.min(...shown);
      if (!picked && (Math.sign(moved) !== Math.sign(away) || (Math.abs(moved) > Math.abs(away) && moved !== away && !now.includes(goal)))) dropped.add(way.key);
    }
  };

  const pick = async (calendar) => {
    let found = await turn(calendar), last = "";
    // The month can stand there before its days do: they count once two readings agree, and a blocked one gets a moment.
    const started = Date.now();
    const cell = await until(2000, async () => {
      const now = await page("read");
      if (!now) return null;
      const at = calendarMonths(now, [now.lang, ...langs]).findIndex((month) => month && monthIndex(month) === monthIndex(want));
      const state = JSON.stringify(now.grids[at]);
      const still = at >= 0 && !now.busy && state === last;
      last = state;
      if (!still) return null;
      found = { calendar: now, at };
      const day = now.grids[at].cells[want.d - 1];
      return day.off && Date.now() - started < 600 ? null : day;
    }, 50);
    if (!cell) throw new Error("The calendar did not come to rest, so nothing was chosen in it. Take a snapshot to see it.");
    if (cell.off) {
      const free = found.calendar.grids[found.at].cells.filter((one) => !one.off).map((one) => one.day);
      const spans = free.reduce((out, day) => { const at = out.at(-1); if (at && at[1] === day - 1) at[1] = day; else out.push([day, day]); return out; }, []);
      throw new Error(`${said} cannot be chosen: the calendar has it blocked. ${free.length ? `Days of that month that can be: ${spans.map(([a, b]) => (a === b ? a : `${a}-${b}`)).join(", ")}.` : "No day of that month can be."}`);
    }
    const own = cellDate(cell, [found.calendar.lang, ...langs]);
    if (own && (monthIndex(own) !== monthIndex(want) || own.d !== want.d)) throw new Error(`The day ${want.d} in that month calls itself ${JSON.stringify(cell.label || cell.iso)}, so it was not pressed.`);
    if (!(await pressIt(cell.id, want.d))) throw new Error("The calendar changed just before the day was pressed, so nothing was chosen. Try again.");
  };
  /** What the field shows once it shows the date, or what it shows in the end. */
  const settled = async (limit) => {
    let text = "", answer = "no";
    await until(limit, async () => { text = await page("field"); return (answer = shows(text)) !== "no"; });
    return { text, answer };
  };

  const fill = async (calendar, close) => {
    await pick(calendar);
    let { text, answer } = await settled(700);
    if (answer === "no") {
      const left = await page("read");
      const finish = left?.opened ? left.controls.filter((one) => FINISH.test(bare(one.name)) && !one.off && !one.sends) : [];
      if (finish.length === 1) await pressIt(finish[0].id);
      ({ text, answer } = await settled(800));
    }
    if (answer === "no") throw new Error(`${said} was chosen in the calendar, but the field shows ${text ? JSON.stringify(text.slice(0, 100)) : "nothing"}. Take a snapshot to see what it still needs.`);
    if (answer === "unclear") throw new Error(`${said} was chosen in the calendar, and the field shows ${JSON.stringify(text.slice(0, 100))}. The page does not say whether the day or the month comes first in that, so check that it means ${said}.`);
    let note = answer === "no year" ? "The field shows no year." : "";
    // One that closes by itself may still be fading out.
    const left = more ? null : await until(300, async () => ((await page("read"))?.opened ? null : { opened: false })) ?? { opened: true };
    if (left?.opened) {
      if (close && !about.inDialog) {
        const others = await Promise.all(before.map((one) => one.read()));
        await escape();
        const kept = (await page("field")) === text;
        if (!kept) { // This one takes Escape as "never mind".
          const back = await open();
          if (!back) throw new Error(`Closing the calendar took ${said} out of the field again. Choose it with browser_click and leave the calendar open.`);
          return fill(back, false);
        }
        for (const [i, one] of before.entries()) if ((await one.read()) !== others[i]) note = "Closing the calendar changed another field.";
      }
      if (await page("read")) note = `${note} The calendar is still open.`.trim();
    }
    return { ref, ok: true, value: text.slice(0, 300), ...(note ? { note } : {}) };
  };

  if (shows(about.text) === "yes") return { result: { ref, ok: true, value: about.text.slice(0, 300) } };
  try {
    return await tools.whileDrawn(tabId, async () => {
      const calendar = await open();
      if (!calendar) {
        if (isText && !info.readOnly) return typed();
        throw new Error(`${info.readOnly ? "Field is read-only, and pressing" : "Pressing"} it opened no calendar that Rove can read. Take a snapshot to see what it did.`);
      }
      let result;
      try {
        result = await fill(calendar, true);
      } catch (error) {
        const left = await page("read").catch(() => null);
        if (left?.opened && !about.inDialog) await escape().catch(() => {});
        if (error instanceof Unread && isText && !info.readOnly && form?.text) return typed();
        throw error;
      }
      // The first date of a range has to be there still.
      for (const one of before) {
        const now = await one.read().catch(() => null);
        if (now !== null && one.result.ok && !one.holds(now)) {
          delete one.result.value;
          Object.assign(one.result, { ok: false, error: `Filling in a later field changed this one: it now shows ${now ? JSON.stringify(now.slice(0, 100)) : "nothing"}.` });
        }
      }
      const seen = readDates(result.value, langs).find((date) => !date.unclear && date.d > 12 && date.d === want.d);
      const numeric = seen && /^\D*(\d{1,2})\s?[-/.]\s?(\d{1,2})\s?[-/.]\s?\d{2,4}/.exec(result.value);
      before.push({ result, order: form?.order ?? (numeric ? (+numeric[1] === want.d ? "dmy" : "mdy") : undefined), read: () => page("field"), holds: (text) => !["no"].includes(shows(text)) });
      return { result };
    });
  } finally {
    await page("end").catch(() => {});
  }
}
