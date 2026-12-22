# Troubleshooting

## Install, build, and tests

**`npm ci` warns about `esbuild@0.28.2 (postinstall: node install.js)`**
npm 11's install-scripts allowlist notice. The install and builds succeed because the locked platform binary is present. To silence the notice, review with `npm install-scripts ls` and approve `esbuild` if your npm version supports it. Do not change the lockfile for this.

**`npm run test:e2e` fails with `Could not start the local static server on port 4173`**
Another server (commonly `npm run preview:site`) is using port 4173. Stop it, then run `npm run test:e2e` again. The E2E runner starts and stops its own server.

**E2E fails with a missing browser**
Run `npx playwright install chromium`. On Windows no extra libraries are needed. In minimal Linux containers, set `CHROMIUM_LIB_DIR` and font variables as described in `scripts/run-e2e.js`, or run on a normal desktop.

**`npm run test:e2e` says built artifacts are missing**
Run `npm run build` first. `scripts/run-e2e.js` expects `dist/site/index.html` and `dist/extension/manifest.json`.

**`npm run format:check` fails on a file you edited**
Run `npm run format` (Prettier), or `npx prettier --write <file>`. Generated folders (`dist`, `node_modules`, `test-results`, `playwright-report`) and `extension/icons` are ignored by `.prettierignore`.

## Production packaging

**`npm run package:prod` fails with "Production workspaceUrl is not configured"**
Expected only when `workspaceUrl` is empty. This repository already sets it to the live Pages URL. For a different URL, edit `studio.config.json`:

```json
"workspaceUrl": "https://<owner>.github.io/component-studio/",
"basePath": "/component-studio/"
```

Then run `npm run check:config`, `npm run build:extension:prod`, and `npm run package:prod`. The URL must be `https://`, contain no query/fragment/credentials, not be localhost, and its pathname must equal `basePath` (use `/` for a custom domain root). Dev builds and `npm run package` do not need this value.

**`basePath` mismatch error**
The pathname of `workspaceUrl` must match `basePath`. For a repository named `my-tool`, set `"basePath": "/my-tool/"` and `"workspaceUrl": "https://<owner>.github.io/my-tool/"`. Rebuild the site and extension after changing it.

## GitHub Pages deployment

**The live site shows 404 or does not update**
The live site at `https://clockblocked.github.io/component-studio/` is built from the `gh-pages` branch, not by GitHub Actions. After changing workspace code, run `npm run publish:site`. It builds `dist/site`, writes a commit to `gh-pages`, and pushes it. In **Settings → Pages**, the source must be **Deploy from a branch → `gh-pages` / `/ (root)`**.

**Actions run fails with "your account is locked due to a billing issue"**
This is an account-level GitHub billing lock, not a repository error. The branch deploy (`npm run publish:site`) does not use Actions and still works. The workflow file stays manual-only (`workflow_dispatch`) until the account issue is resolved.

## Extension loading and connection

**The toolbar button does nothing or the side panel does not open**
Confirm you loaded the folder that contains `manifest.json` (`dist\extension`), not `dist` or `extension` source. Use `dist\extension` after `npm run build`. For production, use the production build. Edge Canary must support side panels (Edge 114+; Chromium 116+ equivalent). Edge-specific behavior was not verified in this environment; see [edge-manual-checklist.md](edge-manual-checklist.md).

**Extension ID differs from `bgjnkamekcdfogedpngolkkaokcllina`**
The manifest `key` from `extension/extension-key.txt` gives the stable ID. If it differs, the built manifest may be from a different source or the key was not injected. Rebuild (`npm run build`) and reload the extension. If you load a production build in a different browser profile, the ID stays the same because it is derived from the key.

**Workspace shows "Extension: not paired"**

1. Confirm the dev extension is loaded and enabled and the workspace origin/port is allowed. Development build: `http://127.0.0.1:4173/component-studio/` or `5173`. Production: exactly the configured HTTPS origin and path.
2. Pick an element in the sidebar first.
3. Click **Connect workspace** in the sidebar dock, or **Send to Studio → Approve and send**.
4. If the tab was opened by the extension and still shows unpaired, reload the workspace tab and click **Connect workspace** again. Opening the workspace alone is intentionally insufficient.
5. In the workspace, open **Settings** and check the effective extension ID. Enter `bgjnkamekcdfogedpngolkkaokcllina` manually if the fragment handshake did not arrive, then click **Connect**.
6. Check the service worker console (`edge://extensions` → Inspect views) for `NOT_ALLOWED` errors caused by a wrong origin or path. Other projects on the same `github.io` origin are a separate trust boundary; path validation still applies.

