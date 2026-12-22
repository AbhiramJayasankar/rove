/**
 * Pages built the way common kinds of site build theirs: the same nesting, attributes, icon buttons,
 * doubled links, scroll boxes and pop-ups, with invented names. They are scored, not just sized.
 * data-want is what a person would call a control they can see; data-state what they can see about it.
 * The readers never look at either.
 */
export type Sample = { name: string; html: string; /** Run in the page after a first read: something opens. */ then?: string };

const times = (n: number, f: (i: number) => string) => Array.from({ length: n }, (_, i) => f(i)).join("");
const each = <T,>(list: T[], f: (item: T, i: number) => string) => list.map(f).join("");
const want = (name: string, state = "") => ` data-want="${name}"${state ? ` data-state="${state}"` : ""}`;
const icon = (title = "") => `<svg viewBox="0 0 16 16">${title ? `<title>${title}</title>` : ""}<path d="M2 2h12v12H2z"/></svg>`;
const page = (title: string, css: string, body: string) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title><style>body{margin:0;font:14px/1.4 sans-serif}svg{width:16px;height:16px}img{background:#ccd}ul{margin:0;padding-left:18px}.row{display:flex;gap:8px;align-items:center}.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}${css}</style></head><body>${body}</body></html>`;

const NOUNS = ["Kettle", "Lantern", "Backpack", "Notebook", "Thermos", "Umbrella", "Headlamp", "Tripod", "Blanket", "Compass", "Hammock", "Saddle"];
const ADJECTIVES = ["Compact", "Folding", "Classic", "Ultralight", "Insulated", "Waterproof", "Canvas", "Steel"];
const PEOPLE = ["Mira Castell", "Jonas Weil", "Adaeze Obi", "Tomás Rey", "Lin Park", "Sofia Brandt", "Omar Haddad", "Priya Nair"];
const product = (i: number) => `${ADJECTIVES[i % 8]} ${NOUNS[(i * 5) % 12]} ${100 + i * 7}`;
const person = (i: number) => PEOPLE[i % 8];
const topic = (i: number) => ["Moving the archive to cold storage", "Why the importer drops the last row", "Notes from the spring planning week", "A smaller parser for config files", "Rotating keys without downtime", "What we learned from the outage"][i % 6] + (i > 5 ? ` (${i})` : "");

const searchResults: Sample = {
  name: "search results",
  html: page("kettle travel - Findly", ".r{width:620px;margin:0 0 22px 160px}.r h3{margin:2px 0}", `
<a class="sr" href="#results">Skip to main content</a><header class="row" style="padding:16px"><a href="/"${want("Findly")}><img alt="Findly" width="90" height="30"></a>
<form role="search" class="row"><textarea role="combobox" aria-expanded="false" aria-label="Search" name="q" rows="1"${want("Search", "")}>kettle travel</textarea><div tabindex="0" role="button" aria-label="Clear">${icon()}</div><button aria-label="Search by voice">${icon()}</button><button${want("Search the web")} type="submit" data-tooltip="Search the web">${icon()}</button></form><a href="/apps" data-tooltip="Apps"${want("Apps")}>${icon()}</a></header>
<div role="navigation" class="row" style="margin-left:160px">${each(["All", "Images", "Shopping", "News", "Videos", "Maps"], (t, i) => `<a href="/search?tab=${i}"${i ? "" : ` aria-current="page"${want("All", "current")}`}>${t}</a>`)}<div role="button" tabindex="0" aria-expanded="false" aria-haspopup="true"${want("Tools", "")}>Tools</div></div>
<main id="results">${times(5, (i) => `<div class="r"><a href="https://shop${i}.example/${NOUNS[i].toLowerCase()}"${i === 1 ? want("Folding Umbrella 107") : ""}><br><h3>${product(i)}: tested and reviewed</h3><div><img width="18" height="18" alt=""><span>Shop ${i}</span> <cite>https://shop${i}.example › kettles</cite></div></a><div class="row"><div tabindex="0" role="button" aria-label="About this result">${icon()}</div></div><div>We boiled ${40 + i} litres in each of ${9 + i} travel kettles. <em>Travel kettle</em> picks for hotel rooms.</div></div>`)}
<div class="r"><h2>People also ask</h2>${each(["Can you take a kettle on a plane?", "How many watts is a travel kettle?", "Which kettle is quietest?"], (q, i) => `<div jsname="x"><div role="button" tabindex="0" aria-expanded="${i === 1}"${i < 2 ? want(q.slice(0, 20), i ? "expanded" : "") : ""}><span>${q}</span>${icon()}</div>${i === 1 ? "<div>Most use 600 to 1000 watts.</div>" : ""}</div>`)}</div>
${times(9, (i) => `<div class="r"><a href="https://guide${i}.example/"><h3>${topic(i)}</h3><cite>https://guide${i}.example</cite></a><div>${product(i + 9)} compared with ${product(i + 3)}.</div></div>`)}</main>
<nav class="row" style="margin-left:160px">${times(10, (i) => (i ? `<a aria-label="Page ${i + 1}" href="/search?start=${i}0">${i + 1}</a>` : "<span>1</span>"))}<a href="/search?start=10">Next</a></nav>
<footer>${each(["Help", "Send feedback", "Privacy", "Terms"], (t) => `<a href="/${t}">${t}</a> `)}</footer>`),
};

const mail: Sample = {
  name: "mail list",
  html: page("Inbox (4) - Postbox", ".side{width:200px;float:left}.list{margin-left:210px}tr{height:30px}td{padding:2px 6px}", `
<header class="row"><button data-tooltip="Main menu" aria-expanded="true"${want("Main menu", "expanded")}>${icon()}</button><input aria-label="Search mail" placeholder="Search mail"${want("Search mail")}><button data-tooltip="Settings"${want("Settings")}>${icon()}</button><a href="/account" title="Account: Mira"><img alt="" width="32" height="32"></a></header>
<div class="side"><div role="button" tabindex="0"${want("Compose")}>Compose</div>${each(["Inbox", "Starred", "Snoozed", "Sent", "Drafts", "Spam", "Bin"], (t, i) => `<div tabindex="0"><a href="/mail/${t.toLowerCase()}" tabindex="-1"${i ? "" : ` aria-current="page"${want("Inbox", "current")}`}>${t}</a></div>`)}</div>
<div class="list"><div class="row" role="toolbar"><div role="checkbox" aria-checked="mixed" tabindex="0" aria-label="Select"${want("Select", "mixed")}>${icon()}</div>${each(["Archive", "Report spam", "Delete", "Mark as read", "Snooze", "Move to"], (t, i) => `<div role="button" tabindex="0" data-tooltip="${t}"${i < 3 ? want(t) : ""}>${icon()}</div>`)}</div>
<table role="grid">${times(50, (i) => `<tr role="row" tabindex="-1"><td><div role="checkbox" aria-checked="${i === 2}" tabindex="-1" aria-label="Select ${topic(i)}"${i === 2 ? want("Select Notes from the spring", "checked") : ""}>${icon()}</div></td><td><span role="button" aria-pressed="${i === 1}" data-tooltip="Star" tabindex="0"${i === 1 ? want("Star", "pressed") : ""}>${icon()}</span></td><td>${person(i)}</td><td role="gridcell"><div role="link" tabindex="0"${i < 2 ? want(topic(i)) : ""}><span>${topic(i)}</span> - <span>Hi all, a short update on where this stands before the next call, with the two open questions at the end so nobody misses them.</span></div></td><td>${9 + (i % 9)}:4${i % 10}</td></tr>`)}</table></div>`),
};

const docs: Sample = {
  name: "API reference",
  html: page("fetchRows() - Tabula docs", ".side{position:fixed;top:50px;bottom:0;width:240px;overflow:auto}.main{margin-left:260px;width:760px}pre{background:#eee;overflow:auto;padding:8px}", `
<header class="row" style="height:50px"><a href="/"><img alt="Tabula" width="80" height="24"></a><button aria-label="Search docs"${want("Search docs")}>${icon()}<span>Search</span><kbd>Ctrl K</kbd></button><select aria-label="Version"${want("Version")}><option selected>v4</option><option>v3</option></select><a href="https://code.example/tabula"${want("Source code")}>${icon("Source code")}</a><button${want("Dark mode")} title="Dark mode">${icon()}</button></header>
<nav class="side">${times(12, (g) => `<details ${g === 1 ? "open" : ""}><summary${g < 2 ? want(`Chapter ${g + 1}`, g ? "expanded" : "") : ""}>Chapter ${g + 1}</summary><ul>${times(9, (i) => `<li><a href="/docs/${g}/${i}"${g === 1 && i === 3 ? ` aria-current="page"${want("fetchRows()", "current")}` : ""}>${g === 1 && i === 3 ? "fetchRows()" : `method${g}${i}()`}</a></li>`)}</ul></details>`)}</nav>
<main class="main"><h1 id="f">fetchRows() <a href="#f" aria-label="Link to this section">#</a></h1><p>Reads rows in batches. Returns a <a href="/docs/cursor"${want("Cursor")}>Cursor</a>.</p>
<div role="tablist">${each(["JavaScript", "Python", "Go"], (t, i) => `<button role="tab" aria-selected="${i === 1}" tabindex="${i === 1 ? 0 : -1}"${i < 2 ? want(t, i ? "selected" : "") : ""}>${t}</button>`)}</div>
<div role="tabpanel" tabindex="0"><div><pre tabindex="0"><code>rows = table.fetch_rows(limit=100, order="created", descending=True)\nfor row in rows:\n    print(row.id, row.name)</code></pre><button${want("Copy code")}>${icon("Copy code")}</button></div></div>
${times(7, (i) => `<h2 id="s${i}">Option ${i + 1} <a href="#s${i}"><svg><use href="#link"/></svg></a></h2><p>Sets how many rows are kept. See <a href="/docs/opt/${i}">option${i + 1}</a>.</p><pre tabindex="0"><code>table.fetch_rows(option${i + 1}=${i * 10}, timeout=30, retries=2, on_error="skip", as_dict=True)</code></pre>`)}
<p>Was this page helpful? <button aria-pressed="false">${icon("Yes")}</button><button>${icon("No")}</button></p></main>`),
};

const shopList: Sample = {
  name: "shop listing",
  html: page("Camping kitchen - Northpeak", ".f{width:220px;float:left}.g{margin-left:230px;display:grid;grid-template-columns:repeat(4,1fr);gap:12px}.mega{opacity:0;pointer-events:none;position:absolute;top:40px}.card{position:relative}", `
<header class="row"><a href="/"><img alt="Northpeak" width="100" height="30"></a>${each(["Tents", "Kitchen", "Clothing"], (t) => `<div><button aria-expanded="false"${t === "Kitchen" ? want("Kitchen", "") : ""}>${t}</button><div class="mega">${times(12, (i) => `<a href="/${t}/${i}">${t} group ${i}</a> `)}</div></div>`)}<input type="search" placeholder="Search products"${want("Search products")}><a href="/wishlist"${want("Wishlist")}><i title="Wishlist">${icon()}</i></a><a href="/cart" aria-label="Cart, 2 items"${want("Cart, 2 items")}>${icon()}<span>2</span></a></header>
<div class="f"><h2>Filter</h2>${each(["Under 20", "20 to 50", "Over 50", "In stock", "On sale", "4 stars and up"], (t, i) => `<div><label><input type="checkbox" ${i === 3 ? `checked${want("In stock", "checked")}` : ""}> ${t} <span>(${i * 7 + 3})</span></label></div>`)}<label>Sort by <select${want("Sort by")}><option>Best match</option><option>Price</option></select></label></div>
<div class="g">${times(28, (i) => `<div class="card"><a href="/p/${i}"><img alt="" width="180" height="${i < 4 ? 180 : 160}"></a><button title="Add to wishlist"${i === 0 ? want("Add to wishlist") : ""}>${icon()}</button><a href="/p/${i}"${i === 1 || i === 5 ? want(product(i)) : ""}><h3>${product(i)}</h3></a><a href="/p/${i}#reviews" aria-label="4.${i % 9} out of 5 stars, ${i * 31} reviews">★★★★</a><div>$${19 + i}.00</div><button>Add to cart</button></div>`)}</div>`),
};

const productPage: Sample = {
  name: "product page",
  html: page("Compact Kettle 100 - Northpeak", ".l{float:left;width:480px}.m{margin-left:500px;width:520px}.chip{display:inline-block;border:1px solid;padding:6px}", `
<nav class="row"><a href="/">Home</a><a href="/kitchen">Kitchen</a><span aria-current="page">Compact Kettle 100</span></nav>
<div class="l"><button aria-label="Zoom"><img alt="Compact Kettle 100 in red" width="440" height="380"></button><div class="row">${each(["Front", "Side", "Packed"], (t, i) => `<button${i === 1 ? ` aria-current="true"${want("Side", "current")}` : i ? "" : want("Front")}><img alt="${t}" width="60" height="60"></button>`)}</div></div>
<div class="m"><h1>Compact Kettle 100</h1><a href="#reviews"${want("212 reviews")}>4.6 (212 reviews)</a><p>$39.00</p>
<div role="radiogroup" aria-label="Colour">${each(["Red", "Slate", "Sand"], (t, i) => `<div role="radio" aria-checked="${i === 0}" tabindex="${i ? -1 : 0}" class="chip" title="${t}"${i < 2 ? want(t, i ? "" : "checked") : ""}></div>`)}</div>
<div>${each(["0.6 l", "1.0 l", "1.5 l"], (t, i) => `<label class="chip"><input class="sr" type="radio" name="size" ${i === 1 ? `checked${want("1.0 l", "checked")}` : ""} ${i === 2 ? `disabled${want("1.5 l", "disabled")}` : ""}>${t}</label>`)}</div>
<div class="row"><button aria-label="Fewer"${want("Fewer")}>-</button><input type="number" aria-label="Quantity" value="1" min="1" required${want("Quantity", "required")}><button aria-label="More">+</button></div>
<button aria-disabled="true"${want("Add to cart", "disabled")}>Add to cart</button><button aria-pressed="true"${want("Save for later", "pressed")}>${icon("Save for later")}</button>
<div>${each(["Details", "Shipping and returns", "Warranty"], (t, i) => `<h3><button aria-expanded="${i === 0}"${i < 2 ? want(t, i ? "" : "expanded") : ""}>${t}${icon()}</button></h3>${i ? "" : "<div>Boils in three minutes. Double wall. 780 g.</div>"}`)}</div></div>
<section style="clear:both"><h2>Goes well with</h2>${times(8, (i) => `<div style="display:inline-block;width:150px"><a href="/p/x${i}" tabindex="-1" aria-hidden="true"><img alt="" width="120" height="120"></a><a href="/p/x${i}">${product(i + 20)}</a></div>`)}</section>`),
};

const table: Sample = {
  name: "admin table",
  html: page("Invoices - Ledgerly", "table{border-collapse:collapse}td,th{padding:5px 10px;border-bottom:1px solid #ddd}.side{width:180px;float:left}.main{margin-left:190px}", `
<nav class="side">${each(["Overview", "Invoices", "Customers", "Payouts", "Settings"], (t, i) => `<div><a href="/${t}"${i === 1 ? ` aria-current="page"${want("Invoices", "current")}` : ""}>${icon()} ${t}</a></div>`)}</nav>
<div class="main"><div class="row"><input placeholder="Filter by customer"${want("Filter by customer")}><button aria-haspopup="listbox" aria-expanded="false" aria-label="Status"${want("Status", "")}>Any status</button><button disabled${want("Export", "disabled")}>Export</button><a href="/invoices/new"${want("New invoice")}>New invoice</a></div>
<div role="region" aria-label="Invoices table" tabindex="0" style="overflow:auto"><table><thead><tr><th><input type="checkbox" aria-label="Select all"></th>${each(["Number", "Customer", "Due", "Amount", "Status"], (t, i) => `<th aria-sort="${i === 2 ? "ascending" : "none"}"><button${i === 2 ? want("Due") : ""}>${t}${icon()}</button></th>`)}<th></th></tr></thead><tbody>
${times(40, (i) => `<tr><td><input type="checkbox" aria-label="Select INV-${1040 + i}"${i === 1 ? ` checked${want("Select INV-1041", "checked")}` : ""}></td><td><a href="/i/${1040 + i}"${i === 0 ? want("INV-1040") : ""}>INV-${1040 + i}</a></td><td>${person(i)}</td><td>2026-0${1 + (i % 9)}-12</td><td>$${(i * 173) % 900}.50</td><td>${["Paid", "Open", "Overdue"][i % 3]}</td><td><button aria-haspopup="menu" aria-expanded="false"${i < 2 ? want("More actions", "") : ""}>${icon("More actions")}</button></td></tr>`)}</tbody></table></div>
<div class="row"><button disabled title="Previous page">${icon()}</button>${times(5, (i) => `<button${i === 2 ? ' aria-current="true"' : ""}>${i + 1}</button>`)}<button title="Next page">${icon()}</button></div></div>`),
};

const forum: Sample = {
  name: "forum front page",
  html: page("Tinkerers", ".v{display:block;width:10px;height:10px;background:#999}td{padding:1px 4px}", `
<table><tr><td><a href="/"><img alt="" width="18" height="18"></a></td><td><b><a href="/news"${want("Tinkerers")}>Tinkerers</a></b> <a href="/newest"${want("new")}>new</a> | <a href="/ask">ask</a> | <a href="/submit"${want("submit")}>submit</a></td><td><a href="/login?goto=news"${want("login")}>login</a></td></tr></table>
<table>${times(30, (i) => `<tr><td>${i + 1}.</td><td><a href="/vote?id=${i}&how=up"${i < 2 ? want("upvote") : ""}><div class="v" title="upvote"></div></a></td><td><a href="https://blog${i}.example/post"${i === 2 || i === 9 ? want(topic(i)) : ""}>${topic(i)}</a> (<a href="/from?site=blog${i}.example">blog${i}.example</a>)</td></tr><tr><td colspan="2"></td><td>${50 + i} points by <a href="/user?id=u${i}">user${i}</a> <a href="/item?id=${i}">${i + 1} hours ago</a> | <a href="/hide?id=${i}">hide</a> | <a href="/item?id=${i}"${i === 0 ? want("12 comments") : ""}>${12 + i * 3} comments</a></td></tr>`)}</table><a href="/news?p=2">More</a>`),
};

const thread: Sample = {
  name: "discussion thread",
  html: page("Which tripod for wind? : r/fieldnotes", ".c{margin-left:20px;border-left:1px solid #ccc;padding-left:8px}article{cursor:pointer}", `
<header class="row"><a href="/"><img alt="Home" width="30" height="30"></a><input type="search" placeholder="Search"${want("Search")}><button${want("Notifications")}>${icon("Notifications")}</button></header>
<article tabindex="0"><h1>Which tripod for wind?</h1><p>I film birds on a ridge and the footage shakes. Budget is about 200, weight matters less than stiffness, and I would like something that packs into a small bag for the walk up.</p><div class="row"><button aria-pressed="true"${want("Upvote", "pressed")}>${icon("Upvote")}</button><span>318</span><button aria-pressed="false"${want("Downvote")}>${icon("Downvote")}</button><a href="#comments">64 comments</a><button${want("Share")}>${icon()} Share</button><button aria-expanded="false" aria-label="More options"${want("More options", "")}>${icon()}</button></div></article>
<div contenteditable="true" role="textbox" aria-label="Add a comment" style="border:1px solid;min-height:40px"${want("Add a comment")}></div>
<label>Sort <select${want("Sort")}><option>Best</option><option>New</option></select></label>
<div id="comments">${times(24, (i) => `<div class="${i % 3 ? "c" : ""}"><details open role="article"><summary><a href="/u/${i}"${i === 0 ? want("Mira_Castell") : ""}><img alt="" width="20" height="20"></a><a href="/u/${i}">${person(i).replace(" ", "_")}</a> · ${i + 1}h ago</summary><p>${product(i)} has been steady for me in ${10 + i} m/s gusts.</p><div class="row"><button>${icon("Upvote")}</button><span>${90 - i}</span><button>${icon("Downvote")}</button><button${i === 0 ? want("Reply") : ""}>Reply</button><button>Share</button></div></details></div>`)}</div>`),
};

const board: Sample = {
  name: "project board",
  html: page("Sprint 14 - Kanbo", ".b{display:flex;gap:10px}.col{width:250px;background:#f3f3f5;padding:6px}.t{background:#fff;margin:6px 0;padding:6px;cursor:pointer}", `
<header class="row"><button aria-expanded="false" title="Switch product"${want("Switch product", "")}>${icon()}</button>${each(["Your work", "Projects", "Filters"], (t) => `<button aria-haspopup="true" aria-expanded="false">${t}${icon()}</button>`)}<button${want("Create")}>Create</button><input placeholder="Search" aria-label="Search">${each(["Notifications", "Help", "Settings"], (t, i) => `<button${i < 2 ? want(t) : ""}><span role="img" aria-label="${t}">${icon()}</span></button>`)}</header>
<h1>Sprint 14</h1><div class="row"><div role="tablist">${each(["Board", "Backlog", "Timeline"], (t, i) => `<a role="tab" aria-selected="${i === 0}" href="/v/${t}"${i < 2 ? want(t, i ? "" : "selected") : ""}>${t}</a>`)}</div>${times(4, (i) => `<label><input type="checkbox" class="sr"><img alt="Filter by ${person(i)}" width="28" height="28"></label>`)}</div>
<div class="b">${each(["To do", "In progress", "Review", "Done"], (c, k) => `<div class="col"><h2>${c} <span>${6 - k}</span></h2>${times(6 - k, (i) => `<div class="t" role="button" tabindex="0" aria-roledescription="draggable"${k === 0 && i < 2 ? want(topic(i)) : ""}><div>${topic(k * 6 + i)}</div><div class="row"><a href="/browse/KB-${k * 10 + i}"${k === 1 && i === 0 ? want("KB-10") : ""}>KB-${k * 10 + i}</a><img alt="${person(i + k)}" width="24" height="24"><span title="Medium priority">${icon()}</span></div><button${k === 0 && i === 0 ? want("Card actions") : ""} data-tooltip="Card actions">${icon()}</button></div>`)}<button>+ Add card</button></div>`)}</div>`),
};

const article: Sample = {
  name: "long article",
  html: page("Tidal power - Openpedia", ".toc{float:left;width:200px}.body{margin-left:220px;width:820px}sup a{font-size:10px}", `
<a class="sr" href="#content">Jump to content</a><header class="row"><button aria-label="Main menu" aria-expanded="false"${want("Main menu", "")}>${icon()}</button><a href="/"><img alt="Openpedia" width="110" height="30"></a><form><input type="search" name="search" placeholder="Search Openpedia"${want("Search Openpedia")}><input type="submit" value="Search" name="go"${want("Search")}></form><a href="/login"${want("Log in")}>Log in</a></header>
<nav class="toc"><b>Contents</b><ul>${times(14, (i) => `<li><a href="#h${i}"${i === 1 ? want("2 Section") : ""}><span>${i + 1}</span> <span>Section ${i + 1}</span></a></li>`)}</ul></nav>
<div class="body" id="content"><h1>Tidal power</h1><div class="row"><a href="/a" aria-current="page"${want("Article", "current")}>Article</a><a href="/talk"${want("Talk")}>Talk</a><a href="/edit"${want("Edit")}>Edit</a><a href="/history">View history</a><button aria-expanded="false"${want("45 languages", "")}>${icon()} 45 languages</button></div>
${times(14, (i) => `<h2 id="h${i}">Section ${i + 1} <span>[<a href="/edit?s=${i}" title="Edit section: Section ${i + 1}">edit</a>]</span></h2>${times(3, (j) => `<p>The <a href="/wiki/T${i}${j}">turbine ${i}.${j}</a> was built in ${1960 + i} near the <a href="/wiki/E${j}"${!i && !j ? want("estuary") : ""}>estuary</a>, where the range between high and low water passes ${8 + j} metres, enough to turn the wheels for ten hours a day.<sup><a href="#n${i}${j}">[${i * 3 + j + 1}]</a></sup> Later plants copied the <a href="/wiki/G${i}">gate design</a> and its silt traps, though none ran at the planned output for more than a season.</p>`)}`)}
<ol>${times(42, (i) => `<li id="n${i}"><a href="#c${i}">^</a> <a href="https://journal.example/${i}">Report ${i}</a></li>`)}</ol></div>`),
};

const settings: Sample = {
  name: "settings form",
  html: page("Profile settings - Hostel", ".m{width:640px;margin:0 auto}.f{margin:12px 0}[role=switch]{width:36px;height:20px;border:1px solid}", `
<div class="m"><div role="tablist">${each(["Profile", "Security", "Billing"], (t, i) => `<button role="tab" aria-selected="${i === 0}" aria-controls="p${i}"${i ? "" : want("Profile", "selected")}>${t}</button>`)}</div><form id="p0" role="tabpanel" tabindex="0">
<div class="f"><label for="n">Display name <span>*</span></label><br><input id="n" required value="Mira"${want("Display name", "required")}></div>
<div class="f"><label for="e">Email</label><br><input id="e" type="email" aria-required="true" aria-invalid="true" aria-describedby="ee" value="mira@"${want("Email", "required invalid")}><div id="ee">Enter a full address.</div></div>
<div class="f"><label for="w">Website</label><input id="w" type="url" disabled value="https://mira.example"${want("Website", "disabled")}></div>
<div class="f"><label for="b">About you</label><textarea id="b"${want("About you")}>Walks, birds, kettles.</textarea></div>
<div class="f"><span id="tz">Time zone</span><button type="button" role="combobox" aria-labelledby="tz" aria-expanded="false"${want("Time zone", "")}><span>Lisbon (UTC+0)</span>${icon()}</button></div>
<div class="f"><button type="button" role="switch" aria-checked="true" aria-labelledby="s1"${want("Weekly summary", "checked")}></button> <span id="s1">Weekly summary</span></div>
<div class="f"><button type="button" role="switch" aria-checked="false" aria-labelledby="s2"${want("Product news", "")}></button> <span id="s2">Product news</span> <button type="button" aria-describedby="tip"${want("One mail a month at most")}>${icon()}</button><div role="tooltip" id="tip" hidden>One mail a month at most</div></div>
<div class="f"><label>Birthday <input type="date" value="1990-04-02"${want("Birthday")}></label> <label>Photo <input type="file"${want("Photo")}></label></div>
<div class="f"><label for="vol">Reminder volume</label><input id="vol" type="range" value="40"${want("Reminder volume")}></div>
<details><summary${want("Danger zone", "")}>Danger zone</summary><button>Delete account</button><button>Transfer account</button></details>
<input type="submit" value="Save changes" name="commit"${want("Save changes")}><input type="reset" value="Discard"${want("Discard")}></form></div>`),
};

const checkout: Sample = {
  name: "checkout step",
  html: page("Payment - Northpeak", ".l{width:560px;float:left;padding:20px}.r{margin-left:620px}.card{display:block;border:1px solid;padding:10px;margin:6px 0}", `
<ol class="row">${each(["Cart", "Delivery", "Payment", "Review"], (t, i) => `<li${i === 2 ? ' aria-current="step"' : ""}>${i < 2 ? `<a href="/checkout/${t}">${t}</a>` : t}</li>`)}</ol>
<form class="l"><div role="alert"><a href="#zip"${want("Enter a postcode")}>Enter a postcode</a></div>
<fieldset><legend>How would you like to pay?</legend>${each(["Card", "Bank transfer", "Gift card"], (t, i) => `<label class="card"><input type="radio" name="pay" ${i ? "" : "checked"}${i < 2 ? want(t, i ? "" : "checked") : ""}> <b>${t}</b> <span>${["Charged today", "Ships when paid", "Use a code"][i]}</span></label>`)}</fieldset>
<div><label for="holder">Name on card</label> <input id="holder" autocomplete="off" required${want("Name on card", "required")}></div>
<div><label for="zip">Postcode</label> <input id="zip" required aria-invalid="true"${want("Postcode", "required invalid")}></div>
<div><label for="c">Country</label> <select id="c" required${want("Country", "required")}>${each(["Austria", "Belgium", "Denmark", "France", "Germany", "Ireland", "Portugal", "Spain"], (t, i) => `<option value="${t.slice(0, 2).toUpperCase()}" ${i === 6 ? "selected" : ""}>${t}</option>`)}</select></div>
<div><button type="button" aria-expanded="true" aria-controls="promo"${want("Add a promo code", "expanded")}>Add a promo code</button><div id="promo"><input placeholder="Promo code"${want("Promo code")}><button type="button">Apply</button></div></div>
<label><input type="checkbox" required${want("I agree to the terms of sale", "required ")}> I agree to the <a href="/terms">terms of sale</a></label>
<fieldset disabled><button${want("Place order", "disabled")}>Place order</button></fieldset></form>
<aside class="r"><h2>Your order</h2>${times(3, (i) => `<div class="row"><a href="/p/${i}"><img alt="${product(i)}" width="60" height="60"></a><a href="/p/${i}"${i ? "" : want(product(0))}>${product(i)}</a><span>$${20 + i}.00</span><button${i ? "" : want("Remove")}>${icon("Remove")}</button></div>`)}</aside>`),
};

const videos: Sample = {
  name: "video site",
  html: page("Recommended - Reel", ".g{display:grid;grid-template-columns:repeat(4,1fr);gap:14px;margin-left:80px}.s{position:fixed;width:70px}.th{display:block;position:relative}", `
<header class="row"><button aria-label="Guide" aria-pressed="false">${icon()}</button><a href="/" title="Reel home"${want("Reel home")}>${icon()}</a><input placeholder="Search" name="search_query"${want("Search")}><button aria-label="Search">${icon()}</button><button aria-label="Create">${icon()}</button></header>
<nav class="s">${each(["Home", "Shorts", "Subscriptions", "You"], (t, i) => `<a href="/${t}" title="${t}"${i ? "" : ` aria-selected="true"${want("Home", "selected")}`}>${icon()}<div>${t}</div></a>`)}</nav>
<div class="row" style="margin-left:80px" role="tablist">${each(["All", "Music", "Live", "Repair", "Cooking"], (t, i) => `<button role="tab" aria-selected="${i === 0}"${i < 2 ? want(t, i ? "" : "selected") : ""}>${t}</button>`)}</div>
<div class="g">${times(32, (i) => `<div><a class="th" href="/watch?v=a${i}" tabindex="-1" aria-hidden="true"><img alt="" width="260" height="146"></a><div class="row"><a href="/@${person(i).split(" ")[0]}${i}"${i === 0 ? want("Mira Castell") : ""}><img alt="${person(i)}" width="36" height="36"></a><div><h3><a href="/watch?v=a${i}" title="${topic(i)}" aria-label="${topic(i)} by ${person(i)} ${i + 2} minutes"${i < 3 ? want(topic(i)) : ""}>${topic(i)}</a></h3><a href="/@${person(i).split(" ")[0]}${i}">${person(i)}</a><div>${i * 13 + 4}K views</div></div><button aria-label="Action menu"${i === 0 ? want("Action menu") : ""}>${icon()}</button></div></div>`)}</div>`),
};

const flights: Sample = {
  name: "travel search, airport list open",
  html: page("Flights - Wayfare", ".f{padding:20px}.pop{position:absolute;top:120px;left:20px;width:320px;background:#fff;border:1px solid}", `
<header class="row"><a href="/">Wayfare</a>${each(["Travel", "Explore", "Hotels"], (t) => `<a href="/${t}">${t}</a>`)}</header>
<div class="f"><div class="row"><div role="combobox" tabindex="0" aria-expanded="false" aria-haspopup="listbox" aria-label="Ticket type"${want("Ticket type", "")}><span>Round trip</span></div><button aria-label="1 passenger" aria-haspopup="dialog">1</button></div>
<div class="row"><div role="combobox" aria-expanded="true" aria-owns="ports"><input aria-label="Where from?" aria-autocomplete="list" aria-activedescendant="o1" value="Lis"${want("Where from?", "expanded")}></div><button aria-label="Swap"${want("Swap")}>${icon()}</button><input aria-label="Where to?" placeholder="Where to?"${want("Where to?")}><input placeholder="Departure" aria-label="Departure"><input placeholder="Return" aria-label="Return"></div><button${want("Search")}>Search</button></div>
<main style="padding:20px"><h2>Popular trips</h2>${times(70, (i) => `<div style="display:inline-block;width:150px"><a href="/to/${i}"><img alt="" width="120" height="70"></a><a href="/to/${i}">${["Porto", "Oslo", "Naples", "Graz", "Cork"][i % 5]} ${i}</a></div>`)}</main>
<div class="pop"><ul role="listbox" id="ports" tabindex="-1">${each(["Lisbon, Portugal", "Lisbon Humberto Delgado (LIS)", "Lisburn, Northern Ireland", "Liseleje, Denmark"], (t, i) => `<li role="option" id="o${i}" aria-selected="${i === 1}"${want(t.slice(0, 12), i === 1 ? "selected active" : "")}><div>${icon()}</div><div>${t}</div></li>`)}</ul></div>`),
};

const calendar: Sample = {
  name: "calendar month",
  html: page("November - Daybook", "table{width:100%;table-layout:fixed}td{height:90px;vertical-align:top;border:1px solid #ddd}.e{display:block;background:#def;cursor:pointer}", `
<header class="row"><button aria-label="Today, Thursday 12 November">Today</button><button${want("Previous month")} title="Previous month">${icon()}</button><button title="Next month"${want("Next month")}>${icon()}</button><h1>November</h1><button aria-haspopup="menu" aria-expanded="false"${want("Month", "")}>Month</button></header>
<table role="grid" tabindex="0" aria-label="November">${times(5, (w) => `<tr role="row">${times(7, (d) => { const day = w * 7 + d + 1; return `<td role="gridcell"><button aria-label="${day} November"${day === 12 ? ` aria-current="date"${want("12 November", "current")}` : day === 14 ? ` aria-selected="true"${want("14 November", "selected")}` : ""}>${day}</button>${day % 3 ? "" : `<div class="e" role="button" tabindex="0"${day < 7 ? want(`${topic(day)}`) : ""}><span class="sr">${day} November, </span>${topic(day)}<div>${9 + (day % 8)}:30</div></div>`}</td>`; })}</tr>`)}</table>`),
};

const components: Sample = {
  name: "web component app",
  html: page("Devices - Hearthline", "x-app,x-bar,x-tile{display:block}", `<x-app></x-app><script>
const css = "<style>:host{display:block}.tile{border:1px solid #ccc;padding:8px;margin:6px;border-radius:8px;box-shadow:0 1px 2px rgba(0,0,0,.2)}button{font:inherit;padding:4px}</style>";
const icon = (t) => '<svg viewBox="0 0 16 16">' + (t ? "<title>" + t + "</title>" : "") + '<path d="M2 2h12v12H2z"/></svg>';
const define = (tag, html, focus) => customElements.define(tag, class extends HTMLElement { connectedCallback() { if (this.shadowRoot) return; this.attachShadow({ mode: "open" }).innerHTML = css + html(this); if (focus) this.tabIndex = 0; } });
define("x-button", (el) => "<button data-want='" + el.getAttribute("label") + "'>" + (el.hasAttribute("icon") ? icon(el.getAttribute("label")) : el.getAttribute("label")) + "</button>", true);
define("x-toggle", (el) => "<div role=switch tabindex=0 aria-checked=" + el.hasAttribute("on") + " aria-labelledby=l data-want='" + el.getAttribute("label") + "' data-state=" + (el.hasAttribute("on") ? "checked" : "") + ">" + icon() + "</div><span id=l>" + el.getAttribute("label") + "</span>");
define("x-tile", (el) => "<div class=tile><h3>" + el.getAttribute("name") + "</h3><p>Running for " + el.getAttribute("name").length + " hours</p><x-toggle label='" + el.getAttribute("name") + " power' " + (el.hasAttribute("on") ? "on" : "") + "></x-toggle><x-button icon label='" + el.getAttribute("name") + " settings'></x-button></div>");
define("x-app", () => "<x-bar></x-bar>" + ["Porch light", "Hall heater", "Kettle", "Fan", "Garage door"].map((n, i) => "<x-tile name='" + n + "' " + (i % 2 ? "on" : "") + "></x-tile>").join(""));
define("x-bar", () => "<nav><a href='/home' aria-current=page data-want=Overview data-state=current>Overview</a> <a href='/logs' data-want=Logbook>Logbook</a> <x-button label='Add device'></x-button></nav>");
</script>`),
};

const chat: Sample = {
  name: "chat app, dialog open",
  html: page("#field-notes - Huddle", ".s{width:220px;float:left}.m{margin-left:230px}.d{position:fixed;inset:120px 300px auto;background:#fff;border:1px solid;padding:16px}.back{position:fixed;inset:0;background:rgba(0,0,0,.3)}", `
<div class="s"><button aria-haspopup="menu" aria-expanded="false">Fieldwork Ltd</button><div role="tree">${times(26, (i) => `<div role="treeitem" tabindex="-1" aria-selected="${i === 2}"><span>#</span><span>${["general", "random", "field-notes", "kit", "travel"][i % 5]}${i > 4 ? `-${i}` : ""}</span></div>`)}</div></div>
<div class="m"><h1>#field-notes</h1>${times(22, (i) => `<div role="listitem" tabindex="0"><button aria-label="Profile of ${person(i)}"><img alt="" width="36" height="36"></button><button>${person(i)}</button> <a href="/archive/${i}">${9 + (i % 8)}:0${i % 10}</a><div>${topic(i)}, and the ${product(i)} is back from repair.</div><div>${each(["Add reaction", "Reply in thread", "Save"], (t) => `<button data-tooltip-content="${t}">${icon()}</button>`)}</div></div>`)}
<div contenteditable="true" role="textbox" aria-label="Message #field-notes">Draft: see you</div></div><div class="back"></div>
<div role="dialog" aria-modal="true" aria-labelledby="dt" class="d"><h2 id="dt">Invite people</h2><button${want("Close")}>${icon("Close")}</button><div><label for="to">To:</label><input id="to" required placeholder="name@example.com"${want("To:", "required")}></div><label><input type="checkbox" checked${want("Send a copy to me", "checked")}> Send a copy to me</label><button${want("Copy invite link")}>Copy invite link</button><button disabled${want("Send", "disabled")}>Send</button></div>`),
};

const menu: Sample = {
  name: "document editor, menu opened",
  html: page("Plan - Quill", ".tb button{width:26px;height:26px}.menu{position:absolute;top:60px;left:120px;width:220px;background:#fff;border:1px solid;list-style:none;padding:4px}", `
<header class="row">${each(["File", "Edit", "View", "Insert", "Format"], (t, i) => `<button role="menuitem" aria-haspopup="true" aria-expanded="false" id="m${i}"${i === 2 ? want("View", "expanded") : ""}>${t}</button>`)}<button${want("Share")}>Share</button></header>
<div class="tb row" role="toolbar">${each(["Undo", "Redo", "Print", "Bold", "Italic", "Underline", "Text colour", "Link", "Image", "Align left", "Align centre", "Numbered list"], (t, i) => `<div role="button" tabindex="${i ? -1 : 0}" data-tooltip="${t}" aria-pressed="${t === "Bold"}"${t === "Bold" ? want("Bold", "pressed") : t === "Undo" ? want("Undo") : ""}>${icon()}</div>`)}</div>
<div style="float:left;width:240px">${times(60, (i) => `<div><a href="#o${i}">Outline ${i + 1}: ${topic(i)}</a></div>`)}</div>
<div contenteditable="true" aria-label="Document" style="margin-left:260px"${want("Document")}>${times(9, (i) => `<p>${topic(i)}. ${product(i)} for the trip, one each.</p>`)}</div>
<ul class="menu" role="menu" id="view" hidden>${each(["Print layout", "Show ruler", "Full screen"], (t, i) => `<li role="menuitemcheckbox" aria-checked="${i < 2}" tabindex="-1"${want(t, i < 2 ? "checked" : "")}>${icon()}<span>${t}</span></li>`)}<li role="menuitem"><a href="/print" tabindex="-1"${want("Print preview")}>Print preview</a></li><li role="menuitem" aria-disabled="true" tabindex="-1"${want("Compare versions", "disabled")}>Compare versions</li></ul>`),
  then: `document.getElementById("view").hidden=false;document.getElementById("m2").setAttribute("aria-expanded","true")`,
};

const news: Sample = {
  name: "news front page, cookie notice",
  html: page("The Harbour Post", ".g{display:grid;grid-template-columns:repeat(4,1fr);gap:12px}.ck{position:fixed;bottom:0;left:0;right:0;background:#fff;border-top:2px solid;padding:12px}", `
<header><nav>${each(["News", "Sport", "Business", "Culture", "Weather", "Travel", "Opinion", "Podcasts"], (t, i) => `<a href="/${t}"${i ? "" : want("News")}>${t}</a> `)}</nav><button${want("Search")}>${icon("Search")}</button><a href="/subscribe"${want("Subscribe")}>Subscribe</a></header>
<div class="g">${times(36, (i) => `<div><a href="/story/${i}"><img alt="Photo ${i}" width="240" height="${i ? 120 : 160}"></a><a href="/story/${i}"${i < 3 ? want(topic(i)) : ""}><h3>${topic(i)}</h3></a><p>${person(i)} reports from the quay on what changes this week.</p><a href="/section/${i % 5}">${["News", "Sport", "Business", "Culture", "Travel"][i % 5]}</a></div>`)}</div>
<footer>${times(30, (i) => `<a href="/f/${i}">Footer ${i}</a> `)}</footer>
<div class="ck" role="dialog" aria-label="Cookies" tabindex="-1"><p>We use cookies to remember your settings.</p><button${want("Accept all")}>Accept all</button><button${want("Reject all")}>Reject all</button><a href="/cookies">Manage</a></div>`),
};

const suggest: Sample = {
  name: "plain suggestion list opened",
  html: page("Recipes - Panful", ".sug{position:absolute;top:60px;left:20px;width:300px;background:#fff;border:1px solid;list-style:none;padding:0}.sug li{cursor:pointer;padding:6px}.hl{background:#eef}", `
<header style="padding:20px"><input id="q" placeholder="Search recipes" value="len"${want("Search recipes")}><button${want("Search")} title="Search">${icon()}</button></header>
<main style="padding:20px">${times(45, (i) => `<div style="display:inline-block;width:220px"><a href="/r/${i}"><img alt="" width="200" height="90"></a><a href="/r/${i}">${["Lentil soup", "Lemon cake", "Leek pie", "Bean stew"][i % 4]} no. ${i + 1}</a> <button aria-label="Save recipe ${i + 1}">${icon()}</button></div>`)}</main>
<ul class="sug" id="s" hidden>${each(["lentil soup", "lentil curry", "lentils and rice"], (t, i) => `<li class="${i ? "" : "hl"}"${want(t)}><b>len</b>${t.slice(3)}</li>`)}</ul>`),
  then: `document.getElementById("s").hidden=false`,
};

const dashboard: Sample = {
  name: "metrics dashboard",
  html: page("Traffic - Gauge", ".w{display:inline-block;width:380px;height:240px;border:1px solid #ddd;margin:6px}.w svg.c{width:360px;height:170px}", `
<header class="row"><button title="Toggle menu"${want("Toggle menu")}>${icon()}</button><nav aria-label="Breadcrumb"><a href="/d">Dashboards</a> / Traffic</nav><button aria-label="Mark as favourite" aria-pressed="true"${want("Mark as favourite", "pressed")}>${icon()}</button><button aria-expanded="false" aria-label="Time range: last 6 hours"${want("last 6 hours", "")}>Last 6 hours</button><button data-original-title="Refresh"${want("Refresh")}>${icon()}</button></header>
<div class="row"><label>Region <select${want("Region")}><option>eu-west</option><option>us-east</option></select></label><label>Service <input value="gateway"${want("Service")}></label></div>
${times(14, (i) => `<section class="w"><header class="row"><h2 tabindex="0" role="button" aria-haspopup="menu"${i ? "" : want("Requests 0")}>${["Requests", "Errors", "Latency", "Queue"][i % 4]} ${i}</h2><button data-tip="Panel menu"${i ? "" : want("Panel menu")}>${icon()}</button></header><svg class="c" viewBox="0 0 360 170" tabindex="0"><path d="M0 150L60 90L120 120L180 40L240 70L300 20L360 60" fill="none" stroke="#47c"/>${times(5, (t) => `<text x="${t * 70}" y="168">${10 + t}:00</text>`)}</svg><ul>${each(["p50", "p95"], (t) => `<li><button>${t}</button></li>`)}</ul></section>`)}`),
};

export const SAMPLES: Sample[] = [searchResults, mail, docs, shopList, productPage, table, forum, thread, board, article, settings, checkout, videos, flights, calendar, components, chat, menu, news, suggest, dashboard];
