# Architecture

## Contexts and permissions

| Context                      | Files                                                                                                                                                                                                                                  | Runs where                                     | Trust and capabilities                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Source page + content script | `extension/content.js` bundled with `shared/inspect.js`, `shared/selector.js`, `shared/capture.js`, `shared/sanitize.js`, `shared/markup.js`, `shared/properties.js`, `shared/css-text.js`, `shared/palette.js`, `shared/variables.js` | The inspected tab, top frame only              | Reads styles/CSSOM of the authorized document; owns overlays, marker, observers, and reversible inline/style-sheet overrides. No network, storage, or extension API beyond messaging.                                                                                                                                                                                                                                                                                               |
| Side panel                   | `extension/sidepanel.html`, `extension/sidepanel/app.js`, `extension/sidepanel/views.js`, `extension/sidepanel.css`, shared UI                                                                                                         | Extension page in the side panel               | Owns the user's selection, capture approval dialog, live property controls, Undo/Redo/Compare/Revert, Connect workspace, Send to Studio. Connects to the service worker on port `cs-sidebar`.                                                                                                                                                                                                                                                                                       |
| Service worker               | `extension/background.js`                                                                                                                                                                                                              | Manifest V3 worker                             | Only context that calls `chrome.tabs`, `chrome.scripting`, `chrome.sidePanel`, `chrome.storage.session`. Validates internal and external senders, pins target tab/frame/document, owns the single live session, revision, history, pending transfer, and pairing. Listeners are registered synchronously at module startup (`onInstalled`, `onStartup`, `action.onClicked`, `onConnect`, `onConnectExternal`, `onMessage`, `tabs.onRemoved`, `tabs.onUpdated`, `tabs.onActivated`). |
| Workspace                    | `studio/index.html`, `studio/main.js`, `studio/app.js`, `studio/workspace.js`, `studio/panels/*`, `studio/storage.js`, `studio/connection.js`, `studio/editor.js`, `studio/preview.js`, `studio/tailwind.js`, shared modules           | Static page on the configured origin/base path | Owns the saved project, library, draft, variations, checkpoints, code editor, previews, conversion, export. Connects to the extension on external port `component-studio`. Has no extension privileges; no server or upload.                                                                                                                                                                                                                                                        |
| Component preview            | Generated `srcdoc` inside `<iframe class="ws-iframe" sandbox="">`                                                                                                                                                                      | Opaque origin                                  | Untrusted captured HTML/CSS only. Scripts do not run. Strict CSP blocks network and resources.                                                                                                                                                                                                                                                                                                                                                                                      |
| JavaScript runtime           | Separate disposable `<iframe class="ws-runtime-iframe" sandbox="allow-scripts">`                                                                                                                                                       | Opaque origin                                  | Runs only JavaScript explicitly authored or reviewed by the user, after **Run**. Never includes `allow-same-origin`. Communicates through a nonce-tagged `postMessage` console channel tied to that frame. **Stop**/restart replaces the frame.                                                                                                                                                                                                                                     |

Shared UI uses `shared/ui/tokens.css`, `controls.css`, `controls.js`, `composites.js`, `icons.js`, and `dom.js`. The workspace and side panel share dark charcoal surfaces, violet accent, radii, focus styles, light/dark/system themes, and reduced-motion rules. Extension-only code is excluded from the public site build (`scripts/build-site.js` builds from `index.html` + `studio/`; `scripts/verify-dist.js` checks this).

## Data flow

```
Source page (content.js)  <-- cs-internal messages -->  Service worker (background.js)
        |  overlay in isolated shadow root,                    ^        |
        |  data-cs-node marker, owned inline overrides         |        | cs-sidebar port
        |                                                      |        v
        |                                               Side panel (app.js)
        |                                                       |
        |                                             component-studio external port
        v                                                       v
   originals untouched until revert                       Workspace tab (studio/)
                                                        |  IndexedDB projects, localStorage prefs
                                                        |  iframe sandbox="" previews
                                                        |  disposable sandbox="allow-scripts" runtime
```

