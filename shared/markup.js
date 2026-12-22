import { COMPONENT_CLASS } from "./constants.js";

const STUDIO_ATTR_PREFIX = "data-cs-";

export function parseHtml(html, doc = globalThis.document) {
  const container = doc.createElement("div");
  container.innerHTML = String(html ?? "");
  return container;
}

export function serializeChildren(container) {
  return Array.from(container.childNodes)
    .map((node) => (node.nodeType === Node.ELEMENT_NODE ? node.outerHTML : node.nodeType === Node.TEXT_NODE ? node.textContent : ""))
    .join("");
}

export function serializeNode(node) {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent;
  if (node.nodeType === Node.COMMENT_NODE) return `<!--${node.textContent}-->`;
  return node.outerHTML;
}

export function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function stripStudioAttributes(html, doc = globalThis.document) {
  const container = parseHtml(html, doc);
  for (const element of container.querySelectorAll("*")) {
    for (const attr of Array.from(element.attributes)) {
      if (attr.name.startsWith(STUDIO_ATTR_PREFIX)) element.removeAttribute(attr.name);
    }
  }
  return serializeChildren(container);
}

/** Component-scope selector for a DOM path measured from the component root. */
export function componentSelector(path) {
  if (!Array.isArray(path) || path.length === 0) return `.${COMPONENT_CLASS}`;
  return `.${COMPONENT_CLASS} ${path.map((index) => `> :nth-child(${index + 1})`).join(" ")}`;
}

export function findByPath(container, path) {
  let current = container;
  for (const index of path) {
    if (!current) return null;
    current = Array.from(current.children).filter((child) => child.nodeType === Node.ELEMENT_NODE)[index] ?? null;
  }
  return current;
}

export function pathOf(element, container) {
  const path = [];
  let current = element;
  while (current && current !== container) {
    const parent = current.parentElement;
    if (!parent) return null;
    path.unshift(Array.from(parent.children).indexOf(current));
    current = parent;
  }
  return current === container ? path : null;
}

function shortText(element) {
  const own = Array.from(element.childNodes)
    .filter((node) => node.nodeType === Node.TEXT_NODE)
    .map((node) => node.textContent)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
  return own.slice(0, 42);
}

/** Build a serializable DOM tree. Paths index element children only. */
export function buildDomTree(root, options = {}) {
  const { maxNodes = 4000, selectedElement = null, skipRoot = false } = options;
  let count = 0;
  let truncated = false;
  const makeNode = (element, path) => {
    if (count >= maxNodes) {
      truncated = true;
      return null;
    }
    count += 1;
    const children = [];
    let childIndex = 0;
    for (const child of Array.from(element.children)) {
      if (skipRoot && path.length === 0 && child === undefined) break;
      const childPath = [...path, childIndex];
      const built = makeNode(child, childPath);
      if (built) children.push(built);
      childIndex += 1;
    }
    return {
      path,
      tag: (element.localName || "div").toLowerCase(),
      id: element.id || "",
      classes: Array.from(element.classList ?? []),
      text: shortText(element),
      role: element.getAttribute("role") || "",
      childCount: element.children.length,
      selected: Boolean(selectedElement && element === selectedElement),
      children,
    };
  };

  // Shadow roots and documents are not Elements, so serialize their element children as the top level.
  const rootIsElement = typeof root?.getAttribute === "function";
  if (skipRoot || !rootIsElement) {
    const nodes = [];
    let index = 0;
    for (const child of Array.from(root.children)) {
      const node = makeNode(child, [index]);
      if (node) nodes.push(node);
      index += 1;
    }
    return { nodes, count, truncated };
  }
  const node = makeNode(root, []);
  return { nodes: node ? [node] : [], count, truncated };
}

export function flattenTree(nodes, output = []) {
  for (const node of nodes) {
    output.push(node);
    flattenTree(node.children, output);
  }
  return output;
}

export function nodeLabel(node) {
  if (!node) return "";
  const id = node.id ? `#${node.id}` : "";
  const classes = node.classes?.length ? `.${node.classes.slice(0, 2).join(".")}` : "";
  return `${node.tag}${id}${classes}`;
}

/** Text preview with private form values removed. */
export function safeTextPreview(node, limit = 70) {
  const text = String(node?.textContent ?? "")
    .replace(/\s+/g, " ")
    .trim();
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}

export function replaceTextForSample(html, sampleText, doc = globalThis.document) {
  if (!sampleText) return html;
  const container = parseHtml(html, doc);
  const walker = doc.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  let count = 0;
  while (walker.nextNode()) {
    const node = walker.currentNode;
    if (node.textContent.trim()) {
      node.textContent = sampleText;
      count += 1;
    }
  }
  return { html: serializeChildren(container), replaced: count };
}

export function redactText(html, replacement = "Redacted text", doc = globalThis.document) {
  const container = parseHtml(html, doc);
  const walker = doc.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  let count = 0;
  while (walker.nextNode()) {
    const node = walker.currentNode;
    if (node.textContent.trim()) {
      node.textContent = replacement;
      count += 1;
    }
  }
  return { html: serializeChildren(container), replaced: count };
}
