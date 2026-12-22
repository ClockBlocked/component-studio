import postcss from "postcss";
import { PROPERTY_DEFS, PROPERTY_BY_KEY, PROPERTY_BY_CSS, SHORTHAND_CHILDREN, GLOBAL_KEYWORDS, validateValue } from "./properties.js";
import { selectorInfo, uniqueSelector } from "./selector.js";
import { buildDomTree, nodeLabel } from "./markup.js";
import { parseVariableReferences, resolveVariableValue } from "./variables.js";
import { extractPalette } from "./palette.js";
import { buildAnimationModel, buildTransitionModel } from "./css-text.js";

export const INHERITED_KEYS = new Set([
  "color",
  "fontFamily",
  "fontWeight",
  "fontStyle",
  "fontSize",
  "lineHeight",
  "letterSpacing",
  "wordSpacing",
  "textAlign",
  "textTransform",
  "whiteSpace",
  "overflowWrap",
  "wordBreak",
  "visibility",
]);

const DYNAMIC_PSEUDO =
  /:(?:hover|focus-visible|focus-within|focus|active|visited|disabled|checked|indeterminate|target|open|placeholder-shown|user-invalid|user-valid|link|any-link|enabled|optional|required|read-only|read-write|autofill)\b/g;
const PSEUDO_ELEMENT = /::(before|after|marker|placeholder|first-line|first-letter|selection|file-selector-button|backdrop)\b/;
const STATE_PSEUDO = /:(hover|focus-visible|focus-within|focus|active|disabled|checked)\b/;
const FORM_DISABLEABLE = new Set(["button", "input", "select", "textarea", "option", "optgroup", "fieldset"]);
const FOCUSABLE_SELECTOR = "a[href], button, input, select, textarea, [tabindex], [contenteditable='true'], summary";
const FALLBACK_STYLES = {
  "::before": [
    "content",
    "display",
    "position",
    "color",
    "background-color",
    "width",
    "height",
    "font-size",
    "font-weight",
    "margin",
    "padding",
    "border-radius",
  ],
  "::after": [
    "content",
    "display",
    "position",
    "color",
    "background-color",
    "width",
    "height",
    "font-size",
    "font-weight",
    "margin",
    "padding",
    "border-radius",
  ],
  "::marker": ["content", "color", "font-size", "font-weight"],
  "::placeholder": ["color", "opacity", "font-style", "font-weight"],
};

