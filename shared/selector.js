const STD_UTILITY_PREFIXES = [
  "flex",
  "grid",
  "block",
  "inline",
  "hidden",
  "contents",
  "table",
  "relative",
  "absolute",
  "fixed",
  "sticky",
  "static",
  "inset",
  "top-",
  "right-",
  "bottom-",
  "left-",
  "z-",
  "order-",
  "col-",
  "row-",
  "gap-",
  "gap-x-",
  "gap-y-",
  "space-x-",
  "space-y-",
  "p-",
  "px-",
  "py-",
  "pt-",
  "pr-",
  "pb-",
  "pl-",
  "ps-",
  "pe-",
  "m-",
  "mx-",
  "my-",
  "mt-",
  "mr-",
  "mb-",
  "ml-",
  "ms-",
  "me-",
  "w-",
  "min-w-",
  "max-w-",
  "h-",
  "min-h-",
  "max-h-",
  "size-",
  "basis-",
  "grow",
  "shrink",
  "font-",
  "text-",
  "leading-",
  "tracking-",
  "align-",
  "whitespace-",
  "break-",
  "truncate",
  "uppercase",
  "lowercase",
  "capitalize",
  "normal-case",
  "underline",
  "overline",
  "line-through",
  "no-underline",
  "italic",
  "not-italic",
  "antialiased",
  "rounded",
  "border",
  "divide-",
  "outline",
  "ring",
  "shadow",
  "opacity-",
  "bg-",
  "from-",
  "via-",
  "to-",
  "fill-",
  "stroke-",
  "object-",
  "overflow-",
  "overscroll-",
  "cursor-",
  "pointer-events-",
  "select-",
  "resize",
  "appearance-",
  "transition",
  "duration-",
  "delay-",
  "ease-",
  "animate-",
  "transform",
  "translate-",
  "rotate-",
  "scale-",
  "skew-",
  "origin-",
  "blur",
  "brightness-",
  "contrast-",
  "grayscale",
  "invert",
  "saturate-",
  "sepia",
  "backdrop-",
  "sr-only",
  "not-sr-only",
  "container",
  "prose",
  "group",
  "peer",
  "aspect-",
  "columns-",
  "float-",
  "clear-",
  "isolate",
  "mix-blend-",
];

/** Heuristic used only to choose readable selector fragments and to label utility candidates. */
export function isLikelyUtilityClass(name) {
  if (typeof name !== "string" || !name) return false;
  if (name === "group" || name === "peer") return true;
  if (/[:[\]/!#%]/.test(name) || /^-\D/.test(name)) return true;
  return STD_UTILITY_PREFIXES.some((prefix) => (prefix.endsWith("-") ? name.startsWith(prefix) : name === prefix));
}

/** CSS.escape fallback that covers identifiers, leading digits, and punctuation. */
export function escapeIdent(value) {
  const text = String(value);
  if (globalThis.CSS?.escape) return CSS.escape(text);
  let out = "";
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code === 0) out += "\uFFFD";
    else if ((code >= 0x1 && code <= 0x1f) || code === 0x7f) out += `\\${code.toString(16)} `;
    else if (i === 0 && code >= 48 && code <= 57) out += `\\${code.toString(16)} `;
    else if (i === 1 && code >= 48 && code <= 57 && text.charCodeAt(0) === 45) out += `\\${code.toString(16)} `;
    else if (code >= 128 || code === 45 || code === 95 || (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122))
      out += text[i];
    else out += `\\${text[i]}`;
  }
  return out;
}

export function escapeAttrValue(value) {
  return String(value).replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\a ");
}

function safeQueryAll(root, selector) {
  try {
    return Array.from(root.querySelectorAll(selector));
  } catch {
    return [];
  }
}

function localNameOf(element) {
  return (element.localName || element.tagName || "div").toLowerCase();
}

function isUnique(selector, root, target) {
  const matches = safeQueryAll(root, selector);
  return matches.length === 1 && matches[0] === target;
}

function meaningfulClasses(element) {
  const classes = Array.from(element.classList ?? []);
  const preferred = classes.filter((name) => !isLikelyUtilityClass(name) && !name.startsWith("cs-"));
  if (preferred.length) return preferred.slice(0, 2);
  return classes.filter((name) => !name.startsWith("cs-")).slice(0, 1);
}

function simpleSegment(element) {
  const tag = localNameOf(element);
  let segment = /^[a-z][a-z0-9-]*$/.test(tag) ? tag : escapeIdent(tag);
  if (element.id) return `${segment}#${escapeIdent(element.id)}`;
  for (const name of meaningfulClasses(element)) segment += `.${escapeIdent(name)}`;
  return segment;
}

