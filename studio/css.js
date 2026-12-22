import postcss from "postcss";
import { scopeComponentCss, ExportError, validatePatchSelector } from "../shared/export.js";
import { buildPreviewVariablesCss, renameVariableReferences } from "../shared/variables.js";
import { sanitizeCssText } from "../shared/css-text.js";
import { parseHtml, serializeChildren } from "../shared/markup.js";
import { COMPONENT_CLASS } from "../shared/constants.js";

export { ExportError, validatePatchSelector };

export function parseCss(css, label = "CSS") {
  try {
    const root = postcss.parse(String(css ?? ""), { from: undefined });
    return { ok: true, root };
  } catch (error) {
    return { ok: false, error: { message: error.reason || error.message, line: error.line ?? null, column: error.column ?? null, label } };
  }
}

/** Parse CSS for editor diagnostics: balanced syntax plus empty/invalid-looking declarations. */
export function validateCssText(css) {
  const parsed = parseCss(css);
  if (!parsed.ok) return { ok: false, errors: [parsed.error] };
  const errors = [];
  parsed.root.walkDecls((decl) => {
    if (!decl.prop || !decl.value.trim()) {
      errors.push({ message: `Declaration “${decl.prop}” has no value.`, line: decl.source?.start?.line ?? null, column: decl.source?.start?.column ?? null });
      return;
    }
    if (typeof CSS !== "undefined" && typeof CSS.supports === "function" && !decl.prop.startsWith("--") && !CSS.supports(decl.prop, decl.value)) {
      errors.push({
        message: `The browser does not accept ${decl.prop}: ${decl.value}.`,
        line: decl.source?.start?.line ?? null,
        column: decl.source?.start?.column ?? null,
        severity: "warning",
      });
    }
  });
  parsed.root.walkRules((rule) => {
    if (!rule.selector.trim())
      errors.push({ message: "Rule has an empty selector.", line: rule.source?.start?.line ?? null, column: rule.source?.start?.column ?? null });
  });
  return { ok: errors.filter((error) => error.severity !== "warning").length === 0, errors };
}

/**
 * Build preview CSS: component variables, scoped base CSS, visual overrides,
 * and an optional forced-state clone appended after the natural rules.
 */
export async function buildPreviewCss(project, options = {}) {
  const component = project.component ?? {};
  const baseUrl = project.liveBinding?.pageUrl ?? "";
  const assets = project.assets ?? [];
  const variablesCss = buildPreviewVariablesCss(project.variables ?? []);
  const raw = [variablesCss, component.css].filter(Boolean).join("\n\n");
  let scoped = "";
  if (raw.trim()) {
    const clean = sanitizeCssText(raw, { assets, baseUrl, stripRemote: true }).css;
    scoped = await scopeComponentCss(clean, COMPONENT_CLASS);
  }
  const overrides = String(component.overridesCss ?? "");
  const overridesClean = overrides.trim() ? sanitizeCssText(overrides, { assets, baseUrl, stripRemote: true }).css : "";
  const combined = [scoped, overridesClean].filter(Boolean).join("\n\n");
  const state = options.state && options.state !== "default" ? options.state : null;
  let forced = "";
  if (state) forced = await simulateStateCss(combined, state);
  const removed = [];
  const finalSanitized = sanitizeCssText([combined, forced].filter(Boolean).join("\n\n"), { assets, baseUrl, stripRemote: true });
  removed.push(...finalSanitized.removed);
  return { css: finalSanitized.css, rawBase: raw, forcedStateCss: forced, removed };
}

function stateSelectorReplacement(selector, state) {
  const pattern = new RegExp(`:${state.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w-])`, "g");
  if (!pattern.test(selector)) return null;
  return selector.replace(pattern, `[data-cs-sim~="${state}"]`);
}

/** Clone only selectors that contain the chosen pseudo-class and rewrite it to an attribute marker. */
export async function simulateStateCss(css, state) {
  if (!css.trim()) return "";
  let root;
  try {
    root = postcss.parse(css, { from: undefined });
  } catch {
    return "";
  }
  const clone = root.clone();
  clone.walkRules((rule) => {
    if (rule.parent?.type === "atrule" && /keyframes$/i.test(rule.parent.name)) return;
    const kept = [];
    for (const selector of rule.selectors) {
      const replaced = stateSelectorReplacement(selector, state);
      if (replaced && !kept.includes(replaced)) kept.push(replaced);
    }
    if (kept.length) rule.selectors = kept;
    else rule.remove();
  });
  const prune = (container) => {
    for (const node of [...(container.nodes ?? [])]) {
      if (node.type === "atrule" && node.nodes) {
        prune(node);
        if (node.nodes.length === 0) node.remove();
      } else if (node.type === "rule" && node.nodes.length === 0) node.remove();
    }
  };
  prune(clone);
  return clone.toString().trim();
}

