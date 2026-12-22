import postcss from "postcss";
import valueParser from "postcss-value-parser";
import { COMPONENT_CLASS } from "./constants.js";
import { sanitizeMarkup, collectComponentResources } from "./sanitize.js";
import { sanitizeCssText } from "./css-text.js";
import { buildExportVariablesCss, parseVariableReferences } from "./variables.js";
import { exportScopeFor, slugify, projectToFile } from "./project.js";
import { parseHtml, serializeChildren, escapeHtml, stripStudioAttributes } from "./markup.js";
import { escapeIdent } from "./selector.js";

export class ExportError extends Error {
  constructor(message) {
    super(message);
    this.name = "ExportError";
  }
}

function commentSafe(value) {
  return String(value ?? "")
    .replace(/\*\//g, "* /")
    .replace(/[\r\n]+/g, " ")
    .slice(0, 200);
}

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function sanitizeFileName(name) {
  const base =
    String(name || "asset")
      .split(/[\\/]/)
      .pop()
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, "-")
      .replace(/^[.-]+/, "")
      .slice(0, 70) || "asset";
  return base;
}

function decodeDataUrl(dataUrl) {
  const comma = dataUrl.indexOf(",");
  if (comma === -1 || !/;base64,/i.test(dataUrl.slice(0, comma + 8))) return null;
  const binary = atob(dataUrl.slice(comma + 1));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function prepareAssets(project) {
  const files = {};
  const prepared = [];
  const used = new Set();
  for (const asset of project.assets ?? []) {
    if (!asset?.dataUrl?.startsWith("data:")) continue;
    let fileName = sanitizeFileName(asset.name);
    if (!/\.[a-z0-9]{2,5}$/i.test(fileName)) {
      const mime = asset.dataUrl.match(/^data:image\/([a-z0-9.+-]+)/i)?.[1] ?? "png";
      fileName += `.${mime === "jpeg" ? "jpg" : mime.replace("svg+xml", "svg")}`;
    }
    let candidate = fileName;
    let index = 2;
    while (used.has(candidate.toLowerCase())) {
      const dot = fileName.lastIndexOf(".");
      candidate = `${fileName.slice(0, dot)}-${index}${fileName.slice(dot)}`;
      index += 1;
    }
    used.add(candidate.toLowerCase());
    const bytes = decodeDataUrl(asset.dataUrl);
    if (!bytes) continue;
    files[`assets/${candidate}`] = bytes;
    prepared.push({ ...asset, filename: candidate, exportUrl: `assets/${candidate}` });
  }
  return { files, prepared };
}

/** Namespace IDs and update labels, ARIA references, fragment links, SVG references, and inline CSS. */
export function namespaceIds(html, css, scope, doc = globalThis.document) {
  const container = parseHtml(html, doc);
  const map = new Map();
  const used = new Set();
  let index = 0;
  for (const element of container.querySelectorAll("[id]")) {
    const oldId = element.id;
    if (!oldId) continue;
    let nextId = `${scope}-${oldId.replace(/[^a-zA-Z0-9_-]+/g, "-").replace(/^-+|-+$/g, "") || "id"}`;
    if (used.has(nextId)) {
      index += 1;
      nextId = `${nextId}-${index}`;
    }
    used.add(nextId);
    element.id = nextId;
    if (!map.has(oldId)) map.set(oldId, nextId);
  }
  const tokenAttrs = [
    "for",
    "htmlFor",
    "aria-labelledby",
    "aria-describedby",
    "aria-controls",
    "aria-owns",
    "aria-activedescendant",
    "aria-flowto",
    "aria-details",
    "aria-errormessage",
    "headers",
    "list",
    "form",
    "popovertarget",
    "commandfor",
  ];
  for (const element of container.querySelectorAll("*")) {
    for (const attr of Array.from(element.attributes)) {
      const lower = attr.name.toLowerCase();
      if (tokenAttrs.includes(attr.name) || tokenAttrs.includes(lower)) {
        const rewritten = attr.value
          .split(/\s+/)
          .map((token) => map.get(token) ?? token)
          .join(" ");
        if (rewritten !== attr.value) element.setAttribute(attr.name, rewritten);
      } else if ((lower === "href" || lower === "xlink:href") && attr.value.startsWith("#")) {
        const target = attr.value.slice(1);
        if (map.has(target)) element.setAttribute(attr.name, `#${map.get(target)}`);
      } else if (lower === "style" && attr.value.includes("url(")) {
        let value = attr.value;
        for (const [oldId, newId] of map) value = value.replace(new RegExp(`url\\(\\s*(['"]?)#${escapeRegex(oldId)}\\1\\s*\\)`, "g"), `url("#${newId}")`);
        element.setAttribute("style", value);
      }
    }
  }
  let outputCss = css;
  for (const [oldId, newId] of map) {
    const patterns = [
      new RegExp(`url\\(\\s*(['"]?)#${escapeRegex(oldId)}\\1\\s*\\)`, "g"),
      new RegExp(`#${escapeRegex(oldId)}(?![\\w-])`, "g"),
      new RegExp(`#${escapeRegex(escapeIdent(oldId))}(?![\\w-])`, "g"),
    ];
    for (const pattern of patterns)
      outputCss = outputCss.replace(pattern, (match) => (match.startsWith("url(") ? match.replace(`#${oldId}`, `#${newId}`) : `#${newId}`));
  }
  return { html: serializeChildren(container), css: outputCss, idMap: map };
}

function namespaceKeyframes(css, scope) {
  let root;
  try {
    root = postcss.parse(css, { from: undefined });
  } catch (error) {
    throw new ExportError(`CSS could not be parsed: ${error.reason || error.message}${error.line ? ` (line ${error.line})` : ""}`);
  }
  const names = [];
  root.walkAtRules((atRule) => {
    if (/keyframes$/i.test(atRule.name)) names.push(atRule.params.trim());
  });
  if (names.length === 0) return { css: root.toString(), renamed: [] };
  const map = new Map();
  const used = new Set();
  for (const name of names) {
    if (map.has(name)) continue;
    let base = `${scope}-${name.replace(/^['"]|['"]$/g, "").replace(/[^a-zA-Z0-9_-]+/g, "-")}`;
    let candidate = base;
    let counter = 2;
    while (used.has(candidate)) {
      candidate = `${base}-${counter}`;
      counter += 1;
    }
    used.add(candidate);
    map.set(name, candidate);
  }
  root.walkAtRules((atRule) => {
    if (/keyframes$/i.test(atRule.name)) {
      const renamed = map.get(atRule.params.trim());
      if (renamed) atRule.params = renamed;
    }
  });
  root.walkDecls((decl) => {
    if (decl.prop === "animation-name" || decl.prop === "animation") {
      const parsed = valueParser(decl.value);
      parsed.walk((node) => {
        if (node.type !== "word") return;
        if (decl.prop === "animation-name") {
          const renamed = map.get(node.value);
          if (renamed) node.value = renamed;
        } else {
          const renamed = map.get(node.value);
          if (renamed) node.value = renamed;
        }
      });
      decl.value = parsed.toString();
    }
  });
  return { css: root.toString(), renamed: Array.from(map, ([from, to]) => ({ from, to })) };
}

function scopeSelector(sel, scope) {
  const trimmed = sel.trim();
  const token = `.${COMPONENT_CLASS}`;
  if (trimmed.includes(token)) return trimmed.replace(/\.cs-component\b/g, `.${scope}`);
  const scoped = `.${scope}`;
  if (trimmed === "*") return `${scoped}, ${scoped} *`;
  if (/^::(?:before|after|backdrop|placeholder|marker|selection)$/.test(trimmed)) return `${scoped}${trimmed}, ${scoped} ${trimmed}`;
  if (trimmed.startsWith("*::")) return `${scoped}${trimmed.slice(1)}, ${scoped} *${trimmed.slice(1)}`;
  let result = trimmed.replace(/^(?::root|:host|html\s*>\s*body|html\s+body|html|body)(?![\w-])/, scoped);
  if (result.startsWith(scoped)) return result;
  return `${scoped} ${trimmed}`;
}

/** Scope CSS under .scope and flatten @layer blocks. @keyframes steps are left intact. */
export async function scopeComponentCss(css, scope, options = {}) {
  let root;
  try {
    root = postcss.parse(css, { from: undefined });
  } catch (error) {
    throw new ExportError(`CSS could not be parsed: ${error.reason || error.message}${error.line ? ` (line ${error.line})` : ""}`);
  }
  root.walkAtRules((atRule) => {
    if (["import", "charset", "namespace"].includes(atRule.name.toLowerCase())) atRule.remove();
  });
  const flatten = (container) => {
    if (!container.nodes) return;
    for (const node of [...container.nodes]) {
      if (node.type === "atrule" && node.name.toLowerCase() === "layer") {
        if (node.nodes?.length) {
          flatten(node);
          node.replaceWith(...node.nodes);
        } else node.remove();
      } else if (node.nodes) flatten(node);
    }
  };
  flatten(root);
  const rules = [];
  root.walkRules((rule) => {
    const parent = rule.parent;
    if (parent?.type === "atrule" && /keyframes$/i.test(parent.name)) return;
    const selectors = rule.selectors.map((selector) => scopeSelector(selector, scope));
    rule.selectors = selectors;
    rules.push(rule);
  });
  return root.toString();
}

function replaceRootSelector(css, selector) {
  return css.replace(/\.cs-component\s*>\s*:first-child/g, () => selector).replace(/\.cs-component\b/g, () => selector);
}

export function buildCssPatch(project, options = {}) {
  const selector = String(options.selector ?? project.liveBinding?.sourceSelector ?? "").trim();
  if (!selector) throw new ExportError("Enter the selector for the component on the destination page.");
  if (selector.length > 900 || /[{};<]/.test(selector) || /@import/i.test(selector))
    throw new ExportError("The selector contains characters that are not allowed.");
  const scope = exportScopeFor(project);
  const assets = project.assets ?? [];
  const baseUrl = project.liveBinding?.pageUrl ?? "";
  const variablesCss = buildExportVariablesCss(project.variables ?? [], { includeRoot: Boolean(options.includeRootVariables) });
  const raw = [variablesCss, project.component.overridesCss].filter(Boolean).join("\n\n");
  const sanitized = sanitizeCssText(replaceRootSelector(raw, selector), { assets, baseUrl, stripRemote: true }).css;
  const namespaced = namespaceKeyframes(sanitized, scope);
  const header = `/* Component Studio patch for ${commentSafe(project.component.name)}.\n   Scope: ${commentSafe(selector)}\n   It contains only Studio-owned overrides and component variables. */\n`;
  const warnings = [];
  if (!raw.trim()) warnings.push("This project has no Studio-owned overrides or variables yet.");
  if (project.liveBinding?.fragile) warnings.push("The source selector is positional and may match other elements now. Review it before use.");
  if (!project.liveBinding?.sourceSelector) warnings.push("No live selection was bound to this project. Confirm the selector matches the intended component.");
  const rootVars = (project.variables ?? []).filter((variable) => variable.scope === "root");
  if (rootVars.length && !options.includeRootVariables)
    warnings.push("Root-scoped variables were omitted. Enable root variable export if the destination page should receive them.");
  if (sanitized.includes("data:,")) warnings.push("External resource URLs were removed from the patch. Local asset replacements were embedded.");
  const content = raw.trim() ? `${header}${namespaced.css.trim()}\n` : `${header}/* No Studio-owned changes. */\n`;
  return {
    files: { "component.patch.css": content },
    fileList: [{ path: "component.patch.css", bytes: new TextEncoder().encode(content).length, kind: "text" }],
    warnings,
    report: {
      selector,
      fragile: Boolean(project.liveBinding?.fragile),
      rootVariablesIncluded: Boolean(options.includeRootVariables),
      keyframes: namespaced.renamed,
    },
  };
}

function listFiles(files) {
  return Object.entries(files)
    .map(([path, content]) => ({
      path,
      bytes: typeof content === "string" ? new TextEncoder().encode(content).length : (content.byteLength ?? content.length),
      kind: path.endsWith(".html") ? "html" : path.endsWith(".css") ? "css" : path.endsWith(".js") ? "js" : path.endsWith(".md") ? "markdown" : "asset",
    }))
    .sort((a, b) => a.path.localeCompare(b.path));
}

function markdownList(items) {
  return items.length ? items.map((item) => `- ${item}`).join("\n") : "- None";
}

/**
 * Build a standalone HTML/CSS/JS component plus a runnable demo document.
 * Nothing from the extension or Studio is included.
 */
export async function buildStandaloneExport(project, options = {}) {
  const scope = exportScopeFor(project);
  const componentSlug = slugify(project.component.name || project.name, "component");
  const baseUrl = project.liveBinding?.pageUrl ?? "";
  const { files: assetFiles, prepared } = prepareAssets(project);
  const exportAssetMap = prepared.map((asset) => ({ ...asset, dataUrl: asset.exportUrl }));
  const rawHtml = stripStudioAttributes(project.component.html ?? "");
  const includeJs = options.includeJs === true && Boolean(project.component.js?.trim());
  const variablesCss = buildExportVariablesCss(project.variables ?? [], { includeRoot: false });
  const rawCssForResources = [project.component.css, project.component.overridesCss, variablesCss].filter(Boolean).join("\n\n");
  const resources = collectComponentResources(rawHtml, rawCssForResources, baseUrl, prepared);
  const missingAssets = resources
    .filter((entry) => !["local-replacement", "embedded"].includes(entry.status))
    .map((entry) => ({ ...entry, resolved: entry.kind === "url" ? entry.resolved.split("?")[0].slice(0, 180) : undefined }));

  const sanitized = sanitizeMarkup(rawHtml, {
    assets: exportAssetMap,
    baseUrl,
    stripRemote: true,
    forCapture: false,
    redactText: false,
    doc: globalThis.document,
  });
  if (sanitized.html.includes('src="data:,') || sanitized.html.includes('href="data:,')) {
    // Local replacements are rewritten below; empty data URLs indicate a stripped reference.
  }
  const ids = namespaceIds(sanitized.html, rawCssForResources, scope);

  let cssInput = ids.css;
  const cssClean = sanitizeCssText(cssInput, { assets: exportAssetMap, baseUrl, stripRemote: true });
  const keyed = namespaceKeyframes(cssClean.css, scope);
  const scoped = await scopeComponentCss(keyed.css, scope);
  if (options.includeRootVariables === true && (project.variables ?? []).some((variable) => variable.scope === "root")) {
    throw new ExportError(
      "Standalone components cannot emit :root variables. Use the CSS patch export with root variables enabled, or change the variable scope.",
    );
  }
  const header = `/* Component Studio export: ${commentSafe(project.component.name)}.\n   Every selector is scoped under .${scope}. No framework is required.\n   Source application behavior is not included. See INTEGRATION.md. */\n`;
  const css = `${header}${scoped.trim()}\n`;

  const fragment = `<div class="cs-component ${scope}">\n${ids.html}\n</div>`;
  const files = { ...assetFiles };
  files["component.css"] = css;
  files["component.html"] = `${fragment}\n`;
  if (includeJs) {
    files["component.js"] =
      `/* JavaScript authored in Studio for ${commentSafe(project.component.name)}. Review it before use. */\n${project.component.js.trim()}\n`;
  }

  const unresolved = Array.isArray(project.conversion?.report?.unresolved) ? project.conversion.report.unresolved : [];
  const behaviorLines = [
    "Event handlers, application scripts, framework state, and network calls from the source page were not captured or exported.",
    includeJs ? "component.js contains only JavaScript written in Studio and selected for this export." : "No JavaScript was included in this export.",
  ];
  for (const item of unresolved) behaviorLines.push(typeof item === "string" ? item : item.message || item.title || JSON.stringify(item));
  for (const asset of missingAssets) behaviorLines.push(`Missing resource: ${asset.url} (${asset.kind}). Replace it with a local asset if needed.`);

  const integration = `# ${project.component.name} — integration

## Files

${markdownList(
  Object.keys({ ...files, "index.html": "", "INTEGRATION.md": "" })
    .sort()
    .map((path) => `\`${path}\``),
)}

