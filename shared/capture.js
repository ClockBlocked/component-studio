import { SCHEMA_VERSION, MAX_CSS_BYTES } from "./constants.js";
import { collectStyleSheets, walkCssRules, splitSelectorList, selectorSpecificity } from "./inspect.js";
import { sanitizeMarkup, collectComponentResources, collectMarkupResources } from "./sanitize.js";
import { sanitizeCssText, findCssResources } from "./css-text.js";
import { serializeChildren, parseHtml } from "./markup.js";
import { selectorInfo } from "./selector.js";
import { buildPreviewVariablesCss } from "./variables.js";

const DYNAMIC_PSEUDO =
  /:(?:hover|focus-visible|focus-within|focus|active|visited|disabled|checked|indeterminate|target|open|placeholder-shown|invalid|valid|enabled|first-child|last-child|only-child|first-of-type|last-of-type|nth-child|nth-of-type|nth-last-child|nth-last-of-type|not|is|where|has)\b(?:\([^)]*\))?/g;
const PSEUDO_ELEMENT = /::?(?:before|after|marker|placeholder|first-line|first-letter|selection|file-selector-button|backdrop)\b/g;

const RESOLVE_PROPS = [
  "display",
  "position",
  "box-sizing",
  "width",
  "height",
  "min-width",
  "min-height",
  "max-width",
  "max-height",
  "aspect-ratio",
  "overflow-x",
  "overflow-y",
  "margin-top",
  "margin-right",
  "margin-bottom",
  "margin-left",
  "padding-top",
  "padding-right",
  "padding-bottom",
  "padding-left",
  "row-gap",
  "column-gap",
  "top",
  "right",
  "bottom",
  "left",
  "z-index",
  "flex-direction",
  "flex-wrap",
  "justify-content",
  "align-items",
  "align-content",
  "align-self",
  "order",
  "flex-grow",
  "flex-shrink",
  "flex-basis",
  "grid-template-columns",
  "grid-template-rows",
  "grid-auto-flow",
  "grid-auto-rows",
  "grid-auto-columns",
  "grid-column-start",
  "grid-column-end",
  "grid-row-start",
  "grid-row-end",
  "justify-items",
  "justify-self",
  "font-family",
  "font-size",
  "font-weight",
  "font-style",
  "line-height",
  "letter-spacing",
  "word-spacing",
  "text-align",
  "text-decoration-line",
  "text-decoration-color",
  "text-transform",
  "white-space",
  "overflow-wrap",
  "word-break",
  "text-overflow",
  "color",
  "background-color",
  "background-image",
  "background-size",
  "background-position",
  "background-repeat",
  "opacity",
  "border-top-width",
  "border-right-width",
  "border-bottom-width",
  "border-left-width",
  "border-top-style",
  "border-right-style",
  "border-bottom-style",
  "border-left-style",
  "border-top-color",
  "border-right-color",
  "border-bottom-color",
  "border-left-color",
  "border-top-left-radius",
  "border-top-right-radius",
  "border-bottom-right-radius",
  "border-bottom-left-radius",
  "outline-width",
  "outline-style",
  "outline-color",
  "outline-offset",
  "box-shadow",
  "text-shadow",
  "filter",
  "backdrop-filter",
  "mix-blend-mode",
  "transform",
  "transform-origin",
  "translate",
  "rotate",
  "scale",
  "visibility",
  "object-fit",
  "object-position",
];

function decodeCssIdentifier(raw) {
  return String(raw)
    .replace(/\\([0-9a-fA-F]{1,6})\s?/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/\\(.)/g, "$1");
}

function selectorClasses(selector) {
  const names = new Set();
  const regex = /\.((?:\\(?:[0-9a-fA-F]{1,6}\s?|[^\s])|[A-Za-z0-9_-])+)/g;
  for (const match of selector.matchAll(regex)) names.add(decodeCssIdentifier(match[1]));
  return names;
}

function safeMatches(element, selector) {
  try {
    return element.matches(selector);
  } catch {
    return false;
  }
}

function stripForMatch(selector) {
  return selector.replace(PSEUDO_ELEMENT, "").replace(DYNAMIC_PSEUDO, "").trim();
}

