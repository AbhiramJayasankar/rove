/**
 * Big pages for timing. Runs in the page. Each returns how many elements the page ended up with.
 * "page": cards of plain text with a link and a button in every dozen elements, as most long pages are.
 */
export function bigPage({ elements, kind }: { elements: number; kind: "page" | "controls" | "shadow" }) {
  const card = (i: number) =>
    kind === "controls"
      ? `<tr><td><input type="checkbox" aria-label="Select ${i}"></td><td><a href="/item/${i}">Item <b>${i}</b></a></td><td><button>Edit</button><button title="Delete"><svg width="12" height="12"><path d="M0 0h9v9z"/></svg></button></td></tr>`
      : `<article><h3><a href="/story/${i}">Story number ${i}</a></h3><div><span>By <b>Author ${i % 90}</b></span><time>${i % 24} hours ago</time></div><p>Some <em>plain</em> words about <code>story-${i}</code>.</p><div><button>Save</button></div></article>`;
  const template = document.createElement("template");
  template.innerHTML = card(0);
  const each = template.content.querySelectorAll("*").length, cards = Math.round(elements / each);
  document.body.innerHTML = "";
  if (kind === "shadow") {
    // One component per ten cards, as a web-component app renders a list.
    for (let i = 0; i < cards; i += 10) {
      const host = document.createElement("x-list");
      host.attachShadow({ mode: "open" }).innerHTML = Array.from({ length: 10 }, (_, j) => card(i + j)).join("");
      document.body.append(host);
    }
  } else document.body.innerHTML = kind === "controls" ? `<table>${Array.from({ length: cards }, (_, i) => card(i)).join("")}</table>` : Array.from({ length: cards }, (_, i) => card(i)).join("");
  let total = 0;
  const count = (root: ParentNode) => { for (const el of root.querySelectorAll("*")) { total++; if (el.shadowRoot) count(el.shadowRoot); } };
  count(document);
  return total;
}