1. Toolbar click: `chrome.action.onClicked` installs `content.js` into the active tab with `chrome.scripting` on user activation, then opens the side panel for that window.
2. The background pins the inspection session to the tab, frame 0, document identity, and URL. Switching tabs does not retarget. **Retarget to active tab** is explicit.
3. Pick flow: sidebar sends `picker.start` → background → content script. Content listeners exist only while picking. Clicking calls `preventDefault`, `stopPropagation`, and `stopImmediatePropagation`, locks the element, removes picker listeners, keeps the locked overlay, and sends `cs.selected` with inspection data. Escape cancels. Hover never captures or sends a snapshot.
4. Live edit flow: sidebar sends `apply.request {baseRevision, changes}`. The service worker validates the CSS property/value (`shared/messages.js` + `shared/properties.js`), rejects stale revisions, applies the changes to the pinned node in the content script, measures the computed result, increments the revision only on acceptance, broadcasts `preview.applied`, and pushes state to the sidebar and paired workspace.
5. Workspace edit flow: workspace sends `preview.request` with `baseRevision` and changes on the external port. The same validation and apply path runs. Both views receive `preview.applied` with revision and actual computed values. Undo/redo/revert use the same history and broadcast path. A late request based on an older revision gets `STALE_REVISION` and cannot overwrite newer work.
6. Capture flow: **Send to Studio** asks the content script for a review (`capture.prepare`) with redaction/sample/asset options. The dialog shows root, element count, estimated size, dependencies, missing resources, and a sanitized preview. **Approve and send** commits a size-limited pending transfer (5-minute expiry, cancellable) and opens or delivers to the paired workspace. The workspace receives `component.received` once and acknowledges with `transfer.ack`.

## Message contract

Defined in `shared/messages.js` with `PROTOCOL_VERSION = 1` from `shared/constants.js`. Every envelope has `type`, `protocolVersion`, `requestId`, optional `sessionId`, `componentId`, `revision`, and a strictly validated `payload`. Unknown fields, unknown types, wrong direction, unsupported versions, oversized messages, invalid IDs/revisions, and malformed payloads are rejected.

Workspace → extension (`ws->ext`):

| Type              | Purpose                                                     | Required/notable fields                                                                                   |
| ----------------- | ----------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `studio.hello`    | Identify the workspace client over the external port.       | `clientId`; optional `workspaceUrl`, `extensionId`. Sender URL/origin/path checked by the service worker. |
| `session.request` | Ask for the paired session state.                           | `clientId`. Fails with `NOT_PAIRED` unless paired or an explicit pair intent exists.                      |
| `preview.request` | Commit validated CSS changes from the workspace.            | `clientId`, `changes[]`; envelope requires `sessionId` and integer base `revision`.                       |
| `preview.revert`  | Remove Studio-owned overrides for listed properties or all. | `clientId`; optional `properties[]`.                                                                      |
| `session.closed`  | Workspace ends its side of the session.                     | `clientId`.                                                                                               |
| `transfer.ack`    | Acknowledge receipt of a component transfer.                | `clientId`, `transferId`.                                                                                 |

Extension → workspace (`ext->ws`):

| Type                 | Purpose                                                                                                                                         |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `studio.ready`       | Handshake response with `paired`, extension ID, mode, and session summary when paired.                                                          |
| `session.ready`      | Full target and state for a paired session, including revision and undo/redo availability.                                                      |
| `selection.changed`  | Target selection changed or was retargeted.                                                                                                     |
| `component.received` | Deliver the one approved snapshot transfer.                                                                                                     |
| `preview.applied`    | Accepted changes with origin (`sidebar`, `workspace`, `undo`, `redo`, `revert`, `compare`, `system`), changes, state, target, and new revision. |
| `state.sync`         | Status updates: `live`, `suspended`, `invalid`, `paired`, `unpaired`.                                                                           |
| `request.error`      | Error with code from `ERROR_CODES`, message, optional safe details, and the matching `requestId`.                                               |
| `session.closed`     | Session ended because of tab close, revert, navigation, or disconnect.                                                                          |

