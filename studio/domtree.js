import { parseHtml, serializeChildren } from "../shared/markup.js";
import { escapeIdent } from "../shared/selector.js";

export const MAX_TREE_NODES = 1500;
const UNSAFE_ATTR = /^(on|data-cs-|srcdoc$|style$)/i;

export function parseComponentHtml(html) {
  const container = parseHtml(String(html ?? ""));
  const roots = Array.from(container.children);
  return { container, root: roots[0] ?? null, rootCount: roots.length };
}

export function serializeComponentHtml(container) {
  return serializeChildren(container).trim();
}

export function findElementByPath(container, path = []) {
  const roots = Array.from(container.children);
  let current = roots[0] ?? null;
  if (!current) return null;
  for (const index of path) {
    const children = Array.from(current.children);
    current = children[index] ?? null;
    if (!current) return null;
  }
  return current;
}

export function pathOfElement(container, target) {
  const root = container.children[0];
  if (!root || !target) return null;
  const path = [];
  let current = target;
  while (current && current !== root) {
    const parent = current.parentElement;
    if (!parent) return null;
    const index = Array.from(parent.children).indexOf(current);
    if (index < 0) return null;
    path.unshift(index);
    current = parent;
  }
  if (current !== root) return null;
  return path;
}

export function elementIndexForPath(container, path = []) {
  const root = container.children[0];
  const target = findElementByPath(container, path);
  if (!root || !target) return -1;
  let index = 0;
  let found = -1;
  const walk = (element, currentPath) => {
    if (found !== -1) return;
    if (element === target) {
      found = index;
      return;
    }
    index += 1;
    Array.from(element.children).forEach((child, childIndex) => walk(child, currentPath ? `${currentPath}.${childIndex}` : String(childIndex)));
  };
  walk(root, "");
  return found;
}

export function labelForElement(element) {
  if (!element) return "component";
  let label = element.localName;
  if (element.id) label += `#${element.id}`;
  const classes = (element.getAttribute("class") || "")
    .split(/\s+/)
    .filter(Boolean)
    .filter((name) => !name.startsWith("cs-"));
  for (const name of classes.slice(0, 2)) label += `.${name}`;
  if (classes.length > 2) label += ` +${classes.length - 2}`;
  return label;
}

export function isUniqueClassInRoot(root, element, className) {
  if (!root || !className || className.startsWith("cs-") || /^cs-ws-/.test(className)) return false;
  try {
    return Array.from(root.querySelectorAll(`.${CSS.escape(className)}`)).length === 1;
  } catch {
    return false;
  }
}

/**
 * Scoped editable selector for a node. The root uses the canonical
 * ".cs-component > :first-child" anchor; descendants prefer a unique class and
 * fall back to a structural nth-child chain.
 */
export function selectorForPath(container, path = [], scope = ".cs-component") {
  const root = container.children[0];
  const rootSelector = `${scope} > :first-child`;
  const target = findElementByPath(container, path);
  if (!root || !target) return rootSelector;
  if (target === root) return rootSelector;
  const classes = (target.getAttribute("class") || "").split(/\s+/).filter(Boolean);
  // Prefer the closest ancestor with a unique class, then target class if unique.
  for (const name of classes) {
    if (isUniqueClassInRoot(root, target, name)) return `${rootSelector} .${escapeIdent(name)}`;
  }
  const steps = [];
  let current = target;
  while (current && current !== root) {
    const parent = current.parentElement;
    const index = Array.from(parent.children).indexOf(current);
    steps.unshift(` > :nth-child(${index + 1})`);
    current = parent;
  }
  return `${rootSelector}${steps.join("")}`;
}

export function buildDomTree(html, selectedPath = []) {
  const { container, root } = parseComponentHtml(html);
  if (!root) return { nodes: [], count: 0, truncated: false, container, root: null };
  let count = 0;
  let truncated = false;
  const selectedKey = selectedPath.join(".");
  const build = (element, path) => {
    count += 1;
    if (count > MAX_TREE_NODES) {
      truncated = true;
      return null;
    }
    const classes = (element.getAttribute("class") || "").split(/\s+/).filter(Boolean);
    const node = {
      label: labelForElement(element),
      tag: element.localName,
      id: element.id || "",
      classes,
      path,
      key: path.join("."),
      selected: path.join(".") === selectedKey,
      textPreview: (element.textContent || "").replace(/\s+/g, " ").trim().slice(0, 36),
      children: [],
    };
    for (const [index, child] of Array.from(element.children).entries()) {
      if (truncated) break;
      const built = build(child, [...path, index]);
      if (built) node.children.push(built);
    }
    return node;
  };
  const tree = build(root, []);
  return { nodes: tree ? [tree] : [], count, truncated, container, root };
}

export function safeAttributes(element) {
  const attributes = [];
  for (const attr of Array.from(element?.attributes ?? [])) {
    const name = attr.name.toLowerCase();
    if (name === "class" || name === "id" || UNSAFE_ATTR.test(name)) continue;
    attributes.push({ name: attr.name, value: attr.value });
  }
  return attributes;
}

