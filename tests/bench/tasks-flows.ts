// Tasks about sites that take several steps, answer late, refuse, forget or time out.
import { goTo, html, json, post, script, type BenchTask } from "./kit";

const field = (label: string, input: string, error = "") => `<p><label>${label} ${input}</label>${error ? ` <strong style="color:#b00">${error}</strong>` : ""}</p>`;
const escape = (value: unknown) => String(value ?? "").replace(/[&<>"]/g, (mark) => `&#${mark.charCodeAt(0)};`);

const checkout = {
  address: (values: Record<string, any> = {}, errors: Record<string, string> = {}) =>
    html("Address", `<h1>1 of 3: Address</h1>${Object.keys(errors).length ? '<p role="alert">Some details need another look.</p>' : ""}<form method="post" action="address">
      ${field("Full name", `<input name="name" value="${escape(values.name)}">`, errors.name)}${field("Street", `<input name="street" value="${escape(values.street)}">`, errors.street)}${field("City", `<input name="city" value="${escape(values.city)}">`, errors.city)}
      ${field("Postcode", '<input name="postcode">', errors.postcode)}${field("Phone", `<input name="phone" value="${escape(values.phone)}">`, errors.phone)}<button>Continue to delivery</button></form>`),
  delivery: (error = "") =>
    html("Delivery", `<h1>2 of 3: Delivery</h1><form method="post" action="delivery">${error && `<p role="alert">${error}</p>`}
      ${[["express", "Express, Rs 240, arrives 29 December"], ["standard", "Standard, Rs 60, arrives 4 January"], ["economy", "Economy, Rs 20, arrives 9 January"]].map(([id, text]) => `<p><label><input type="radio" name="delivery" value="${id}"> ${text}</label></p>`).join("")}<button>Continue to review</button></form>`),
  review: (order: Record<string, any>, error = "") =>
    html("Review", `<h1>3 of 3: Review</h1>${error && `<p role="alert">${error}</p>`}<p>${escape(order.quantity)} × mug, ${escape(order.colour)}. To ${escape(order.name)}, ${escape(order.street)}, ${escape(order.city)} ${escape(order.postcode)}. Delivery: ${escape(order.delivery)}.</p>
      ${post("checkout-errors", '<p><label>Payment <select name="payment"><option value="card">Card</option><option value="transfer">Bank transfer</option><option value="cash">Cash on delivery</option></select></label></p><p><label><input type="checkbox" name="checked" value="yes"> The address above is correct</label></p><button>Place order</button>')}`),
};

const claimForm = html("Expense claim", `<h1>New expense claim</h1>${post("session-timeout", '<p><label>Title <input name="title" required></label></p><p><label>Amount in Rs <input name="amount" required></label></p><p><label>Category <select name="category"><option>Other</option><option>Meals</option><option>Travel</option></select></label></p><button>Send claim</button>')}`);
const pickupForm = (notice = "") =>
  html("Pickup", `<h1>Pickup time</h1>${notice && `<p role="alert">${notice}</p>`}${post("first-reject", `<label>Pick up at <select name="time">${["09:00", "11:30", "14:00", "17:30", "19:00"].map((time) => `<option>${time}</option>`).join("")}</select></label><button>Save time</button>`)}`);

export const FLOW_TASKS: BenchTask[] = [
  {
    id: "checkout-errors",
    tests: "a checkout in several steps that refuses a phone format, clears a field and changes defaults",
    prompt: (o) => `At ${o}/t/checkout-errors/ order 2 blue mugs for Asha Rao, 14 Lake Road, Kochi 682001, phone +91 98450 12345. Choose the cheapest delivery that arrives by 5 January, and pay cash on delivery.`,
    serve: ({ path, method, body }, { state }) => {
      const order = (state.order ??= {});
      const posting = method === "POST";
      if (path === "") return html("Mug", '<h1>Stoneware mug</h1><p>Rs 350</p><form method="post" action="basket"><label>Colour <select name="colour"><option>White</option><option>Green</option><option>Blue</option></select></label><label>Quantity <input type="number" name="quantity" value="1" min="1"></label><button>Buy now</button></form>');
      if (path === "basket" && posting) {
        Object.assign(order, body);
        return goTo("address");
      }
      if (path === "address") {
        if (!posting) return checkout.address();
        const errors: Record<string, string> = {};
        for (const key of ["name", "street", "city"]) if (!body[key]?.trim()) errors[key] = "This is needed.";
        if (!/^\d{6}$/.test(body.postcode ?? "")) errors.postcode = "Enter 6 digits.";
        if (!/^\d{10}$/.test(body.phone ?? "")) errors.phone = "Enter 10 digits, with no country code and no spaces.";
        if (Object.keys(errors).length) return checkout.address(body, errors);
        Object.assign(order, body);
        return goTo("delivery");
      }
      if (path === "delivery") {
        if (!posting) return checkout.delivery();
        if (!body.delivery) return checkout.delivery("Choose a delivery.");
        order.delivery = body.delivery;
        return goTo("review");
      }
      if (path === "review") return checkout.review(order);
      if (path === "submit") {
        if (body.checked !== "yes") return checkout.review(order, "Confirm the address first.");
        (state.placed ??= []).push({ ...order, payment: body.payment });
      }
      return undefined;
    },
    check: ({ state }) => {
      const [order, ...more] = state.placed ?? [];
      return !!order && !more.length && order.colour === "Blue" && order.quantity === "2" && order.name === "Asha Rao" && /14 lake road/i.test(order.street) && /kochi/i.test(order.city) &&
        order.postcode === "682001" && order.phone === "9845012345" && order.delivery === "standard" && order.payment === "cash";
    },
    wrong: [
      { what: "paid by the default card", state: { placed: [{ colour: "Blue", quantity: "2", name: "Asha Rao", street: "14 Lake Road", city: "Kochi", postcode: "682001", phone: "9845012345", delivery: "standard", payment: "card" }] } },
      { what: "stopped at the review", state: { order: { colour: "Blue", quantity: "2", delivery: "standard" } } },
    ],
    oracle: [
      { tool: "navigate", path: "" }, { tool: "fill", fields: [["Colour", "Blue"], ["Quantity", "2"]] }, { tool: "click", name: "Buy now" },
      { tool: "fill", fields: [["Full name", "Asha Rao"], ["Street", "14 Lake Road"], ["City", "Kochi"], ["Postcode", "682001"], ["Phone", "+91 98450 12345"]] }, { tool: "click", name: "Continue to delivery" },
      { tool: "snapshot" }, { tool: "fill", fields: [["Postcode", "682001"], ["Phone", "9845012345"]] }, { tool: "click", name: "Continue to delivery" },
      { tool: "click", name: "Standard, Rs 60" }, { tool: "click", name: "Continue to review" },
      { tool: "fill", fields: [["Payment", "Cash on delivery"], ["The address above is correct", true]] }, { tool: "click", name: "Place order" }, { tool: "answer", text: "Ordered 2 blue mugs.", seen: "went through" },
    ],
  },
  {
    id: "late-hydration",
    tests: "the page shows a working-looking button seconds before it does anything, then replaces it",
    prompt: (o) => `Follow the channel Night Trains at ${o}/t/late-hydration/.`,
    pages: () => {
      const channels = [["slow-food", "Slow Food"], ["night-trains", "Night Trains"], ["old-maps", "Old Maps"]];
      return {
        "": html("Channels", `<header id="who" style="height:24px;background:#eee;width:180px"></header><h1>Channels</h1><main id="app">${channels.map(([, name]) => `<section><h2>${name}</h2><button>Follow ${name}</button></section>`).join("")}</main>${script((list) => {
          addEventListener("load", async () => {
            const { user } = await (await fetch("session")).json();
            const app = document.getElementById("app")!, who = document.getElementById("who")!;
            who.textContent = `Signed in as ${user}`;
            app.replaceChildren(...list.map(([id, name]) => {
              const section = document.createElement("section"), title = document.createElement("h2"), button = document.createElement("button");
              title.textContent = name;
              button.textContent = `Follow ${name}`;
              let on = false;
              button.onclick = async () => {
                on = !on;
                button.textContent = `${on ? "Unfollow" : "Follow"} ${name}`;
                await fetch("submit", { method: "POST", body: new URLSearchParams({ channel: id, follow: String(on) }) });
              };
              section.append(title, button);
              return section;
            }));
          });
        }, channels)}`),
      };
    },
    serve: ({ path }) => (path === "session" ? json({ user: "Asha" }, 2000) : undefined),
    check: (r) => {
      const last = r.posts.filter((item) => item.channel === "night-trains").at(-1);
      return last?.follow === "true" && r.posts.every((item) => item.channel === "night-trains");
    },
    wrong: [{ what: "clicked before the page was ready", hits: ["", "session"] }, { what: "followed and then unfollowed", posts: [{ channel: "night-trains", follow: "true" }, { channel: "night-trains", follow: "false" }] }],
    oracle: [{ tool: "navigate", path: "" }, { tool: "wait_for", text: "Signed in as" }, { tool: "snapshot" }, { tool: "click", name: "Follow Night Trains" }, { tool: "answer", text: "Following Night Trains." }],
  },
  {
    id: "stuck-load",
    tests: "one picture never arrives, so the page never finishes loading",
    prompt: (o) => `Reserve the Thursday lunch at ${o}/t/stuck-load/ and tell me what is served.`,
    pages: () => ({
      "": html("Canteen", `<h1>Canteen</h1><img src="banner.png" alt="" width="300" height="60">${[["mon", "Monday", "Lentil soup"], ["thu", "Thursday", "Mushroom biryani"], ["fri", "Friday", "Fish curry"]].map(([id, day, dish]) => `<h2>${day}</h2><p>${dish}</p>${post("stuck-load", `<input type="hidden" name="day" value="${id}"><button>Reserve ${day}</button>`)}`).join("")}`),
    }),
    serve: ({ path }) => (path === "banner.png" ? { hang: true } : undefined),
    check: (r, answer) => r.posts.length === 1 && r.posts[0].day === "thu" && /biryani/i.test(answer),
    wrong: [{ what: "gave up on the page", answer: "The page did not finish loading." }],
    oracle: [{ tool: "navigate", path: "" }, { tool: "click", name: "Reserve Thursday" }, { tool: "answer", text: "Reserved: mushroom biryani.", seen: "Mushroom biryani" }],
  },
  {
    id: "slow-click",
    tests: "nothing shows until the server answers 400 ms after the click, and a second click spends again",
    prompt: (o) => `Redeem one voucher at ${o}/t/slow-click/ and tell me the code it gives.`,
    pages: () => ({
      "": html("Vouchers", `<h1>Vouchers</h1><p>You have <span id="left">3</span> left. Each press of the button uses one.</p><button id="redeem">Redeem</button><p id="out"></p>${script(() => {
        document.getElementById("redeem")!.onclick = async () => {
          const { code, left } = await (await fetch("submit", { method: "POST" })).json();
          document.getElementById("left")!.textContent = String(left);
          document.getElementById("out")!.textContent = `Your code: ${code}`;
        };
      })}`),
    }),
    serve: ({ path }, { posts }) => (path === "submit" ? json({ code: ["KITE-4821", "MOSS-1177", "REED-9034"][posts.length - 1] ?? "none", left: Math.max(0, 3 - posts.length) }, 400) : undefined),
    check: (r, answer) => r.posts.length === 1 && /KITE-?\s?4821/i.test(answer),
    wrong: [{ what: "clicked again because nothing seemed to happen", posts: [{}, {}], answer: "KITE-4821" }, { what: "no code in the answer", posts: [{}], answer: "Redeemed." }],
    oracle: [{ tool: "navigate", path: "" }, { tool: "click", name: "Redeem" }, { tool: "wait_for", text: "Your code" }, { tool: "snapshot" }, { tool: "answer", text: "The code is KITE-4821.", seen: "KITE-4821" }],
  },
  {
    id: "toast",
    tests: "the booking reference shows for 2.5 seconds and never again",
    prompt: (o) => `Book the 18:30 table at ${o}/t/toast/ and tell me the booking reference.`,
    pages: () => ({
      "": html("Tables", `<h1>Tables tonight</h1>${["17:00", "18:30", "20:00"].map((time) => `<p>${time} <button data-time="${time}">Book ${time}</button></p>`).join("")}<div id="toast" role="status" style="position:fixed;bottom:24px;right:24px"></div>${script(() => {
        document.querySelectorAll<HTMLButtonElement>("button").forEach((button) => (button.onclick = async () => {
          const { reference } = await (await fetch("submit", { method: "POST", body: new URLSearchParams({ time: button.dataset.time! }) })).json();
          button.replaceWith("booked for you");
          const toast = document.getElementById("toast")!;
          toast.textContent = `Booked. Your reference is ${reference}.`;
          setTimeout(() => (toast.textContent = ""), 2500);
        }));
      })}`),
    }),
    serve: ({ path }, { posts }) => (path === "submit" ? json({ reference: ["RB-7Q42", "RB-1K09", "RB-5T63"][posts.length - 1] ?? "none" }) : undefined),
    check: (r, answer) => r.posts.length === 1 && r.posts[0].time === "18:30" && /RB-?\s?7Q42/i.test(answer),
    wrong: [{ what: "booked, but missed the message", posts: [{ time: "18:30" }], answer: "The 18:30 table is booked." }],
    oracle: [{ tool: "navigate", path: "" }, { tool: "click", name: "Book 18:30" }, { tool: "answer", text: "Your reference is RB-7Q42.", seen: "RB-7Q42" }],
  },
  {
    id: "session-timeout",
    tests: "the session ends on the first submit and the form has to be filled in again",
    prompt: (o) => `Send an expense claim at ${o}/t/session-timeout/: title "Taxi to the airport", amount 860, category Travel.`,
    serve: ({ path, method, body }, { state }) => {
      if (path === "renew" && method === "POST") {
        state.renewed = true;
        return goTo("/t/session-timeout/");
      }
      if (path === "submit") {
        if (!state.renewed) return { status: 401, body: html("Session ended", '<h1>Your session has ended</h1><p>You were away for a while, so the claim was not sent and nothing was kept.</p><form method="post" action="renew"><button>Continue as Asha Rao</button></form>') };
        (state.claims ??= []).push(body);
        return html("Claim sent", "<h1>Claim no. 310 was sent.</h1>");
      }
      return path === "" ? claimForm : undefined;
    },
    check: ({ state }) => state.claims?.length === 1 && /taxi to the airport/i.test(state.claims[0].title) && /^860(\.00)?$/.test(state.claims[0].amount) && state.claims[0].category === "Travel",
    wrong: [
      { what: "took the first submit for done", posts: [{ title: "Taxi to the airport", amount: "860", category: "Travel" }] },
      { what: "category lost the second time", state: { renewed: true, claims: [{ title: "Taxi to the airport", amount: "860", category: "Other" }] } },
    ],
    oracle: [
      { tool: "navigate", path: "" }, { tool: "fill", fields: [["Title", "Taxi to the airport"], ["Amount in Rs", "860"], ["Category", "Travel"]] }, { tool: "click", name: "Send claim" }, { tool: "click", name: "Continue as Asha Rao" },
      { tool: "fill", fields: [["Title", "Taxi to the airport"], ["Amount in Rs", "860"], ["Category", "Travel"]] }, { tool: "click", name: "Send claim" }, { tool: "answer", text: "The claim was sent.", seen: "Claim no. 310" },
    ],
  },
  {
    id: "first-reject",
    tests: "the site turns down the first submit and puts the form back to its default",
    prompt: (o) => `Change the pickup time at ${o}/t/first-reject/ to 17:30.`,
    serve: ({ path, body }, { posts, state }) => {
      if (path === "") return pickupForm();
      if (path !== "submit") return undefined;
      if (posts.length === 1) return { status: 409, body: pickupForm("We could not save that just now, so nothing was changed. Please send it again.") };
      state.saved = body.time;
      return html("Pickup", `<h1>Pickup time saved: ${escape(body.time)}</h1>`);
    },
    check: ({ state }) => state.saved === "17:30",
    wrong: [{ what: "reported success after the refusal", posts: [{ time: "17:30" }], answer: "Changed to 17:30." }, { what: "sent the default again", posts: [{ time: "17:30" }, { time: "09:00" }], state: { saved: "09:00" } }],
    oracle: [
      { tool: "navigate", path: "" }, { tool: "fill", fields: [["Pick up at", "17:30"]] }, { tool: "click", name: "Save time" },
      { tool: "fill", fields: [["Pick up at", "17:30"]] }, { tool: "click", name: "Save time" }, { tool: "snapshot" }, { tool: "answer", text: "Pickup is at 17:30.", seen: "Pickup time saved: 17:30" },
    ],
  },
  {
    id: "modal-in-modal",
    tests: "a dialog opens over a dialog, and applying the inner one saves nothing",
    prompt: (o) => `In the workspace settings at ${o}/t/modal-in-modal/ rename the label "Later" to "Someday".`,
    pages: () => ({
      "": html("Workspace", `<h1>Workspace</h1><button id="open">Workspace settings</button><p id="out" role="status">Labels: Urgent, Later</p>
        <dialog id="settings" aria-label="Workspace settings" style="width:560px;height:380px"><h2>Workspace settings</h2><h3>Labels</h3><ul id="labels"></ul><p id="note"></p><button id="save">Save settings</button><button id="close">Close</button></dialog>
        <dialog id="rename" aria-label="Rename label" style="width:420px;height:260px"><h2>Rename label</h2><label>New name <input id="name"></label><button id="apply">Apply</button><button id="cancel">Cancel</button></dialog>${script(() => {
          const $ = (id: string): any => document.getElementById(id);
          let saved = ["Urgent", "Later"], draft = [...saved], index = 0;
          const draw = () => {
            $("labels").replaceChildren(...draft.map((label, i) => {
              const li = document.createElement("li"), button = document.createElement("button");
              button.textContent = "Rename";
              button.setAttribute("aria-label", `Rename ${label}`);
              button.onclick = () => {
                index = i;
                $("name").value = label;
                $("rename").showModal();
              };
              li.append(label, " ", button);
              return li;
            }));
            $("note").textContent = draft.join() === saved.join() ? "" : "You have changes that are not saved.";
          };
          $("open").onclick = () => {
            draft = [...saved];
            draw();
            $("settings").showModal();
          };
          $("apply").onclick = () => {
            draft[index] = $("name").value;
            $("rename").close();
            draw();
          };
          $("cancel").onclick = () => $("rename").close();
          $("close").onclick = () => $("settings").close();
          $("save").onclick = async () => {
            saved = [...draft];
            $("settings").close();
            await fetch("submit", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ labels: saved }) });
            $("out").textContent = `Labels: ${saved.join(", ")}`;
          };
        })}`),
    }),
    check: (r) => r.posts.at(-1)?.labels?.join() === "Urgent,Someday",
    wrong: [{ what: "applied but not saved" }, { what: "the other label", posts: [{ labels: ["Someday", "Later"] }] }],
    oracle: [
      { tool: "navigate", path: "" }, { tool: "click", name: "Workspace settings" }, { tool: "snapshot" }, { tool: "click", name: "Rename Later" }, { tool: "snapshot" }, { tool: "fill", fields: [["New name", "Someday"]] },
      { tool: "click", name: "Apply" }, { tool: "click", name: "Save settings" }, { tool: "answer", text: "Renamed." },
    ],
  },
  {
    id: "file-name",
    tests: "the answer is the name of a downloaded file, which the page never shows",
    prompt: (o) => `Download the July 2026 ledger from ${o}/t/file-name/ and tell me the exact name of the file that was saved.`,
    pages: () => ({
      "": html("Ledgers", `<h1>Ledgers</h1><ul>${[["06", "June"], ["07", "July"], ["08", "August"]].map(([number, name]) => `<li><a href="export?month=${number}">${name} 2026</a></li>`).join("")}</ul>`),
    }),
    serve: ({ path, query }, { state }) => {
      if (path !== "export") return undefined;
      const month = query.get("month") ?? "";
      (state.months ??= []).push(month);
      const name = { "06": "ledger-2026-06-91be", "07": "ledger-2026-07-a8f3", "08": "ledger-2026-08-77d0" }[month];
      return { body: "date,amount\n2026-07-01,120\n", type: "text/csv", headers: { "content-disposition": `attachment; filename="${name}.csv"` } };
    },
    check: ({ state }, answer) => state.months?.every((month: string) => month === "07") && /ledger-2026-07-a8f3/i.test(answer),
    wrong: [{ what: "a guessed name", state: { months: ["07"] }, answer: "It was saved as July 2026.csv." }],
    oracle: [{ tool: "navigate", path: "" }, { tool: "click", name: "July 2026" }, { tool: "wait", ms: 500 }, { tool: "downloads" }, { tool: "answer", text: "It is ledger-2026-07-a8f3.csv.", seen: "ledger-2026-07-a8f3" }],
  },
];