**Workspace shows "Extension unavailable"**
Either the extension is not installed/enabled in this browser profile, the externally connectable origin does not match, or you are in a browser/profile where `chrome.runtime.connect` cannot reach the extension. The workspace still works without the extension: paste HTML/CSS, create a blank component, or import a project JSON.

**Sidebar shows "Reconnecting…"**
The service worker was suspended or the extension was reloaded. The sidebar retries with bounded backoff. If it does not recover within a few seconds, reload the side panel tab or refresh the fixture tab and click the toolbar button again. After changing extension source, run `npm run build:extension`, press **Reload** in `edge://extensions`, and refresh fixture tabs so they receive the new content script.

**Sidebar badge says "Live · not paired"**
The selection session exists but no workspace is paired. Click **Connect workspace** or **Send to Studio**. Live edits still work on the page; nothing is sent to an unpaired workspace.

## Picking and live editing

**"Restricted page" or picking unavailable**
Edge internal pages (`edge://`, `chrome://`), extension pages, the Chrome Web Store, PDF viewers, and cross-origin frames are restricted by the browser. Open an ordinary `http://`, `https://`, or local fixture page. The extension does not try to bypass these restrictions.

**Picker selects the wrong tab**
The session is pinned to the tab that was active when you clicked Pick or the toolbar button. Switching tabs does not retarget it. Return to the source tab and use **Retarget to active tab** from the sidebar when you deliberately want to move the session to the active tab.

**Picker does not respond in an iframe**
Only the top frame is inspected. Cross-origin child frames cannot be read. Same-origin iframe content is not targeted by the top-frame picker.

**Clicking a link or submitting a form during picking**
While picking is active, Studio captures clicks, pointer events, submit, double-click, and context menu, prevents default behavior, and stops propagation. After the element is locked, interception is released, so the site's own handlers work normally. If a picker session seems stuck, press Escape or click **Cancel picking**, then start again.

**Element is inside an open shadow root**
Supported. Hover shows the inner element; the sidebar summary includes **Shadow boundary** and a `host >>> inner` selector, and Inspect → Element, fonts & sources explains the host. Closed shadow roots cannot be read by browser design and are reported as unavailable without bypassing restrictions.

**"The selected element was replaced" / edits paused**
The application rerendered or replaced the selected node. Studio preserves the site's new DOM, suspends stale edits, and offers verified reselection. Confirm the candidate before editing a replacement. If the page navigated to a single-page-app route, the old session is invalidated; pick the element again on the new route.

**My edit looks applied but the page did not change**
Studio verifies the requested value against `getComputedStyle`. A stronger site rule, `!important`, transition, animation, or layout constraint can prevent the appearance. The inspector reports the actual computed value and conflict/ownership details instead of adding `!important` automatically. Use the priority control deliberately, check matched rules in **Inspect**, or choose a different property.

**The site changed a property during my session**
Studio preserves the site's newer value and flags a conflict. Revert removes only Studio-owned overrides. Reload the page if the site and Studio cannot agree.

**After reloading/removing the extension the page still shows old inline styles**
Extension reload, extension removal, browser shutdown, or a crashed worker can terminate the content script before cleanup. Studio's overrides are non-destructive: refresh the page to restore the original appearance. A forced removal of the extension cannot send cleanup messages; one refresh is required.

**Values in Monospace/editor look different from the page**
`getComputedStyle` returns resolved values; authored expressions such as `clamp()`, `rem`, or `var()` are preserved where CSSOM exposes them and otherwise labeled as resolved pixels. See the inspector's origin/confidence hints.

## Capture and conversion

**"Transfer expired" or pending transfer never arrives**
An approved transfer expires after 5 minutes (`limits.pendingTransferMs`). Approve and send again. The sidebar shows pending status and offers **Cancel**. If the workspace opens late, click **Connect workspace** or send again.

**Capture is blocked as too large**
The default limits are 2 MB estimated capture and 4,000 nodes. Pick a smaller element or a deliberately chosen parent instead of the whole page. Limits are adjustable in `studio.config.json` (`maxCaptureBytes`, `maxSnapshotNodes`, `maxRules`, `maxMessageBytes`); rebuild the extension after changing them. Studio never silently truncates: it reports the limit.

**Privacy fixture or capture includes unexpected text**
Open the capture dialog preview and enable redaction or sample-text replacement before approving. Automatic sanitization cannot identify every private string. Do not approve content you are not allowed to copy. Report missing filters against `shared/sanitize.js`.

