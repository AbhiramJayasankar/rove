# Chrome Web Store submission

Everything needed to list Rove in the Chrome Web Store: the package, the images, and the text for each field of the developer dashboard, ready to paste.

## Steps for the publisher

1. **Developer account.** At https://chrome.google.com/webstore/devconsole, sign in with the Google account that will own Rove (the account's email cannot be changed later), accept the developer agreement and pay the one-time registration fee (US$5).
2. **Account settings.** Turn on 2-Step Verification for that Google account (required to publish), set a publisher name, and verify the contact email.
3. **Trader declaration.** Choose trader or non-trader. A free extension with no business behind it is usually non-trader; a trader must show an address and phone number to EU users.
4. **New item.** Upload `release/rove-<version>-webstore.zip` (from the GitHub release, or `npm run package:store`).
5. **Store listing tab.** Paste the text below and upload the images from this folder.
6. **Privacy practices tab.** Paste the single purpose and each permission justification, answer "No" to remote code, tick the data types listed below, tick the three certifications, and paste the privacy policy URL.
7. **Distribution tab.** Free, Public, all regions.
8. **Submit for review.** Broad host permissions and the debugger permission mean an in-depth review: a few days, sometimes a few weeks. Once approved you have 30 days to publish (or tick "publish automatically" when submitting).
9. **Live since December 2026:** https://chromewebstore.google.com/detail/rove/knjpfjicodongpnblahiajkfkdlmlhpj (ID `knjpfjicodongpnblahiajkfkdlmlhpj`).

Updates: bump the version, run `npm run package:store`, upload the new zip under **Package > Upload new package** of the same item, and submit it for review.

## Package

```
npm run package:store
```

This writes `release/rove-<version>-webstore.zip`, which differs from the GitHub zip in three ways:

- `manifest.json` is at the root of the zip, as the store requires, and has no `key`. The store gives Rove its own ID and signs it.
- No source maps.
- No "Run page script" (`browser_evaluate`) or "Run browser command" (`browser_cdp`). Both run code or raw commands the model writes, so the store could count them as remotely hosted code. The bundler drops their code, and the packaging script refuses a build that still has them. The GitHub build keeps them, off until the user turns them on.

The script builds the store variant, zips it, then rebuilds the normal `extension/` folder.

A store install has a different extension ID. Settings > Connected apps adds `ROVE_EXTENSION_ID=<its ID>` to the MCP command it shows, and "Save the script" copies `rove-mcp.mjs` to Downloads/Rove/mcp/, because a store install's folder lives inside the Chrome profile and changes with every update.

## Images

