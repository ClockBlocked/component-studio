# Privacy and security

## Defaults

- **No analytics, telemetry, cloud uploads, accounts, or third-party data services.** The workspace is static files. The extension makes no network requests.
- Local projects are stored only in the browser profile and origin (IndexedDB `component-studio@<origin><basePath>`, plus `localStorage` for preferences/recovery drafts). Publishing the site does not upload a library or sync across devices.
- The extension reads cookies, history, unrelated site storage, and private application state: **never**. It does not inject on pages you have not explicitly activated.
- Captured content is treated as untrusted data and never executed in the workspace by default. Instructions found in inspected content, imported files, or metadata are not followed.

## Extension permissions

| Permission                          | Why it is needed                                                                                                                                                        |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `activeTab`                         | Grants temporary access to the active tab only after the user clicks the toolbar action. Avoids persistent access to all sites.                                         |
| `scripting`                         | Installs the packaged `content.js` into the authorized tab (`chrome.scripting.executeScript`, top frame only).                                                          |
| `sidePanel`                         | Opens and configures the packaged side panel on the toolbar user gesture.                                                                                               |
| `storage`                           | Stores minimal session recovery metadata and preferences in `chrome.storage.session`. Project content stays in the website.                                             |
| `host_permissions` (dev build only) | Two local fixture origins (`/fixtures/*`) so unpacked development does not require clicking the toolbar on each fixture tab. **Excluded from the production manifest.** |

No `<all_urls>`, `tabs`, `cookies`, `history`, `webRequest`, `downloads`, or clipboard permissions are requested. Clipboard copy uses user-gesture `navigator.clipboard.writeText` with a fallback message if unavailable.

## Sender and origin validation

- Only the configured workspace origin and project path are listed in `externally_connectable.matches`. The dev build lists local origins only; production lists only the configured HTTPS origin + `basePath` and strips dev origins and fixture host permissions.
- At runtime the service worker checks the browser-provided `sender` object on `onConnectExternal` / `onMessageExternal`: extension ID/origin, URL, frame, and document identity against the allowed workspace rules and active pairing. It never trusts a tab ID, origin, target selector, or privilege claimed in a message payload.
- Other projects on the same `*.github.io` origin are a shared trust boundary. Use a dedicated origin for sensitive work; path validation is enforced at runtime as well as in the manifest.
- Internal sidebar messages are accepted only from extension contexts with `sender.id === chrome.runtime.id` and the expected port. External message types are not routed as internal commands.
- Opening an allowed website alone authorizes nothing. Pairing or approving a transfer from the extension is required. Pairing is bound to the paired workspace document/client, target document, selected component, allowed operations, and session. Navigating, replacing the target, closing the tab, or starting a new session invalidates stale access.
- The extension ID in the workspace URL fragment (`#cs-ext=…`) is a public identifier, not a credential. The workspace validates it and removes it from the address. No secret is placed in URLs. Manual ID entry in Settings identifies the extension only; the extension still requires explicit pairing.
- An allowed HTTPS workspace URL is required for production. `package:prod` never ships a guessed origin, wildcard, or fake ID.

## What crosses the connection