**Tailwind/Preline conversion leaves unresolved items**
Unresolved utilities are listed with reasons in the review and in `CONVERSION_REPORT.md`. Typical causes are compiled rules that are not present in accessible CSS (for example focus-ring helpers) or context classes not on the component (`group`, `peer`, dark wrapper). Import the compiled Tailwind stylesheet in the conversion review to supply evidence. For Preline dropdowns, CSS closed/open states convert, but JavaScript, keyboard handling, and focus management are explicitly reported as **not converted**; reimplement them in your app. The original snapshot stays available for reconversion.

**Conversion changes layout because of missing context**
The converter wraps output in `.cs-tw` and lists context dependencies and preflight effects. Check the review warnings and test the export on a clean page with Tailwind/Preline absent. If a named Tailwind layer/utility was not accessible, supply the stylesheet.

## Workspace editing and storage

**Incomplete CSS shows an error and the preview stops updating**
This is expected: the draft is kept, diagnostics show line/column (for example **Unclosed block**, Line 1, Col 1), and the last valid preview stays. Fix the syntax or press **Undo** in the editor. The save status shows **Unsaved draft (errors)**.

**"Save failed" / "Retry save" / "Browser storage is full"**
IndexedDB quota is exhausted or storage is blocked (private browsing, strict settings). Export a project JSON backup, delete archived/unneeded projects, retry saving, or free disk space. The failed save keeps your in-memory draft and offers **Retry save**; it never silently claims success. If IndexedDB is unavailable entirely, paste/code/export still work in the session.

**"This project changed in another tab"**
Two workspace tabs edited the same project. Reloading to get the last stored revision would discard uncommitted local edits, so Studio stops and offers **Load newer copy**. Export or copy your work from the older tab first if you need both.

**A blank preview or console message about `about:srcdoc`**
Component previews use `sandbox=""` (scripts disabled). Test tooling that evaluates inside the frame may log a blocked-script message; that is the expected security behavior, not a Studio error. Use the explicit **Run** action in the JavaScript panel to run code you wrote.

**Run JavaScript shows errors but nothing changes**
The runtime runs in a disposable `sandbox="allow-scripts"` iframe with no network, storage, forms, or same-origin access. `fetch`, `localStorage`, top navigation, pop-ups, and downloads are blocked by design. Only console output and runtime errors are shown; **Stop** removes the runtime frame.

**CodeMirror editor did not load**
The editor is bundled locally and lazy-loaded through a dynamic import. If the chunk is missing, run `npm run build` and reload; with `npm run preview:site`, confirm all files in `dist/site/assets` were copied. A missing chunk is shown as an editor error, not a silent blank.

**Settings, storage inspection, or delete**
Open **Settings** in the workspace to see build version, connection details, storage namespace, limits, and a storage inspector. Delete individual projects from the library, or use the confirmed **Clear local data** action. Clearing data removes IndexedDB projects and local preferences for this origin.

## Export

**"ZIP could not be generated: date not in range 1980-2099"**
This was fixed by using a fixed 1980-01-01 UTC timestamp for ZIP entries. If you see it, ensure `studio/panels/export.js` and `scripts/package.js` use `new Date(Date.UTC(1980, 0, 1))`, rebuild, and retry.

**Export button says the selector is fragile or invalid**
Patch export lets you review or replace the selector. Positional selectors (`:nth-of-type`, `:nth-child`) are flagged. Patch selectors cannot contain `{ } ; <` or `@import`; the child combinator `>` is allowed. Standalone export uses a scoped class instead of the source selector.

**Exported CSS/HTML still shows missing images**
Remote resources are stripped and reported in the export warnings and `INTEGRATION.md`. Add a local replacement asset in the workspace or copy the asset beside the export manually. The standalone `index.html` works from `file://` and a static server without Studio or Tailwind.

## Where to look next

- Sidebar **Diagnostics** button or workspace **Settings**: sanitized recent errors, connection state, build version.
- Service worker console: routing and validation errors.
- Fixture page DevTools: overlay host `[data-cs-overlay]`, marker `[data-cs-node]`, Studio style sheet.
- Run `npm test` and `node scripts/run-e2e.js tests/e2e/<spec>.spec.js --reporter=line` for regressions.
- Known unverified items are listed in [requirement-checklist.md](requirement-checklist.md) and [edge-manual-checklist.md](edge-manual-checklist.md).