function mediaParamsFor(breakpoint) {
  if (!breakpoint) return null;
  const width = Math.round(Number(breakpoint.width));
  if (!Number.isFinite(width) || width <= 0) return null;
  return `(max-width: ${width}px)`;
}

function findRule(root, selector, mediaParams) {
  let container = root;
  if (mediaParams) {
    let media = null;
    root.each((node) => {
      if (node.type === "atrule" && node.name === "media" && node.params.replace(/\s+/g, " ").trim() === mediaParams) media = node;
    });
    if (!media) {
      media = postcss.atRule({ name: "media", params: mediaParams });
      root.append(media);
    }
    container = media;
  }
  let found = null;
  container.each((node) => {
    if (node.type === "rule" && node.selector.replace(/\s+/g, " ").trim() === selector.replace(/\s+/g, " ").trim()) found = node;
  });
  if (!found) {
    found = postcss.rule({ selector });
    container.append(found);
  }
  return found;
}

function removeIfEmpty(container) {
  if (!container || container.type === "root") return;
  if (container.nodes && container.nodes.length === 0) container.remove();
}

/**
 * Make the smallest change to the overrides stylesheet for one declaration.
 * state adds :pseudo; breakpoint wraps the rule in @media (max-width: Npx).
 */
export function updateOverrideDeclaration(css, context, property, value, options = {}) {
  const parsed = parseCss(css, "overrides.css");
  if (!parsed.ok) throw new ExportError(`${parsed.error.label} line ${parsed.error.line ?? "?"}: ${parsed.error.message}`);
  const root = parsed.root;
  const state = context.state && context.state !== "default" ? context.state : null;
  let selector = context.selector;
  if (property && property.startsWith("--")) {
    // Custom properties are applied on the selected element by default.
  }
  if (state) selector = `${selector}:${state}`;
  const mediaParams = mediaParamsFor(context.breakpoint);
  const remove = options.remove === true;
  if (remove) {
    let container = root;
    if (mediaParams) {
      let media = null;
      root.each((node) => {
        if (node.type === "atrule" && node.name === "media" && node.params.replace(/\s+/g, " ").trim() === mediaParams) media = node;
      });
      if (!media) return { css: root.toString(), changed: false };
      container = media;
    }
    let changed = false;
    container.each((node) => {
      if (node.type !== "rule" || node.selector.replace(/\s+/g, " ").trim() !== selector.replace(/\s+/g, " ").trim()) return;
      node.each((child) => {
        if (child.type === "decl" && child.prop === property) {
          child.remove();
          changed = true;
        }
      });
      removeIfEmpty(node);
    });
    removeIfEmpty(container);
    return { css: cleanEmpty(root), changed };
  }
  const rule = findRule(root, selector, mediaParams);
  let decl = null;
  rule.each((child) => {
    if (child.type === "decl" && child.prop === property) decl = child;
  });
  if (!decl) {
    decl = postcss.decl({ prop: property, value });
    rule.append(decl);
  } else {
    decl.value = value;
  }
  decl.important = options.priority === "important";
  // Keep one declaration per property in Studio-generated rules.
  let seen = 0;
  rule.each((child) => {
    if (child.type === "decl" && child.prop === property) {
      seen += 1;
      if (seen > 1) child.remove();
    }
  });
  if (rule.nodes.length === 0) rule.remove();
  return { css: cleanEmpty(root), changed: true };
}

function cleanEmpty(root) {
  root.walkAtRules("media", (atRule) => {
    if (!atRule.nodes?.length) atRule.remove();
  });
  return root.toString();
}

/** List every Studio visual override, preserving source order. */
export function collectOverrides(css) {
  const parsed = parseCss(String(css ?? ""), "overrides.css");
  if (!parsed.ok) return { ok: false, error: parsed.error, entries: [] };
  const entries = [];
  parsed.root.walkRules((rule) => {
    let media = null;
    let mediaRule = null;
    let parent = rule.parent;
    while (parent && parent.type !== "root") {
      if (parent.type === "atrule" && parent.name === "media") {
        media = parent.params;
        mediaRule = parent;
      }
      parent = parent.parent;
    }
    for (const decl of rule.nodes.filter((node) => node.type === "decl")) {
      entries.push({
        selector: rule.selector,
        media,
        property: decl.prop,
        value: decl.value,
        important: decl.important,
        line: decl.source?.start?.line ?? null,
        rule,
        mediaRule,
      });
    }
  });
  return { ok: true, entries };
}