/* ----------------------------- Structural edits ----------------------------- */

function elementSibling(element, direction) {
  if (!element) return null;
  const parent = element.parentElement;
  if (!parent) return null;
  const siblings = Array.from(parent.children);
  const index = siblings.indexOf(element);
  return siblings[index + direction] ?? null;
}

/**
 * Run a structural DOM edit inside container and return new HTML and the new
 * path for the node that should stay selected. Paths are recalculated from the DOM.
 */
export function applyStructureEdit(container, path, action) {
  const target = findElementByPath(container, path);
  const root = container.children[0];
  if (!target || !root) return { ok: false, error: "Select a node inside the component first." };
  const failRoot = (message) => ({ ok: false, error: message });
  let selectAfter;
  if (action === "duplicate") {
    const clone = target.cloneNode(true);
    stripSelectionMarkers(clone);
    target.after(clone);
    selectAfter = clone;
  } else if (action === "delete") {
    if (target === root) return failRoot("The component root cannot be deleted. Edit or replace it in the HTML editor, or add a sibling root.");
    const parent = target.parentElement;
    const siblings = Array.from(parent.children);
    const index = siblings.indexOf(target);
    const fallback = siblings[index + 1] || siblings[index - 1] || parent;
    target.remove();
    selectAfter = fallback;
  } else if (action === "move-up" || action === "move-down") {
    const sibling = elementSibling(target, action === "move-up" ? -1 : 1);
    if (!sibling) return failRoot(action === "move-up" ? "The node is already first among its siblings." : "The node is already last among its siblings.");
    if (action === "move-up") sibling.before(target);
    else sibling.after(target);
    selectAfter = target;
  } else if (action === "add-child") {
    const child = container.ownerDocument.createElement("div");
    child.textContent = "New element";
    target.appendChild(child);
    selectAfter = child;
  } else if (action === "select-parent") {
    if (target === root) return { ok: true, path, html: serializeComponentHtml(container), changed: false };
    selectAfter = target.parentElement;
  } else {
    return failRoot(`Unknown structural action “${action}”.`);
  }
  const nextPath = pathOfElement(container, selectAfter);
  return { ok: true, html: serializeComponentHtml(container), path: nextPath ?? [], changed: action !== "select-parent" };
}

function stripSelectionMarkers(element) {
  element.classList.remove("cs-ws-selected");
  element.removeAttribute("data-cs-sim");
  for (const child of element.querySelectorAll("*")) {
    child.classList.remove("cs-ws-selected");
    child.removeAttribute("data-cs-sim");
  }
}

/** Apply text and safe attribute edits to the selected element. */
export function applyNodeFieldEdits(container, path, edits = {}) {
  const target = findElementByPath(container, path);
  if (!target) return { ok: false, error: "The selected node no longer exists." };
  if (edits.text !== undefined) {
    // Change the first non-empty text node, or append text when the element has element children.
    const textNodes = Array.from(target.childNodes).filter((node) => node.nodeType === Node.TEXT_NODE);
    const meaningful = textNodes.find((node) => node.textContent.trim());
    if (textNodes.length === 0 && target.children.length > 0) {
      target.insertBefore(container.ownerDocument.createTextNode(edits.text), target.firstChild);
    } else if (meaningful) {
      meaningful.textContent = edits.text;
    } else if (textNodes.length) {
      textNodes[0].textContent = edits.text;
    } else {
      target.textContent = edits.text;
    }
  }
  for (const [rawName, value] of Object.entries(edits.attributes ?? {})) {
    const name = String(rawName || "")
      .trim()
      .toLowerCase();
    if (!/^[a-z][a-z0-9-]*$/.test(name) || UNSAFE_ATTR.test(name)) return { ok: false, error: `Attribute “${rawName}” cannot be edited here.` };
    if (name === "class") {
      const tokens = String(value || "")
        .split(/\s+/)
        .filter(Boolean)
        .filter((token) => /^[a-zA-Z_][\w-]*$/.test(token));
      if (tokens.length) target.setAttribute("class", Array.from(new Set(tokens)).join(" "));
      else target.removeAttribute("class");
    } else if (name === "id") {
      const clean = String(value || "")
        .trim()
        .replace(/[^a-zA-Z0-9_-]/g, "-");
      if (clean) target.id = clean;
      else target.removeAttribute("id");
    } else {
      const next = String(value ?? "");
      if (name === "href" && /^\s*(javascript|data|vbscript):/i.test(next))
        return { ok: false, error: "Executable URL schemes are not allowed in previews or exports." };
      if (next === "") target.removeAttribute(name);
      else target.setAttribute(name, next.slice(0, 500));
    }
  }
  return { ok: true, html: serializeComponentHtml(container), path };
}

export { parseHtml, serializeChildren };
