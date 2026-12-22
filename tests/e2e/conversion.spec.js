import { test, expect } from "@playwright/test";
import { launchExtensionContext, openFixture, openSidePanel, startPicker, pickTarget, openCaptureDialog } from "./helpers.js";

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

async function runConversion(studio) {
  await studio.locator(".ws-inspector-tabs .cs-tab", { hasText: "Convert" }).click();
  await studio.waitForTimeout(400);
  await studio.locator(".ws-right button", { hasText: "Run conversion" }).click();
  const dialog = studio.locator(".cs-dialog").last();
  await dialog.waitFor({ state: "visible", timeout: 15000 });
  await dialog.locator(".cs-review").waitFor({ timeout: 8000 });
  return dialog;
}

test.describe.configure({ timeout: 180000 });

test("T07: Tailwind v3 captured component converts to plain HTML/CSS and exports a conversion report", async () => {
  const { context, extensionId } = await launchExtensionContext();
  try {
    const fixture = await openFixture(context, "tailwind-v3.html");
    const side = await openSidePanel(context, extensionId);
    const card = fixture.page.locator("article.product-card").first();
    await pickTarget(context, side.page, card);
    await expect(side.page.locator(".sp-element-tag")).toContainText("article");
    await openCaptureDialog(side.page);
    const studioPromise = context.waitForEvent("page", { timeout: 20000 });
    await side.page.locator("#capture-dialog button", { hasText: "Approve and send" }).click();
    const studio = await studioPromise;
    const studioErrors = [];
    studio.on("pageerror", (error) => studioErrors.push(error.message));
    await studio.waitForLoadState("load");
    await studio.waitForTimeout(2600);
    await studio.locator(".ws-iframe").first().waitFor({ timeout: 15000 });

    let stored = await readStoredProjects(studio);
    let project = stored[0];
    expect(project.component.html).toContain("product-card");
    expect(project.component.css).toMatch(/--tw-ring|indigo-600|@media/);

    const dialog = await runConversion(studio);
    const reviewText = await dialog.locator(".cs-review").innerText();
    expect(reviewText).toContain("Utility classes");
    expect(reviewText).toMatch(/\d+ sourced/);
    expect(reviewText).toContain("Proposed markup");
    expect(reviewText).toContain("Original markup");
    await dialog.locator(".cs-tabs button", { hasText: "Class mapping" }).click();
    await expect(dialog.locator(".cs-mapping-table")).toContainText("md:flex-row");
    await dialog.locator(".cs-tabs button", { hasText: "Generated CSS" }).click();
    const generatedCss = await dialog.locator(".cs-code-preview").innerText();
    expect(generatedCss).toContain("@media");
    expect(generatedCss).not.toContain("@tailwind");
    expect(generatedCss).toMatch(/\.cs-[\w-]+/);
    await dialog.locator(".cs-tabs button", { hasText: "Report" }).click();
    const report = await dialog.locator(".cs-code-preview").innerText();
    expect(report).toContain("Conversion report");
    expect(report).toMatch(/sourced|unresolved/i);

    await dialog.locator("button", { hasText: "Apply to draft" }).click();
    await studio.locator(".cs-dialog").last().locator("button", { hasText: "Apply conversion" }).click();
    await studio.waitForTimeout(1800);
    stored = await readStoredProjects(studio);
    project = stored[0];
    expect(project.conversion?.applied).toBe(true);
    expect(project.component.html).toContain("product-card");
    const classTokens = Array.from(project.component.html.matchAll(/class="([^"]*)"/g)).flatMap((match) => match[1].split(/\s+/).filter(Boolean));
    expect(classTokens).not.toContain("bg-indigo-600");
    expect(classTokens).not.toContain("md:flex-row");
    expect(classTokens).toContain("product-card");
    expect(classTokens.some((name) => name.startsWith("cs-u-"))).toBe(true);
    expect(project.component.html).toContain('class="cs-tw"');
    expect(project.component.css).not.toContain("@tailwind");
    expect(project.component.css).toContain("@media");
    expect(project.conversion.report.unresolvedCount).toBeGreaterThanOrEqual(0);
    expect(project.conversion.report.sourcedCount).toBeGreaterThan(0);
    // Preview still renders the converted card without Tailwind present.
    const frame = studio.frameLocator("iframe.ws-iframe").first();
    const cardBg = await frame
      .locator("article")
      .first()
      .evaluate((el) => getComputedStyle(el).display);
    expect(cardBg).toBe("flex");
    expect(studioErrors).toEqual([]);
    await studio.close();
  } finally {
    await context.close();
  }
});

test("T07: Preline-style dropdown conversion reports the JavaScript, keyboard and focus behavior it cannot convert", async () => {
  const { context, extensionId } = await launchExtensionContext();
  try {
    const fixture = await openFixture(context, "preline-dropdown.html");
    const side = await openSidePanel(context, extensionId);
    await fixture.page.bringToFront();
    await startPicker(side.page);
    await fixture.page.locator("#hs-dropdown-btn").hover();
    await fixture.page.waitForTimeout(300);
    await fixture.page.keyboard.press("ArrowUp");
    await fixture.page.waitForTimeout(300);
    await fixture.page.keyboard.press("Enter");
    await side.page.waitForTimeout(900);
    await expect(side.page.locator(".sp-element-tag")).toContainText("div");
    const selector = await side.page.locator(".sp-selector-code").innerText();
    expect(selector).toMatch(/hs-dropdown|data-hs-dropdown/);
    await openCaptureDialog(side.page);
    const studioPromise = context.waitForEvent("page", { timeout: 20000 });
    await side.page.locator("#capture-dialog button", { hasText: "Approve and send" }).click();
    const studio = await studioPromise;
    await studio.waitForLoadState("load");
    await studio.waitForTimeout(2600);
    await studio.locator(".ws-iframe").first().waitFor({ timeout: 15000 });

    const dialog = await runConversion(studio);
    await dialog.locator(".cs-tabs button", { hasText: "Report" }).click();
    const report = await dialog.locator(".cs-code-preview").innerText();
    expect(report).toMatch(/keyboard/i);
    expect(report).toMatch(/focus/i);
    expect(report).toMatch(/JavaScript|behavior/i);
    expect(report).toMatch(/not converted|cannot be|not captured|requires JavaScript|unresolved/i);

    await dialog.locator(".cs-tabs button", { hasText: "Differences" }).click();
    const reviewText = await dialog.locator(".cs-review").innerText();
    expect(reviewText).toMatch(/Unresolved dependencies and behavior|Warnings|Context dependencies/);
    expect(reviewText).toMatch(/hs-dropdown|hidden|\.open/);
    await dialog.locator("button", { hasText: "Close" }).click();
    await studio.close();
  } finally {
    await context.close();
  }
});
