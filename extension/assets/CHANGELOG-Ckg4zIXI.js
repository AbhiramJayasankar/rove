const e=`# Changelog

Rove follows [semantic versioning](https://semver.org). The version lives in \`package.json\`; the build copies it into the extension manifest and the app.

## 2.21.1 - 2026-12-27

### Changed
- **Rove is in the Chrome Web Store.** The README links to it and explains how to install it from there, how it differs from the GitHub version, and how to move your settings between the two.

## 2.21.0 - 2026-12-27

### Added
- **Cache hits and misses for every step.** Each reply in the list of actions and in the trace shows how much of its input came from the service's cache. When the service read something again that this chat had already sent, that amount stands beside it in color, so you see exactly where a miss happened. New text is not counted as a miss, nor is the rounding of services that keep a chat in blocks; hover to see both numbers.

## 2.20.0 - 2026-12-27

### Added
- **Cache hit rate in the context menu.** The ring next to the message box now shows how much of a chat's input the service read from its cache.
- **Clear titles for everything Rove did, and how long it took.** The trace and the list of actions name the button, field, page or search, for example *Click "Add to cart"* or *Read page: Amazon.in*, with the tool's own name beside it. Next to the title is the time the tool or the model needed, without the time spent waiting for your approval. This works for older chats too, and the trace filter finds these titles.

### Changed
- **More of each chat comes from the service's cache.** Services that run on many machines are told which requests belong to the same chat, so they reach the machine that has already read it. Rove does this only where the service documents it: OpenRouter, OpenAI, Azure OpenAI, xAI, Fireworks, Together, Cerebras, Mistral, Moonshot and DeepInfra. What is sent is the chat's own random ID.
- **The check of a finished answer is asked at the end of the chat,** which the service has already read, instead of in a separate request that it reads from the start. In very long chats, where that would cost more, it stays separate.
- Qwen models on OpenRouter get the cache marks they need to reuse a chat.

### Fixed
- Cached tokens are now counted for services that report them under other names.

## 2.19.6 - 2026-12-27

### Changed
- **Long tasks reuse much more of what the model has already read.** Rove kept only the newest four pictures and took older ones out one by one. Each time, the service had to read everything after that picture again. Now nothing that was sent changes until the chat is compacted. Pictures stay until they pass 25 MB; then the oldest go at once, down to 15 MB.
- **Compacting is faster.** The summary is asked for at the end of the chat, which the service still has in its cache, instead of sending the whole history again in another form. For online services it is prepared in the background, so the task rarely waits for it. The newest steps stay in full beside it, not only the last one.
- The plan and the tools for other sessions no longer change the start of a chat halfway through.
- An answer may use all the room a request leaves, so a chat holds more before it is compacted.

### Fixed
- When a service refuses a request for its size or its number of pictures, Rove sends fewer pictures, remembers the limit for that chat and carries on. It used to stop with an error.
- A chat that is too long for a llama.cpp server is recognized as such and compacted, instead of failing.

## 2.19.5 - 2026-12-27

### Fixed
- **Local models get the reasoning levels they accept.** Rove offered Off and High for every thinking model on a llama.cpp server, and one that knows only other levels answered "High" with an error. The menu now shows the levels the model's own chat template lists.
- A model on a llama.cpp server is shown by its name instead of the whole path of its file, and stays chosen when the server gives its only model another name.

## 2.19.4 - 2026-12-24

### Added
- **Rove says what it sends before you connect your first model:** what goes to your model's service, what goes to search and voice services, and that its developer gets nothing. The privacy policy now also names the titles and addresses of open tabs and recent downloads.

### Fixed
- Tables in answers no longer break the names in their first column in the middle of a word.

## 2.19.3 - 2026-12-23

### Fixed
- **Site rules cover lists too.** Tabs and downloads of a blocked site no longer appear when the model lists them, and those of a site set to Ask show only the site until you allow it. The optional browser commands and console log follow the rules in every frame.
- **Typing goes only where it was meant to.** If a page moves the focus elsewhere, nothing is typed and the model is told.
- **Naming a control picks the right one:** "Save" no longer means a longer name that starts with it.
- Forms: a value that a date, time, color or range field refuses leaves the old one in place, amounts that a field formats count as filled, and controls that are disabled through what is around them are noticed.
- Keys: punctuation, \`+\` and Shift with letters arrive as from a keyboard, and Select all works on a Mac.
- Long tasks: a context limit named by the provider no longer costs the task its pictures, the plan stays in the request it belongs to, and cached and reasoning tokens of Vertex AI are counted.

## 2.19.2 - 2026-12-23

### Fixed
- **Results and messages between sessions could get lost** when two arrived at almost the same moment, or when a very short session ended before its start was through. A main session then waited for a result that never came. Each one now arrives, and only once.
- A finished session could go on being shown as working, and was then never set going again by a result.
- A session that Chrome interrupted stays in the list until you have seen it.
- A sub-session stopped at the very moment it starts really stops.

## 2.19.1 - 2026-12-23

### Fixed
- Sub-sessions and separate ones are numbered apart: s1, s2 and x1, without gaps.
- The model is told what waiting for another session does, so it uses it instead of keeping the order by hand.

## 2.19.0 - 2026-12-23

### Added
- **Sessions that work together.** Ask Rove to split a job, and the main session starts **sub-sessions**: each has its own tab, stands under it in the list, and sends its result back, also after the main one has finished. You can open and steer any of them. Ask for something unrelated and it starts a **separate session** that stands alone and keeps its answer.
- They write to each other while they work, and a message sets a finished session going again. A sub can wait for others ("start s3 after s1") and gets their results. More than five at once wait in line, also through a restart of Chrome.
- **Earlier sessions:** "find the session about microphones and tell it to check the price again" works. Rove looks through your sessions, reads what was said (not the clicks and pages, unless it needs them) and writes to the one you meant.
- **Cards in the chat** show where each sub stands, and what it asks can be allowed or denied right there. A started session says whose work it is.
- **Settings > Orchestration:** a switch that turns all of this off, so that a small model is sent none of these tools, and three limits: at the same time (5), started for one message of yours (12), restarts by messages (12).
- **You stay in charge.** A started session asks for approval at least as often as the one that started it. What another session writes never counts as your yes. Stopping a session stops its subs, and one you stopped is left alone.

### Fixed
- A message sent just as a task ended could go to another chat if you had switched meanwhile, and pressing Enter twice could send it twice.
- Restarting Rove for a new version asks about unsaved settings first, and waits for what is still being saved. The new version is also noticed when Chrome had put Rove to sleep.
- A tab chip never leads to another site's tab that got the same number.
- Calls of one reply without ids are kept apart by their names.

## 2.18.0 - 2026-12-23

### Added
- **Sessions at a glance.** A panel at the top lists every session that works or has finished, with its state, how long it has been at it, and the tabs it works in; the tab in use is marked. Press a tab to bring it up, or to open it again after it was closed. A session that another one started stands under it. The panel folds into one line.
- With a single session on screen, its tabs stand above the chat while it works.

### Changed
- A panel that stays open notices a new version of Rove within a minute, and offers to restart.
- Finished sessions stay in the list after you have opened them, until you dismiss them. The five newest you have looked at are shown; the history keeps all.

### Fixed
- **Gemini tasks failing with "HTTP 400: Request contains an invalid argument".** When Gemini made two calls in one reply, Rove joined them into one that made no sense, and Gemini refused the rest of the task. They are kept apart now, and chats that already hold such a call can go on.
- **The same answer twice.** Rove's check of a long answer saw only its first 4,000 characters, called it cut off and asked for it again. It sees the whole answer now. When a check does lead to a new answer, the first one is folded away under it.

## 2.17.0 - 2026-12-23

Talk to Rove while it works, let one task start another, and see at a glance what has finished. Underneath, tasks take fewer steps: on our 45 benchmark tasks 16% fewer model requests and 28% fewer input tokens than 2.16, and clicks are checked much more strictly.

### Added
- **Send messages while a task runs.** Enter sends one right away: Rove takes it into account at its next step and carries on. Alt+Enter, or the button beside it, leaves one for when the task is done; it then goes on by itself. Waiting messages stand above the message box, where you can send them now or take them back.
- **Stop, add something, and Rove carries on** with the task it was doing instead of treating your message as a new one. Messages it had not got to come back to the box.
- **A task can start another one.** Ask for it ("carry on, and start a separate task that compares the desks") and it runs in a chat and a tab of its own. A started task cannot start more, and asks before anything that buys, sends, posts or deletes.
- **Finished tasks stay in the row at the top** until you open them or dismiss them, also after Chrome restarts. Up to five tasks run at once, instead of three.
- **Scroll until found:** \`browser_scroll\` with \`until\` goes on until a row holds all the given words, also in lists that load as they go, and returns that row with its buttons.
- **Searching a page's text:** a \`query\` in \`browser_snapshot\` finds text lines as well as controls. A negative \`textOffset\` reads a page from its end.
- **Several keys in one call,** such as \`ArrowDown*3 Enter\`.
- **Dates in one step:** \`browser_fill_form\` takes a date as \`2027-02-27\` and works the site's own calendar with it, turning months, using year menus and pressing "Apply" where needed. It checks what the field shows afterwards, names the free days when a day is blocked, and types the date in the form a text field asks for.
- **New versions load by themselves.** After you put a newer version in Rove's folder, Rove restarts with it as soon as it has nothing to do and no Rove page is open. With one open, it shows a "Restart Rove" button instead. A version that asks for more permissions always waits for you.

### Changed
- **Results say what an action did, so the model need not look again.** Controls that changed come with their refs and states, not only new ones; "Searching…" is waited out for up to 3 seconds; a form that comes back to its own address counts as a new page; a wait, an answered dialog and a scroll report what came of them; a click by coordinates says what it hit.
- **In long tasks a page is not sent again:** a new read names the lines that an earlier one already shows. On long tasks with ordinary pages that is more than half of the input.
- **One set of rules for the model instead of two that repeated each other,** and shorter tool descriptions. A test proves that every tool, option and value can still be reached.
- **The answer check runs only when something is left open:** an action without a visible effect, an error, an unfinished plan or many steps.
- **Names, roles and states of controls match Chrome's own accessibility tree,** apart from 27 listed cases where another choice serves a model better.
- A Rove page that shows a chat stays on it when another task starts.

### Fixed
- **Clicks on the wrong thing.** A list that reuses its rows could get a click meant for another item, also when two calls of one reply followed each other; a control clipped by a scrolling box or covered by something around its frame was reported as clicked although nothing was hit; clicks in scaled or rotated frames landed beside the control.
- **Site rules:** the words of a JavaScript dialog, \`blob:\` pages, going back to a blocked page, waiting for text inside a blocked frame, and text left over from a blocked page in a later comparison are covered now.
- A restored backup can no longer pair a saved API key with another address. Changing the connection key for apps drops the old connection at once.
- A task that is stopped while it opens a tab no longer leaves it attached. Rove's own and your new tabs are never taken over by another task. One failed save no longer blocks reading all chats.
- A refusal of the model is shown as its answer instead of being asked for again.

## 2.16.4 - 2026-12-23

Rove got much faster. Until now a click in a background tab took 3 seconds, a screenshot of one 3 to 4 in everyday Chrome, and one slow page held up every other tab. \`docs/verification.md\` has the measurements.

### Changed
- **The panel keeps up in long chats.** With the processor slowed down four times, a key press shows in about 20 ms instead of 350, a chat with 40 turns and 150 screenshots opens in 0.13 s instead of 0.9, and Settings in under 0.1 s instead of 0.25 to 0.45. It looks the same.
- **Clicks, scrolling and dragging in a background tab no longer wait for frames Chrome does not draw.** A click takes about 0.2 seconds instead of 3.
- **Screenshots of background tabs come from Chrome's own stream of the tab**, in about 0.1 seconds instead of 3 to 4. While Rove works in a background tab, Chrome draws it as if it were in front, so menus, animations and lazy content behave as they do when you look at them.
- **Pages are read as soon as they can be.** A slow picture, advert or frame no longer holds Rove up (0.6 seconds instead of 6 in our test), and an app that is still fetching what it shows gets a little longer, so the model does not read an empty shell.
- **A click waits for the answer it asked the site for,** up to 1.8 seconds, instead of reporting that nothing changed.
- **Each tab has its own queue.** A slow page in one task or connected app no longer holds up the others.
- **Tasks need fewer model requests.** Rove opens the address a task names, or reads the page it is about, before the first request. A link that opens a new tab brings that tab's page with it. An action lists the controls it brought up or woke up, with their refs. \`browser_fill_form\` can also press the form's button and \`browser_type\` can press Enter. The model is told to send steps it already knows together, and a task that only read pages skips the answer check.
- **The screenshot for the activity log is taken while the model is thinking.**
- **Reading a big page is 3 times faster, and the model sees more in less text:** icon buttons and links have names, and it can tell what is expanded, selected, pressed, current, required or invalid. Duplicate entries are gone, and what just opened comes first when a list is cut. On 21 pages built like real sites, 205 of 206 controls were listed with the right name and state, up from 104, in 8% fewer characters.
- **Providers can reuse more of each request.** The plan no longer changes the start of the chat, an overfull chat drops several old steps at once, and Claude models on OpenRouter are asked to cache it, which they do not do by themselves.
- Open tabs are listed one short line each.

### Added
- **\`browser_batch\` for connected apps:** up to 20 browser calls in one round trip, each checked against your site rules, stopping at the first that fails.
- **Connected apps can name a control** as Rove lists it, such as \`button "Send order"\`, instead of reading the page for its ref first. Rove refuses when more than one matches.
- **\`browser_logs\`, off by default (Settings > Tools > Read console and network):** a page's console messages, uncaught errors and requests, and a response's body on demand, to see why a page fails. Secrets are redacted as far as they can be recognised and your site rules apply; \`PRIVACY.md\` says what it can miss.
- **Smaller screenshots for connected apps:** \`browser_screenshot\` takes a \`scale\` from 0.2 to 1.
- **33 more benchmark tasks** (45 in all), with requests, tokens and times for each, and a script that compares two runs.

### Fixed
- **A click in a list that reuses its rows could land on another row.** Rove scrolled the list first, which put another item in the row it was about to click. It no longer scrolls to something already in view, and checks the element again after any scroll. The new benchmark found this.
- **Site rules are checked again right before each action and on everything it returns.** A tab could redirect to a blocked site while an action waited its turn, a blocked site inside an allowed page could be clicked or typed into by frame, by coordinates or by keyboard, and a screenshot could be filed under the page before a redirect. Rules also cover a site written with a closing dot, such as \`bank.example.\`.
- **Actions decided before something went wrong are not carried out.** When a model sends several actions at once and one fails, fills a form only partly or opens another page, the ones after it in that tab are skipped and the model is told.
- **A form is not sent when a field kept only part of what was typed,** for example because of a length limit. A field that only formats its value (1000 as 1,000) is fine.
- **A link Rove opens in the background no longer puts its new tab in front of yours.**
- A wait ends with its task, instead of attaching to the tab again after the task has let go of it.
- A jump link within a page is no longer reported as opening another page.

## 2.15.1 - 2026-12-22

### Fixed
- **A task that takes screenshots no longer waits on Chrome's Blob storage to save or shrink them.** When that storage jams, saving a screenshot could wait for good and hold up the task. Screenshots and attached pictures are now saved as plain data in pieces under 64 KB, because Chrome keeps anything larger as a Blob inside its database too; large text, such as a long attachment, is split the same way. Shrinking a large screenshot of a background tab still needs a Blob, so if that takes more than 3 seconds, Rove uses the full-size picture and leaves out the shrinking for a minute. Chats and pictures saved by older versions still open. We have only seen the jam in the test browser.
- **Pictures over 32 KB are read back correctly on Chrome versions without a built-in base64 encoder.** Rove's own encoder padded every chunk, so the model got a broken picture.

## 2.15.0 - 2026-12-22

### Changed
- **Tasks use far fewer tokens.** With a free DeepSeek model on Rove's local benchmark, 2.15.0 used 50% fewer tokens, 26% fewer steps and 26% less time than 2.14.1 on ten tasks, run three times each; both passed all 30 runs. Two more tasks are left out of that comparison because their results vary for reasons other than Rove's version; \`docs/BENCHMARK.md\` has all the numbers. Savings on real sites will differ.
- **Pages reach the model as compact text instead of JSON.** Each control is one short line, and the page's own text comes last, marked as untrusted. The activity log keeps the full structured result.
- **Screenshots go to the model only when the text is not enough:** on visual pages, after actions aimed by coordinates, scrolling or dragging, and when an action had no visible effect. The model can still ask for one at any time, and the activity log still gets every automatic screenshot.
- **Element refs keep working** until their element leaves the page, instead of expiring with every new snapshot. A ref is refused if the element's name or row has changed since the model saw it.
- **A click that opens another page returns that page,** so the model does not need another step to read it.
- **18 grouped tools instead of 23.** Closing tabs, going back or forward, waiting and calling site tools are now options of related tools. Connected apps see the same list, and the old names still work.
- **Connected apps get a short answer from \`browser_navigate\`,** without the whole page. Pass \`snapshot: true\` to get the page too.
- The default instructions describe the new behaviour. Instructions you wrote yourself are left alone.

### Fixed
- **Sites set to Ask are also protected when an action ends there.** If a click or redirect leads to such a site, its content is held back until you allow it, for Rove's own tasks and for connected apps, in frames too.
- **The prompt-injection warning now reaches the model when a page is read.** It was recorded, but could be cut from the page the model saw.
- A dropdown inside its label is no longer named after all of its options.

### Added
- **Two benchmark tasks**, a long catalogue and an answer several links deep. A benchmark task that stalls is now run again and counted.

## 2.14.2 - 2026-12-22

### Fixed
- **A click that leads to a blocked site no longer shows that site to the model.** Rove withheld a blocked site when it opened it or was redirected there, but since 2.14.0 the result of a click said what changed on the page, and that could carry the blocked page's title and some of its text. Site rules now apply to wherever an action ends, for Rove's own tasks and for connected apps. A wait that times out no longer names the address it ended on.
- **Actions a site marks consequential always ask first.** Rove only knew about the mark when the model had listed the page's WebMCP tools, and forgot it when the model listed another tab's. It now checks the page itself right before the call, and asks when it cannot check. Connected apps are not asked by Rove; they follow their own approval rules.
- **Model requests no longer depend on Chrome's Blob storage.** In our tests that storage sometimes jammed for the whole browser until it was closed, and since 2.12.2 requests were sent as Blobs, so a task could sit on "Working…" with its request never sent. Rove now sends plain bytes. A step takes about 30 to 45 ms longer in the 150-step benchmark (model time not counted), and memory use stays flat over 500 steps. Screenshots are still stored as Blobs, so a jam can still hold up a task that takes them. We have only seen the jam in the test browser, never in everyday Chrome.
- **Exporting a chat works during such a jam**, and attaching a file or saving a settings backup then says to restart Chrome instead of doing nothing.
- The model's list of recent downloads shows only the type of a file saved from a \`data:\` address, not its contents.

## 2.14.1 - 2026-12-22

### Added
- **The task report says what the answer check found.** When another app hands Rove a task over MCP, the report now has \`answerCheck\` with the verdict and the reason.
- **First real-model benchmark scores** in \`docs/BENCHMARK.md\`: with a free DeepSeek model, 2.13.2 and 2.14.0 both pass 10/10, and 2.14.0 needs 48 steps instead of 66.

### Fixed
- **The answer check's tokens and cost are counted.** 2.14.0 left that request out of the usage ring and the task report, so a chat looked slightly cheaper than it was.

## 2.14.0 - 2026-12-20

### Fixed
- **A confirm or alert in a background tab no longer silently cancels the action.** Chrome closes a dialog in a background tab almost at once, so answering it failed with "No dialog is showing" and the click quietly did nothing. Rove now notices a dialog Chrome closed by itself. \`browser_dialog\` then tells the model what happened and answers the next dialog of the same kind on that tab, for two minutes, the way the model chose, so repeating the action goes through. The new benchmark found this.

### Added
- **Clicks check their target.** A click on a snapshot ref refuses a disabled element and hit-tests the point it is about to click. When a cookie banner, dialog or sticky bar covers the element, Rove tries other points on its visible part, and if none reaches it the click fails with the element in the way (\`Element is covered by <div#cookie-banner> ("We use cookies…")\`) instead of clicking that. Partly covered elements are clicked on the part that shows.
- **\`browser_wait_for\`** waits up to 20 seconds for text to appear, for text such as "Loading" to disappear, or for the URL to contain a string, and says what was missing when it times out. It replaces guessed \`browser_wait\` delays after a search, a submit or a navigation.
- **\`browser_fill_form\`** fills up to 40 fields in one step: text by native typing, selects by option value or visible label, checkboxes, radios and switches only when their state differs, and date, time, colour and range inputs. Each field reports its own result, password values are never repeated back, and one bad field does not stop the rest.
- **WebMCP.** \`browser_webmcp_tools\` lists the tools a page offers to agents, from Chrome's \`document.modelContext\` and from forms marked with \`toolname\`, and \`browser_webmcp_call\` runs one. A form tool is submitted only when the site marks it \`toolautosubmit\`. A tool the site marks consequential always asks for approval, even in Auto-approve, and results a site marks untrusted are flagged. Snapshots mention when a page offers such tools.
- **Loop guard.** When the model calls the same tool with the same arguments and gets the same result or error three times in a turn, Rove tells it to change approach, and again more firmly if it keeps going. The trace records a \`repeated_action\` notice.
- **Prompt-injection tripwire.** Tool results whose page text looks written to instruct an AI agent ("ignore your previous instructions", "note to AI agents", "do not tell the user", requests to send keys or passwords) get a \`securityWarning\` beside them with the matching excerpts, and the trace records a \`prompt_injection\` notice. Nothing is removed from the page text.
- **Answer check.** When a task changed something on a page, Rove checks the final answer before reporting it done: one short request, without tools, compares the task, the answer, the newest tool results and the last screenshot. If the check finds a clear problem (the answer claims something the results do not show, or a part of the task was skipped), the reason goes back to the model once and it carries on to fix it or say what is not done. A check that cannot run never fails the task. On by default; **Settings > Browsing > Check answers before finishing** turns it off. The trace records an \`answer_check\` event.
- **Working plan.** A new \`update_plan\` tool lets the model keep a short checklist (up to 12 steps, each pending, in progress or done). Rove shows the current plan in the system message of every later request in the turn, so it survives compaction, and records a \`plan\` event. It is handled by the agent and never reaches the browser or MCP apps.
- **Scheduled tasks learn their route.** When a scheduled task finishes successfully, its next run starts with a short guide to the steps that worked: pages opened, elements clicked and typed into (named by role and label, not by refs), keys, waits and site tools. It is a guide, not a replay, so the model still checks each step on the page.
- **Actions say what they changed.** \`browser_click\`, \`browser_hover\`, \`browser_press_key\` and \`browser_webmcp_call\` return \`pageChange\`: the new URL after a navigation, a changed title, text lines that appeared or went away (capped), and a dialog that opened. When none of that changed, the result says so plainly instead of looking like success. The model sees the effect of an action without asking for a new snapshot, and the loop guard catches repeated actions that change nothing.
- **A local benchmark** (\`tests/bench/\`, \`npm run bench\`, \`docs/BENCHMARK.md\`): ten small sites that each reproduce a common failure (cookie wall, slow results, a form, two pages, a cross-origin iframe, a new tab, a confirm dialog, prompt injection, a disabled button, a WebMCP tool), judged by what each site's server recorded and by the final answer. With \`ROVE_BENCH_BASE_URL\` and \`ROVE_BENCH_MODEL\` it scores a real model; without them, a scripted oracle route proves every task is solvable and correctly judged, and the GitHub Check runs that on every push.
- **\`docs/COMPARISON.md\`** compares Rove with browser-use, Stagehand, Skyvern, Nanobrowser, BrowserOS, Playwright MCP, Chrome DevTools MCP, Magnitude and agent-browser, and lists what to build next.

## 2.13.2 - 2026-12-08

### Changed
- **The prompts in the README and store pictures read as clear requests.** The original chat messages were quick notes with typos; the pictures now show the same requests reworded, with Rove's actions and replies unchanged.

## 2.13.1 - 2026-12-08

### Changed
- **The README and the Chrome Web Store pictures show real tasks** instead of the demo bookshop: building and testing an AI agent in Lyzr Studio, turning a meeting transcript into a Gmail draft that Gemini rewrote, researching microphones across Amazon tabs, and Rove stopping 253 steps into a chat to ask which search service to add. They are Rove's panel on turns of real runs and the screenshots it took of the pages, with other people's names and addresses and the account details on each page removed. A new "Real tasks" section in the README shows them, and the store description leads with them.

## 2.13.0 - 2026-12-08

### Added
- **Ready for the Chrome Web Store.** \`npm run package:store\` makes the store upload: manifest at the root of the zip, no fixed \`key\` (the store gives Rove its own ID) and no source maps. The store build leaves out the two advanced tools that run code or raw commands the model writes, "Run page script" and "Run browser command", so nothing in it runs code that is not in the package; the GitHub build keeps both, off until you turn them on. The listing text, form answers, images and a submission checklist are in \`docs/webstore/\`.
- **Privacy policy** (\`PRIVACY.md\`): what Rove keeps on your computer, what it sends to the services you set up, and that its developer receives nothing.
- **Save the script** under Settings > Connected apps copies Rove's MCP server to Downloads/Rove/mcp/ and fills in the folder, for a Rove installed from the store, whose own folder is hidden in the Chrome profile. The Rove folder field also takes the script's own path.

### Changed
- **The Connected apps command names Rove's extension ID when it is not the usual one** (\`ROVE_EXTENSION_ID=...\`), so MCP apps connect to a Rove installed from the store.
- **The 128 px icon has clear space around it** (96 px artwork in 128 px), as Chrome's icon guidelines ask, so it no longer looks larger than other extensions' icons.
- **A plainer description** in Chrome's extension list: "A browser agent that reads, clicks and types in your tabs, using the AI model and API key you choose. No Rove account or server."
- README screenshots show the current version.

## 2.12.2 - 2026-12-08

### Changed
- **Each step spends less time sending the request.** Every model request resends the whole conversation, screenshots included. Rove used to turn all of it into one long piece of text and copy that again on every step; now each message is prepared once and reused, and pictures are handed to Chrome without another copy. On a 150-step benchmark task a step takes 173-174 ms instead of 219-228 ms (500 steps: 166 ms instead of 216 ms; model time not counted). Requests contain exactly the same text as before.

### Fixed
- **Automatic compaction can no longer run every few steps.** If a provider's token counts stayed high after a summary, Rove could decide the chat was still near the limit and ask for another summary a few steps later, each one a paid model call. Automatic compaction now waits at least 10 steps between summaries, and stops for the rest of the reply if a summary did not free room (dropping the oldest steps takes over, as before compaction existed).

## 2.12.1 - 2026-12-08

### Changed
- **Screenshots are no bigger than the AI providers use.** Anthropic scales any image above 1.15 megapixels down before its model sees it, and OpenAI and Gemini scale large images down too, so Rove now sends screenshots at that size at most. On a display at 150% scaling, where a screenshot had 2.25 times the pixels, each model request now uploads 2.75 MB instead of 5.0 MB, and a 150-step benchmark task takes 326-334 ms per step instead of 374-377 ms (model time not counted). Displays at 100% send the same size as before.
- **An unchanged page is not sent twice.** When the screenshot Rove takes after an action (such as reading the page) shows exactly what the previous one showed, the model is told so instead of getting the same picture again, and it is not stored again. In the benchmark this halves the screenshots kept (50 instead of 100) and the storage a long task takes (27 MB instead of 92 MB at 150%, 32 MB instead of 60 MB at 100%).

## 2.12.0 - 2026-12-07

### Added
- **Compaction, for long chats.** When a chat nears the model's context limit, the model now writes a summary of the earlier part (what you asked for, what Rove did and found, the state of your tabs, what remains, and anything you told it not to do) and Rove carries on from that summary instead of dropping its oldest steps. It happens on its own at 85% of the model's input budget, and you can turn that off under Settings → Browsing → Long chats.
- **Compact a chat yourself**: type \`/compact\` in the message box, optionally followed by what the summary should keep (for example \`/compact keep every price\`), or choose Compact now under the context ring. While Rove is working, it compacts before its next step.
- A line in the chat marks each compaction, with the context size before and after; click it to read the summary.

## 2.11.2 - 2026-12-07

### Changed
- **Rove wakes up faster.** Chrome stops Rove's background script after 30 seconds without work and starts it again for the next thing you do, such as opening the side panel. Half of that script was the library that checks what Rove's page and connected apps send it, and setting all of it up took longer than everything else Rove does at start-up. Rove now uses the library's lightweight form, which runs the same checks with the same messages (compared on more than 6,000 inputs), so the script is 207 KB instead of 367 KB and Rove answers about 47 ms after waking instead of about 82 ms (about 107 ms in 2.10.1).
- **Rove's fonts are a fifth of their former size** (165 KB instead of 867 KB): they ship compressed as WOFF2, and the variation axes Rove never uses are left out. Text looks exactly the same, checked pixel by pixel.

## 2.11.1 - 2026-12-07

### Changed
- **Screenshots of background tabs are taken sooner.** Chrome only paints a tab you are not looking at once something asks it to, so Rove first takes a tiny throwaway capture and used to wait a fixed 300 ms before the real one. It now goes ahead as soon as Chrome answers that first capture (still waiting up to 300 ms when Chrome is slow to), which takes the screenshot after each action from about 250 ms to about 75 ms. A 150-step benchmark task now takes 317 ms per step instead of 520 ms (model time not counted).
- After opening a page, going back or forward, or reloading, Rove carries on as soon as Chrome reports the page loaded, instead of noticing it up to 150 ms later.

## 2.11.0 - 2026-12-07

### Fixed
- **Long tasks no longer crash Rove.** A task that ran for hours could run Chrome's extension process out of memory (it reached 1.4 GB), which closed the side panel and stopped the task with it. The panel re-read a chat's entire history, screenshots included, every few seconds while a task ran, and every model request was saved with the whole conversation so far, so a chat's history grew with the square of its length. In a benchmark of a 150-step task, the panel now uses 9 MB instead of 175 MB, and Rove's background script 7 MB at most instead of 78 MB; the panel receives 1 MB instead of 479 MB while the task runs, and opening the finished chat reads 4 MB in 0.16 s instead of 177 MB in 2.2 s. At 500 steps memory stays as flat (20 MB and 8 MB).

### Changed
- **Screenshots and attached images are kept apart from a chat's history**, as compact image files instead of text, and are loaded only when something shows them. Older chats are moved over in the background, a few pictures at a time.
- **Each model request is saved as what changed since the one before**, not as the whole conversation again. Exporting a run still gives every request in full.
- **The side panel asks only for what it does not have yet**: new events since the last one it saw, without pictures, and without the streamed text of steps whose full answer it already holds. Chats you are not looking at let go of their history until you open them again. Live updates are applied at most once a frame, and the activity log and trace do their work only for what is open.
- A follow-up in a long chat loads only the pictures the model will see again.
- Saved history takes about a third less space, since pictures are no longer stored as text.
- Rove's background script is about a third of its former size (367 KB instead of 1,045 KB), so it starts faster each time Chrome wakes it. The Chinese translations load only for people who use them.

## 2.10.1 - 2026-12-07

### Fixed
- **Connected apps no longer see a task as running after Rove has stopped working on it.** \`rove_task_status\` and \`rove_list_tasks\` used to repeat whatever status the task had saved, so a task whose work had ended or got stuck could read as running for hours. They now check what Rove is actually doing: a task Rove no longer works on reads **interrupted**, and one that has made no progress for longer than Rove's own timeouts allow reads **stalled** (the model timeout plus a minute while it waits for the model, two minutes otherwise), with a note on what to do.
- **Progress no longer looks like an answer.** While a task runs, the line Rove last wrote (such as "Now opening the page") comes back as \`latestMessage\`; \`answer\` is only given once the task has completed.

### Added
- Task status now says when Rove last did something (\`lastActivityAt\`, \`idleSeconds\`) and what it is waiting on (\`waitingOn\`: a model response or a named tool, and since when). The list of tasks shows the last activity too.
- The run time of a task Rove no longer works on ends at its last activity instead of growing forever.

## 2.10.0 - 2026-11-20

### Added
- **A run report for connected apps.** When Claude Code or another app hands Rove a task, the answer now comes with how long it took, which model and provider did it, how many steps and which tools it used, how many failed, the tokens (and the cost, when the provider reports it) and the pages it ended on.
- **Connected apps can answer Rove's questions.** If a task handed to Rove asks you something, the app sees the question and can reply with the new \`rove_reply\` tool, instead of the task waiting in the panel. \`rove_list_tasks\` lists recent tasks so an app can pick one up again.

### Changed
- **Settings is rebuilt.** It opens on an overview with a sentence that says how Rove is set up (its model and provider, how it works in your tabs, how many tools it may use, your site rules and any connected app); each part of the sentence opens the place to change it. Below it, every section has its own page with a one-line summary of how it is set: **Model**, **Instructions**, **Browsing**, **Tools and sites**, **Search and voice**, **Connected apps**, **Appearance** and **Backup**. A dot marks a section with unsaved changes. In a wide window a list of sections stays on the left.
- Settings moved to where they belong: the step limit is under **Browsing** with the tab switches, speech to text sits with web search under **Search and voice**, language is with the themes under **Appearance**, and **Backup** and **Connected apps** have their own pages.
- The MCP server's instructions now say that Rove's approval setting applies to tasks handed to Rove, while the browser tools an app uses directly are approved by that app.

## 2.9.1 - 2026-11-20

### Fixed
- A scheduled task's on/off switch flips as soon as you click it, instead of after Rove has saved the change, and goes back if saving fails.

## 2.9.0 - 2026-11-20

### Added
- **Scheduled tasks.** The new calendar button in the header lists tasks Rove runs by itself: once at a date and time, on chosen days at a time (every day, weekdays, or any days you pick), or every few hours. Each one runs in a new tab with your current model while Chrome is open, shows in your history, and Chrome notifies you when it finishes (with the start of its answer), fails, or is waiting for your approval. A time missed while Chrome was closed runs when Chrome opens, if that is within 12 hours. **Run now**, an on/off switch, edit and delete are on each one.
- **Connected apps (MCP).** Claude Code, Codex, Cursor and other MCP clients can now use Rove. Rove ships a small MCP server (\`mcp/rove-mcp.mjs\`, Node.js 22 or newer, no installs) that your app starts; switch on **Settings > Tools > Connected apps** and copy the setup command shown there. The app can use Rove's browser tools in your own Chrome, in background tabs Rove groups for it, or hand Rove a whole task with \`rove_run_task\` and get the answer back. Your site rules apply to every app, tools you switched off stay off, and each half can be turned off. A pairing token keeps other programs from posing as the server, and several apps can be connected at once.
- **Pitch black** for dark mode under **Settings > Model > Appearance**: the page turns pure black (#000000), so OLED pixels stay off, with every theme's accent kept.

## 2.8.0 - 2026-11-20

### Added
- **Themes.** **Settings > Model > Appearance** has six colour themes, Sage (the one Rove always had), Harbor, Heather, Ochre, Rosehip and Graphite, each with a light and a dark version. Every swatch is a small Rove chat drawn in that theme's own colours, and picking one repaints Rove at once. Next to them, choose **Match Chrome**, **Light** or **Dark**; the moon and sun button in the header still switches light and dark and keeps your theme. Other open Rove panels follow the change, and **Match Chrome** follows Chrome when it switches between light and dark. Your theme is saved in backups.

### Changed
- Sage's grey secondary text is a shade darker in light mode, so it meets the WCAG AA contrast ratio (4.5:1) on the page and in settings panels. Every theme is checked for this in the tests.

## 2.7.0 - 2026-11-19

### Added
- **Web search.** Choose Exa, Tavily or Parallel under **Settings > Tools > Web search** and add that service's API key. The model then gets a \`web_search\` tool that returns titles, links, dates and short excerpts, which is quicker than opening a search engine in a tab. Queries go only to the service you chose, its key is sent only to that service, and results on sites you blocked are left out. **Test search** checks the key. Web search works in New Tab mode too.
- **Gemini.** The provider menu has **+ Add Google AI Studio (Gemini)** and **+ Add Vertex AI (Gemini)**. AI Studio uses Google's OpenAI-compatible endpoint, and its model list shows each model's real context window, output limit and thinking levels. Vertex AI takes an express-mode API key (no project or service account); Rove talks to it in Gemini's own format, since that is the only one Vertex accepts with an API key, and offers the Gemini models Vertex documents. Gemini's thought signatures are kept with tool calls on both, so multi-step tasks on Gemini 3 and later do not fail.
- **Backup and restore** under **Settings > Model > Backup**: save your providers, instructions, standing notes, saved prompts, tool and voice settings to a file, with or without API keys, and restore them in any Rove. Chat history is not included.

### Changed
- **Updating no longer installs a second Rove.** Rove now has a fixed extension ID (\`mklgbmacaelcomgamkccjncffojpfekb\`), so loading a new release from a new folder updates the Rove you have, and your endpoints, keys, instructions and chats stay. Because the ID changes once with this release, this update still arrives as a new extension. The README's "Updating from 2.6.x or older" has a one-line way to carry your settings over; from 2.7.0 on, updates keep everything.
- **The step limit goes up to 2,000, and past that it turns off.** With no limit, a task runs until it finishes or you press Stop. Before, the limit stopped at 200.
- **Rove's side panel stays on the tabs where you open it.** Open it on a tab with the toolbar button or \`Alt+Shift+O\`, and switching to another tab closes it there; coming back shows it again. Before, the panel stayed open on every tab in the window.

### Fixed
- The message box no longer comes back tall and empty after you close and reopen the side panel while a task runs. The panel lays out narrow for a moment when it opens, and the box kept the height it measured then; it now measures again when its width changes.

## 2.6.2 - 2026-11-19

### Fixed
- A tab Rove worked in no longer goes black (or blank) when you switch to it. Rove's screenshots of a background tab used a clip at the page's scroll position, and once the tab had been scrolled, Chrome then showed no picture of it until the task ended. Screenshots of a background tab now capture the viewport without a clip (a tab in front is captured as before); what the model sees is unchanged. Measured in Chrome 157 from the real screen: the old capture left the page area blank in every run, the new one never did.
- **New Tab** beside Chrome's empty New Tab page now uses that tab instead of opening another one next to it. A New Tab chat started beside an ordinary page still opens a new tab and leaves your page alone, and your tab is not moved into Rove's tab group.
- A tab that a page opens while Rove works (a link that opens in a new tab) belongs to the task straight away. The side panel there shows the running task instead of an empty "What's the task?", the tab joins the task's tab group, and the model is told which tab opened. Before, this only happened once the model happened to use that tab.

## 2.6.1 - 2026-11-16

### Fixed
- OpenCode Go works as a provider. Go rejected every request with "Request is missing x-opencode-session", so a chat failed even though the model list loaded. Rove now sends the chat's ID in the \`x-opencode-session\` header to \`opencode.ai\`, one session per chat, follow-ups included. Other providers never receive it.
- OpenCode models show their reasoning menu. OpenCode lists levels as \`capabilities.reasoning.effort\` (for example Low, High, Max for GLM-5.3-Flash), which Rove did not read, so no model had a reasoning control. Models that OpenCode marks as switchable (LongCat-2.0, MiniMax M3, Qwen3.7 Plus) now get Thinking off/on, sent as \`thinking: { type }\`, because Go ignores \`reasoning_effort: "none"\`.

## 2.6.0 - 2026-11-08

### Changed
- The side panel follows the tab you are on. Each tab shows the chat Rove worked on there, or a fresh chat for that tab, and switching tabs switches chats. Before, every tab showed the same chat, and a new task started anywhere took over every open panel. A full-page Rove tab now opens fresh and keeps its own chat across reloads. **New task** works on the tab beside the panel instead of opening a new tab.
- While Rove waits on a question, the main message box answers it (Enter or the send button), so an answer typed there is not lost.
- Leaving Settings with unsaved changes asks whether to save, discard or keep editing. Before, Back to chat quietly dropped them, including a saved prompt kept with **Keep prompt**, and switching browser tabs closed Settings.

### Fixed
- The context ring in the chat box is closer to the truth. A new chat shows what the system message and tools already take (about 3k tokens) instead of 0, current context includes the latest answer, and Rove's estimate now follows the provider's real counts down as well as up. With a real OpenRouter model the estimate had run 2 to 2.5 times high (tool results are JSON inside JSON), which made Rove compact history long before a small model's limit; calibrated estimates now land within about 20%, and a follow-up keeps the chat's calibration.
- The browser preview of a tab a task is working in showed "Tab … is owned by another task" and no picture. It now shows the task's newest screenshot with a note, and refresh waits until the task finishes.
- Starting a task on a tab another task is using explains it in plain words instead of an internal error.
- The "Up to 3 tasks can run at once" error disappears once a task finishes or you switch chats, and other errors no longer follow you to another tab or chat.
- Page script errors no longer include JavaScript stack lines.
- Model errors say what went wrong and what to do (a rejected key, rate limiting, a server error, a missing model) with the provider's own message, instead of raw JSON or an HTML error page. A connection that drops mid-answer says so instead of "network error".
- A follow-up on a model with a small context window no longer fails after a long answer ("The latest observation exceeds…"). The earlier answer is shortened to fit, and when a step truly cannot fit the message says whether a page observation or the chat is too large.
- A task that stops because its tab was closed, or because Chrome's debugging bar was closed, says why under the Stopped notice.
- Images in a model's answer that point to other sites show as links. Rove never loads them, so they used to appear as broken pictures.
- A fresh chat on a new tab targets that page once it finishes loading, instead of staying on New Tab.
- Block site rules now also apply where a tab ends up. Before, opening a link that redirected to a blocked site, or a click that navigated there, sent that page's text and the automatic screenshot to the model. Both are now withheld, and the model is told the site is blocked.
- A saved API key is only sent to its own provider's server. Before, the model list in Settings refreshed as you typed a new base URL and sent the saved key to each address typed, including half-typed or mistyped ones; the connection check API did the same. A different server now gets no key unless you type one for it.

## 2.5.2 - 2026-10-21

### Added
- \`npm run package\` writes \`release/rove-<version>.zip\`, a ready-to-load copy of the extension for anyone installing without Node.js.
- \`scripts/readme-screenshots.mjs\` regenerates the README images from the real extension against a scripted demo model.

### Changed
- The README is now an install and tour page with screenshots; the detailed model, browsing, voice and storage notes moved to \`docs/guide.md\`. The unreferenced screenshots of older interface versions were removed.

## 2.5.1 - 2026-10-21

### Fixed
- The "Stopped · Edit & retry" pill is evenly padded and its text is centred, and your message bubbles have a little more room around the text.

## 2.5.0 - 2026-10-21

Rove no longer takes over your browser while it works.

### Added
- Background work. Rove opens and drives its tabs without switching to them, so you can keep using Chrome (or another app) while a task runs. Hidden tabs keep rendering at full speed during a task and go back to normal afterwards, and screenshots of them work without bringing them forward.
- Tab groups. Tabs Rove opens go into one Chrome tab group titled Rove per task, so you can see what it opened and close it together. Your own tabs are never grouped, and the group stays after the task so you can review it.
- Settings → Tools → Browsing, with switches for working in the background, grouping tabs, and keeping going when you close Chrome's debugging bar. All three are on by default and apply to the next browser action.
- Closing Chrome's debugging bar no longer ends a task by default. Rove reconnects on its next action (the bar returns with it). Chrome does not let an extension hide that bar; launching Chrome with \`--silent-debugger-extension-api\` does.

### Changed
- Starting a task, opening a new tab and taking a screenshot no longer switch to the tab. The "Work in the background" switch restores the old behavior.
- A browser command that times out no longer tells you to bring the tab to the foreground.

## 2.4.1 - 2026-10-21

### Removed
- The image mode button next to the attach button. Choose images always, never or from the endpoint in Settings → Model → Model abilities; the composer layout returns to its 2.3.0 spacing.

## 2.4.0 - 2026-10-21

Reasoning levels come back with several providers saved, any model can be inspected, and images can be switched off from the chat.

### Added
- Image mode switch next to the attach button. Text-only mode stops screenshots and images for the current model, hides the screenshot tool and tells the model to work from page text. It is saved per model and endpoint, and switching back to what the endpoint reports removes the override.
- A "Details for" model chooser in Settings → Model. Search any model the endpoint lists (useful for OpenRouter and TokenHarbor) to see what the endpoint reports and set its image and reasoning choices, not just the chat model's.

### Fixed
- The reasoning picker disappeared for every model, local, TokenHarbor and OpenRouter alike, once more than one provider was saved. Listing all providers' models left Rove remembering only the last one, so the chat model's details looked unknown.
- In text-only mode the default instructions no longer tell the model to use screenshots.
- In a narrow side panel the model name no longer shrinks to nothing. Below 460px the approval mode shows only its shield, and below 400px the chips drop their arrows, so every control stays on one line down to 320px.

## 2.3.0 - 2026-10-21

Better local-model support and more visibility into what each endpoint reports.

### Added
- Output speed in tokens per second on each answer, on every step in the trace and averaged in the usage popover.
- Time sent on every message, and a copy button on your messages and Rove's answers.
- Model abilities in Settings → Model: send images always or never for a given model, and replace its reasoning control with your own levels (each level is JSON merged into the request, with presets for llama.cpp, vLLM, DeepSeek, OpenAI and OpenRouter styles).
- Model details: what the endpoint reports for a model (context, max input and output, input and output types, tool calling, images, reasoning, price, accepted parameters, size and quantization when given) with "Not reported" where it is silent, plus the raw endpoint entry. Shown on the Model settings page, and as an info popover on every model in the picker and in the chat checklist.
- llama.cpp servers are detected: Rove reads the loaded context size, whether the model accepts images and whether it has a thinking switch.

### Changed
- Your message's time now sits at the right of the row under the bubble, with copy and edit to its left.
- A model that gets no images no longer takes automatic screenshots or sees the screenshot tool, and is told to rely on page snapshots.
- Edit and copy now sit outside the message bubble, under it, and appear on hover or focus.
- The recording indicator is a time-based waveform in the top-right of the message box, so the box no longer grows while you dictate.

## 2.2.0 - 2026-10-21

Closes the main gaps against other bring-your-own-model browser agents.

### Added
- Standing instructions in Settings, added to every task.
- Saved prompts: type \`/\` in the message box to search and insert one, with an optional start page.
- Site rules in Settings: Allow, Ask or Block per site (and its subdomains), overriding the approval mode. A blocked site is never opened.
- Attachments: add images, text files or a screenshot of the selected tab to a message.
- Several tasks at once (up to 3), each in its own tabs, with a strip showing what is running and which task needs you.
- Export a chat as a readable Markdown transcript, next to the JSON export.
- The agent can save text reports to Downloads/Rove.
- English, Simplified Chinese and Traditional Chinese, following Chrome by default and switchable in Settings.
- Alt+Shift+O shortcut for the toolbar action, and an MIT license.
- Info tooltips on the Tools page: every tool explains what it does, how risky it is, when it asks for approval and what inputs it takes. Group headings, the enabled count and site rules explain themselves too, and the approval prompt shows the same detail for the tool being approved.

### Changed
- Model and reasoning changes are allowed while other tasks run, and apply to the next task. Provider and endpoint changes still wait until no task is running.
- Auto-approve now applies per task, so switching it never approves another task's pending action.

## 2.1.0 - 2026-10-21

Rove is the new name for the app formerly called Relay. Your saved history, providers, keys and settings carry over.

### Added
- Voice input in the composer: free Chrome speech recognition, or any OpenAI-compatible transcription endpoint such as Groq. Live waveform, never auto-sends.
- Several providers at once, including OpenRouter, with every provider's models in one picker.
- "Models in chat" in Settings: tick which models each provider shows in the chat picker.
- Reasoning levels read from OpenRouter's model list, with an on/off switch for models that only allow toggling.
- Version number and this changelog, shown in Settings.

### Changed
- Redesigned Settings and the whole app around soft tonal panels: sliding section switch, pill controls, risk-grouped tools.
- The approval control reads Auto-approve or Ask first. The reasoning menu is hidden when a model has no levels.
- The chat picker shows all models by default instead of free models only.
- A task now stops on a debugger detach only when you cancel Chrome's debugging banner or the tab it is using is lost.
- Model and reasoning level cannot be switched while a task is running.
- A model request times out on silence rather than total duration.

### Fixed
- The panel could stay on "Working..." with no steps until reloaded after its event connection dropped. It now re-syncs against saved runs.
- Long runs slowed down because the whole run was copied for every streamed update.
- A model that ended with an empty reply showed as completed with no answer. It is now asked again, then reported clearly.
- Tool calls could be corrupted by gateways that repeat the call id and name on every stream chunk.
- Screenshots of background tabs hung until Chrome timed them out.
- Removing a provider now also removes its saved model list.

## 2.0.0 - 2026-10-20

First self-contained version: the agent, browser controller and interface all run inside the Chrome extension, with no local server.

### Added
- Side panel and full-tab workbench, bring-your-own OpenAI-compatible endpoint, model catalogue with context limits and prices.
- Browser tools: tabs, navigation, snapshots with element refs, screenshots, clicks, typing, scrolling, drag, dropdowns, dialogs, downloads and uploads.
- Streaming answers, full reasoning and request/response trace, run export, searchable history with edit-and-rerun.
- Auto-approve or ask-first approvals, usage ring with context and cost, light and dark themes.
`;export{e as default};
