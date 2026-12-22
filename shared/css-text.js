const DATA_URL = /^data:(?:image\/(?:png|jpe?g|gif|webp|avif|bmp|svg\+xml)|font\/[a-z0-9.+-]+|application\/font-[a-z0-9.+-]+)[;,]/i;

export function isAllowedDataUrl(url) {
  return DATA_URL.test(String(url).trim());
}

export function resolveResourceUrl(raw, baseUrl) {
  const value = String(raw ?? "").trim();
  if (!value) return "";
  if (value.startsWith("data:")) return value;
  try {
    return baseUrl ? new URL(value, baseUrl).href : value;
  } catch {
    return value;
  }
}

function findAsset(raw, assets, baseUrl) {
  if (!Array.isArray(assets) || assets.length === 0) return null;
  const absolute = resolveResourceUrl(raw, baseUrl);
  return (
    assets.find((asset) => asset.dataUrl && (asset.sourceUrl === absolute || asset.url === absolute || asset.sourceUrl === raw || asset.url === raw)) ?? null
  );
}

function quoteCssUrl(value) {
  return `url("${String(value).replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\a ")}")`;
}

/**
 * Sanitize CSS without loading resources. Removes @import rules and neutralizes
 * disallowed url() values. Assets supplied by the user are embedded as data URLs.
 */