function isRelevantSelector(selector, nodes, classSet, tags) {
  const lower = selector.toLowerCase();
  if (/:root\b|:host\b/.test(lower)) return true;
  if (/(^|[\s>+~])(html|body)(?=$|[\s>+~.:#[])/.test(lower)) return true;
  const cleaned = stripForMatch(selector);
  if (!cleaned) return false;
  if (/^\*/.test(cleaned) || /^::?(before|after|backdrop)\b/.test(selector.trim())) return true;
  for (const node of nodes) {
    if (safeMatches(node, cleaned)) return true;
  }
  for (const name of selectorClasses(selector)) {
    if (classSet.has(name)) return true;
  }
  // A tag-only rule can still match the last compound after stripping state pseudo-classes.
  const lastCompound =
    cleaned
      .split(/[\s>+~]+/)
      .filter(Boolean)
      .pop() ?? "";
  const tagMatch = lastCompound.match(/^([a-zA-Z][\w-]*)/);
  if (tagMatch && tags.has(tagMatch[1].toLowerCase()) && safeMatches(nodes[0], cleaned)) return true;
  return false;
}

function filterSelectorList(selectorText, nodes, classSet, tags) {
  const selectors = splitSelectorList(selectorText).filter((selector) => isRelevantSelector(selector, nodes, classSet, tags));
  return selectors;
}

function declarationText(declaration) {
  return `${declaration.property}: ${declaration.value}${declaration.important ? " !important" : ""};`;
}

function wrapRule(selectorText, declarations, entry) {
  let text = `${selectorText} { ${declarations.map(declarationText).join(" ")} }`;
  for (let i = entry.conditions.length - 1; i >= 0; i -= 1) text = `${entry.conditions[i]} { ${text} }`;
  if (entry.layer) text = `@layer ${entry.layer} { ${text} }`;
  return text;
}

/**
 * Collect accessible CSS rules relevant to the selected subtree.
 * Unreadable stylesheets and truncation are reported; nothing is invented.
 */
export function collectRelevantCss(target, options = {}) {
  const maxRules = options.maxRules ?? 1800;
  const maxBytes = options.maxBytes ?? MAX_CSS_BYTES;
  const nodes = [target, ...Array.from(target.querySelectorAll("*"))].slice(0, options.maxNodes ?? 4000);
  const classSet = new Set();
  const tags = new Set();
  for (const node of nodes) {
    for (const name of node.classList ?? []) classSet.add(name);
    tags.add((node.localName || "").toLowerCase());
  }
  const { sheets, inaccessible } = collectStyleSheets(target);
  const candidates = [];
  const keyframes = new Map();
  const properties = new Map();
  const imports = [];
  let visited = 0;

  walkCssRules(sheets, target.ownerDocument.defaultView, (entry) => {
    visited += 1;
    if (entry.kind === "keyframes") {
      if (!keyframes.has(entry.name)) keyframes.set(entry.name, { cssText: entry.cssText, conditions: entry.conditions });
      return;
    }
    if (entry.kind === "property") {
      if (!properties.has(entry.name)) properties.set(entry.name, entry);
      return;
    }
    if (entry.kind === "import") {
      imports.push(entry.cssText);
      return;
    }
    const selectors = filterSelectorList(entry.selectors.join(", "), nodes, classSet, tags);
    if (selectors.length === 0) return;
    candidates.push({ ...entry, selectorText: selectors.join(", ") });
  });

  // Keep keyframes and @property rules only when referenced by collected declarations.
  const usedAnimations = new Set();
  const usedProperties = new Set();
  for (const entry of candidates) {
    for (const declaration of entry.declarations) {
      if (declaration.property === "animation-name") {
        declaration.value.split(",").forEach((name) => usedAnimations.add(name.trim()));
      } else if (declaration.property === "animation") {
        const first = declaration.value
          .split(/[,\s]+/)
          .find(
            (token) =>
              token &&
              !/^[\d.]+m?s$/.test(token) &&
              ![
                "infinite",
                "normal",
                "reverse",
                "alternate",
                "alternate-reverse",
                "none",
                "forwards",
                "backwards",
                "both",
                "running",
                "paused",
                "ease",
                "linear",
              ].includes(token),
          );
        if (first) usedAnimations.add(first);
      }
      for (const match of declaration.value.matchAll(/var\(\s*(--[a-zA-Z0-9_-]+)/g)) usedProperties.add(match[1]);
      if (declaration.property.startsWith("--")) usedProperties.add(declaration.property);
    }
  }

  const blocks = [];
  let bytes = 0;
  let included = 0;
  let truncated = false;
  for (const entry of candidates) {
    if (included >= maxRules) {
      truncated = true;
      break;
    }
    const block = wrapRule(entry.selectorText, entry.declarations, entry);
    if (bytes + block.length > maxBytes) {
      truncated = true;
      break;
    }
    blocks.push(block);
    bytes += block.length + 1;
    included += 1;
  }
  for (const entry of properties.values()) {
    if (usedProperties.has(entry.name) && bytes + entry.cssText.length < maxBytes) {
      blocks.push(entry.cssText);
      bytes += entry.cssText.length + 1;
    }
  }
  for (const [name, entry] of keyframes) {
    if (usedAnimations.has(name) && bytes + entry.cssText.length < maxBytes) {
      let block = entry.cssText;
      for (let i = entry.conditions.length - 1; i >= 0; i -= 1) block = `${entry.conditions[i]} { ${block} }`;
      blocks.push(block);
      bytes += block.length + 1;
    }
  }

  return {
    css: blocks.join("\n"),
    stats: {
      included,
      visited,
      candidateRules: candidates.length,
      bytes,
      truncated,
      accessibleSheets: sheets.length,
      inaccessible,
      imports,
    },
  };
}

function resolvedNodes(target, win, limit) {
  const nodes = [];
  let truncated = false;
  const all = [target, ...Array.from(target.querySelectorAll("*"))];
  for (const node of all) {
    if (nodes.length >= limit) {
      truncated = true;
      break;
    }
    const style = win.getComputedStyle(node);
    const computed = {};
    for (const prop of RESOLVE_PROPS) {
      const value = style.getPropertyValue(prop).trim();
      if (value) computed[prop] = value;
    }
    nodes.push({ id: `n-${nodes.length}`, tag: node.localName, classes: Array.from(node.classList ?? []), computed });
  }
  return { nodes, truncated };
}

function safeUrl(raw, baseUrl) {
  try {
    const url = new URL(raw, baseUrl);
    if (url.protocol === "data:") return raw.slice(0, 180);
    return `${url.origin}${url.pathname}`.slice(0, 240);
  } catch {
    return String(raw).split(/[?#]/)[0].slice(0, 240);
  }
}

function stableRevision(html, css) {
  let hash = 5381;
  const text = `${html}\n${css}`;
  for (let i = 0; i < text.length; i += 1) hash = ((hash << 5) + hash + text.charCodeAt(i)) >>> 0;
  return `cap-${hash.toString(36)}`;
}

/**
 * Build an inert, versioned snapshot of the selected element. No DOM references,
 * scripts, private form values, or extension identifiers leave the page.
 */
export function captureSnapshot(target, options = {}) {
  const doc = target.ownerDocument;
  const win = doc.defaultView;
  const limitNodes = options.maxSnapshotNodes ?? 4000;
  const redactText = options.redactText !== false;
  const sampleText = typeof options.sampleText === "string" ? options.sampleText.slice(0, 80) : "";
  const omitExternal = options.omitExternal !== false;
  const baseUrl = doc.location?.href ?? "";
  // Live session edits are Studio-owned inline overrides. Restore the captured
  // baseline inline style for the markup and carry the owned changes into a
  // scoped overrides stylesheet so the snapshot stays clean and reversible.
  const ownedOverrides = Array.isArray(options.ownedOverrides)
    ? options.ownedOverrides
        .filter((entry) => entry && typeof entry.property === "string" && /^(?:--[a-zA-Z0-9_-]+|[a-z-]+)$/.test(entry.property))
        .slice(0, 80)
    : [];
  let rawHtml;
  if (ownedOverrides.length) {
    const clone = target.cloneNode(true);
    for (const entry of ownedOverrides) {
      const baseline = entry.baseline || {};
      if (baseline.had) clone.style.setProperty(entry.property, String(baseline.value ?? ""), baseline.priority === "important" ? "important" : "");
      else clone.style.removeProperty(entry.property);
    }
    if (clone.getAttribute("style") !== null && !clone.getAttribute("style").trim()) clone.removeAttribute("style");
    rawHtml = clone.outerHTML;
  } else {
    rawHtml = target.outerHTML;
  }
  const ownedDeclarations = ownedOverrides
    .map(
      (entry) =>
        `${entry.property}: ${String(entry.value ?? "")
          .replace(/[;{}<>]/g, "")
          .trim()}${entry.priority === "important" ? " !important" : ""};`,
    )
    .join(" ");
  const overridesCss = ownedDeclarations ? `.cs-component > :first-child { ${ownedDeclarations} }` : "";

  const sanitized = sanitizeMarkup(rawHtml, {
    baseUrl,
    stripRemote: omitExternal,
    forCapture: true,
    redactText,
    sampleText,
    doc,
  });
  if (redactText && sanitized.report.redacted.length === 0) {
    // Redaction fallback for unusual markup: text was already absent or inside attributes.
  }

  const cssResult = collectRelevantCss(target, { maxRules: options.maxRules ?? 1800, maxBytes: options.maxCssBytes ?? MAX_CSS_BYTES, maxNodes: limitNodes });
  const cssSanitized = sanitizeCssText(cssResult.css, { baseUrl, stripRemote: omitExternal });
  const css = cssSanitized.css;
  const resolved = resolvedNodes(target, win, options.maxResolvedNodes ?? 220);
  const inspector = selectorInfo(target);
  const resourceMap = new Map();
  for (const entry of [...collectMarkupResources(rawHtml, baseUrl), ...findCssResources(cssResult.css, baseUrl)]) {
    const key = `${entry.resolved}|${entry.kind}`;
    if (!resourceMap.has(key)) resourceMap.set(key, { ...entry, status: "external-or-relative" });
  }
  for (const entry of sanitized.report.urls) {
    const key = `${entry.url}|url`;
    if (!resourceMap.has(key)) resourceMap.set(key, { url: entry.url, resolved: entry.url, kind: "url", status: entry.status });
    else resourceMap.get(key).status = entry.status;
  }
  for (const entry of cssSanitized.removed) {
    if (entry.kind === "url") {
      const key = `${entry.resolved}|url`;
      if (!resourceMap.has(key)) resourceMap.set(key, { url: entry.value, resolved: entry.resolved, kind: "url", status: omitExternal ? "omitted" : "linked" });
    }
  }
  const assets = Array.from(resourceMap.values())
    .slice(0, 100)
    .map((entry) => ({
      url: entry.url?.startsWith("data:")
        ? "inline-data"
        : String(entry.url ?? "")
            .split(/[?#]/)[0]
            .slice(0, 180),
      resolved: entry.resolved ? safeUrl(entry.resolved, baseUrl) : "",
      kind: entry.kind,
      status: entry.status,
    }));
  const variables = [];
  const selectedStyle = win.getComputedStyle(target);
  for (const match of new Set([...css.matchAll(/(--[a-zA-Z0-9_-]+)\s*:/g)].map((entry) => entry[1]))) {
    variables.push({ name: match, value: selectedStyle.getPropertyValue(match).trim(), scope: "component" });
  }
  const breakpoints = [];
  for (const match of css.matchAll(/@media([^{]+)\{/g)) {
    const condition = match[1].trim();
    if (!breakpoints.includes(condition)) breakpoints.push(condition);
  }
  const stateSelectors = [];
  for (const match of css.matchAll(/([^{}]+:(?:hover|focus|focus-visible|active|disabled|checked|focus-within)[^{}]*)\{/g)) {
    const selector = match[1].trim();
    if (!stateSelectors.includes(selector)) stateSelectors.push(selector);
  }
  const viewport = { width: win.innerWidth, height: win.innerHeight };
  const rect = target.getBoundingClientRect();
  const warnings = [];
  if (cssResult.stats.truncated)
    warnings.push(
      `CSS collection reached its limit (${cssResult.stats.included} of ${cssResult.stats.candidateRules} candidate rules). Select a smaller subtree or import the stylesheet for conversion.`,
    );
  if (cssResult.stats.inaccessible.length)
    warnings.push(`${cssResult.stats.inaccessible.length} stylesheet(s) could not be read. Their rules are not included.`);
  if (resolved.truncated) warnings.push("Resolved style fallback was limited to the first elements of the subtree.");
  if (assets.length) warnings.push(`${assets.length} resource reference(s) were not loaded. Replace them with local assets if the export needs them.`);
  if (cssResult.stats.imports.length) warnings.push("CSS @import rules were omitted. Their rules are not included.");

  const snapshot = {
    schemaVersion: SCHEMA_VERSION,
    kind: "component-snapshot",
    captureRevision: stableRevision(sanitized.html, css),
    capturedAt: new Date().toISOString(),
    source: {
      url: safeUrl(baseUrl, baseUrl),
      title: doc.title,
      selector: inspector.selector,
      fragileSelector: inspector.fragile,
      shadowBoundary: Boolean(inspector.shadowBoundary),
      frame: { frameId: 0, name: win.name || "" },
      viewport,
      container: { width: Math.round(rect.width * 100) / 100, height: Math.round(rect.height * 100) / 100 },
      devicePixelRatio: win.devicePixelRatio || 1,
      redactedText: redactText,
      externalResourcesOmitted: omitExternal,
    },
    root: { tag: target.localName, id: target.id || "", classes: Array.from(target.classList ?? []) },
    html: sanitized.html,
    css,
    overridesCss,
    variables,
    previewVariablesCss: buildPreviewVariablesCss([]),
    resolved: { nodes: resolved.nodes, truncated: resolved.truncated, properties: RESOLVE_PROPS },
    states: { observed: ["default"], selectors: stateSelectors.slice(0, 80) },
    breakpoints,
    assets,
    stats: {
      descendants: Math.max(0, target.querySelectorAll("*").length - 1),
      elements: target.querySelectorAll("*").length + 1,
      estimatedBytes: 0,
      cssRules: cssResult.stats.included,
      cssBytes: css.length,
      resolvedNodes: resolved.nodes.length,
      inaccessibleSheets: cssResult.stats.inaccessible.length,
    },
    redaction: {
      textNodes: sanitized.report.redacted.filter((entry) => entry === "text node").length,
      formValues: sanitized.report.redacted.filter((entry) => entry !== "text node").length,
      removedAttributes: sanitized.report.strippedAttributes.length,
    },
    warnings,
    policy: {
      scripts: "excluded",
      inlineHandlers: "excluded",
      formValues: "excluded or reset",
      remoteResources: "not loaded",
    },
  };
  snapshot.stats.estimatedBytes = new TextEncoder().encode(JSON.stringify(snapshot)).length;
  return snapshot;
}

/** Lightweight preview used before the user approves a transfer. */
export function previewCapture(target, options = {}) {
  const snapshot = captureSnapshot(target, options);
  return {
    snapshot,
    summary: {
      root: `${snapshot.root.tag}${snapshot.root.id ? `#${snapshot.root.id}` : ""}`,
      selector: snapshot.source.selector,
      textNodes: snapshot.redaction.textNodes,
      formValues: snapshot.redaction.formValues,
      descendants: snapshot.stats.descendants,
      elements: snapshot.stats.elements,
      cssRules: snapshot.stats.cssRules,
      estimatedBytes: snapshot.stats.estimatedBytes,
      assets: snapshot.assets.length,
      warnings: snapshot.warnings,
      previewHtml: snapshot.html.slice(0, 12000),
      previewCss: snapshot.css.slice(0, 8000),
    },
  };
}

/** Rebuild a clean HTML fragment from snapshot data (no live DOM references). */
export function snapshotToEditable(snapshot) {
  const container = parseHtml(snapshot.html);
  return { html: serializeChildren(container), css: snapshot.css };
}

export { RESOLVE_PROPS };