Internal sidebar↔background messages (`cs-sidebar` port) use separate action names (`sidebar.ready`, `picker.start`, `picker.cancel`, `selection.*`, `apply.request`, `command.undo`, `command.redo`, `command.revert`, `compare.set`, `capture.prepare`, `capture.commit`, `transfer.cancel`, `connect.workspace`, `open.studio`, `target.retarget`, `diagnostics`, `palette.page`, etc.). These are not accepted from the website. `component-studio` external messages are not treated as internal commands.

Workspace requests are correlated by `requestId` with timeouts in `studio/connection.js` (for example hello/ready 9 s, preview 14 s). Background content requests default to 9 s, with up to 20 s for heavier capture/measure calls. Bounded reconnect uses exponential backoff in the sidebar and workspace; a disconnected port rejects pending requests instead of hanging.

## Reversible live editing

- A unique session token (`tok-<uuid>`) is written to `data-cs-node` on the selected element only. Any pre-existing value is saved and restored on release. The background persists token/previous metadata in its session snapshot.
- Live overrides are stored in Studio's own session style sheet keyed by the marker and property, so the site's original stylesheets are never edited. A targeted inline declaration is tracked by exact property, previous presence, value, and priority; Studio does not replace the whole `style` attribute or `outerHTML`.
- Applied values are verified against `getComputedStyle`. If the computed result does not match the requested value, the state reports the actual value and any conflict/blocking origin instead of claiming success.
- Each property records ownership. If the site changes a property Studio owns, Studio preserves the site's newer value and flags a conflict. Revert only removes overrides Studio owns.
- Cleanup on revert/stop/tab close/navigation removes overlays, markers, session CSS, observers, and listeners. Unexpected disconnection uses bounded reconnect and safe cleanup. Extension reload/removal or browser shutdown can leave a page requiring one refresh; the UI and docs state this.
- Undo/redo history is bounded (`maxHistory`, default 80 transactions). A continuous drag or slider input coalesces into one transaction; redo is cleared by a new edit.

## Storage

| Store                                                    | Location                                                                    | Contents                                                                                                                                                                                                                                                                |
| -------------------------------------------------------- | --------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| IndexedDB database `component-studio@<origin><basePath>` | Workspace origin, version 1, object store `projects` with `updatedAt` index | Full project records: component draft (`html`, `css`, `js`, `overridesCss`), `original` snapshot, variables, variations, checkpoints, breakpoints, conversion state, assets (data URLs), live binding summary, revision. Namespaced by deployment origin and base path. |
| `localStorage` keys prefixed for the deployment          | Workspace origin                                                            | UI preferences, client ID, optional manual extension ID, crash-recovery drafts (`draft.<projectId>`). No project library depends on it.                                                                                                                                 |
| `chrome.storage.session`                                 | Extension                                                                   | Minimal session snapshot for service-worker restart recovery and preferences.                                                                                                                                                                                           |
| In-memory service worker                                 | Extension worker                                                            | Authoritative live session, revision, token, applied values and ownership, undo/redo stacks, pairing, pending transfer. A pending transfer is also persisted in session storage and expires after 5 minutes.                                                            |
| Preview iframes                                          | Workspace DOM                                                               | Generated `srcdoc`; never given project storage, secrets, extension ports, or origin privileges.                                                                                                                                                                        |

Project library is local to the browser profile and origin. Publishing the static site does not upload or sync projects. Two-tab edits are detected by comparing the stored revision when saving; the editor offers **Load newer copy** instead of silently overwriting. Storage quota, blocked IndexedDB, version changes, and failed saves surface as text with recovery actions.

## Capture, sanitizing, and export pipeline

