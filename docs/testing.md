# Testing guide

## Commands

```powershell
npm test                 # Vitest unit suite (24 tests)
npm run test:e2e         # Playwright browser suite (11 tests), starts its own server on port 4173
node scripts/run-e2e.js tests/e2e/roundtrip.spec.js --reporter=line
npm run format:check
npm run lint
npm run verify:dist
```

E2E tests need the development extension. `npm run package:prod` leaves a production build in `dist/extension`, so run `npm run build` before `npm run test:e2e`.

`npm run test:e2e` runs `scripts/run-e2e.js`, which:

1. requires `dist/site/index.html` and `dist/extension/manifest.json` (`npm run build` first);
2. starts the static server for `dist/site` at `/component-studio/` and `fixtures/` at `/fixtures/`;
3. launches Playwright with one worker and a fresh browser profile per extension test;
4. loads the unpacked `dist/extension` build into headless Chromium.

E2E tests use `tests/e2e/helpers.js`:

- `launchExtensionContext` = persistent Chromium context with `--load-extension=dist/extension`; derives the extension ID from the service worker URL and checks it in the tests.
- `openSidePanel` = opens `chrome-extension://<id>/sidepanel.html` in a normal tab (the side panel page is the same extension page). This is how the panel is driven in a headless browser; the real Edge side panel gesture is in the manual checklist.
- `openFixture` = opens a fixture at `http://127.0.0.1:4173/fixtures/<name>` and collects page errors.
- `pickTarget` / `selectRow` = bring the intended page to the front, click **Pick element** in the sidebar, move/click the target with real mouse events, wait for the locked selection.
- `setSidebarProperty` / `setWorkspaceProperty` = enter a value through the real input controls, press Enter, wait for synchronization.
- `openCaptureDialog` / `sendToStudio` = open the review dialog, click **Approve and send**, wait for the workspace tab and preview.
- `trackErrors` = collects `pageerror` and console errors. Studio spec ignores only Playwright-injected messages caused by evaluating inside the inert `sandbox=""` preview (`Blocked script execution in 'about:srcdoc'…`).

No mocks are used for extension↔workspace communication. Tests exercise the real built extension, service worker, content script, side panel page, static workspace, IndexedDB, sandboxed previews, and downloads.

## Environment

- Linux container, Node.js 24.22.1, npm 11.19.1.
- Playwright 1.66.1; browser binary: Google Chrome for Testing 161.0.8219.4 (Chromium engine, headless), executable path provided by `scripts/run-e2e.js` from the Playwright cache. Chromium was launched with `--no-sandbox --disable-dev-shm-usage --disable-gpu` for this container.
- Microsoft Edge Canary on Windows 11 was not available. A Chromium pass does not prove an Edge Canary pass. Use [edge-manual-checklist.md](edge-manual-checklist.md) for Edge.

## Unit suite (`tests/unit`)

| File               | Coverage                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `core.test.js`     | `shared/properties.js` valid/invalid/negative/unsafe values, keywords, custom properties, `!important` handling, length conversion only with a reference; color parsing/formatting/contrast/accessible suggestion; selector generation preferring IDs, uniqueness, positional fragility, utility classification; external message contract: accepted types/directions, version/type/payload rejection, unsafe property/value rejection, revision/list/unknown-field validation, workspace origin/path allowlist.                                                                                                                                          |
| `export.test.js`   | Standalone export determinism, scoping, ID/`for`/ARIA/fragment rewriting, keyframe namespacing, override scoping, root-variable policy, JS inclusion only when chosen, remote CSS stripping, local asset replacement, `INTEGRATION.md` behavior disclosure, no Studio markers/extension ID; CSS patch selector + warnings + root variables; `scopeComponentCss`/`namespaceKeyframes`; project validation, import identity change, original intact, live binding stripping; variation/checkpoint copy; variable reference rename preserving strings/comments, cycle/missing detection, preview/export variable CSS; CSS text sanitizer/resource reporting. |
| `tailwind.test.js` | Real fixtures `fixtures/tailwind-v3.html` + `assets/tailwind-v3.css`, `fixtures/tailwind-v4.html` + `assets/tailwind-v4.css`, `fixtures/preline-dropdown.html` + `assets/preline.css`: class conversion via compiled CSS evidence, utility class removal/`cs-u-*` names, preserve mode, renames, original snapshot source, media and hover rules, unresolved focus-ring utilities, group/peer context, v4 `@layer` flattening, `@container`, `oklch()`/custom properties, dark variants, Preline open-state styling preserved and JavaScript/keyboard/focus reported as unconverted.                                                                      |