export function countOverridesByProperty(css) {
  const overrides = collectOverrides(css);
  const counts = {};
  for (const entry of overrides.entries) counts[entry.property] = (counts[entry.property] || 0) + 1;
  return counts;
}

/** Read a declaration from a specific selector/state/media context. */
export function findOverrideValue(css, context, property) {
  const parsed = parseCss(String(css ?? ""), "overrides.css");
  if (!parsed.ok) return null;
  const state = context.state && context.state !== "default" ? context.state : null;
  let selector = context.selector;
  if (state) selector = `${selector}:${state}`;
  const mediaParams = mediaParamsFor(context.breakpoint);
  let result = null;
  parsed.root.walkRules((rule) => {
    if (rule.selector.replace(/\s+/g, " ").trim() !== selector.replace(/\s+/g, " ").trim()) return;
    if (rule.parent?.type === "atrule" && rule.parent.name === "media") {
      if (!mediaParams || rule.parent.params.replace(/\s+/g, " ").trim() !== mediaParams) return;
    } else if (mediaParams) return;
    rule.each((node) => {
      if (node.type === "decl" && node.prop === property) result = { value: node.value, important: node.important };
    });
  });
  return result;
}

/** Parse custom property declarations from arbitrary CSS. */
export function readCssVariables(css) {
  const parsed = parseCss(String(css ?? ""));
  if (!parsed.ok) return { ok: false, error: parsed.error, properties: {} };
  const properties = {};
  parsed.root.walkDecls((decl) => {
    if (decl.prop.startsWith("--")) properties[decl.prop] = { value: decl.value, important: decl.important };
  });
  return { ok: true, properties };
}

/** Rename a custom property in CSS declarations and var() references with PostCSS. */
export function renameVariableInCss(css, oldName, newName) {
  const parsed = parseCss(String(css ?? ""));
  if (!parsed.ok) return { ok: false, error: parsed.error, css: String(css ?? "") };
  parsed.root.walkDecls((decl) => {
    if (decl.prop === oldName) decl.prop = newName;
    if (decl.value.includes("var(")) decl.value = renameVariableReferences(decl.value, oldName, newName);
  });
  return { ok: true, css: parsed.root.toString() };
}

/** Rename variable references in inline style attributes of HTML. */
export function renameVariableInHtml(html, oldName, newName) {
  const container = parseHtml(html);
  let count = 0;
  for (const element of container.querySelectorAll("[style]")) {
    const value = element.getAttribute("style");
    const next = renameVariableReferences(value, oldName, newName);
    if (next !== value) {
      element.setAttribute("style", next);
      count += 1;
    }
  }
  return { html: serializeChildren(container), count };
}

/** Editor diagnostics for CSS declarations inside visual overrides. */
export function validateOverridesText(css) {
  return validateCssText(css);
}

/** Parse an individual cubic-bezier() or preset easing. */
export function parseEasing(value) {
  const text = String(value ?? "").trim();
  const presets = {
    linear: [0, 0, 1, 1],
    ease: [0.25, 0.1, 0.25, 1],
    "ease-in": [0.42, 0, 1, 1],
    "ease-out": [0, 0, 0.58, 1],
    "ease-in-out": [0.42, 0, 0.58, 1],
  };
  if (presets[text]) return { preset: text, points: presets[text] };
  const match = text.match(/^cubic-bezier\(\s*([+-]?[\d.]+)\s*,\s*([+-]?[\d.]+)\s*,\s*([+-]?[\d.]+)\s*,\s*([+-]?[\d.]+)\s*\)$/i);
  if (!match) return { preset: null, points: [0.25, 0.1, 0.25, 1], invalid: true };
  const points = match.slice(1).map(Number);
  if (points.some(Number.isNaN) || points[0] < 0 || points[0] > 1 || points[2] < 0 || points[2] > 1) return { preset: null, points, invalid: true };
  return { preset: "custom", points };
}

export function easingToCss(points, preset = null) {
  if (preset && preset !== "custom") return preset;
  return `cubic-bezier(${points.map((value) => Math.round(value * 1000) / 1000).join(", ")})`;
}