Made by `node scripts/store-assets.mjs`. Screenshots 1 and 4 and the README's top picture show Rove's panel on a turn of a real run (the person's prompts reworded) and a screenshot Rove took of the page, with other people's names and addresses and the account details on each page removed. Screenshots 2 and 3 replay a real run with sub-sessions in the current panel (`node scripts/session-screenshots.mjs`). Screenshot 5 uses the demo pictures from `node scripts/readme-screenshots.mjs`.

| Field | File | Size |
|---|---|---|
| Store icon (also `icons/128.png` in the package) | `icon-128.png` | 128x128, 96 px artwork, 16 px clear on each side |
| Screenshots | `screenshot-1.png` to `screenshot-5.png` | 1280x800; 1 to 4 are real tasks (sources in `docs/images/real/`, names and addresses removed) |
| Small promo tile | `promo-small.png` | 440x280 |
| Marquee promo tile (optional) | `promo-marquee.png` | 1400x560 |

## Store listing tab

**Name** (from the manifest): Rove

**Summary** (the manifest's `description`, 128 of 132 characters):
A browser agent that reads, clicks and types in your tabs, using the AI model and API key you choose. No Rove account or server.

**Category:** Productivity > Tools (or Workflow & Planning)

**Language:** English

**Homepage URL:** https://github.com/AbhiramJayasankar/rove

**Support URL:** https://github.com/AbhiramJayasankar/rove/issues

**Description:**

```
Rove is a browser agent: tell it what you want in plain words, and it does it in your Chrome tabs with the AI model you choose.

Give it whole jobs, not just one click:
• Turn a meeting transcript into a follow-up email: it finds the recipients in Gmail, drafts the mail, has Gemini polish it, and leaves it in Drafts for you to send.
• Research a purchase across several tabs of search results, product pages and reviews, and get a comparison.
• Build and test an AI agent in a web app, following its docs, and add an MCP server to it.
• Compare several things at once: Rove can split a job over sub-sessions that work side by side, each in its own tab, and put their results together.

It reads the page, clicks, types, scrolls, opens tabs and fills in forms the way you would, and answers in Chrome's side panel. Every step is listed with what it saw, so you can check its work.

You stay in charge
• Ask before every action, only before risky ones, or never.
• Block sites, or set them to ask first.
• Send a message while a task runs to steer it, or stop it at any time.
• See every session and the tabs it works in, in one list.

Your model, your key
• Works with OpenAI, OpenRouter, Google Gemini, Groq, DeepSeek, a model on your own computer, or any OpenAI-compatible endpoint.
• The model picker shows each model's context size, prices and whether it can see images.
• No Rove account and no Rove server: your settings, keys and chats stay in your Chrome profile. The text and screenshots of the pages a task works on go to the model service you set up, and Rove tells you so before you connect it.

More
• Scheduled tasks that run by themselves and notify you when they finish.
• Long chats are compacted automatically, or with /compact.
• Optional web search (Tavily, Exa, Parallel or Gemini) and voice input.
• Lets apps such as Claude Code use your browser through MCP, on this computer only, if you turn it on.
• English, Simplified Chinese and Traditional Chinese.

Rove uses Chrome's debugger to operate the tabs a task works in; Chrome shows a bar while it is attached. It needs an API key from a model provider (or a local model server).

Open source: https://github.com/AbhiramJayasankar/rove
```

## Privacy practices tab

**Single purpose description:**

```
Rove carries out tasks the user asks for in their Chrome tabs (reading pages, clicking, typing and navigating) using an AI model endpoint the user configures, and shows the steps and answer in the side panel.
```

**Permission justifications** (one field each):

| Permission | Justification |
|---|---|
| debugger | Rove operates the tab a task works in through the Chrome DevTools Protocol: it reads the page's structure, takes screenshots of the tab (also when it is in the background), sends the clicks, key presses and scrolls the task needs, and handles page dialogs. It attaches only to tabs the user picked for a task or that the task opened, detaches when the task ends, and Chrome shows its "is debugging this browser" bar meanwhile. |
| tabs | To list the user's tabs in the tab picker, open, switch to and close tabs for a task, and read a tab's title and address so the model knows where it is. |
| tabGroups | Tabs a task (or a connected app) opens are put in a named tab group, so the user can see which tabs Rove is working in. |
| storage | Saves the user's settings, site rules, API keys and schedules in the Chrome profile. |
| unlimitedStorage | Chat history, including the screenshots and page text of each step, is kept locally in IndexedDB and can grow past the default quota. |
| downloads | The download tools list and cancel downloads a task started and save files when the user asks; Settings also saves a copy of Rove's MCP script. |
| sidePanel | Rove's interface is Chrome's side panel. |
| alarms | Starts scheduled tasks the user created at their set times, and checks every 30 seconds for a local MCP app when the user turned that on. |
| notifications | Tells the user when a scheduled task finishes, fails or needs approval. |
| Host permissions (`http://*/*`, `https://*/*`) | The user decides which sites a task works on, so Rove must be able to read and operate any site the user sends it to (subject to the user's own site rules). It also calls the model, search and transcription endpoints the user enters, which can be any address, including a server on the user's own computer. |

**Are you using remote code?** No, I am not using remote code.

(All JavaScript ships in the package. Page reading and clicking run functions from the package in the page through the debugger. The two tools that would run model-written code are not in the store build.)

**Data usage: what the extension collects.** Rove has no server, so its developer collects nothing. The store counts data sent to any third party, though, and Rove sends the following to the endpoints the user configures, so tick:

- **Website content**: the text and screenshots of pages a task works on go to the user's AI endpoint.
- **Web history**: when a task looks for a tab or a download, the titles and addresses of the open tabs, or of recent downloads, go there too.
- **Authentication information**: the API keys the user enters are sent to the services they belong to.
- **Personal communications**: only if the user points Rove at email or chat pages, whose text then goes to the model. Tick it to be safe; an under-declared form is a rejection reason, an over-declared one is not.

Leave the rest unticked (personally identifiable, health, financial, location, user activity): Rove does not gather these on its own; they reach the model only as part of a page the user asked it to work on, which "Website content" covers.

Rove shows a new user what it sends and asks for an "Agree and continue" before a model can be connected (`src/DataNotice.tsx`), as the store's disclosure rules ask.

**Certify** all three: data is not sold to third parties; not used or transferred for purposes unrelated to the single purpose; not used to determine creditworthiness or for lending.

**Privacy policy URL:** https://github.com/AbhiramJayasankar/rove/blob/main/PRIVACY.md

## Distribution tab

- Payments: free.
- Visibility: Public (or Unlisted to share by link first; review is the same).
- Regions: all.

## Notes for the reviewer (Test instructions tab, if offered)

```
On first use Rove shows what data it sends; press "Agree and continue".

Rove needs an AI endpoint to do anything. To test without a paid account: Settings > Model, choose OpenRouter and a model marked "free", and paste an OpenRouter API key (free to create), or use a free Gemini API key with the Gemini provider. Then open any web page, open Rove from the toolbar (or Alt+Shift+O), pick the tab, and ask something like "find the cheapest item on this page". Chrome shows a "Rove started debugging this browser" bar while a task works in a tab; that is the debugger permission in use.
```
