// Chrome Web Store images, made from the README screenshots in docs/images (refresh those first with
// scripts/readme-screenshots.mjs) and the icon in extension-src/icons/rove.svg.
//   node scripts/store-assets.mjs
// Writes docs/webstore/: screenshot-1..5.png (1280x800), promo-small.png (440x280), promo-marquee.png
// (1400x560) and icon-128.png, and extension-src/icons/128.png: the 128 icon is drawn at 96 px with 16 px
// of clear space on each side, as the store asks.
import { chromium } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(new URL("..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));
const images = path.join(root, "docs", "images");
const out = path.join(root, "docs", "webstore");
fs.mkdirSync(out, { recursive: true });
const data = (file, type = "image/png") => `data:${type};base64,${fs.readFileSync(file).toString("base64")}`;
const shot = (name) => data(path.join(images, name));
const svg = fs.readFileSync(path.join(root, "extension-src", "icons", "rove.svg"), "utf8");
const glyph = svg.replace(/<rect[^>]*\/>/, ""); // the route mark without its tile

const SAGE = "#536448", DEEP = "#3e4c35", PAPER = "#fcfcf9", MIST = "#dfe6d8";
const fonts = `
  @font-face { font-family: Syne; src: url(${data(path.join(root, "public/fonts/syne.woff2"), "font/woff2")}); font-weight: 400 800; }
  @font-face { font-family: Commissioner; src: url(${data(path.join(root, "public/fonts/commissioner.woff2"), "font/woff2")}); font-weight: 100 900; }`;
const base = `${fonts}
  * { box-sizing: border-box; margin: 0; }
  body { background: ${SAGE}; color: ${PAPER}; font-family: Commissioner, sans-serif; overflow: hidden; }
  h1 { font: 700 44px/1.08 Syne, sans-serif; letter-spacing: -0.01em; }
  p { font-size: 19px; line-height: 1.45; color: ${MIST}; max-width: 30ch; }
  .frame { border-radius: 14px; overflow: hidden; background: ${PAPER}; box-shadow: 0 24px 60px rgba(30, 38, 26, 0.45); }
  .frame img { display: block; width: 100%; }`;

// Captions say what a person gets, in their words; the picture shows the real extension.
const screens = [
  {
    // The page and the panel side by side.
    title: "Ask in plain words. Rove does it in your tab.",
    text: "It reads the page, clicks and types like you would, and answers in the side panel.",
    layout: "wide", images: ["hero.png"],
  },
  {
    title: "Every step is there to check.",
    text: "Each click, read and screenshot is listed with what it found. Light or dark.",
    layout: "pair", images: ["panel-activity-light.png", "panel-activity-dark.png"],
  },
  {
    title: "Nothing happens until you say so.",
    text: "Ask before each action, only for risky ones, or never. Block or allow sites.",
    layout: "single", images: ["panel-approval.png"],
  },
  {
    title: "Your model, your key.",
    text: "OpenAI, OpenRouter, Gemini, Groq, a local server or any OpenAI-compatible endpoint. Prices and limits at a glance.",
    layout: "single", images: ["model-picker.png"],
  },
  {
    title: "No Rove account. No Rove server.",
    text: "Settings, keys and chats stay in this Chrome profile. Requests go only to the endpoints you choose.",
    layout: "single", images: ["settings-overview.png"],
  },
];

function screenHtml({ title, text, layout, images: files }) {
  if (layout === "wide")
    return `<style>${base}
      body { width: 1280px; height: 800px; padding: 56px 0 0 80px; }
      h1 { max-width: 19ch; } p { margin-top: 16px; }
      .head { display: flex; gap: 56px; align-items: end; padding-right: 80px; }
      .head p { margin: 0 0 6px; max-width: 36ch; }
      .frame { position: absolute; left: 80px; top: 230px; width: 1120px; height: 600px; border-radius: 14px 14px 0 0; }
      /* hero.png is a window on a backdrop; show only the window (x 100..3095 of 3200, from y 100). */
      .frame img { width: ${(1120 * 3200 / 2995).toFixed(1)}px; max-width: none; margin: ${(-1120 * 100 / 2995).toFixed(1)}px 0 0 ${(-1120 * 100 / 2995).toFixed(1)}px; }
    </style><div class="head"><h1>${title}</h1><p>${text}</p></div>
    <div class="frame"><img src="${shot(files[0])}"></div>`;
  const panels = files.map((file) => `<div class="frame panel"><img src="${shot(file)}"></div>`).join("");
  return `<style>${base}
    body { width: 1280px; height: 800px; display: grid; grid-template-columns: 440px 1fr; padding-left: 96px; }
    .copy { align-self: center; } .copy p { margin-top: 20px; }
    .panels { display: flex; gap: 28px; justify-content: center; align-items: center; }
    .panel { width: ${layout === "pair" ? 340 : 380}px; }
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
  .frame { position: absolute; left: 640px; top: 60px; width: 900px; border-radius: 14px 0 0 0; }
</style><div class="brand">${withShot
    ? `<div class="mark">${glyph}</div><div><div class="name">Rove</div><div class="line">A browser agent on the model you choose.</div></div>`
    : `<div class="row"><div class="mark">${glyph}</div><div class="name">Rove</div></div><div class="line">A browser agent on the model you choose.</div>`}</div>
  ${withShot ? `<div class="frame"><img src="${shot("hero.png")}"></div>` : ""}`;

const browser = await chromium.launch({ channel: "chromium", headless: true });
async function render(html, width, height, file, transparent = false) {
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
  await page.setContent(`<!doctype html><meta charset="utf-8">${html}`, { waitUntil: "domcontentloaded" });
  await page.evaluate(() => Promise.all([...document.images].map((image) => image.decode())));
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: file, omitBackground: transparent });
  await page.close();
}
for (const [index, screen] of screens.entries())
  await render(screenHtml(screen), 1280, 800, path.join(out, `screenshot-${index + 1}.png`));
await render(promo(440, 280, false), 440, 280, path.join(out, "promo-small.png"));
await render(promo(1400, 560, true), 1400, 560, path.join(out, "promo-marquee.png"));
const icon = `<style>* { margin: 0; } html, body { background: transparent; } svg { display: block; width: 96px; height: 96px; margin: 16px; }</style>${svg}`;
await render(icon, 128, 128, path.join(out, "icon-128.png"), true);
fs.copyFileSync(path.join(out, "icon-128.png"), path.join(root, "extension-src", "icons", "128.png"));
await browser.close();
console.log("wrote", fs.readdirSync(out).filter((name) => name.endsWith(".png")).join(", "));
