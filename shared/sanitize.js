import DOMPurify from "dompurify";
import { isAllowedDataUrl, resolveResourceUrl, sanitizeCssText, findCssResources } from "./css-text.js";
import { serializeChildren, parseHtml } from "./markup.js";

const FORBID_TAGS = [
  "script",
  "style",
  "iframe",
  "frame",
  "frameset",
  "object",
  "embed",
  "applet",
  "base",
  "link",
  "meta",
  "noscript",
  "template",
  "audio",
  "video",
  "source",
  "track",
  "portal",
  "math",
];
const FORBID_ATTR = ["srcdoc", "srcset", "imagesrcset", "ping", "autofocus", "formaction", "background", "dynsrc", "lowsrc"];
const TRACKING_ATTR = /^data-(?:analytics|gtm|track|tracking|fb|ga|hotjar|segment)/i;
// Captures keep only data attributes that are meaningful to component styling/state
// or to known UI libraries; identifiers and tracking metadata are dropped.
const SAFE_DATA_ATTR =
  /^data-(?:state|theme|testid|test|cy|component|variant|size|orientation|side|placement|align|open|active|selected|checked|disabled|loading|empty|hs-[a-z0-9-]+)$/i;
const URL_ATTRS = new Set(["src", "poster", "data", "href", "xlink:href"]);

let purifierWindow = null;
let purifier = null;

function getPurifier(win) {
  if (!purifier || purifierWindow !== win) {
    purifier = DOMPurify(win);
    purifierWindow = win;
  }
  return purifier;
}

function isDataImageOrFont(url) {
  return /^data:(?:image\/|font\/|application\/font-)/i.test(url.trim());
}

function parseSrcset(value) {
  const text = String(value ?? "").trim();
  if (!text) return [];
  if (text.startsWith("data:")) return [{ url: text }];
  return text.split(/,\s+/).map((part) => {
    const bits = part.trim().split(/\s+/);
    return { url: bits[0], descriptor: bits.slice(1).join(" ") };
  });
}

/**
 * Turn untrusted markup into inert, preview-safe markup.
 * Remote media is stripped unless stripRemote is false (the preview always strips it).
 */
