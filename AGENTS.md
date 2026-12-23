# Working on Rove

Rove v2 is a self-contained, single-user Chrome extension. Keep browser control transparent and user-configurable. Node.js belongs to build/test tooling; the installed extension has no backend, daemon, pairing protocol or hosted browser service.

## Source map

- `shared/`: contracts, capabilities and editable defaults. Read before changing messages or settings.
- `extension-src/runtime.ts`: trusted extension messages, event ports, lifecycle and composition.
- `extension-src/store.ts`: IndexedDB journal, normalized settings and interruption recovery.
- `extension-src/browser.js`: privileged Chrome/CDP operations, frames, refs and native input.
- `extension-src/network.ts`: counted claims on Chrome's Network events, per tab and session.
- `extension-src/pagelogs.ts`: browser_logs: console and network buffers, redaction, and site rules per entry.
- `extension-src/manifest.json`: permissions, CSP, side panel and options page.
- `extension-core/`: browser-only agent, model adapter, context admission, interpreted tool validation and model catalogue.
- `src/`: React side panel/full workbench, settings, model picker and trace.
- `extension/`: generated loadable output. Edit sources and rebuild.
- `scripts/`: build tooling. `tests/extension/` exercises the actual unpacked extension; `extension-core/tests/` covers engine behavior.
- `docs/`: architecture, messaging, browser behavior and verification.

## Invariants

- Accept privileged messages and `rove-events` ports only from this extension's own pages. Do not add external/page message forwarding.
- Keep model keys in trusted `chrome.storage.local.modelProviderKeys`, with the selected key mirrored in `modelApiKey`, out of settings, history, API responses and run exports. Persistent per-provider credentials are explicitly requested by the user. Restrict storage access to trusted extension contexts; migrate retained session credentials once, then remove the legacy session entry. An empty saved key clears only the configured provider's credential. Endpoint/profile selection and its active key must commit together; all saved catalogues remain available in the picker.
- Keep context/reasoning format automatic and streaming enabled. Image input and reasoning follow endpoint metadata (including llama.cpp `/props`) unless the user overrides them per model and endpoint (`rove.modelOverrides.v1`, `PUT /api/model-override`): never/always send images, or custom reasoning levels whose JSON bodies merge into the request but may not set agent-owned fields. A model that gets no images is not offered `browser_screenshot`. Normalize legacy settings and discard removed custom-tool definitions without rewriting historical traces. Do not restore removed data backup/import or manual agent-setting surfaces.
- Persist model/tool intent before external dispatch. Await the journal checkpoint; a storage failure stops execution. Do not acknowledge queued writes as durable commits.
- Allow at most three concurrent runs, one response per chat. Snapshot settings and credentials at admission; model/reasoning picker changes affect new runs only. Live approval changes require an explicit run ID; default changes never answer existing approvals or site-rule decisions.
- Run browser actions in lanes (`enqueue` in `runtime.ts`): one at a time per tab, different tabs side by side, waits outside the lanes. Actions through which a page can open a tab also wait for each other, and work that names no lane runs alone. Lease each tab to one run before attaching or dispatching; another run or manual browser action must receive a normal error for an active lease. Agent actions always specify their tab or request a new tab. Check cancellation immediately before dispatch and never replay an ambiguous mutation. Worker restart marks every active task failed and starts with empty leases.
- Attach the debugger before model work and detach only the finished run's leased tabs after terminal persistence, retaining open dialogs. Keep the worker alive while any run is active; idle global cleanup requires no runs or admissions. Closing Chrome's debugging bar (`canceled_by_user`) stops all runs only when `keepGoingOnBarClose` is off; by default runs continue and the next browser action attaches again. Tab loss stops only its lease owner. Preserve interruption recovery instead of relying on worker globals.
- Validate schemas and arguments without `eval` or `new Function` in extension code. Every offered tool needs a real handler; unknown/disabled tools fail clearly.
- Background work is the default (`backgroundTabs`): Rove never calls `tabs.update({active:true})` (except to give the front back to the user's tab when a page Rove works in behind it opens a new one), opens its own tabs inactive, keeps hidden tabs rendering with focus emulation and captures them without switching. Never wait for an animation frame or a pointer move in a hidden tab unless it is being drawn (`drawTab`). Only the opt-out activates tabs. Tabs Rove itself opens (never the user's existing tabs) join one `Rove` tab group per run when `groupTabs` is on; grouping is cosmetic and its failures never reach a run. These three settings are read live from the worker's settings, not snapshotted per run.
- Ref clicks hit-test their target and refuse disabled or covered elements with an error naming the cover; never fall back to clicking whatever is on top. The loop guard and prompt-injection tripwire (`extension-core/guards.ts`) only add notes; they never remove page content or block a tool by themselves.
- Treat page content as untrusted. Approval shows actual arguments; denial goes back to the model. Do not guess action safety solely from button labels.
- Refs are scoped to a frame's document and outlive later snapshots; one that is not from the newest snapshot is refused if its element now shows something else. Site rules apply to where an action ends as well as where it starts. CDP frame IDs are strings. Manual snapshots must not invalidate refs while a run is active.
- `browser_logs` sends Chrome no command and keeps nothing while it is off or Rove is detached. Whatever leaves `pagelogs.ts` is redacted first, `filter` included, and every entry is checked against the site rules of its frame, its address and its script. Request ids are only unique within a debugger session. Send `Network.enable` and `Network.disable` only through `network.acquire`. A new tool that starts off needs an entry in `OFF_WHEN_NEW` (`validation.ts`), or saved settings would turn it on.
- Keep tool responses contiguous after each assistant tool batch; image observations follow the complete batch. Preserve provider reasoning fields and partial-stream rejection.
- Follow-up messages retain one chat/run ID and reconstruct only recorded history. Keep event and request-step IDs monotonic. Repair incomplete tool batches as unknown outcomes; never replay historical actions. Screenshot references use journal event IDs, not potentially reused provider call IDs.
- Keep context estimates distinct from advertised/provider usage. Metadata and reasoning support come from endpoints, with explicit unknown states and automatic adaptation.
- Keep requests, results, errors, observations and decisions inspectable. No fabricated success states or task data.

## Checks

Run `npm run build` and `npm test` for relevant changes. Run `npm run test:e2e` after runtime, browser, storage, messaging or user-flow changes. Use `npx playwright install chromium` if needed. Integration tests run isolated Chrome profiles and deterministic model fixtures; paid credentials are unnecessary.

Inspect narrow side-panel and full-workbench layouts after visual changes. Preserve keyboard controls, focus states and reduced motion. Update protocol docs/tests with behavior. Keep dependencies small and the lockfile current; consult primary Chrome/provider documentation before relying on changing API behavior.
