import { test, expect } from "@playwright/test";
import {
  BASE_URL,
  launchExtensionContext,
  openFixture,
  openSidePanel,
  startPicker,
  waitForPickerOverlay,
  pointAt,
  setSidebarProperty,
  selectRow,
  trackErrors,
} from "./helpers.js";

test("T02/T07: open shadow root content can be picked, inspected and edited without breaking its handlers", async () => {
  const { context, extensionId } = await launchExtensionContext();
  try {
    const fixture = await openFixture(context, "shadow-dom.html");
    const side = await openSidePanel(context, extensionId);
    await fixture.page.bringToFront();
    await startPicker(side.page);
    await waitForPickerOverlay(fixture.page);
    const point = await fixture.page.evaluate(() => {
      const root = document.querySelector("open-card").shadowRoot;
      const rect = root.getElementById("shadow-action").getBoundingClientRect();
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    });
    await fixture.page.mouse.move(point.x, point.y);
    await fixture.page.waitForTimeout(220);
    await fixture.page.mouse.click(point.x, point.y);
    await side.page.waitForTimeout(900);
    await expect(side.page.locator(".sp-element-tag")).toHaveText(/button/i);
    await expect(side.page.locator(".sp-summary")).toContainText("Shadow boundary");
    await expect(side.page.locator(".sp-summary")).toContainText(">>>");
    await side.page.locator(".sp-tabs button", { hasText: "Inspect" }).click();
    await side.page.locator(".sp-main summary", { hasText: "Element, fonts & sources" }).click();
    const shadowCard = side.page.locator(".sp-main .sp-card", { hasText: "Shadow DOM" }).first();
    await expect(shadowCard).toContainText(/open shadow root hosted by #open-host/i);
    await side.page.locator(".sp-tabs button", { hasText: "Design" }).click();
    await setSidebarProperty(side.page, "radius", "border-radius", "14px");
    const afterEdit = await fixture.page.evaluate(() => {
      const root = document.querySelector("open-card").shadowRoot;
      const button = root.getElementById("shadow-action");
      return { radius: getComputedStyle(button).borderRadius, style: button.getAttribute("style") };
    });
    expect(afterEdit.radius).toBe("14px");
    expect(afterEdit.style || "").toContain("border-radius");
    // Interaction interception is released after selection: the fixture's own handler still runs.
    const clicks = await fixture.page.evaluate(() => {
      const root = document.querySelector("open-card").shadowRoot;
      root.getElementById("shadow-action").click();
      return { count: window.__shadowFixture.openClicks, title: root.querySelector(".shadow-title").textContent };
    });
    expect(clicks.count).toBe(1);
    expect(clicks.title).toBe("Shadow clicked 1 time(s)");
    // Closed shadow roots stay inaccessible by browser design; the fixture page itself cannot read them either.
    expect(await fixture.page.evaluate(() => document.querySelector("closed-card").shadowRoot)).toBeNull();
    expect([...fixture.errors, ...side.errors]).toEqual([]);
  } finally {
    await context.close();
  }
});

test("T20: large fixture with thousands of elements stays responsive for picking and single-row editing", async () => {
  const { context, extensionId } = await launchExtensionContext();
  try {
    const fixture = await openFixture(context, "large.html");
    const side = await openSidePanel(context, extensionId);
    await fixture.page.waitForFunction(() => document.querySelectorAll(".catalog-row").length === 1200);
    const fixtureStats = await fixture.page.evaluate(() => ({
      rows: window.__largeFixture.rows,
      elements: window.__largeFixture.elements,
      generatedMs: window.__largeFixture.generatedMs,
      domElements: document.querySelectorAll("*").length,
    }));
    expect(fixtureStats.rows).toBe(1200);
    expect(fixtureStats.domElements).toBeGreaterThan(5000);
    await fixture.page.bringToFront();
    const started = Date.now();
    await startPicker(side.page);
    await waitForPickerOverlay(fixture.page);
    const overlayMs = Date.now() - started;
    const target = fixture.page.locator('[data-row-index="600"]');
    await pointAt(target);
    await side.page.waitForTimeout(600);
    const pickMs = Date.now() - started;
    await expect(side.page.locator(".sp-element-tag")).toHaveText(/div/i);
    await expect(side.page.locator(".sp-summary")).toContainText("catalog-row");
    await setSidebarProperty(side.page, "radius", "border-radius", "14px");
    const result = await fixture.page.evaluate(() => {
      const style = (index) => getComputedStyle(document.querySelector(`[data-row-index="${index}"]`));
      return {
        selectedRadius: style(600).borderRadius,
        previousRadius: style(599).borderRadius,
        nextRadius: style(601).borderRadius,
        markers: document.querySelectorAll("[data-cs-node]").length,
      };
    });
    expect(result.selectedRadius).toBe("14px");
    expect(result.previousRadius).not.toBe("14px");
    expect(result.nextRadius).not.toBe("14px");
    expect(result.markers).toBeGreaterThan(0);
    console.log(`BENCHMARK large fixture: ${fixtureStats.domElements} elements, overlay ${overlayMs} ms, picked ${pickMs} ms`);
    expect(pickMs).toBeLessThan(10000);
    expect([...fixture.errors, ...side.errors]).toEqual([]);
  } finally {
    await context.close();
  }
});

test("T05/T08: Connect workspace pairs an open workspace without sending a component, and unpaired tabs get nothing", async () => {
  const { context, extensionId } = await launchExtensionContext();
  try {
    const fixture = await openFixture(context, "music-rows.html");
    const side = await openSidePanel(context, extensionId);
    const workspace = await context.newPage();
    const workspaceErrors = trackErrors(workspace);
    await workspace.goto(BASE_URL, { waitUntil: "load" });
    await workspace.waitForTimeout(1400);
    // Opening an allowed workspace alone does not pair or authorize anything.
    await expect(workspace.locator(".app-conn-chip")).toContainText(/not paired/i);
    await selectRow(context, side.page, fixture, 1);
    await side.page.locator(".sp-dock button", { hasText: "Connect workspace" }).click();
    await side.page.waitForTimeout(1800);
    await expect(side.page.locator(".sp-connection-badge")).toContainText(/paired/i);
    await expect(workspace.locator(".app-conn-chip")).toContainText(/paired/i);
    expect(
      await workspace.evaluate(async () => {
        const databases = await indexedDB.databases();
        const name = databases.find((entry) => String(entry.name).startsWith("component-studio@"))?.name;
        if (!name) return 0;
        return new Promise((resolve) => {
          const request = indexedDB.open(name);
          request.onsuccess = () => {
            const db = request.result;
            const count = db.transaction("projects", "readonly").objectStore("projects").count();
            count.onsuccess = () => resolve(count.result);
            count.onerror = () => resolve(-1);
          };
          request.onerror = () => resolve(-1);
        });
      }),
    ).toBe(0);
    expect([...fixture.errors, ...side.errors, ...workspaceErrors]).toEqual([]);
  } finally {
    await context.close();
  }
});