Only the explicit shared message contract in `shared/messages.js` crosses (see [architecture.md](architecture.md#message-contract)). Live commands are narrow: validated `property` + `value` (or remove) declarations from `PROPERTY_DEFS` or safe custom properties, a base revision, and identifiers. There is **no** arbitrary JavaScript execution, arbitrary page selector evaluation, unrestricted stylesheet insertion, remote module loading, filesystem access, general URL fetching, or generic browser API proxy. Raw HTML/JavaScript/structural edits stay in the workspace. CSS edited in code returns to the page only as individually validated declarations in the supported property set.

Unsafe CSS values are rejected: `url(`, `@import`, `expression(`, `javascript:`, HTML characters, braces/semicolons, backslashes, and legacy binding properties. Resource URLs and indirect loading through variables are rejected or stripped.

## Capture privacy

Before any transfer, the capture dialog shows the root, descendant count, estimated size, dependencies, missing resources, and a sanitized preview of exactly what will leave the page. A hover never transfers a subtree.

Sanitization (`shared/sanitize.js`, `shared/sanitize.js` passes + `shared/css-text.js`) removes:

- `<script>`, `<style>`, `<iframe>`, `<object>`, `<embed>`, `<applet>`, `<base>`, `<link>`, `<meta>`, `<noscript>`, `<template>`, audio/video/source/track, `<portal>`, MathML;
- inline `on*` event handlers, `srcdoc`, `srcset`/`imagesrcset` remote candidates, `ping`, `autofocus`, `formaction`, `background`;
- `javascript:` and other non-http(s)/mailto/tel URLs, remote CSS `@import`, and remote CSS `url()` references;
- tracking `data-*` attributes and, in capture mode, **all** `data-*` attributes not on a small allowlist (`data-state`, `data-theme`, `data-testid`, `data-test`, `data-cy`, `data-component`, `data-variant`, `data-size`, `data-orientation`, `data-side`, `data-placement`, `data-align`, `data-open`, `data-active`, `data-selected`, `data-checked`, `data-disabled`, `data-loading`, `data-empty`, `data-hs-*`), which drops identifiers such as `data-user-id`;
- private form values: password/credential inputs are cleared; editable text and sensitive values are redacted by default; selected/sample text replacement is offered;
- HTML comments, Studio attributes/markers, embedded documents, active plug-ins, auto-refresh, and form submission behavior.

The privacy fixture (`fixtures/privacy.html`) includes secrets, an inline handler, an iframe, a script, tracking/identifier `data-*` attributes, and a site-owned `data-cs-node="site-owned-marker"`. The passing E2E test verifies secrets and handlers are absent from the captured workspace/output, inputs are cleared, `data-user-id` is dropped, and the site's own marker value is restored after revert.

Resources: relative paths are resolved against the original document/stylesheet base before sanitizing. `srcset`, `<picture>`, CSS backgrounds, fonts, and SVG references are inventoried. Local replacements are embedded as data URLs; remote URLs are not fetched automatically, are stripped from previews/exports, and are listed as missing/omitted. Canvas drawings, video playback, closed shadow content, proprietary fonts, framework internals, and runtime JavaScript handlers are not claimed to be reproduced.

A sanitizer cannot identify every private page text. Use the preview, redaction, and sample-text controls. Do not send content you are not allowed to copy.

## Preview and JavaScript sandbox

- Default component preview: `<iframe sandbox="">` in an opaque origin with strict CSP, no scripts, forms, navigation, or network access. Untrusted HTML is sanitized before it enters the DOM, and CSS URLs/imports/nested styles/custom properties are checked without triggering downloads.
- JS Run: a separate disposable frame with `sandbox="allow-scripts"` only. It never combines `allow-scripts` and `allow-same-origin`. It has a restrictive CSP, no network, no forms/pop-ups/downloads/top navigation, no project storage, no secrets, no external ports, and no extension capabilities. Communication uses a per-run nonce channel bound to the expected frame's contentWindow; messages from other windows/frames and wrong nonces are ignored, and the channel is invalidated when the frame is replaced. An origin string of `null` is never used as proof of identity.
- **Residual limits:** browser sandboxing does not protect against resource exhaustion (infinite loops, memory pressure) or browser engine exploits. Run only code you wrote or reviewed. **Stop** and **Restart** replace the runtime frame; closing the tab ends it. Do not treat this as a secure environment for arbitrary hostile programs.
- `postMessage` used for preview/runtime channels is kept separate from project data and is never treated as an extension command.

## Page edits and cleanup

Live overrides go through Studio's own session style sheet plus tracked inline declarations keyed by a unique marker. The site's stylesheets and DOM structure are not rewritten. Studio tracks property ownership and preserves site changes made during the session. Revert removes only Studio-owned changes. Overlays live in an isolated shadow root outside captured output. All overlays, markers, styles, observers, and listeners are removed on stop/revert, target loss, tab close, or authorized session end. See [troubleshooting.md](troubleshooting.md) for forced extension removal cases.

## Exports

Standalone and patch exports contain no Studio runtime, session markers, overlays, private paths, credentials, extension IDs, hidden editor state, or inline source-site scripts. Only JavaScript you authored in Studio and explicitly chose to include is emitted as `component.js`. `INTEGRATION.md` discloses omitted behavior, unresolved conversion items, and missing resources. Imported project files are validated (schema, sizes, safe asset names, no traversal) and executable code stays inert until you press **Run**.

## Reporting and logs

The sidebar Diagnostics view and workspace Settings show build version, connection state, target identity, capabilities, recent sanitized errors, and storage location. Error strings strip URLs and line breaks and are bounded in count/length. Captured page text and raw messages are not logged. Exports of diagnostics/project files are readable before sharing.
