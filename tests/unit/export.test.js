import { describe, expect, test } from "vitest";
import { buildStandaloneExport, buildCssPatch, buildProjectExport, scopeComponentCss, validatePatchSelector, namespaceKeyframes } from "../../shared/export.js";
import { createProject, createVariation, createCheckpoint, validateProject, prepareImportedProject, projectToFile } from "../../shared/project.js";
import { renameVariableReferences, analyzeVariables, buildPreviewVariablesCss, buildExportVariablesCss } from "../../shared/variables.js";
import { sanitizeCssText, findCssResources } from "../../shared/css-text.js";

const project = createProject({
  id: "prj-test-export",
  name: "Promo card",
  componentName: "promo-card",
  html: `<article id="promo" class="card" data-cs-node="tok-session">
  <h2 class="title">Launch plan</h2>
  <label for="email">Email</label><input id="email" type="email" aria-describedby="email-help">
  <p id="email-help">We only reply to this address.</p>
  <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M0 0h24v24H0z" fill="currentColor"></path></svg>
  <a href="#details">Details</a>
  <p id="details">Details section</p>
  <button type="button" aria-pressed="false">Choose</button>
</article>`,
  css: `#promo { display: flex; gap: 12px; border-radius: 8px; }
#promo .title { color: #0f9d8a; }
@keyframes spin { from { opacity: 0; } to { opacity: 1; } }
.card { animation: spin 600ms ease both; }
@media (max-width: 420px) { #promo { gap: 8px; } }`,
  overridesCss: `.cs-component > :first-child {\n  gap: 18px;\n  border-radius: 16px;\n}`,
  js: `console.log("authored js");`,
});
project.variables = [{ id: "var-1", name: "--accent", value: "#6d5cff", darkValue: "", group: "color", scope: "component" }];
project.liveBinding = { sourceSelector: "li.music-row:nth-of-type(2)", fragile: true, pageUrl: "https://example.test/page", pageTitle: "Fixture" };
project.conversion = {
  report: { unresolved: [{ token: "focus:ring", message: "focus:ring is unresolved." }] },
  reportText: "# Conversion report\n\nfocus:ring is unresolved.\n",
};

describe("standalone export", () => {
  test("produces scoped, self-contained, deterministic files without Studio markers", async () => {
    const first = await buildStandaloneExport(project, {});
    const second = await buildStandaloneExport(project, {});
    expect(first.files).toEqual(second.files);
    expect(Object.keys(first.files).sort()).toEqual(["INTEGRATION.md", "component.css", "component.html", "conversion-report.md", "index.html"]);
    expect(first.files["component.js"]).toBeUndefined();
    const html = first.files["component.html"];
    const css = first.files["component.css"];
    const notes = first.files["INTEGRATION.md"];
    expect(html).toContain('class="cs-component cs-promo-card"');
    expect(html).not.toMatch(/data-cs-node|tok-session|\sstyle=/);
    expect(html).not.toContain('id="promo"');
    expect(html).toMatch(/id="cs-promo-card-promo"/);
    expect(html).toMatch(/for="cs-promo-card-email"/);
    expect(html).toMatch(/<input[^>]*id="cs-promo-card-email"/);
    expect(html).toMatch(/aria-describedby="cs-promo-card-email-help"/);
    expect(html).toMatch(/href="#cs-promo-card-details"/);
    expect(html).toMatch(/id="cs-promo-card-details"/);
    expect(html).toContain("<path");
    expect(css).toContain(".cs-promo-card #cs-promo-card-promo");
    expect(css).toContain(".cs-promo-card");
    expect(css).toContain("@keyframes cs-promo-card-spin");
    expect(css).not.toContain("@keyframes spin");
    expect(css).toMatch(/animation:\s*[^;]*cs-promo-card-spin/);
    expect(css).toContain(".cs-promo-card > :first-child");
    expect(css).toContain("gap: 18px");
    expect(css).toContain("@media (max-width: 420px)");
    expect(css).toContain("--accent: #6d5cff");
    expect(css).not.toMatch(/data-cs-|tok-session|chrome-extension|bgjnkamekcdfogedpngolkkaokcllina/);
    expect(notes).toContain("Behavior that depended on the original application");
    expect(notes).toContain("focus:ring is unresolved.");
    expect(notes).toMatch(/No JavaScript was included/);
    expect(first.files["index.html"]).toContain('<link rel="stylesheet" href="component.css">');
    expect(first.files["index.html"]).toContain('class="cs-component cs-promo-card"');
    expect(first.files["conversion-report.md"]).toContain("focus:ring is unresolved.");
    expect(notes).not.toContain("chrome-extension://");
    expect(notes).not.toContain("bgjnkamekcdfogedpngolkkaokcllina");
  });

  test("includes JavaScript only when explicitly selected and strips remote CSS resources", async () => {
    const exported = await buildStandaloneExport(project, { includeJs: true });
    expect(exported.files["component.js"]).toContain('console.log("authored js");');
    expect(exported.files["index.html"]).toContain('<script src="component.js" defer></script>');
    expect(exported.files["INTEGRATION.md"]).toMatch(/component\.js contains only JavaScript written in Studio/);
    const withRemoteCss = await buildStandaloneExport(
      {
        ...project,
        component: {
          ...project.component,
          css: "@import url('https://evil.example/x.css'); .card { background: url(https://evil.example/a.png); color: red; }",
        },
      },
      {},
    );
    expect(withRemoteCss.files["component.css"]).not.toContain("evil.example");
    expect(withRemoteCss.files["component.css"]).not.toContain("@import");
    expect(withRemoteCss.warnings.some((warning) => /resource or import/i.test(warning))).toBe(true);
  });

  test("handles local asset replacements and root-variable restrictions", async () => {
    const withAssetProject = {
      ...project,
      assets: [{ name: "logo.png", dataUrl: "data:image/png;base64,iVBORw0KGgo=", sourceUrl: "https://example.test/assets/logo.png" }],
      component: {
        ...project.component,
        html: '<div class="card"><img src="https://example.test/assets/logo.png" alt="Logo"></div>',
        css: ".card { background-image: url('https://example.test/assets/logo.png'); }",
        overridesCss: "",
      },
    };
    const exported = await buildStandaloneExport(withAssetProject, {});
    expect(Object.keys(exported.files).some((name) => name.startsWith("assets/"))).toBe(true);
    expect(exported.files["component.html"]).toContain("assets/");
    expect(exported.files["component.css"]).toContain("assets/");
    expect(exported.missingAssets).toEqual([]);
    const rootProject = { ...project, variables: [{ ...project.variables[0], scope: "root" }] };
    await expect(buildStandaloneExport(rootProject, { includeRootVariables: true })).rejects.toThrow(/cannot emit :root/i);
  });
});

