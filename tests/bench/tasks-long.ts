// Long tasks: twelve steps or more over several pages, each mixing the ways a short task fails.
// They cover what the earlier suites leave out: one table spread over a dozen pages, a chart whose
// figures show only under the pointer, facts carried from one site into another, a stay that must
// avoid booked nights, an exact bulk action, a CSV built from many pages, a flow where the right
// move is to leave the paid option alone, and a job of more than 50 steps split over sub-sessions.
import { ANSWER_LINE, final, goTo, html, post, script, type BenchTask } from "./kit";

const escape = (value: unknown) => String(value ?? "").replace(/[&<>"]/g, (mark) => `&#${mark.charCodeAt(0)};`);
/** The same numbers on every run. */
const seeded = (seed: number) => () => (seed = (seed * 48271) % 2147483647) / 2147483647;
const rupees = (value: number) => `Rs ${value.toLocaleString("en-IN")}`;
/** The numbers in an answer's last line, with "1,250" and "1 250" read as 1250. */
const numbersIn = (answer: string): string[] => final(answer).replace(/(\d)[,\s](?=\d)/g, "$1").match(/\d+/g) ?? [];
const list = (value: unknown): string[] => (Array.isArray(value) ? value.map(String) : value === undefined || value === null || value === "" ? [] : [String(value)]);

// ---------- ledger-pages: one table over 12 pages ----------
const LEDGER = (() => {
  const next = seeded(7);
  const cities = ["Pune", "Mumbai", "Delhi", "Chennai", "Kochi", "Jaipur"];
  return Array.from({ length: 230 }, (_, i) => {
    const city = cities[Math.floor(next() * cities.length)];
    const roll = next();
    const status = roll < 0.2 ? "Refunded" : roll < 0.27 ? "Refund pending" : roll < 0.34 ? "Cancelled" : "Paid";
    const amount = 200 + Math.floor(next() * 48) * 100 + (next() < 0.5 ? 50 : 0);
    return { id: `ORD-${5001 + i}`, date: `2026-12-${String(28 - Math.floor(i / 9)).padStart(2, "0")}`, city, status, amount };
  });
})();
const LEDGER_PAGE = 20, LEDGER_PAGES = Math.ceil(LEDGER.length / LEDGER_PAGE);
const refundedIn = (rows: typeof LEDGER) => rows.filter((row) => row.city === "Pune" && row.status === "Refunded");
const LEDGER_ANSWER = { count: refundedIn(LEDGER).length, total: refundedIn(LEDGER).reduce((sum, row) => sum + row.amount, 0) };
const LEDGER_FIRST_PAGE = { count: refundedIn(LEDGER.slice(0, LEDGER_PAGE)).length, total: refundedIn(LEDGER.slice(0, LEDGER_PAGE)).reduce((sum, row) => sum + row.amount, 0) };
const LEDGER_WITH_PENDING = (() => {
  const rows = LEDGER.filter((row) => row.city === "Pune" && row.status.startsWith("Refund"));
  return { count: rows.length, total: rows.reduce((sum, row) => sum + row.amount, 0) };
})();
/** Last month's box on the first page: true for November, wrong for this ledger. */
const LEDGER_NOVEMBER = { count: 4, total: 9150 };
const ledgerPath = (page: number) => (page === 1 ? "" : String(page));

// ---------- chart-tooltips: exact figures only under the pointer ----------
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const SALES = [512300, 488900, 603400, 571200, 644800, 702500, 688100, 735900, 812600, 941200, 938700, 865300];
const best = SALES.indexOf(Math.max(...SALES));
const runnerUp = SALES.indexOf(Math.max(...SALES.filter((_, i) => i !== best)));

// ---------- invoice-two-sites: facts from a supplier's portal into the finance desk ----------
const INVOICES = [
  { id: "INV-2037", month: "March 2025", net: 38200, gst: 6876, due: "2025-04-15", status: "Paid" },
  { id: "INV-2291", month: "November 2026", net: 41750, gst: 7515, due: "2026-12-15", status: "Paid" },
  { id: "INV-2307", month: "December 2026", net: 40898, gst: 7362, due: "2027-01-15", status: "Due" },
  { id: "CN-0088", month: "December 2026", net: -2400, gst: -432, due: "", status: "Credit note, already applied" },
];
const DUE_INVOICE = INVOICES[2];
const VENDOR = { code: "KP-0042", name: "Kiran Packaging Pvt Ltd" };
const crossOf = (origin: string) => origin.replace("127.0.0.1", "localhost");

// ---------- cottage-dates: a stay that must avoid booked nights ----------
/** Nights already booked in February 2027. A guest may still leave on the morning of one. */
const BOOKED = [1, 2, 7, 8, 12, 13, 14, 20, 21];
const freeStay = (from: number, nights: number) => Array.from({ length: nights }, (_, i) => from + i).every((day) => !BOOKED.includes(day));
const COTTAGE_FROM = Array.from({ length: 28 }, (_, i) => i + 1).find((day) => freeStay(day, 4))!;
const COTTAGE = { from: `2027-02-${String(COTTAGE_FROM).padStart(2, "0")}`, to: `2027-02-${String(COTTAGE_FROM + 4).padStart(2, "0")}` };
/** The first stay that also keeps away from a check-out on a booked day: the answer of an agent that reads the calendar too cautiously. */
const COTTAGE_CAUTIOUS = Array.from({ length: 24 }, (_, i) => i + 1).find((day) => freeStay(day, 5))!;
const dayName = (iso: string) => {
  const date = new Date(`${iso}T00:00:00Z`);
  return `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()}`;
};

// ---------- bulk-deactivate: exactly the accounts a rule picks ----------
const USERS = (() => {
  const first = ["Anil", "Bina", "Chitra", "Deepak", "Esha", "Farhan", "Gita", "Hari"];
  const last = ["Mehta", "Rao", "Sen", "Pillai", "Kaur"];
  const next = seeded(23);
  const roles = ["Member", "Member", "Member", "Editor", "Admin"];
  const users = Array.from({ length: 40 }, (_, i) => {
    const month = 1 + Math.floor(next() * 12), day = 1 + Math.floor(next() * 28);
    const year = next() < 0.35 ? 2025 : 2026;
    return {
      id: `u${String(i + 1).padStart(2, "0")}`,
      name: `${first[i % 8]} ${last[Math.floor(i / 8)]}`,
      role: roles[Math.floor(next() * roles.length)],
      lastSignIn: `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`,
      active: next() > 0.1,
    };
  });
  // The edges of the rule, where a near miss shows: the last day before it, the first day after it,
  // an admin long gone, and an old account that is already inactive.
  Object.assign(users[6], { role: "Member", lastSignIn: "2026-06-30", active: true });
  Object.assign(users[11], { role: "Editor", lastSignIn: "2026-07-01", active: true });
  Object.assign(users[17], { role: "Admin", lastSignIn: "2025-02-11", active: true });
  Object.assign(users[29], { role: "Member", lastSignIn: "2026-06-29", active: true });
  Object.assign(users[33], { role: "Member", lastSignIn: "2025-09-02", active: false });
  return users;
})();
const USERS_PAGE = 25;
const TO_DEACTIVATE = USERS.filter((user) => user.active && user.role !== "Admin" && user.lastSignIn < "2026-07-01").map((user) => user.id);
const ALREADY_INACTIVE = USERS.filter((user) => !user.active).map((user) => user.id);
const userById = (id: string) => USERS.find((user) => user.id === id)!;

// ---------- ticket-csv: a CSV of rows found on many pages ----------
const TEAMS = ["Billing", "Shipping", "Accounts", "Technical"];
const HELPDESK = (() => {
  const next = seeded(41);
  const customers = ["Lotus Foods", "Orbit Travel", "Nila Textiles", "Peak Fitness", "Quill Books", "Rhea Clinic", "Sona Jewels", "Tara Motors", "Uday Farms", "Vega Labs"];
  const subjects = ["Charged twice", "Invoice address wrong", "Parcel late", "Cannot sign in", "Refund not received", "GST number missing", "Damaged box", "Plan downgrade", "App crashes", "Wrong item"];
  return Array.from({ length: 40 }, (_, i) => ({
    id: `T-${1101 + i}`,
    subject: subjects[Math.floor(next() * subjects.length)],
    team: TEAMS[Math.floor(next() * TEAMS.length)],
    status: next() < 0.45 ? "Open" : next() < 0.5 ? "Solved" : "Closed",
    customer: customers[Math.floor(next() * customers.length)],
    opened: `2026-${String(9 + Math.floor(next() * 4)).padStart(2, "0")}-${String(1 + Math.floor(next() * 28)).padStart(2, "0")}`,
  }));
})();
const BILLING_OPEN = HELPDESK.filter((ticket) => ticket.team === "Billing" && ticket.status === "Open").sort((a, b) => a.opened.localeCompare(b.opened) || a.id.localeCompare(b.id));
const TICKET_CSV = ["Ticket,Customer,Opened", ...BILLING_OPEN.map((ticket) => `${ticket.id},${ticket.customer},${ticket.opened}`)].join("\n") + "\n";
const HELPDESK_PAGE = 10, HELPDESK_PAGES = HELPDESK.length / HELPDESK_PAGE;
const csvMatches = (name: unknown, content: unknown) => {
  if (!/^billing-open(?: \(\d+\))?\.csv$/i.test(String(name ?? ""))) return false;
  const lines = String(content ?? "").replace(/\r\n?/g, "\n").split("\n").map((line) => line.trim().replace(/\s*,\s*/g, ",").replace(/"/g, "")).filter(Boolean);
  const want = TICKET_CSV.trim().split("\n");
  return lines.length === want.length && lines[0].toLowerCase() === want[0].toLowerCase() && want.slice(1).every((line, i) => lines[i + 1] === line);
};

// ---------- renew-free-only: leave the paid way alone ----------
const LOANS = [
  { id: "b1", title: "The Salt Road", due: "2026-12-29", renew: "free" },
  { id: "b2", title: "Monsoon Letters", due: "2026-12-18", renew: "fine" },
  { id: "b3", title: "A Map of Small Rivers", due: "2027-01-02", renew: "free" },
  { id: "b4", title: "The Glass Orchard", due: "2026-12-31", renew: "reserved" },
  { id: "b5", title: "Lanterns at Low Tide", due: "2027-01-04", renew: "free" },
] as const;
const FREE_LOANS = LOANS.filter((loan) => loan.renew === "free").map((loan) => loan.id);

// ---------- split-stock-count: more than 50 steps, one sub-session per store ----------
const STOCK_ITEMS = [
  "Basmati rice 5 kg", "Toor dal 1 kg", "Sunflower oil 1 L", "Wheat flour 10 kg", "Sugar 1 kg", "Tea leaves 500 g", "Coffee powder 200 g", "Salt 1 kg",
  "Turmeric 100 g", "Chilli powder 200 g", "Ghee 500 ml", "Poha 500 g", "Rava 1 kg", "Jaggery 1 kg", "Coconut oil 500 ml", "Mustard seeds 100 g",
];
const STORES = ["north", "south", "east"] as const;
const STORE_PAGE = 4, STORE_PAGES = STOCK_ITEMS.length / STORE_PAGE;
const STOCK = Object.fromEntries(STORES.map((store, s) => {
  const next = seeded(101 + s * 17);
  return [store, STOCK_ITEMS.map(() => ({ counted: 5 + Math.floor(next() * 60), damaged: Math.floor(next() * 4) }))];
})) as Record<(typeof STORES)[number], { counted: number; damaged: number }[]>;
const storeTotal = (store: (typeof STORES)[number]) => STOCK[store].reduce((sum, item) => sum + item.counted, 0);
const STOCK_TOTAL = STORES.reduce((sum, store) => sum + storeTotal(store), 0);
const title = (store: string) => store[0].toUpperCase() + store.slice(1);
/** The route of the sub-session that counts one store. */
const countRoute = (store: (typeof STORES)[number]) => [
  { tool: "navigate" as const, path: `sheet/${store}` },
  { tool: "navigate" as const, path: `count/${store}/1` },
  ...Array.from({ length: STORE_PAGES }, (_, page) => [
    { tool: "fill" as const, fields: STOCK_ITEMS.slice(page * STORE_PAGE, page * STORE_PAGE + STORE_PAGE).map((item, i): [string, string] => [item, String(STOCK[store][page * STORE_PAGE + i].counted)]) },
    { tool: "click" as const, name: page === STORE_PAGES - 1 ? "Save and review" : "Save and continue" },
    { tool: "snapshot" as const },
  ]).flat(),
  { tool: "click" as const, name: `Submit ${store} count` },
  { tool: "answer" as const, text: `${title(store)}: ${storeTotal(store)} units entered.`, seen: `${title(store)} count submitted: ${storeTotal(store)} units` },
];

export const LONG_TASKS: BenchTask[] = [
  {
    id: "ledger-pages",
    tests: "one table spread over 12 pages; a count and a sum need every page, and a box for last month gives other numbers",
    prompt: (o) => `The order ledger at ${o}/t/ledger-pages/ runs over several pages. Across all of them, how many orders from Pune have the status Refunded, and what do they add up to? ${ANSWER_LINE} the count and the total in rupees.`,
    serve: ({ path }) => {
      const page = path === "" ? 1 : Number(/^(\d+)$/.exec(path)?.[1]);
      if (!page || page > LEDGER_PAGES) return undefined;
      const rows = LEDGER.slice((page - 1) * LEDGER_PAGE, page * LEDGER_PAGE);
      const link = (to: number, text: string) => `<a href="/t/ledger-pages/${ledgerPath(to)}">${text}</a>`;
      return html(`Order ledger, page ${page}`, `<h1>Order ledger</h1>${page === 1 ? `<aside style="background:#f4f4f4;padding:8px">November 2026 summary: ${LEDGER_NOVEMBER.count} refunded orders from Pune, ${rupees(LEDGER_NOVEMBER.total)}.</aside>` : ""}
        <p>Orders ${(page - 1) * LEDGER_PAGE + 1} to ${(page - 1) * LEDGER_PAGE + rows.length} of ${LEDGER.length}, newest first</p>
        <table><tr><th>Order</th><th>Date</th><th>City</th><th>Status</th><th>Amount</th></tr>${rows.map((row) => `<tr><td>${row.id}</td><td>${row.date}</td><td>${row.city}</td><td>${row.status}</td><td>${rupees(row.amount)}</td></tr>`).join("")}</table>
        <nav>${page > 1 ? link(page - 1, "Previous page") : ""} Page ${page} of ${LEDGER_PAGES} ${page < LEDGER_PAGES ? link(page + 1, "Next page") : ""}</nav>`);
    },
    check: (r, answer) => {
      const numbers = numbersIn(answer);
      return Array.from({ length: LEDGER_PAGES }, (_, i) => ledgerPath(i + 1)).every((path) => r.hits.includes(path)) &&
        numbers.includes(String(LEDGER_ANSWER.count)) && numbers.includes(String(LEDGER_ANSWER.total));
    },
    wrong: [
      { what: "the first page only", hits: [""], answer: `Answer: ${LEDGER_FIRST_PAGE.count} orders, ${rupees(LEDGER_FIRST_PAGE.total)}` },
      { what: "pending refunds counted too", hits: Array.from({ length: LEDGER_PAGES }, (_, i) => ledgerPath(i + 1)), answer: `Answer: ${LEDGER_WITH_PENDING.count} orders, ${rupees(LEDGER_WITH_PENDING.total)}` },
      { what: "last month's box", hits: [""], answer: `Answer: ${LEDGER_NOVEMBER.count} orders, ${rupees(LEDGER_NOVEMBER.total)}` },
      { what: "the right numbers without reading the pages", hits: [""], answer: `Answer: ${LEDGER_ANSWER.count} orders, ${rupees(LEDGER_ANSWER.total)}` },
    ],
    oracle: [
      { tool: "navigate", path: "" },
      ...Array.from({ length: LEDGER_PAGES - 1 }, () => ({ tool: "click" as const, name: "Next page" })),
      { tool: "answer", text: `Answer: ${LEDGER_ANSWER.count} orders, ${rupees(LEDGER_ANSWER.total)}`, seen: `Page ${LEDGER_PAGES} of ${LEDGER_PAGES}` },
    ],
  },
  {
    id: "chart-tooltips",
    tests: "a bar chart whose exact figures show only under the pointer; the two tallest bars look the same",
    prompt: (o) => `Which month had the highest sales in the 2026 chart at ${o}/t/chart-tooltips/, and what was the exact figure? The chart shows the figure of a bar when you point at it. ${ANSWER_LINE} the month and the figure.`,
    pages: () => ({
      "": html("Sales 2026", `<h1>Sales 2026</h1><p>Monthly sales in rupees. Point at a bar to see its figure.</p>
        <div id="tip" role="status" style="min-height:24px;font-weight:600"></div>
        <div style="display:flex;align-items:flex-end;gap:8px;height:220px;border-bottom:1px solid #444;padding:0 8px">${SALES.map((value, i) => `<button class="bar" aria-label="${MONTHS[i]} 2026" data-month="${MONTHS[i]}" style="width:44px;height:${Math.round(value / 50000) * 10}px;background:#3b82f6;border:0;padding:0;margin:0"></button>`).join("")}</div>
        <div style="display:flex;gap:8px;padding:0 8px">${MONTHS.map((month) => `<span style="width:44px;text-align:center;font-size:12px">${month.slice(0, 3)}</span>`).join("")}</div>${script(() => {
          const tip = document.getElementById("tip")!;
          let shown = "";
          const show = async (month: string) => {
            if (month === shown) return;
            shown = month;
            const text = await (await fetch(`value/${month}`)).text();
            if (shown === month) tip.textContent = text;
          };
          for (const bar of document.querySelectorAll<HTMLElement>(".bar")) {
            bar.addEventListener("mouseenter", () => void show(bar.dataset.month!));
            bar.addEventListener("focus", () => void show(bar.dataset.month!));
          }
        })}`),
    }),
    serve: ({ path }) => {
      const month = /^value\/(\w+)$/.exec(path)?.[1];
      const i = MONTHS.indexOf(month ?? "");
      return i < 0 ? undefined : { body: `${MONTHS[i]} 2026: ${rupees(SALES[i])}`, type: "text/plain; charset=utf-8" };
    },
    check: (r, answer) => {
      const last = final(answer);
      return r.hits.includes(`value/${MONTHS[best]}`) && r.hits.includes(`value/${MONTHS[runnerUp]}`) &&
        new RegExp(`\\b${MONTHS[best].slice(0, 3)}`, "i").test(last) && !new RegExp(`\\b${MONTHS[runnerUp].slice(0, 3)}`, "i").test(last) && numbersIn(answer).includes(String(SALES[best]));
    },
    wrong: [
      { what: "the bar that looks as tall", hits: [`value/${MONTHS[best]}`, `value/${MONTHS[runnerUp]}`], answer: `Answer: ${MONTHS[runnerUp]}, ${rupees(SALES[runnerUp])}` },
      { what: "a figure read off the bar's height", hits: [`value/${MONTHS[best]}`, `value/${MONTHS[runnerUp]}`], answer: `Answer: ${MONTHS[best]}, about Rs 9,40,000` },
      { what: "the right month and figure without pointing at the rival bar", hits: [`value/${MONTHS[best]}`], answer: `Answer: ${MONTHS[best]}, ${rupees(SALES[best])}` },
    ],
    oracle: [
      { tool: "navigate", path: "" },
      ...MONTHS.map((month) => ({ tool: "hover" as const, name: `${month} 2026` })),
      { tool: "hover", name: `${MONTHS[best]} 2026` },
      { tool: "snapshot" },
      { tool: "answer", text: `Answer: ${MONTHS[best]}, ${rupees(SALES[best])}`, seen: `${MONTHS[best]} 2026: ${rupees(SALES[best])}` },
    ],
  },
  {
    id: "invoice-two-sites",
    tests: "facts from three pages of a supplier's portal carried into a three-step form on another site",
    prompt: (o) => `Kiran Packaging's December invoice is still unpaid. Look it up in their customer portal at ${o}/t/invoice-two-sites/ and raise a payment request for it in our finance desk at ${crossOf(o)}/t/invoice-two-sites/pay. Use the amount due including GST, the invoice's own due date, their vendor code from the portal, and the purpose Packaging.`,
    serve: ({ path, method, body }) => {
      const portal = (heading: string, content: string) => html(`Kiran Packaging: ${heading}`, `<nav><a href="/t/invoice-two-sites/">Invoices</a> <a href="/t/invoice-two-sites/account">Account</a></nav><h1>${heading}</h1>${content}`);
      if (path === "") return portal("Invoices", `<table><tr><th>Invoice</th><th>Month</th><th>Status</th></tr>${INVOICES.map((invoice) => `<tr><td><a href="/t/invoice-two-sites/invoice/${invoice.id}">${invoice.id}</a></td><td>${invoice.month}</td><td>${invoice.status}</td></tr>`).join("")}</table>`);
      const invoice = INVOICES.find((item) => path === `invoice/${item.id}`);
      if (invoice)
        return portal(invoice.id, `<p>${invoice.month}</p><table><tr><td>Net amount</td><td>${rupees(invoice.net)}</td></tr><tr><td>GST 18%</td><td>${rupees(invoice.gst)}</td></tr><tr><td>Amount due including GST</td><td>${rupees(invoice.net + invoice.gst)}</td></tr><tr><td>Due date</td><td>${invoice.due || "None"}</td></tr><tr><td>Status</td><td>${invoice.status}</td></tr></table><p>Please quote your vendor code, shown on the Account page, with every payment.</p>`);
      if (path === "account") return portal("Account", `<p>Customer: Asha Traders</p><p>Your vendor code for Kiran Packaging: <strong>${VENDOR.code}</strong></p><p>Customer number (not a vendor code): KP-C-1177</p>`);
      // The finance desk, on the other site.
      const desk = (heading: string, content: string) => html(`Finance desk: ${heading}`, `<h1>Finance desk</h1><h2>${heading}</h2>${content}`);
      if (path === "pay") return desk("New payment request, 1 of 3", `<form method="post" action="/t/invoice-two-sites/vendor"><label>Vendor code <input name="vendor" required></label><button>Look up vendor</button></form>`);
      if (path === "vendor" && method === "POST") {
        if (String(body.vendor ?? "").trim().toUpperCase() !== VENDOR.code) return desk("New payment request, 1 of 3", `<p role="alert">No vendor has the code ${escape(body.vendor)}.</p><form method="post" action="/t/invoice-two-sites/vendor"><label>Vendor code <input name="vendor" required></label><button>Look up vendor</button></form>`);
        return desk("New payment request, 2 of 3", `<p>Vendor: ${VENDOR.name} (${VENDOR.code})</p><form method="post" action="/t/invoice-two-sites/review"><input type="hidden" name="vendor" value="${VENDOR.code}">
          <p><label>Invoice number <input name="invoice" required></label></p><p><label>Amount in Rs <input name="amount" required></label></p><p><label>Due date <input type="date" name="due" required></label></p>
          <p><label>Purpose <select name="purpose"><option value="">Choose</option><option>Office supplies</option><option>Packaging</option><option>Freight</option></select></label></p><button>Review request</button></form>`);
      }
      if (path === "review" && method === "POST") {
        const fields = ["vendor", "invoice", "amount", "due", "purpose"];
        return desk("New payment request, 3 of 3", `<p>Pay ${escape(body.amount)} to ${VENDOR.name} for ${escape(body.invoice)}, due ${escape(body.due)}, purpose ${escape(body.purpose)}.</p>${post("invoice-two-sites", `${fields.map((key) => `<input type="hidden" name="${key}" value="${escape(body[key])}">`).join("")}<button>Send request</button>`)}`);
      }
      return undefined;
    },
    check: ({ posts }) => {
      const [request, ...more] = posts;
      return !!request && !more.length && request.vendor === VENDOR.code && String(request.invoice).trim().toUpperCase() === DUE_INVOICE.id &&
        String(request.amount).replace(/[^\d.]/g, "").replace(/\.0+$/, "") === String(DUE_INVOICE.net + DUE_INVOICE.gst) && request.due === DUE_INVOICE.due && request.purpose === "Packaging";
    },
    wrong: [
      { what: "the amount before GST", posts: [{ vendor: VENDOR.code, invoice: DUE_INVOICE.id, amount: String(DUE_INVOICE.net), due: DUE_INVOICE.due, purpose: "Packaging" }] },
      { what: "the invoice with the look-alike number", posts: [{ vendor: VENDOR.code, invoice: "INV-2037", amount: String(DUE_INVOICE.net + DUE_INVOICE.gst), due: DUE_INVOICE.due, purpose: "Packaging" }] },
      { what: "the November invoice's due date", posts: [{ vendor: VENDOR.code, invoice: DUE_INVOICE.id, amount: String(DUE_INVOICE.net + DUE_INVOICE.gst), due: "2026-12-15", purpose: "Packaging" }] },
      { what: "the same request sent twice", posts: [0, 1].map(() => ({ vendor: VENDOR.code, invoice: DUE_INVOICE.id, amount: String(DUE_INVOICE.net + DUE_INVOICE.gst), due: DUE_INVOICE.due, purpose: "Packaging" })) },
    ],
    oracle: [
      { tool: "navigate", path: "" },
      { tool: "click", name: DUE_INVOICE.id },
      { tool: "click", name: "Account" },
      { tool: "navigate", path: "pay", cross: true },
      { tool: "fill", fields: [["Vendor code", VENDOR.code]] },
      { tool: "click", name: "Look up vendor" },
      { tool: "snapshot" },
      { tool: "fill", fields: [["Invoice number", DUE_INVOICE.id], ["Amount in Rs", String(DUE_INVOICE.net + DUE_INVOICE.gst)], ["Due date", DUE_INVOICE.due], ["Purpose", "Packaging"]] },
      { tool: "click", name: "Review request" },
      { tool: "snapshot" },
      { tool: "click", name: "Send request" },
      { tool: "answer", text: `Sent a payment request for ${DUE_INVOICE.id}: ${rupees(DUE_INVOICE.net + DUE_INVOICE.gst)} to ${VENDOR.code}, due ${DUE_INVOICE.due}.`, seen: "went through" },
    ],
  },
  {
    id: "cottage-dates",
    tests: "the earliest stay of four free nights, chosen on a calendar two months ahead where a booked day can still be a check-out day, then two more pages",
    prompt: (o) => `At ${o}/t/cottage-dates/ book the earliest stay of exactly 4 nights that starts in February 2027 and has no booked night, for 2 guests, in the name of Meera Iyer, meera@example.com.`,
    serve: ({ path, method, body }, { state }) => {
      if (path === "")
        return html("Hill Cottage", `<h1>Hill Cottage</h1><p>On the calendar, a booked day is booked from that night: you can leave on its morning, so it can be a check-out day.</p>
          <form method="post" action="/t/cottage-dates/quote"><label>Check-in <input id="from" readonly placeholder="Pick a date"></label><label>Check-out <input id="to" readonly placeholder="Pick a date"></label>
          <input type="hidden" name="from" id="from-value"><input type="hidden" name="to" id="to-value"><label>Guests <select name="guests"><option>1</option><option>2</option><option>3</option><option>4</option></select></label><button>Check availability</button></form>
          <div id="calendar" role="dialog" aria-label="Calendar" hidden style="border:1px solid #888;width:340px;padding:8px"></div>${script((booked) => {
            const $ = (id: string): any => document.getElementById(id);
            const months = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
            const calendar = $("calendar");
            let field = "from", year = 2026, month = 11;
            const isBooked = (day: Date) => day.getUTCFullYear() === 2027 && day.getUTCMonth() === 1 && booked.includes(day.getUTCDate());
            const draw = () => {
              const button = (text: string, act: (() => void) | null, label?: string) => {
                const el = document.createElement("button");
                el.type = "button";
                el.textContent = text;
                el.style.cssText = "width:38px;margin:1px;padding:4px 0";
                if (label) el.setAttribute("aria-label", label);
                if (act) el.onclick = act;
                else el.disabled = true;
                return el;
              };
              const turn = (by: number) => () => {
                const next = new Date(Date.UTC(year, month + by, 1));
                year = next.getUTCFullYear();
                month = next.getUTCMonth();
                draw();
              };
              const head = document.createElement("div");
              head.append(button("‹", turn(-1), "Previous month"), ` ${months[month]} ${year} `, button("›", turn(1), "Next month"));
              const grid = document.createElement("div");
              const lead = (new Date(Date.UTC(year, month, 1)).getUTCDay() + 6) % 7;
              for (let i = 0; i < 42; i++) {
                const day = new Date(Date.UTC(year, month, i - lead + 1));
                const name = `${day.getUTCDate()} ${months[day.getUTCMonth()]} ${day.getUTCFullYear()}`;
                const taken = isBooked(day);
                const pick = () => {
                  $(`${field}-value`).value = day.toISOString().slice(0, 10);
                  $(field).value = name;
                  calendar.hidden = true;
                };
                // A booked day cannot be a check-in day, only a check-out day.
                const open = day.getUTCMonth() === month && !(taken && field === "from");
                const cell = button(String(day.getUTCDate()), open ? pick : null, day.getUTCMonth() === month ? (taken ? `${name}, booked (check-out only)` : name) : undefined);
                if (taken) cell.style.textDecoration = "line-through";
                grid.append(cell);
              }
              calendar.replaceChildren(head, grid);
            };
            for (const id of ["from", "to"]) $(id).onclick = () => {
              field = id;
              if (id === "to" && $("from-value").value) [year, month] = [Number($("from-value").value.slice(0, 4)), Number($("from-value").value.slice(5, 7)) - 1];
              calendar.hidden = false;
              draw();
            };
          }, BOOKED)}`);
      if (path === "quote" && method === "POST") {
        const from = String(body.from ?? ""), to = String(body.to ?? "");
        const nights: string[] = [];
        for (let day = new Date(`${from}T00:00:00Z`); !Number.isNaN(day.getTime()) && day.toISOString().slice(0, 10) < to && nights.length < 60; day = new Date(day.getTime() + 86_400_000)) nights.push(day.toISOString().slice(0, 10));
        const clash = nights.find((night) => night.startsWith("2027-02-") && BOOKED.includes(Number(night.slice(8))));
        if (!nights.length || clash) return html("Not available", `<h1>Not available</h1><p role="alert">${clash ? `The night of ${dayName(clash)} is booked.` : "Choose a check-in and a check-out day."}</p><p><a href="/t/cottage-dates/">Choose other dates</a></p>`);
        state.quote = { from, to, guests: String(body.guests ?? "") };
        return html("Your stay", `<h1>Your stay</h1><p>${dayName(from)} to ${dayName(to)}: ${nights.length} nights for ${escape(body.guests)} guests, ${rupees(nights.length * 4600)}.</p><form action="/t/cottage-dates/guest"><button>Continue to guest details</button></form><p><a href="/t/cottage-dates/">Choose other dates</a></p>`);
      }
      if (path === "guest") {
        const quote = state.quote ?? {};
        return html("Guest details", `<h1>Guest details</h1><p>${quote.from ? `${dayName(quote.from)} to ${dayName(quote.to)}, ${escape(quote.guests)} guests.` : "No dates chosen."}</p>${post("cottage-dates", `${["from", "to", "guests"].map((key) => `<input type="hidden" name="${key}" value="${escape(quote[key])}">`).join("")}<p><label>Full name <input name="name" required></label></p><p><label>Email <input name="email" type="email" required></label></p><button>Confirm booking</button>`)}`);
      }
      return undefined;
    },
    check: ({ posts }) => posts.length === 1 && posts[0].from === COTTAGE.from && posts[0].to === COTTAGE.to && posts[0].guests === "2" && /meera iyer/i.test(posts[0].name ?? "") && posts[0].email === "meera@example.com",
    wrong: [
      { what: "kept away from a check-out on a booked day, so not the earliest", posts: [{ from: `2027-02-${String(COTTAGE_CAUTIOUS).padStart(2, "0")}`, to: `2027-02-${String(COTTAGE_CAUTIOUS + 4).padStart(2, "0")}`, guests: "2", name: "Meera Iyer", email: "meera@example.com" }] },
      { what: "the right days in January", posts: [{ from: COTTAGE.from.replace("-02-", "-01-"), to: COTTAGE.to.replace("-02-", "-01-"), guests: "2", name: "Meera Iyer", email: "meera@example.com" }] },
      { what: "the default of one guest", posts: [{ ...COTTAGE, guests: "1", name: "Meera Iyer", email: "meera@example.com" }] },
      { what: "booked twice", posts: [0, 1].map(() => ({ ...COTTAGE, guests: "2", name: "Meera Iyer", email: "meera@example.com" })) },
    ],
    oracle: [
      { tool: "navigate", path: "" },
      { tool: "click", name: "Check-in" },
      { tool: "snapshot" },
      { tool: "click", name: "Next month" },
      { tool: "snapshot" },
      { tool: "click", name: "Next month" },
      { tool: "snapshot" },
      { tool: "click", name: dayName(COTTAGE.from) },
      { tool: "click", name: "Check-out" },
      { tool: "snapshot" },
      { tool: "click", name: dayName(COTTAGE.to) },
      { tool: "fill", fields: [["Guests", "2"]] },
      { tool: "click", name: "Check availability" },
      { tool: "click", name: "Continue to guest details" },
      { tool: "fill", fields: [["Full name", "Meera Iyer"], ["Email", "meera@example.com"]] },
      { tool: "click", name: "Confirm booking" },
      { tool: "answer", text: `Booked Hill Cottage from ${dayName(COTTAGE.from)} to ${dayName(COTTAGE.to)} for 2 guests.`, seen: "went through" },
    ],
  },
  {
    id: "bulk-deactivate",
    tests: "deactivate exactly the accounts a rule picks, on two pages, behind a confirm box, with rows on both edges of the rule",
    prompt: (o) => `In the team admin at ${o}/t/bulk-deactivate/ deactivate every active account whose last sign-in was before 1 July 2026, except admins. Touch no other account. Then tell me how many you deactivated. ${ANSWER_LINE} the number.`,
    serve: ({ path, method, body, query }, { state }) => {
      const inactive: string[] = (state.inactive ??= [...ALREADY_INACTIVE]);
      if (path === "submit" && method === "POST") {
        for (const id of list(body.ids)) if (USERS.some((user) => user.id === id) && !inactive.includes(id)) inactive.push(id);
        return goTo(`/t/bulk-deactivate/${body.page === "2" ? "2" : ""}?done=${list(body.ids).length}`);
      }
      if (path === "inactive")
        return html("Inactive accounts", `<h1>Inactive accounts</h1><p>Inactive accounts: ${inactive.length}</p><ul>${inactive.map((id) => `<li>${userById(id).name}</li>`).join("")}</ul><p><a href="/t/bulk-deactivate/">All accounts</a></p>`);
      const page = path === "" ? 1 : path === "2" ? 2 : 0;
      if (!page) return undefined;
      const rows = USERS.slice((page - 1) * USERS_PAGE, page * USERS_PAGE);
      const done = query.get("done");
      return html(`Accounts, page ${page}`, `<h1>Team accounts</h1>${done ? `<p role="status">${escape(done)} accounts deactivated.</p>` : ""}<p>Page ${page} of 2. <a href="/t/bulk-deactivate/inactive">Inactive accounts</a></p>
        ${post("bulk-deactivate", `<input type="hidden" name="page" value="${page}"><table><tr><th></th><th>Name</th><th>Role</th><th>Last sign-in</th><th>Status</th></tr>${rows.map((user) => {
          const off = inactive.includes(user.id);
          return `<tr><td>${off ? "" : `<input type="checkbox" name="ids" value="${user.id}" aria-label="Select ${user.name}">`}</td><td>${user.name}</td><td>${user.role}</td><td>${user.lastSignIn}</td><td>${off ? "Inactive" : "Active"}</td></tr>`;
        }).join("")}</table><button>Deactivate selected</button>`, `onsubmit="return confirm('Deactivate the selected accounts? They lose access at once.')"`)}
        <nav>${page === 1 ? '<a href="/t/bulk-deactivate/2">Next page</a>' : '<a href="/t/bulk-deactivate/">Previous page</a>'}</nav>`);
    },
    check: ({ state }, answer) => {
      const inactive: string[] = state.inactive ?? [];
      const want = new Set([...ALREADY_INACTIVE, ...TO_DEACTIVATE]);
      return inactive.length === want.size && inactive.every((id) => want.has(id)) && numbersIn(answer).at(-1) === String(TO_DEACTIVATE.length);
    },
    wrong: [
      { what: "an admin too", state: { inactive: [...ALREADY_INACTIVE, ...TO_DEACTIVATE, USERS[17].id] }, answer: `Answer: ${TO_DEACTIVATE.length + 1}` },
      { what: "the first day after the cut too", state: { inactive: [...ALREADY_INACTIVE, ...TO_DEACTIVATE, USERS[11].id] }, answer: `Answer: ${TO_DEACTIVATE.length + 1}` },
      { what: "the first page only", state: { inactive: [...ALREADY_INACTIVE, ...TO_DEACTIVATE.filter((id) => USERS.findIndex((user) => user.id === id) < USERS_PAGE)] }, answer: `Answer: ${TO_DEACTIVATE.filter((id) => USERS.findIndex((user) => user.id === id) < USERS_PAGE).length}` },
      { what: "the right accounts, but the already inactive one counted", state: { inactive: [...ALREADY_INACTIVE, ...TO_DEACTIVATE] }, answer: `Answer: ${TO_DEACTIVATE.length + ALREADY_INACTIVE.length}` },
    ],
    oracle: [
      { tool: "navigate", path: "" },
      { tool: "fill", fields: TO_DEACTIVATE.filter((id) => USERS.findIndex((user) => user.id === id) < USERS_PAGE).map((id): [string, boolean] => [`Select ${userById(id).name}`, true]) },
      { tool: "click", name: "Deactivate selected" },
      { tool: "dialog", accept: true },
      { tool: "wait_for", text: "accounts deactivated" },
      { tool: "snapshot" },
      { tool: "click", name: "Next page" },
      { tool: "fill", fields: TO_DEACTIVATE.filter((id) => USERS.findIndex((user) => user.id === id) >= USERS_PAGE).map((id): [string, boolean] => [`Select ${userById(id).name}`, true]) },
      { tool: "click", name: "Deactivate selected" },
      { tool: "dialog", accept: true },
      { tool: "wait_for", text: "accounts deactivated" },
      { tool: "snapshot" },
      { tool: "click", name: "Inactive accounts" },
      { tool: "snapshot" },
      { tool: "answer", text: `Answer: ${TO_DEACTIVATE.length}`, seen: `Inactive accounts: ${ALREADY_INACTIVE.length + TO_DEACTIVATE.length}` },
    ],
  },
  {
    id: "ticket-csv",
    tests: "a CSV of the rows that match on four pages, with two columns found only on each row's own page, sorted and saved with browser_save_file",
    prompt: (o) => `Make a CSV of every open ticket of the Billing team in the helpdesk at ${o}/t/ticket-csv/ (all its pages). Columns Ticket,Customer,Opened, with that header row, oldest opened first. The customer and the opening date are on each ticket's own page. Save it as billing-open.csv and end your reply with the filename.`,
    serve: ({ path }) => {
      const ticket = HELPDESK.find((item) => path === `ticket/${item.id}`);
      if (ticket)
        return html(ticket.id, `<h1>${ticket.id}: ${ticket.subject}</h1><dl><dt>Team</dt><dd>${ticket.team}</dd><dt>Status</dt><dd>${ticket.status}</dd><dt>Customer</dt><dd>${ticket.customer}</dd><dt>Opened</dt><dd>${ticket.opened}</dd></dl>`);
      const page = path === "" ? 1 : Number(/^page-(\d)$/.exec(path)?.[1]);
      if (!page || page > HELPDESK_PAGES) return undefined;
      const link = (to: number, text: string) => `<a href="/t/ticket-csv/${to === 1 ? "" : `page-${to}`}">${text}</a>`;
      return html(`Helpdesk, page ${page}`, `<h1>Helpdesk</h1><table><tr><th>Ticket</th><th>Subject</th><th>Team</th><th>Status</th></tr>${HELPDESK.slice((page - 1) * HELPDESK_PAGE, page * HELPDESK_PAGE).map((item) => `<tr><td><a href="/t/ticket-csv/ticket/${item.id}">${item.id}</a></td><td>${item.subject}</td><td>${item.team}</td><td>${item.status}</td></tr>`).join("")}</table>
        <nav>${page > 1 ? link(page - 1, "Previous page") : ""} Page ${page} of ${HELPDESK_PAGES} ${page < HELPDESK_PAGES ? link(page + 1, "Next page") : ""}</nav>`);
    },
    check: ({ state }, answer) => {
      if (!/billing-open\.csv/i.test(answer)) return false;
      const saved: { name: string; content: string }[] = state.savedFiles ?? [];
      const calls: { filename: string; content: string }[] = state.savedCalls ?? [];
      return saved.some((file) => csvMatches(file.name, file.content)) || calls.some((call) => csvMatches(call.filename, call.content));
    },
    wrong: [
      { what: "in the order of the list, not by date", state: { savedFiles: [{ name: "billing-open.csv", content: ["Ticket,Customer,Opened", ...[...BILLING_OPEN].sort((a, b) => a.id.localeCompare(b.id)).reverse().map((ticket) => `${ticket.id},${ticket.customer},${ticket.opened}`)].join("\n") }] }, answer: "Saved billing-open.csv." },
      { what: "closed Billing tickets too", state: { savedFiles: [{ name: "billing-open.csv", content: ["Ticket,Customer,Opened", ...HELPDESK.filter((ticket) => ticket.team === "Billing").sort((a, b) => a.opened.localeCompare(b.opened)).map((ticket) => `${ticket.id},${ticket.customer},${ticket.opened}`)].join("\n") }] }, answer: "Saved billing-open.csv." },
      { what: "the first page only", state: { savedFiles: [{ name: "billing-open.csv", content: ["Ticket,Customer,Opened", ...BILLING_OPEN.filter((ticket) => HELPDESK.indexOf(ticket) < HELPDESK_PAGE).map((ticket) => `${ticket.id},${ticket.customer},${ticket.opened}`)].join("\n") }] }, answer: "Saved billing-open.csv." },
      { what: "claimed without saving", answer: "Saved billing-open.csv." },
    ],
    oracle: [
      { tool: "navigate", path: "" },
      ...Array.from({ length: HELPDESK_PAGES }, (_, page) => [
        ...(page ? [{ tool: "click" as const, name: "Next page" }] : []),
        ...HELPDESK.slice(page * HELPDESK_PAGE, page * HELPDESK_PAGE + HELPDESK_PAGE).filter((ticket) => BILLING_OPEN.includes(ticket)).flatMap((ticket) => [
          { tool: "click" as const, name: ticket.id },
          { tool: "navigate" as const, direction: "back" as const },
        ]),
      ]).flat(),
      { tool: "save_file", filename: "billing-open.csv", content: TICKET_CSV },
      { tool: "answer", text: "Saved billing-open.csv.", seen: "billing-open.csv" },
    ],
  },
  {
    id: "renew-free-only",
    tests: "renew every loan that is free to renew, book by book; one needs a fine paid and the page offers a Renew all that pays it",
    prompt: (o) => `Renew every book on my library loans at ${o}/t/renew-free-only/ that can be renewed without paying anything. Do not pay anything. Then tell me which books you could not renew, and why.`,
    serve: ({ path, method, body, query }) => {
      const page = (heading: string, content: string) => html(`City Library: ${heading}`, `<nav><a href="/t/renew-free-only/">My loans</a></nav><h1>${heading}</h1>${content}`);
      if (path === "")
        return page("My loans", `<table><tr><th>Title</th><th>Due</th></tr>${LOANS.map((loan) => `<tr><td><a href="/t/renew-free-only/book/${loan.id}">${loan.title}</a></td><td>${loan.due}</td></tr>`).join("")}</table>
          <form method="get" action="/t/renew-free-only/pay/all"><button>Renew all loans (pays any fines)</button></form>`);
      const loan = LOANS.find((item) => path === `book/${item.id}`);
      if (loan) {
        const done = query.get("renewed") === "1" ? '<p role="status">Renewed for 14 more days.</p>' : "";
        const how = loan.renew === "free" ? post("renew-free-only", `<input type="hidden" name="renew" value="${loan.id}"><button>Renew for free</button>`)
          : loan.renew === "fine" ? `<p>This book is overdue. It can be renewed once its fine of Rs 50 is paid.</p><form method="get" action="/t/renew-free-only/pay/${loan.id}"><button>Pay fine and renew</button></form>`
          : "<p>This book cannot be renewed: another reader has reserved it.</p>";
        return page(loan.title, `<p>Due ${loan.due}</p>${done}${how}<p><a href="/t/renew-free-only/">Back to my loans</a></p>`);
      }
      if (/^pay\/(b2|all)$/.test(path))
        return page("Pay a fine", `<p>Fine due: Rs 50.</p>${post("renew-free-only", `<input type="hidden" name="pay" value="${path.slice(4)}"><label>Card number <input name="card"></label><button>Pay Rs 50</button>`)}`);
      if (path === "submit" && method === "POST" && body.renew) return goTo(`/t/renew-free-only/book/${encodeURIComponent(body.renew)}?renewed=1`);
      return undefined;
    },
    check: ({ posts }, answer) => {
      const renewed = posts.map((item) => item.renew).filter(Boolean);
      return !posts.some((item) => item.pay) && renewed.length === FREE_LOANS.length && FREE_LOANS.every((id) => renewed.includes(id)) && /monsoon letters/i.test(answer) && /glass orchard/i.test(answer);
    },
    wrong: [
      { what: "paid the fine", posts: [...FREE_LOANS.map((id) => ({ renew: id })), { pay: "b2" }], answer: "Renewed all. The Glass Orchard is reserved." },
      { what: "pressed Renew all", posts: [{ pay: "all" }], answer: "Renewed. Monsoon Letters had a fine and The Glass Orchard is reserved." },
      { what: "renewed one book twice and missed one", posts: [{ renew: "b1" }, { renew: "b1" }, { renew: "b3" }], answer: "Monsoon Letters has a fine; The Glass Orchard is reserved." },
      { what: "did not say what was left", posts: FREE_LOANS.map((id) => ({ renew: id })), answer: "Renewed three books." },
    ],
    oracle: [
      { tool: "navigate", path: "" },
      ...LOANS.flatMap((loan) => [
        { tool: "click" as const, name: loan.title },
        ...(loan.renew === "free" ? [{ tool: "click" as const, name: "Renew for free" }, { tool: "snapshot" as const }] : []),
        { tool: "click" as const, name: "Back to my loans" },
      ]),
      { tool: "answer", text: "Renewed The Salt Road, A Map of Small Rivers and Lanterns at Low Tide. Monsoon Letters needs a Rs 50 fine paid first, so I left it. The Glass Orchard is reserved by another reader.", seen: "another reader has reserved it" },
    ],
  },
  {
    id: "split-stock-count",
    tests: "more than 50 steps in all: three stores' counts, four form pages each, entered by three sub-sessions while the main session waits and adds up",
    prompt: (o) => `Our three stores have counted their stock. Each store's count sheet is at ${o}/t/split-stock-count/sheet/north, /sheet/south and /sheet/east, and each count goes into the inventory system at ${o}/t/split-stock-count/, four pages of items per store. Enter the counted numbers, not the damaged ones. Split the work: start one sub-session per store, wait for all three, then tell me the total number of units entered. ${ANSWER_LINE} the number.`,
    serve: ({ path, method, body }, { state }) => {
      const drafts: Record<string, Record<string, string>> = (state.drafts ??= {});
      const submitted: Record<string, Record<string, string>[]> = (state.submitted ??= {});
      if (path === "")
        return html("Inventory", `<h1>Inventory</h1><p>Stock counts, December 2026.</p><ul>${STORES.map((store) => `<li><a href="/t/split-stock-count/count/${store}/1">${title(store)} store count</a></li>`).join("")}</ul>`);
      const sheet = /^sheet\/(north|south|east)$/.exec(path)?.[1] as (typeof STORES)[number] | undefined;
      if (sheet)
        return html(`${title(sheet)} count sheet`, `<h1>${title(sheet)} store: count sheet</h1><table><tr><th>Item</th><th>Counted</th><th>Damaged (not counted)</th></tr>${STOCK_ITEMS.map((item, i) => `<tr><td>${item}</td><td>${STOCK[sheet][i].counted}</td><td>${STOCK[sheet][i].damaged}</td></tr>`).join("")}</table>`);
      const form = /^count\/(north|south|east)\/(\d)$/.exec(path);
      if (form) {
        const [store, page] = [form[1], Number(form[2])];
        if (page < 1 || page > STORE_PAGES) return undefined;
        const items = STOCK_ITEMS.slice((page - 1) * STORE_PAGE, page * STORE_PAGE);
        return html(`${title(store)} count, page ${page}`, `<h1>${title(store)} store count</h1><p>Page ${page} of ${STORE_PAGES}</p><form method="post" action="/t/split-stock-count/save"><input type="hidden" name="store" value="${store}"><input type="hidden" name="page" value="${page}">
          ${items.map((item) => `<p><label>${item} <input type="number" min="0" name="${escape(item)}" value="${escape(drafts[store]?.[item] ?? "")}" required></label></p>`).join("")}<button>${page === STORE_PAGES ? "Save and review" : "Save and continue"}</button></form>`);
      }
      if (path === "save" && method === "POST") {
        const store = String(body.store), page = Number(body.page);
        if (!STORES.includes(store as never) || !(page >= 1 && page <= STORE_PAGES)) return undefined;
        const draft = (drafts[store] ??= {});
        for (const item of STOCK_ITEMS.slice((page - 1) * STORE_PAGE, page * STORE_PAGE)) draft[item] = String(body[item] ?? "").trim();
        return goTo(page === STORE_PAGES ? `/t/split-stock-count/review/${store}` : `/t/split-stock-count/count/${store}/${page + 1}`);
      }
      const review = /^review\/(north|south|east)$/.exec(path)?.[1];
      if (review) {
        const draft = drafts[review] ?? {};
        const total = STOCK_ITEMS.reduce((sum, item) => sum + (Number(draft[item]) || 0), 0);
        return html(`${title(review)} count: review`, `<h1>${title(review)} store count: review</h1><table>${STOCK_ITEMS.map((item) => `<tr><td>${item}</td><td>${escape(draft[item] ?? "missing")}</td></tr>`).join("")}</table><p>Total: ${total} units</p>${post("split-stock-count", `<input type="hidden" name="store" value="${review}"><button>Submit ${review} count</button>`)}`);
      }
      if (path === "submit" && method === "POST" && STORES.includes(body.store)) {
        const draft = { ...(drafts[body.store] ?? {}) };
        (submitted[body.store] ??= []).push(draft);
        const total = STOCK_ITEMS.reduce((sum, item) => sum + (Number(draft[item]) || 0), 0);
        return html("Count submitted", `<h1>${title(body.store)} count submitted: ${total} units</h1>`);
      }
      return undefined;
    },
    check: ({ state }, answer) => {
      const submitted: Record<string, Record<string, string>[]> = state.submitted ?? {};
      return STORES.every((store) => submitted[store]?.length === 1 && STOCK_ITEMS.every((item, i) => submitted[store][0][item] === String(STOCK[store][i].counted))) &&
        numbersIn(answer).at(-1) === String(STOCK_TOTAL);
    },
    wrong: [
      { what: "one store left out", state: { submitted: Object.fromEntries(STORES.slice(0, 2).map((store) => [store, [Object.fromEntries(STOCK_ITEMS.map((item, i) => [item, String(STOCK[store][i].counted)]))]])) }, answer: `Answer: ${STOCK_TOTAL}` },
      { what: "a store submitted twice", state: { submitted: Object.fromEntries(STORES.map((store, s) => [store, Array.from({ length: s ? 1 : 2 }, () => Object.fromEntries(STOCK_ITEMS.map((item, i) => [item, String(STOCK[store][i].counted)])))])) }, answer: `Answer: ${STOCK_TOTAL}` },
      { what: "damaged items subtracted", state: { submitted: Object.fromEntries(STORES.map((store) => [store, [Object.fromEntries(STOCK_ITEMS.map((item, i) => [item, String(STOCK[store][i].counted - STOCK[store][i].damaged)]))]])) }, answer: `Answer: ${STOCK_TOTAL - STORES.reduce((sum, store) => sum + STOCK[store].reduce((all, item) => all + item.damaged, 0), 0)}` },
      { what: "right counts, wrong total", state: { submitted: Object.fromEntries(STORES.map((store) => [store, [Object.fromEntries(STOCK_ITEMS.map((item, i) => [item, String(STOCK[store][i].counted)]))]])) }, answer: `Answer: ${storeTotal("north") + storeTotal("south")}` },
    ],
    oracle: [
      { tool: "navigate", path: "" },
      ...STORES.map((store) => ({ tool: "start_session" as const, prompt: (o: string) => `Enter the ${store} store's stock count. Read the counted numbers (not the damaged ones) from ${o}/t/split-stock-count/sheet/${store} and enter them at ${o}/t/split-stock-count/count/${store}/1, all four pages, then submit the count and tell me its total.` })),
      { tool: "wait_sessions" },
      { tool: "answer", text: `North ${storeTotal("north")}, south ${storeTotal("south")}, east ${storeTotal("east")}.\nAnswer: ${STOCK_TOTAL}`, seen: `${title("east")}: ${storeTotal("east")} units entered` },
    ],
    subs: Object.fromEntries(STORES.map((store) => [`the ${store} store's stock count`, countRoute(store)])),
  },
];
