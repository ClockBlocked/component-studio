import { test, expect } from "@playwright/test";
import { copyFileSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { ROOT, BASE_URL, launchBrowser, newPage, frameRootMetrics, setWorkspaceProperty } from "./helpers.js";

const CARD_HTML = `<article class="card" id="promo-card"><h2 class="card-title">Launch plan</h2><p class="card-copy">Starter text</p><button class="card-action" type="button">Choose plan</button></article>`;
const CARD_CSS = `:root { --card-accent: #6d5cff; --card-pad: 24px; }
.card { display: flex; flex-direction: column; gap: 12px; width: 320px; padding: var(--card-pad); border-radius: 12px; background: #ffffff; color: #1b1d30; transition: box-shadow 200ms ease, transform 200ms ease; }
.card:hover { box-shadow: 0 10px 24px rgba(45,34,120,.18); }
.card:hover .card-title { color: var(--card-accent); }
.card-action { padding: 10px 14px; border: 0; border-radius: 8px; background: var(--brand-accent, #6d5cff); color: #fff; }
.card-action:focus-visible { outline: 3px solid #f59e0b; outline-offset: 2px; }
@keyframes pulse { 0% { opacity: .6 } 50% { opacity: 1 } 100% { opacity: .6 } }`;
const CARD_JS = `console.log("runtime says hello"); const t = document.querySelector(".card-title"); if (t) t.textContent = "Changed by runtime";`;

const TICKET_HTML = `<article class="ticket"><span class="ticket-badge">GA</span><div class="ticket-body"><h3 class="ticket-title">Supercalifragilisticexpialidocious-Summer-Orchestra-Ultra-Long-Title</h3><p class="ticket-meta">Doors 19:00 · Hall B</p></div><button class="ticket-cta" type="button">Open</button></article>`;
const TICKET_CSS = `.ticket, .ticket * { box-sizing: border-box; }
.ticket { display: flex; align-items: center; gap: 24px; width: 100%; padding: 10px; border-radius: 16px; background: #fff; }
.ticket-badge { flex: 0 0 auto; padding: 6px 8px; border-radius: 8px; background: #ede9fe; color: #4636a8; font-weight: 700; }
.ticket-body { flex: 1 1 auto; }
.ticket-title { margin: 0; font-size: 18px; }
.ticket-meta { margin: 4px 0 0; color: #666b7d; font-size: 12px; }
.ticket-cta { flex: 0 0 auto; padding: 8px 12px; border: 0; border-radius: 8px; background: #6d5cff; color: #fff; }`;

const PROJECT_FILE = path.join(ROOT, "test-results", "studio-project.json");

async function pasteProject(page, { name, html, css, js = "" }) {
  await page.locator("button", { hasText: "Paste HTML & CSS" }).first().click();
  const dialog = page.locator(".cs-dialog").last();
  await dialog.waitFor({ state: "visible" });
  await dialog.locator('input[aria-label="Project name"]').fill(name);
  await dialog.locator('textarea[aria-label="HTML"]').fill(html);
  await dialog.locator('textarea[aria-label="CSS"]').fill(css);
  await dialog.locator('textarea[aria-label="JavaScript"]').fill(js);
  await dialog.locator("button", { hasText: "Create project" }).click();
  await page.locator(".ws-iframe").first().waitFor({ timeout: 15000 });
  await page.locator(".ws-editor-host .cm-content").waitFor({ timeout: 10000 });
  await page.waitForTimeout(700);
}

async function switchCodeFile(page, label) {
  await page.locator(".ws-code-tabs .cs-tab", { hasText: label }).click();
  await page.waitForTimeout(500);
  await page.locator(".ws-editor-host .cm-content").waitFor({ timeout: 8000 });
}

async function replaceEditorText(page, text) {
  const cm = page.locator(".ws-editor-host .cm-content");
  await cm.click();
  await page.keyboard.press("Control+A");
  await page.keyboard.insertText(text);
  await page.waitForTimeout(900);
}

async function switchInspectorTab(page, label) {
  await page.locator(".ws-inspector-tabs .cs-tab", { hasText: label }).click();
  await page.waitForTimeout(350);
}

async function readStoredProjects(page) {
  return page.evaluate(async () => {
    const databases = await indexedDB.databases();
    const name = databases.find((entry) => String(entry.name).startsWith("component-studio@"))?.name;
    if (!name) return [];
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open(name);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const projects = await new Promise((resolve, reject) => {
      const request = db.transaction("projects", "readonly").objectStore("projects").getAll();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    db.close();
    return projects;
  });
}

test.describe.configure({ timeout: 180000 });

test("T09/T11: code editing, incomplete CSS recovery, states, motion scrub, variables, runtime sandbox, variations and persistence", async () => {
  const browser = await launchBrowser();
  try {
    const { context, page, errors } = await newPage(browser);
    await page.goto(BASE_URL, { waitUntil: "load" });
    await expect(page.locator("button", { hasText: "Paste HTML & CSS" }).first()).toBeVisible();
    await pasteProject(page, { name: "Studio card", html: CARD_HTML, css: CARD_CSS, js: CARD_JS });

    const frame = page.frameLocator("iframe.ws-iframe").first();
    let metrics = await frameRootMetrics(frame);
    expect(metrics.gap).toBe("12px");
    expect(metrics.padding).toBe("24px");
    expect(metrics.borderRadius).toBe("12px");
    expect(metrics.display).toBe("flex");
    expect(await frame.locator(".card-title").innerText()).toBe("Launch plan");
    expect(await page.locator(".ws-frame-caption").innerText()).toContain("layout 1440px");

    // State simulation rewrites only the preview selector.
    await switchInspectorTab(page, "States");
    await expect(page.locator(".cs-state-button", { hasText: "Focus visible" })).toBeDisabled();
    await page.locator(".cs-state-button", { hasText: "Hover" }).click();
    await page.waitForTimeout(600);
    const hover = await frame.locator(".card").evaluate((element) => ({
      sim: element.getAttribute("data-cs-sim"),
      shadow: getComputedStyle(element).boxShadow,
      titleColor: getComputedStyle(element.querySelector(".card-title")).color,
    }));
    expect(hover.sim).toBe("hover");
    expect(hover.shadow).not.toBe("none");
    expect(hover.titleColor).toBe("rgb(109, 92, 255)");
    await expect(page.locator(".cs-timeline-time")).toContainText("/ 200 ms");
    await page.locator("#ws-timeline").evaluate((input) => {
      input.value = "100";
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await expect(page.locator(".cs-timeline-time")).toContainText("100 ms");
    await page.locator(".cs-playback button", { hasText: "Slow ×0.25" }).click();
    await page.locator(".cs-playback button", { hasText: "Pause" }).click();
    await page.locator(".cs-playback button", { hasText: "Restart" }).click();
    await page.locator(".cs-inline-actions button", { hasText: "Return to default state" }).click();
    await page.waitForTimeout(600);
    expect(await frame.locator(".card").getAttribute("data-cs-sim")).toBeNull();

    // Component-scoped variables, including a dark value and live preview updates.
    await switchInspectorTab(page, "Variables");
    await page.locator(".ws-right button", { hasText: "Add variable" }).first().click();
    await page.locator('.cs-dialog input[aria-label="Variable name"]').fill("--brand-accent");
    await page.locator('.cs-dialog input[aria-label="Variable value"]').fill("#e11d48");
    await page.locator('.cs-dialog input[aria-label="Dark theme value"]').fill("#fb7185");
    await page.locator(".cs-dialog button", { hasText: "Create variable" }).click();
    await page.waitForTimeout(700);
    expect(await frame.locator(".card-action").evaluate((el) => getComputedStyle(el).backgroundColor)).toBe("rgb(225, 29, 72)");
    await expect(page.locator(".cs-variable-card", { hasText: "--brand-accent" })).toContainText("1 use");
    const valueInput = page.locator('input[aria-label="--brand-accent value"]');
    await valueInput.fill("#0f9d8a");
    await valueInput.press("Tab");
    await page.waitForTimeout(700);
    expect(await frame.locator(".card-action").evaluate((el) => getComputedStyle(el).backgroundColor)).toBe("rgb(15, 157, 138)");
    await page.locator(".ws-toolbar button", { hasText: "Preview: light" }).click();
    await page.waitForTimeout(700);
    expect(await page.locator("iframe.ws-iframe").first().getAttribute("class")).toContain("ws-iframe");
    // The wrapper data-theme switches to dark and the dark variable value applies.
    expect(await frame.locator(".card-action").evaluate((el) => getComputedStyle(el).backgroundColor)).toBe("rgb(251, 113, 133)");
    await page.locator(".ws-toolbar button", { hasText: "Preview: dark" }).click();
    await page.waitForTimeout(500);

    // Incomplete CSS keeps the last valid preview and shows line/column diagnostics.
    await switchCodeFile(page, "CSS");
    await replaceEditorText(page, ".card { color: red;");
    await expect(page.locator(".ws-diagnostics")).toContainText("Unclosed block");
    await expect(page.locator(".ws-diagnostics")).toContainText("Line 1, Col 1");
    await expect(page.locator(".ws-save-status")).toContainText("Unsaved draft (errors)");
    expect(await frame.locator(".card").evaluate((el) => getComputedStyle(el).backgroundColor)).toBe("rgb(255, 255, 255)");
    await replaceEditorText(page, CARD_CSS.replace("gap: 12px", "gap: 20px"));
    await expect(page.locator(".ws-diagnostics")).not.toContainText("Unclosed");
    await expect(page.locator(".ws-save-status")).toContainText("Saved locally");
    expect(await frame.locator(".card").evaluate((el) => getComputedStyle(el).gap)).toBe("20px");

    // HTML editing updates parsed structure and preview.
    await switchCodeFile(page, "HTML");
    await replaceEditorText(page, CARD_HTML.replace("Launch plan", "Launch plan revised"));
    await expect(frame.locator(".card-title")).toHaveText("Launch plan revised");

    // Explicit JS Run uses an opaque-origin sandbox, then Stop returns to the inert preview.
    await page.locator(".ws-code-actions button", { hasText: "Run JS" }).click();
    await page.locator(".ws-runtime-console").waitFor({ timeout: 10000 });
    await expect(page.locator(".ws-runtime-line", { hasText: "runtime says hello" })).toHaveCount(1, { timeout: 8000 });
    const runtimeInfo = await page.locator(".ws-runtime-iframe").evaluate((iframe) => ({
      sandbox: iframe.getAttribute("sandbox"),
      hasSameOrigin: iframe.getAttribute("sandbox")?.includes("allow-same-origin") ?? false,
      csp: /connect-src 'none'/.test(iframe.srcdoc),
      hasAllowScripts: iframe.getAttribute("sandbox")?.includes("allow-scripts") ?? false,
    }));
    expect(runtimeInfo).toEqual({ sandbox: "allow-scripts", hasSameOrigin: false, csp: true, hasAllowScripts: true });
    await expect(page.locator(".ws-runtime-console")).toContainText("Untrusted output");
    await page.locator(".ws-code-actions button", { hasText: /^Stop$/ }).click();
    await page.waitForTimeout(600);
    await expect(page.locator(".ws-runtime-console")).toHaveCount(0);
    await expect(page.locator("iframe.ws-iframe")).toHaveCount(1);
    const inertSrcdoc = await page.locator("iframe.ws-iframe").first().getAttribute("srcdoc");
    expect(inertSrcdoc).not.toContain("data-cs-runtime");
    expect(await page.locator("iframe.ws-iframe").first().getAttribute("sandbox")).toBe("");
    expect(await frame.locator(".card-title").innerText()).toBe("Launch plan revised");

    // Variations, checkpoint, compare, load and undo.
    await page.locator(".ws-toolbar button", { hasText: "Versions" }).click();
    await page.locator(".cs-dialog").last().waitFor();
    await page.locator(".cs-dialog button", { hasText: "New variation from draft" }).click();
    await page.locator('.cs-dialog input[aria-label="Variation name"]').fill("Compact");
    await page.locator(".cs-dialog button", { hasText: /^Save variation$/ }).click();
    await page.waitForTimeout(500);
    await expect(page.locator(".cs-dialog").last()).toContainText("Compact");
    await page.keyboard.press("Escape");

    await switchInspectorTab(page, "Design");
    await setWorkspaceProperty(page, "gap", "gap", "28px");
    expect((await frameRootMetrics(frame)).gap).toBe("28px");
    await page.locator(".ws-toolbar button", { hasText: "Versions" }).click();
    await page.locator(".cs-dialog").last().waitFor();
    await page.locator(".cs-dialog button", { hasText: "Save checkpoint" }).click();
    await page.locator('.cs-dialog input[aria-label="Checkpoint label"]').fill("Spacious base");
    await page
      .locator(".cs-dialog")
      .last()
      .locator("button", { hasText: /^Save checkpoint$/ })
      .click();
    await page.waitForTimeout(400);
    await page.locator(".cs-dialog button", { hasText: "Compare A and B" }).click();
    await expect(page.locator(".cs-version-pane")).toHaveCount(2, { timeout: 8000 });
    await expect(page.locator(".cs-version-frame")).toHaveCount(2);
    const compactCard = page.locator(".cs-version-card", { hasText: "Compact" }).first();
    await compactCard.locator("button", { hasText: "Use in draft" }).click();
    await page.locator(".cs-dialog button", { hasText: "Load version" }).click();
    await page.waitForTimeout(600);
    await page.keyboard.press("Escape");
    await page.waitForTimeout(500);
    expect((await frameRootMetrics(frame)).gap).toBe("20px");
    await page.locator(".ws-toolbar button", { hasText: /^Undo$/ }).click();
    await page.waitForTimeout(600);
    expect((await frameRootMetrics(frame)).gap).toBe("28px");

    // A failed save keeps the draft, shows a persistent error, and Retry recovers.
    await page.evaluate(() => {
      window.__originalIdbPut = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function blockedPut() {
        throw new DOMException("Simulated storage quota", "QuotaExceededError");
      };
    });
    await setWorkspaceProperty(page, "gap", "gap", "30px");
    await expect(page.locator(".ws-save-status")).toContainText("Save failed", { timeout: 8000 });
    await expect(page.locator(".ws-banners")).toContainText("Retry save");
    expect((await frameRootMetrics(frame)).gap).toBe("30px");
    await page.evaluate(() => {
      IDBObjectStore.prototype.put = window.__originalIdbPut;
    });
    await page.locator(".ws-banners button", { hasText: "Retry save" }).click();
    await expect(page.locator(".ws-save-status")).toContainText("Saved locally", { timeout: 8000 });
    expect((await readStoredProjects(page)).find((entry) => entry.name === "Studio card").component.overridesCss).toContain("gap: 30px");

    // Portable project backup and re-import as a new project without overwriting the original.
    mkdirSync(path.dirname(PROJECT_FILE), { recursive: true });
    await page.locator(".ws-toolbar button", { hasText: "Export" }).click();
    const exportDialog = page.locator(".cs-dialog").last();
    await exportDialog.locator("button", { hasText: "Editable project file" }).click();
    await exportDialog.locator("button", { hasText: "Prepare export" }).click();
    await exportDialog.locator(".cs-export-files").waitFor({ timeout: 15000 });
    const downloadPromise = page.waitForEvent("download", { timeout: 10000 });
    await exportDialog.locator("button", { hasText: "Download project JSON" }).click();
    const download = await downloadPromise;
    mkdirSync(path.dirname(PROJECT_FILE), { recursive: true });
    copyFileSync(await download.path(), PROJECT_FILE);
    const exported = JSON.parse(readFileSync(PROJECT_FILE, "utf8"));
    expect(exported.schemaVersion).toBe(1);
    expect(exported.variations.some((entry) => entry.name === "Compact")).toBe(true);
    expect(exported.checkpoints.some((entry) => entry.label === "Spacious base")).toBe(true);
    await page.keyboard.press("Escape");
    const originalUrl = page.url();

    await page.locator('button[aria-label="Back to project library"]').click();
    await page.waitForTimeout(600);
    await expect(page.locator(".library-page")).toContainText("Studio card");
    await page.locator('input[type="file"][accept*=".json"]').setInputFiles(PROJECT_FILE);
    const importPrompt = page.locator(".cs-dialog").last();
    await importPrompt.waitFor({ state: "visible" });
    await importPrompt.locator('input[aria-label="Project name for the imported copy"]').fill("Studio card imported");
    await importPrompt.locator("button", { hasText: "Import project" }).click();
    await page.waitForTimeout(2200);
    await page.locator(".ws-iframe").first().waitFor({ timeout: 15000 });
    const importedUrl = page.url();
    expect(importedUrl).not.toBe(originalUrl);
    let stored = await readStoredProjects(page);
    expect(stored).toHaveLength(2);
    const originalProject = stored.find((entry) => entry.name === "Studio card");
    const importedProject = stored.find((entry) => entry.name === "Studio card imported");
    expect(originalProject.id).not.toBe(importedProject.id);
    expect(originalProject.component.overridesCss).toContain("gap: 30px");
    expect(importedProject.component.overridesCss).toContain("gap: 30px");
    expect(importedProject.variations.some((entry) => entry.name === "Compact")).toBe(true);

    // Original project survives a refresh with its draft, variables, variations and checkpoint.
    await page.goto(originalUrl, { waitUntil: "load" });
    await page.locator(".ws-iframe").first().waitFor({ timeout: 15000 });
    await page.waitForTimeout(1500);
    const refreshed = page.frameLocator("iframe.ws-iframe").first();
    expect((await frameRootMetrics(refreshed)).gap).toBe("30px");
    stored = await readStoredProjects(page);
    const savedOriginal = stored.find((entry) => entry.name === "Studio card");
    expect(savedOriginal.component.overridesCss).toContain("gap: 30px");
    expect(savedOriginal.variables.some((entry) => entry.name === "--brand-accent" && entry.value === "#0f9d8a" && entry.darkValue === "#fb7185")).toBe(true);
    expect(savedOriginal.variations.some((entry) => entry.name === "Compact")).toBe(true);
    expect(savedOriginal.checkpoints.some((entry) => entry.label === "Spacious base")).toBe(true);
    await page.locator(".ws-toolbar button", { hasText: "Versions" }).click();
    await expect(page.locator(".cs-dialog").last()).toContainText("Compact");
    await expect(page.locator(".cs-dialog").last()).toContainText("Spacious base");
    await page.keyboard.press("Escape");

    // Two tabs editing the same project: the stale tab refuses to overwrite and can load the newer copy.
    const second = await context.newPage();
    const secondErrors = [];
    second.on("pageerror", (error) => secondErrors.push(error.message));
    await second.goto(originalUrl, { waitUntil: "load" });
    await second.locator(".ws-iframe").first().waitFor({ timeout: 15000 });
    await second.waitForTimeout(1600);
    await page.bringToFront();
    await setWorkspaceProperty(page, "gap", "gap", "32px");
    await expect(page.locator(".ws-save-status")).toContainText("Saved locally", { timeout: 8000 });
    await second.bringToFront();
    await setWorkspaceProperty(second, "gap", "gap", "34px");
    await expect(second.locator(".ws-save-status")).toContainText("Save failed", { timeout: 8000 });
    await expect(second.locator(".ws-banners")).toContainText("changed in another tab");
    await second.locator(".ws-banners button:visible", { hasText: "Load newer copy" }).first().click();
    await second.waitForTimeout(1200);
    expect((await readStoredProjects(second)).find((entry) => entry.name === "Studio card").component.overridesCss).toContain("gap: 32px");
    expect(secondErrors).toEqual([]);
    await second.close();

    // Playwright's own evaluation script is blocked inside inert sandboxed previews and
    // logs this exact Chromium console message; the preview srcdoc contains no scripts.
    const appErrors = errors.filter((entry) => !/Blocked script execution in 'about:srcdoc'/.test(entry));
    expect(appErrors).toEqual([]);
    await context.close();
  } finally {
    await browser.close();
  }
});

test("T09/T16: long unbroken title at 390px is evaluated at real width and fixed with a flex override", async () => {
  const browser = await launchBrowser();
  try {
    const { context, page, errors } = await newPage(browser);
    await page.goto(BASE_URL, { waitUntil: "load" });
    await pasteProject(page, { name: "Concert ticket", html: TICKET_HTML, css: TICKET_CSS });
    await page.locator(".ws-toolbar button", { hasText: "Phone 390" }).click();
    await page.waitForTimeout(700);
    await expect(page.locator(".ws-frame-caption")).toContainText("layout 390px");
    expect(
      await page
        .locator(".ws-iframe")
        .first()
        .evaluate((el) => el.clientWidth),
    ).toBe(390);
    const frame = page.frameLocator("iframe.ws-iframe").first();
    const before = await frame.locator("body").evaluate(() => {
      const ticket = document.querySelector(".ticket");
      return {
        docScroll: document.documentElement.scrollWidth,
        docClient: document.documentElement.clientWidth,
        ticketScroll: ticket.scrollWidth,
        ticketClient: ticket.clientWidth,
        titleScroll: document.querySelector(".ticket-title").scrollWidth,
        bodyMinWidth: getComputedStyle(document.querySelector(".ticket-body")).minWidth,
      };
    });
    expect(before.docScroll).toBeGreaterThan(before.docClient);
    expect(before.ticketScroll).toBeGreaterThan(before.ticketClient);

    // Correct the flex layout in the scoped Overrides stylesheet.
    await switchCodeFile(page, "Overrides");
    await replaceEditorText(page, ".cs-component .ticket-body { min-width: 0; }\n.cs-component .ticket-title { overflow-wrap: anywhere; }");
    await page.waitForTimeout(900);
    const after = await frame.locator("body").evaluate(() => {
      const ticket = document.querySelector(".ticket");
      return {
        docScroll: document.documentElement.scrollWidth,
        docClient: document.documentElement.clientWidth,
        ticketScroll: ticket.scrollWidth,
        ticketClient: ticket.clientWidth,
        titleScroll: document.querySelector(".ticket-title").scrollWidth,
        bodyMinWidth: getComputedStyle(document.querySelector(".ticket-body")).minWidth,
        titleLines: Math.round(
          document.querySelector(".ticket-title").getBoundingClientRect().height /
            parseFloat(getComputedStyle(document.querySelector(".ticket-title")).lineHeight || "22"),
        ),
      };
    });
    expect(after.bodyMinWidth).toBe("0px");
    expect(after.docScroll).toBeLessThanOrEqual(after.docClient + 1);
    expect(after.ticketScroll).toBeLessThanOrEqual(after.ticketClient + 1);
    expect(after.titleScroll).toBeLessThanOrEqual(after.docClient);

    // The fix is stored as scoped overrides and is part of the saved draft.
    const stored = await readStoredProjects(page);
    expect(stored[0].component.overridesCss).toContain(".cs-component .ticket-title");
    expect(stored[0].component.html).toContain("Supercalifragilistic");
    expect(errors).toEqual([]);
    await context.close();
  } finally {
    await browser.close();
  }
});