export function splitSelectorList(selector) {
  const parts = [];
  let current = "";
  let depth = 0;
  let quote = "";
  for (const char of selector) {
    if (quote) {
      current += char;
      if (char === quote) quote = "";
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      current += char;
      continue;
    }
    if (char === "(" || char === "[") depth += 1;
    if (char === ")" || char === "]") depth = Math.max(0, depth - 1);
    if (char === "," && depth === 0) {
      if (current.trim()) parts.push(current.trim());
      current = "";
      continue;
    }
    current += char;
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

/** Specificity approximation that handles :where(), :is(), :not(), and :has(). */
export function selectorSpecificity(selector) {
  let a = 0;
  let b = 0;
  let c = 0;
  let index = 0;
  const text = String(selector).replace(/:where\(([^()]|\([^()]*\))*\)/g, "");
  const consumeParens = (start) => {
    let depth = 0;
    let quote = "";
    for (let i = start; i < text.length; i += 1) {
      const char = text[i];
      if (quote) {
        if (char === quote) quote = "";
      } else if (char === '"' || char === "'") quote = char;
      else if (char === "(") depth += 1;
      else if (char === ")") {
        depth -= 1;
        if (depth === 0) return i;
      }
    }
    return text.length - 1;
  };
  while (index < text.length) {
    const char = text[index];
    if (char === "#") {
      a += 1;
      index += 1;
      while (index < text.length && /[\w\\-]/.test(text[index])) index += 1;
      continue;
    }
    if (char === ".") {
      b += 1;
      index += 1;
      while (index < text.length && /[\w\\-]/.test(text[index])) index += 1;
      continue;
    }
    if (char === "[") {
      b += 1;
      let depth = 0;
      let quote = "";
      while (index < text.length) {
        const current = text[index];
        if (quote) {
          if (current === quote) quote = "";
        } else if (current === '"' || current === "'") quote = current;
        else if (current === "[") depth += 1;
        else if (current === "]") {
          depth -= 1;
          if (depth === 0) {
            index += 1;
            break;
          }
        }
        index += 1;
      }
      continue;
    }
    if (char === ":") {
      const doubleColon = text[index + 1] === ":";
      index += doubleColon ? 2 : 1;
      const nameMatch = text.slice(index).match(/^[\w-]+/);
      const name = nameMatch?.[0] ?? "";
      index += name.length;
      if (text[index] === "(") {
        const end = consumeParens(index);
        const inner = text.slice(index + 1, end);
        if (!["where"].includes(name)) {
          if (["is", "not", "has"].includes(name)) {
            const best = splitSelectorList(inner)
              .map(selectorSpecificity)
              .sort((x, y) => y[0] - x[0] || y[1] - x[1] || y[2] - x[2])[0] ?? [0, 0, 0];
            a += best[0];
            b += best[1];
            c += best[2];
          } else if (["nth-child", "nth-last-child"].includes(name)) {
            b += 1;
            const of = inner.match(/\bof\s+(.+)$/s);
            if (of) {
              const best = splitSelectorList(of[1])
                .map(selectorSpecificity)
                .sort((x, y) => y[0] - x[0] || y[1] - x[1] || y[2] - x[2])[0] ?? [0, 0, 0];
              a += best[0];
              b += best[1];
              c += best[2];
            }
          } else {
            b += 1;
          }
        }
        index = end + 1;
      } else if (doubleColon || ["before", "after", "first-line", "first-letter"].includes(name)) c += 1;
      else b += 1;
      continue;
    }
    if (char === "*" || char === ">" || char === "+" || char === "~" || /\s/.test(char) || char === "|") {
      index += 1;
      continue;
    }
    if (/[a-zA-Z_\\]/.test(char)) {
      c += 1;
      index += 1;
      while (index < text.length && /[\w\\-]/.test(text[index])) index += 1;
      continue;
    }
    index += 1;
  }
  return [a, b, c];
}

function specificityCompare(x, y) {
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
}

export function collectStyleSheets(target) {
  const doc = target.ownerDocument;
  const win = doc.defaultView;
  const sheets = [];
  const inaccessible = [];
  const addSheet = (sheet, meta) => {
    if (!sheet) return;
    if (sheets.some((entry) => entry.sheet === sheet)) return;
    try {
      // Accessing cssRules is the access check; a cross-origin sheet throws.
      const rules = sheet.cssRules;
      sheets.push({ sheet, rules, ...meta });
    } catch {
      inaccessible.push({ href: sheet.href || meta.label || "stylesheet", label: meta.label || "Cross-origin stylesheet" });
    }
  };
  Array.from(doc.styleSheets ?? []).forEach((sheet, index) => {
    const owner = sheet.ownerNode;
    const label = sheet.href || (owner?.id ? `#${owner.id}` : owner?.tagName === "STYLE" ? `style[${index}]` : `stylesheet[${index}]`);
    addSheet(sheet, { kind: owner?.tagName === "STYLE" ? "style" : "stylesheet", href: sheet.href || "", label });
  });
  Array.from(doc.adoptedStyleSheets ?? []).forEach((sheet, index) => addSheet(sheet, { kind: "adopted", href: "", label: `adoptedStyleSheets[${index}]` }));
  const rootNode = target.getRootNode();
  if (typeof ShadowRoot !== "undefined" && rootNode instanceof ShadowRoot) {
    Array.from(rootNode.styleSheets ?? rootNode.adoptedStyleSheets ?? []).forEach((sheet, index) => {
      addSheet(sheet, { kind: "shadow", href: sheet.href || "", label: `shadowRoot.styleSheets[${index}]` });
    });
    Array.from(rootNode.adoptedStyleSheets ?? []).forEach((sheet, index) =>
      addSheet(sheet, { kind: "shadow-adopted", href: "", label: `shadowRoot.adoptedStyleSheets[${index}]` }),
    );
  }
  return { sheets, inaccessible, win, doc };
}

/** Walk accessible CSSOM rules with media/supports/layer/container context. */
export function walkCssRules(sheets, win, visitor) {
  const evaluate = (condition, type) => {
    try {
      if (type === "media") return win.matchMedia(condition).matches;
      if (type === "supports") return typeof CSS !== "undefined" && CSS.supports(condition);
    } catch {
      return true;
    }
    return true;
  };
  const visit = (rules, context, source, parentSelectors = null) => {
    if (!rules) return;
    for (let index = 0; index < rules.length; index += 1) {
      const rule = rules[index];
      const order = context.orderCounter.next();
      if (rule.type === 1 || (typeof CSSStyleRule !== "undefined" && rule instanceof CSSStyleRule)) {
        const rawSelectors = splitSelectorList(rule.selectorText ?? "");
        const selectors = parentSelectors ? resolveNestedSelectors(parentSelectors, rawSelectors) : rawSelectors;
        const declarations = readDeclarations(rule.style);
        const entry = {
          selectors,
          declarations,
          source,
          order,
          conditions: [...context.conditions],
          layer: context.layer,
          active: context.active,
          uncertain: context.uncertain,
          cssText: rule.cssText,
        };
        visitor(entry);
        if (rule.cssRules?.length) visit(rule.cssRules, { ...context, conditions: [...context.conditions] }, source, selectors);
        continue;
      }
      const grouping = groupingType(rule);
      if (grouping) {
        const conditionText = rule.conditionText ?? rule.name ?? "";
        const conditions = [...context.conditions];
        let active = context.active;
        let uncertain = context.uncertain;
        let layer = context.layer;
        if (grouping === "media") {
          conditions.push(`@media ${conditionText}`);
          active = active && evaluate(conditionText, "media");
        } else if (grouping === "supports") {
          conditions.push(`@supports ${conditionText}`);
          active = active && evaluate(conditionText, "supports");
        } else if (grouping === "layer") {
          layer = context.layer ? `${context.layer}.${conditionText || "anonymous"}` : conditionText || "anonymous";
        } else if (grouping === "container") {
          conditions.push(`@container ${conditionText}`);
          uncertain = true;
        }
        visit(rule.cssRules, { ...context, conditions, active, uncertain, layer }, source, parentSelectors);
        continue;
      }
      if (rule.type === 7 || (typeof CSSKeyframesRule !== "undefined" && rule instanceof CSSKeyframesRule)) {
        visitor({ kind: "keyframes", name: rule.name, cssText: rule.cssText, source, conditions: [...context.conditions], active: context.active, order });
      } else if (rule.type === 10 || (typeof CSSPropertyRule !== "undefined" && rule instanceof CSSPropertyRule)) {
        visitor({
          kind: "property",
          name: rule.name,
          cssText: rule.cssText,
          syntax: rule.syntax,
          initialValue: rule.initialValue,
          inherits: rule.inherits,
          source,
          conditions: [...context.conditions],
          active: context.active,
          order,
        });
      } else if (rule.type === 3) {
        visitor({ kind: "import", cssText: rule.cssText, source, order });
      }
    }
  };
  const orderCounter = {
    value: 0,
    next() {
      return this.value++;
    },
  };
  for (const entry of sheets) {
    const source = { kind: entry.kind, href: entry.href, label: entry.label };
    visit(entry.rules, { conditions: [], active: true, uncertain: false, layer: null, orderCounter }, source, null);
  }
  return orderCounter.value;
}

function groupingType(rule) {
  try {
    if (typeof CSSMediaRule !== "undefined" && rule instanceof CSSMediaRule) return "media";
    if (typeof CSSSupportsRule !== "undefined" && rule instanceof CSSSupportsRule) return "supports";
    if (typeof CSSLayerBlockRule !== "undefined" && rule instanceof CSSLayerBlockRule) return "layer";
    if (typeof CSSContainerRule !== "undefined" && rule instanceof CSSContainerRule) return "container";
    if (typeof CSSScopeRule !== "undefined" && rule instanceof CSSScopeRule) return "scope";
  } catch {
    return null;
  }
  return null;
}

function resolveNestedSelectors(parents, children) {
  const result = [];
  for (const parent of parents) {
    for (const child of children) {
      if (child.includes("&")) result.push(child.replace(/&/g, parent));
      else if (/^[>+~]/.test(child)) result.push(`${parent} ${child}`);
      else result.push(`${parent} ${child}`);
    }
  }
  return result;
}

function readDeclarations(style) {
  const declarations = [];
  if (!style) return declarations;
  // CSSOM iteration expands shorthands and returns empty strings for values that
  // contain var(). Parse the serialized declaration block instead so authored
  // shorthands, units and expressions are preserved exactly.
  const text = typeof style.cssText === "string" ? style.cssText : "";
  if (text.trim()) {
    try {
      const root = postcss.parse(`x{${text}}`, { from: undefined });
      root.first?.each((node) => {
        if (node.type === "decl" && node.prop) declarations.push({ property: node.prop, value: node.value.trim(), important: Boolean(node.important) });
      });
      if (declarations.length) return declarations;
    } catch {
      declarations.length = 0;
    }
  }
  for (let i = 0; i < style.length; i += 1) {
    const property = style[i];
    const value = style.getPropertyValue(property).trim();
    if (value) declarations.push({ property, value, important: style.getPropertyPriority(property) === "important" });
  }
  return declarations;
}

function stripPseudoElement(selector) {
  return selector.replace(/::(?:before|after|marker|placeholder|first-line|first-letter|selection|file-selector-button|backdrop)\b/g, "").trim();
}

function stripDynamicPseudos(selector) {
  let previous = "";
  let current = selector;
  for (let i = 0; i < 4 && current !== previous; i += 1) {
    previous = current;
    current = current.replace(DYNAMIC_PSEUDO, "");
  }
  return current.trim();
}

function safeMatches(element, selector) {
  try {
    return element.matches(selector);
  } catch {
    return false;
  }
}

function potentialMatch(element, selector) {
  const cleaned = stripDynamicPseudos(stripPseudoElement(selector));
  if (!cleaned) return false;
  if (safeMatches(element, cleaned)) return true;
  // For selectors that require an ancestor outside the captured subtree, test the final compound.
  const parts = splitComplexSelector(cleaned);
  return parts.length > 1 ? safeMatches(element, parts[parts.length - 1]) : false;
}

function splitComplexSelector(selector) {
  const parts = [];
  let current = "";
  let depth = 0;
  for (let i = 0; i < selector.length; i += 1) {
    const char = selector[i];
    if (char === "(" || char === "[") depth += 1;
    if (char === ")" || char === "]") depth = Math.max(0, depth - 1);
    if (depth === 0 && (char === ">" || char === "+" || char === "~" || /\s/.test(char))) {
      if (current.trim()) parts.push(current.trim());
      current = "";
      continue;
    }
    current += char;
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

function pseudoOf(selector) {
  const match = selector.match(PSEUDO_ELEMENT);
  return match ? `::${match[1]}` : null;
}

function expandDeclarations(doc, property, value, important) {
  if (property.startsWith("--")) return [{ key: property, css: property, value }];
  const direct = PROPERTY_BY_CSS[property];
  if (direct) return [{ key: direct.key, css: direct.css, value }];
  const children = SHORTHAND_CHILDREN[property];
  if (!children) return [];
  try {
    const dummy = doc.createElement("div");
    dummy.style.setProperty(property, value, important ? "important" : "");
    return children
      .map((key) => {
        const definition = PROPERTY_BY_KEY[key];
        const longhand = dummy.style.getPropertyValue(definition.css).trim();
        return longhand ? { key, css: definition.css, value: longhand } : null;
      })
      .filter(Boolean);
  } catch {
    return [];
  }
}

function collectCustomDefinitions(doc, rules) {
  const definitions = {};
  for (const rule of rules) {
    for (const declaration of rule.declarations ?? []) {
      if (declaration.property.startsWith("--")) {
        const expands = expandDeclarations(doc, declaration.property, declaration.value, declaration.important);
        for (const item of expands) definitions[item.key] = item.value;
      } else {
        // Nested var() references inside normal declarations are handled by getComputedStyle.
      }
    }
  }
  return definitions;
}

function resolveCascade(target, doc, win, activeRules) {
  const map = new Map();
  let uncertainLayers = false;
  let order = 0;
  const consider = (candidate) => {
    const existing = map.get(candidate.key);
    const wins =
      !existing ||
      Number(candidate.important) > Number(existing.important) ||
      (candidate.important === existing.important &&
        (Number(candidate.inline) > Number(existing.inline) ||
          (candidate.inline === existing.inline &&
            (specificityCompare(candidate.specificity, existing.specificity) > 0 ||
              (specificityCompare(candidate.specificity, existing.specificity) === 0 && candidate.order >= existing.order)))));
    if (wins) map.set(candidate.key, candidate);
  };

  for (const declaration of readDeclarations(target.style)) {
    const expand = [];
    if (declaration.property.startsWith("--")) expand.push({ key: declaration.property, css: declaration.property, value: declaration.value });
    else for (const item of expandDeclarations(doc, declaration.property, declaration.value, declaration.important)) expand.push(item);
    for (const item of expand) {
      consider({
        key: item.key,
        css: item.css,
        value: item.value,
        important: declaration.important,
        inline: true,
        specificity: [1, 0, 0],
        order: Number.MAX_SAFE_INTEGER,
        origin: "inline",
        source: "element.style",
        selector: "element.style",
        conditions: [],
        layer: null,
      });
    }
  }

  for (const rule of activeRules) {
    if (rule.layer) uncertainLayers = true;
    for (const declaration of rule.declarations) {
      for (const item of expandDeclarations(doc, declaration.property, declaration.value, declaration.important)) {
        consider({
          key: item.key,
          css: item.css,
          value: item.value,
          important: declaration.important,
          inline: false,
          specificity: rule.specificity,
          order,
          origin: "rule",
          source: rule.source.label,
          selector: rule.selector,
          conditions: rule.conditions,
          layer: rule.layer,
        });
      }
      order += 1;
    }
  }
  return { map, uncertainLayers };
}

function computedValue(win, element, css, pseudo = null) {
  return win.getComputedStyle(element, pseudo).getPropertyValue(css).trim();
}

function stackingHints(target, win, parent) {
  const style = win.getComputedStyle(target);
  const parentStyle = parent ? win.getComputedStyle(parent) : null;
  const hints = [];
  if (style.position !== "static" && style.zIndex !== "auto")
    hints.push(`Creates a stacking context: position ${style.position} with z-index ${style.zIndex}.`);
  if (style.position !== "static" && style.zIndex === "auto") hints.push(`z-index is ignored while position is ${style.position} and z-index is auto.`);
  if (style.position === "static" && style.zIndex !== "auto")
    hints.push("z-index is ignored on static elements. Set position to relative, absolute, fixed, or sticky.");
  if (style.transform !== "none") hints.push("A transform creates a stacking context and a containing block for fixed descendants.");
  if (Number(style.opacity) < 1) hints.push("Opacity below 1 creates a stacking context.");
  if (style.isolation === "isolate") hints.push("isolation: isolate creates a stacking context.");
  if (style.filter !== "none" || style.backdropFilter !== "none") hints.push("A filter creates a stacking context.");
  if (parentStyle && /flex|grid/.test(parentStyle.display) && style.zIndex !== "auto")
    hints.push("As a flex or grid item, z-index applies even when position is static.");
  if (["absolute", "fixed"].includes(style.position)) {
    const containing = style.position === "fixed" ? "the viewport unless an ancestor has transform/filter/contain" : nearestPositionedAncestor(parent);
    hints.push(`Containing block: ${containing}.`);
  }
  if (style.position === "sticky") hints.push("Sticky positioning needs a non-auto offset (top, right, bottom, or left) and a scroll container.");
  return hints;
}

function nearestPositionedAncestor(parent) {
  let current = parent;
  let depth = 1;
  while (current && current.nodeType === 1) {
    const style = current.getComputedStyle ? current.getComputedStyle(current) : null;
    void style;
    if (current !== parent) {
      // ownerDocument defaultView is only available through getComputedStyle calls with the element.
    }
    current = current.parentElement;
    depth += 1;
    if (depth > 0) break;
  }
  return "nearest positioned ancestor, or the initial containing block";
}

function buildAncestors(target) {
  const ancestors = [];
  let current = target.parentElement;
  while (current) {
    ancestors.unshift({
      selector: uniqueSelector(current),
      label: nodeLabel({ tag: current.localName, id: current.id, classes: Array.from(current.classList ?? []) }),
      tag: current.localName,
      id: current.id || "",
      classes: Array.from(current.classList ?? []),
    });
    if (current === current.ownerDocument.documentElement) break;
    current = current.parentElement;
  }
  return ancestors;
}

function collectStateInfo(target, doc, win, potentialRules) {
  const tag = target.localName;
  const type = (target.getAttribute("type") || "text").toLowerCase();
  const disabledable = FORM_DISABLEABLE.has(tag);
  const checkable = tag === "option" || (tag === "input" && ["checkbox", "radio"].includes(type));
  const focusable = (() => {
    try {
      return target.matches(FOCUSABLE_SELECTOR);
    } catch {
      return false;
    }
  })();
  const hasFocusableDescendant = Boolean(target.querySelector?.(FOCUSABLE_SELECTOR));
  const states = {
    default: { available: true, observed: true, reason: "", rules: [] },
    hover: {
      available: true,
      observed: false,
      simulated: true,
      reason: "Simulated in the isolated preview; real pointer hover is not triggered by scripts.",
      rules: [],
    },
    focus: {
      available: focusable,
      observed: false,
      simulated: true,
      reason: focusable ? "" : "This element is not focusable. It can still match :focus-through descendants.",
      rules: [],
    },
    "focus-visible": { available: focusable, observed: false, simulated: true, reason: focusable ? "" : "This element is not keyboard focusable.", rules: [] },
    active: { available: true, observed: false, simulated: true, reason: "", rules: [] },
    disabled: {
      available: disabledable,
      observed: false,
      simulated: true,
      reason: disabledable ? "" : "Only form controls and fieldsets support :disabled.",
      rules: [],
    },
    checked: {
      available: checkable,
      observed: false,
      simulated: true,
      reason: checkable ? "" : "Only checkboxes, radios, and options support :checked.",
      rules: [],
    },
    "focus-within": {
      available: focusable || hasFocusableDescendant,
      observed: false,
      simulated: true,
      reason: focusable || hasFocusableDescendant ? "" : "This element contains no focusable descendants.",
      rules: [],
    },
  };
  for (const rule of potentialRules) {
    for (const selector of rule.selectors) {
      const match = selector.match(STATE_PSEUDO);
      if (!match) continue;
      const state = match[1];
      if (states[state]) states[state].rules.push({ selector, source: rule.source.label });
    }
  }
  return {
    states: Object.fromEntries(Object.entries(states).map(([name, value]) => [name, { name, ...value, rules: value.rules.slice(0, 12) }])),
    focusable,
    checkable,
    disabledable,
  };
}

/**
 * Inspect one element using CSSOM rules, computed styles, and layout.
 * Accessible stylesheet limits are reported; the function does not guess rule text.
 */
export function inspectElement(target, options = {}) {
  const doc = target.ownerDocument;
  const win = doc.defaultView;
  const maxRules = options.maxRules ?? 1800;
  const maxTreeNodes = options.maxTreeNodes ?? 1500;
  const { sheets, inaccessible } = collectStyleSheets(target);
  const activeStyleRules = [];
  const pseudoStyleRules = [];
  const keyframes = [];
  const propertyRules = [];
  const imports = [];
  let totalRules = 0;

  walkCssRules(sheets, win, (entry) => {
    totalRules += 1;
    if (entry.kind === "keyframes") {
      if (entry.active) keyframes.push({ name: entry.name, cssText: entry.cssText, source: entry.source.label, conditions: entry.conditions });
      return;
    }
    if (entry.kind === "property") {
      if (entry.active)
        propertyRules.push({ name: entry.name, syntax: entry.syntax, initialValue: entry.initialValue, inherits: entry.inherits, source: entry.source.label });
      return;
    }
    if (entry.kind === "import") {
      imports.push(entry.cssText);
      return;
    }
    if (!entry.active) return;
    for (const selector of entry.selectors) {
      const pseudo = pseudoOf(selector);
      const baseSelector = stripPseudoElement(selector);
      if (!baseSelector || !safeMatches(target, baseSelector)) continue;
      const rule = { ...entry, selector, specificity: selectorSpecificity(baseSelector), pseudo };
      if (pseudo) pseudoStyleRules.push(rule);
      else activeStyleRules.push(rule);
    }
  });

  const potentialRules = [];
  const seenPotential = new Set();
  walkCssRules(sheets, win, (entry) => {
    if (entry.kind || !entry.active) return;
    if (potentialRules.length >= 1400) return;
    for (const selector of entry.selectors) {
      const dynamic = STATE_PSEUDO.test(selector);
      if (!dynamic) continue;
      if (potentialMatch(target, selector)) {
        const key = `${selector}|${entry.source.label}`;
        if (!seenPotential.has(key)) {
          seenPotential.add(key);
          potentialRules.push({ selectors: [selector], source: entry.source, declarations: entry.declarations, conditions: entry.conditions });
        }
      }
    }
  });

  activeStyleRules.sort((a, b) => a.order - b.order);
  const { map: cascade, uncertainLayers } = resolveCascade(target, doc, win, activeStyleRules);
  const computedStyle = win.getComputedStyle(target);
  const parent = target.parentElement;
  const parentStyle = parent ? win.getComputedStyle(parent) : null;
  const parentComputed = parent
    ? Object.fromEntries(PROPERTY_DEFS.map((definition) => [definition.key, parentStyle.getPropertyValue(definition.css).trim()]))
    : {};

  const declared = {};
  const computed = {};
  const origins = {};
  for (const definition of PROPERTY_DEFS) {
    const resolved = computedStyle.getPropertyValue(definition.css).trim();
    computed[definition.key] = resolved;
    const winner = cascade.get(definition.key);
    if (winner) {
      declared[definition.key] = winner.value;
      origins[definition.key] = {
        origin: winner.origin,
        source: winner.source,
        selector: winner.selector,
        conditions: winner.conditions,
        layer: winner.layer,
        important: winner.important,
      };
    } else if (INHERITED_KEYS.has(definition.key) && parent && parentComputed[definition.key] && parentComputed[definition.key] !== resolved) {
      declared[definition.key] = parentComputed[definition.key];
      origins[definition.key] = { origin: "inherited", source: "parent element", selector: null, conditions: [], important: false };
    } else {
      declared[definition.key] = resolved;
      origins[definition.key] = { origin: "resolved", source: "getComputedStyle", selector: null, conditions: [], important: false };
    }
  }

  const inline = {};
  for (const declaration of readDeclarations(target.style)) inline[declaration.property] = { value: declaration.value, important: declaration.important };

  const customNames = new Set();
  for (const declaration of readDeclarations(target.style)) if (declaration.property.startsWith("--")) customNames.add(declaration.property);
  for (const rule of activeStyleRules) {
    for (const declaration of rule.declarations) {
      if (declaration.property.startsWith("--")) customNames.add(declaration.property);
      else for (const ref of parseVariableReferences(declaration.value)) customNames.add(ref.name);
    }
  }
  for (const [key, entry] of cascade) if (key.startsWith("--")) customNames.add(key);

  const definitions = collectCustomDefinitions(doc, activeStyleRules);
  for (const name of customNames) {
    const computedVal = computedStyle.getPropertyValue(name).trim();
    if (!definitions[name] && computedVal) definitions[name] = computedVal;
  }
  const variables = Array.from(customNames)
    .slice(0, 80)
    .map((name) => {
      const winner = cascade.get(name);
      const value = computedStyle.getPropertyValue(name).trim();
      const resolved = resolveVariableValue(name, definitions);
      return {
        name,
        value,
        declared: winner?.value ?? null,
        origin: inline[name] ? "inline" : winner ? "rule" : "inherited or resolved",
        source: winner?.source ?? null,
        fallback: parseVariableReferences(winner?.value ?? "").find((ref) => ref.name === name)?.fallback ?? null,
        chain: resolved.chain,
        cycle: resolved.cycle,
        missing: resolved.missing,
      };
    });

  const matchedRules = activeStyleRules.slice(0, 90).map((rule) => ({
    selector: rule.selector,
    declarations: rule.declarations,
    specificity: rule.specificity,
    source: rule.source.label,
    sourceKind: rule.source.kind,
    href: rule.source.href,
    conditions: rule.conditions,
    layer: rule.layer ?? null,
    uncertain: rule.uncertain,
  }));

  const pseudoElements = {};
  for (const pseudo of ["::before", "::after", "::marker", "::placeholder"]) {
    let pseudoStyle;
    try {
      pseudoStyle = win.getComputedStyle(target, pseudo);
    } catch {
      continue;
    }
    const content = pseudoStyle.content;
    const rules = pseudoStyleRules.filter((rule) => rule.pseudo === pseudo);
    if ((!content || content === "none" || content === "normal") && rules.length === 0) continue;
    const keys = FALLBACK_STYLES[pseudo] ?? FALLBACK_STYLES["::before"];
    pseudoElements[pseudo] = {
      content,
      computed: Object.fromEntries(keys.map((prop) => [prop, pseudoStyle.getPropertyValue(prop).trim()])),
      rules: rules
        .slice(0, 20)
        .map((rule) => ({ selector: rule.selector, declarations: rule.declarations, source: rule.source.label, conditions: rule.conditions })),
    };
  }

  const rect = target.getBoundingClientRect();
  const style = computedStyle;
  const rotated = style.transform && style.transform !== "none";
  const rootForTree = (() => {
    const rootNode = target.getRootNode();
    if (typeof ShadowRoot !== "undefined" && rootNode instanceof ShadowRoot) return rootNode;
    return doc.body ?? doc.documentElement;
  })();
  const tree = buildDomTree(rootForTree, { maxNodes: maxTreeNodes, selectedElement: target });

  const selector = selectorInfo(target);
  const docStyles = {
    display: style.display,
    position: style.position,
    boxSizing: style.boxSizing,
    color: style.color,
    backgroundColor: style.backgroundColor,
    fontFamily: style.fontFamily,
    fontSize: style.fontSize,
    lineHeight: style.lineHeight,
    margin: style.margin,
    padding: style.padding,
    border: style.border,
  };

  const declaredKeys = PROPERTY_DEFS.map((definition) => {
    const winner = cascade.get(definition.key);
    return winner ? { key: definition.key, value: winner.value, origin: origins[definition.key] } : null;
  }).filter(Boolean);

  const parentContext = parent
    ? {
        tag: parent.localName,
        label: nodeLabel({ tag: parent.localName, id: parent.id, classes: Array.from(parent.classList ?? []) }),
        selector: uniqueSelector(parent),
        display: parentStyle.display,
        flexDirection: parentStyle.flexDirection,
        flexWrap: parentStyle.flexWrap,
        justifyContent: parentStyle.justifyContent,
        alignItems: parentStyle.alignItems,
        gridTemplateColumns: parentStyle.gridTemplateColumns,
        rowGap: parentStyle.rowGap,
        columnGap: parentStyle.columnGap,
        backgroundColor: parentStyle.backgroundColor,
        backgroundImage: parentStyle.backgroundImage,
        isFlex: /flex/.test(parentStyle.display),
        isGrid: /grid/.test(parentStyle.display),
      }
    : null;

  const declarationsByProp = {};
  for (const [key, entry] of cascade) declarationsByProp[key] = entry.value;

  const transitions = buildTransitionModel(computedStyle, declarationsByProp);
  const animations = buildAnimationModel(computedStyle, declarationsByProp);
  const animationNames = new Set(animations.map((entry) => entry.name));
  const transitionNames = new Set(transitions.map((entry) => entry.property).filter((name) => name !== "none"));

  const fontFamily = style.fontFamily;
  const fontCheck = fontFamily
    .split(",")
    .map((family) => family.trim().replace(/^['"]|['"]$/g, ""))
    .filter(Boolean)
    .map((family) => {
      let available;
      try {
        available = doc.fonts?.check?.(`16px "${family.replace(/"/g, '\\"')}"`) ?? null;
      } catch {
        available = null;
      }
      return { family, available };
    });

  const rootNode = target.getRootNode();
  const shadow = typeof ShadowRoot !== "undefined" && rootNode instanceof ShadowRoot;

  return {
    info: {
      tag: target.localName,
      id: target.id || "",
      classes: Array.from(target.classList ?? []),
      attributes: Array.from(target.attributes)
        .filter((attr) => !["class", "style", "id"].includes(attr.name) && !attr.name.startsWith("data-cs-") && attr.name.toLowerCase() !== "value")
        .slice(0, 24)
        .map((attr) => ({ name: attr.name, value: attr.value.slice(0, 140) })),
      textPreview: (() => {
        const text = (target.textContent ?? "").replace(/\s+/g, " ").trim();
        return text.length > 80 ? `${text.slice(0, 79)}…` : text;
      })(),
      selector: selector.selector,
      fragile: selector.fragile,
      shadowBoundary: Boolean(shadow),
      shadowHost: shadow ? selectorInfo(rootNode.host).selector : null,
      closedOrOpenShadowNote:
        !shadow && target.localName.includes("-") && !target.shadowRoot
          ? "This custom element exposes no open shadow root. Studio can inspect the host only."
          : null,
      domPath: buildAncestors(target).concat([
        {
          selector: selector.selector,
          label: nodeLabel({ tag: target.localName, id: target.id, classes: Array.from(target.classList ?? []) }),
          tag: target.localName,
          id: target.id || "",
          classes: Array.from(target.classList ?? []),
          current: true,
        },
      ]),
    },
    rect: {
      x: Math.round(rect.x * 100) / 100,
      y: Math.round(rect.y * 100) / 100,
      width: Math.round(rect.width * 100) / 100,
      height: Math.round(rect.height * 100) / 100,
      top: rect.top,
      right: rect.right,
      bottom: rect.bottom,
      left: rect.left,
    },
    transformedBounds: Boolean(rotated),
    computed,
    computedStyleShort: docStyles,
    declared,
    origins,
    declaredKeys,
    inlineStyle: inline,
    matchedRules,
    pseudoRules: pseudoStyleRules.slice(0, 40).map((rule) => ({
      selector: rule.selector,
      pseudo: rule.pseudo,
      declarations: rule.declarations,
      source: rule.source.label,
      conditions: rule.conditions,
    })),
    pseudoElements,
    cascade: { uncertainLayers, propertyOrderUncertain: uncertainLayers || activeStyleRules.some((rule) => rule.uncertain) },
    variables,
    customPropertyDefaults: Object.fromEntries(
      Object.entries(definitions)
        .filter(([name]) => name.startsWith("--"))
        .slice(0, 120),
    ),
    parentContext,
    stackingHints: stackingHints(target, win, parent),
    states: collectStateInfo(target, doc, win, potentialRules),
    motion: {
      transitions,
      animations,
      keyframes: keyframes.slice(0, 24),
      propertyRules: propertyRules.slice(0, 40),
      unusedKeyframes: keyframes
        .filter((entry) => !animationNames.has(entry.name))
        .map((entry) => entry.name)
        .slice(0, 12),
      unusedTransitions: transitions.filter((entry) => !transitionNames.has(entry.property)),
      reducedMotion: (() => {
        try {
          return win.matchMedia("(prefers-reduced-motion: reduce)").matches;
        } catch {
          return false;
        }
      })(),
    },
    fonts: fontCheck,
    palette: extractPalette(target, { window: win, maxNodes: 350 }),
    sheetInfo: {
      accessible: sheets.length,
      inaccessible,
      totalRules,
      truncated: totalRules > maxRules,
      note: "Rules come from accessible CSSOM rules and matched selectors. Source locations, layer precedence, container-query activation, and unreadable cross-origin rules may be unavailable.",
      inlineOnly: sheets.length === 0 && Object.keys(inline).length > 0,
    },
    page: {
      title: doc.title,
      url: `${doc.location?.origin ?? ""}${doc.location?.pathname ?? ""}`,
      viewport: { width: win.innerWidth, height: win.innerHeight },
      devicePixelRatio: win.devicePixelRatio,
      rootFontSize: parseFloat(win.getComputedStyle(doc.documentElement).fontSize) || 16,
      parentFontSize: parent ? parseFloat(parentStyle.fontSize) || 16 : 16,
    },
    tree: { nodes: tree.nodes, count: tree.count, truncated: tree.truncated },
    shadowRootInfo: shadow ? { boundary: "open", hostSelector: selectorInfo(rootNode.host).selector } : null,
  };
}

export function inspectPseudoElement(target, pseudo, options = {}) {
  const doc = target.ownerDocument;
  const win = doc.defaultView;
  const style = win.getComputedStyle(target, pseudo);
  const base = inspectElement(target, { ...options, maxTreeNodes: 10 });
  return {
    ...base,
    pseudo,
    computed: { ...base.computed, display: style.display, color: style.color, backgroundColor: style.backgroundColor, content: style.content },
  };
}

/** Inspect the live preview document for the workspace using the same canonical inspector. */
export function inspectWorkspaceElement(previewElement) {
  return inspectElement(previewElement, { maxRules: 900, maxTreeNodes: 1200 });
}

export function isValidKeyword(value) {
  return GLOBAL_KEYWORDS.includes(String(value).trim());
}

export function checkStyleSupport(property, value) {
  return validateValue(property, value);
}

export { PROPERTY_DEFS };