describe("CSS patch export and selector validation", () => {
  test("exports only Studio overrides with the chosen selector and warnings", () => {
    const patch = buildCssPatch(project, { selector: "li.music-row:nth-of-type(2)" });
    const css = patch.files["component.patch.css"];
    expect(css).toContain("li.music-row:nth-of-type(2) {\n  gap: 18px;");
    expect(css).not.toContain(":first-child");
    expect(css.match(/gap: 18px/g)).toHaveLength(1);
    expect(css).toContain("gap: 18px");
    expect(css).not.toContain("#promo");
    expect(patch.warnings.some((warning) => /positional/i.test(warning))).toBe(true);
    expect(() => buildCssPatch(project, { selector: "div { color: red }" })).toThrow();
    expect(validatePatchSelector("li.music-row:nth-of-type(2) > :first-child").ok).toBe(true);
    expect(validatePatchSelector("div {").ok).toBe(false);
    expect(validatePatchSelector("").ok).toBe(false);
    const rootVars = { ...project, variables: [{ ...project.variables[0], scope: "root" }] };
    const omitted = buildCssPatch(rootVars, { selector: ".row" });
    expect(omitted.warnings.some((warning) => /Root-scoped variables were omitted/i.test(warning))).toBe(true);
    expect(omitted.files["component.patch.css"]).not.toContain(":root");
    const included = buildCssPatch(rootVars, { selector: ".row", includeRootVariables: true });
    expect(included.files["component.patch.css"]).toContain(":root");
    expect(included.files["component.patch.css"]).toContain("--accent: #6d5cff");
  });

  test("scopes selectors, flattens layers, and namespaces keyframes", async () => {
    const scoped = await scopeComponentCss(
      ".card, .panel:hover { color: red; } @layer utilities { .flex { display: flex; } } @keyframes fade { to { opacity: 0; } }",
      "cs-demo",
    );
    expect(scoped).toContain(".cs-demo .card, .cs-demo .panel:hover");
    expect(scoped).not.toContain("@layer");
    expect(scoped).toContain(".cs-demo .flex");
    expect(scoped).toContain("@keyframes fade");
    const keyed = namespaceKeyframes(".a { animation: fade 1s; } .b { animation-name: fade; } @keyframes fade { to { opacity: 0; } }", "cs-demo");
    expect(keyed.css).toContain("@keyframes cs-demo-fade");
    expect(keyed.css).toContain("animation: cs-demo-fade 1s");
    expect(keyed.css).toContain("animation-name: cs-demo-fade");
    expect(keyed.renamed).toEqual([{ from: "fade", to: "cs-demo-fade" }]);
  });
});

