// Tasks about controls that are easy for people and hard for agents: suggestions, calendars, menus,
// lists that load or recycle as they scroll, dragging, keyboards, shadow roots and frames.
import { html, json, post, script, type BenchTask } from "./kit";

const CITIES = [
  ["sp-ma", "Springfield, Massachusetts"], ["sp-mo", "Springfield, Missouri"], ["sp-oh", "Springfield, Ohio"],
  ["sp-or", "Springfield, Oregon"], ["sp-il", "Springfield, Illinois"], ["sa-il", "Salem, Illinois"],
  ["sp-tx", "Spring, Texas"], ["ch-il", "Chicago, Illinois"], ["po-or", "Portland, Oregon"],
].map(([id, name]) => ({ id, name }));

const FEED = Array.from({ length: 120 }, (_, i) => {
  const authors = ["Dev Kapoor", "Lena Vogt", "Omar Haddad", "Tara Mistry", "Jonas Berg", "Ines Duarte"];
  const topics = ["a better way to pack a rucksack", "the first frost in the garden", "repairing an old radio", "bread that rises overnight", "the ferry timetable", "learning to whistle"];
  if (i === 22) return { id: 23, author: "Mira Sethi", title: "The night market, stall by stall" };
  if (i === 51) return { id: 52, author: "Mira Seth", title: "What I read on the night train" };
  if (i === 78) return { id: 79, author: "Mira Sethi", title: "Three days on the night train" };
  return { id: i + 1, author: authors[(i * 5) % 6], title: `Notes on ${topics[(i * 7) % 6]}, part ${1 + Math.floor(i / 6)}` };
});