function structuralSegment(element, forceNth) {
  const tag = localNameOf(element);
  let segment = /^[a-z][a-z0-9-]*$/.test(tag) ? tag : escapeIdent(tag);
  if (element.id) return `${segment}#${escapeIdent(element.id)}`;
  for (const name of meaningfulClasses(element)) segment += `.${escapeIdent(name)}`;
  const parent = element.parentElement;
  const sameTag = parent ? Array.from(parent.children).filter((child) => localNameOf(child) === localNameOf(element)) : [element];
  if (forceNth || sameTag.length > 1) segment += `:nth-of-type(${sameTag.indexOf(element) + 1})`;
  return segment;
}

function publicAttributeSelector(element, root, target) {
  for (const attr of ["data-testid", "data-test", "data-cy", "data-component", "aria-label"]) {
    const value = element.getAttribute(attr);
    if (value && value.length <= 80) {
      const selector = `[${attr}="${escapeAttrValue(value)}"]`;
      if (isUnique(selector, root, target)) return selector;
    }
  }
  return null;
}

export function selectorFragility(selector, { hasStableAnchor = false } = {}) {
  if (hasStableAnchor || /#[A-Za-z_][\w-]*|\[data-(?:testid|test|cy|component)=/.test(selector)) return false;
  return /:nth-(?:of-type|child|last-of-type|last-child)|\bhtml\s*>|\*\s*>/.test(selector) || selector.split(">").length > 3;
}

function selectorInfoWithinScope(element, scopeRoot) {
  if (element === scopeRoot) {
    const tag = localNameOf(element);
    return { selector: tag, fragile: true };
  }
  const root = scopeRoot;
  if (element === root.documentElement || element === root.body) return { selector: localNameOf(element), fragile: false };

  if (element.id) {
    const candidate = `#${escapeIdent(element.id)}`;
    if (isUnique(candidate, root, element)) return { selector: candidate, fragile: false };
  }
  const publicAttr = publicAttributeSelector(element, root, element);
  if (publicAttr) return { selector: publicAttr, fragile: false };

  const chain = [];
  let cursor = element;
  while (cursor && cursor.nodeType === Node.ELEMENT_NODE) {
    chain.unshift(cursor);
    if (cursor === root.documentElement || cursor === root) break;
    cursor = cursor.parentElement;
  }
  if (cursor && cursor !== root.documentElement && cursor !== root) chain.unshift(cursor);

  for (const forceNth of [false, true]) {
    const segments = chain.map((node) => (forceNth ? structuralSegment(node, true) : structuralSegment(node, false)));
    for (let start = segments.length - 1; start >= 0; start -= 1) {
      const candidate = segments.slice(start).join(" > ");
      if (candidate.length > 900) continue;
      if (isUnique(candidate, root, element)) {
        const stable = candidate.includes("#") || /\[data-(?:testid|test|cy|component)=/.test(candidate);
        return { selector: candidate, fragile: selectorFragility(candidate, { hasStableAnchor: stable }) };
      }
    }
  }
  const fallback = chain.map((node) => structuralSegment(node, true)).join(" > ");
  return { selector: fallback, fragile: true };
}

/** Build a unique selector. Open shadow roots use the documented "host >>> inner" display form. */
export function selectorInfo(element) {
  const rootNode = element.getRootNode();
  if (typeof ShadowRoot !== "undefined" && rootNode instanceof ShadowRoot) {
    const host = rootNode.host;
    const hostInfo = selectorInfo(host);
    const inner = selectorInfoWithinScope(element, rootNode);
    const stable = !hostInfo.fragile && !inner.fragile;
    return {
      selector: `${hostInfo.selector} >>> ${inner.selector}`,
      fragile: !stable,
      shadowHost: hostInfo.selector,
      shadowBoundary: true,
    };
  }
  return selectorInfoWithinScope(element, element.ownerDocument);
}

export function uniqueSelector(element) {
  return selectorInfo(element).selector;
}

export function splitShadowSelector(selector) {
  return String(selector)
    .split(">>>")
    .map((part) => part.trim())
    .filter(Boolean);
}

/** Resolve a selector that may cross open shadow roots. */
export function queryDeep(root, selector) {
  const parts = splitShadowSelector(selector);
  let current = root;
  for (let index = 0; index < parts.length; index += 1) {
    if (!current) return null;
    let found;
    try {
      found = current.querySelector(parts[index]);
    } catch {
      return null;
    }
    if (!found) return null;
    if (index < parts.length - 1) current = found.shadowRoot;
    else return found;
  }
  return null;
}

export function queryDeepAll(root, selector) {
  const parts = splitShadowSelector(selector);
  if (parts.length === 1) return safeQueryAll(root, parts[0]);
  let current = root;
  for (let index = 0; index < parts.length - 1; index += 1) {
    try {
      current = current.querySelector(parts[index])?.shadowRoot;
    } catch {
      return [];
    }
    if (!current) return [];
  }
  return safeQueryAll(current, parts[parts.length - 1]);
}

export function scopeShadowSelector(selector) {
  return splitShadowSelector(selector);
}