- `shared/sanitize.js` uses a bundled DOMPurify build configured for HTML + SVG profiles plus structural passes. It removes scripts, inline handlers, `javascript:` URLs, iframes/embeds/objects, executable links, `srcdoc`, `srcset` with remote URLs, tracking attributes, non-allowlisted `data-*` attributes, Studio markers, comments in capture mode, and private form values. It keeps ARIA/label references, lists, form structure, and safe inline SVG. Source text is always treated as untrusted data.
- Resource URLs are resolved against the original document/stylesheet base before sanitizing. Assets supplied as local replacements are embedded as data URLs; remote URLs are omitted and reported as `stripped`/linked/missing rather than fetched automatically. Signed URLs are not exposed.
- `shared/capture.js` builds the snapshot: schema version, capture revision, viewport/container dimensions, safe source metadata, stable node IDs, sanitized semantic HTML, relevant CSS rules with accessible-source labels, computed fallbacks, variables, states/breakpoints, resource inventory, and overrides CSS. A compact stylesheet is generated from relevant accessible declarations plus Studio overrides, with baseline inheritance trimming instead of dumping every computed property.
- IDs that collide are rewritten with a scope prefix in `shared/export.js` (`namespaceIds`), updating `for`, `aria-*` references, fragment links, CSS selectors/URLs, and SVG references. Keyframes are namespaced. Standalone CSS is scoped under the component class and `@layer` blocks are flattened in source order; selector escaping, media/container conditions, and `!important` survive.
- Export choices: minimal CSS patch (`buildCssPatch`), standalone component (`buildStandaloneExport`), and full Studio project JSON (`buildProjectExport`). ZIP generation lives in `scripts/package.js`/`studio/panels/export.js` using fflate with fixed 1980-01-01 UTC timestamps for deterministic archives.
- Unexecuted behavior is disclosed: `INTEGRATION.md` always lists behavior that depended on the original app, which JS was or was not included, unresolved conversion items, and missing resources.
- `shared/project.js` validates imports: schema version, field types/sizes, asset names and MIME types, variable safety, list limits, and no path traversal. Imported projects get a new ID and name; JavaScript stays inert until **Run**.

## Tailwind and Preline conversion

`studio/tailwind.js` (`convertUtilityComponent`) uses the page's accessible compiled CSS as primary evidence, parsed structurally with PostCSS, `postcss-selector-parser`, and `postcss-value-parser`. A class name alone does not establish meaning. It:

- maps utility classes present in the markup to compiled rules, preserving selector escaping, source order, media/container conditions, custom properties, `!important`, and grouped selectors;
- flattens Tailwind `@layer` wrappers while preserving cascade order and keeps base/preflight effects inside a `.cs-tw` wrapper instead of a global reset;
- classifies each utility as sourced from accessible rules, reconstructed from observations, or unresolved (for example v3 `focus:ring-indigo-500`, `focus:ring-offset-2`);
- detects context dependencies such as `group-hover:*`, `peer-checked:*`, dark mode wrappers, and missing parent/peer classes;
- traces referenced variables/keyframes, deduplicates only when context and cascade behavior are equivalent, preserves meaningful application classes, and can preserve original utility classes or rename generated ones (`cs-u-*` → custom names);
- writes `CONVERSION_REPORT.md` and behavior notes. For Preline dropdowns it distinguishes closed/open CSS state from JavaScript, keyboard handling, and focus management that were **not converted**.

The review UI in `studio/panels/convert.js` shows original vs proposed markup, generated CSS, class mapping, preview, unresolved questions, and warnings before **Apply conversion**. The original snapshot stays available for comparison and reconversion. If compiled rules cannot be read, the UI accepts a stylesheet supplied by the user and labels the evidence.

## Previews and safe code execution

