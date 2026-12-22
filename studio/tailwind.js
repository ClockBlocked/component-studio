/**
 * Evidence-based utility conversion. The converter does not reimplement
 * Tailwind: it reads compiled CSS rules available from the page/stylesheet,
 * maps the utility classes actually used by the component to plain scoped CSS,
 * and reports anything it cannot prove.
 */
import postcss from "postcss";
import selectorParser from "postcss-selector-parser";
import { parseHtml, serializeChildren } from "../shared/markup.js";
import { namespaceKeyframes } from "../shared/export.js";
import { parseVariableReferences, normalizeVariableName } from "../shared/variables.js";

const EXACT_UTILITIES = new Set([
  "flex",
  "grid",
  "hidden",
  "block",
  "inline",
  "inline-block",
  "inline-flex",
  "inline-grid",
  "contents",
  "flow-root",
  "table",
  "table-row",
  "table-cell",
  "relative",
  "absolute",
  "fixed",
  "sticky",
  "static",
  "truncate",
  "uppercase",
  "lowercase",
  "capitalize",
  "italic",
  "not-italic",
  "underline",
  "overline",
  "line-through",
  "no-underline",
  "antialiased",
  "subpixel-antialiased",
  "sr-only",
  "not-sr-only",
  "container",
  "visible",
  "invisible",
  "collapse",
  "resize",
  "transition",
  "transform",
  "filter",
  "rounded",
  "shadow",
  "ring",
  "border",
  "outline",
  "grow",
  "shrink",
  "grow-0",
  "shrink-0",
  "isolate",
  "transform-gpu",
  "overflow-auto",
  "overflow-hidden",
  "overflow-visible",
  "overflow-scroll",
  "overflow-x-auto",
  "overflow-y-auto",
  "break-words",
  "break-all",
  "break-normal",
  "pointer-events-none",
  "pointer-events-auto",
  "select-none",
  "select-text",
  "select-all",
  "select-auto",
  "appearance-none",
  "box-border",
  "box-content",
  "float-left",
  "float-right",
  "float-none",
  "clear-both",
  "clearfix",
  "inset-auto",
  "inset-0",
  "top-auto",
  "w-full",
  "h-full",
  "w-auto",
  "h-auto",
  "min-w-0",
  "min-h-0",
  "max-w-none",
  "max-h-none",
  "font-normal",
  "font-bold",
  "font-semibold",
  "font-medium",
  "font-light",
  "font-extrabold",
  "font-black",
  "text-left",
  "text-center",
  "text-right",
  "text-justify",
  "text-wrap",
  "text-nowrap",
  "text-balance",
  "text-pretty",
  "whitespace-normal",
  "whitespace-nowrap",
  "leading-none",
  "leading-tight",
  "leading-snug",
  "leading-normal",
  "leading-relaxed",
  "leading-loose",
  "tracking-tight",
  "tracking-tighter",
  "tracking-normal",
  "tracking-wide",
  "tracking-wider",
  "list-none",
  "list-disc",
  "list-decimal",
  "object-cover",
  "object-contain",
  "object-fill",
  "object-center",
  "object-top",
  "duration-75",
  "duration-100",
  "duration-150",
  "duration-200",
  "duration-300",
  "duration-500",
  "duration-700",
  "duration-1000",
  "ease-linear",
  "ease-in",
  "ease-out",
  "ease-in-out",
  "delay-75",
  "delay-100",
  "delay-150",
  "delay-200",
  "delay-300",
  "animate-none",
  "animate-spin",
  "animate-ping",
  "animate-pulse",
  "animate-bounce",
  "origin-center",
  "origin-top",
  "origin-bottom",
  "origin-left",
  "origin-right",
  "rounded-none",
  "rounded-sm",
  "rounded-md",
  "rounded-lg",
  "rounded-xl",
  "rounded-2xl",
  "rounded-3xl",
  "rounded-full",
  "border-0",
  "border-2",
  "border-4",
  "border-8",
  "border-solid",
  "border-dashed",
  "border-none",
  "ring-0",
  "ring-2",
  "ring-4",
  "ring-inset",
  "shadow-sm",
  "shadow-md",
  "shadow-lg",
  "shadow-xl",
  "shadow-2xl",
  "shadow-inner",
  "shadow-none",
  "backdrop-blur",
  "backdrop-blur-sm",
  "blur",
  "blur-sm",
  "blur-md",
  "blur-lg",
  "grayscale",
  "invert",
  "sepia",
  "uppercase",
  "lowercase",
  "fill-current",
  "stroke-current",
]);

