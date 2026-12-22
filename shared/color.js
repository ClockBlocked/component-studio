const NAMED = {
  transparent: [0, 0, 0, 0],
  black: [0, 0, 0, 1],
  white: [255, 255, 255, 1],
  red: [255, 0, 0, 1],
  green: [0, 128, 0, 1],
  blue: [0, 0, 255, 1],
  yellow: [255, 255, 0, 1],
  orange: [255, 165, 0, 1],
  purple: [128, 0, 128, 1],
  gray: [128, 128, 128, 1],
  grey: [128, 128, 128, 1],
  silver: [192, 192, 192, 1],
  navy: [0, 0, 128, 1],
  teal: [0, 128, 128, 1],
  maroon: [128, 0, 0, 1],
  olive: [128, 128, 0, 1],
  lime: [0, 255, 0, 1],
  aqua: [0, 255, 255, 1],
  cyan: [0, 255, 255, 1],
  fuchsia: [255, 0, 255, 1],
  magenta: [255, 0, 255, 1],
  pink: [255, 192, 203, 1],
  brown: [165, 42, 42, 1],
  gold: [255, 215, 0, 1],
  indigo: [75, 0, 130, 1],
  violet: [238, 130, 238, 1],
  coral: [255, 127, 80, 1],
  crimson: [220, 20, 60, 1],
  rebeccapurple: [102, 51, 153, 1],
  tomato: [255, 99, 71, 1],
  salmon: [250, 128, 114, 1],
  khaki: [240, 230, 140, 1],
  whitesmoke: [245, 245, 245, 1],
  gainsboro: [220, 220, 220, 1],
  darkslategray: [47, 79, 79, 1],
  slategray: [112, 128, 144, 1],
  steelblue: [70, 130, 180, 1],
  royalblue: [65, 105, 225, 1],
  dodgerblue: [30, 144, 255, 1],
  skyblue: [135, 206, 235, 1],
  mintcream: [245, 255, 250, 1],
};

const clamp = (value, min = 0, max = 1) => Math.min(max, Math.max(min, value));
const round = (value, places = 4) => Number(value.toFixed(places));

function hueToRgb(p, q, t) {
  let value = t;
  if (value < 0) value += 1;
  if (value > 1) value -= 1;
  if (value < 1 / 6) return p + (q - p) * 6 * value;
  if (value < 1 / 2) return q;
  if (value < 2 / 3) return p + (q - p) * (2 / 3 - value) * 6;
  return p;
}

function hslToRgb(h, s, l) {
  const hue = (((h % 360) + 360) % 360) / 360;
  const sat = clamp(s);
  const light = clamp(l);
  if (sat === 0) return [light, light, light];
  const q = light < 0.5 ? light * (1 + sat) : light + sat - light * sat;
  const p = 2 * light - q;
  return [hueToRgb(p, q, hue + 1 / 3), hueToRgb(p, q, hue), hueToRgb(p, q, hue - 1 / 3)];
}

export function rgbToHsl(r, g, b) {
  const [rn, gn, bn] = [r / 255, g / 255, b / 255];
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h;
  if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0);
  else if (max === gn) h = (bn - rn) / d + 2;
  else h = (rn - gn) / d + 4;
  return [h * 60, s, l];
}