- Component previews are inert: `iframe sandbox=""` with a strict CSP (`default-src 'none'`; inline styles/fonts/images allowed as needed, `connect-src 'none'`, no scripts). `studio/preview.js` builds the document. Real viewport widths are used for layout so media queries evaluate; visual zoom/fit scales only after layout and shows layout width and zoom.
- Breakpoints (390, 768, 1440 presets plus custom) resize the actual frame width. Container width can be set separately for container queries. Saved comparisons record viewport and conditions.
- The preview never gets project storage, secrets, ports, or extension access.
- JavaScript editing is explicit. **Run** builds a separate disposable iframe with `sandbox="allow-scripts"` (never `allow-same-origin`), a restrictive CSP, and a per-run nonce console channel. Forms, pop-ups, downloads, top navigation, and network access are disabled/blocked. **Stop** and **Restart** replace the frame. Console output and errors are rendered as untrusted text.
- Residual limit: browser sandboxing is not a guarantee against resource exhaustion or browser zero-days. Do not run arbitrary hostile programs. See [privacy.md](privacy.md).

## State sync and conflict rules

- One authoritative revision lives in the service worker per live session. Sidebar and workspace commits pass the same validation/apply/history path.
- Requests carry a base revision. The revision increments only for accepted changes; the response broadcasts the actual applied state and measured computed value.
- Rapid visual input is coalesced; drag completion commits one undoable transaction. Echo loops are prevented because external broadcasts do not trigger another external preview request.
- Stale revisions receive `STALE_REVISION`; the views resync or show a conflict, never silently overwriting newer work.
- Workspace drafts, saved projects, variations, checkpoints, and live overrides stay distinct. Comparison modes leave the actual draft and history unchanged.
- DOM replacements/navigation suspend edits (`state.sync` status `suspended`/`invalid`). The original site's newer changes are preserved; replacement candidates are verified for uniqueness before reselection.

## How to add a CSS property without duplicating logic

1. Add one definition to `PROPERTY_DEFS` in `shared/properties.js` with `key` (camelCase), `css` (CSS name), `label`, `group`, `type` (`length`, `number`, `color`, `select`, `text`, `transform`, `shadow`, `gradient`), `default`, and type helpers such as `length({ units, allowNegative, keywords })`. Existing entries are grouped by layout, spacing, positioning, flex, grid, typography, appearance, and transforms.
2. That single definition automatically drives:
   - validation in `validateValue` and live preview validation (`shared/messages.js` `validatePreviewChange`);
   - sidebar and workspace field rendering (`shared/ui/controls.js`), search, reset/default, and origin display;
   - live apply/style ownership and computed verification (`extension/content.js`, `extension/background.js`);
   - capture inspection/declared values (`shared/inspect.js`).
3. Only add code if you introduce a new control `type` or a composite editor (for example a multi-layer shadow or gradient editor): extend `shared/ui/controls.js` and the relevant panel (`extension/sidepanel/views.js` or `studio/panels/design.js`) once, then reuse it through the definition. For shorthand↔longhand mapping, update `SHORTHAND_CHILDREN` in `shared/properties.js` only.
4. Add unit coverage in `tests/unit/core.test.js` (accept/reject/unsafe values, conversion if relevant). Existing browser tests exercise the shared control path automatically.

## Build and packaging

- `scripts/build-extension.js` bundles `extension/background.js`, `extension/content.js`, and the side panel with esbuild into `dist/extension`. It injects the runtime config generated from `studio.config.json` + `extension-key.txt`, bundles PostCSS/DOMPurify/parsers into the content script, writes the manifest, copies icons/side panel assets, and fails if a referenced path is missing.
- `scripts/build-site.js` (Vite) builds `index.html` + `studio/` into `dist/site` with `base = basePath`, adds `.nojekyll` and `404.html`, and exposes only public runtime config (`extensionId`, `basePath`, dev origins, limits, `workspaceUrlConfigured`).
- `scripts/verify-dist.js` checks manifest version/permissions/paths, production vs dev trust rules, site asset existence, absence of extension-only files/API calls/tests/docs/source maps in the site, and the production config status.
- `scripts/package.js` calls both builds, verifies the config, and writes deterministic ZIPs plus the unpacked `dist/extension` and deployable `dist/site`. `--mode=prod` requires a valid `workspaceUrl`.
- `scripts/lib/config.js` is the only config loader. `studio.config.json` is the single configuration source.