const PREFIX_UTILITIES = [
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
  "h-",
  "min-w-",
  "min-h-",
  "max-w-",
  "max-h-",
  "size-",
  "gap-",
  "gap-x-",
  "gap-y-",
  "space-x-",
  "space-y-",
  "flex-",
  "grid-cols-",
  "grid-rows-",
  "grid-flow-",
  "col-",
  "row-",
  "col-span-",
  "row-span-",
  "col-start-",
  "col-end-",
  "row-start-",
  "row-end-",
  "items-",
  "justify-",
  "content-",
  "self-",
  "place-",
  "order-",
  "basis-",
  "grow-",
  "shrink-",
  "text-",
  "font-",
  "leading-",
  "tracking-",
  "bg-",
  "from-",
  "via-",
  "to-",
  "border-",
  "rounded-",
  "shadow-",
  "ring-",
  "ring-offset-",
  "outline-",
  "opacity-",
  "z-",
  "top-",
  "right-",
  "bottom-",
  "left-",
  "inset-",
  "inset-x-",
  "inset-y-",
  "translate-",
  "translate-x-",
  "translate-y-",
  "rotate-",
  "scale-",
  "scale-x-",
  "scale-y-",
  "skew-",
  "skew-x-",
  "skew-y-",
  "origin-",
  "duration-",
  "delay-",
  "ease-",
  "animate-",
  "cursor-",
  "select-",
  "pointer-events-",
  "overflow-",
  "whitespace-",
  "break-",
  "decoration-",
  "underline-offset-",
  "align-",
  "table-",
  "list-",
  "divide-",
  "aspect-",
  "object-",
  "transition-",
  "will-change-",
  "backdrop-",
  "blur-",
  "brightness-",
  "contrast-",
  "grayscale-",
  "hue-rotate-",
  "invert-",
  "saturate-",
  "sepia-",
  "drop-shadow-",
  "fill-",
  "stroke-",
  "accent-",
  "caret-",
  "appearance-",
  "resize-",
  "scroll-",
  "snap-",
  "touch-",
  "user-select-",
  "indent-",
  "columns-",
  "box-",
  "float-",
  "clear-",
  "isolation-",
  "mix-blend-",
  "bg-blend-",
  "background-",
  "mask-",
  "line-clamp-",
  "content-",
  "indent-",
  "decoration-",
  "ring-",
];

const PREFLIGHT_PROPS = new Set([
  "box-sizing",
  "border-width",
  "border-style",
  "border-color",
  "margin",
  "padding",
  "list-style-type",
  "list-style-position",
  "list-style-image",
  "font-family",
  "font-size",
  "font-weight",
  "line-height",
  "font-feature-settings",
  "font-variation-settings",
  "letter-spacing",
  "color",
  "display",
  "vertical-align",
  "max-width",
  "height",
  "width",
  "background-color",
  "background-image",
  "cursor",
  "text-decoration-line",
  "text-decoration-color",
  "text-decoration-style",
  "text-decoration-thickness",
  "text-underline-offset",
  "text-transform",
  "opacity",
  "resize",
  "border-collapse",
  "border-spacing",
  "text-indent",
  "overflow",
  "overflow-x",
  "overflow-y",
  "tab-size",
  "box-shadow",
  "min-height",
]);

const CONTEXT_CLASS_HINTS = {
  dark: "Requires an ancestor or root with class “dark” (dark theme).",
  group: "Requires a parent/ancestor carrying class “group” (group state).",
  peer: "Requires a preceding sibling carrying class “peer” (peer state).",
  open: "Requires the library or custom JavaScript to toggle class “open”.",
  show: "Requires the library or custom JavaScript to toggle class “show”.",
};

function splitTopLevel(token) {
  const parts = [];
  let current = "";
  let depth = 0;
  let escaped = false;
  for (const char of token) {
    if (escaped) {
      current += char;
      escaped = false;
      continue;
    }
    if (char === "\\") {
      current += char;
      escaped = true;
      continue;
    }
    if (char === "[") depth += 1;
    if (char === "]") depth = Math.max(0, depth - 1);
    if (char === ":" && depth === 0) {
      parts.push(current);
      current = "";
      continue;
    }
    current += char;
  }
  parts.push(current);
  return parts;
}

export function isUtilityClass(token) {
  const text = String(token || "");
  if (!text) return false;
  if (/^(hs-|is-|has-)/i.test(text)) return false;
  // Arbitrary properties and arbitrary values use brackets.
  if (text.startsWith("[") || text.includes(":[")) {
    if (text.startsWith("[")) return true;
    const base = splitTopLevel(text).pop() || "";
    if (base.startsWith("[") && base.includes(":")) return true;
  }
  const parts = splitTopLevel(text);
  const base = parts[parts.length - 1] || "";
  let cleaned = base;
  if (cleaned.startsWith("!")) cleaned = cleaned.slice(1);
  if (cleaned.startsWith("-")) cleaned = cleaned.slice(1);
  if (!cleaned) return false;
  if (cleaned.startsWith("[")) return cleaned.includes(":") || /^-?[\w-]+$/.test(cleaned.slice(1, -1));
  if (parts.length > 1) {
    // Variant prefix present: it is a utility when the base looks like one.
    if (EXACT_UTILITIES.has(cleaned) || PREFIX_UTILITIES.some((prefix) => cleaned.startsWith(prefix))) return true;
    if (
      /^[a-z]+(-\d+(\.\d+)?)$/.test(cleaned) &&
      /^(bg|text|border|ring|p|m|gap|w|h|opacity|rounded|shadow|scale|rotate|translate|z|order|col|row|basis|grow|shrink|duration|delay|leading|tracking|font|inset|top|left|right|bottom|from|via|to)-/.test(
        cleaned,
      )
    )
      return true;
    return false;
  }
  if (EXACT_UTILITIES.has(cleaned)) return true;
  if (PREFIX_UTILITIES.some((prefix) => cleaned.startsWith(prefix) && cleaned.length > prefix.length)) return true;
  if (/^[whm]-(?:px|\d+(\.\d+)?|full|auto|screen|svh|lvh|dvh|fit|min|max|\[.+\])$/.test(cleaned)) return true;
  if (/^(?:text|bg|border|ring|fill|stroke)-(?:xs|sm|base|lg|xl|2xl|3xl|4xl|5xl|6xl|7xl|8xl|9xl)$/.test(cleaned)) return true;
  return false;
}

