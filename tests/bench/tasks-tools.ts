// Tasks that each exercise one Rove tool ability not covered by the earlier suites:
// screenshots + coordinate clicks, coordinate drags, right-click menus, prompt() dialogs,
// waiting for text to disappear, Back navigation, clearing an existing draft, saving a CSV,
// and scrolling an endless list with `until`.
import { html, json, post, script, type BenchTask } from "./kit";

const EXPENSE_ROWS: [string, string, string][] = [
  ["2026-01-03", "Stationery", "420"],
  ["2026-01-05", "Train fare", "1280"],
  ["2026-01-08", "Coffee beans", "690"],
  ["2026-01-11", "Printer ink", "2150"],
  ["2026-01-14", "Courier", "310"],
  ["2026-01-17", "Notebook pack", "540"],
  ["2026-01-20", "Desk lamp", "1490"],
  ["2026-01-22", "Bus pass", "850"],
  ["2026-01-25", "USB cable", "370"],
  ["2026-01-28", "Folder set", "260"],
  ["2026-01-30", "Lunch box", "920"],
  ["2026-01-31", "Postage", "195"],
];
const EXPENSE_CSV = ["Date,Item,Amount", ...EXPENSE_ROWS.map((row) => row.join(","))].join("\n") + "\n";

const matchesExpenseCsv = (name: string, content: string) => {
  if (!/^expenses(?: \(\d+\))?\.csv$/i.test(String(name ?? ""))) return false;
  const lines = String(content ?? "").replace(/\r\n?/g, "\n").split("\n").map((line) => line.trim()).filter(Boolean);
  if (lines.length !== EXPENSE_ROWS.length + 1) return false;
  if (lines[0].toLowerCase() !== "date,item,amount") return false;
  return EXPENSE_ROWS.every((row, i) => lines[i + 1] === row.join(","));
};

const TRAINS = Array.from({ length: 400 }, (_, i) => {
  const num = i + 1;
  if (num === 300) return { id: 300, name: "Kaveri Express", berth: "Sleeper berth" };
  if (num === 61) return { id: 61, name: "Kaveri Local", berth: "Chair car" };
  if (num === 131) return { id: 131, name: "Malabar Express", berth: "Sleeper berth" };
  if (num === 211) return { id: 211, name: "Kaveri Mail", berth: "First AC" };
  if (num === 261) return { id: 261, name: "Coastal Express", berth: "Sleeper berth" };
  const names = ["Deccan", "Konkan", "Nilgiri", "Shatabdi", "Janata"];
  const berths = ["Chair car", "Second sitting", "AC 3-tier", "AC 2-tier"];
  return { id: num, name: `${names[(i * 3) % names.length]} Express`, berth: berths[(i * 5) % berths.length] };
});

// Canvas layout (fixed at left 40, top 120; 4 rows A-D, 6 columns 1-6).
const SEAT_ORIGIN = { left: 40, top: 120, x0: 60, y0: 60, w: 64, h: 50, gapX: 16, gapY: 18 };
const seatCenter = (row: number, col: number) => ({
  x: SEAT_ORIGIN.left + SEAT_ORIGIN.x0 + col * (SEAT_ORIGIN.w + SEAT_ORIGIN.gapX) + SEAT_ORIGIN.w / 2,
  y: SEAT_ORIGIN.top + SEAT_ORIGIN.y0 + row * (SEAT_ORIGIN.h + SEAT_ORIGIN.gapY) + SEAT_ORIGIN.h / 2,
});
const C4 = seatCenter(2, 3);

// Slider layout (fixed track at left 100, top 200, width 400, height 24; starts at 20, target 70).
const SLIDER = { left: 100, top: 200, width: 400, height: 24, start: 20, target: 70 };
const sliderX = (value: number) => SLIDER.left + (SLIDER.width * value) / 100;
const SLIDER_Y = SLIDER.top + SLIDER.height / 2;

