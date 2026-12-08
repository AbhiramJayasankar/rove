// Chrome Web Store images and the README's top picture.
//   node scripts/store-assets.mjs
// The task pictures come from real Rove runs (docs/images/real/: the panel on a turn of the run, and a
// screenshot Rove took of the page), with the person's prompts reworded, and other people's names and
// addresses and the account details on each page removed. The settings and model pictures come from scripts/readme-screenshots.mjs.
// Writes docs/webstore/: screenshot-1..5.png (1280x800), promo-small.png (440x280), promo-marquee.png
// (1400x560) and icon-128.png; docs/images/hero.png; and extension-src/icons/128.png, drawn at 96 px with
// 16 px of clear space on each side, as the store asks.
import { chromium } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(new URL("..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));
const images = path.join(root, "docs", "images");
const out = path.join(root, "docs", "webstore");
fs.mkdirSync(out, { recursive: true });
const data = (file, type = "image/png") => `data:${type};base64,${fs.readFileSync(file).toString("base64")}`;
const shot = (name) => data(path.join(images, name), name.endsWith(".jpg") ? "image/jpeg" : "image/png");
const svg = fs.readFileSync(path.join(root, "extension-src", "icons", "rove.svg"), "utf8");
const glyph = svg.replace(/<rect[^>]*\/>/, ""); // the route mark without its tile

const SAGE = "#536448", PAPER = "#fcfcf9", MIST = "#dfe6d8";
const fonts = `
  @font-face { font-family: Syne; src: url(${data(path.join(root, "public/fonts/syne.woff2"), "font/woff2")}); font-weight: 400 800; }
  @font-face { font-family: Commissioner; src: url(${data(path.join(root, "public/fonts/commissioner.woff2"), "font/woff2")}); font-weight: 100 900; }`;
const base = `${fonts}
  * { box-sizing: border-box; margin: 0; }
  body { background: ${SAGE}; color: ${PAPER}; font-family: Commissioner, sans-serif; overflow: hidden; }
  h1 { font: 700 44px/1.08 Syne, sans-serif; letter-spacing: -0.01em; }
  p { font-size: 19px; line-height: 1.45; color: ${MIST}; max-width: 30ch; }
  .frame { border-radius: 14px; overflow: hidden; background: ${PAPER}; box-shadow: 0 24px 60px rgba(30, 38, 26, 0.45); }
  .frame img { display: block; width: 100%; }
  .window { display: flex; flex-direction: column; }
  .bar { height: 38px; flex: none; display: flex; align-items: center; gap: 12px; padding: 0 16px; background: #e6e9e1; font: 13px Commissioner, sans-serif; color: #3a4642; }
  .dots { display: flex; gap: 7px; } .dots i { width: 11px; height: 11px; border-radius: 50%; background: #c4c9bd; }
  .tab { padding: 6px 14px; border-radius: 9px 9px 0 0; background: #fff; align-self: end; max-width: 260px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .url { flex: 1; max-width: 420px; height: 24px; border-radius: 12px; background: #fff; color: #5d6a65; display: flex; align-items: center; padding: 0 14px; white-space: nowrap; overflow: hidden; }
  .view { flex: 1; display: flex; min-height: 0; }
  .site { flex: 1; min-width: 0; overflow: hidden; background: #fff; } .site img { width: 100%; display: block; }
  .side { flex: none; border-left: 1px solid #d9ddd1; background: ${PAPER}; overflow: hidden; } .side img { width: 100%; display: block; }`;

/** A browser window: the page Rove worked on, and Rove's side panel on the turn that did it. */
const browserWindow = ({ page, panel, tab, url, side = 380 }) => `<div class="bar"><div class="dots"><i></i><i></i><i></i></div>
  <div class="tab">${tab}</div><div class="url">${url}</div></div>
  <div class="view"><div class="site"><img src="${shot(page)}"></div><div class="side" style="width:${side}px"><img src="${shot(panel)}"></div></div>`;

// Real tasks from Rove's history. Captions say what a person gets, in their words.
const LYZR = { page: "real/lyzr-agent.jpg", panel: "real/panel-lyzr-build.png", tab: "Lyzr Agent Studio", url: "studio.lyzr.ai/create-new-agent" };
const screens = [
  {
    title: "Give it the whole job.",
    text: "Read the docs, build the agent, set it up, test it. Here Rove built an AI agent in Lyzr Studio in 54 actions.",
    layout: "window", window: LYZR,
  },
  {
    title: "From a meeting transcript to an email you only have to send.",
    text: "It found the organisers in Gmail, drafted the mail, had Gemini rewrite it, and left it in Drafts.",
    layout: "pair", images: ["real/panel-gmail-draft.png", "real/panel-gemini-neon.png"],
  },
  {
    title: "Research across as many tabs as it takes.",
    text: "USB, XLR and wireless mics on Amazon: searches, product pages and reviews, each in its own tab.",
    layout: "window", window: { page: "real/amazon-xlr.jpg", panel: "real/panel-mic-research.png", tab: "Amazon.in : xlr condenser microphone", url: "amazon.in/s?k=xlr+condenser+microphone" },
  },
  {
    title: "It asks when it needs you.",
    text: "253 steps into a long chat, it asked which search service to connect, then added it to the agent as an MCP server.",
    layout: "window", window: { page: "real/lyzr-mcp.jpg", panel: "real/panel-asks.png", tab: "Lyzr Agent Studio", url: "studio.lyzr.ai/configure/tools?tab=mcp" },
  },
  {
    title: "Your model, your key. No Rove server.",
    text: "That whole chat ran on a free model: 319 steps, $0. Settings, keys and chats stay in your Chrome profile.",
    layout: "pair", images: ["model-picker.png", "settings-overview.png"],
  },
];

function screenHtml({ title, text, layout, images: files, window: win }) {
  if (layout === "window")
    return `<style>${base}
      body { width: 1280px; height: 800px; padding: 52px 80px 0; display: flex; flex-direction: column; }
      .head { display: flex; gap: 48px; align-items: end; }
      h1 { max-width: 17ch; flex: none; } .head p { margin: 0 0 6px; max-width: 40ch; }
      .frame { flex: 1; margin: 40px 0 -16px; border-radius: 14px 14px 0 0; }
    </style><div class="head"><h1>${title}</h1><p>${text}</p></div>
    <div class="frame window">${browserWindow(win)}</div>`;
  const panels = files.map((file) => `<div class="frame panel"><img src="${shot(file)}"></div>`).join("");
  return `<style>${base}
    body { width: 1280px; height: 800px; display: grid; grid-template-columns: 440px 1fr; padding-left: 96px; }
    .copy { align-self: center; } .copy p { margin-top: 20px; }
    .panels { display: flex; gap: 28px; justify-content: center; align-items: center; }
    .panel { width: 340px; }
  </style><div class="copy"><h1>${title}</h1><p>${text}</p></div><div class="panels">${panels}</div>`;
}

const promo = (width, height, withShot) => `<style>${base}
  body { width: ${width}px; height: ${height}px; display: flex; align-items: center; padding-left: ${withShot ? 96 : 44}px; }
  .mark { width: ${withShot ? 112 : 64}px; flex: none; } .mark svg { width: 100%; height: auto; display: block; }
  .mark path, .mark circle { stroke-width: 9; }
  .name { font: 800 ${withShot ? 76 : 56}px/1 Syne, sans-serif; letter-spacing: -0.01em; }
  .line { font-size: ${withShot ? 24 : 17}px; line-height: 1.35; color: ${MIST}; margin-top: ${withShot ? 16 : 18}px; max-width: ${withShot ? "20ch" : "none"}; white-space: ${withShot ? "normal" : "nowrap"}; }
  .brand { display: flex; flex-direction: column; gap: ${withShot ? 28 : 0}px; }
  .row { display: flex; align-items: center; gap: 18px; }
  .frame { position: absolute; left: 600px; top: 64px; width: 980px; height: 560px; border-radius: 14px 0 0 0; }
</style><div class="brand">${withShot
    ? `<div class="mark">${glyph}</div><div><div class="name">Rove</div><div class="line">A browser agent on the model you choose.</div></div>`
    : `<div class="row"><div class="mark">${glyph}</div><div class="name">Rove</div></div><div class="line">A browser agent on the model you choose.</div>`}</div>
  ${withShot ? `<div class="frame window">${browserWindow({ ...LYZR, side: 340 })}</div>` : ""}`;

const browser = await chromium.launch({ channel: "chromium", headless: true });
async function render(html, width, height, file, transparent = false, scale = 1) {
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: scale });
  await page.setContent(`<!doctype html><meta charset="utf-8">${html}`, { waitUntil: "domcontentloaded" });
  await page.evaluate(() => Promise.all([...document.images].map((image) => image.decode())));
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: file, omitBackground: transparent });
  await page.close();
}
for (const [index, screen] of screens.entries())
  await render(screenHtml(screen), 1280, 800, path.join(out, `screenshot-${index + 1}.png`));
await render(`<style>${base}
  body { width: 1600px; height: 900px; background: linear-gradient(135deg, #d7e3d4, #eef1e4 55%, #f4efe6); display: flex; align-items: center; justify-content: center; }
  .frame { width: 1500px; height: 800px; }
</style><div class="frame window">${browserWindow({ ...LYZR, side: 470 })}</div>`, 1600, 900, path.join(images, "hero.png"), false, 2);
await render(promo(440, 280, false), 440, 280, path.join(out, "promo-small.png"));
await render(promo(1400, 560, true), 1400, 560, path.join(out, "promo-marquee.png"));
const icon = `<style>* { margin: 0; } html, body { background: transparent; } svg { display: block; width: 96px; height: 96px; margin: 16px; }</style>${svg}`;
await render(icon, 128, 128, path.join(out, "icon-128.png"), true);
fs.copyFileSync(path.join(out, "icon-128.png"), path.join(root, "extension-src", "icons", "128.png"));
await browser.close();
console.log("wrote", fs.readdirSync(out).filter((name) => name.endsWith(".png")).join(", "));
