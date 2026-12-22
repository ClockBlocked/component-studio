# Manual Edge Canary checklist (Windows 11)

**Status: UNVERIFIED.** Microsoft Edge Canary on Windows 11 was not available in this environment. These steps use the real side panel and toolbar gesture, which the automated Chromium tests cannot fully reproduce (they open the side panel page in a tab). Run this checklist on your machine and record the build version.

Record:

- Windows version: `winver`
- Edge Canary version: `edge://version`
- Extension build: `npm run build` output and `dist\extension\manifest.json` version
- Workspace URL used (dev `http://127.0.0.1:4173/component-studio/` or production `https://clockblocked.github.io/component-studio/`)

## A. Load and open

- [ ] `npm ci` exits 0.
- [ ] `npm run build` exits 0; `dist\extension\manifest.json` and `dist\site\index.html` exist.
- [ ] Start `npm run preview:site`. Open `http://127.0.0.1:4173/fixtures/`.
- [ ] `edge://extensions/` → **Developer mode** on → **Load unpacked** → select `dist\extension`.
- [ ] Extension card shows no errors; ID is `bgjnkamekcdfogedpngolkkaokcllina`; **Inspect views: service worker** opens with no startup errors.
- [ ] Pin Component Studio to the toolbar.
- [ ] Open `music-rows.html`, make it the active tab, click the toolbar button. The Edge **side panel** opens on the right with the Component Studio header, target title, **Pick element**, connection badge, theme button, and **Open Studio**.
- [ ] If the side panel does not open, record the exact Edge Canary version and behavior (this is an Edge-specific platform check: `chrome.sidePanel.open` from the toolbar gesture).

## B. Selection and overlay (T02)

- [ ] Click **Pick element**; hover the second of three identical music rows. Overlay label shows tag, dimensions, and box model; hover box is distinct from locked selection.
- [ ] Scroll the page while picking: overlay follows the element/scroll position.
- [ ] Press Ctrl+Plus / Ctrl+Minus browser zoom or resize the window: overlay bounds stay aligned.
- [ ] Click the second row. It locks without following a link or submitting anything; picker stops intercepting input.
- [ ] Sidebar summary shows tag, ID/classes, dimensions, selector, and ancestor path. Selector is unique and positional fragility is flagged when applicable.
- [ ] Click parent, child, previous sibling, and next sibling controls. Selection marker moves only to the intended element; only one overlay exists.
- [ ] Start picking again, press Escape: picking cancels, no overlays/markers remain if nothing was selected.
- [ ] Keyboard picking: start picking, use Arrow keys and Enter. Focus indicator is visible.
- [ ] Try an inline SVG in `showcase.html`, an open shadow root in `shadow-dom.html` (summary shows Shadow boundary, `host >>> inner`), and a closed shadow host (reported unavailable, no crash).
- [ ] Open `edge://extensions/` or another restricted page: picking is explained as unavailable/restricted, not attempted.

## C. Inspect and real editing (T03)

On `music-rows.html` row 2:

- [ ] **Inspect** shows dimensions, display/position, box sizing, classes/attributes; Declared/Resolved/Inherited/Pending views; matched rules, selectors, priority, inline styles, custom properties, `::before`/`::after`, media conditions, source references. Overridden declarations are only labeled when evidence exists; uncertain attribution is labeled.
- [ ] Inspect tab filter by property works; copy selector/value/declaration works.
- [ ] **Design**: Gap `12px → 18px` updates row 2 immediately; rows 1 and 3 remain `12px`.
- [ ] Border radius `8px → 16px`, accent color, padding, font weight, flex align, and a transition edit update only row 2; computed values in Inspect match the page.
- [ ] Grid tracks and flex container vs child context: test in `showcase.html` or `responsive-card.html`; notes explain when a property applies to the parent.
- [ ] A continuous slider/drag coalesces into **one** undo step; Undo returns the prior value; Redo reapplies; a new edit clears Redo.
- [ ] Per-property reset and per-section reset work; full **Revert** restores row 2 to `gap: 12px`, `border-radius: 8px`, no `style`, no `data-cs-node`, no Studio style sheet.
- [ ] Double-click playback handler and favorite button still work after exiting selection/revert.
- [ ] Press-and-hold original view, **Compare** toggle, and Changes list with old/new values work; Compare itself does not alter the draft/history.
- [ ] Try a property blocked by a stronger rule (for example on `responsive-card.html`): Studio reports the computed mismatch instead of claiming success; no automatic `!important`.
- [ ] Theme switch (light/dark/system) works in the side panel; reduced motion (`edge://settings/accessibility` or OS setting) removes non-essential animation; narrow side panel has no horizontal scroll.

