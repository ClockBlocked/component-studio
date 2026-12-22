import { describe, expect, test } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { convertUtilityComponent, isUtilityClass, validateConversionRename, conversionSummary } from "../../studio/tailwind.js";
import { createProject } from "../../shared/project.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const read = (relative) => readFileSync(path.join(ROOT, relative), "utf8");

function markupFromFixture(file, selector) {
  const document = new DOMParser().parseFromString(read(file), "text/html");
  const element = document.querySelector(selector);
  if (!element) throw new Error(`Fixture ${file} does not contain ${selector}`);
  return element.outerHTML;
}

function conversionProject(html, css) {
  return createProject({ name: "Conversion fixture", componentName: "fixture", html, css });
}

describe("Tailwind v3 conversion", () => {
  const html = markupFromFixture("fixtures/tailwind-v3.html", "article.product-card");
  const css = read("fixtures/assets/tailwind-v3.css");

  test("converts utility markup using compiled CSS evidence and reports unresolved items", () => {
    const result = convertUtilityComponent(conversionProject(html, css), { classMode: "scoped", prefix: "cs" });
    expect(result.ok).toBe(true);
    const data = result;
    expect(data.html).toContain('class="cs-tw"');
    expect(data.html).toContain("product-card");
    expect(data.html).toContain("cs-u-flex");
    const rootTokens = new DOMParser().parseFromString(data.html, "text/html").querySelector("article").classList;
    expect(rootTokens.contains("flex")).toBe(false);
    expect(rootTokens.contains("bg-indigo-600")).toBe(false);
    expect(rootTokens.contains("cs-u-flex")).toBe(true);
    expect(data.css).not.toContain("@tailwind");
    expect(data.css).toContain("@media");
    expect(data.css).toMatch(/\.cs-u-md-flex-row/);
    expect(data.css).toMatch(/\.cs-u-hover-bg-indigo-700:hover|hover/);
    expect(data.report.sourcedCount).toBeGreaterThan(50);
    expect(data.report.utilityCount).toBeGreaterThan(50);
    expect(data.report.ruleCount).toBeGreaterThan(30);
    expect(data.report.unresolved.map((item) => item.token)).toEqual(expect.arrayContaining(["focus:ring-indigo-500", "focus:ring-offset-2"]));
    expect(data.report.unresolvedCount).toBe(data.report.unresolved.length);
    expect(data.report.contextDependencies.some((dep) => dep.name === "group-hover:scale-110")).toBe(true);
    expect(data.report.contextDependencies.some((dep) => dep.name === "peer-checked:font-semibold")).toBe(true);
    expect(data.report.behaviorNotes.join(" ")).toMatch(/JavaScript behavior/i);
    expect(data.meaningful).toEqual(expect.arrayContaining(["product-card", "group", "peer"]));
    expect(validateConversionRename("cs-card-title")).toMatchObject({ ok: true, value: "cs-card-title" });
    expect(validateConversionRename(".bad name").ok).toBe(false);
    expect(conversionSummary(data.report)).toMatch(/sourced|unresolved/i);
  });

  test("supports preserve mode, renames, and the original snapshot as a separate source", () => {
    const result = convertUtilityComponent(conversionProject(html, css), {
      classMode: "scoped",
      renames: { "bg-white": "surface" },
      preserveMeaningful: true,
    });
    expect(result.ok).toBe(true);
    expect(result.html).toMatch(/class="[^"]*\bsurface\b/);
    expect(result.mapping.find((row) => row.token === "bg-white").className).toBe("surface");
    const preserved = convertUtilityComponent(conversionProject(html, css), { classMode: "preserve" });
    expect(preserved.ok).toBe(true);
    expect(preserved.html).toMatch(/class="[^"]*\bbg-white\b/);
    expect(preserved.html).toMatch(/class="[^"]*\bflex\b/);
    const project = conversionProject("<div class='flex'>Edited</div>", css);
    project.original = { html, css, js: "", overridesCss: "" };
    const fromOriginal = convertUtilityComponent(project, { source: "original", classMode: "scoped" });
    expect(fromOriginal.ok).toBe(true);
    expect(fromOriginal.html).toContain("product-card");
    expect(fromOriginal.html).not.toContain("Edited");
  });
});

describe("Tailwind v4 conversion", () => {
  const html = markupFromFixture("fixtures/tailwind-v4.html", "article.plan-card");
  const css = read("fixtures/assets/tailwind-v4.css");

  test("flattens layers and preserves container queries, custom properties, and nested dark selectors", () => {
    const result = convertUtilityComponent(conversionProject(html, css), { classMode: "scoped", prefix: "v4" });
    expect(result.ok).toBe(true);
    const data = result;
    expect(data.html).toContain("plan-card");
    expect(data.html).toContain("v4-u-flex");
    expect(data.html).toContain('class="cs-tw"');
    expect(data.css).not.toContain("@layer");
    expect(data.css).not.toContain("@tailwind");
    expect(data.css).toContain("@container");
    expect(data.css).toMatch(/oklch\(/);
    expect(data.css).toContain("--color-indigo-600");
    expect(data.report.sourcedCount).toBeGreaterThan(10);
    expect(data.report.unresolvedCount).toBeGreaterThanOrEqual(0);
    expect(data.report.variableCount).toBeGreaterThan(0);
  });

  test("reports dark-state context while keeping the dark wrapper requirement visible", () => {
    const darkHtml = markupFromFixture("fixtures/tailwind-v4.html", "article.plan-card-dark");
    const result = convertUtilityComponent(conversionProject(darkHtml, css), { classMode: "scoped", prefix: "v4" });
    expect(result.ok).toBe(true);
    const data = result;
    expect(data.html).toContain("plan-card-dark");
    expect(data.css).toMatch(/\.dark|:where\(\.dark/);
    expect(data.report.contextDependencies.some((dep) => /dark/i.test(dep.name)) || data.report.dependencies?.some((dep) => /dark/i.test(dep.name))).toBe(true);
  });
});

describe("Preline-style dropdown conversion", () => {
  const html = markupFromFixture("fixtures/preline-dropdown.html", "[data-hs-dropdown]");
  const css = read("fixtures/assets/preline.css");

  test("keeps library styling and explicitly reports JavaScript, keyboard, and focus behavior as unconverted", () => {
    const result = convertUtilityComponent(conversionProject(html, css), { classMode: "scoped", prefix: "pl" });
    expect(result.ok).toBe(true);
    const data = result;
    expect(data.html).toContain("hs-dropdown");
    expect(data.html).toContain("pl-u-flex");
    expect(data.css).toContain(".hs-dropdown.open .hs-dropdown-menu");
    expect(data.css).toMatch(/hs-dropdown|hidden/);
    expect(data.reportText).toMatch(/JavaScript/i);
    expect(data.reportText).toMatch(/keyboard/i);
    expect(data.reportText).toMatch(/focus/i);
    expect(data.reportText).toMatch(/not converted|cannot be|not captured|requires JavaScript/i);
    expect(data.report.behaviorNotes.join(" ")).toMatch(/keyboard|focus|JavaScript/i);
    expect(isUtilityClass("hs-dropdown-toggle")).toBe(false);
  });
});