describe("project files, imports, and variables", () => {
  test("validates structure, changes identity on import, and keeps the original intact", () => {
    expect(validateProject(project)).toEqual({ ok: true, errors: [] });
    expect(validateProject({ ...project, schemaVersion: 99 }).ok).toBe(false);
    expect(validateProject({ ...project, variables: [{ name: "--x", value: "url(https://evil)" }] }).ok).toBe(false);
    expect(validateProject({ ...project, assets: [{ name: "../evil.png", dataUrl: "data:image/png;base64,AAAA" }] }).ok).toBe(false);
    expect(validateProject({ ...project, component: { ...project.component, name: "" } }).ok).toBe(false);
    const originalSnapshot = JSON.stringify(project);
    const imported = prepareImportedProject(project, { name: "Imported copy", id: "prj-imported-1" });
    expect(imported.ok).toBe(true);
    expect(imported.project.id).toBe("prj-imported-1");
    expect(imported.project.name).toBe("Imported copy");
    expect(imported.project.rev).toBe(1);
    expect(imported.project.liveBinding).toBeNull();
    expect(JSON.stringify(project)).toBe(originalSnapshot);
    expect(imported.warnings[0]).toMatch(/inert/i);
    expect(validateProject(imported.project).ok).toBe(true);
    const file = JSON.parse(projectToFile(project));
    expect(file.liveBinding.sourceSelector).toBe("li.music-row:nth-of-type(2)");
    expect(file.liveBinding.sessionId).toBeUndefined();
    expect(file.liveBinding.pageUrl).toBeUndefined();
  });

  test("stores variations and checkpoints without altering the draft", () => {
    const variation = createVariation(project, "Compact");
    const checkpoint = createCheckpoint(project, "Before spacing");
    expect(variation.name).toBe("Compact");
    expect(variation.component.html).toBe(project.component.html);
    expect(checkpoint.label).toBe("Before spacing");
    expect(project.variations).toEqual([]);
    expect(project.checkpoints).toEqual([]);
    expect(buildProjectExport(project).json).toContain('"schemaVersion": 1');
  });

  test("renames parsed variable references, preserves unrelated strings, and detects missing/cyclic dependencies", () => {
    const css = `/* --old stays in a comment */ .card { color: var(--old); background: var(--old, #fff); content: "--old"; }`;
    const renamed = renameVariableReferences(css, "--old", "--brand");
    expect(renamed).toContain("var(--brand)");
    expect(renamed).toContain("var(--brand, #fff)");
    expect(renamed).toContain("/* --old stays in a comment */");
    expect(renamed).toContain('content: "--old"');
    const analysis = analyzeVariables([
      { name: "--a", value: "var(--b)", group: "other", scope: "component" },
      { name: "--b", value: "var(--a)", group: "other", scope: "component" },
      { name: "--c", value: "var(--missing)", group: "other", scope: "component" },
    ]);
    expect(analysis.cycles.length).toBeGreaterThan(0);
    expect(analysis.missing).toContain("--missing");
    expect(analysis.results.find((row) => row.name === "--c").ok).toBe(false);
    expect(buildPreviewVariablesCss([{ name: "--a", value: "#fff", scope: "root" }])).toContain(".cs-component");
    expect(buildPreviewVariablesCss([{ name: "--a", value: "url(https://evil)" }])).toBe("");
    expect(buildExportVariablesCss([{ name: "--a", value: "#fff", scope: "root" }], { includeRoot: true })).toContain(":root");
    expect(buildExportVariablesCss([{ name: "--a", value: "#fff", scope: "root" }], { includeRoot: false })).toBe("");
  });

  test("sanitizes CSS authoring text and reports resources", () => {
    const clean = sanitizeCssText("@import url('x.css'); .a { background: url(https://evil.test/a.png); color: red; }", { stripRemote: true });
    expect(clean.css).not.toContain("@import");
    expect(clean.css).not.toContain("evil.test");
    expect(clean.removed.length).toBeGreaterThanOrEqual(2);
    const resources = findCssResources(".a { background-image: url('https://example.test/bg.png'); }", "https://example.test/");
    expect(resources.some((entry) => entry.url.includes("bg.png"))).toBe(true);
  });
});