export function sanitizeCssText(css, options = {}) {
  const { assets = [], baseUrl = "", stripRemote = true } = options;
  const source = String(css ?? "");
  const removed = [];
  const replaced = [];
  let output = "";
  let index = 0;

  while (index < source.length) {
    const char = source[index];
    const next = source[index + 1];

    if (char === "/" && next === "*") {
      const end = source.indexOf("*/", index + 2);
      if (end === -1) {
        output += source.slice(index);
        break;
      }
      output += source.slice(index, end + 2);
      index = end + 2;
      continue;
    }

    if (char === '"' || char === "'") {
      let end = index + 1;
      while (end < source.length) {
        if (source[end] === "\\") end += 2;
        else if (source[end] === char) {
          end += 1;
          break;
        } else end += 1;
      }
      output += source.slice(index, end);
      index = end;
      continue;
    }

    if (source.slice(index, index + 7).toLowerCase() === "@import" && !/[\w-]/.test(source[index - 1] ?? "")) {
      let end = index + 7;
      let parens = 0;
      let quote = "";
      while (end < source.length) {
        const c = source[end];
        if (quote) {
          if (c === "\\") end += 1;
          else if (c === quote) quote = "";
        } else if (c === '"' || c === "'") quote = c;
        else if (c === "(") parens += 1;
        else if (c === ")") parens = Math.max(0, parens - 1);
        else if ((c === ";" && parens === 0) || (c === "{" && parens === 0)) break;
        end += 1;
      }
      const statement = source.slice(index, end + (source[end] === ";" ? 1 : 0));
      removed.push({ kind: "import", value: statement.trim() });
      index = end + (source[end] === ";" ? 1 : 0);
      continue;
    }

    if (source.slice(index, index + 4).toLowerCase() === "url(" && !/[\w-]/.test(source[index - 1] ?? "")) {
      let end = index + 4;
      let quote = "";
      while (end < source.length) {
        const c = source[end];
        if (quote) {
          if (c === "\\") end += 2;
          else if (c === quote) {
            quote = "";
            end += 1;
          } else end += 1;
        } else if (c === '"' || c === "'") {
          quote = c;
          end += 1;
        } else if (c === ")") break;
        else end += 1;
      }
      const rawInner = source.slice(index + 4, end).trim();
      const rawUrl = rawInner.replace(/^(['"])(.*)\1$/s, "$2");
      const asset = findAsset(rawUrl, assets, baseUrl);
      if (asset?.dataUrl) {
        replaced.push({ from: rawUrl, to: asset.name || "embedded asset" });
        output += quoteCssUrl(asset.dataUrl);
      } else if (isAllowedDataUrl(rawUrl)) {
        output += `url("${rawUrl.replace(/"/g, '\\"')}")`;
      } else {
        removed.push({ kind: "url", value: rawUrl, resolved: resolveResourceUrl(rawUrl, baseUrl) });
        output += stripRemote ? 'url("data:,")' : `url("${rawUrl.replace(/"/g, '\\"')}")`;
      }
      index = end < source.length ? end + 1 : end;
      continue;
    }

    output += char;
    index += 1;
  }

  return { css: output, removed, replaced };
}

/** Find resource references without changing the CSS. */
export function findCssResources(css, baseUrl = "") {
  const sanitized = sanitizeCssText(css, { baseUrl, stripRemote: false });
  const urls = new Map();
  for (const entry of sanitized.removed) {
    if (entry.kind === "url") {
      const key = entry.value;
      if (!urls.has(key)) urls.set(key, { url: entry.value, resolved: entry.resolved, kind: "url" });
    }
  }
  const withoutComments = String(css ?? "").replace(/\/\*[\s\S]*?\*\//g, "");
  for (const match of withoutComments.matchAll(/@import\s+(?:url\(\s*)?(['"]?)([^'")\s;]+)\1/g)) {
    if (!urls.has(match[2])) urls.set(match[2], { url: match[2], resolved: resolveResourceUrl(match[2], baseUrl), kind: "import" });
  }
  return Array.from(urls.values());
}

/** Escape a value so it can be inserted into a CSS string without closing it. */
export function escapeCssString(value) {
  return String(value ?? "")
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\n/g, "\\a ")
    .replace(/\r/g, "");
}

/** Parse the simple comma-separated lists used by transition and animation longhands. */
export function splitCssList(value) {
  const text = String(value ?? "").trim();
  if (!text) return [];
  const parts = [];
  let current = "";
  let depth = 0;
  let quote = "";
  for (const char of text) {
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
    if (char === "(") depth += 1;
    if (char === ")") depth = Math.max(0, depth - 1);
    if (char === "," && depth === 0) {
      parts.push(current.trim());
      current = "";
      continue;
    }
    current += char;
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

export function parseTimeToMs(token) {
  const match = String(token ?? "")
    .trim()
    .match(/^([+-]?(?:\d+\.?\d*|\.\d+))(ms|s)$/i);
  if (!match) return null;
  return match[2].toLowerCase() === "s" ? Number(match[1]) * 1000 : Number(match[1]);
}

export function formatMs(ms) {
  const value = Math.max(0, Number(ms) || 0);
  return `${Math.round(value)}ms`;
}

/** Read timeline entries from longhand values without expanding shorthand syntax. */
export function buildTransitionModel(computed, declared = {}) {
  const properties = splitCssList(declared.transitionProperty ?? computed.transitionProperty ?? "");
  const durations = splitCssList(declared.transitionDuration ?? computed.transitionDuration ?? "");
  const easings = splitCssList(declared.transitionTimingFunction ?? computed.transitionTimingFunction ?? "");
  const delays = splitCssList(declared.transitionDelay ?? computed.transitionDelay ?? "");
  const count = Math.max(properties.length, durations.length, easings.length, delays.length);
  if (!count || (properties.length === 1 && properties[0] === "none" && durations.every((entry) => parseTimeToMs(entry) === 0))) return [];
  return Array.from({ length: count }, (_, index) => ({
    property: properties[index % Math.max(1, properties.length)] || "all",
    duration: durations[index % Math.max(1, durations.length)] || "0s",
    easing: easings[index % Math.max(1, easings.length)] || "ease",
    delay: delays[index % Math.max(1, delays.length)] || "0s",
  }));
}

export function buildAnimationModel(computed, declared = {}) {
  const names = splitCssList(declared.animationName ?? computed.animationName ?? "");
  if (!names.length || (names.length === 1 && names[0] === "none")) return [];
  const durations = splitCssList(declared.animationDuration ?? computed.animationDuration ?? "");
  const easings = splitCssList(declared.animationTimingFunction ?? computed.animationTimingFunction ?? "");
  const delays = splitCssList(declared.animationDelay ?? computed.animationDelay ?? "");
  const iterations = splitCssList(declared.animationIterationCount ?? computed.animationIterationCount ?? "");
  const directions = splitCssList(declared.animationDirection ?? computed.animationDirection ?? "");
  const fills = splitCssList(declared.animationFillMode ?? computed.animationFillMode ?? "");
  const plays = splitCssList(declared.animationPlayState ?? computed.animationPlayState ?? "");
  const pick = (list, index, fallback) => list[index % Math.max(1, list.length)] || fallback;
  return names.map((name, index) => ({
    name,
    duration: pick(durations, index, "0s"),
    easing: pick(easings, index, "ease"),
    delay: pick(delays, index, "0s"),
    iterations: pick(iterations, index, "1"),
    direction: pick(directions, index, "normal"),
    fill: pick(fills, index, "none"),
    play: pick(plays, index, "running"),
  }));
}

export function serializeTransitionModel(entries) {
  return {
    transitionProperty: entries.map((entry) => entry.property || "all").join(", "),
    transitionDuration: entries.map((entry) => entry.duration || "0s").join(", "),
    transitionTimingFunction: entries.map((entry) => entry.easing || "ease").join(", "),
    transitionDelay: entries.map((entry) => entry.delay || "0s").join(", "),
  };
}

export function serializeAnimationModel(entries) {
  return {
    animationName: entries.map((entry) => entry.name || "none").join(", "),
    animationDuration: entries.map((entry) => entry.duration || "0s").join(", "),
    animationTimingFunction: entries.map((entry) => entry.easing || "ease").join(", "),
    animationDelay: entries.map((entry) => entry.delay || "0s").join(", "),
    animationIterationCount: entries.map((entry) => entry.iterations || "1").join(", "),
    animationDirection: entries.map((entry) => entry.direction || "normal").join(", "),
    animationFillMode: entries.map((entry) => entry.fill || "none").join(", "),
    animationPlayState: entries.map((entry) => entry.play || "running").join(", "),
  };
}
