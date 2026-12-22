import { parseColor, rgbToHex, formatRgb } from "./color.js";

const COLOR_TOKEN = /(?:#[0-9a-f]{3,8}\b|rgba?\([^)]*\)|hsla?\([^)]*\)|oklch\([^)]*\))/gi;

export function extractColorsFromText(value) {
  if (!value || value === "none") return [];
  const tokens = String(value).match(COLOR_TOKEN) ?? [];
  return tokens.map((token) => parseColor(token)).filter(Boolean);
}

function sampleLabel(element) {
  const tag = element.localName || "element";
  const classes = Array.from(element.classList ?? []).slice(0, 2);
  return `${tag}${classes.length ? `.${classes.join(".")}` : ""}`;
}

/**
 * Extract a ranked, exact palette from an element and its descendants.
 * Near-duplicate clusters keep every exact value available.
 */
export function extractPalette(root, options = {}) {
  const win = options.window ?? root.ownerDocument?.defaultView ?? globalThis.window;
  const maxNodes = options.maxNodes ?? 600;
  const entries = new Map();
  let scanned = 0;
  let truncated = false;

  const add = (raw, role, element) => {
    const color = typeof raw === "string" ? parseColor(raw) : raw;
    if (!color || (color.a ?? 1) === 0) return;
    const key = rgbToHex(color).toLowerCase();
    let entry = entries.get(key);
    if (!entry) {
      entry = { value: key, rgba: formatRgb(color), count: 0, roles: new Set(), samples: [] };
      entries.set(key, entry);
    }
    entry.count += 1;
    entry.roles.add(role);
    const label = sampleLabel(element);
    if (entry.samples.length < 3 && !entry.samples.includes(label)) entry.samples.push(label);
  };

  const queue = [root];
  while (queue.length) {
    const element = queue.shift();
    if (!element || element.nodeType !== 1) continue;
    if (scanned >= maxNodes) {
      truncated = true;
      break;
    }
    scanned += 1;
    if (element.matches?.("[data-cs-overlay], script, style")) continue;
    const style = win.getComputedStyle(element);
    add(style.color, "text", element);
    add(style.backgroundColor, "background", element);
    for (const side of ["Top", "Right", "Bottom", "Left"]) {
      if (parseFloat(style[`border${side}Width`]) > 0 && style[`border${side}Style`] !== "none") add(style[`border${side}Color`], "border", element);
    }
    for (const color of extractColorsFromText(style.boxShadow)) add(color, "shadow", element);
    for (const color of extractColorsFromText(style.backgroundImage)) add(color, "gradient", element);
    if (element instanceof win.SVGElement) {
      add(style.fill, "svg-fill", element);
      add(style.stroke, "svg-stroke", element);
    }
    const inline = element.getAttribute?.("style") ?? "";
    for (const match of inline.matchAll(/(--[a-zA-Z0-9_-]+)\s*:\s*([^;]+)/g)) {
      const resolved = style.getPropertyValue(match[1]).trim() || match[2].trim();
      if (parseColor(resolved)) add(resolved, "variable", element);
    }
    for (const child of Array.from(element.children)) queue.push(child);
  }

  const colors = Array.from(entries.values())
    .map((entry) => ({ ...entry, roles: Array.from(entry.roles).sort() }))
    .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value));

  const clusters = [];
  const used = new Set();
  for (const color of colors) {
    if (used.has(color.value)) continue;
    const parsed = parseColor(color.value);
    const group = [color.value];
    used.add(color.value);
    for (const other of colors) {
      if (used.has(other.value)) continue;
      const candidate = parseColor(other.value);
      if (Math.abs(candidate.a - parsed.a) > 0.08) continue;
      const distance = Math.hypot(candidate.r - parsed.r, candidate.g - parsed.g, candidate.b - parsed.b);
      if (distance <= 14) {
        group.push(other.value);
        used.add(other.value);
      }
    }
    clusters.push({ representative: color.value, colors: group });
  }

  return { colors, clusters, scanned, truncated };
}

/** Build a compact palette string list for empty-state copy or export notes. */
export function paletteToText(colors) {
  return colors.map((entry) => `${entry.value} (${entry.count})`).join("\n");
}
