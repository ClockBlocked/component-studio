import { isSafeCustomProperty } from "./properties.js";

export const VARIABLE_GROUPS = ["color", "spacing", "typography", "radius", "shadow", "motion", "other"];

export function normalizeVariableName(input) {
  const text = String(input ?? "").trim();
  if (!text) return { ok: false, error: "Enter a variable name." };
  const name = text.startsWith("--") ? text : `--${text}`;
  if (!/^--[a-zA-Z0-9_-]+$/.test(name)) return { ok: false, error: "Use letters, digits, dashes, and underscores after --." };
  return { ok: true, name };
}

/** Extract var() references and their fallbacks, respecting strings. */
export function parseVariableReferences(value) {
  const text = String(value ?? "");
  const refs = [];
  let index = 0;
  while (index < text.length) {
    const start = text.indexOf("var(", index);
    if (start === -1) break;
    if (start > 0 && /[\w-]/.test(text[start - 1])) {
      index = start + 4;
      continue;
    }
    let cursor = start + 4;
    let depth = 1;
    let quote = "";
    while (cursor < text.length && depth > 0) {
      const char = text[cursor];
      if (quote) {
        if (char === "\\") cursor += 1;
        else if (char === quote) quote = "";
      } else if (char === '"' || char === "'") quote = char;
      else if (char === "(") depth += 1;
      else if (char === ")") depth -= 1;
      cursor += 1;
    }
    if (depth !== 0) break;
    const inner = text.slice(start + 4, cursor - 1);
    const comma = findTopLevelComma(inner);
    const name = (comma === -1 ? inner : inner.slice(0, comma)).trim();
    const fallback = comma === -1 ? null : inner.slice(comma + 1).trim();
    if (name.startsWith("--")) refs.push({ name, fallback, start, end: cursor, raw: text.slice(start, cursor) });
    index = cursor;
  }
  return refs;
}

function findTopLevelComma(text) {
  let depth = 0;
  let quote = "";
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (quote) {
      if (char === "\\") i += 1;
      else if (char === quote) quote = "";
    } else if (char === '"' || char === "'") quote = char;
    else if (char === "(") depth += 1;
    else if (char === ")") depth -= 1;
    else if (char === "," && depth === 0) return i;
  }
  return -1;
}

/** Rename var(--oldName …) references while preserving strings, comments, and identifiers. */
export function renameVariableReferences(value, oldName, newName) {
  const text = String(value ?? "");
  const refs = parseVariableReferences(text);
  let output = "";
  let position = 0;
  for (const ref of refs) {
    if (ref.name !== oldName) continue;
    const innerStart = ref.start + 4;
    const inner = text.slice(innerStart, ref.end - 1);
    const leading = inner.match(/^\s*/)[0];
    const renamedInner = `${leading}${newName}${inner.slice(leading.length + oldName.length)}`;
    output += text.slice(position, innerStart) + renamedInner;
    position = ref.end - 1;
  }
  return output + text.slice(position);
}

/**
 * Resolve one variable through its dependency graph. Returns cycle/missing
 * details instead of hiding failures behind a substring replacement.
 */
export function resolveVariableValue(name, definitions, trail = []) {
  if (!(name in definitions)) return { ok: false, missing: [name], cycle: null, chain: [...trail, name], value: null };
  if (trail.includes(name)) return { ok: false, missing: [], cycle: [...trail, name], chain: [...trail, name], value: null };
  const raw = definitions[name];
  const refs = parseVariableReferences(raw);
  if (refs.length === 0) return { ok: true, value: raw, missing: [], cycle: null, chain: [...trail, name] };
  let resolvedValue = raw;
  const missing = [];
  for (const ref of refs) {
    const resolved = resolveVariableValue(ref.name, definitions, [...trail, name]);
    if (!resolved.ok) {
      if (resolved.cycle) return resolved;
      if (ref.fallback !== null) {
        resolvedValue = resolvedValue.replace(ref.raw, resolveFallback(ref.fallback, definitions, trail));
        continue;
      }
      missing.push(...resolved.missing);
      continue;
    }
    resolvedValue = resolvedValue.replace(ref.raw, resolved.value);
  }
  if (missing.length) return { ok: false, value: resolvedValue, missing, cycle: null, chain: [...trail, name] };
  return { ok: true, value: resolvedValue, missing: [], cycle: null, chain: [...trail, name] };
}