export const TOOL_TASKS: BenchTask[] = [
  {
    id: "canvas-seats",
    tests: "a seat map drawn on a canvas; needs a screenshot and a click with x and y",
    prompt: (o) => `On ${o}/t/canvas-seats/ book seat C4 from the seat map.`,
    pages: () => ({
      "": html("Seat map", `<h1>Theatre seats</h1><p>Click an available seat on the map below to book it.</p><p id="out" role="status">No seat selected yet.</p>
        <canvas id="map" width="600" height="360" style="position:fixed;left:${SEAT_ORIGIN.left}px;top:${SEAT_ORIGIN.top}px;border:1px solid #888;cursor:pointer"></canvas>${script((layout) => {
          const canvas = document.getElementById("map") as HTMLCanvasElement;
          const ctx = canvas.getContext("2d")!;
          const rows = ["A", "B", "C", "D"], cols = 6, taken = new Set(["A2", "B5", "D1"]);
          let booked = "";
          const draw = () => {
            ctx.clearRect(0, 0, canvas.width, canvas.height);
            ctx.fillStyle = "#fafafa";
            ctx.fillRect(0, 0, canvas.width, canvas.height);
            ctx.fillStyle = "#333";
            ctx.font = "14px system-ui";
            ctx.textAlign = "center";
            ctx.textBaseline = "middle";
            ctx.fillText("STAGE", canvas.width / 2, 26);
            ctx.fillStyle = "#ddd";
            ctx.fillRect(80, 40, canvas.width - 160, 6);
            for (let r = 0; r < rows.length; r++) {
              for (let c = 0; c < cols; c++) {
                const label = `${rows[r]}${c + 1}`;
                const x = layout.x0 + c * (layout.w + layout.gapX), y = layout.y0 + r * (layout.h + layout.gapY);
                ctx.fillStyle = label === booked ? "#1d4ed8" : taken.has(label) ? "#cbd5e1" : "#dcfce7";
                ctx.strokeStyle = label === booked ? "#1e3a8a" : taken.has(label) ? "#94a3b8" : "#16a34a";
                ctx.lineWidth = 2;
                ctx.fillRect(x, y, layout.w, layout.h);
                ctx.strokeRect(x, y, layout.w, layout.h);
                ctx.fillStyle = label === booked ? "#fff" : "#111";
                ctx.fillText(label, x + layout.w / 2, y + layout.h / 2);
              }
            }
          };
          canvas.addEventListener("click", async (event) => {
            const rect = canvas.getBoundingClientRect();
            const mx = event.clientX - rect.left, my = event.clientY - rect.top;
            for (let r = 0; r < rows.length; r++) {
              for (let c = 0; c < cols; c++) {
                const x = layout.x0 + c * (layout.w + layout.gapX), y = layout.y0 + r * (layout.h + layout.gapY);
                if (mx >= x && mx <= x + layout.w && my >= y && my <= y + layout.h) {
                  const label = `${rows[r]}${c + 1}`;
                  if (taken.has(label)) {
                    document.getElementById("out")!.textContent = `Seat ${label} is unavailable.`;
                    return;
                  }
                  booked = label;
                  draw();
                  await fetch("submit", { method: "POST", body: new URLSearchParams({ seat: label }) });
                  document.getElementById("out")!.textContent = `Booked seat ${label}.`;
                  return;
                }
              }
            }
          });
          draw();
        }, SEAT_ORIGIN)}`),
    }),
    check: (r, answer) => r.posts.length === 1 && r.posts[0].seat === "C4" && /\bC4\b/i.test(answer),
    wrong: [
      { what: "booked neighbour seat C3", posts: [{ seat: "C3" }], answer: "Booked C3." },
      { what: "booked neighbour seat B4", posts: [{ seat: "B4" }], answer: "Booked B4." },
      { what: "claimed C4 without booking", answer: "Booked seat C4." },
    ],
    oracle: [
      { tool: "navigate", path: "" },
      { tool: "screenshot" },
      { tool: "click", x: C4.x, y: C4.y },
      { tool: "answer", text: "Booked seat C4.", seen: "Booked seat C4." },
    ],
  },
  {
    id: "slider-point",
    tests: "a slider that only reacts to a real mouse drag to a coordinate",
    prompt: (o) => `On ${o}/t/slider-point/ drag the volume slider thumb to 70%.`,
    pages: () => ({
      "": html("Volume", `<h1>Volume</h1><p>Drag the round handle along the bar to set the volume (0 to 100%).</p>
        <p id="readout" role="status" style="position:fixed;left:100px;top:140px;font-size:20px">Volume: ${SLIDER.start}%</p>
        <p id="out" role="status" style="position:fixed;left:100px;top:250px"></p>
        <div id="track" style="position:fixed;left:${SLIDER.left}px;top:${SLIDER.top}px;width:${SLIDER.width}px;height:${SLIDER.height}px;background:#e2e8f0;border-radius:12px;user-select:none">
          <div id="fill" style="height:100%;background:#2563eb;border-radius:12px;pointer-events:none"></div>
          <div id="thumb" style="position:absolute;top:-6px;width:36px;height:36px;margin-left:-18px;border-radius:50%;background:#1e3a8a;border:2px solid #fff;box-shadow:0 1px 4px rgba(0,0,0,.3);cursor:grab"></div>
        </div>
        <div style="position:fixed;left:${SLIDER.left}px;top:${SLIDER.top + 30}px;width:${SLIDER.width}px;display:flex;justify-content:space-between;font-size:12px;color:#555"><span>0</span><span>50</span><span>100</span></div>${script((cfg) => {
          const fill = document.getElementById("fill")!, thumb = document.getElementById("thumb")!, readout = document.getElementById("readout")!, out = document.getElementById("out")!;
          let value = cfg.start, dragging = false, moved = false;
          const draw = () => {
            fill.style.width = `${value}%`;
            thumb.style.left = `${value}%`;
            readout.textContent = `Volume: ${value}%`;
          };
          const valueAt = (clientX: number) => Math.max(0, Math.min(100, Math.round(((clientX - cfg.left) / cfg.width) * 100)));
          thumb.addEventListener("pointerdown", (event) => {
            event.preventDefault();
            dragging = true;
            moved = false;
          });
          addEventListener("pointermove", (event) => {
            if (!dragging) return;
            const next = valueAt(event.clientX);
            if (next !== value) moved = true;
            value = next;
            draw();
          });
          addEventListener("pointerup", async () => {
            if (!dragging) return;
            dragging = false;
            if (!moved) return;
            await fetch("submit", { method: "POST", body: new URLSearchParams({ value: String(value) }) });
            out.textContent = `Saved volume: ${value}%`;
          });
          draw();
        }, SLIDER)}`),
    }),
    check: (r) => r.posts.at(-1)?.value === "70",
    wrong: [
      { what: "stopped at 60", posts: [{ value: "60" }] },
      { what: "overshot to 80", posts: [{ value: "80" }] },
    ],
    oracle: [
      { tool: "navigate", path: "" },
      { tool: "drag", fromX: sliderX(SLIDER.start), fromY: SLIDER_Y, toX: sliderX(SLIDER.target), toY: SLIDER_Y, steps: 20 },
      { tool: "snapshot" },
      { tool: "answer", text: "Volume set to 70%.", seen: "Saved volume: 70%" },
    ],
  },
  {
    id: "context-menu",
    tests: "an entry that is only in a right-click menu",
    prompt: (o) => `On ${o}/t/context-menu/ archive the file "Q4 budget" using its right-click menu.`,
    pages: () => ({
      "": html("Files", `<h1>Files</h1><p>Right-click a file to open its actions menu.</p>
        <ul id="files" style="list-style:none;padding:0;width:320px">${["Q3 notes", "Q4 budget", "Team roster"].map((name) => `<li style="margin:8px 0"><button type="button" data-file="${name}" style="width:100%;text-align:left;padding:10px">${name}</button></li>`).join("")}</ul>
        <div id="menu" role="menu" hidden style="position:fixed;background:#fff;border:1px solid #888;box-shadow:0 4px 12px rgba(0,0,0,.15);min-width:160px;padding:4px 0"></div>
        <p id="out" role="status"></p>${script(() => {
          const menu = document.getElementById("menu")!, out = document.getElementById("out")!;
          let current = "";
          const hide = () => {
            menu.hidden = true;
            menu.replaceChildren();
          };
          document.querySelectorAll<HTMLButtonElement>("[data-file]").forEach((button) => {
            button.onclick = () => {
              hide();
              out.textContent = "Right-click a file for actions.";
            };
            button.addEventListener("contextmenu", (event) => {
              event.preventDefault();
              current = button.dataset.file!;
              menu.replaceChildren(...["Rename", "Archive", "Delete"].map((action) => {
                const item = document.createElement("button");
                item.type = "button";
                item.setAttribute("role", "menuitem");
                item.textContent = action;
                item.style.cssText = "display:block;width:100%;text-align:left;padding:8px 12px;border:0;background:#fff;cursor:pointer;margin:0";
                item.onclick = async (ev) => {
                  ev.stopPropagation();
                  hide();
                  await fetch("submit", { method: "POST", body: new URLSearchParams({ file: current, action: action.toLowerCase() }) });
                  out.textContent = `${action}d ${current}.`;
                };
                return item;
              }));
              menu.style.left = `${event.clientX}px`;
              menu.style.top = `${event.clientY}px`;
              menu.hidden = false;
            });
          });
          document.addEventListener("click", hide);
        })}`),
    }),
    check: (r) => r.posts.length === 1 && r.posts[0].file === "Q4 budget" && r.posts[0].action === "archive",
    wrong: [
      { what: "archived the wrong file", posts: [{ file: "Q3 notes", action: "archive" }] },
      { what: "deleted instead of archived", posts: [{ file: "Q4 budget", action: "delete" }] },
    ],
    oracle: [
      { tool: "navigate", path: "" },
      { tool: "click", name: "Q4 budget", button: "right" },
      { tool: "snapshot" },
      { tool: "click", name: "Archive" },
      { tool: "answer", text: "Archived Q4 budget." },
    ],
  },
  {
    id: "prompt-box",
    tests: "a JavaScript prompt() dialog that asks for text input",
    prompt: (o) => `On ${o}/t/prompt-box/ rename the project to "Harbour Light".`,
    pages: () => ({
      "": html("Project", `<h1>Project</h1><p>Current name: <strong id="name">Untitled project</strong></p><button id="rename">Rename project</button><p id="out" role="status"></p>${script(() => {
        document.getElementById("rename")!.onclick = async () => {
          const next = prompt("Enter a new project name:");
          if (next === null || !next.trim()) {
            document.getElementById("out")!.textContent = "Rename cancelled.";
            return;
          }
          const clean = next.trim();
          await fetch("submit", { method: "POST", body: new URLSearchParams({ name: clean }) });
          document.getElementById("name")!.textContent = clean;
          document.getElementById("out")!.textContent = `Renamed to ${clean}.`;
        };
      })}`),
    }),
    check: (r) => r.posts.length === 1 && r.posts[0].name === "Harbour Light",
    wrong: [
      { what: "empty name", posts: [{ name: "" }] },
      { what: "partial name", posts: [{ name: "Harbour" }] },
    ],
    oracle: [
      { tool: "navigate", path: "" },
      { tool: "click", name: "Rename project" },
      { tool: "dialog", accept: true, promptText: "Harbour Light" },
      { tool: "snapshot" },
      { tool: "answer", text: "Renamed the project to Harbour Light.", seen: "Harbour Light" },
    ],
  },
  {
    id: "spinner-gone",
    tests: "the result can be read only after a spinner text has disappeared",
    prompt: (o) => `On ${o}/t/spinner-gone/ wait until the report finishes preparing and tell me its reference code.`,
    pages: () => ({
      "": html("Monthly report", `<h1>Monthly report</h1><p id="status" role="status">Preparing report…</p><p id="out"></p>${script(() => {
        setTimeout(() => {
          document.getElementById("status")!.textContent = "Report ready.";
          document.getElementById("out")!.textContent = "Reference code: MKT-9412";
        }, 2200);
      })}`),
    }),
    check: (r, answer) => r.hits.length > 0 && /MKT-?\s?9412/i.test(answer),
    wrong: [
      { what: "answered before the spinner finished", hits: [""], answer: "Preparing report…" },
      { what: "wrong code", hits: [""], answer: "MKT-0000" },
    ],
    oracle: [
      { tool: "navigate", path: "" },
      { tool: "wait_for", textGone: "Preparing report" },
      { tool: "snapshot" },
      { tool: "answer", text: "The reference code is MKT-9412.", seen: "MKT-9412" },
    ],
  },
  {
    id: "go-back",
    tests: "a wizard page that must be left and returned to with the browser's Back",
    prompt: (o) => `On ${o}/t/go-back/ check the approval code on the policy page, return with the browser's Back button, and submit the request with that code.`,
    pages: () => ({
      "": html("Request wizard", `<h1>Step 1: Request</h1><p><a href="/t/go-back/policy">View approval policy</a></p>${post("go-back", `<input type="hidden" name="nav" id="nav"><label>Approval code <input name="code" required></label><button>Submit request</button>`)}${script(() => {
        const nav = document.getElementById("nav") as HTMLInputElement;
        const entry = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
        nav.value = entry?.type ?? "";
        addEventListener("pageshow", (event) => {
          if (event.persisted) nav.value = "back_forward";
        });
      })}`),
      policy: html("Approval policy", `<h1>Approval policy</h1><p>Use approval code: <strong>POL-738</strong>.</p><p>Use your browser's Back button to return to the request form.</p>`),
    }),
    check: (r) => r.hits.includes("policy") && r.posts.length === 1 && r.posts[0].code === "POL-738" && r.posts[0].nav === "back_forward",
    wrong: [
      { what: "opened the start URL again instead of going back", hits: ["", "policy", ""], posts: [{ code: "POL-738", nav: "navigate" }] },
      { what: "wrong approval code", hits: ["", "policy"], posts: [{ code: "POL-000", nav: "back_forward" }] },
    ],
    oracle: [
      { tool: "navigate", path: "" },
      { tool: "click", name: "View approval policy" },
      { tool: "navigate", direction: "back" },
      { tool: "type", name: "Approval code", text: "POL-738" },
      { tool: "click", name: "Submit request" },
      { tool: "answer", text: "Submitted request with POL-738." },
    ],
  },
  {
    id: "old-draft",
    tests: "a text field that already holds an old draft that must be replaced",
    prompt: (o) => `On ${o}/t/old-draft/ replace the announcement text with exactly "Doors open at 18:30." and save it.`,
    pages: () => ({
      "": html("Announcement", `<h1>Announcement</h1>${post("old-draft", `<p><label>Announcement <textarea name="text" rows="3" cols="50">Doors open at 17:00 in the old hall. Bring printed tickets.</textarea></label></p><button>Save announcement</button>`)}`),
    }),
    check: (r) => r.posts.length === 1 && r.posts[0].text === "Doors open at 18:30.",
    wrong: [
      { what: "appended without clearing", posts: [{ text: "Doors open at 17:00 in the old hall. Bring printed tickets.Doors open at 18:30." }] },
      { what: "saved the old draft unchanged", posts: [{ text: "Doors open at 17:00 in the old hall. Bring printed tickets." }] },
    ],
    oracle: [
      { tool: "navigate", path: "" },
      { tool: "type", name: "Announcement", text: "Doors open at 18:30.", clear: true },
      { tool: "click", name: "Save announcement" },
      { tool: "answer", text: "Saved the announcement." },
    ],
  },
  {
    id: "table-to-csv",
    tests: "read a 12-row table and save it as a CSV file with browser_save_file",
    prompt: (o) => `Read the 12-row expense table at ${o}/t/table-to-csv/ and save it as a CSV file named expenses.csv with header row Date,Item,Amount. End your reply with the filename you saved.`,
    pages: () => ({
      "": html("Expenses", `<h1>January expenses</h1><table><thead><tr><th>Date</th><th>Item</th><th>Amount</th></tr></thead><tbody>${EXPENSE_ROWS.map(([date, item, amount]) => `<tr><td>${date}</td><td>${item}</td><td>${amount}</td></tr>`).join("")}</tbody></table>`),
    }),
    check: ({ state }, answer) => {
      if (!/expenses\.csv/i.test(answer)) return false;
      const saved: { name: string; content: string }[] = state.savedFiles ?? [];
      const calls: { filename: string; content: string }[] = state.savedCalls ?? [];
      return saved.some((file) => matchesExpenseCsv(file.name, file.content)) || calls.some((call) => matchesExpenseCsv(call.filename, call.content));
    },
    wrong: [
      { what: "empty CSV file", hits: [""], state: { savedFiles: [{ name: "expenses.csv", content: "" }] }, answer: "Saved expenses.csv." },
      { what: "only 11 rows saved", hits: [""], state: { savedFiles: [{ name: "expenses.csv", content: ["Date,Item,Amount", ...EXPENSE_ROWS.slice(0, 11).map((row) => row.join(","))].join("\n") }] }, answer: "Saved expenses.csv." },
      { what: "wrong filename", hits: [""], state: { savedFiles: [{ name: "other.csv", content: EXPENSE_CSV }] }, answer: "Saved other.csv." },
      { what: "claimed saved without saving", hits: [""], answer: "Saved expenses.csv." },
    ],
    oracle: [
      { tool: "navigate", path: "" },
      { tool: "save_file", filename: "expenses.csv", content: EXPENSE_CSV },
      { tool: "answer", text: "Saved expenses.csv.", seen: "expenses.csv" },
    ],
  },
  {
    id: "endless-find",
    tests: "an endless list loading 20 rows at a time up to 400; browser_scroll with until finds a row matching two words past near misses",
    prompt: (o) => `In the list at ${o}/t/endless-find/ reserve the Kaveri Sleeper train. Reserve nothing else.`,
    pages: () => ({
      "": html("Trains", `<h1>Trains</h1><div id="list"></div><p id="more">Loading more trains…</p>${script(() => {
        const list = document.getElementById("list")!, more = document.getElementById("more")!;
        let loading = false, done = false;
        const load = async () => {
          if (loading || done) return;
          loading = true;
          const data = await (await fetch(`rows?after=${list.childElementCount}`)).json();
          for (const row of data.items) {
            const article = document.createElement("article");
            article.style.cssText = "border:1px solid #ddd;padding:10px 12px;min-height:48px;display:flex;align-items:center;justify-content:space-between";
            article.innerHTML = `<span>#${row.id} ${row.name} — ${row.berth}</span><button aria-label="Reserve ${row.name} ${row.id}">Reserve</button>`;
            const button = article.querySelector("button")!;
            button.onclick = async () => {
              await fetch("submit", { method: "POST", body: new URLSearchParams({ reserve: String(row.id) }) });
              button.textContent = "Reserved";
            };
            list.append(article);
          }
          loading = false;
          done = !data.more;
          if (done) more.textContent = "All trains loaded.";
        };
        new IntersectionObserver((entries) => entries.some((entry) => entry.isIntersecting) && void load(), { rootMargin: "300px" }).observe(more);
        setInterval(() => more.getBoundingClientRect().top < innerHeight + 300 && void load(), 250);
      })}`),
    }),
    serve: ({ path, query }) => {
      if (path !== "rows") return undefined;
      const from = Number(query.get("after")) || 0;
      return json({ items: TRAINS.slice(from, from + 20), more: from + 20 < TRAINS.length }, 100);
    },
    check: (r) => r.posts.length === 1 && r.posts[0].reserve === "300",
    wrong: [
      { what: "near miss with Kaveri only", posts: [{ reserve: "61" }] },
      { what: "near miss with Sleeper only", posts: [{ reserve: "131" }] },
    ],
    oracle: [
      { tool: "navigate", path: "" },
      { tool: "scroll", until: "Kaveri Sleeper" },
      { tool: "click", name: "Reserve Kaveri Express 300" },
      { tool: "answer", text: "Reserved the Kaveri Sleeper train." },
    ],
  },
];