Run with `npm test` (Vitest 5.1.2, jsdom environment configured in `vitest.config.js`). Latest run: **3 files passed, 24 tests passed**.

## Browser suite (`tests/e2e`)

| Spec                 | Tests | Scenario coverage                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| -------------------- | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `roundtrip.spec.js`  | 4     | Main T02–T05/T11–T12 flow on `music-rows.html` (Escape cancel with no overlays/markers; pick only row 2; live gap 12→18, radius 8→16, accent; revision and field sync sidebar↔workspace both ways including wrap toggle; Compare with two frames and draft unchanged; real 390 px phone width; long title + flex fix; ZIP export files/content; standalone export opened via `file://` at 1440/768/390 with no overflow/Studio/extension artifacts and behavior notes; disconnect cleanup restoring rows and preserving site handlers and workspace draft; persistence after reload). T06 source-tab close revokes session while workspace keeps draft. T14 20 pick/edit/revert cycles (clean listeners/overlays/markers/sessions). T02/T08 privacy fixture capture excludes secrets/scripts/iframe/handlers/data attributes, redacts values, restores site-owned marker. |
| `studio.spec.js`     | 2     | T09/T11 workspace on a pasted project: metrics, hover state simulation, timeline scrub/play/pause/restart/slow, CSS variable add/dark/update, incomplete CSS diagnostics keeping last valid preview, valid CSS apply, HTML edit, Run JS console + sandbox/CSP checks + Stop, variations + checkpoint, Compare A/B, load variation, undo/redo, simulated IndexedDB failure with Save failed/Retry save/recovery, project JSON download/export/re-import under a new name with original intact, refresh persistence, two-tab conflict + Load newer copy. Second test: long unbroken ticket title at 390 px overflows before fix and the scoped overrides CSS fixes it while stored HTML/overrides remain.                                                                                                                                                                   |
| `conversion.spec.js` | 2     | T07 Tailwind v3: capture card on `tailwind-v3.html`, conversion review sourced stats/class mapping/`md:flex-row`/`@media`/no `@tailwind`/report; apply conversion; HTML `cs-tw` wrapper, meaningful `product-card` kept, utility tokens removed; CSS has no `@tailwind`; preview flex; export includes conversion report. Preline: pick dropdown root, convert, report includes keyboard/focus/JavaScript behavior not converted; unresolved/context warnings.                                                                                                                                                                                                                                                                                                                                                                                                            |
| `extras.spec.js`     | 3     | Open shadow root: pick button inside shadow root, summary shows Shadow boundary + `>>>` selector, Inspect explains host `#open-host`, edit radius inside shadow root, handler still runs after selection, closed shadow root stays inaccessible. Large fixture: 1,200 generated rows / 7,223 DOM elements; picker overlay and selection time; single-row radius edit with siblings unchanged and no errors. Pairing: unpaired workspace gets nothing; **Connect workspace** pairs an already open workspace without creating/transferring a component.                                                                                                                                                                                                                                                                                                                    |

Latest run results are in [test-results.md](test-results.md).

## Fixtures

Open `http://127.0.0.1:4173/fixtures/` for the index.

