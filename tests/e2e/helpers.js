import { chromium, expect } from "@playwright/test";
import { mkdtempSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const FIXTURES_URL = process.env.STUDIO_FIXTURES_URL || "http://127.0.0.1:4173/fixtures";
export const BASE_URL = process.env.STUDIO_BASE_URL || "http://127.0.0.1:4173/component-studio/";
export const EXTENSION_DIR = process.env.STUDIO_EXTENSION_DIR || path.join(ROOT, "dist", "extension");

const CHROMIUM_ARGS = ["--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu"];

function launchOptions(extra = {}) {
  const options = { headless: true, ...extra };
  if (process.env.CHROMIUM_EXECUTABLE_PATH) {
    options.executablePath = process.env.CHROMIUM_EXECUTABLE_PATH;
  } else {
    options.channel = "chromium";
  }
  return options;
}

export async function launchBrowser(extra = {}) {
  return chromium.launch(launchOptions(extra));
}

export async function newPage(browser, options = {}) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true, ...options });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(`PAGEERROR: ${error.message}`));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(`CONSOLE: ${message.text()} [${message.location()?.url || "unknown"}]`);
  });
  return { context, page, errors };
}

export async function launchExtensionContext() {
  if (!existsSync(path.join(EXTENSION_DIR, "manifest.json"))) {
    throw new Error(`Built extension is missing at ${EXTENSION_DIR}. Run npm run build first.`);
  }
  const context = await chromium.launchPersistentContext(
    mkdtempSync(path.join(tmpdir(), "cs-ext-")),
    launchOptions({
      acceptDownloads: true,
      viewport: { width: 1440, height: 900 },
      args: [...CHROMIUM_ARGS, `--disable-extensions-except=${EXTENSION_DIR}`, `--load-extension=${EXTENSION_DIR}`],
    }),
  );
  let [worker] = context.serviceWorkers();
  if (!worker) worker = await context.waitForEvent("serviceworker", { timeout: 15000 });
  const extensionId = new URL(worker.url()).host;
  return { context, extensionId, worker };
}

export function trackErrors(page) {
  const errors = [];
  page.on("pageerror", (error) => errors.push(`PAGEERROR: ${error.message}`));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(`CONSOLE: ${message.text()} [${message.location()?.url || "unknown"}]`);
  });
  return errors;
}

export async function openFixture(context, name = "music-rows.html") {
  const page = await context.newPage();
  const errors = trackErrors(page);
  await page.goto(`${FIXTURES_URL}/${name}`, { waitUntil: "load" });
  await page.bringToFront();
  return { page, errors };
}

export async function openSidePanel(context, extensionId) {
  const page = await context.newPage();
  const errors = trackErrors(page);
  await page.goto(`chrome-extension://${extensionId}/sidepanel.html`, { waitUntil: "load" });
  await page.waitForTimeout(1300);
  return { page, errors };
}

export async function startPicker(side) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    await side.evaluate(() => {
      const button = Array.from(document.querySelectorAll("button")).find((entry) => /Pick element/i.test(entry.textContent) && !entry.disabled);
      button?.click();
    });
    await side.waitForTimeout(550);
    const active = await side.evaluate(() =>
      Boolean(Array.from(document.querySelectorAll("button")).find((entry) => /Cancel picking/i.test(entry.textContent))),
    );
    if (active) return;
  }
  throw new Error("The sidebar picker did not start.");
}

export async function waitForPickerOverlay(page) {
  await page.bringToFront();
  await page.locator("[data-cs-overlay]").waitFor({ state: "attached", timeout: 10000 });
  await page.waitForTimeout(150);
}

export async function pointAt(target, { click = true } = {}) {
  await target.scrollIntoViewIfNeeded();
  const box = await target.boundingBox();
  if (!box) throw new Error("Target has no bounding box.");
  // Click in the bottom padding of the row so the nested title/link is not the hit target.
  const x = box.x + Math.min(24, box.width / 4);
  const y = box.y + box.height - Math.min(5, Math.max(2, box.height / 8));
  await target.page().mouse.move(x, y);
  await target.page().waitForTimeout(140);
  if (click) {
    await target.page().mouse.click(x, y);
  }
  return { x, y, box };
}