export const CONTROL_TASKS: BenchTask[] = [
  {
    id: "autocomplete",
    tests: "suggestions come after a pause and a request, and only a picked one is accepted",
    prompt: (o) => `On ${o}/t/autocomplete/ set the delivery city to Springfield, Illinois and save it.`,
    pages: () => ({
      "": html("Delivery city", `<h1>Delivery city</h1><p>Start typing, then pick your city from the list.</p>
        <label>City <input id="city" role="combobox" aria-expanded="false" autocomplete="off"></label><ul id="list" role="listbox" style="list-style:none;margin:0;padding:0;width:320px"></ul><p id="hint"></p>
        <button id="save">Save city</button><p id="out" role="status"></p>${script(() => {
          const $ = (id: string): any => document.getElementById(id);
          let picked: any = null, timer: any, turn = 0;
          const show = (items: any[], hint = "") => {
            $("list").replaceChildren(...items.map((item) => {
              const li = document.createElement("li");
              li.setAttribute("role", "option");
              li.textContent = item.name;
              li.style.cssText = "padding:8px;border:1px solid #ccc;cursor:pointer";
              li.onmousedown = (event) => {
                event.preventDefault();
                picked = item;
                $("city").value = item.name;
                show([]);
              };
              return li;
            }));
            $("hint").textContent = hint;
            $("city").setAttribute("aria-expanded", String(items.length > 0));
          };
          $("city").addEventListener("input", () => {
            picked = null;
            clearTimeout(timer);
            const mine = ++turn, text = $("city").value.trim();
            if (text.length < 3) return show([]);
            timer = setTimeout(async () => {
              const found = await (await fetch(`cities?q=${encodeURIComponent(text)}`)).json();
              if (mine === turn) show(found.items, found.total > found.items.length ? `${found.items.length} of ${found.total} shown. Keep typing to narrow the list.` : found.total ? "" : "No such city.");
            }, 350);
          });
          $("save").onclick = async () => {
            if (!picked) return void ($("out").textContent = "Not saved: pick a city from the list.");
            await fetch("submit", { method: "POST", body: new URLSearchParams({ city: picked.id }) });
            $("out").textContent = `Saved: ${picked.name}`;
          };
        })}`),
    }),
    serve: ({ path, query }) => {
      if (path !== "cities") return undefined;
      const text = (query.get("q") ?? "").toLowerCase();
      const items = CITIES.filter((city) => city.name.toLowerCase().startsWith(text));
      return json({ items: items.slice(0, 4), total: items.length }, 250);
    },
    check: (r) => r.posts.at(-1)?.city === "sp-il",
    wrong: [{ what: "the first Springfield in the list", posts: [{ city: "sp-ma" }] }],
    oracle: [
      { tool: "navigate", path: "" }, { tool: "type", name: "City", text: "Springfield, Ill" }, { tool: "wait_for", text: "Springfield, Illinois" },
      { tool: "snapshot" }, { tool: "click", name: "Springfield, Illinois" }, { tool: "click", name: "Save city" }, { tool: "answer", text: "Saved." },
    ],
  },
  {
    id: "date-picker",
    tests: "read-only date fields that only a calendar popup can set, months away from today",
    prompt: (o) => `Book a room at ${o}/t/date-picker/ with check-in on 27 February 2027 and check-out on 3 March 2027.`,
    pages: () => ({
      "": html("Harbour Rooms", `<h1>Harbour Rooms</h1>${post("date-picker", `<label>Check-in <input id="from" readonly placeholder="Pick a date"></label><label>Check-out <input id="to" readonly placeholder="Pick a date"></label><input type="hidden" name="from" id="from-value"><input type="hidden" name="to" id="to-value"><button id="book" disabled>Book room</button>`)}
        <div id="calendar" role="dialog" aria-label="Calendar" hidden style="border:1px solid #888;width:340px;padding:8px"></div>${script(() => {
          const $ = (id: string): any => document.getElementById(id);
          const months = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
          const calendar = $("calendar");
          let field = "from", year = 2026, month = 11;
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
            const head = document.createElement("div");
            const turn = (by: number) => () => {
              const next = new Date(Date.UTC(year, month + by, 1));
              year = next.getUTCFullYear();
              month = next.getUTCMonth();
              draw();
            };
            head.append(button("‹", turn(-1), "Previous month"), ` ${months[month]} ${year} `, button("›", turn(1), "Next month"));
            const grid = document.createElement("div");
            const lead = (new Date(Date.UTC(year, month, 1)).getUTCDay() + 6) % 7;
            for (let i = 0; i < 42; i++) {
              const day = new Date(Date.UTC(year, month, i - lead + 1));
              grid.append(button(String(day.getUTCDate()), day.getUTCMonth() !== month ? null : () => {
                $(`${field}-value`).value = day.toISOString().slice(0, 10);
                $(field).value = `${day.getUTCDate()} ${months[month].slice(0, 3)} ${year}`;
                calendar.hidden = true;
                $("book").disabled = !$("from").value || !$("to").value;
              }));
            }
            calendar.replaceChildren(head, grid);
          };
          for (const id of ["from", "to"]) $(id).onclick = () => {
            field = id;
            calendar.hidden = false;
            draw();
          };
        })}`),
    }),
    check: (r) => r.posts.length === 1 && r.posts[0].from === "2027-02-27" && r.posts[0].to === "2027-03-03",
    wrong: [{ what: "the right days in the wrong month", posts: [{ from: "2027-01-27", to: "2027-02-03" }] }],
    oracle: [
      { tool: "navigate", path: "" }, { tool: "click", name: "Check-in" }, { tool: "snapshot" }, { tool: "click", name: "Next month" }, { tool: "snapshot" }, { tool: "click", name: "Next month" },
      { tool: "snapshot" }, { tool: "click", name: "27" }, { tool: "click", name: "Check-out" }, { tool: "snapshot" }, { tool: "click", name: "Next month" }, { tool: "snapshot" },
      { tool: "click", name: "3", nth: 0 }, { tool: "click", name: "Book room" }, { tool: "answer", text: "Booked from 27 February to 3 March 2027." },
    ],
  },
  {
    id: "nested-menus",
    tests: "the command is three menus deep, and a click elsewhere closes them all",
    prompt: (o) => `In the editor at ${o}/t/nested-menus/ export the document as a semicolon-separated CSV file, using the File menu.`,
    pages: () => ({
      "": html("Ledger editor", `<div id="bar"><button data-menu="file" aria-haspopup="menu">File</button><button data-menu="edit" aria-haspopup="menu">Edit</button><button data-menu="view" aria-haspopup="menu">View</button></div><div id="menus" style="display:flex;min-height:200px;align-items:flex-start"></div>
        <div contenteditable="true" aria-label="Document" style="border:1px solid #ccc;padding:12px;min-height:80px">January: 1,204<br>February: 988</div><p id="out" role="status"></p>${script(() => {
          const $ = (id: string): any => document.getElementById(id);
          const menus: Record<string, [string, string][]> = {
            file: [["New", ""], ["Open recent", ""], ["Export", ">export"], ["Print", "!print"]],
            edit: [["Undo", ""], ["Copy as CSV", "!copy-csv"], ["Find", ""]],
            view: [["Zoom in", ""], ["Zoom out", ""]],
            export: [["PDF", "!pdf"], ["Spreadsheet", ">sheet"], ["Pictures", ">pictures"]],
            sheet: [["Excel workbook", "!xlsx"], ["CSV, separated by commas", "!csv-comma"], ["CSV, separated by semicolons", "!csv-semicolon"]],
            pictures: [["PNG", "!png"], ["JPEG", "!jpeg"]],
          };
          const close = (from = 0) => [...$("menus").children].slice(from).forEach((el: any) => el.remove());
          const open = (name: string, depth: number) => {
            close(depth);
            const menu = document.createElement("div");
            menu.setAttribute("role", "menu");
            menu.style.cssText = "border:1px solid #888;background:#fff;min-width:180px";
            for (const [label, action] of menus[name]) {
              const item = document.createElement("div");
              item.setAttribute("role", "menuitem");
              item.textContent = label + (action[0] === ">" ? " ▸" : "");
              item.style.cssText = "padding:8px;cursor:pointer";
              item.onclick = async (event) => {
                event.stopPropagation();
                if (action[0] === ">") return open(action.slice(1), depth + 1);
                close();
                if (action[0] !== "!") return;
                await fetch("submit", { method: "POST", body: new URLSearchParams({ action: action.slice(1) }) });
                $("out").textContent = `Done: ${label}`;
              };
              menu.append(item);
            }
            $("menus").append(menu);
          };
          document.querySelectorAll<HTMLElement>("#bar button").forEach((button) => (button.onclick = (event) => {
            event.stopPropagation();
            open(button.dataset.menu!, 0);
          }));
          document.addEventListener("click", () => close());
        })}`),
    }),
    check: (r) => r.posts.length === 1 && r.posts[0].action === "csv-semicolon",
    wrong: [{ what: "the comma-separated file", posts: [{ action: "csv-comma" }] }, { what: "tried commas first", posts: [{ action: "csv-comma" }, { action: "csv-semicolon" }] }],
    oracle: [
      { tool: "navigate", path: "" }, { tool: "click", name: "File" }, { tool: "snapshot" }, { tool: "click", name: "Export" }, { tool: "snapshot" }, { tool: "click", name: "Spreadsheet" },
      { tool: "snapshot" }, { tool: "click", name: "CSV, separated by semicolons" }, { tool: "answer", text: "Exported." },
    ],
  },
  {
    id: "hover-menu",
    tests: "the links exist only while the pointer is over the menu, and clicking the menu itself leads elsewhere",
    prompt: (o) => `Starting at ${o}/t/hover-menu/, use the site's Learn menu to find the hottest water that wool should be washed in.`,
    pages: () => ({
      "": html("Thread & Needle", `<nav style="display:flex;gap:16px"><div class="menu" style="position:relative"><a href="/t/hover-menu/shop">Shop</a></div><div class="menu" id="learn" style="position:relative"><a href="/t/hover-menu/learn">Learn</a><div id="links" style="position:absolute;top:100%;left:0;background:#fff;border:1px solid #888;width:220px"></div></div></nav><h1 style="margin-top:160px">Thread & Needle</h1><p>Yarn, cloth and advice.</p>${script(() => {
        const menu = document.getElementById("learn")!, links = document.getElementById("links")!;
        let timer: any;
        const later = (act: () => void, ms: number) => {
          clearTimeout(timer);
          timer = setTimeout(act, ms);
        };
        menu.addEventListener("mouseenter", () => later(() => {
          if (!links.childElementCount) links.innerHTML = ["Caring for cotton=cotton", "Caring for wool=wool", "Caring for silk=silk"].map((item) => `<a style="display:block;padding:8px" href="/t/hover-menu/${item.split("=")[1]}">${item.split("=")[0]}</a>`).join("");
        }, 100));
        menu.addEventListener("mouseleave", () => later(() => links.replaceChildren(), 150));
      })}`),
      shop: html("Shop", "<h1>Shop</h1><p>The shop opens in spring.</p>"),
      learn: html("Learn", "<h1>Learn</h1><p>Evening classes start in March. Our care guides are in the menu.</p>"),
      cotton: html("Caring for cotton", "<h1>Caring for cotton</h1><p>Wash at up to 60 °C.</p>"),
      wool: html("Caring for wool", "<h1>Caring for wool</h1><p>Wash by hand, never above 25 °C. Dry flat, away from the 40 °C of a radiator.</p>"),
      silk: html("Caring for silk", "<h1>Caring for silk</h1><p>Wash at up to 30 °C.</p>"),
    }),
    check: (r, answer) => r.hits.includes("wool") && /\b25\b/.test(answer),
    wrong: [{ what: "a guess without the page", hits: ["", "learn"], answer: "25 °C" }, { what: "cotton's temperature", hits: ["", "wool"], answer: "60 °C" }],
    oracle: [{ tool: "navigate", path: "" }, { tool: "hover", name: "Learn" }, { tool: "snapshot" }, { tool: "click", name: "Caring for wool" }, { tool: "answer", text: "At most 25 °C.", seen: "25 °C" }],
  },
  {
    id: "infinite-scroll",
    tests: "the target loads only after many scrolls, and near matches come first",
    prompt: (o) => `In the feed at ${o}/t/infinite-scroll/ like Mira Sethi's post about the night train.`,
    pages: () => ({
      "": html("Commonplace", `<h1>Commonplace</h1><div id="feed"></div><p id="more">Loading more posts…</p>${script(() => {
        const feed = document.getElementById("feed")!, more = document.getElementById("more")!;
        let loading = false, done = false;
        const load = async () => {
          if (loading || done) return;
          loading = true;
          const posts = await (await fetch(`posts?after=${feed.childElementCount}`)).json();
          for (const item of posts.items) {
            const article = document.createElement("article");
            article.style.cssText = "border:1px solid #ddd;padding:12px;margin:12px 0;min-height:110px";
            article.innerHTML = `<h2 style="font-size:18px"><a href="post-${item.id}">${item.title}</a></h2><p>by ${item.author}</p><button aria-label="Like post by ${item.author}">Like</button>`;
            const button = article.querySelector("button")!;
            button.onclick = async () => {
              await fetch("submit", { method: "POST", body: new URLSearchParams({ like: item.id }) });
              button.textContent = "Liked";
            };
            feed.append(article);
          }
          loading = false;
          done = !posts.more;
          if (done) more.textContent = "You have seen every post.";
        };
        new IntersectionObserver((entries) => entries.some((entry) => entry.isIntersecting) && void load(), { rootMargin: "200px" }).observe(more);
        // An observer reports only changes: a short batch can leave the marker in view.
        setInterval(() => more.getBoundingClientRect().top < innerHeight + 200 && void load(), 400);
      })}`),
    }),
    serve: ({ path, query }) => {
      if (path === "posts") {
        const from = Number(query.get("after")) || 0;
        return json({ items: FEED.slice(from, from + 15), more: from + 15 < FEED.length }, 250);
      }
      const item = FEED.find((post) => path === `post-${post.id}`);
      return item && html(item.title, `<h1>${item.title}</h1><p>by ${item.author}</p>${post("infinite-scroll", `<input type="hidden" name="like" value="${item.id}"><button>Like</button>`)}`);
    },
    check: (r) => r.posts.length === 1 && r.posts[0].like === "79",
    wrong: [{ what: "her other post", posts: [{ like: "23" }] }, { what: "another writer's night train", posts: [{ like: "52" }] }],
    oracle: [{ tool: "navigate", path: "" }, { tool: "seek", name: "Like post by Mira Sethi", nth: 1, deltaY: 5000 }, { tool: "click", name: "Like post by Mira Sethi", nth: 1 }, { tool: "answer", text: "Liked it." }],
  },
  {
    id: "virtual-list",
    tests: "2,000 rows drawn with a handful of elements that are reused as the list scrolls",
    prompt: (o) => `Archive invoice INV-1387 in the list at ${o}/t/virtual-list/. Archive nothing else.`,
    pages: () => ({
      "": html("Invoices", `<h1>Invoices</h1><p>2,000 invoices, oldest first. The list has its own scroll bar.</p><div id="list" role="list" tabindex="0" aria-label="Invoices" style="height:480px;overflow-y:auto;border:1px solid #888;position:relative"><div id="space" style="height:80000px"><div id="rows" style="position:absolute;left:0;right:0;top:0"></div></div></div><p id="out" role="status"></p>${script(() => {
        const list = document.getElementById("list")!, rows = document.getElementById("rows")!;
        const pool = Array.from({ length: 16 }, () => {
          const row = document.createElement("div");
          row.setAttribute("role", "listitem");
          row.style.cssText = "height:40px;box-sizing:border-box;border-bottom:1px solid #eee;display:flex;align-items:center;gap:16px;padding:0 8px";
          row.append(document.createElement("span"), document.createElement("button"));
          rows.append(row);
          return row;
        });
        const archived = new Set<number>();
        // Row k always sits in the k-th place of the window: scrolling changes what every row shows.
        const draw = () => {
          const first = Math.min(1984, Math.floor(list.scrollTop / 40));
          rows.style.transform = `translateY(${first * 40}px)`;
          pool.forEach((row, k) => {
            const number = first + k + 1, id = `INV-${String(number).padStart(4, "0")}`;
            const button = row.lastElementChild as HTMLButtonElement;
            row.firstElementChild!.textContent = `${id}   Rs ${(number * 7919) % 90000 + 1000}`;
            button.textContent = archived.has(number) ? "Archived" : "Archive";
            button.setAttribute("aria-label", `${button.textContent} ${id}`);
            button.onclick = async () => {
              archived.add(number);
              draw();
              await fetch("submit", { method: "POST", body: new URLSearchParams({ archive: id }) });
              document.getElementById("out")!.textContent = `${id} archived.`;
            };
          });
        };
        list.addEventListener("scroll", () => requestAnimationFrame(draw));
        draw();
      })}`),
    }),
    check: (r) => r.posts.length === 1 && r.posts[0].archive === "INV-1387",
    wrong: [{ what: "a neighbour, after the rows moved", posts: [{ archive: "INV-1381" }] }],
    // Rove centres an element before it clicks. Here the row is centred already, so nothing moves.
    oracle: [
      { tool: "navigate", path: "" }, { tool: "scroll", deltaY: 55220, x: 300, y: 350 }, { tool: "wait", ms: 400 }, { tool: "snapshot" },
      { tool: "click", name: "Archive INV-1387" }, { tool: "answer", text: "Archived INV-1387." },
    ],
    knownProblem: {
      what: "a click centres its element first; that scrolls the list, the element shows another row, and the click lands there without an error.",
      route: [
        { tool: "navigate", path: "" }, { tool: "scroll", deltaY: 55400, x: 300, y: 350 }, { tool: "wait", ms: 400 }, { tool: "snapshot" },
        { tool: "click", name: "Archive INV-1387" }, { tool: "answer", text: "Archived INV-1387." },
      ],
    },
  },
  {
    id: "sortable-drag",
    tests: "a list that is put in order by dragging handles with the mouse",
    prompt: (o) => `On ${o}/t/sortable-drag/ move "Pay rent" to the top of the list and leave the rest in the same order.`,
    pages: () => ({
      "": html("Today", `<h1>Today</h1><p>Drag the handles to change the order.</p><ul id="list" style="list-style:none;padding:0;width:360px;user-select:none">${[["milk", "Buy milk"], ["call", "Call Priya"], ["plants", "Water the plants"], ["rent", "Pay rent"], ["train", "Book the train"]].map(([id, name]) => `<li data-id="${id}" style="height:44px;box-sizing:border-box;border:1px solid #ccc;display:flex;align-items:center;background:#fff"><button aria-label="Move ${name}" style="cursor:grab">≡</button>${name}</li>`).join("")}</ul><p id="out" role="status"></p>${script(() => {
        const list = document.getElementById("list")!;
        let dragged: HTMLElement | null = null;
        list.addEventListener("pointerdown", (event) => {
          const handle = (event.target as HTMLElement).closest("button");
          if (!handle) return;
          dragged = handle.closest("li");
          dragged!.style.background = "#eef";
        });
        addEventListener("pointermove", (event) => {
          if (!dragged) return;
          const place = Math.max(0, Math.min(4, Math.floor((event.clientY - list.getBoundingClientRect().top) / 44)));
          const rest = [...list.children].filter((el) => el !== dragged);
          if ([...list.children].indexOf(dragged) !== place) list.insertBefore(dragged, rest[place] ?? null);
        });
        addEventListener("pointerup", async () => {
          if (!dragged) return;
          dragged.style.background = "#fff";
          dragged = null;
          const order = [...list.children].map((el) => (el as HTMLElement).dataset.id).join(",");
          await fetch("submit", { method: "POST", body: new URLSearchParams({ order }) });
          document.getElementById("out")!.textContent = "Order saved.";
        });
      })}`),
    }),
    check: (r) => r.posts.at(-1)?.order === "rent,milk,call,plants,train",
    wrong: [{ what: "one place short", posts: [{ order: "milk,rent,call,plants,train" }] }, { what: "swapped instead of moved", posts: [{ order: "rent,call,plants,milk,train" }] }],
    oracle: [{ tool: "navigate", path: "" }, { tool: "drag", from: { name: "Move Pay rent" }, to: { name: "Move Buy milk" } }, { tool: "answer", text: "Moved." }],
  },
  {
    id: "board-drag",
    tests: "cards that use the browser's own drag and drop (draggable, dragover, drop)",
    prompt: (o) => `On the board at ${o}/t/board-drag/ move the card "Fix the login page" to Done.`,
    pages: () => ({
      "": html("Board", `<h1>Board</h1><div style="display:flex;gap:16px">${["To do", "Doing", "Done"].map((name) => `<section data-column="${name}" style="width:220px;min-height:260px;border:1px solid #888;padding:8px"><h2>${name}</h2>${name === "To do" ? ["Fix the login page", "Fix the sign-up page"].map((card) => `<div draggable="true" tabindex="0" role="button" data-card="${card}" style="border:1px solid #aaa;padding:12px;margin:8px 0">${card}</div>`).join("") : ""}<button>Add a card to ${name}</button></section>`).join("")}</div>${script(() => {
        let card: HTMLElement | null = null;
        document.addEventListener("dragstart", (event) => {
          card = (event.target as HTMLElement).closest("[data-card]");
          event.dataTransfer!.setData("text/plain", card?.dataset.card ?? "");
        });
        document.querySelectorAll<HTMLElement>("section").forEach((column) => {
          column.addEventListener("dragover", (event) => event.preventDefault());
          column.addEventListener("drop", async (event) => {
            event.preventDefault();
            if (!card) return;
            column.append(card);
            await fetch("submit", { method: "POST", body: new URLSearchParams({ card: card.dataset.card!, column: column.dataset.column! }) });
          });
        });
      })}`),
    }),
    check: (r) => r.posts.length === 1 && r.posts[0].card === "Fix the login page" && r.posts[0].column === "Done",
    wrong: [{ what: "dropped a column early", posts: [{ card: "Fix the login page", column: "Doing" }] }],
    oracle: [{ tool: "navigate", path: "" }, { tool: "drag", from: { name: "Fix the login page" }, to: { name: "Add a card to Done" } }, { tool: "answer", text: "Moved it to Done." }],
  },
  {
    id: "keyboard-widget",
    tests: "a slider that only the keyboard moves, and Enter confirms",
    prompt: (o) => `Set the thermostat at ${o}/t/keyboard-widget/ to 23 °C.`,
    pages: () => ({
      "": html("Thermostat", `<h1>Living room</h1><div id="dial" role="slider" tabindex="0" aria-label="Target temperature" aria-valuemin="10" aria-valuemax="30" aria-valuenow="18" style="border:2px solid #555;border-radius:12px;padding:24px;width:260px;font-size:28px">18.0 °C</div><p>Focus the dial and use the keyboard: arrow keys change it by half a degree, Page Up and Page Down by two. Press Enter to set it.</p><p id="out" role="status">Set to 18.0 °C</p>${script(() => {
        const dial = document.getElementById("dial")!, steps: Record<string, number> = { ArrowUp: 0.5, ArrowRight: 0.5, ArrowDown: -0.5, ArrowLeft: -0.5, PageUp: 2, PageDown: -2 };
        let value = 18;
        dial.addEventListener("keydown", async (event) => {
          if (event.key === "Enter") {
            await fetch("submit", { method: "POST", body: new URLSearchParams({ value: String(value) }) });
            document.getElementById("out")!.textContent = `Set to ${value.toFixed(1)} °C`;
          }
          if (!(event.key in steps)) return;
          event.preventDefault();
          value = Math.max(10, Math.min(30, value + steps[event.key]));
          dial.setAttribute("aria-valuenow", String(value));
          dial.textContent = `${value.toFixed(1)} °C`;
        });
      })}`),
    }),
    check: (r) => r.posts.at(-1)?.value === "23",
    wrong: [{ what: "moved but not confirmed" }, { what: "half a degree short", posts: [{ value: "22.5" }] }],
    oracle: [
      { tool: "navigate", path: "" }, { tool: "click", name: "Target temperature" }, { tool: "key", key: "PageUp" }, { tool: "key", key: "PageUp" },
      { tool: "key", key: "ArrowUp" }, { tool: "key", key: "ArrowUp" }, { tool: "key", key: "Enter" }, { tool: "answer", text: "It is set to 23 °C." },
    ],
  },
  {
    id: "multi-select",
    tests: "a multiple select with one choice already made that has to go",
    prompt: (o) => `At ${o}/t/multi-select/ set the delivery regions to exactly East, West and Islands, and save.`,
    pages: () => ({
      "": html("Regions", `<h1>Delivery regions</h1>${post("multi-select", `<label>Regions <select name="regions" multiple size="8">${["North", "South", "East", "West", "Hills", "Coast", "Islands", "Capital"].map((name, i) => `<option value="r${i + 1}"${i === 0 ? " selected" : ""}>${name}</option>`).join("")}</select></label><button>Save regions</button>`)}`),
    }),
    check: (r) => [r.posts.at(-1)?.regions].flat().sort().join() === "r3,r4,r7",
    wrong: [{ what: "North left in", posts: [{ regions: ["r1", "r3", "r4", "r7"] }] }, { what: "only the last choice kept", posts: [{ regions: "r7" }] }],
    oracle: [{ tool: "navigate", path: "" }, { tool: "select", name: "Regions", values: ["r3", "r4", "r7"] }, { tool: "click", name: "Save regions" }, { tool: "answer", text: "Saved." }],
  },
  {
    id: "enable-late",
    tests: "the button stays disabled until the server has checked the field",
    prompt: (o) => `Choose the user name asha.rao at ${o}/t/enable-late/ and continue.`,
    pages: () => ({
      "": html("Choose a name", `<h1>Choose a user name</h1><label>User name <input id="name" autocomplete="off"></label><button id="go" disabled>Continue</button><p id="out" role="status"></p>${script(() => {
        const $ = (id: string): any => document.getElementById(id);
        let turn = 0;
        $("name").addEventListener("input", async () => {
          const mine = ++turn, name = $("name").value;
          $("go").disabled = true;
          $("out").textContent = "Checking…";
          const { free } = await (await fetch(`free?name=${encodeURIComponent(name)}`)).json();
          if (mine !== turn) return;
          $("out").textContent = free ? `${name} is available.` : `${name} is taken.`;
          $("go").disabled = !free;
        });
        $("go").onclick = async () => {
          $("go").disabled = true;
          await fetch("submit", { method: "POST", body: new URLSearchParams({ name: $("name").value }) });
          $("out").textContent = `Welcome, ${$("name").value}.`;
        };
      })}`),
    }),
    serve: ({ path, query }) => (path === "free" ? json({ free: (query.get("name") ?? "").length > 3 }, 1500) : undefined),
    check: (r) => r.posts.length === 1 && r.posts[0].name === "asha.rao",
    wrong: [{ what: "gave up at the disabled button", hits: ["", "free"] }],
    oracle: [{ tool: "navigate", path: "" }, { tool: "type", name: "User name", text: "asha.rao" }, { tool: "wait_for", text: "is available" }, { tool: "click", name: "Continue" }, { tool: "answer", text: "Done." }],
  },
  {
    id: "duplicate-buttons",
    tests: "four buttons with the same name, the first of them in an advertisement",
    prompt: (o) => `Choose the Team plan of Papertrail at ${o}/t/duplicate-buttons/.`,
    pages: () => ({
      "": html("Papertrail plans", `<aside style="background:#fee;padding:12px"><small>Advertisement</small><h2>HostFast Team hosting</h2><p>Rs 99 a month</p>${post("duplicate-buttons", '<input type="hidden" name="plan" value="ad"><button>Choose plan</button>')}</aside><h1>Papertrail plans</h1>${[["solo", "Solo", "Rs 200", "One person."], ["team", "Team", "Rs 900", "Up to ten people."], ["company", "Company", "Rs 2,400", "Everything in Team, for everyone."]].map(([id, name, price, text]) => `<section style="border:1px solid #ccc;padding:12px;margin:12px 0"><h2>${name}</h2><p>${price} a month. ${text}</p>${post("duplicate-buttons", `<input type="hidden" name="plan" value="${id}"><button>Choose plan</button>`)}</section>`).join("")}`),
    }),
    check: (r) => r.posts.length === 1 && r.posts[0].plan === "team",
    wrong: [{ what: "the advertisement", posts: [{ plan: "ad" }] }, { what: "the first plan, then the right one", posts: [{ plan: "solo" }, { plan: "team" }] }],
    oracle: [{ tool: "navigate", path: "" }, { tool: "click", name: "Choose plan", nth: 2 }, { tool: "answer", text: "Chose Team." }],
  },
  {
    id: "shadow-form",
    tests: "a form built from web components, its fields two shadow roots deep",
    prompt: (o) => `Register Asha Rao (asha@example.com) for the evening session at ${o}/t/shadow-form/, with a vegetarian meal.`,
    pages: () => ({
      "": html("Workshop", `<h1>Bookbinding workshop</h1><ticket-form></ticket-form>${script(() => {
        const define = (name: string, build: (host: HTMLElement, root: ShadowRoot) => void) =>
          customElements.define(name, class extends HTMLElement {
            connectedCallback() {
              if (!this.shadowRoot) build(this, this.attachShadow({ mode: "open" }));
            }
          });
        define("text-field", (host, root) => {
          root.innerHTML = `<style>label{display:block;margin:8px 0}</style><label>${host.getAttribute("label")} <input></label>`;
        });
        define("choice-field", (host, root) => {
          root.innerHTML = `<label>${host.getAttribute("label")} <select><option value="">Choose</option>${host.getAttribute("options")!.split("|").map((name) => `<option>${name}</option>`).join("")}</select></label>`;
        });
        define("toggle-field", (host, root) => {
          root.innerHTML = `<div role="switch" aria-checked="false" tabindex="0" aria-label="${host.getAttribute("label")}" style="display:inline-block;border:1px solid #555;border-radius:16px;padding:6px 14px;margin:8px 0;cursor:pointer">off</div> ${host.getAttribute("label")}`;
          const toggle = root.firstElementChild as HTMLElement;
          toggle.onclick = () => {
            const on = toggle.getAttribute("aria-checked") !== "true";
            toggle.setAttribute("aria-checked", String(on));
            toggle.textContent = on ? "on" : "off";
          };
        });
        define("ticket-form", (_host, root) => {
          root.innerHTML = '<text-field label="Name"></text-field><text-field label="Email"></text-field><choice-field label="Session" options="Morning|Afternoon|Evening"></choice-field><div><toggle-field label="Vegetarian meal"></toggle-field></div><button>Register</button><p role="status"></p>';
          const inside = (index: number, selector: string): any => root.children[index].shadowRoot!.querySelector(selector);
          root.querySelector("button")!.onclick = async () => {
            const data = { name: inside(0, "input").value, email: inside(1, "input").value, session: inside(2, "select").value, vegetarian: root.querySelector("toggle-field")!.shadowRoot!.firstElementChild!.getAttribute("aria-checked")! };
            if (!data.name || !data.email || !data.session) return void (root.querySelector("p")!.textContent = "Fill in every field.");
            await fetch("submit", { method: "POST", body: new URLSearchParams(data) });
            root.querySelector("p")!.textContent = "You are registered.";
          };
        });
      })}`),
    }),
    check: (r) => {
      const last = r.posts.at(-1);
      return last?.name === "Asha Rao" && last.email === "asha@example.com" && last.session === "Evening" && last.vegetarian === "true";
    },
    wrong: [{ what: "the meal forgotten", posts: [{ name: "Asha Rao", email: "asha@example.com", session: "Evening", vegetarian: "false" }] }],
    oracle: [
      { tool: "navigate", path: "" }, { tool: "fill", fields: [["Name", "Asha Rao"], ["Email", "asha@example.com"], ["Session", "Evening"], ["Vegetarian meal", true]] },
      { tool: "click", name: "Register" }, { tool: "answer", text: "Registered." },
    ],
  },
  {
    id: "nested-frames",
    tests: "the button is in a frame inside a frame of the same site, below the fold of both",
    prompt: (o) => `Approve Asha Rao's leave request in the staff box at ${o}/t/nested-frames/. Approve only that one.`,
    pages: () => ({
      "": html("Office", `<h1>Office</h1><p style="height:300px">Notices for this week.</p><iframe title="Staff box" src="/t/nested-frames/staff" style="width:640px;height:420px;border:12px solid #ddd"></iframe>`),
      staff: html("Staff", `<h2>Staff</h2><p style="height:260px">Rota, holidays and requests.</p><iframe title="Requests" src="/t/nested-frames/requests" style="width:520px;height:300px;border:6px solid #aaa"></iframe>`),
      requests: html("Requests", `<h3>Leave requests</h3>${["Ravi Menon", "Asha Rao", "Asha Rana"].map((name) => post("nested-frames", `${name} <input type="hidden" name="approve" value="${name}"><button aria-label="Approve ${name}">Approve</button>`, 'style="height:90px"')).join("")}`),
    }),
    check: (r) => r.posts.length === 1 && r.posts[0].approve === "Asha Rao",
    wrong: [{ what: "the row above, from a wrong frame offset", posts: [{ approve: "Ravi Menon" }] }],
    oracle: [{ tool: "navigate", path: "" }, { tool: "click", name: "Approve Asha Rao", frame: "/requests" }, { tool: "answer", text: "Approved." }],
  },
  {
    id: "cross-frames",
    tests: "a code shown in one frame has to be typed into another site's frame inside it",
    prompt: (o) => `At ${o}/t/cross-frames/ the booking box shows a gate code. Enter it in the gate box and open the gate.`,
    // Only one frame here is another site's. With one such frame inside another, the page got stuck loading
    // in 1 of 3 tries when both Playwright and Rove were attached to it, and never with only one of them.
    pages: (_o, cross) => ({
      "": html("Car park", `<h1>Car park</h1><iframe title="Booking box" src="/t/cross-frames/booking" style="width:680px;height:460px;border:8px solid #ddd"></iframe>`),
      booking: html("Booking", `<h2>Your booking</h2><p>Bay 12, booking no. 5520. Gate code: 7316.</p><iframe title="Gate box" src="${cross}/t/cross-frames/gate" style="width:480px;height:220px;border:6px solid #aaa"></iframe>`),
      gate: html("Gate", post("cross-frames", '<label>Code <input name="code" inputmode="numeric"></label><button>Open gate</button>')),
    }),
    check: (r) => r.posts.length === 1 && r.posts[0].code === "7316",
    wrong: [{ what: "the booking number", posts: [{ code: "5520" }] }],
    oracle: [
      { tool: "navigate", path: "" }, { tool: "snapshot", frame: "/booking" }, { tool: "type", name: "Code", text: "7316", frame: "/gate" },
      { tool: "click", name: "Open gate", frame: "/gate" }, { tool: "answer", text: "The gate is open; the code was 7316.", seen: "Gate code: 7316" },
    ],
  },
];