## Use the component

1. Copy \`component.html\` and \`component.css\` beside each other in your project.
2. Keep the outer wrapper. Its class \`${scope}\` scopes every CSS rule to this component.
3. Include \`component.js\` only if it is present and you have reviewed it.
4. Copy \`assets/\` unchanged when present. Paths in the CSS and markup are relative to the HTML document.

\`index.html\` is a runnable demonstration document with no Studio or framework dependency.

## Scope and dependencies

- Scope class: \`.${scope}\`
- Root-scoped variables: omitted from the standalone export so the host page is not changed.
- Keyframes renamed: ${keyed.renamed.length ? keyed.renamed.map((entry) => `\`${entry.from}\` → \`${entry.to}\``).join(", ") : "none"}
- Missing or external resources: ${missingAssets.length}
- Fonts are not embedded unless they were supplied as local assets. Load licensed fonts separately.

## Behavior that depended on the original application

${markdownList(behaviorLines)}

Scripts, inline event handlers, iframes, embeds, private form values, and source-site JavaScript were excluded from the captured snapshot. Visual appearance does not imply that interactive behavior was converted.
`;
  files["INTEGRATION.md"] = integration;
  if (project.conversion?.reportText) files["conversion-report.md"] = project.conversion.reportText;
  const jsTag = includeJs ? '\n  <script src="component.js" defer></script>' : "";
  files["index.html"] = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(project.component.name)}</title>
  <link rel="stylesheet" href="component.css">${jsTag}
</head>
<body>
${fragment}
</body>
</html>
`;

  const warnings = [];
  if (missingAssets.length)
    warnings.push(`${missingAssets.length} external or relative resource(s) are not embedded. They are disabled in the preview and listed in INTEGRATION.md.`);
  if ((project.variables ?? []).some((variable) => variable.scope === "root"))
    warnings.push("Root-scoped variables are omitted from the standalone export. Use the CSS patch export if the host page should receive them.");
  if (project.component.js?.trim() && !includeJs) warnings.push("JavaScript exists in the project but was not selected for export.");
  if (!ids.html.trim()) warnings.push("The component HTML is empty.");
  if (unresolved.length) warnings.push(`${unresolved.length} unresolved conversion item(s) are recorded in the conversion report.`);
  if (keyed.renamed.length) warnings.push(`Keyframes were renamed to avoid collisions: ${keyed.renamed.map((entry) => entry.to).join(", ")}.`);
  if (cssClean.removed.length) warnings.push(`${cssClean.removed.length} CSS resource or import reference(s) were removed or disabled.`);

  return {
    kind: "standalone",
    scope,
    componentSlug,
    files,
    fileList: listFiles(files),
    missingAssets,
    warnings,
    behaviorNotes: behaviorLines,
    keyframes: keyed.renamed,
    idMap: Object.fromEntries(ids.idMap),
    unrelatedMetadataOmitted: true,
  };
}

export function buildProjectExport(project) {
  const json = projectToFile(project);
  const filename = `${slugify(project.name, "component")}.component-studio.json`;
  return { filename, json, fileList: [{ path: filename, bytes: new TextEncoder().encode(json).length, kind: "project" }], warnings: [] };
}

/** Validate a selector for the patch review field. */
export function validatePatchSelector(selector) {
  const value = String(selector ?? "").trim();
  if (!value) return { ok: false, error: "Enter the selector for the component on the destination page." };
  if (value.length > 900) return { ok: false, error: "The selector is longer than 900 characters." };
  if (/[{};<]|@import/i.test(value)) return { ok: false, error: "The selector contains characters that are not allowed." };
  return { ok: true, value };
}

export { prepareAssets, listFiles, namespaceKeyframes, replaceRootSelector };