function resolveFallback(fallback, definitions, trail) {
  let result = fallback;
  for (const ref of parseVariableReferences(fallback)) {
    const nested = resolveVariableValue(ref.name, definitions, [...trail]);
    result = result.replace(ref.raw, nested.ok ? nested.value : (ref.fallback ?? ""));
  }
  return result;
}

/** Analyze variable definitions, their resolved values, and graph problems. */
export function analyzeVariables(variables) {
  const definitions = {};
  for (const variable of variables) definitions[variable.name] = variable.value;
  const results = [];
  const missingSet = new Set();
  const cycles = [];
  for (const variable of variables) {
    const base = resolveVariableValue(variable.name, definitions);
    if (!base.ok) {
      base.missing.forEach((entry) => missingSet.add(entry));
      if (base.cycle) cycles.push({ name: variable.name, cycle: base.cycle });
    }
    let dark = null;
    if (variable.darkValue) {
      const darkDefs = { ...definitions };
      for (const item of variables) if (item.darkValue) darkDefs[item.name] = item.darkValue;
      dark = resolveVariableValue(variable.name, darkDefs);
    }
    const references = parseVariableReferences(variable.value);
    for (const ref of references) if (!(ref.name in definitions)) missingSet.add(ref.name);
    results.push({ ...variable, resolved: base.value, ok: base.ok, missing: base.missing, cycle: base.cycle, resolvedDark: dark?.value ?? null, references });
  }
  return { results, missing: Array.from(missingSet), cycles };
}

function darkDeclarations(variables) {
  return variables
    .filter((variable) => variable.darkValue)
    .map((variable) => `  ${variable.name}: ${variable.darkValue};`)
    .join("\n");
}

/** CSS for the isolated preview. Root-scoped variables are applied to the wrapper only. */
export function buildPreviewVariablesCss(variables) {
  const usable = (variables ?? []).filter((variable) => isSafeCustomProperty(variable.name, variable.value));
  if (!usable.length) return "";
  const base = usable.map((variable) => `  ${variable.name}: ${variable.value};`).join("\n");
  const dark = darkDeclarations(usable);
  let css = `.cs-component {\n${base}\n}\n`;
  if (dark) {
    css += `.dark .cs-component, .cs-component[data-theme="dark"] {\n${dark}\n}\n`;
    css += `@media (prefers-color-scheme: dark) {\n  .cs-component[data-theme="system"] {\n${dark.replace(/^ {2}/gm, "    ")}\n  }\n}\n`;
  }
  return css;
}

/** Production CSS. Root-scoped variables are emitted only when explicitly chosen. */
export function buildExportVariablesCss(variables, options = {}) {
  const usable = (variables ?? []).filter((variable) => isSafeCustomProperty(variable.name, variable.value));
  const rootVars = usable.filter((variable) => variable.scope === "root" && options.includeRoot !== false);
  const componentVars = usable.filter((variable) => variable.scope !== "root");
  const parts = [];
  if (rootVars.length) {
    const base = rootVars.map((variable) => `  ${variable.name}: ${variable.value};`).join("\n");
    parts.push(`:root {\n${base}\n}`);
    const dark = rootVars.filter((variable) => variable.darkValue);
    if (dark.length) {
      parts.push(`.dark, [data-theme="dark"] {\n${dark.map((variable) => `  ${variable.name}: ${variable.darkValue};`).join("\n")}\n}`);
      parts.push(
        `@media (prefers-color-scheme: dark) {\n  [data-theme="system"] {\n${dark.map((variable) => `    ${variable.name}: ${variable.darkValue};`).join("\n")}\n  }\n}`,
      );
    }
  }
  if (componentVars.length) {
    const base = componentVars.map((variable) => `  ${variable.name}: ${variable.value};`).join("\n");
    parts.push(`.cs-component {\n${base}\n}`);
    const dark = componentVars.filter((variable) => variable.darkValue);
    if (dark.length) {
      const decls = dark.map((variable) => `  ${variable.name}: ${variable.darkValue};`).join("\n");
      parts.push(`.dark .cs-component, .cs-component[data-theme="dark"] {\n${decls}\n}`);
      parts.push(`@media (prefers-color-scheme: dark) {\n  .cs-component[data-theme="system"] {\n${decls.replace(/^ {2}/gm, "    ")}\n  }\n}`);
    }
  }
  return parts.join("\n\n");
}

export function variableUsageCount(cssTexts, name) {
  let count = 0;
  for (const css of cssTexts) {
    for (const ref of parseVariableReferences(css)) {
      if (ref.name === name) count += 1;
    }
  }
  return count;
}
