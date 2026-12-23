# Browser tools and extension contract

The Chrome extension contains both the agent runtime and browser controller. The runtime validates model tool inputs and decides which actions are enabled. All browser action names begin with `browser_`. The reusable controller lives in `extension-src/browser.js`; `extension/` is the generated installable output. Advanced operations may be disabled in the agent's tool configuration.

## Controller integration

Build the extension, load the generated `extension/` directory as an unpacked extension in Chrome's extensions page with Developer mode enabled, and configure the model endpoint in Rove. The complete runtime runs inside Chrome without a companion process.

The browser module exports:

- `prepareRun(tabId?)` selects and attaches the run's target **before the first model request**, returning `{tabId, url, title}`. Active debugger sessions keep the MV3 worker alive. When no target is supplied and no ordinary tab exists, it creates and attaches a blank starter tab; an explicit restricted target is rejected. It does not switch to the target unless `backgroundTabs` is off, and it reports tabs it created to the lease callback (`claimTab(tabId, {created: true})`) so the worker can group them.
- `perform(action, args?)` executes one browser operation and returns its result or throws an actionable error. The caller runs one action at a time in each tab (waits excepted) and owns cancellation.
- `listTabs()` returns the browser's current tab inventory.
- `detachAll()` releases all attached debugger sessions at the end of a run.
- `hasPendingDialogs()` reports whether a tracked JavaScript modal is open, allowing manual operations to retain their debugger until the dialog is handled.
- `recoverSessions()` is a startup-only cleanup after persisted interrupted runs are marked failed. It discovers attached page targets, attempts caller-scoped debugger detachment, and returns `{detached}`. Run it before accepting new tasks or listing targets; never invoke it during an active task.
- `setNotifier(callback)` registers a callback receiving `(event, data)`. `tabs` delivers an array of tab records; `browser_notice` delivers `{event: "dialog" | "detached" | "error", tabId?, ...details}`.

```js
import {prepareRun, perform, detachAll, setNotifier} from './browser.js';

setNotifier((event, data) => recordBrowserEvent(event, data));
const target = await prepareRun(selectedTabId);
try {
  // Start model requests only after the target is attached.
  const snapshot = await perform('browser_snapshot', {tabId: target.tabId});
  // Supply snapshot to the agent and dispatch its validated browser actions.
} finally {
  await detachAll();
}
```

Dialog notices include `dialogType` and a bounded `message`; detach notices include `reason`. `dialog_closed` notices indicate when a manual modal session may be released. Notification failures do not interrupt browser event handling. The controller contains no model configuration, credentials, UI messaging, runtime bootstrap, or service-worker alarms. Those are runtime responsibilities.