## D. External changes (T04)

- [ ] Pick a row. In fixture DevTools console, run `document.querySelectorAll(".music-row")[1].style.rowGap = "30px"` (or change an edited property in the page's own CSS). Sidebar shows the site's newer value and a conflict/ownership warning; Studio does not overwrite it silently; Revert removes only Studio-owned changes.
- [ ] In DevTools console, replace the selected row: `const r=document.querySelectorAll(".music-row")[1]; r.replaceWith(r.cloneNode(true))`. Sidebar reports the element was replaced, suspends stale edits, and offers a verified candidate for reselection; confirm before editing the replacement.
- [ ] On a single-page-style fixture or the showcase, change `location.hash`/history state if the page updates content: session invalidates/handles route change and requires fresh selection. Studio keeps the workspace draft.
- [ ] Close the source tab: session is revoked/closed, no further commands change another page, workspace keeps the draft (this part is also automated in Chromium).

## E. Round trip, pairing, and sync (T05)

- [ ] Pick row 2; change Gap to `18px`.
- [ ] Open a workspace tab that was **not** previously opened (`npm run preview:site` dev URL). It shows **Extension: not paired** and receives nothing.
- [ ] Click **Connect workspace** in the sidebar with that workspace tab open. Sidebar badge becomes **Live · paired**; workspace chip becomes **Extension paired**. No project is created and no component is transferred.
- [ ] Edit Gap in the workspace right panel to `22px`: page row 2 and sidebar field show `22px`; revision increments; workspace shows new revision.
- [ ] Edit Gap in the sidebar to `24px`: workspace updates to `24px`; both views report the same revision.
- [ ] Try a stale update: in DevTools console of the workspace, call the internal bridge with an old revision if exposed, or rely on the automated unit/security coverage. A stale base revision must be rejected with a conflict, not overwrite newer work.
- [ ] Undo/redo in either view updates both views and the page at a new revision.
- [ ] Switch to Workspace tab and another tab: the sidebar target stays on the music-rows tab. **Retarget to active tab** explicitly switches when you choose it.
- [ ] **Send to Studio** on an unpaired workspace: review dialog appears; **Cancel** sends nothing and leaves the pending state empty. Approve: snapshot is delivered once to the paired workspace and an open Studio tab receives it; the pending status clears.
- [ ] Disconnect/close the workspace: workspace draft remains; page live session remains until you end/revert or close the source tab.

## F. Recovery (T06)

- [ ] Close the side panel and reopen it via the toolbar button: selection/session state is restored from the worker, no duplicate overlay.
- [ ] Restart the service worker (edge://extensions → service worker → reload/inspect → stop, or reload extension): worker recovers the session snapshot; sidebar reconnects with bounded retries; no old commands are replayed; overlay remains single.
- [ ] Reload the workspace tab while the source tab is open: draft restores from IndexedDB/recovery copy; reconnect shows current revision; unsaved work is not silently lost.
- [ ] Close the source tab: session closes/revokes; a new page opened afterwards cannot be changed by stale requests.
- [ ] Reload the extension while a fixture has live edits: stale inline state may remain until one page refresh (documented limitation); after refresh the page is normal and no Studio markers remain.

## G. Capture and privacy (T08)

- [ ] Open `privacy.html`, pick the account card, click **Send to Studio**. Review dialog shows root, descendant count, estimated size, dependencies, missing/omitted resources, redaction/sample options, and preview.
- [ ] Preview and resulting capture contain no password value, no private email/secret text, no `<script>`, no inline handler, no iframe, and no `data-user-id` value. The site-owned `data-cs-node="site-owned-marker"` is not present in the capture and is restored on the page after Revert.
- [ ] Toggle redaction/sample text/omit external resources and confirm the preview updates before approval; Cancel sends nothing.
- [ ] Hover-only never creates a pending transfer or workspace message.
- [ ] Attempt to connect from a different origin/port (for example serve a copy on another localhost port): extension refuses pairing; workspace reports unavailable/not allowed; nothing transfers.
- [ ] Inspect the extension's service worker and workspace Network panel: no unexpected requests; the workspace makes no outbound upload; the extension makes no network requests.
- [ ] Settings shows build version, connection status, target identity, granted capabilities, sanitized recent errors; no captured page text or tokens appear.

## H. Workspace editing and previews (T09)

- [ ] Open Studio without an extension; create a blank component, paste HTML/CSS, import a project file. All local editing works; extension-only actions show a specific unavailable message.
- [ ] Library: create, rename, duplicate, tag, favorite, search, archive, restore, delete; thumbnails are generated locally; empty state explains how to begin.
- [ ] CodeMirror: HTML/CSS/JS tabs, highlighting, line numbers, bracket matching, find/replace, formatting, font size control, copy, undo/redo; text/cursor/scroll preserved when switching files.
- [ ] Type incomplete CSS: draft is kept, diagnostic shows line/column, last valid preview remains, save status shows errors.
- [ ] Make a visual edit: the smallest scoped override is added and visible; manual CSS is preserved; no circular updates between code and controls.
- [ ] States: hover/focus/focus-visible/active/disabled/checked inspection on `states-form.html` or a pasted component; forced preview is labeled simulated; transitions/keyframes are read; cubic-bezier editor, timeline scrub, play/pause/restart/slow, original/edit compare work and stay confined to the preview.
- [ ] Variables: add/rename/delete color/spacing/typography/radius/shadow/motion variables; light and dark values; missing/cycle/fallback reporting; reference preview; component scope vs root scope; live page `:root` is never changed without explicit root scope in export.
- [ ] Color palette: ranked palette from selected element/descendants; deliberate page-wide scan; HEX/RGB/HSL/OKLCH entry with alpha; recent/saved swatches; contrast annotation and preview of accessible suggestion; uncertainty noted for transparency/gradients/images.
- [ ] Breakpoints: 390 phone, 768 tablet, 1440 desktop, custom width/height, orientation swap, fit/100% zoom; actual media queries re-evaluate; layout width and zoom shown separately; container width testing; long text/absent images/narrow parent/increased text size.
- [ ] Editor theme is independent from the component's own theme.
- [ ] JavaScript **Run** renders console output/errors as text in a disposable frame with `sandbox="allow-scripts"` and no same-origin; **Stop**/Restart replace it; network/forms/pop-ups are blocked; no project storage or extension access is available to the script.

## I. Library, variations, persistence (T11)

- [ ] Create named variations (Compact, Spacious, High Contrast), duplicate draft into a variation, compare two variations, load one, restore a checkpoint; export a chosen variation without losing others; checkpoints are separate from undo history.
- [ ] Autosave indicator shows Saving / Saved locally / Unsaved / Save failed accurately. Simulate a full/blocked store (DevTools or test hook) and confirm failure text + Retry save; no silent data loss.
- [ ] Open the same project in two tabs and edit both: second save offers **Load newer copy** instead of overwriting; no silent last-write-wins.
- [ ] Refresh browser: project, variables, variations, checkpoint, and recovery draft restore.
- [ ] Export project JSON and re-import under a new name: distinct ID, original intact, imported JS inert until Run.
- [ ] Storage inspector and Clear local data (with confirmation) work; project library is local to this profile/origin; no analytics/telemetry requests.

## J. Layout and accessibility (T10)

- [ ] Workspace at 320, 390, 768, 1024, and 1440 px widths: no obscured controls or horizontal page scroll; secondary panels move to drawers/tabs; on phones switch canvas/properties/code without losing selection or draft.
- [ ] Canvas component renders at its actual requested viewport width (check 390 px phone does not merely scale a desktop layout for media queries).
- [ ] Resize/collapse panels with keyboard; restore default layout; distraction-free canvas; preferred layout survives reload.
- [ ] Narrow extension side panel at minimum width: usable without horizontal scrolling; dock labels remain reachable.
- [ ] Keyboard-only: logical tab order, visible focus, every icon button has an accessible name/tooltip, dialogs trap/restore focus, Escape closes dialogs, menus/tree navigable with arrows.
- [ ] Reduced motion respected; 200% browser zoom and increased text size kept usable; contrast adequate in light/dark/system themes.
- [ ] Touch targets are adequately sized on narrow layouts.

## K. Tailwind/Preline conversion (T07)

- [ ] Open `tailwind-v3.html`, pick `article.product-card` using hover + ArrowUp + Enter if needed, capture and send to Studio. Conversion review shows original/proposed markup, generated CSS, mapping, preview, sourced/unresolved stats, and warnings. `md:flex-row` media and hover states are converted; unresolved `focus:ring-indigo-500`, `focus:ring-offset-2` are listed with reasons; group/peer context is disclosed.
- [ ] Apply conversion: generated `cs-u-*` classes, `.cs-tw` wrapper, meaningful `product-card` kept, no `@tailwind`; report available. Export standalone and test on a clean page with Tailwind absent.
- [ ] `tailwind-v4.html`: convert a v4 card; confirm `@container`, `oklch()`/theme variables, flattened layers, and dark variant behavior are handled; keep unresolved/context notes.
- [ ] `preline-dropdown.html`: select dropdown root, convert; closed/open CSS state is preserved; report clearly states JavaScript, keyboard, and focus management are **not converted** (initial appearance is not claimed as behavior).
- [ ] Inaccessible compiled stylesheets: import a supplied stylesheet in the review; confirm the evidence source is labeled; never invent breakpoints/states from one computed snapshot.

## L. Export (T12)

- [ ] Export choices: minimal CSS patch (review/replace selector, fragile-selector warning, broader-match warning, breakpoint/state rules, root variable option), standalone component, editable Studio project JSON.
- [ ] Preview file list, dependency summary, missing assets, unresolved behavior before export.
- [ ] ZIP contains only relevant files (`index.html`, `component.html`, `component.css`, optional `component.js`, `assets/`, `INTEGRATION.md`, conversion report if any); repeated exports of unchanged content are byte-identical (apart from intentional metadata).
- [ ] Open exported `index.html` and `component.html` from `file://` and from a static server in a clean profile with Studio, Tailwind, and extension absent. Check 390/768/1440 widths, hover/focus states, dark mode, and that every local asset resolves.
- [ ] Compare screenshots/geometry with the preview; record tolerances and any material differences (fonts are not embedded unless supplied; external resources are omitted and listed).
- [ ] Output has no Studio markers, overlays, extension ID, private paths, credentials, or hidden editor state. `INTEGRATION.md` lists behavior that depended on the original app.
- [ ] Patch export on a copy of the fixture page applies only the intended selector; `>` child combinators and scoped overrides work.

## M. Hosting and production (T13)

- [ ] `dist/site` served under `/component-studio/` (dev/preview server or a nested static server): root loads, assets/fonts/dynamic editor chunk load, hash routes `#/library`, `#/project/<id>`, `#/settings` refresh correctly.
- [x] Production site deployed at `https://clockblocked.github.io/component-studio/` from the `gh-pages` branch; `curl` returned HTTP 200 for the page, JS, and CSS on 2026-12-22. `workspaceUrl` + matching `basePath` set; `npm run package:prod` and `npm run verify:dist` succeed; `manifest.json` `externally_connectable.matches` contains only `https://clockblocked.github.io/component-studio/*` and no dev origins/fixture permissions; `host_permissions` is absent. (Checked outside Edge, not on this checklist run.)
- [ ] Production workspace connects in Edge; another origin is rejected.
- [ ] Workspace UI and extension version on the deployed URL are the ones you built (no stale cache).

## N. Cleanup and repeated use (T14)

- [ ] Repeat pick → edit → send/connect → compare → revert/disconnect at least 20 times on a fixture. After each cycle: no residual `[data-cs-overlay]`, no `data-cs-node`, no Studio `<style>`, no stale banners, no accumulating errors.
- [ ] Page behaves normally afterwards (double-click, favorite, links, forms).
- [ ] Check the page's console and service worker for repeated listeners/errors/memory warnings. Report any growth.
- [ ] Large fixture `large.html`: pick the target row around index 600; verify overlay and selection respond promptly and capture is scoped to the selection, not the page.

## O. Record results

For each failed or unverified item, record: Windows/Edge Canary version, fixture, exact steps, expected vs actual, console output, and screenshot if helpful. Update `docs/test-results.md` and `docs/requirement-checklist.md` with the Edge-specific result. Do not mark an item passed from a Chromium-only run.
