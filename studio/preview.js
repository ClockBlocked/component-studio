import { sanitizeMarkup } from "../shared/sanitize.js";
import { buildPreviewCss } from "./css.js";
import { COMPONENT_CLASS } from "../shared/constants.js";

const PROPS_ALLOWED = /^(data-cs-|aria-)/i;

function findElementByPath(root, path = []) {
  let current = root;
  for (const index of path) {
    const children = Array.from(current?.children ?? []);
    current = children[index] ?? null;
    if (!current) return null;
  }
  return current;
}

export function selectedPathToElement(html, path = []) {
  const container = document.createElement("template");
  container.innerHTML = html;
  const root = container.content.firstElementChild;
  if (!root) return null;
  return findElementByPath(root, path);
}

/** Build preview CSS and HTML. The preview never loads external resources. */
export async function buildPreviewDocument(project, options = {}) {
  const baseUrl = project.liveBinding?.pageUrl ?? "";
  const includeOverrides = options.includeOverrides !== false;
  const state = includeOverrides ? options.state : null;
  const previewCss = await buildPreviewCss(project, { state });
  const overrides = project.component.overridesCss ?? "";
  const cleanOverrides = overrides.trim();
  // buildPreviewCss always appends overrides; strip them for the original view by rebuilding a copy.
  let css = previewCss.css;
  if (!includeOverrides && cleanOverrides) {
    const originalProject = { ...project, component: { ...project.component, overridesCss: "" } };
    const original = await buildPreviewCss(originalProject, { state: null });
    css = original.css;
  }

  const sanitized = sanitizeMarkup(project.component.html ?? "", {
    baseUrl,
    stripRemote: true,
    forCapture: false,
    redactText: false,
    doc: document,
  });
  const template = document.createElement("template");
  template.innerHTML = sanitized.html;
  const rootElement = template.content.firstElementChild;
  const warnings = [];
  if (!rootElement) warnings.push("The component HTML is empty. Add markup in the editor or import a project.");
  if (sanitized.report?.strippedAttributes?.length) {
    warnings.push(`${sanitized.report.strippedAttributes.length} unsafe or external attribute(s) were removed from the preview.`);
  }
  if (rootElement) {
    if (includeOverrides && options.state && options.state !== "default") {
      rootElement.setAttribute("data-cs-sim", options.state);
    }
    if (options.selectedPath && rootElement) {
      const target = findElementByPath(rootElement, options.selectedPath);
      if (target) target.classList.add("cs-ws-selected");
    }
  }
  const html = rootElement ? template.innerHTML : "";

  const resolvedRoot = project.resolved?.nodes?.[0]?.computed ?? {};
  const inheritedFallback = [
    "font-family",
    "font-size",
    "font-weight",
    "font-style",
    "line-height",
    "letter-spacing",
    "text-align",
    "text-transform",
    "white-space",
    "color",
  ]
    .filter((prop) => resolvedRoot[prop] && !/rgba\(0,\s*0,\s*0,\s*0\)|canvastext|canvas\b/.test(resolvedRoot[prop]))
    .map((prop) => `  ${prop}: ${resolvedRoot[prop]};`)
    .join("\n");
  const fallbackCss = inheritedFallback ? `.${COMPONENT_CLASS} > :first-child {\n${inheritedFallback}\n}` : "";

  const theme = options.theme || "light";
  const widthStyle = options.containerWidth
    ? `.${COMPONENT_CLASS}{width:${Math.max(120, Number(options.containerWidth))}px;max-width:100%;margin-inline:auto;box-sizing:border-box}`
    : "";
  const extra = [widthStyle, options.extraCss || ""].filter(Boolean).join("\n");
  const selectionCss = includeOverrides && options.selectedPath ? `.cs-ws-selected{outline:2px solid #7c5cff !important;outline-offset:2px !important}` : "";

  const csp =
    "default-src 'none'; img-src data: blob:; style-src 'unsafe-inline'; font-src data:; media-src 'none'; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-src 'none'; object-src 'none'";
  const bodyStyle = "body { margin: 0; padding: 0; background: transparent; }";
  const wrapperAttrs = [`class="${COMPONENT_CLASS}"`, `data-theme="${theme === "dark" ? "dark" : "light"}"`].join(" ");
  const doc = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<style>${bodyStyle}\n${fallbackCss}\n${css}\n${selectionCss}\n${extra}</style>
</head>
<body>
<div ${wrapperAttrs}>
${html || '<div style="padding:16px;font:13px system-ui;color:#5b6070">Empty component</div>'}
</div>
</body>
</html>`;
  return { srcdoc: doc, css, html, warnings, previewCss, removed: previewCss.removed ?? [] };
}

export function createPreviewFrame(srcdoc, options = {}) {
  const iframe = document.createElement("iframe");
  iframe.className = options.className || "cs-preview-frame";
  iframe.title = options.title || "Isolated component preview";
  iframe.setAttribute("sandbox", options.allowScripts ? "allow-scripts" : "");
  iframe.setAttribute("referrerpolicy", "no-referrer");
  iframe.setAttribute("loading", "eager");
  iframe.srcdoc = srcdoc;
  return iframe;
}

const RUNTIME_PRELUDE = `
(function () {
  var NONCE = __NONCE__;
  function text(value) {
    if (typeof value === "string") return value;
    if (value instanceof Error) return value.name + ": " + value.message;
    try { return JSON.stringify(value); } catch (error) { return String(value); }
  }
  function send(level, args) {
    var body = Array.prototype.slice.call(args).map(text).join(" ").slice(0, 2000);
    try { parent.postMessage({ channel: "cs-preview-runtime", nonce: NONCE, type: "console", level: level, text: body }, "*"); } catch (error) {}
  }
  ["log", "info", "warn", "error"].forEach(function (level) {
    var original = console[level] ? console[level].bind(console) : function () {};
    console[level] = function () { original.apply(console, arguments); send(level, arguments); };
  });
  window.addEventListener("error", function (event) {
    send("error", [String(event.message || "Script error") + (event.lineno ? " (line " + event.lineno + ", column " + (event.colno || 0) + ")" : "")]);
  });
  window.addEventListener("unhandledrejection", function (event) {
    send("error", ["Unhandled rejection: " + text(event.reason)]);
  });
  send("info", ["Runtime started in a disposable sandbox."]);
})();
`;

/**
 * Build a disposable runtime document with a restrictive CSP and no
 * allow-same-origin. Used only after an explicit Run action.
 */
export async function buildRuntimeDocument(project, options = {}) {
  const base = await buildPreviewDocument(project, { ...options, extraCss: options.extraCss || "" });
  const nonce = options.nonce || Math.random().toString(36).slice(2) + Date.now().toString(36);
  const csp =
    "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src 'none'; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-src 'none'; object-src 'none'";
  const safeJs = String(project.component.js ?? "").replace(/<\/script/gi, "<\\/script");
  const prelude = RUNTIME_PRELUDE.replace("__NONCE__", JSON.stringify(nonce));
  const preludeTag = `<script data-cs-runtime="prelude">${prelude.replace(/<\/script/gi, "<\\/script")}</script>`;
  const userTag = safeJs.trim() ? `<script data-cs-runtime="user">${safeJs}</script>` : "";
  let doc = base.srcdoc.replace(/<meta http-equiv="Content-Security-Policy" content="[^"]*">/, `<meta http-equiv="Content-Security-Policy" content="${csp}">`);
  doc = doc.replace("</body>", `${preludeTag}\n${userTag}\n</body>`);
  return { srcdoc: doc, nonce, warnings: base.warnings };
}

export function isRuntimeMessage(event, iframe, nonce) {
  return Boolean(
    event.data &&
    event.data.channel === "cs-preview-runtime" &&
    event.data.type === "console" &&
    event.source === iframe?.contentWindow &&
    event.data.nonce === nonce,
  );
}

/* ----------------------------- Thumbnail rendering ----------------------------- */

export function buildThumbnailDocument(project) {
  const baseUrl = project.liveBinding?.pageUrl ?? "";
  const sanitized = sanitizeMarkup(project.component.html ?? "", { baseUrl, stripRemote: true, forCapture: false, redactText: false, doc: document });
  // Thumbnails render unmodified base CSS plus inline variables; full scoping runs asynchronously in the main preview.
  const variables = (project.variables ?? [])
    .map((variable) => `--${String(variable.name).replace(/^--/, "")}:${String(variable.value ?? "initial").replace(/[;{}<>]/g, "")}`)
    .join(";");
  const safeInline = sanitized.html.replace(/<script[\s\S]*?<\/script>/gi, "");
  const csp = "default-src 'none'; img-src data: blob:; style-src 'unsafe-inline'; font-src data:;";
  // Escape any closing style tag inside authored CSS to keep the thumbnail document inert.
  const cssText = String(project.component.css ?? "")
    .replace(/<\/style/gi, "<\\/style")
    .slice(0, 30000);
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><style>html,body{margin:0;padding:0;background:#fff}.cs-thumb{--cs-vars:${variables};display:block}${cssText}</style></head><body><div class="cs-thumb">${safeInline}</div></body></html>`;
}

export function createThumbnailFrame(project) {
  const iframe = document.createElement("iframe");
  iframe.className = "cs-thumb-frame";
  iframe.title = `Preview of ${project.name}`;
  iframe.setAttribute("sandbox", "");
  iframe.setAttribute("loading", "lazy");
  iframe.setAttribute("tabindex", "-1");
  iframe.setAttribute("aria-hidden", "true");
  iframe.setAttribute("referrerpolicy", "no-referrer");
  iframe.srcdoc = buildThumbnailDocument(project);
  return iframe;
}

export { PROPS_ALLOWED };