Forced service-worker termination can leave Chrome's extension-owned debugger session attached even though JavaScript maps were lost. Startup recovery releases those orphaned sessions and never replays the interrupted task. The public target inventory does not identify a debugger's owner, so recovery attempts detachment and ignores ownership errors. Chromium's `DebuggerDetachFunction` resolves a client through `InitClientHost` and `FindClientHost`, which checks both target and calling extension ID; this prevents the cleanup from closing DevTools or another extension's debugger. [Chromium debugger implementation](https://github.com/chromium/chromium/blob/main/chrome/browser/extensions/api/debugger/debugger_api.cc)

## Tabs, frames, and references

Before using a cached debugger attachment, each browser operation probes the root session. If Chrome has disconnected it, Rove clears the stale cache and stops an active task. It does not replay the rejected command. A new task or manual observation acquires a fresh session. A detach notification stops an active task only when the tab the task is working in is lost, or when the user cancels Chrome's debugger banner and `keepGoingOnBarClose` is off. With it on, the task continues and its next action attaches again. A different tab it used earlier, or a command timeout, is reported to the model on its next use instead.

Most tools accept an optional numeric `tabId`. An explicit ID is preferable: without one the bridge uses its last controlled tab, or chooses an active controllable tab. `browser_tabs` returns IDs, titles, URLs, active state, and a `controllable` flag. A tab listed by Chrome is not necessarily controllable.

`browser_snapshot` returns:

```js
{
  tabId, url, title, frameId, text, textOffset, textLength, hasMoreText,
  elements: [{ref, role, name, tag, x, y, width, height, inViewport, states?, disabled?, checked?, value?, href?, options?}],
  elementOffset, totalElements, hasMoreElements,
  frames: [{id, url, name, parentId?}]
}
```

The default snapshot covers the main document. Inspect an iframe by passing its ID as `frameId`. The inventory includes visible interactive elements, inferred roles, accessible labels, selected values, and open shadow roots. Password input values are omitted. This is a DOM-derived snapshot, not a complete accessibility tree.

How the list is made (`snapshotInPage`):

- **Names** are put together the way Chrome does for its accessibility tree: `aria-labelledby`, `aria-label`, every visible label, then a form button's caption, `title` and `placeholder` for a field, or the words in a link, button or card (with the `alt` of pictures, the value of a field and the text of slots and components among them). What is inside a field, editor, list box or slider is its value, not its name. Password values never go into a name.
- **Names Chrome does not give.** A `title` wins over words that are only a sign ("»", "x") or that it repeats with more ("edit" and "Edit section: History"). A control Chrome leaves nameless is named by a tooltip attribute (`data-tooltip`, `data-original-title` and the like), the text it shows although it is hidden from screen readers, `aria-describedby`, a hidden label, or its `name` attribute. Names over 100 characters (240 for fields) are cut with an ellipsis; a query searches the whole name and what an editor or combo box holds. A card is named without what the controls in it say for themselves.
- **Roles.** The first word of `role` that is a real role; otherwise what the element is. Date, time, month, week and colour fields say so, a text field with suggestions is a `combobox`, and a `select` that shows several rows is a `listbox`.
- **States** are fixed words, listed only when they are on: `disabled` (also through an `aria-disabled` part around it), `checked`, `expanded` (also a button whose popover is open), `selected`, `pressed`, `current`, `required`, `invalid`, `mixed`, `readonly`, and `active` for the option a text box's arrow keys are on. No `checked` means not checked. `invalid` includes a field whose value the browser itself would refuse, but not one that is only still empty.
- **Left out:** anything in an inert part (through shadow roots) or a closed `<details>`; everything behind an open modal dialog, or behind one of the page's own making when the page marks the rest `aria-hidden` and it cannot be clicked; an `<a>` without an address that nothing makes clickable; 1-pixel skip links and focus traps; menus faded out with no pointer events; scroll boxes and other containers that only take focus, unless they show the pointing hand or are a widget worked by keyboard (`listbox`, `grid`, `tree` and so on); a wrapper that says the same as the one control in it (the inner one takes over its role and states); and the second of two neighbouring links to the same address when one is only a picture or both read the same.
- **Pop-ups.** `menuitemcheckbox`, `menuitemradio` and `treeitem` count as controls, and so does an entry of a plain list (`li` or `tabindex="-1"`) that has text, its own pointing hand and no control in it.
- **No box of its own.** A link that is empty as far as layout goes, around a picture that floats or is placed by hand, is listed, and its ref is the first thing in it that shows. An `area` of an image map is listed for its address when its picture has loaded; it has no box to click.
- **Order** is the document's when everything fits. When the list is cut, it is: what opened since the last read or is in a menu, list box or dialog in view, then the rest of what is in view, then everything else. Later pages (`elementOffset`) keep the order of the first.

Every element is asked only cheap questions; boxes and styles are read for controls alone. The first read leaves the prepared function in the document (`__roveReader`, in Rove's own world); later reads of it compare the text they were sent with that one and use it, which saves compiling it again. `tests/extension/reading.spec.ts` compares all of this with the reader of 2.15.0 on generated pages and on pages built like real sites, and prints the sizes and times. `tests/extension/names.spec.ts` compares every name, role and state with Chrome's accessibility tree; where Rove differs on purpose, the reason is in `KEPT` in `tests/extension/reading/chrome.ts`.

Snapshots are paginated. `textOffset` defaults to 0 and `textLimit` to 6,000 characters; valid limits are 0–18,000 (0 lists controls only). `textLength` reports the full available text length and `hasMoreText` indicates another text page. Read subsequent pages by incrementing `textOffset` by the previous limit. `elementOffset` defaults to 0 and `elementLimit` to 60; valid limits are 0–200 (0 reads text only). `totalElements` is the complete eligible interactive-element count and `hasMoreElements` indicates another inventory page. Doubles that were left out count towards the limit, so a page of a cut list can hold fewer entries than asked for: continue from `elementOffset` plus the number received, which is what the text says. All offsets are nonnegative integers. Text and element pagination are independent, so a later text page can retain the first element page, or vice versa. Navigation/history snapshots use these same defaults.

An element `ref` is stored in a document-local map in an isolated execution world. It is not an injected DOM attribute or a CSS selector. It keeps working while its element stays in the document, so a query or another pagination page leaves earlier references valid; a new document gets a new prefix, so old references never match there. A reference that is not from the newest snapshot is also refused when its element's name or its row's text has changed, because lists that recycle rows put another item in the same element. **Take a fresh snapshot after navigation.** Pass the same `frameId` when acting on an iframe reference. Stale/disconnected nodes produce an error rather than silently matching a different element.

### What a model and a connected app are sent

The structure above is what the browser layer returns and the journal keeps. A model or an MCP client gets it as compact text (`extension-core/observation.ts`): address, title, frames when there are several, one line per element (`[ref] role "name" state -> link`), then the page's text under an "untrusted" heading. Every string the page controls is quoted or reduced to a plain word, and the page's text always comes last, so page content cannot pass for the lines above it. Keep that property when adding a field.

- An action that opens another page returns that page's snapshot too (Rove's own agent only), for the frame it happened in.
- The automatic screenshot after an action always goes to the activity log. The model is sent it only when the text falls short (`needsPicture`): a mostly visual or nearly empty page, a scroll or drag, coordinates, or no visible change.
- Over MCP, `browser_navigate` returns the address, title and start of the text; `snapshot: true` adds the page.
- Open tabs are one short line each.
- `browser_batch` (MCP only) takes `calls: [{tool, args}]`, up to 20. It runs each through the same checks as a single call and stops at the first that fails or fills a form only partly.
- Site rules follow where an action ends, not only where it started: content from a Block site is withheld, and content from an Ask site is held back until the user approves a call there. This covers redirects, clicks, frames, the page read after a click and the automatic screenshot.

- They are checked where the action meets the page: `perform` looks at the documents in the tab right before acting (`guard.refusal`), including the frame an action names with every frame around it, and a frame under the pointer or holding the keyboard focus. Every result carries the addresses it shows something of (`SEEN_AT`, a symbol that is never recorded or sent), which the callers check before passing it on. An error is replaced when the tab is on a site the rules hold back, since it can quote the page.

**Known gap:** when an allowed page embeds a Block or Ask site in a frame, that frame's text is withheld but a screenshot of the page still shows its pixels.

### Offered tools

Models and MCP clients are offered 18 grouped tools (`extension-core/surface.ts`), which resolve to the actions below before approvals, site rules, validation and dispatch: `browser_tabs` (list, close), `browser_navigate` (`url`, or `direction` for history), `browser_wait_for` (a condition, or `milliseconds`), `browser_fill_form` (an array value for a multiple select) and `browser_webmcp` (list, or call by `name`). The action names below are still accepted.

## Operation reference

| Action               | Arguments                                                                                                       | Result / behavior                                                                                            |
| -------------------- | --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `browser_tabs`       | none                                                                                                            | Tab inventory                                                                                                |
| `browser_navigate`   | `url`, optional `tabId`, `newTab`                                                                               | Navigate or create a tab; returns a snapshot with its `tabId`. In New Tab mode started beside an empty tab, the first `newTab` navigation uses that tab |
| `browser_snapshot`   | optional `tabId`, `frameId`, `textOffset`, `textLimit`, `elementOffset`, `elementLimit`                         | Read a page of selected-document text and interactive elements, with pagination metadata                     |
| `browser_screenshot` | optional `tabId`                                                                                                | `{dataUrl, title, url, tabId}`; viewport JPEG                                                                |
| `browser_click`      | `ref` or numeric `x` + `y`; optional `tabId`, `frameId`, `button`                                               | Scroll ref into view, then native mouse input; button is `left`, `middle`, or `right`                        |
| `browser_hover`      | `ref` or numeric `x` + `y`; optional `tabId`, `frameId`                                                         | Native mouse movement to the target                                                                          |
| `browser_drag`       | `fromRef` or `fromX` + `fromY`, and `toRef` or `toX` + `toY`; optional `tabId`, `frameId`, `toFrameId`, `steps` | Native left-button pointer drag; 1–50 interpolated steps, default 12                                         |
| `browser_type`       | `text`; optional `ref`, `clear`, `submit` (press Enter afterwards), `tabId`, `frameId`                                                             | Focus a ref if supplied; native text insertion. `clear` selects existing content and presses Backspace first |
| `browser_press_key`  | `key`; optional `tabId`                                                                                         | Native keyboard input to the focused element                                                                 |
| `browser_scroll`     | optional `x`, `y`, `deltaX`, `deltaY`, `tabId`                                                                  | Native wheel input; defaults: position 200,200 and deltaY 600                                                |
| `browser_select`     | `ref`, `values: string[]`; optional `tabId`, `frameId`                                                          | Select option values; dispatch input/change events                                                           |
| `browser_wait` | `milliseconds` | Bounded 0–10,000 ms delay; the extension runtime may implement this locally |
| `browser_wait_for` | at least one of `text`, `textGone`, `url`; optional `timeout` (0–20,000 ms, default 10,000), `tabId`, `frameId` | Polls every 250 ms until the text appears, the text is gone and the URL contains the string. Text matching ignores case and runs of spaces. Navigation between polls is tolerated. Returns `{matched, waited, url}`; a timeout is an error naming what was missing. Like `browser_wait`, it holds no slot in the shared command queue |
| `browser_fill_form` | `fields: [{ref, value}]` (1–40); optional `submit` (the ref of a button to press once every field is filled), `tabId`, `frameId` | Text inputs and textareas: native select-all, Backspace and text insertion. Selects: option value, else visible label. Checkboxes, radios and switches (`true`/`false`): a native, hit-tested click only when the state differs. Date, time, colour and range inputs: value setter plus input/change events. A date as `YYYY-MM-DD` in any other field that opens a calendar when pressed (`extension-src/dates.js`): Rove opens it, turns it to the month with its own arrows or selects (at most 40 presses or 10 s), presses the day and reads the field back; a blocked day fails. A plain text field that opens none within 500 ms gets the date in the form its placeholder or pattern asks for, and fails when that does not say whether day or month comes first. Returns per-field `{ref, ok, value \| checked \| selected \| error}`; password values are never echoed. One failing field does not stop the rest. Does not submit |
| `browser_webmcp_tools` | optional `tabId`, `frameId` | Lists the page's WebMCP tools: `document.modelContext.getTools()` (Chrome flag or origin trial) and declarative `<form toolname>` tools with a schema built from named fields (`toolparamdescription`, labels, `required`, select options). `{supported, tools: [{name, description, inputSchema, annotations?, source, autoSubmit?}]}` |
| `browser_webmcp_call` | `name`, optional `input` object, `tabId`, `frameId` | Runs a registered tool through `executeTool` (falls back to a JSON-string input for Chrome before 155) and parses its JSON result, flagging `untrustedContent` when the tool says so. A form tool fills its named fields and submits only when the form has `toolautosubmit`; otherwise it fills and returns `submitted: false`. A tool with `annotations.consequentialHint` always needs approval, whatever the approval mode: Rove reads the page's current list before each call and also asks when it cannot. Over MCP, Rove cannot ask, so the tool description tells the app to |
| `update_plan` | `steps: [{step, status}]` (1–12; status `pending`, `in_progress` or `done`) | Handled by the agent, not the browser: Rove keeps the checklist, and shows it in the system message once the call itself has been dropped or summarized. Not offered to MCP apps |
| `browser_close_tab`  | `tabId`                                                                                                         | Close the permitted tab                                                                                      |
| `browser_history`    | `direction`: `"back"`, `"forward"`, or `"reload"`; optional `tabId`                                             | Checked navigation; returns a new snapshot                                                                   |
| `browser_dialog`     | `accept`; optional `promptText`, `tabId`                                                                        | Handle an already-open JavaScript alert, confirm, or prompt                                                  |
| `browser_upload`     | `ref`, `files: string[]`; optional `tabId`, `frameId`                                                           | Set files on an `<input type="file">` using local paths                                                      |
| `browser_downloads`  | `action`: `"list"` or `"cancel"`; `id` required for cancel                                                      | Last 20 download metadata records or cancel an in-progress download; does not read file contents             |
| `browser_save_file`  | `filename` (bare name ending .md/.txt/.csv/.json/.html) and `content` (up to 1,000,000 characters)             | Saves a text report to Downloads/Rove; folders and other file types are rejected                             |
| `browser_logs` | optional `filter`, `level`, `limit` (1–200, default 50), `sinceLast`, `requestId`, `tabId` | Off by default. The page's console messages, uncaught errors and network requests, one line each; with `requestId`, that response's body. See [Console and network](#console-and-network) |
| `browser_evaluate`   | `code`; optional `args`, `tabId`, `frameId`                                                                     | Execute an async JavaScript body in that page/frame's main world                                             |
| `browser_cdp`        | `method`; optional `params`, `tabId`, `sessionId`                                                               | Send an advanced permitted CDP command                                                                       |
| `web_search` | `query` (1–400 characters); optional `maxResults` (1–10, default 5) | Offered only when **Settings > Search and voice** names a search API. Returns `{provider, query, results: [{title, url, published?, excerpt}]}` with excerpts of at most 1,200 characters; results on sites with a Block rule are dropped and counted in `blockedResults`. Acts on no tab, so it needs none and no screenshot follows it |

Keyboard names include `Enter`, `Tab`, `Escape`, `Backspace`, `Delete`, `ArrowUp`, `ArrowDown`, `ArrowLeft`, `ArrowRight`, `Home`, `End`, `PageUp`, `PageDown`, `Space`, and single characters. Modifiers use `+`, for example `Control+A`, `Meta+A`, or `Shift+Tab`. Complex OS shortcuts and function keys are not implemented.

A `browser_click` on a ref checks the element first: a disabled element (`disabled`, `aria-disabled="true"`, a disabled fieldset) is refused, and after scrolling it into view Rove hit-tests the centre with `elementFromPoint` (through open shadow roots). If something else is on top, it tries eight more points inside the element's visible part; if none reaches the element (or its label), the click fails with the covering element's tag, id, class and text, such as `Element is covered by <div#cookie-banner> ("We use cookies Accept")`, and nothing is clicked. Coordinate clicks are not checked.

`browser_click`, `browser_hover`, `browser_press_key` and `browser_webmcp_call` results carry `pageChange`, which compares the action's document before and after: `navigatedTo` (and the new page is loaded before it is read), `title`, `addedText` (up to 15 lines and 900 characters, then a count), `removedText` (up to 8 lines), and `dialog` when a dialog element opened. When none of these changed, it has only a `note` saying so. It reads `innerText` lines in an isolated world and never touches snapshot refs. Changes inside other frames, in canvases or in styling alone are not seen.

`newControls` lists up to 15 controls that were not there before the action or could not be used, with their refs: an opened menu, a button a form enabled. `scrolledTo` replaces `navigatedTo` when only the part after `#` changed and the page shows the same text. `browser_type` and `browser_fill_form` report `newControls` too, and `browser_wait_for` returns the `lines` around the text it waited for.

Wherever a ref is taken, a control can also be given the way a snapshot lists it, as `button "Send order"` or just `"Send order"`. Rove looks for it for up to 3 seconds and refuses when more than one control matches, naming them.

Snapshots carry `siteTools` when the page has `<form toolname>` tools or a `document.modelContext`, pointing the model at `browser_webmcp`.

Click, hover, drag, typing, key, and wheel tools use CDP input instead of calling `HTMLElement.click()`. Explicit pointer coordinates are in the root tab's viewport. A drag's `frameId` identifies its source reference and `toFrameId` identifies its destination; the destination defaults to `frameId`. Keep both drag endpoints in view. This is a native pointer sequence, not a generic HTML5 `DataTransfer` synthesis API. Select uses DOM selection plus the conventional input/change events. There is no automatic retry of a potentially destructive click; inspect the result before repeating it.

Download records contain `{id, url, filename, state, bytesReceived, totalBytes, error?}`. Download listing covers the browser's recent download history rather than just the selected tab and requires Chrome's `downloads` permission. It provides metadata and cancelation, not file reading or a remote file transfer API.

## Custom JavaScript and CDP

JavaScript is a function **body**, not just an expression; `return` and `await` work, and JSON arguments are available as `args`:

```json
{
  "code": "const item = document.querySelector(args.selector); return item ? item.textContent.trim() : null;",
  "args": { "selector": "h1" },
  "tabId": 123
}
```

Return JSON-serializable data. Page exceptions become tool errors. These scripts execute in the page world, so page globals are available; snapshot element maps belong to the separate isolated world and are not available to custom scripts. JavaScript and raw CDP are explicit power tools, not a sandbox for untrusted code.

`browser_cdp` accepts protocol method names such as `DOM.getDocument`. Chrome restricts available domains. Rove additionally rejects raw `Target.*`, `Browser.*`, and `Page.navigateToHistoryEntry` commands; use its tab/history tools instead. `Page.navigate` receives URL checks. Child CDP session IDs are advanced transport identifiers, distinct from frame IDs.

## Console and network

`browser_logs` is off until the user turns on "Read console and network" in Settings > Tools. It is meant first for connected apps that build or test a site, and Rove's own agent can use it too. The collector is `extension-src/pagelogs.ts`; `browser.js` only calls it when a session starts or ends, on each debugger event, and for the action itself.

```
tabId: 12
url: https://app.example.com/orders
5 of 5 entries, oldest first.
page logs, untrusted:
[r1] GET 200 /orders document 4.1 KB 32 ms
warning "cart is stale" x3 at /app.js:10:5
[r7] POST 500 /api/orders?page=2 fetch 1.2 KB 134 ms
[r8] GET failed https://cdn.example.org/a.js script (net::ERR_NAME_NOT_RESOLVED) 20 ms
uncaught "TypeError: order is undefined" at load /app.js:3:7 < /app.js:21:1
```

- **What is listed.** Console calls from the page's own scripts (repeats are counted, not repeated), uncaught errors and rejected promises, Chrome's own warnings about the page (CSP, CORS, deprecations), and requests over HTTP, WebSocket and `file:`. Sizes are bytes on the network; `cached` replaces them for a cached file. Addresses on the page's own origin are shortened to their path. Other extensions' scripts and Rove's own are left out.
- **Choosing.** `filter` is text in the line, whatever its case. `level` is that severity or worse; a failed request or a 4xx or 5xx status is an error, a cancelled one is not. The newest `limit` lines are returned, oldest first, up to 16,000 characters. `sinceLast` returns what is new or changed since the last call on that tab, so a request that has finished meanwhile is listed again; it is one marker per tab, shared by everyone who reads it.
- **Bodies.** Nothing is fetched until a `requestId` is given. A body is redacted whole and then cut at 16,000 characters. Images and other binary files are named, not shown. Chrome keeps bodies up to 2 MB each and 10 MB in total, for the current page only. It does not keep the document of a frame from another site (measured in Chromium: neither the page's session nor the frame's has it, because Rove does not pause a page to attach); the requests that frame makes once it has loaded can be read.
- **When it collects.** Only while the tool is on and Rove's debugger is attached to the tab. Each tab keeps its newest 300 messages and 300 requests, in memory only; a new page, a detach or switching the tool off drops them. Turning the tool on works for a tab that is already attached, from the next action; turning it off reaches attached tabs at once, idle ones too. Chrome repeats the console messages a page logged before Rove attached, but not its requests: the result then says to reload.
- **Site rules.** Each entry belongs to the site of the frame it came from, the address it went to and the script that logged it. After a redirect, every address the request went through before counts too, because the site before wrote the next one. If any of them is a Block site, or an Ask site other than the one this call was approved for, the entry is left out and its body is refused. The result says how many were left out, a number that does not change with `filter`. Where Chrome does not name the frame (a WebSocket, a browser warning), the entry counts as belonging to every frame in that process. The page itself goes through the same checks as any other result.
- **Untrusted.** Characters nobody can see (text direction marks, zero-width characters, Unicode tags) are removed. Message text is quoted on one line, addresses cannot contain a space or line break, and a body comes last under its own heading. Text that reads like instructions to an agent gets the usual warning.

### Sharing Chrome's Network events

`Network.enable` and `Network.disable` go through `extension-src/network.ts`, never straight to Chrome: a plain disable from one user would silence the other. `browser.js` holds the one instance, `network`, and each user takes a claim on a tab's session (leave `sessionId` out for the page itself):

```js
const release = await network.acquire(tabId, sessionId);
try {
  // Network events arrive in the onEvent listener.
} finally {
  await release();
}
```

The first claim sends `Network.enable`, the last one released sends `Network.disable`. `acquire` rejects, holding nothing, when Chrome refuses. `release` never rejects, can be called twice, and does nothing after a detach, even if the tab has been attached again since. Taking a claim does not make `browser_logs` collect anything.

### What is redacted, and what is not

Redaction happens before anything leaves the collector, so the model, connected apps, the activity log and saved history only ever have the redacted text, and `filter` only matches that. Request and response headers are never kept. Replaced with `[redacted]`:

- values after names such as `authorization`, `cookie`, `password`, `secret`, `token`, `api_key`, `session_id`, `csrf` and `signature`, in JSON (also JSON inside a string), headers, name and value pairs, query strings, form fields and console objects, with names in brackets (`user[password]`) or of two words (`api key`), and percent-encoded or not;
- `Bearer`, `Basic` and similar credentials, JWTs, private key blocks, user names and passwords in addresses, and the token formats of common services (GitHub, OpenAI, AWS, Google, Slack, Stripe and others);
- any other run of 25 or more characters that mixes letters, digits and capitals the way random strings do.

It works on how text looks, so it can miss: a short secret with nothing beside it that names it; a secret made only of letters or only of digits under a neutral name (a PIN, a card number, a passphrase in a sentence); a UUID or a 24-character record ID used as a secret; a name in another language or an unusual abbreviation; and a secret that the page split, encrypted or encoded in another way than percent signs. It does not look for personal data: names, emails, balances and messages in a log or a body are shown as they are. It can also hide a harmless value, such as a long file hash. Turn the tool on for sites where that is acceptable, and use a Block rule for the rest.

## Limits and failure recovery

- Chrome 125+ is required. Debugger permissions produce Chrome's visible permission/control indicators. Opening DevTools, closing a tab, browser policy, or closing the debugging bar (its Cancel and close buttons both detach with `canceled_by_user`) can detach the session. An extension cannot hide the bar; only launching Chrome with `--silent-debugger-extension-api` does.
- Rove refuses its own extension pages, Chrome internals, and Chrome Web Store pages. It also rejects snapshots/evaluation of an embedded Rove extension frame. Ordinary localhost sites remain controllable. Advanced JavaScript is deliberately powerful and can initiate navigation; subsequent operations still check the resulting target.
- Same-process iframe coordinates are adjusted using the embedding frame. Out-of-process iframes have child sessions; native pointer targets are translated through their embedding frames to the root viewport. Deeply nested/transformed frame geometry requires testing against the target site; use fresh frame snapshots when an interaction fails.
- Open shadow roots are traversed. Closed shadow roots, canvas-only controls, inaccessible inputs, browser menus, OS dialogs, browser authentication prompts, and CAPTCHA challenges are not universally covered.
- Screenshots capture the viewport rather than an arbitrarily large full-page image. Vision support depends on the configured model endpoint.
- Uploads require an actual file-input reference and accessible local files. A hidden upload input may need a custom script or advanced DOM/CDP inspection. This does not operate the OS file picker.
- Stop prevents the agent from scheduling further actions. An action already dispatched to Chrome may finish; actions are not rolled back. After a protocol timeout or debugger detachment, inspect browser state before retrying.
- A navigation waits up to roughly 12 seconds for load completion; highly dynamic pages may need another snapshot or a bounded wait. A failed frame/context/ref should be rediscovered, not guessed.
- In a background tab, Chrome closes a JavaScript dialog by itself almost at once (as a cancel). Rove records that, and a `browser_dialog` call that arrives after it returns `{armed: true, note}` instead of failing: the next dialog of the same type on that tab within two minutes is answered at once with the given `accept`/`promptText`, so the model repeats the action that opened it.
- If an action opens a JavaScript dialog, Rove reports an actionable tool error and leaves the dialog visible. Use `browser_dialog` next; the pending native input or script may complete after it is handled. This prevents the serial command queue from deadlocking on a modal.

## Focused snapshots and coordinates

Snapshots accept `query` (case-insensitive accessible-name/link match) and `viewportOnly`. Pagination offsets apply to the filtered set. Purely structural roles such as group, text and main are not listed as interactive unless independently focusable. Each element includes `inViewport`; links include `href`. Snapshot and screenshot results include viewport width/height, `devicePixelRatio`, and the CSS coordinate space.

A tab that a page opens while the task acts on it (a `target=_blank` link, `window.open`) belongs to the task at once: the worker leases it to the run, binds the side panel there to the chat and adds it to the run's tab group (unless the page put it in one of the user's own groups). The result of the action that opened it, or of the next action on the same tab, lists it as `openedTabs: [tabId]`. Chrome often reports no opener for such tabs, so a non-empty tab created in the same window during the action or within 2 seconds after it counts; reads, screenshots and navigation of the tab itself never claim tabs, and empty tabs (Ctrl+T) stay the user's.

New Tab mode (`tabId: null`) can name the empty tab it was started from (`reuseTabId`, sent by the side panel). If that tab still shows Chrome's New Tab page or `about:blank` and no other task holds it, the run's first `browser_navigate` with `newTab: true` moves it to `about:blank` (Chrome lets no debugger into its New Tab page), attaches and navigates there instead of opening another tab. It is not moved into Rove's tab group, since it is the user's tab. Later `newTab` navigations open new tabs as usual.

A screenshot reports the actual JPEG dimensions as `imageSize`, read from its encoded header. `captureBounds` describes the captured rectangle in viewport CSS pixels (`x`, `y`, `width`, `height`) and its document origin (`pageX`, `pageY`). Map an image-pixel point to pointer coordinates using `x = captureBounds.x + imageX * captureBounds.width / imageSize.width` and the equivalent formula for `y`. Do not infer this mapping from page `devicePixelRatio`: Chrome emulation can give the page and debugger capture different scales. A screenshot of a tab in front uses an explicit clip of the current viewport, including its scroll offset, so it follows any viewport emulation. A hidden tab (background mode) is captured without a clip: in Chrome 157 a clip at the scroll offset of a scrolled hidden tab left that tab black or blank when the user switched to it, for as long as the debugger stayed attached. Without another debugger emulating the viewport, the unclipped image is the same viewport at the same scale, and both report the same `captureBounds`. Explicit pointer coordinates outside the CSS viewport fail with an actionable error. References remain preferable: the extension scrolls and remeasures their centre at dispatch time.