function decodeCssIdent(value) {
  return String(value ?? "")
    .replace(/\\([0-9a-fA-F]{1,6})\s?/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/\\(.)/g, "$1");
}

function slugToken(token) {
  const text = decodeCssIdent(token)
    .replace(/[&>*~+]/g, " ")
    .replace(/[^a-zA-Z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase();
  return text || "util";
}

function selectorClassNodes(selector) {
  const classes = [];
  let ast;
  try {
    ast = selectorParser().astSync(selector);
  } catch {
    return null;
  }
  ast.walkClasses((node) => classes.push(node));
  return { ast, classes };
}

function selectorIds(selector) {
  const ids = [];
  try {
    selectorParser()
      .astSync(selector)
      .walkIds((node) => ids.push(decodeCssIdent(node.value)));
  } catch {
    // Ignore selectors that cannot be parsed; caller reports them.
  }
  return ids;
}

function selectorAttributes(selector) {
  const attrs = [];
  try {
    selectorParser()
      .astSync(selector)
      .walkAttributes((node) => {
        attrs.push({ name: node.attribute, value: node.value });
      });
  } catch {
    // ignore
  }
  return attrs;
}

function collectRootDefinitions(root, pool) {
  root.walk((node) => {
    if (node.type === "atrule" && node.name === "property") {
      let initial = null;
      node.walkDecls("initial-value", (decl) => {
        initial = decl.value;
      });
      if (initial !== null) pool.props.set(node.params.trim(), initial);
      return;
    }
    if (node.type !== "rule") return;
    const selector = node.selector;
    const isDark = /\.dark\b|\[data-theme=["']?dark/.test(selector);
    const isBase = /(^|,)\s*(?::root|:host|html|body|\*|::?before|::?after)(\s*,|\s*$)/.test(selector) && !isDark;
    if (!isBase && !isDark) return;
    node.walkDecls((decl) => {
      if (!decl.prop.startsWith("--")) return;
      if (isDark) pool.dark.set(decl.prop, decl.value);
      else pool.base.set(decl.prop, decl.value);
    });
  });
}

function referencedVariables(value) {
  const names = [];
  const visit = (text) => {
    for (const ref of parseVariableReferences(text)) {
      names.push(ref.name);
      if (ref.fallback) visit(ref.fallback);
    }
  };
  visit(value);
  return names;
}

function closureVariables(initialNames, pool) {
  const base = new Map();
  const dark = new Map();
  const queue = [...initialNames];
  const seen = new Set();
  while (queue.length) {
    const name = queue.shift();
    if (seen.has(name)) continue;
    seen.add(name);
    const darkValue = pool.dark.get(name);
    const baseValue = pool.base.get(name) ?? pool.props.get(name);
    if (darkValue !== undefined) dark.set(name, darkValue);
    else if (baseValue !== undefined) base.set(name, baseValue);
    const chosen = [darkValue, baseValue].filter((entry) => entry !== undefined);
    for (const value of chosen) {
      for (const ref of referencedVariables(value)) if (!seen.has(ref)) queue.push(ref);
    }
  }
  return { base, dark };
}

function hasUnsafeValue(value) {
  return /(url\s*\(|@import|expression\s*\(|javascript:)/i.test(String(value || ""));
}

function isPreflightLike(rule) {
  let hasDecl = false;
  let ok = true;
  rule.walkDecls((decl) => {
    hasDecl = true;
    if (!PREFLIGHT_PROPS.has(decl.prop) && !decl.prop.startsWith("--")) ok = false;
    if (hasUnsafeValue(decl.value)) ok = false;
  });
  if (!hasDecl || !ok) return false;
  const selectors = [];
  try {
    rule.selectors.forEach((selector) => selectors.push(selector));
  } catch {
    return false;
  }
  if (selectors.length === 0) return false;
  return selectors.every((selector) => {
    const trimmed = selector.trim();
    if (!trimmed) return false;
    if (/[.#]/.test(trimmed.replace(/\[[^\]]*\]/g, ""))) return false;
    return (
      /^(\*|::?[a-z-]+|[a-z][a-z0-9]*|\[[^\]]+\])(\s*,\s*(?:\*|::?[a-z-]+|[a-z][a-z0-9]*|\[[^\]]+\]))*$/i.test(trimmed) ||
      /^(?:\*|::?[a-z-]+|[a-z][a-z0-9]*|\[[^\]]+\]|\s|[>+~])+$/i.test(trimmed)
    );
  });
}

function mapPreflightSelector(selector, wrapper) {
  const trimmed = selector.trim();
  const pieces = [];
  for (const rawPart of trimmed
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean)) {
    if (rawPart === ":root" || rawPart === ":host") continue;
    if (rawPart === "*") pieces.push(wrapper, `${wrapper} *`);
    else if (rawPart === "::before" || rawPart === ":before") pieces.push(`${wrapper} *::before`);
    else if (rawPart === "::after" || rawPart === ":after") pieces.push(`${wrapper} *::after`);
    else if (rawPart === "::backdrop") continue;
    else if (rawPart === "html" || rawPart === "body") pieces.push(wrapper);
    else pieces.push(`${wrapper} ${rawPart}`);
  }
  return Array.from(new Set(pieces)).join(", ");
}

function classListFromHtml(container) {
  const classes = new Set();
  const ids = new Set();
  for (const element of container.querySelectorAll("*")) {
    for (const token of element.classList ?? []) classes.add(token);
    if (element.id) ids.add(element.id);
  }
  return { classes, ids };
}

function cloneDeclaration(decl) {
  const copy = postcss.decl({ prop: decl.prop, value: decl.value, important: decl.important });
  if (decl.raws?.between) copy.raws.between = decl.raws.between;
  return copy;
}

function cloneRuleChildren(source, target) {
  let emitted = 0;
  for (const child of source.nodes ?? []) {
    if (child.type === "decl") {
      target.append(cloneDeclaration(child));
      emitted += 1;
    } else if (child.type === "comment") {
      target.append(postcss.comment({ text: child.text }));
    } else if (child.type === "rule") {
      // Tailwind v4 emits nested rules (&:hover, &:focus-visible, & > *) inside a utility.
      const nested = postcss.rule({ selector: child.selector });
      const nestedCount = cloneRuleChildren(child, nested);
      if (nestedCount > 0) {
        target.append(nested);
        emitted += nestedCount;
      }
    } else if (child.type === "atrule" && !["property", "keyframes", "-webkit-keyframes"].includes(child.name)) {
      // Nested conditional at-rules (for example @media inside a variant utility) stay inside the rewritten rule.
      const nested = postcss.atRule({ name: child.name, params: child.params });
      const nestedCount = cloneRuleChildren(child, nested);
      if (nestedCount > 0) {
        target.append(nested);
        emitted += nestedCount;
      }
    }
  }
  return emitted;
}

function cloneRuleWithSelector(rule, selector) {
  const copy = postcss.rule({ selector });
  const emitted = cloneRuleChildren(rule, copy);
  return emitted > 0 ? copy : null;
}

function wrapAtRules(node, root) {
  const parents = [];
  let parent = node.parent;
  while (parent && parent.type !== "root") {
    if (parent.type === "atrule") {
      if (parent.name === "layer") {
        // Tailwind cascade layers are flattened to unlayered component CSS; source order is kept.
      } else if (["media", "supports", "container", "scope"].includes(parent.name)) {
        parents.unshift({ name: parent.name, params: parent.params });
      }
    }
    parent = parent.parent;
  }
  let target = root;
  for (const entry of parents) {
    const atRule = postcss.atRule({ name: entry.name, params: entry.params });
    target.append(atRule);
    target = atRule;
  }
  return target;
}

/** Convert utility markup and CSS using compiled rules as evidence. */
export function convertUtilityComponent(project, options = {}) {
  const source = options.source === "original" ? project.original : project.component;
  const baseUrl = project.liveBinding?.pageUrl ?? "";
  const sourceHtml = String(source?.html ?? "");
  const evidenceCss = String(options.evidenceCss ?? source?.css ?? "");
  const extraCss = String(options.extraCss ?? "");
  const wrapper = "cs-tw";
  const prefix = String(options.prefix || "cs").replace(/[^a-zA-Z0-9_-]/g, "") || "cs";
  const classMode = options.classMode === "preserve" ? "preserve" : "scoped";
  const preserveMeaningful = options.preserveMeaningful !== false;
  const renameOverrides = options.renames && typeof options.renames === "object" ? options.renames : {};

  const container = parseHtml(sourceHtml);
  const rootElement = container.querySelector("*");
  if (!rootElement) {
    return { ok: false, error: "The source markup is empty. Add or capture HTML before converting." };
  }
  const { classes: presentClasses, ids: presentIds } = classListFromHtml(container);
  const classOrder = [];
  const seenTokens = new Set();
  for (const element of container.querySelectorAll("*")) {
    for (const token of element.classList ?? []) {
      if (!seenTokens.has(token)) {
        seenTokens.add(token);
        classOrder.push(token);
      }
    }
  }
  const utilities = classOrder.filter(isUtilityClass);
  const meaningful = classOrder.filter((token) => !isUtilityClass(token));
  const css = [evidenceCss, extraCss].filter((part) => part.trim()).join("\n\n");

  const mapping = [];
  const usedNames = new Set();
  const utilityNames = new Map();
  const reservedNames = new Set([wrapper, ...meaningful]);
  for (const token of utilities) {
    let desired;
    if (typeof renameOverrides[token] === "string" && renameOverrides[token].trim()) {
      const candidate = renameOverrides[token].trim().replace(/^\./, "");
      if (/^[a-zA-Z][a-zA-Z0-9_-]{0,70}$/.test(candidate)) desired = candidate;
    }
    if (!desired) desired = `${prefix}-u-${slugToken(token)}`;
    let candidate = desired;
    let suffix = 2;
    while (usedNames.has(candidate) || reservedNames.has(candidate)) {
      candidate = `${desired}-${suffix}`;
      suffix += 1;
    }
    usedNames.add(candidate);
    utilityNames.set(token, classMode === "preserve" ? token : candidate);
    mapping.push({
      token,
      className: candidate,
      usedInOutput: classMode === "preserve" ? token : candidate,
      kind: "utility",
      status: "unresolved",
      rules: 0,
      variants: splitTopLevel(token).slice(0, -1),
    });
  }
  const mappingByToken = new Map(mapping.map((entry) => [entry.token, entry]));

  const unresolved = [];
  const contextDependencies = new Map();
  const addDependency = (name, kind, hint) => {
    if (!contextDependencies.has(name)) contextDependencies.set(name, { name, kind, hint, count: 0 });
    contextDependencies.get(name).count += 1;
  };

  if (!css.trim()) {
    for (const entry of mapping)
      unresolved.push({
        token: entry.token,
        message: "No compiled CSS evidence is available. Capture the page with accessible stylesheets or supply a compiled stylesheet to import.",
      });
    return finishConversion({
      project,
      container,
      wrapper,
      classMode,
      preserveMeaningful,
      utilityNames,
      mapping,
      meaningful,
      unresolved,
      contextDependencies,
      outCss: "",
      ruleCount: 0,
      preflightCount: 0,
      variableCount: 0,
      source,
      warnings: ["No CSS evidence was available; all utility classes are unresolved."],
    });
  }

  let root;
  try {
    root = postcss.parse(css, { from: undefined });
  } catch (error) {
    return { ok: false, error: `The CSS evidence could not be parsed: ${error.reason || error.message}${error.line ? ` (line ${error.line})` : ""}` };
  }
  const variablePool = { base: new Map(), dark: new Map(), props: new Map() };
  collectRootDefinitions(root, variablePool);

  const output = postcss.root();
  const warnings = [];
  const includedVariableRefs = [];
  let ruleCount = 0;
  let preflightCount = 0;
  let skippedComplex = 0;
  const usedKeyframes = new Set();

  root.walkRules((rule) => {
    if (rule.parent?.type === "atrule" && /keyframes$/i.test(rule.parent.name)) return;
    const selectors = [];
    try {
      rule.selectors.forEach((selector) => selectors.push(selector));
    } catch {
      skippedComplex += 1;
      return;
    }
    if (selectors.length === 0) return;
    if (selectors.every((selector) => /^(:root|:host)$/.test(selector.trim()))) return;

    const preflight = isPreflightLike(rule);
    let touchesComponent = false;
    const rewrittenSelectors = [];
    let failedParse = false;

    for (const selector of selectors) {
      const parsed = selectorClassNodes(selector);
      if (!parsed) {
        failedParse = true;
        continue;
      }
      const selectorClasses = parsed.classes.map((node) => decodeCssIdent(node.value));
      const idMatches = selectorIds(selector).some((id) => presentIds.has(id));
      const presentClass = selectorClasses.some((name) => presentClasses.has(name));
      if (!presentClass && !idMatches && !preflight) {
        // Track selectors that reference classes absent from the markup only if they also reference present classes (already handled).
        continue;
      }
      touchesComponent = true;
      if (preflight && !presentClass && !idMatches) {
        const scoped = mapPreflightSelector(selector, `.${wrapper}`);
        if (scoped) rewrittenSelectors.push(scoped);
        continue;
      }
      let invalid = false;
      for (const classNode of parsed.classes) {
        const token = decodeCssIdent(classNode.value);
        if (isUtilityClass(token)) {
          if (!utilityNames.has(token)) {
            // Rule references a utility not present in the component; it is context from the page.
            addDependency(token, "utility-context", `Rule depends on utility class “${token}”, which is not on this component.`);
            invalid = true;
            break;
          }
          if (classMode !== "preserve") classNode.value = utilityNames.get(token);
        } else if (!presentClasses.has(token)) {
          const hint =
            CONTEXT_CLASS_HINTS[token] ||
            `Selector depends on class “.${token}”, which is not in the captured markup. Provide that ancestor/sibling context or keep the matching library JavaScript.`;
          addDependency(token, "class-context", hint);
          if (token === "dark" || token === "group" || token === "peer") {
            // These are legitimate variant contexts; keep the selector and disclose the requirement.
          } else {
            // Keep the rule but disclose the missing context; do not remove it silently.
          }
        }
      }
      if (invalid) continue;
      for (const attr of selectorAttributes(selector)) {
        if (!attr.name) continue;
        if (attr.name === "data-hs-dropdown")
          addDependency(
            `[${attr.name}]`,
            "attribute-context",
            "Selector depends on a data attribute managed by the source library or application. Keep that behavior or reproduce it separately.",
          );
      }
      let nextSelector;
      try {
        nextSelector = parsed.ast.toString();
      } catch {
        failedParse = true;
        continue;
      }
      if (nextSelector) rewrittenSelectors.push(nextSelector);
    }
    if (failedParse) skippedComplex += 1;
    if (!touchesComponent || rewrittenSelectors.length === 0) return;

    const uniqueSelectors = Array.from(new Set(rewrittenSelectors));
    const cloned = cloneRuleWithSelector(rule, uniqueSelectors.join(",\n"));
    if (!cloned) return;
    const target = wrapAtRules(rule, output);
    // Avoid wrapping universal custom-property defaults as ordinary rules; they are emitted from the variable pool.
    cloned.walkDecls((decl) => {
      if (decl.prop.startsWith("--")) return;
      for (const ref of referencedVariables(decl.value)) includedVariableRefs.push(ref);
      if (decl.prop === "animation-name" || decl.prop === "animation") {
        for (const name of decl.value.split(/[,\s]+/)) usedKeyframes.add(name.trim());
      }
    });
    cloned.walkAtRules((atRule) => {
      if (/keyframes$/i.test(atRule.name)) usedKeyframes.add(atRule.params.trim());
    });
    cloned.walkDecls((decl) => {
      if (decl.prop.startsWith("--")) {
        for (const ref of referencedVariables(decl.value)) includedVariableRefs.push(ref);
      }
    });
    target.append(cloned);
    ruleCount += 1;
    if (preflight) preflightCount += 1;
    // Mark mapping entries whose classes appear in this rule.
    const classNamesInRule = [];
    for (const selector of selectors) {
      const parsed = selectorClassNodes(selector);
      for (const node of parsed?.classes ?? []) classNamesInRule.push(decodeCssIdent(node.value));
    }
    for (const token of classNamesInRule) {
      if (!mappingByToken.has(token)) continue;
      const entry = mappingByToken.get(token);
      entry.rules += 1;
      entry.status = "sourced";
    }
  });

  // Collect referenced variables including nested custom property declarations and animation names.
  output.walkDecls((decl) => {
    if (hasUnsafeValue(decl.value)) {
      warnings.push(`A declaration using a resource URL (${decl.prop}) was removed from the converted CSS.`);
      decl.remove();
      return;
    }
    for (const ref of referencedVariables(decl.value)) includedVariableRefs.push(ref);
    if (decl.prop === "animation-name") decl.value.split(",").forEach((part) => usedKeyframes.add(part.trim()));
  });
  const usedVars = closureVariables(includedVariableRefs, variablePool);
  if (usedVars.base.size || usedVars.dark.size) {
    const baseRendered = postcss.root();
    if (usedVars.base.size) {
      const rule = postcss.rule({ selector: `.${wrapper}` });
      for (const [name, value] of usedVars.base) rule.append(postcss.decl({ prop: name, value }));
      baseRendered.append(rule);
    }
    if (usedVars.dark.size) {
      const rule = postcss.rule({ selector: `.dark .${wrapper}, .${wrapper}[data-theme="dark"]` });
      for (const [name, value] of usedVars.dark) {
        if (usedVars.base.get(name) !== value) rule.append(postcss.decl({ prop: name, value }));
      }
      if (rule.nodes.length) baseRendered.append(rule);
    }
    const rendered = baseRendered.toString();
    const existing = output.toString();
    const merged = postcss.parse(`${rendered}\n${existing}`, { from: undefined });
    output.removeAll();
    output.append(merged.nodes);
  }

  const keyframeRules = [];
  root.walkAtRules((atRule) => {
    if (!/keyframes$/i.test(atRule.name)) return;
    if (!usedKeyframes.has(atRule.params.trim())) return;
    const copy = atRule.clone();
    copy.walkDecls((decl) => {
      if (hasUnsafeValue(decl.value)) decl.remove();
    });
    keyframeRules.push(copy);
  });
  for (const kf of keyframeRules) output.append(kf);

  let cssText = output.toString().trim();
  if (cssText) {
    try {
      cssText = namespaceKeyframes(cssText, wrapper).css.trim();
    } catch (error) {
      warnings.push(`Keyframes could not be namespaced: ${error.message}`);
    }
  }

  for (const entry of mapping) {
    if (entry.rules === 0) {
      unresolved.push({
        token: entry.token,
        message: `No accessible compiled rule defines “${entry.token}”. The class is unresolved; keep Tailwind, supply its stylesheet, or add the rule manually.`,
      });
    }
  }
  if (skippedComplex) warnings.push(`${skippedComplex} rule(s) used selectors that could not be parsed and were skipped.`);

  // Preline and interactive library behavior disclosures.
  const hasPreline = [...presentClasses].some((name) => /^hs-/.test(name)) || /\bhs-dropdown|data-hs-/.test(sourceHtml);
  if (hasPreline) {
    unresolved.push({
      token: "Preline UI behavior",
      message:
        "Preline UI JavaScript is not converted. CSS includes closed/open styling where the compiled rules provide it, but toggling aria-expanded, keyboard handling, outside-click closing, and focus management must be provided by the source library or your own code.",
    });
  }
  for (const entry of mapping) {
    if (entry.status === "sourced" && entry.variants?.length) {
      const variantText = entry.variants.join(" : ");
      if (/group|peer/.test(variantText))
        addDependency(
          entry.token,
          "variant-context",
          `Utility “${entry.token}” depends on a ${/peer/.test(variantText) ? "peer sibling" : "group ancestor"} state. Keep the matching markup classes and any JavaScript that toggles them.`,
        );
    }
  }
  const darkUsed = mapping.some((entry) => entry.token.startsWith("dark:") && entry.status === "sourced");
  if (darkUsed)
    addDependency(
      "dark",
      "theme-context",
      'Dark variants were preserved using the compiled selector context (.dark ancestors). Apply a .dark ancestor or data-theme="dark" wrapper on the destination page.',
    );

  if (output.nodes.length === 0 && mapping.some((entry) => entry.status === "unresolved")) {
    warnings.push("The supplied CSS did not contain usable rules for the component's classes.");
  }

  return finishConversion({
    project,
    container,
    wrapper,
    classMode,
    preserveMeaningful,
    utilityNames,
    mapping,
    meaningful,
    unresolved,
    contextDependencies,
    outCss: cssText,
    ruleCount,
    preflightCount,
    variableCount: usedVars.base.size + usedVars.dark.size,
    source,
    warnings,
    usedKeyframes: Array.from(usedKeyframes),
  });
}

function finishConversion(context) {
  const {
    project,
    container,
    wrapper,
    classMode,
    preserveMeaningful,
    utilityNames,
    mapping,
    meaningful,
    unresolved,
    contextDependencies,
    outCss,
    ruleCount,
    preflightCount,
    variableCount,
    source,
    warnings,
  } = context;

  // Rewrite HTML classes.
  for (const element of container.querySelectorAll("*")) {
    if (!element.hasAttribute("class")) continue;
    const tokens = (element.getAttribute("class") || "").split(/\s+/).filter(Boolean);
    const next = [];
    for (const token of tokens) {
      if (isUtilityClass(token)) {
        const mapped = utilityNames.get(token);
        if (modeKeeps(mapped, classMode)) {
          const outputName = classMode === "preserve" ? token : mapped;
          if (!next.includes(outputName)) next.push(outputName);
        }
      } else if (preserveMeaningful) {
        if (!next.includes(token)) next.push(token);
      }
    }
    if (next.length) element.setAttribute("class", next.join(" "));
    else element.removeAttribute("class");
  }
  const innerHtml = serializeChildren(container).trim();
  const html = `<div class="${wrapper}">\n${innerHtml}\n</div>`;

  const dependencies = Array.from(contextDependencies.values());
  const sourcedCount = mapping.filter((entry) => entry.status === "sourced").length;
  const unresolvedList = unresolved.slice();
  const total = mapping.length;
  const report = {
    generatedAt: new Date().toISOString(),
    source: context.source === project.original ? "original" : "current",
    classMode,
    prefix: wrapper,
    ruleCount,
    preflightCount,
    variableCount,
    utilityCount: total,
    sourcedCount,
    unresolved,
    unresolvedCount: unresolvedList.length,
    contextDependencies: dependencies,
    mapping,
    meaningfulClasses: meaningful,
    behaviorNotes: buildBehaviorNotes(project, context),
    warnings,
  };
  const reportText = buildReportText(project, report, html, outCss);
  return {
    ok: true,
    html,
    css: outCss,
    wrapper,
    classMode,
    mapping,
    meaningful,
    report,
    reportText,
    unresolved: unresolvedList,
    dependencies,
    warnings,
    files: {
      "component.html": `${html}\n`,
      "component.css": `${outCss}\n`,
      "CONVERSION_REPORT.md": reportText,
    },
  };
}

function modeKeeps(mapped, classMode) {
  return Boolean(mapped) || classMode === "preserve";
}

function buildBehaviorNotes(project, context) {
  const notes = [
    "Styles are copied from compiled rules available in the captured CSS evidence. No Tailwind or Preline runtime is required for the visual rules.",
    "JavaScript behavior from the original application (events, dropdown toggling, keyboard handling, focus management, state management) is not captured by this conversion.",
  ];
  if (project.component.js?.trim()) notes.push("JavaScript authored in Studio is kept separately and is not executed by the conversion.");
  const hasInteractive = /hs-dropdown|data-hs-|aria-expanded|role=["']?menu|role=["']?tab/.test(context.source?.html || project.original?.html || "");
  if (hasInteractive)
    notes.push(
      "Interactive patterns were detected in the markup. Styling for open/closed states does not make a dropdown or menu operable; supply your own accessible JavaScript or keep the original library.",
    );
  return notes;
}

function buildReportText(project, report, html, css) {
  const lines = [];
  lines.push(`# Conversion report — ${project.component.name || project.name}`);
  lines.push("");
  lines.push(`Generated: ${report.generatedAt}`);
  lines.push(`Source snapshot: ${report.source}`);
  lines.push(
    `Class strategy: ${report.classMode === "preserve" ? "preserve existing utility class names in markup; CSS selectors match them" : "generated component-scoped class names (utility classes removed from markup)"}`,
  );
  lines.push("");
  lines.push("## Summary");
  lines.push("");
  lines.push(`- Utility classes used: ${report.utilityCount}`);
  lines.push(`- Utility classes sourced from accessible rules: ${report.sourcedCount}`);
  lines.push(`- Unresolved items: ${report.unresolvedCount}`);
  lines.push(`- CSS rules copied: ${report.ruleCount} (including ${report.preflightCount} base/preflight rule(s))`);
  lines.push(`- Variables emitted: ${report.variableCount}`);
  lines.push("");
  lines.push("## Classification");
  lines.push("");
  lines.push(
    "- Sourced from accessible rules: utilities whose compiled rules were found in the CSS evidence and rewritten with selector escaping and conditional contexts preserved.",
  );
  lines.push("- Reconstructed from observations: none (the converter does not guess unobserved states, breakpoints, or values).");
  lines.push("- Unresolved: listed below.");
  lines.push("");
  lines.push("## Class mapping");
  lines.push("");
  lines.push("| Original class | Exported class | Rules | Status | Variants / context |");
  lines.push("| --- | --- | --- | --- | --- |");
  for (const entry of report.mapping) {
    lines.push(`| \`${entry.token}\` | \`${entry.usedInOutput}\` | ${entry.rules} | ${entry.status} | ${entry.variants?.join(":") || "base"} |`);
  }
  lines.push("");
  lines.push("## Meaningful classes preserved");
  lines.push("");
  lines.push(report.meaningfulClasses.length ? report.meaningfulClasses.map((name) => `\`${name}\``).join(", ") : "- None");
  lines.push("");
  lines.push("## Unresolved dependencies and behavior");
  lines.push("");
  if (!report.unresolved.length) lines.push("- None reported.");
  for (const item of report.unresolved) lines.push(`- \`${item.token}\`: ${item.message}`);
  lines.push("");
  lines.push("### Context dependencies in preserved selectors");
  lines.push("");
  if (!report.contextDependencies.length) lines.push("- None detected.");
  for (const item of report.contextDependencies) lines.push(`- \`${item.name}\` (${item.kind}, ${item.count} rule reference(s)): ${item.hint}`);
  lines.push("");
  lines.push("## Important behavior gaps");
  lines.push("");
  for (const note of report.behaviorNotes) lines.push(`- ${note}`);
  lines.push("");
  if (report.warnings.length) {
    lines.push("## Warnings");
    lines.push("");
    for (const warning of report.warnings) lines.push(`- ${warning}`);
    lines.push("");
  }
  lines.push("## Preview and verification notes");
  lines.push("");
  lines.push("- The proposed markup is wrapped in a `.cs-tw` container so base/preflight effects stay local. Review whether that wrapper changes layout.");
  lines.push(
    "- Tailwind cascade layers were flattened in source order; selector escaping, media/container conditions, custom properties, and !important declarations are preserved.",
  );
  lines.push("- Test the exported files on a clean page with Tailwind and Preline absent before using them in production.");
  return lines.join("\n");
}

export function validateConversionRename(value) {
  const clean = String(value || "")
    .trim()
    .replace(/^\./, "");
  if (!clean) return { ok: true, value: "" };
  if (!/^[a-zA-Z][a-zA-Z0-9_-]{0,70}$/.test(clean))
    return { ok: false, error: "Use a CSS class name starting with a letter (letters, digits, dashes, underscores)." };
  return { ok: true, value: clean };
}

export function conversionSummary(report) {
  if (!report) return "";
  return `${report.sourcedCount}/${report.utilityCount} utilities sourced · ${report.unresolvedCount} unresolved · ${report.ruleCount} rules`;
}

export { normalizeVariableName };