export function sanitizeMarkup(html, options = {}) {
  const { assets = [], baseUrl = "", stripRemote = true, forCapture = false, redactText = forCapture, sampleText = "", doc = globalThis.document } = options;
  const win = doc.defaultView ?? globalThis.window;
  const report = { urls: [], cssRemoved: [], strippedAttributes: [], redacted: [], warnings: [] };
  const assetFor = (raw) => {
    const absolute = resolveResourceUrl(raw, baseUrl);
    return (
      assets.find((asset) => asset.dataUrl && (asset.sourceUrl === absolute || asset.url === absolute || asset.sourceUrl === raw || asset.url === raw)) ?? null
    );
  };

  const sanitized = getPurifier(win).sanitize(String(html ?? ""), {
    USE_PROFILES: { html: true, svg: true, svgFilters: true },
    FORBID_TAGS,
    FORBID_ATTR,
    ALLOW_DATA_ATTR: true,
    ALLOW_UNKNOWN_PROTOCOLS: false,
    KEEP_CONTENT: true,
  });
  if (!win) return { html: "", report };
  const container = parseHtml(sanitized, doc);

  for (const comment of Array.from(container.childNodes)) {
    if (comment.nodeType === Node.COMMENT_NODE && forCapture) comment.remove();
  }
  const walker = doc.createTreeWalker(container, NodeFilter.SHOW_COMMENT);
  const comments = [];
  while (walker.nextNode()) comments.push(walker.currentNode);
  for (const comment of comments) if (forCapture) comment.remove();

  for (const element of Array.from(container.querySelectorAll("*"))) {
    if (!element.isConnected && !container.contains(element)) continue;
    const tag = element.localName;
    for (const attr of Array.from(element.attributes)) {
      const name = attr.name.toLowerCase();
      const value = attr.value;
      if (name.startsWith("on") || TRACKING_ATTR.test(name)) {
        element.removeAttribute(attr.name);
        report.strippedAttributes.push({ tag, attr: name });
        continue;
      }
      if (forCapture && name.startsWith("data-cs-")) {
        element.removeAttribute(attr.name);
        continue;
      }
      if (forCapture && name.startsWith("data-") && !SAFE_DATA_ATTR.test(name)) {
        element.removeAttribute(attr.name);
        report.strippedAttributes.push({ tag, attr: name });
        continue;
      }
      if (name === "style") {
        const clean = sanitizeCssText(value, { assets, baseUrl, stripRemote });
        if (clean.removed.length) report.cssRemoved.push(...clean.removed);
        element.setAttribute("style", clean.css);
        continue;
      }
      if (name === "srcset") continue;

      const isLink = name === "href" && (tag === "a" || tag === "area");
      const isSvgReference = name === "href" || name === "xlink:href";
      if (isLink) {
        const trimmed = value.trim();
        const allowed = trimmed.startsWith("#") || /^(?:https?:|mailto:|tel:)/i.test(trimmed);
        if (!allowed) {
          element.removeAttribute(attr.name);
          report.urls.push({ tag, attr: name, url: trimmed, status: "unsafe-removed" });
        }
        continue;
      }
      if (isSvgReference) {
        if (!value.trim().startsWith("#")) {
          if (tag === "a" && /^(?:https?:|mailto:)/i.test(value.trim())) continue;
          element.removeAttribute(attr.name);
          report.urls.push({ tag, attr: name, url: value, status: "unsafe-removed" });
        }
        continue;
      }
      if (!URL_ATTRS.has(name)) continue;

      const resolved = resolveResourceUrl(value, baseUrl);
      const asset = assetFor(value);
      const allowedInline = isAllowedDataUrl(value) && isDataImageOrFont(value);
      if (asset?.dataUrl) {
        element.setAttribute(attr.name, asset.dataUrl);
        report.urls.push({ tag, attr: name, url: resolved, status: "embedded-asset", asset: asset.name });
      } else if (allowedInline) {
        if (!report.urls.some((entry) => entry.url === resolved)) report.urls.push({ tag, attr: name, url: resolved.slice(0, 80), status: "inline-data" });
      } else if (stripRemote) {
        element.removeAttribute(attr.name);
        report.urls.push({ tag, attr: name, url: resolved, status: "stripped" });
      } else {
        report.urls.push({ tag, attr: name, url: resolved, status: "linked" });
      }
    }

    if (tag === "img" && !element.hasAttribute("src") && stripRemote) {
      element.setAttribute("alt", element.getAttribute("alt") || "Image omitted by Studio");
      element.setAttribute("data-cs-missing", "true");
    }
    if (forCapture && tag === "form") {
      for (const attr of ["action", "method", "enctype", "target", "autocomplete"]) element.removeAttribute(attr);
    }
    if (forCapture) {
      if (tag === "input") {
        const type = (element.getAttribute("type") || "text").toLowerCase();
        if (type === "hidden") {
          element.remove();
          report.redacted.push("hidden input removed");
          continue;
        }
        if (!["button", "submit", "reset"].includes(type)) {
          if (element.hasAttribute("value")) {
            element.removeAttribute("value");
            report.redacted.push("input value");
          }
          if (element.hasAttribute("checked")) element.removeAttribute("checked");
        }
        element.removeAttribute("autocomplete");
      } else if (tag === "textarea") {
        if (element.textContent) {
          element.textContent = "";
          report.redacted.push("textarea value");
        }
      } else if (tag === "option" && element.hasAttribute("selected")) {
        element.removeAttribute("selected");
        report.redacted.push("selected option");
      }
    }
  }

  if (forCapture) {
    const textNodes = [];
    const textWalker = doc.createTreeWalker(container, NodeFilter.SHOW_TEXT);
    while (textWalker.nextNode()) textNodes.push(textWalker.currentNode);
    if (redactText) {
      for (const node of textNodes) {
        if (node.textContent.trim()) {
          node.textContent = sampleText || "Component text";
          report.redacted.push("text node");
        }
      }
    }
  }

  return { html: serializeChildren(container), report };
}

export function collectMarkupResources(html, baseUrl = "") {
  const container = parseHtml(html);
  const urls = [];
  for (const element of container.querySelectorAll("*")) {
    for (const attr of ["src", "poster", "srcset", "href", "xlink:href"]) {
      const value = element.getAttribute(attr);
      if (!value) continue;
      if (attr === "href" && (element.localName === "a" || element.localName === "area")) continue;
      if (attr === "href" && value.startsWith("#")) continue;
      if (attr === "srcset") {
        for (const candidate of parseSrcset(value)) {
          const resolved = resolveResourceUrl(candidate.url, baseUrl);
          if (!resolved.startsWith("data:")) urls.push({ url: candidate.url, resolved, attr, tag: element.localName, kind: "srcset" });
        }
        continue;
      }
      const resolved = resolveResourceUrl(value, baseUrl);
      if (resolved.startsWith("data:")) continue;
      urls.push({ url: value, resolved, attr, tag: element.localName, kind: "url" });
    }
    const style = element.getAttribute("style");
    if (style) {
      for (const entry of findCssResources(style, baseUrl)) urls.push({ ...entry, tag: element.localName, kind: "css-url" });
    }
  }
  return urls;
}

export function collectComponentResources(html, css, baseUrl = "", assets = []) {
  const htmlUrls = collectMarkupResources(html, baseUrl);
  const cssUrls = findCssResources(css, baseUrl);
  const seen = new Map();
  for (const entry of [...htmlUrls, ...cssUrls]) {
    const key = `${entry.resolved}|${entry.kind}`;
    if (seen.has(key)) continue;
    const asset = assets.find((item) => item.dataUrl && (item.sourceUrl === entry.resolved || item.url === entry.resolved));
    seen.set(key, {
      url: entry.url,
      resolved: entry.resolved,
      kind: entry.kind,
      status: asset ? "local-replacement" : isAllowedDataUrl(entry.resolved) ? "embedded" : "external-or-relative",
      asset: asset?.name ?? null,
    });
  }
  return Array.from(seen.values());
}

export { isDataImageOrFont };
