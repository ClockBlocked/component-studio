# Component Studio

Component Studio is a visual component inspector and CSS workspace. Pick one element on a real web page in Microsoft Edge Canary, inspect its CSS, change it live, send the sanitized component to a static GitHub Pages workspace, refine it at several screen sizes and states, compare versions, preview approved edits back on the original element, and export clean HTML/CSS/JS files that run without Studio or Tailwind.

The workspace is a static web application. It needs no server process, database, paid API, account, or extension store listing. Local projects stay in the browser profile.

Live workspace: <https://clockblocked.github.io/component-studio/>. Repository: <https://github.com/ClockBlocked/component-studio>.

## What you get

| Path              | Purpose                                                                                                                                                 |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `extension/`      | Manifest V3 source: background service worker, content script, side panel views, styles, icons, stable public key.                                      |
| `studio/`         | Static workspace: library, DOM tree, isolated previews, CodeMirror 6 editor, inspector, states, motion, variables, Tailwind/Preline conversion, export. |
| `shared/`         | Shared data model, property definitions, CSS/color/selector/sanitize/export logic, message contract, UI tokens and controls.                            |
| `fixtures/`       | Local practice pages: music rows, privacy, Tailwind v3/v4, Preline-style dropdown, shadow DOM, large benchmark, responsive card, form states, showcase. |
| `tests/`          | Vitest unit tests (`tests/unit/`) and Playwright browser tests (`tests/e2e/`).                                                                          |
| `scripts/`        | Build, verify, package, config check, local static server, E2E runner.                                                                                  |
| `docs/`           | Installation, architecture, privacy, troubleshooting, testing, Edge checklist, requirement checklist, test results.                                     |
| `dist/extension/` | Ready-to-load unpacked extension (created by `npm run build`).                                                                                          |
| `dist/site/`      | Deployable static workspace for a GitHub Pages project subpath.                                                                                         |
| `dist/packages/`  | Deterministic ZIP packages for the extension and website.                                                                                               |

## Tested environment

- Node.js **24.22.1**, npm **11.19.1** (Linux container, `npm ci` from the lockfile).
- Playwright **1.66.1** with **Google Chrome for Testing 161.0.8219.4** (Chromium engine, headless) for browser tests.
- Microsoft Edge Canary on Windows 11 was **not available** in this environment. Extension-specific Edge behavior is implemented against documented Manifest V3 APIs and listed in the manual checklist: [docs/edge-manual-checklist.md](docs/edge-manual-checklist.md).

## Quick start (Windows 11, PowerShell)

```powershell
# 1. Install locked dependencies
npm ci

# 2. Build the dev extension and the static workspace
npm run build

# 3. Start the local workspace on http://127.0.0.1:4173/component-studio/
npm run preview:site

# 4. In another terminal, run the automated checks (optional)
npm test
npm run test:e2e
```

Then load the unpacked extension:

1. Open `edge://extensions/` in Microsoft Edge Canary.
2. Turn on **Developer mode**.
3. Choose **Load unpacked** and select the `dist\extension` folder (the folder that contains `manifest.json`).
4. Pin **Component Studio** to the toolbar.
5. Open the fixture index at `http://127.0.0.1:4173/fixtures/` and open `music-rows.html`.

Full steps, GitHub Pages deployment, and verification are in [docs/installation.md](docs/installation.md).

## First round trip

1. Click the Component Studio toolbar button. The side panel opens on the active tab and installs the content script for that tab only (`activeTab` + `scripting`).
2. Click **Pick element**. Hover the second of the three identical music rows. The overlay shows tag, size, and box model. Click the row. Interaction interception is released immediately after selection.
3. In **Design**, set Gap to `18px`, Border radius to `16px`, and an accent color. Only the second row changes. Undo, Redo, Compare, a press-and-hold original view, and Revert are in the dock.
4. Click **Send to Studio**. Review the capture preview, redaction options, dependencies, size, and root selector. Choose **Approve and send**. The workspace opens, pairs with this session, and receives only the approved snapshot.
   - To pair an already open workspace without sending a component, click **Connect workspace** in the sidebar dock after picking an element.
5. Edit in the workspace. Changes at the base/root level that are representable as live CSS declarations return to the page; the sidebar shows the new revision and value. Compare modes, screen sizes, states, and the code editor stay in the workspace.
6. Disconnect or click **Revert** in the sidebar. The page returns to its normal appearance; the workspace keeps the saved draft.
7. Use **Export** in the workspace to download a ZIP with `index.html`, `component.html`, `component.css`, optional `component.js`, `assets/`, `INTEGRATION.md`, and a conversion report when one exists.

