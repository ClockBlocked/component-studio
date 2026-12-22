import { test, expect } from "@playwright/test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { unzipSync, strFromU8 } from "fflate";
import {
  ROOT,
  FIXTURES_URL,
  launchExtensionContext,
  openFixture,
  openSidePanel,
  startPicker,
  pickTarget,
  selectRow,
  setSidebarProperty,
  setWorkspaceProperty,
  openCaptureDialog,
  sendToStudio,
  frameRootMetrics,
  launchBrowser,
  newPage,
  trackErrors,
} from "./helpers.js";

const EXPORT_DIR = path.join(ROOT, "test-results", "exported-standalone");

async function readStoredProjects(studio) {
  return studio.evaluate(async () => {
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

async function fixtureState(fixture) {
  return fixture.evaluate(() => ({
    rows: Array.from(document.querySelectorAll(".music-row")).map((row) => ({
      style: row.getAttribute("style"),
      gap: getComputedStyle(row).gap,
      radius: getComputedStyle(row).borderRadius,
      borderLeftColor: getComputedStyle(row).borderLeftColor,
    })),
    csNodes: document.querySelectorAll("[data-cs-node]").length,
    overlays: document.querySelectorAll("[data-cs-overlay]").length,
    sessionStyles: document.querySelectorAll("style[data-cs-session]").length,
    fixtureState: window.__musicFixture ? JSON.parse(JSON.stringify(window.__musicFixture.state || window.__musicFixture)) : null,
  }));
}

test.describe.configure({ timeout: 180000 });

test("T02–T05, T11–T12: pick, edit live, round trip, compare, export, persist and clean up", async () => {
  const { context, extensionId } = await launchExtensionContext();
  try {
    const fixture = await openFixture(context, "music-rows.html");
    const side = await openSidePanel(context, extensionId);
    const errors = [...fixture.errors, ...side.errors];

    // Escape cancels picking without creating a session or an overlay.
    await fixture.page.bringToFront();
    await fixture.page.waitForTimeout(150);
    await startPicker(side.page);
    await fixture.page.locator("[data-cs-overlay]").waitFor({ state: "attached", timeout: 10000 });
    await fixture.page.waitForTimeout(250);
    await fixture.page.keyboard.press("Escape");
    await side.page.waitForTimeout(500);
    await expect(side.page.locator(".sp-element-tag")).toHaveCount(0);
    await expect(side.page.locator(".sp-banners")).not.toContainText("Pick");
    const afterCancel = await fixtureState(fixture.page);
    expect(afterCancel.csNodes).toBe(0);
    expect(afterCancel.overlays).toBe(0);

    // Select only the second row.
    const row = await selectRow(context, side.page, fixture, 1);
    await expect(side.page.locator(".sp-element-tag")).toContainText("li.music-row");
    const selectorText = await side.page.locator(".sp-selector-code").innerText();
    expect(selectorText).toMatch(/nth-of-type\(2\)|nth-child\(2\)/);
    let state = await fixtureState(fixture.page);
    expect(state.rows[0].gap).toBe("12px");
    expect(state.rows[0].radius).toBe("8px");
    expect(state.rows[0].style).toBeNull();
    expect(state.rows[2].style).toBeNull();
    expect(state.csNodes).toBe(1);
    // One locked-selection outline overlay is expected; no duplicate hover overlay remains.
    expect(state.overlays).toBe(1);

    // Sidebar edits reach only this row.
    await setSidebarProperty(side.page, "gap", "gap", "18px");
    await setSidebarProperty(side.page, "radius", "border-radius", "16px");
    await setSidebarProperty(side.page, "left color", "border-left-color", "#0f9d8a");
    state = await fixtureState(fixture.page);
    expect(state.rows[1].gap).toBe("18px");
    expect(state.rows[1].radius).toBe("16px");
    expect(state.rows[1].borderLeftColor).toBe("rgb(15, 157, 138)");
    expect(state.rows[0].gap).toBe("12px");
    expect(state.rows[0].radius).toBe("8px");
    expect(state.rows[2].gap).toBe("12px");
    expect(state.rows[2].radius).toBe("8px");
    expect(state.rows[0].style).toBeNull();
    expect(state.rows[2].style).toBeNull();
    expect(state.rows[1].style).not.toContain("margin");
    await expect(side.page.locator('[data-role="live-revision"]')).toContainText("Live rev 3");

    // Send the approved capture to a previously unopened workspace.
    await side.page.bringToFront();
    await openCaptureDialog(side.page);
    await expect(side.page.locator(".sp-capture-stats")).toContainText(/Elements \/ descendants\s*\d+ \/ \d+/);
    const studioPromise = context.waitForEvent("page", { timeout: 20000 });
    await side.page.locator("#capture-dialog button", { hasText: "Approve and send" }).click();
    const studio = await studioPromise;
    const studioErrors = trackErrors(studio);
    await studio.waitForLoadState("load");
    await studio.waitForTimeout(2800);
    await studio.locator(".ws-iframe").first().waitFor({ timeout: 15000 });
    expect(studio.url()).toContain("#/project/");

    let projects = await readStoredProjects(studio);
    expect(projects).toHaveLength(1);
    const project = projects[0];
    expect(project.component.html).toContain("music-row");
    expect(project.component.html).not.toMatch(/\sstyle=/);
    expect(project.component.html).not.toMatch(/data-cs-node|data-cs-overlay/);
    expect(project.component.overridesCss).toContain("gap: 18px");
    expect(project.component.overridesCss).toContain("border-radius: 16px");
    expect(project.component.overridesCss).toContain("border-left-color: #0f9d8a");
    expect(project.component.overridesCss).not.toMatch(/data-cs-node/);

    let frame = studio.frameLocator("iframe.ws-iframe").first();
    let metrics = await frameRootMetrics(frame);
    expect(metrics.gap).toBe("18px");
    expect(metrics.borderRadius).toBe("16px");
    expect(metrics.borderLeftColor).toBe("rgb(15, 157, 138)");
    await expect(studio.locator(".ws-connection-btn")).toContainText("Live · rev 3");

    // Workspace edit -> original page and sidebar.
    await setWorkspaceProperty(studio, "gap", "gap", "22px");
    await studio.waitForTimeout(700);
    expect((await fixtureState(fixture.page)).rows[1].gap).toBe("22px");
    await expect(side.page.locator('[data-role="live-revision"]')).toContainText("Live rev 4");
    await expect(studio.locator(".ws-connection-btn")).toContainText("Live · rev 4");
    await side.page.locator(".sp-toolbar input[type=search]").fill("gap");
    await side.page.waitForTimeout(200);
    await expect(side.page.locator('.sp-design-list input[data-property="gap"]')).toHaveValue("22px");

    // Sidebar edit -> source page and workspace.
    await setSidebarProperty(side.page, "gap", "gap", "24px");
    await studio.waitForTimeout(700);
    state = await fixtureState(fixture.page);
    expect(state.rows[1].gap).toBe("24px");
    expect(state.rows[0].gap).toBe("12px");
    expect(state.rows[2].gap).toBe("12px");
    await expect(studio.locator(".ws-connection-btn")).toContainText("Live · rev 5");
    await expect(side.page.locator('[data-role="live-revision"]')).toContainText("Live rev 5");
    await expect(studio.locator('.ws-right input[data-property="gap"]').first()).toHaveValue("24px");

    // Switching tabs keeps the original target pinned.
    const otherTab = await context.newPage();
    await otherTab.goto(`${FIXTURES_URL}/index.html`, { waitUntil: "load" });
    await otherTab.bringToFront();
    await studio.waitForTimeout(300);
    await setWorkspaceProperty(studio, "gap", "gap", "26px");
    await studio.waitForTimeout(900);
    state = await fixtureState(fixture.page);
    expect(state.rows[1].gap).toBe("26px");
    expect(await otherTab.evaluate(() => document.querySelectorAll("[data-cs-node]").length)).toBe(0);
    await expect(studio.locator(".ws-connection-btn")).toContainText("Live · rev 6");
    await setWorkspaceProperty(studio, "gap", "gap", "24px");
    await studio.waitForTimeout(700);
    await expect(studio.locator(".ws-connection-btn")).toContainText("Live · rev 7");
    await otherTab.close();

    // Compare mode leaves draft and history untouched.
    const beforeCompare = await frameRootMetrics(frame);
    await studio.locator(".ws-toolbar button", { hasText: "Compare" }).click();
    await studio.waitForTimeout(700);
    await expect(studio.locator(".ws-canvas-toolbar")).toContainText("Comparing original baseline with draft");
    await expect(studio.locator(".ws-compare-original, .ws-compare-edited")).toHaveCount(2);
    await studio.locator(".ws-canvas-toolbar button", { hasText: "Exit compare" }).click();
    await studio.waitForTimeout(400);
    const afterCompare = await frameRootMetrics(frame);
    expect(afterCompare.gap).toBe(beforeCompare.gap);
    expect(afterCompare.borderRadius).toBe(beforeCompare.borderRadius);
    await expect(studio.locator(".ws-connection-btn")).toContainText("Live · rev 7");

    // Phone preset at 390px uses a real layout width.
    await studio.locator(".ws-toolbar button", { hasText: "Phone 390" }).click();
    await studio.waitForTimeout(700);
    await expect(studio.locator(".ws-frame-caption")).toContainText("layout 390px");
    const phoneWidth = await studio
      .locator(".ws-iframe")
      .first()
      .evaluate((el) => el.clientWidth);
    expect(phoneWidth).toBe(390);
    metrics = await frameRootMetrics(frame);
    expect(metrics.gap).toBe("24px");
    expect(metrics.borderRadius).toBe("16px");
    await studio.locator(".ws-toolbar button", { hasText: "Desktop 1440" }).click();
    await studio.waitForTimeout(500);

    // Export standalone ZIP bundle.
    await studio.locator(".ws-toolbar button", { hasText: "Export" }).click();
    const exportDialog = studio.locator(".cs-dialog").last();
    await exportDialog.waitFor({ state: "visible" });
    const zip = await (async () => {
      await exportDialog.locator("button", { hasText: "Prepare export" }).click();
      await exportDialog.locator(".cs-export-files").waitFor({ timeout: 15000 });
      const downloadPromise = studio.waitForEvent("download", { timeout: 12000 });
      await exportDialog.locator("button", { hasText: "Download ZIP bundle" }).click();
      const download = await downloadPromise;
      return new Uint8Array(readFileSync(await download.path()));
    })();
    const entries = unzipSync(zip);
    mkdirSync(EXPORT_DIR, { recursive: true });
    for (const [name, bytes] of Object.entries(entries)) {
      expect(name.includes("..") || name.startsWith("/")).toBe(false);
      const target = path.join(EXPORT_DIR, name);
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, bytes);
    }
    const names = Object.keys(entries).sort();
    expect(names).toEqual(expect.arrayContaining(["component.css", "component.html", "index.html", "INTEGRATION.md"]));
    const outCss = strFromU8(entries["component.css"]);
    const outHtml = strFromU8(entries["component.html"]);
    const outIndex = strFromU8(entries["index.html"]);
    const outNotes = strFromU8(entries["INTEGRATION.md"]);
    const allText = names
      .filter((name) => /\.(html|css|md|json|js|txt)$/.test(name))
      .map((name) => strFromU8(entries[name]))
      .join("\n");
    expect(outHtml).not.toMatch(/\sstyle=/);
    expect(allText).not.toMatch(/data-cs-node|data-cs-overlay|cs-ws-selected|chrome-extension:\/\/|bgjnkamekcdfogedpngolkkaokcllina|127\.0\.0\.1:4173/);
    expect(outCss).toMatch(/\.cs-music-row > :first-child\s*\{[^}]*gap:\s*24px/);
    expect(outCss).toMatch(/border-radius:\s*16px/);
    expect(outCss).toMatch(/border-left-color:\s*#0f9d8a/);
    expect(outNotes).toContain("Behavior that depended on the original application");
    expect(outNotes).toMatch(/No JavaScript was included/i);
    expect(outIndex).toContain("component.css");
    await studio.keyboard.press("Escape");

    // Open exported static files without Studio, Tailwind, or the extension.
    const browser = await launchBrowser();
    try {
      const { context: cleanContext, page: cleanPage, errors: cleanErrors } = await newPage(browser);
      await cleanPage.goto(pathToFileURL(path.join(EXPORT_DIR, "index.html")).href, { waitUntil: "load" });
      for (const width of [1440, 768, 390]) {
        await cleanPage.setViewportSize({ width, height: 900 });
        await cleanPage.waitForTimeout(200);
        const clean = await cleanPage.evaluate(() => {
          const root = document.querySelector(".cs-music-row > :first-child");
          const style = getComputedStyle(root);
          return {
            gap: style.gap,
            radius: style.borderRadius,
            borderLeftColor: style.borderLeftColor,
            scrollWidth: document.documentElement.scrollWidth,
            clientWidth: document.documentElement.clientWidth,
            bgOutsideRoot: getComputedStyle(document.body).backgroundColor,
            fontFamily: style.fontFamily,
          };
        });
        expect(clean.gap).toBe("24px");
        expect(clean.radius).toBe("16px");
        expect(clean.borderLeftColor).toBe("rgb(15, 157, 138)");
        expect(clean.scrollWidth).toBeLessThanOrEqual(clean.clientWidth + 1);
      }
      expect(cleanErrors).toEqual([]);
      await cleanContext.close();
    } finally {
      await browser.close();
    }

    // Disconnect restores the page, keeps the workspace project, and page handlers still work.
    await studio.bringToFront();
    await studio.locator(".ws-connection-btn").click();
    await studio.locator(".cs-dialog button", { hasText: "Disconnect live session" }).click();
    await studio.waitForTimeout(1100);
    state = await fixtureState(fixture.page);
    expect(state.rows.map((entry) => entry.style)).toEqual([null, null, null]);
    expect(state.rows.map((entry) => entry.gap)).toEqual(["12px", "12px", "12px"]);
    expect(state.rows.map((entry) => entry.radius)).toEqual(["8px", "8px", "8px"]);
    expect(state.csNodes).toBe(0);
    expect(state.overlays).toBe(0);
    expect(state.sessionStyles).toBe(0);
    await expect(studio.locator(".ws-connection-btn")).toContainText("Connect workspace");
    await expect(studio.locator(".ws-banners")).not.toContainText("Disconnected");

    // The original page's double-click and favorite handlers survived the whole session.
    await fixture.page.bringToFront();
    const rowBox2 = await row.boundingBox();
    await fixture.page.mouse.dblclick(rowBox2.x + rowBox2.width / 2, rowBox2.y + rowBox2.height / 2);
    await fixture.page.waitForTimeout(150);
    await expect(row).toHaveClass(/is-playing/);
    await row.locator(".favorite").click();
    await fixture.page.waitForTimeout(150);
    state = await fixtureState(fixture.page);
    expect(state.fixtureState.favorites).toBe(1);
    expect(String(state.fixtureState.lastAction)).toMatch(/^favorite:/);
    await expect(row.locator(".favorite")).toHaveAttribute("aria-pressed", "true");

    // Workspace keeps the project after a reload, and the library lists it.
    await studio.bringToFront();
    await studio.reload({ waitUntil: "load" });
    await studio.locator(".ws-iframe").first().waitFor({ timeout: 15000 });
    await studio.waitForTimeout(1600);
    projects = await readStoredProjects(studio);
    expect(projects).toHaveLength(1);
    expect(projects[0].component.overridesCss).toContain("gap: 24px");
    frame = studio.frameLocator("iframe.ws-iframe").first();
    metrics = await frameRootMetrics(frame);
    expect(metrics.gap).toBe("24px");
    await expect(studio.locator(".ws-connection-btn")).toContainText("Connect workspace");

    expect([...errors, ...studioErrors]).toEqual([]);
  } finally {
    await context.close();
  }
});

test("T06: closing the source tab revokes the live session and the workspace keeps the draft", async () => {
  const { context, extensionId } = await launchExtensionContext();
  try {
    const fixture = await openFixture(context, "music-rows.html");
    const side = await openSidePanel(context, extensionId);
    await selectRow(context, side.page, fixture, 1);
    await setSidebarProperty(side.page, "gap", "gap", "18px");
    const { studio, errors: studioErrors } = await sendToStudio(context, side.page);
    await setWorkspaceProperty(studio, "gap", "gap", "20px");
    await expect(studio.locator(".ws-connection-btn")).toContainText("Live · rev");
    await expect(side.page.locator('[data-role="live-revision"]')).toContainText("Live rev");

    // Close the inspected tab. The session must end and the saved draft must survive a reload.
    await fixture.page.close();
    await studio.waitForTimeout(1300);
    await expect(studio.locator(".ws-connection-btn")).toContainText("Connect workspace");
    await studio.reload({ waitUntil: "load" });
    await studio.locator(".ws-iframe").first().waitFor({ timeout: 15000 });
    await studio.waitForTimeout(1300);
    let projects = await readStoredProjects(studio);
    expect(projects).toHaveLength(1);
    expect(projects[0].component.overridesCss).toContain("gap: 20px");

    // A new page at the same URL is not a target: later workspace edits stay local.
    const replacement = await context.newPage();
    const replacementErrors = trackErrors(replacement);
    await replacement.goto(`${FIXTURES_URL}/music-rows.html`, { waitUntil: "load" });
    await replacement.bringToFront();
    await studio.bringToFront();
    await setWorkspaceProperty(studio, "gap", "gap", "28px");
    await studio.waitForTimeout(900);
    const replacementState = await replacement.evaluate(() => ({
      gap: getComputedStyle(document.querySelectorAll(".music-row")[1]).gap,
      inline: document.querySelectorAll(".music-row")[1].getAttribute("style"),
      markers: document.querySelectorAll("[data-cs-node]").length,
      sessionStyles: document.querySelectorAll("style[data-cs-session]").length,
    }));
    expect(replacementState.gap).toBe("12px");
    expect(replacementState.inline).toBeNull();
    expect(replacementState.markers).toBe(0);
    expect(replacementState.sessionStyles).toBe(0);
    expect(replacementErrors).toEqual([]);
    projects = await readStoredProjects(studio);
    expect(projects[0].component.overridesCss).toContain("gap: 28px");
    expect(await studio.locator(".ws-connection-btn").innerText()).toContain("Connect workspace");
    expect(studioErrors).toEqual([]);
    await replacement.close();
  } finally {
    await context.close();
  }
});

test("T14: 20 pick/edit/revert cycles leave no residual overlays, markers, styles or listeners", async () => {
  const { context, extensionId } = await launchExtensionContext();
  try {
    const fixture = await openFixture(context, "music-rows.html");
    const side = await openSidePanel(context, extensionId);
    const errors = [...fixture.errors, ...side.errors];
    const cycles = 20;
    for (let cycle = 0; cycle < cycles; cycle += 1) {
      await selectRow(context, side.page, fixture, 1);
      await setSidebarProperty(side.page, "gap", "gap", `${18 + (cycle % 3)}px`);
      const during = await fixture.page.evaluate(() => ({
        gap: getComputedStyle(document.querySelectorAll(".music-row")[1]).gap,
        markers: document.querySelectorAll("[data-cs-node]").length,
        overlays: document.querySelectorAll("[data-cs-overlay]").length,
        siblingInline: document.querySelectorAll(".music-row")[0].getAttribute("style"),
      }));
      expect(Number.parseFloat(during.gap)).toBeGreaterThanOrEqual(18);
      expect(during.markers).toBe(1);
      expect(during.overlays).toBe(1);
      expect(during.siblingInline).toBeNull();
      await side.page.locator(".sp-dock button", { hasText: /^Revert$/ }).click();
      await side.page.locator(".cs-dialog button", { hasText: "Revert page" }).click();
      await side.page.waitForTimeout(550);
      const after = await fixture.page.evaluate(() => ({
        rows: Array.from(document.querySelectorAll(".music-row")).map((entry) => entry.getAttribute("style")),
        gaps: Array.from(document.querySelectorAll(".music-row")).map((entry) => getComputedStyle(entry).gap),
        markers: document.querySelectorAll("[data-cs-node]").length,
        overlays: document.querySelectorAll("[data-cs-overlay]").length,
        sessionStyles: document.querySelectorAll("style[data-cs-session]").length,
      }));
      expect(after.rows).toEqual([null, null, null]);
      expect(after.gaps).toEqual(["12px", "12px", "12px"]);
      expect(after.markers).toBe(0);
      expect(after.overlays).toBe(0);
      expect(after.sessionStyles).toBe(0);
    }
    // Page behavior is intact after 20 sessions.
    const row = fixture.page.locator(".music-row").nth(1);
    await row.dblclick({ position: { x: 180, y: 20 } });
    await expect(row).toHaveClass(/is-playing/);
    await row.locator(".favorite").click();
    await expect(row.locator(".favorite")).toHaveAttribute("aria-pressed", "true");
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
});

test("T02/T08: privacy fixture capture excludes private values, scripts and unsafe resources", async () => {
  const { context, extensionId } = await launchExtensionContext();
  try {
    const fixture = await openFixture(context, "privacy.html");
    const side = await openSidePanel(context, extensionId);
    const card = fixture.page.locator("#account-card");
    await pickTarget(context, side.page, card);
    await expect(side.page.locator(".sp-element-tag")).toContainText("section#account-card.account-card");

    // Marker value owned by the site is stored and restored after reverting.
    expect(await card.getAttribute("data-cs-node")).not.toBe("site-owned-marker");
    await openCaptureDialog(side.page);
    const statsBefore = await side.page.locator(".sp-capture-markup, .sp-capture-stats").allInnerTexts();
    expect(statsBefore.join(" ")).not.toContain("super-secret-token-123");
    const studioPromise = context.waitForEvent("page", { timeout: 20000 });
    await side.page.locator("#capture-dialog button", { hasText: "Approve and send" }).click();
    const studio = await studioPromise;
    const studioErrors = trackErrors(studio);
    await studio.waitForLoadState("load");
    await studio.waitForTimeout(2600);
    await studio.locator(".ws-iframe").first().waitFor({ timeout: 15000 });

    const projects = await readStoredProjects(studio);
    expect(projects).toHaveLength(1);
    const project = projects[0];
    const captured = `${project.component.html}\n${project.component.css}\n${JSON.stringify(project.original)}`;
    expect(captured).not.toContain("super-secret-token-123");
    expect(captured).not.toContain("hidden-csrf-value");
    expect(captured).not.toContain("page-script-secret");
    expect(captured).not.toContain("trk-9f3a");
    expect(captured).not.toContain("8472");
    expect(captured).not.toMatch(/onclick\s*=|javascript:|<script|<iframe|<embed|<object/i);
    expect(captured).not.toContain("site-owned-marker");
    expect(project.component.html).not.toMatch(/data-cs-node|data-cs-overlay/);
    // Check the actual preview document without injecting a test script into the sandboxed frame.
    const previewDoc = await studio.locator("iframe.ws-iframe").first().getAttribute("srcdoc");
    expect(previewDoc).toContain("account-card");
    expect(previewDoc).not.toContain("super-secret-token-123");
    expect(previewDoc).not.toMatch(/onclick|javascript:|<script|<iframe/i);

    // Revert restores the site-owned marker value, not Studio's marker.
    await side.page.bringToFront();
    await side.page.locator(".sp-dock button", { hasText: /^Revert$/ }).click();
    await side.page.locator(".cs-dialog button", { hasText: "Revert page" }).click();
    await side.page.waitForTimeout(800);
    expect(await card.getAttribute("data-cs-node")).toBe("site-owned-marker");
    expect(await fixture.page.locator("[data-cs-overlay]").count()).toBe(0);
    expect(await fixture.page.locator("style[data-cs-session]").count()).toBe(0);
    expect(studioErrors).toEqual([]);
  } finally {
    await context.close();
  }
});