export function rgbToOklch(r, g, b) {
  const linear = (channel) => {
    const value = channel / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  const [lr, lg, lb] = [linear(r), linear(g), linear(b)];
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  const okL = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const okA = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const okB = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  const c = Math.hypot(okA, okB);
  const h = c < 1e-6 ? 0 : ((Math.atan2(okB, okA) * 180) / Math.PI + 360) % 360;
  return [okL, c, h];
}

function oklchToRgb(okL, okC, okH) {
  const hRad = (okH * Math.PI) / 180;
  const a = okC * Math.cos(hRad);
  const b = okC * Math.sin(hRad);
  const l = (okL + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (okL - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (okL - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const lr = 4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s;
  const lg = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s;
  const lb = -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s;
  const encode = (value) => (value <= 0.0031308 ? 12.92 * value : 1.055 * Math.max(0, value) ** (1 / 2.4) - 0.055);
  const channels = [lr, lg, lb].map((value) => encode(value) * 255);
  const outOfGamut = [lr, lg, lb].some((value) => value < -0.0005 || value > 1.0005);
  return { rgb: channels.map((value) => Math.round(clamp(value, 0, 255))), outOfGamut };
}

function parseAlpha(token) {
  if (token === undefined) return 1;
  const text = String(token).trim();
  if (text.endsWith("%")) return clamp(parseFloat(text) / 100);
  return clamp(parseFloat(text));
}

function parseHue(token) {
  const text = String(token).trim().toLowerCase();
  const value = parseFloat(text);
  if (Number.isNaN(value)) return NaN;
  if (text.endsWith("rad")) return (value * 180) / Math.PI;
  if (text.endsWith("turn")) return value * 360;
  if (text.endsWith("grad")) return value * 0.9;
  return value;
}

function commaArgs(body) {
  return body.split(/[,\s/]+/).filter(Boolean);
}

/** Parse a CSS color into RGBA channels. Returns null for unsupported or relative colors. */
export function parseColor(input) {
  if (typeof input !== "string") return null;
  const text = input.trim().toLowerCase();
  if (!text) return null;
  if (NAMED[text]) {
    const [r, g, b, a] = NAMED[text];
    return { r, g, b, a };
  }
  if (text === "currentcolor") return null;
  if (text.startsWith("#")) {
    const hex = text.slice(1);
    if (/^[0-9a-f]{3,4}$/.test(hex)) {
      const [r, g, b, a = "f"] = hex.split("").map((char) => char + char);
      return { r: parseInt(r, 16), g: parseInt(g, 16), b: parseInt(b, 16), a: parseInt(a, 16) / 255 };
    }
    if (/^[0-9a-f]{6,8}$/.test(hex)) {
      return {
        r: parseInt(hex.slice(0, 2), 16),
        g: parseInt(hex.slice(2, 4), 16),
        b: parseInt(hex.slice(4, 6), 16),
        a: hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1,
      };
    }
    return null;
  }
  const rgbMatch = text.match(/^rgba?\((.*)\)$/);
  if (rgbMatch) {
    const parts = commaArgs(rgbMatch[1]);
    if (parts.length < 3) return null;
    const channel = (part) => (part.endsWith("%") ? clamp(parseFloat(part) / 100) * 255 : clamp(parseFloat(part), 0, 255));
    const [r, g, b] = parts.slice(0, 3).map(channel);
    const a = parts.length > 3 ? parseAlpha(parts[3]) : 1;
    if ([r, g, b, a].some(Number.isNaN)) return null;
    return { r: Math.round(r), g: Math.round(g), b: Math.round(b), a };
  }
  const hslMatch = text.match(/^hsla?\((.*)\)$/);
  if (hslMatch) {
    const parts = commaArgs(hslMatch[1]);
    if (parts.length < 3) return null;
    const h = parseHue(parts[0]);
    const s = parseFloat(parts[1]) / 100;
    const l = parseFloat(parts[2]) / 100;
    const a = parts.length > 3 ? parseAlpha(parts[3]) : 1;
    if ([h, s, l, a].some(Number.isNaN)) return null;
    const [r, g, b] = hslToRgb(h, s, l).map((value) => Math.round(value * 255));
    return { r, g, b, a };
  }
  const okMatch = text.match(/^oklch\((.*)\)$/);
  if (okMatch) {
    const parts = commaArgs(okMatch[1].replace(/\s*\/\s*/g, " / "));
    const slashParts = okMatch[1].split("/");
    const left = commaArgs(slashParts[0]);
    const alphaToken = slashParts[1]?.trim();
    if (left.length < 3) return null;
    const rawL = left[0].endsWith("%") ? parseFloat(left[0]) / 100 : parseFloat(left[0]);
    const c = left[1].endsWith("%") ? (parseFloat(left[1]) / 100) * 0.4 : parseFloat(left[1]);
    const h = parseHue(left[2]);
    const a = parseAlpha(alphaToken);
    if ([rawL, c, h, a].some(Number.isNaN)) return null;
    const { rgb, outOfGamut } = oklchToRgb(rawL, c, h);
    return { r: rgb[0], g: rgb[1], b: rgb[2], a, outOfGamut };
  }
  return null;
}

/** Resolve a color string using the browser canvas when the input is a named color outside our table. */
export function parseColorWithCanvas(input, doc = globalThis.document) {
  const direct = parseColor(input);
  if (direct || !doc) return direct;
  try {
    const canvas = doc.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    context.clearRect(0, 0, 1, 1);
    context.fillStyle = "#010203";
    context.fillStyle = input;
    if (context.fillStyle === "#010203" && input.trim().toLowerCase() !== "#010203") return null;
    context.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = context.getImageData(0, 0, 1, 1).data;
    return { r, g, b, a: a / 255 };
  } catch {
    return null;
  }
}

const toHexByte = (value) =>
  Math.round(clamp(value, 0, 255))
    .toString(16)
    .padStart(2, "0");

export function rgbToHex({ r, g, b, a = 1 }) {
  const base = `#${toHexByte(r)}${toHexByte(g)}${toHexByte(b)}`;
  return a >= 0.999 ? base : `${base}${toHexByte(a * 255)}`;
}

export function formatRgb({ r, g, b, a = 1 }, legacy = false) {
  const alpha = round(clamp(a), 3);
  if (legacy)
    return alpha >= 0.999
      ? `rgb(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)})`
      : `rgba(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)}, ${alpha})`;
  return alpha >= 0.999 ? `rgb(${Math.round(r)} ${Math.round(g)} ${Math.round(b)})` : `rgb(${Math.round(r)} ${Math.round(g)} ${Math.round(b)} / ${alpha})`;
}

export function formatHsl(color) {
  const { r, g, b, a = 1 } = color;
  const [h, s, l] = rgbToHsl(r, g, b);
  const alpha = round(clamp(a), 3);
  return alpha >= 0.999
    ? `hsl(${round(h, 1)} ${round(s * 100, 1)}% ${round(l * 100, 1)}%)`
    : `hsl(${round(h, 1)} ${round(s * 100, 1)}% ${round(l * 100, 1)}% / ${alpha})`;
}

export function formatOklch(color) {
  const { r, g, b, a = 1 } = color;
  const [l, c, h] = rgbToOklch(r, g, b);
  const alpha = round(clamp(a), 3);
  return alpha >= 0.999
    ? `oklch(${round(l * 100, 2)}% ${round(c, 4)} ${round(h, 1)})`
    : `oklch(${round(l * 100, 2)}% ${round(c, 4)} ${round(h, 1)} / ${alpha})`;
}

export function withAlpha(color, alpha) {
  return { ...color, a: clamp(alpha) };
}

export function blendOver(foreground, background) {
  const a = foreground.a ?? 1;
  const bgA = background.a ?? 1;
  const outA = a + bgA * (1 - a);
  if (outA === 0) return { r: 0, g: 0, b: 0, a: 0 };
  return {
    r: (foreground.r * a + background.r * bgA * (1 - a)) / outA,
    g: (foreground.g * a + background.g * bgA * (1 - a)) / outA,
    b: (foreground.b * a + background.b * bgA * (1 - a)) / outA,
    a: outA,
  };
}

export function relativeLuminance({ r, g, b }) {
  const linear = (channel) => {
    const value = channel / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

export function contrastRatio(foreground, background) {
  const composite = blendOver(foreground, background);
  const l1 = relativeLuminance(composite);
  const l2 = relativeLuminance(background.a >= 0.999 ? background : { r: 255, g: 255, b: 255 });
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

export function contrastLabel(ratio) {
  if (ratio >= 7) return "AAA";
  if (ratio >= 4.5) return "AA";
  if (ratio >= 3) return "AA large";
  return "Below AA";
}

/** Suggest a readable foreground by moving lightness in HSL. */
export function suggestAccessibleColor(foreground, background, target = 4.5) {
  if (!foreground || !background) return null;
  if (contrastRatio(foreground, background) >= target) return foreground;
  const [h, s, l] = rgbToHsl(foreground.r, foreground.g, foreground.b);
  let best = null;
  for (const direction of [-1, 1]) {
    for (let step = 1; step <= 100; step += 1) {
      const nextL = clamp(l + direction * step * 0.01);
      const [r, g, b] = hslToRgb(h, s, nextL).map((value) => Math.round(value * 255));
      const candidate = { r, g, b, a: foreground.a ?? 1 };
      const ratio = contrastRatio(candidate, background);
      if (ratio >= target) {
        if (!best || Math.abs(nextL - l) < Math.abs(best.l - l)) best = { ...candidate, l: nextL, ratio };
        break;
      }
    }
  }
  return best;
}

export function niceColorLabel(input) {
  const parsed = parseColor(input);
  return parsed ? rgbToHex(parsed) : String(input ?? "").trim();
}
