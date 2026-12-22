# Installation, Edge setup, and GitHub Pages deployment

## 1. Prerequisites

Tested versions in this environment:

- Node.js **24.22.1** with npm **11.19.1** (Linux container). Windows 11 with Node 20+ should work; use a current LTS or newer.
- Microsoft Edge Canary on Windows 11 (target browser). **Not available in this environment**; all browser tests ran in Google Chrome for Testing 161.0.8219.4 through Playwright 1.66.1.
- Playwright Chromium for browser tests: `npx playwright install chromium` (once). On Windows no extra system libraries are needed.
- Optional: VS Code with ESLint and Prettier extensions.

The repository contains `package-lock.json`. Use `npm ci` for a reproducible install.

## 2. Clean install and build (PowerShell)

Run from the repository root:

```powershell
npm ci
npm run build
npm run verify:dist
npm run package
```

Expected results:

- `npm ci` installs 177 packages and exits 0. npm 11 may report `esbuild@0.28.2 (postinstall: node install.js)` under install-scripts; the build still works because the platform binary comes from the locked optional dependency.
- `npm run build` writes `dist\extension\` and `dist\site\`. Build output:
  - `dist/site`: 7 files, 3 JS chunks, about 1.1 MB (warnings about chunk size and dynamic imports are expected).
  - `dist/extension`: `manifest.json`, `background.js`, `content.js`, `sidepanel.js`, `sidepanel.css`, `sidepanel.html`, `icons/icon16.png` … `icon128.png`.
- `npm run verify:dist` prints `✓` checks and ends with `All dist verification checks passed.` It checks the dev or production trust rules that match the current build.
- `npm run package` writes:
  - `dist\packages\component-studio-extension-1.0.0-dev.zip`
  - `dist\packages\component-studio-site-1.0.0.zip`
- `npm run package:prod` writes `dist\packages\component-studio-extension-1.0.0-prod.zip` and `component-studio-site-1.0.0.zip`, and replaces `dist\extension` with the production build.

Clean-install check observed in this environment: `npm ci` exit 0; `npm run format:check`, `npm run lint` (0 errors, 48 warnings), and `npm test` (24 passed) all pass after the clean install.

## 3. Configuration source

Edit `studio.config.json` only:

| Field          | Current value                                      | Notes                                                                                    |
| -------------- | -------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `projectName`  | `component-studio`                                 | Display metadata.                                                                        |
| `extensionId`  | `bgjnkamekcdfogedpngolkkaokcllina`                 | Derived from `extension/extension-key.txt`. Must be 32 lowercase letters `a`–`p`.        |
| `workspaceUrl` | `https://clockblocked.github.io/component-studio/` | Production HTTPS GitHub Pages URL. Set to the live site.                                 |
| `basePath`     | `/component-studio/`                               | Repository subpath. Must match the production URL path, or `/` for a custom domain root. |
| `devOrigins`   | localhost/127.0.0.1 on ports 5173 and 4173         | Development trust rules; never shipped in production.                                    |
| `limits`       | capture/message/history/asset/import limits        | See [test-results.md](test-results.md#limits-and-how-to-adjust-them).                    |

`extension/extension-key.txt` holds `KEY=<base64 public key>`. It gives the unpacked extension the stable public ID above and is not a secret. `scripts/verify-dist.js` and `scripts/build-extension.js` read both files.

Useful checks:

```powershell
npm run check:config
npm run verify:dist
```

A missing or invalid production `workspaceUrl` produces a precise error from `npm run package:prod` while the dev build stays usable. No wildcard trust rule or guessed origin is shipped.

## 4. Start the local workspace and fixtures

In a PowerShell terminal kept open:

```powershell
npm run preview:site
```

This serves the built `dist\site` under `http://127.0.0.1:4173/component-studio/` and the fixtures at `http://127.0.0.1:4173/fixtures/`. Open the fixture index in Edge Canary: `http://127.0.0.1:4173/fixtures/`.

For source edits use `npm run dev` (`http://127.0.0.1:5173/component-studio/`). Build the extension separately with `npm run build:extension` after source changes; rebuild the site before `npm run preview:site` or after editing the workspace with `npm run build` (dev server not required).

## 5. Load the unpacked extension in Edge Canary

1. Build first: `npm run build`. Confirm `dist\extension\manifest.json` exists.
2. Open `edge://extensions/`.
3. Enable **Developer mode** (left sidebar or top bar depending on Edge version).
4. Click **Load unpacked**.
5. Select the `dist\extension` folder (the folder itself, not a file inside it).
6. Confirm **Component Studio** appears with no error badge. The public ID should read `bgjnkamekcdfogedpngolkkaokcllina`.
7. Pin it: click the puzzle-piece **Extensions** icon in the toolbar and click the pin next to Component Studio.
8. Open `http://127.0.0.1:4173/fixtures/music-rows.html` and make that tab active.
9. Click the **Component Studio** toolbar button. Edge opens the side panel. If it does not open automatically, click the side panel icon in the toolbar and choose Component Studio; the panel stays tied to the window.
10. After changing extension code, run `npm run build:extension`, then click **Reload** on the extension card in `edge://extensions/`. Existing fixture tabs keep the old content script until you refresh them.

Documented platform APIs used:

- `chrome.sidePanel.setPanelBehavior` and `chrome.sidePanel.open` for the toolbar/side panel user gesture.
- `chrome.scripting.executeScript` with `activeTab` to install the packaged content script on the selected tab.
- `chrome.runtime.onConnect` (internal sidebar port) and `chrome.runtime.onConnectExternal` (workspace port) with `externally_connectable`.
- `chrome.tabs.sendMessage` for directed content-script requests.
- `chrome.storage.session` for minimal recovery metadata (`cs.session.snapshot` and preferences); project data stays in the website's IndexedDB.

Official references: [Edge sidebar extensions](https://learn.microsoft.com/en-us/microsoft-edge/extensions/developer-guide/sidebar), [Edge API support](https://learn.microsoft.com/en-us/microsoft-edge/extensions/developer-guide/api-support), [Extension messaging](https://developer.chrome.com/docs/extensions/develop/concepts/messaging), [externally_connectable](https://developer.chrome.com/docs/extensions/reference/manifest/externally-connectable), [Service worker lifecycle](https://developer.chrome.com/docs/extensions/develop/concepts/service-workers/lifecycle), [Stay secure](https://developer.chrome.com/docs/extensions/develop/security-privacy/stay-secure), [iframe element](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/iframe), [GitHub Pages](https://docs.github.com/en/pages/getting-started-with-github-pages/what-is-github-pages).

## 6. Inspect each context separately

| Context        | How to open DevTools                                                                                                                                        | What to look for                                                                           |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Side panel     | Right-click inside the side panel → **Inspect** (or open `chrome-extension://bgjnkamekcdfogedpngolkkaokcllina/sidepanel.html` in a tab during development). | Console errors, sidebar state, banners.                                                    |
| Service worker | `edge://extensions/` → Component Studio → **Inspect views: service worker** (or `chrome://serviceworker-internals` in Chromium).                            | Routing errors, pairing state, diagnostics.                                                |
| Content script | Fixture tab DevTools → **Sources → Content scripts** → Component Studio. Page console also shows content-script errors.                                     | Picker listeners, overlay node `[data-cs-overlay]`, marker `data-cs-node`.                 |
| Workspace      | DevTools on `http://127.0.0.1:4173/component-studio/`.                                                                                                      | Connection state in **Settings**, IndexedDB `component-studio@…`, sanitized operation log. |

The workspace **Settings** page shows build version, connection status, effective extension ID, paired session, granted capabilities, storage location, and recent sanitized errors. It never logs page text or raw messages.

## 7. Connect the workspace

Two explicit paths exist:

- **Send to Studio** (sidebar): pick an element → **Send to Studio** → review the capture dialog → **Approve and send**. The extension either delivers to an already open paired workspace tab or opens the configured workspace with `#cs-ext=<extensionId>&cs-action=pair`, which the workspace validates and removes from the address. The workspace sends `studio.hello` on the `component-studio` external port; the extension validates the sender URL, origin, and path, then pairs and delivers the pending transfer.
- **Connect workspace** (sidebar dock): pick an element → **Connect workspace**. If an allowed workspace tab is already connected to the extension, it pairs with the active live session without transferring a component. Otherwise the extension opens the workspace; pairing completes after you confirm in the workspace or after the hello handshake completes.

Opening the workspace by itself does not pair it or grant access. If the automatic ID handshake is blocked, open **Settings** in the workspace and enter the public extension ID manually, then click **Connect**. The ID identifies the extension; it does not authorize data by itself.

To disconnect, close the workspace tab, run **Revert & end** / **Revert** in the sidebar, or use the workspace Disconnect action. The original page is restored; the saved workspace draft remains.

## 8. Verify the first round trip

1. With `music-rows.html` active, click **Pick element**, hover the second music row, and click it. Side panel shows tag `li` (or the row element), dimensions, and selector.
2. In **Design**, search `gap` and enter `18px`. The second row updates immediately; rows 1 and 3 keep `12px`.
3. Change `border-radius` to `16px` and set a border/accent color. The live badge revision increases.
4. Click **Compare** to toggle the original view, then click again to return.
5. Click **Send to Studio**, review the capture dialog, then **Approve and send**. Wait for the workspace editor to open with the component.
6. In the workspace right panel, change Gap to `22px`. The page's second row and the sidebar field show `22px` with a new revision.
7. In the sidebar, change Gap to `24px`. The workspace shows `24px` and the next revision.
8. In the workspace, switch the device to Phone (390 px), add a very long title text, and add scoped overrides CSS `.cs-component .music-row { min-width: 0 } .cs-component .music-title { overflow-wrap: anywhere }` (adjust selector to the title in your capture). Compare and verify no horizontal overflow.
9. **Export → Standalone component → Prepare export → Download ZIP bundle**. Unzip, open `index.html` directly from disk (no server, no extension). It renders the component with the exported gap, radius, and color.
10. Click **Revert** in the sidebar or close the source tab. Rows return to `gap: 12px`, `border-radius: 8px`, no inline `style`, no `data-cs-node` markers, and the page's double-click and favorite handlers still work.

The automated version of these steps is in `tests/e2e/roundtrip.spec.js`.

## 9. Development workflow

- Run the workspace dev server: `npm run dev` (`http://127.0.0.1:5173/component-studio/`). The dev manifest already trusts `http://localhost:5173` and `http://127.0.0.1:5173` at `/component-studio/*`.
- Build extension after changes: `npm run build:extension`; or both products: `npm run build`.
- E2E tests expect built artifacts in `dist/`. `npm run test:e2e` starts its own static server on port 4173. Stop any server already using port 4173 first (for example, stop `npm run preview:site`).
- Run one browser spec directly: `node scripts/run-e2e.js tests/e2e/roundtrip.spec.js --reporter=line`.
- On a normal desktop, `npx playwright install chromium` is the only browser setup needed. `scripts/run-e2e.js` also reads optional `CHROMIUM_EXECUTABLE_PATH`, `CHROMIUM_LIB_DIR`, and `FONTCONFIG_*` variables for minimal Linux containers. It does not need these on Windows.

## 10. GitHub Pages deployment

Only `dist/site` is deployed. The extension ZIP stays separate.

**Current deployment (2026-12-22):** the workspace is live at <https://clockblocked.github.io/component-studio/>. The source is in <https://github.com/ClockBlocked/component-studio> (`main`). Pages builds from the `gh-pages` branch (branch source, legacy builder) because GitHub Actions did not start: the check run reported `The job was not started because your account is locked due to a billing issue.` The page and its JS/CSS assets returned HTTP 200 on 2026-12-22.

To update the live site after changing workspace code:

```powershell
npm run publish:site
```

This script builds `dist/site`, writes its contents (including `.nojekyll` and `404.html`) as a commit on the `gh-pages` branch, and force-pushes that branch to `origin`. It needs normal git credentials for GitHub (for example an askpass helper or `GITHUB_TOKEN`). Do not push `dist/site` to `main`.

[`.github/workflows/deploy-pages.yml`](../.github/workflows/deploy-pages.yml) is kept for manual `workflow_dispatch` use only. Use it only after the account billing issue is resolved and **Settings → Pages → Source** is changed to **GitHub Actions**.

Repository settings used for the live site:

1. Public repository `component-studio`, `basePath` `/component-studio/` in `studio.config.json`, and Pages source **Deploy from a branch → `gh-pages` / `/ (root)`**.
2. Push workspace changes with `npm run publish:site`. The Pages branch build starts automatically.

General setup from scratch:

Repository settings needed:

1. Repository name `component-studio`, or change `basePath` in `studio.config.json` to `/<repository-name>/`. For a custom domain root, use `/`.
2. GitHub repository → **Settings → Pages → Build and deployment → Source: GitHub Actions**.
3. Push the repository to GitHub. The included workflow [`.github/workflows/deploy-pages.yml`](../.github/workflows/deploy-pages.yml) runs `npm ci` and `npm run build:site` and publishes `dist/site` on pushes to `main` or by manual `workflow_dispatch`.
4. Manual alternative: run `npm run build:site`, then publish the contents of `dist/site` to a `gh-pages` branch or any static host under the configured base path. `dist/site` already contains `.nojekyll` and `404.html`.
5. The site uses hash routing (`#/library`, `#/project/<id>`, `#/settings`), so refreshes and direct navigation work on static hosting without server rewrites. Assets are built with the configured `basePath`; `.js`, `.css`, fonts, and dynamic imports are all relative to it.

After the site is live, connect the production extension:

1. Set `workspaceUrl` in `studio.config.json` to the exact HTTPS URL, including the base path. It is already set to `https://clockblocked.github.io/component-studio/`. It must be `https://`, contain no query/fragment/credentials, not be localhost, and its pathname must equal `basePath`.
2. Run:

```powershell
npm run check:config
npm run build:extension:prod
npm run package:prod
npm run verify:dist
```

3. `npm run package:prod` writes the production extension ZIP and copies the production extension into `dist\extension`. Its manifest `externally_connectable.matches` contains only the configured HTTPS origin and project path; development origins and fixture `host_permissions` are excluded.
4. Load the production `dist\extension` unpacked (or the packaged ZIP contents) in Edge Canary, open the deployed workspace, pick an element, and click **Connect workspace** or **Send to Studio**. Confirm the workspace shows **Extension paired** and the sidebar shows **Live · paired**.
5. Confirm another origin is rejected: open the workspace from a different origin/port and check that the connection remains unavailable. The extension validates the browser-provided sender URL, origin, and path at runtime as well as in `externally_connectable`.
6. Validate a refresh on a component route: open the workspace, create or open a project, press F5; the hash route restores the project from IndexedDB.

Rollback: redeploy a previous `dist/site` artifact. Because the site uses hashed asset filenames and no service worker, a normal reload picks up the new version. A service worker for offline caching is intentionally not included, so there is no stale app-shell cache to clear.

## 11. Reproduce the artifacts

```powershell
npm ci
npm run build
npm run verify:dist
npm run package
npm test
npm run test:e2e
```

Deterministic ZIP output: entries use sorted paths and a fixed timestamp (1980-01-01 UTC), so repeated exports of unchanged content produce identical bytes apart from intentional metadata.