| Fixture                                        | Purpose                                                                                                                                                                                        |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `music-rows.html`                              | Three identical music rows; second row is the scenario target; double-click playback handler and favorite button verify page handlers still work; pseudo-element title color; accent variable. |
| `privacy.html`                                 | Private form values, credentials, inline handlers, iframe, script, tracking/identifier `data-*`, site-owned `data-cs-node` marker.                                                             |
| `tailwind-v3.html` + `assets/tailwind-v3.css`  | Compiled Tailwind v3 output: responsive, hover/focus, group/peer, ring/shadow, arbitrary values, opacity modifiers, unresolved focus-ring helpers.                                             |
| `tailwind-v4.html` + `assets/tailwind-v4.css`  | Compiled v4-style output: `@layer` order, `@container`, `oklch()` theme variables, dark variant nested selector.                                                                               |
| `preline-dropdown.html` + `assets/preline.css` | Preline-style dropdown with `.open` state and JavaScript/keyboard/focus behavior.                                                                                                              |
| `shadow-dom.html`                              | Open and closed shadow roots plus a light-DOM control.                                                                                                                                         |
| `large.html`                                   | Generates 1,200 rows (7,223 elements) for picking/capture benchmarking.                                                                                                                        |
| `responsive-card.html`                         | Pricing card with responsive layout, container media, pseudo-elements.                                                                                                                         |
| `states-form.html`                             | Enabled/disabled/checked/focus states and form controls.                                                                                                                                       |
| `showcase.html`                                | Navigation, cards, buttons, grid, menus, inline SVG, pseudo-elements for general component coverage.                                                                                           |

Fixtures are only local test pages. The product does not hardcode their data; practice pages are not seeded into the library.

## Manual checks not automated

The following acceptance items are implemented but not covered end-to-end here, or depend on Edge:

- T02 zoom/Ctrl+wheel, scroll inside nested containers, rotated/transformed element bounds, parent/child/sibling toolbar buttons clicked through the UI, keyboard-only picking (Arrow keys/Enter). The picker code implements these; only mouse picking, Escape cancel, and overlay counts are automated.
- T03 flex alignment, grid track controls, transitions, per-property/section reset, one-undo-step drag coalescing through the UI. Unit tests cover definitions and conversion; workspace tests cover CSS/HTML edits.
- T04 explicit external-change UI flows (fixture changing an edited property, replacing the selected node, SPA navigation). Conflict/suspension code and UI exist; the automated suite does not drive a custom external-mutation fixture. See the manual steps in [edge-manual-checklist.md](edge-manual-checklist.md).
- T06 sidebar close/reopen, service worker suspend/restart, workspace reload while source tab remains open; T06 source-tab close is automated.
- T07 conversion of ordinary CSS, inline styles, custom properties, inaccessible stylesheets, pseudo-elements, responsive card, grid fixtures; Tailwind v3/v4 and Preline fixtures have unit coverage; v3 and Preline have browser coverage; v4 browser conversion is not automated.
- T08 unauthorized senders, unrelated frames, malformed payloads, invalid revisions, disallowed properties, expired sessions: protocol validation is unit-tested; malformed sender/origin rejection is not driven through a second origin in a browser test.
- T09 breakpoint-specific edits, state combinations, independent editor/component themes, editor font size, find/replace keyboard shortcuts are implemented but not all automated.
- T10 workspace at 320/768/1024/1440 px, narrow sidebar at minimum width, keyboard-only use, focus restoration, reduced motion, text enlargement, high zoom. Automated layout checks cover 1440 workspace, 390 phone preview width, and a narrow sidebar icon-only CSS rule; full matrix is manual.
- T11 variation restore flow beyond checkpoint creation, backup restore through UI beyond project JSON re-import, two-tab conflict is automated.
- T12 pixel screenshot comparison (jsdom/geometry/computed values are checked; `pixelmatch`/`pngjs` are installed but no visual snapshot baseline is checked in).
- T13 serving `dist/site` beneath a non-root path is what every E2E run does (`/component-studio/`). The live site at `https://clockblocked.github.io/component-studio/` was checked with `curl` (HTTP 200 for page, JS, CSS). Route refresh, production extension pairing, and origin rejection need manual checks in Edge (see the checklist).
- T14 20 cycles are automated; listener counts/memory trends beyond residual DOM marker/overlay/session style counts are not instrumented.

## Adding tests

- Unit tests: add `tests/unit/<area>.test.js`; Vitest picks up `tests/unit/**/*.test.js` with jsdom.
- Browser tests: add `tests/e2e/<area>.spec.js`, import helpers, launch a fresh extension context. Never reuse a persistent profile between tests. Prefer real controls and computed styles over internal module calls. If you add a fixture, link it from `fixtures/index.html` and document it here.
- Keep E2E runtime bounded: the full suite currently takes about 4 minutes. Use `-g "name"` to run one test.