export async function pickTarget(context, side, target, { cancel = false } = {}) {
  const page = target.page();
  // The sidebar retargets its inspection session to the active tab, so make the
  // intended page active before pressing Pick element (also true for real toolbar clicks).
  await page.bringToFront();
  await page.waitForTimeout(150);
  await startPicker(side);
  await page.waitForTimeout(250);
  if (cancel) {
    await page.keyboard.press("Escape");
    await page.waitForTimeout(450);
    return;
  }
  await pointAt(target);
  await side.waitForTimeout(750);
  await expect(side.locator(".sp-element-tag")).toBeVisible({ timeout: 6000 });
}

export async function selectRow(context, side, fixture, index = 1) {
  const target = fixture.page.locator(".music-row").nth(index);
  await pickTarget(context, side, target);
  return target;
}

export async function setSidebarProperty(side, label, cssProperty, value) {
  await side.locator(".sp-toolbar input[type=search]").fill(label);
  await side.waitForTimeout(120);
  const input = side.locator(`.cs-field[data-css-property="${cssProperty}"] input[data-property="${cssProperty}"]`);
  await input.waitFor({ timeout: 5000 });
  await input.fill(value);
  await input.press("Enter");
  await side.waitForTimeout(650);
}

export async function setWorkspaceProperty(studio, label, cssProperty, value) {
  const search = studio.locator('.ws-right input[type="search"]').first();
  await search.fill(label);
  await studio.waitForTimeout(160);
  const input = studio.locator(`.ws-right input[data-property="${cssProperty}"]`).first();
  await input.waitFor({ timeout: 5000 });
  await input.fill(value);
  await input.press("Enter");
  await studio.waitForTimeout(750);
}

export async function openCaptureDialog(side) {
  await side.locator(".sp-dock button", { hasText: "Send to Studio" }).click();
  await side.locator("#capture-dialog").waitFor({ state: "visible" });
  await side.locator("#capture-dialog button", { hasText: "Approve and send" }).waitFor({ timeout: 25000 });
}

export async function sendToStudio(context, side) {
  await openCaptureDialog(side);
  const studioPromise = context.waitForEvent("page", { timeout: 15000 });
  await side.locator("#capture-dialog button", { hasText: "Approve and send" }).click();
  const studio = await studioPromise;
  const errors = trackErrors(studio);
  await studio.waitForLoadState("load");
  await studio.waitForTimeout(2800);
  await studio.locator(".ws-iframe").first().waitFor({ timeout: 15000 });
  return { studio, errors };
}

export async function selectExportKind(studio, kindLabel) {
  await studio.locator(".ws-toolbar button", { hasText: "Export" }).click();
  const dialog = studio.locator(".cs-dialog").last();
  await dialog.waitFor({ state: "visible" });
  // Export choice buttons include a heading and description; match on the heading text.
  await dialog.locator("button", { hasText: kindLabel }).first().click();
  return dialog;
}

export async function downloadExportZip(studio) {
  const dialog = studio.locator(".cs-dialog").last();
  await dialog.locator("button", { hasText: "Prepare export" }).click();
  await dialog.locator(".cs-export-files").waitFor({ timeout: 15000 });
  const downloadPromise = studio.waitForEvent("download", { timeout: 10000 });
  await dialog.locator("button", { hasText: "Download ZIP bundle" }).click();
  const download = await downloadPromise;
  const zipPath = await download.path();
  return { bytes: new Uint8Array(readFileSync(zipPath)), suggestedFilename: download.suggestedFilename() };
}

export async function frameRootMetrics(frame) {
  return frame.locator("body").evaluate(() => {
    const root = document.querySelector(".cs-component > :first-child") || document.querySelector(".cs-component")?.firstElementChild;
    if (!root) return null;
    const style = getComputedStyle(root);
    const rect = root.getBoundingClientRect();
    return {
      gap: style.gap,
      rowGap: style.rowGap,
      columnGap: style.columnGap,
      borderRadius: style.borderRadius,
      borderLeftColor: style.borderLeftColor,
      display: style.display,
      alignItems: style.alignItems,
      padding: style.padding,
      width: rect.width,
      height: rect.height,
    };
  });
}