## Common commands

| Command                                   | What it does                                                                                                                          |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run dev` / `npm run dev:studio`      | Vite development server on `http://127.0.0.1:5173/component-studio/` with fixtures under `/fixtures/`.                                |
| `npm run build`                           | Builds `dist/extension` (dev runtime config) and `dist/site`.                                                                         |
| `npm run build:extension`                 | Builds only the development extension.                                                                                                |
| `npm run build:extension:prod`            | Builds the production extension; requires a configured `workspaceUrl`.                                                                |
| `npm run build:site`                      | Builds only the static workspace into `dist/site`.                                                                                    |
| `npm run preview:site`                    | Serves `dist/site` and `fixtures/` statically on `http://127.0.0.1:4173/component-studio/`.                                           |
| `npm run publish:site`                    | Builds `dist/site`, commits it to the `gh-pages` branch, and pushes it to `origin` (updates the live GitHub Pages site).              |
| `npm run verify:dist`                     | Checks the built manifest paths, permissions, icons, site assets, no extension code in the site, and production configuration status. |
| `npm run package`                         | Builds and writes deterministic dev ZIPs into `dist/packages/`.                                                                       |
| `npm run package:prod`                    | Production packaging. Fails with a precise message until `workspaceUrl` is configured.                                                |
| `npm test`                                | Vitest unit suite.                                                                                                                    |
| `npm run test:e2e`                        | Starts the local static server and runs the Playwright browser suite.                                                                 |
| `npm run lint`                            | ESLint over the repository (0 errors expected; warnings are non-blocking).                                                            |
| `npm run format` / `npm run format:check` | Prettier write / check.                                                                                                               |
| `npm run check:config`                    | Validates `studio.config.json`.                                                                                                       |

## Configuration

`studio.config.json` is the single configuration source for the workspace URL, allowed development origins, base path, and extension ID. `extension/extension-key.txt` holds the manifest public key that gives the unpacked extension the stable public ID `bgjnkamekcdfogedpngolkkaokcllina`. The key is public; it is not an authorization secret.

`workspaceUrl` is set to the live GitHub Pages URL `https://clockblocked.github.io/component-studio/`, which matches `basePath: /component-studio/`. `npm run package:prod` and `npm run verify:dist` pass with the production build. Local E2E tests need the development extension, so run `npm run build` before `npm run test:e2e` if `dist/extension` currently holds the production build.

## Architecture in one paragraph

The content script owns inspection and reversible edits inside the authorized page using isolated shadow-root overlays, a unique `data-cs-node` marker, and Studio-owned declarations. The side panel owns selection and approval. The Manifest V3 service worker validates senders, pins the session to the original tab/frame/document, applies validated single-declaration changes, tracks one revision per session, and routes messages. The static workspace owns the saved project in IndexedDB, renders components only inside sandboxed iframes without scripts by default, and runs deliberately selected JavaScript only in a separate disposable opaque-origin frame. The extension and workspace talk only through a versioned external port (`component-studio`) over `externally_connectable`, with explicit pairing. See [docs/architecture.md](docs/architecture.md).

## Documentation

- [Installation, Edge setup, and GitHub Pages deployment](docs/installation.md)
- [Architecture, protocol, storage, and how to add a CSS property](docs/architecture.md)
- [Privacy and security](docs/privacy.md)
- [Troubleshooting](docs/troubleshooting.md)
- [Testing guide](docs/testing.md)
- [Manual Edge Canary checklist](docs/edge-manual-checklist.md)
- [Requirement checklist (sections 01–22)](docs/requirement-checklist.md)
- [Observed test results and performance](docs/test-results.md)

## Status summary

- Verified in Chromium: clean lockfile install, both builds, dist verification, dev and production packaging, 24 unit tests, 11 browser tests (extension + workspace + conversion + shadow DOM + large fixture + pairing), standalone export reopened without Studio, Tailwind/Preline conversion reports, 20 cleanup cycles, large-fixture timings.
- Deployed: the source is pushed to `https://github.com/ClockBlocked/component-studio` (`main`, 105 files). The workspace is live at `https://clockblocked.github.io/component-studio/`, served from the `gh-pages` branch. On 2026-12-22 the page, JS, and CSS assets returned HTTP 200. GitHub Actions did not start (account billing lock), so Pages uses the branch builder, not the workflow.
- Not verified: Microsoft Edge Canary on Windows 11 (unavailable here), connecting the production extension to the live site in Edge, and the manual items marked **UNVERIFIED** in the requirement checklist.
