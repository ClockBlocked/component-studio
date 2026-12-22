import { h, clear } from "./dom.js";
import { icon } from "./icons.js";
import { parseTrackList, isSimpleTrack, validateValue, PROPERTY_BY_KEY } from "../properties.js";
import { parseColor, rgbToHex, formatRgb } from "../color.js";

const TRACK_UNITS = ["fr", "px", "%", "rem", "em", "vw", "vh"];
const SIMPLE_TRACK = /^([+-]?(?:\d+\.?\d*|\.\d+))(fr|px|%|rem|em|vw|vh)$/i;

function iconBtn(name, label, onClick, extraClass = "") {
  return h("button", {
    type: "button",
    class: `cs-icon-btn cs-btn-ghost cs-btn-sm ${extraClass}`.trim(),
    "aria-label": label,
    title: label,
    html: icon(name, 14),
    onClick,
  });
}

/* ------------------------------------------------------------------ */
/* Box model                                                           */
/* ------------------------------------------------------------------ */

export function createBoxModel({ marginValues, paddingValues, onChange, disabled = false }) {
  const marginLinked = { value: false };
  const paddingLinked = { value: false };
  const sides = ["Top", "Right", "Bottom", "Left"];
  const marginInputs = {};
  const paddingInputs = {};

  const buildInput = (kind, side, store) => {
    const input = h("input", {
      type: "text",
      class: "cs-input cs-input-sm cs-box-input",
      "aria-label": `${kind} ${side.toLowerCase()}`,
      title: `${kind}-${side.toLowerCase()}`,
      placeholder: "—",
      disabled,
    });
    input.addEventListener("change", () => {
      const value = input.value.trim();
      if (!value) return;
      const linked = kind === "margin" ? marginLinked.value : paddingLinked.value;
      if (linked) {
        for (const target of sides) {
          const targetInput = store[target];
          targetInput.value = value;
          onChange(`${kind}${target}`, value, { coalesceKey: `box-${kind}-${side}`, linked: true });
        }
      } else {
        onChange(`${kind}${side}`, value, { coalesceKey: `box-${kind}-${side}` });
      }
    });
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        input.blur();
      }
    });
    store[side] = input;
    return input;
  };

  for (const side of sides) {
    buildInput("margin", side, marginInputs);
    buildInput("padding", side, paddingInputs);
  }

  const linkButton = (kind, state) => {
    const button = h("button", {
      type: "button",
      class: "cs-chip cs-box-link",
      "aria-pressed": "false",
      title: `Link ${kind} sides`,
      disabled,
      html: `${icon("lock", 12)}<span>Link ${kind}</span>`,
    });
    button.addEventListener("click", () => {
      state.value = !state.value;
      button.setAttribute("aria-pressed", String(state.value));
      button.classList.toggle("is-active", state.value);
    });
    return button;
  };

  const element = h(
    "div",
    { class: "cs-box-widget" },
    h(
      "div",
      { class: "cs-box-model", role: "group", "aria-label": "Box model: margin and padding" },
      h(
        "div",
        { class: "cs-box-layer cs-box-margin" },
        h("span", { class: "cs-box-caption" }, "margin"),
        h("div", { class: "cs-box-cell cs-box-top" }, marginInputs.Top),
        h("div", { class: "cs-box-cell cs-box-left" }, marginInputs.Left),
        h(
          "div",
          { class: "cs-box-core" },
          h(
            "div",
            { class: "cs-box-layer cs-box-padding" },
            h("span", { class: "cs-box-caption" }, "padding"),
            h("div", { class: "cs-box-cell cs-box-top" }, paddingInputs.Top),
            h("div", { class: "cs-box-cell cs-box-left" }, paddingInputs.Left),
            h("div", { class: "cs-box-content" }, "content"),
            h("div", { class: "cs-box-cell cs-box-right" }, paddingInputs.Right),
            h("div", { class: "cs-box-cell cs-box-bottom" }, paddingInputs.Bottom),
          ),
        ),
        h("div", { class: "cs-box-cell cs-box-right" }, marginInputs.Right),
        h("div", { class: "cs-box-cell cs-box-bottom" }, marginInputs.Bottom),
      ),
    ),
    h("div", { class: "cs-box-links" }, linkButton("margin", marginLinked), linkButton("padding", paddingLinked)),
    h("p", { class: "cs-field-hint" }, "Enter values with CSS units. Use auto for automatic margins. Blank fields are not changed."),
  );

  const setValues = (margins = {}, paddings = {}) => {
    for (const side of sides) {
      marginInputs[side].value = margins[`margin${side}`] ?? "";
      paddingInputs[side].value = paddings[`padding${side}`] ?? "";
    }
  };
  return { element, setValues };
}

/* ------------------------------------------------------------------ */
/* Flex preview                                                        */
/* ------------------------------------------------------------------ */

export function createFlexPreview(initial = {}) {
  const bars = [0, 1, 2].map(() => h("span", { class: "cs-flex-bar" }));
  const element = h("div", { class: "cs-flex-preview", "aria-hidden": "true" }, ...bars);
  const set = (values = {}) => {
    const direction = values.flexDirection || "row";
    const justify = values.justifyContent || "flex-start";
    const align = values.alignItems || "stretch";
    const wrap = values.flexWrap || "nowrap";
    element.style.flexDirection = direction;
    element.style.justifyContent = justify;
    element.style.alignItems = align;
    element.style.flexWrap = wrap;
    bars.forEach((bar, index) => {
      bar.style.flex = values[`bar-${index}`] || "0 0 26px";
      bar.style.height = direction.startsWith("column") ? "10px" : "100%";
    });
  };
  set(initial);
  return { element, set };
}

/* ------------------------------------------------------------------ */
/* Grid tracks                                                         */
/* ------------------------------------------------------------------ */

export function createTrackEditor({ definition, value, onChange, disabled = false }) {
  let tokens = [];
  const element = h("div", { class: "cs-track-editor" });
  const emit = (coalesceKey = null) => onChange(definition.key, tokens.length ? tokens.join(" ") : "none", { coalesceKey });

  const render = () => {
    clear(element);
    const source = String(value ?? "").trim();
    const parsed = parseTrackList(source || "none");
    const isComplex = parsed.some((token) => token === "none" || token === "subgrid" || !isSimpleTrack(token) || /minmax|repeat|\[|\]/.test(token));
    if (isComplex) {
      element.appendChild(
        h(
          "p",
          { class: "cs-field-warning" },
          "Complex track syntax is preserved. Use the CSS field below to keep named lines, areas, minmax(), or repeat() unchanged.",
        ),
      );
      element.appendChild(h("div", { class: "cs-token-list" }, ...parsed.map((token) => h("code", { class: "cs-token" }, token))));
      return;
    }
    tokens = parsed;
    if (tokens.length === 0) {
      element.appendChild(h("p", { class: "cs-field-hint" }, "No explicit tracks. Add a track to define a visual grid."));
    }
    tokens.forEach((token, index) => {
      const match = token.match(SIMPLE_TRACK);
      const isAuto = token === "auto";
      const number = h("input", {
        type: "number",
        class: "cs-input cs-input-sm cs-track-number",
        value: match ? match[1] : "",
        step: "0.1",
        disabled: disabled || isAuto,
        "aria-label": `${definition.label} track ${index + 1} size`,
        placeholder: "auto",
      });
      const unit = h(
        "select",
        { class: "cs-select cs-select-sm cs-track-unit", disabled: disabled || isAuto, "aria-label": `${definition.label} track ${index + 1} unit` },
        ...TRACK_UNITS.map((u) => h("option", { value: u, selected: match?.[2]?.toLowerCase() === u }, u)),
      );
      const range = h("input", {
        type: "range",
        class: "cs-track-range",
        min: "0",
        max: match?.[2] === "fr" ? "6" : match?.[2] === "%" ? "100" : "480",
        step: match?.[2] === "fr" ? "0.1" : "1",
        value: match ? match[1] : "1",
        disabled: disabled || isAuto,
        "aria-label": `${definition.label} track ${index + 1} handle`,
      });
      range.addEventListener("input", () => {
        number.value = range.value;
        tokens[index] = `${range.value}${unit.value}`;
        emit(`track-${definition.key}-${index}`);
      });
      number.addEventListener("change", () => {
        const val = number.value.trim();
        if (!val) return;
        tokens[index] = `${val}${unit.value}`;
        range.value = val;
        emit(`track-${definition.key}-${index}`);
      });
      unit.addEventListener("change", () => {
        if (!number.value.trim()) return;
        tokens[index] = `${number.value}${unit.value}`;
        range.max = unit.value === "fr" ? "6" : unit.value === "%" ? "100" : "480";
        emit();
      });
      const move = (delta) => {
        const target = index + delta;
        if (target < 0 || target >= tokens.length) return;
        [tokens[index], tokens[target]] = [tokens[target], tokens[index]];
        emit();
        render();
      };
      element.appendChild(
        h(
          "div",
          { class: "cs-track-row" },
          h("span", { class: "cs-track-index" }, String(index + 1)),
          isAuto ? h("span", { class: "cs-token" }, "auto") : h("div", { class: "cs-track-fields" }, number, unit),
          isAuto ? null : range,
          iconBtn("arrowLeft", "Move track left", () => move(-1)),
          iconBtn("arrowRight", "Move track right", () => move(1)),
          iconBtn("trash", "Remove track", () => {
            tokens.splice(index, 1);
            emit();
            render();
          }),
        ),
      );
    });
    element.appendChild(
      h(
        "div",
        { class: "cs-track-add" },
        h("button", {
          type: "button",
          class: "cs-btn cs-btn-ghost cs-btn-sm",
          disabled,
          html: `${icon("plus", 13)}<span>Add ${definition.axis === "rows" ? "row" : "column"}</span>`,
          onClick: () => {
            tokens.push(definition.axis === "rows" ? "auto" : "1fr");
            emit();
            render();
          },
        }),
      ),
    );
  };
  render();
  return {
    element,
    setValue(next) {
      value = next;
      render();
    },
  };
}

/* ------------------------------------------------------------------ */
/* Shadows                                                             */
/* ------------------------------------------------------------------ */

function splitTopLevel(text, separator = ",") {
  const parts = [];
  let current = "";
  let depth = 0;
  let quote = "";
  for (const char of String(text ?? "")) {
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
    if (char === separator && depth === 0) {
      parts.push(current.trim());
      current = "";
      continue;
    }
    current += char;
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

function splitTopLevelWhitespace(text) {
  const parts = [];
  let current = "";
  let depth = 0;
  let quote = "";
  for (const char of String(text ?? "").trim()) {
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
    if (/\s/.test(char) && depth === 0) {
      if (current) parts.push(current);
      current = "";
      continue;
    }
    current += char;
  }
  if (current) parts.push(current);
  return parts;
}

const LENGTH_TOKEN = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:px|rem|em)$|^0$/i;

function parseShadow(text, allowSpread) {
  const tokens = splitTopLevelWhitespace(text);
  let inset = false;
  if (tokens[0] === "inset") {
    inset = true;
    tokens.shift();
  }
  const lengths = [];
  while (tokens.length > 0 && lengths.length < (allowSpread ? 4 : 3) && LENGTH_TOKEN.test(tokens[0])) {
    lengths.push(tokens.shift());
  }
  while (lengths.length < 2) lengths.push("0px");
  if (allowSpread && lengths.length < 4) lengths.splice(2, 0, lengths[2] ?? "0px");
  const color = tokens.join(" ") || "rgba(0, 0, 0, 0.3)";
  return { inset, x: lengths[0] || "0px", y: lengths[1] || "0px", blur: lengths[2] || "0px", spread: allowSpread ? lengths[3] || "0px" : "", color };
}

export function createShadowEditor({ definition, value, onChange, disabled = false }) {
  const allowSpread = definition.key === "boxShadow";
  const isBox = allowSpread;
  let rows = [];
  let complex = false;
  const element = h("div", { class: "cs-shadow-editor" });
  const source = String(value ?? "").trim();
  const complexPattern = /var\(|calc\(|color-mix\(|repeat\(/;
  if (!source || source === "none") rows = [];
  else if (complexPattern.test(source)) complex = true;
  else {
    const parts = splitTopLevel(source);
    if (
      parts.some(
        (part) => !/^(?:inset\s+)?[+-]?[\d.]|\binset\b/.test(part) && splitTopLevelWhitespace(part).filter((token) => LENGTH_TOKEN.test(token)).length < 2,
      )
    )
      complex = true;
    else rows = parts.map((part) => parseShadow(part, allowSpread));
  }

  const emit = (coalesceKey = null) => {
    if (rows.length === 0) {
      onChange(definition.key, "none", { coalesceKey });
      return;
    }
    const text = rows
      .map((row) => `${row.inset ? "inset " : ""}${row.x} ${row.y} ${row.blur}${allowSpread ? ` ${row.spread || "0px"}` : ""} ${row.color}`)
      .join(", ");
    onChange(definition.key, text, { coalesceKey });
  };

  const field = (placeholder, keyName, label, index) => {
    const input = h("input", { type: "text", class: "cs-input cs-input-sm", value: rows[index][keyName] ?? "", placeholder, "aria-label": label, disabled });
    input.addEventListener("change", () => {
      rows[index][keyName] = input.value.trim() || input.placeholder;
      emit(`shadow-${definition.key}-${index}-${keyName}`);
    });
    return input;
  };

  const render = () => {
    clear(element);
    if (complex) {
      element.appendChild(h("p", { class: "cs-field-warning" }, "This shadow uses a CSS expression. It is preserved exactly; edit it in the CSS field."));
      return;
    }
    rows.forEach((row, index) => {
      const colorValue = parseColor(row.color);
      const swatch = h("input", {
        type: "color",
        class: "cs-swatch",
        value: colorValue ? rgbToHex({ ...colorValue, a: 1 }) : "#000000",
        "aria-label": `Shadow ${index + 1} color picker`,
        disabled,
      });
      swatch.addEventListener("input", () => {
        const old = parseColor(row.color);
        const alpha = old?.a ?? 1;
        row.color = alpha < 0.999 ? formatRgb({ ...parseColor(swatch.value), a: alpha }) : swatch.value;
        emit(`shadow-${definition.key}-${index}-color`);
        render();
      });
      const color = field("rgba(0, 0, 0, 0.3)", "color", `Shadow ${index + 1} color`, index);
      color.addEventListener("change", () => render());
      const inset = h("input", { type: "checkbox", checked: row.inset, disabled: disabled || !isBox });
      inset.addEventListener("change", () => {
        row.inset = inset.checked;
        emit();
      });
      element.appendChild(
        h(
          "div",
          { class: "cs-shadow-row" },
          h(
            "div",
            { class: "cs-shadow-head" },
            h("span", { class: "cs-shadow-index" }, `Shadow ${index + 1}`),
            isBox ? h("label", { class: "cs-switch cs-switch-inline" }, inset, h("span", { class: "cs-switch-track" }), h("span", null, "Inset")) : null,
            iconBtn("arrowUp", "Move shadow up", () => {
              if (index === 0) return;
              [rows[index - 1], rows[index]] = [rows[index], rows[index - 1]];
              emit();
              render();
            }),
            iconBtn("arrowDown", "Move shadow down", () => {
              if (index === rows.length - 1) return;
              [rows[index + 1], rows[index]] = [rows[index], rows[index + 1]];
              emit();
              render();
            }),
            iconBtn("trash", "Remove shadow", () => {
              rows.splice(index, 1);
              emit();
              render();
            }),
          ),
          h(
            "div",
            { class: "cs-shadow-grid" },
            field("0px", "x", `Shadow ${index + 1} offset X`, index),
            field("0px", "y", `Shadow ${index + 1} offset Y`, index),
            field("0px", "blur", `Shadow ${index + 1} blur`, index),
            allowSpread ? field("0px", "spread", `Shadow ${index + 1} spread`, index) : null,
          ),
          h("div", { class: "cs-field-row" }, swatch, color),
        ),
      );
    });
    element.appendChild(
      h("button", {
        type: "button",
        class: "cs-btn cs-btn-ghost cs-btn-sm",
        disabled,
        html: `${icon("plus", 13)}<span>Add shadow</span>`,
        onClick: () => {
          complex = false;
          rows.push({
            inset: false,
            x: "0px",
            y: isBox ? "4px" : "1px",
            blur: isBox ? "12px" : "2px",
            spread: isBox ? "0px" : "",
            color: "rgba(0, 0, 0, 0.25)",
          });
          emit();
          render();
        },
      }),
    );
  };
  render();
  return {
    element,
    setValue(next) {
      value = next;
      rows = [];
      complex = false;
      const text = String(next ?? "").trim();
      if (!text || text === "none") rows = [];
      else if (complexPattern.test(text)) complex = true;
      else rows = splitTopLevel(text).map((part) => parseShadow(part, allowSpread));
      render();
    },
  };
}

/* ------------------------------------------------------------------ */
/* Linear gradient                                                     */
/* ------------------------------------------------------------------ */

function parseColorStop(text) {
  const parts = splitTopLevelWhitespace(text);
  if (parts.length === 0) return { color: "#ffffff", position: "" };
  if (parts.length === 1) return { color: parts[0], position: "" };
  // Color functions can be split into several whitespace tokens; the last token is a position when it is a length or percentage.
  const last = parts[parts.length - 1];
  if (/^[+-]?(?:\d+\.?\d*|\.\d+)(?:%|px|rem|em)$|^0$/.test(last)) {
    return { color: parts.slice(0, -1).join(" "), position: last };
  }
  return { color: parts.join(" "), position: "" };
}

export function createGradientEditor({ value, onChange, disabled = false }) {
  const element = h("div", { class: "cs-gradient-editor" });
  let model = null;
  let complex = false;

  const load = (raw) => {
    const text = String(raw ?? "").trim();
    model = null;
    complex = false;
    if (!text || text === "none") return;
    if (!/^linear-gradient\(/i.test(text) || splitTopLevel(text, ",").length > 1) {
      complex = true;
      return;
    }
    const open = text.indexOf("(");
    const close = text.lastIndexOf(")");
    if (close !== text.length - 1) {
      complex = true;
      return;
    }
    const inner = text.slice(open + 1, close);
    const parts = splitTopLevel(inner);
    if (parts.length < 2) {
      complex = true;
      return;
    }
    let angle = "180deg";
    let stopStart = 0;
    const first = parts[0].trim().toLowerCase();
    const directionMap = {
      "to top": "0deg",
      "to right": "90deg",
      "to bottom": "180deg",
      "to left": "270deg",
      "to top right": "45deg",
      "to bottom right": "135deg",
      "to bottom left": "225deg",
      "to top left": "315deg",
    };
    if (/^[+-]?[\d.]+(?:deg|turn|rad|grad)$/.test(first)) {
      angle = first;
      stopStart = 1;
    } else if (first in directionMap) {
      angle = directionMap[first];
      stopStart = 1;
    } else if (first.startsWith("to ") || first.startsWith("in ") || first.includes("at ")) {
      complex = true;
      return;
    }
    const stops = parts.slice(stopStart).map(parseColorStop);
    if (stops.length < 2) {
      complex = true;
      return;
    }
    model = { angle, stops };
  };
  load(value);

  const emit = (coalesceKey = null) => {
    if (!model) return;
    const text = `linear-gradient(${model.angle}, ${model.stops.map((stop) => `${stop.color}${stop.position ? ` ${stop.position}` : ""}`).join(", ")})`;
    onChange("backgroundImage", text, { coalesceKey });
  };

  const render = () => {
    clear(element);
    if (complex) {
      element.appendChild(
        h(
          "p",
          { class: "cs-field-warning" },
          "Layered backgrounds, radial gradients, or custom expressions are preserved exactly. Use the CSS field to edit them.",
        ),
      );
      return;
    }
    if (!model) {
      element.appendChild(
        h("button", {
          type: "button",
          class: "cs-btn cs-btn-ghost cs-btn-sm",
          disabled,
          html: `${icon("plus", 13)}<span>Add linear gradient</span>`,
          onClick: () => {
            model = {
              angle: "135deg",
              stops: [
                { color: "#7c60ff", position: "0%" },
                { color: "#22d3ee", position: "100%" },
              ],
            };
            emit();
            render();
          },
        }),
      );
      return;
    }
    const angleNumber = Number.parseFloat(model.angle) || 0;
    const angleRange = h("input", { type: "range", min: "0", max: "360", step: "1", value: String(angleNumber), "aria-label": "Gradient angle", disabled });
    const angleInput = h("input", { type: "text", class: "cs-input cs-input-sm", value: model.angle, "aria-label": "Gradient angle CSS", disabled });
    angleRange.addEventListener("input", () => {
      model.angle = `${angleRange.value}deg`;
      angleInput.value = model.angle;
      emit("gradient-angle");
    });
    angleInput.addEventListener("change", () => {
      if (!validateValue("background-image", `linear-gradient(${angleInput.value}, red, blue)`).ok) {
        angleInput.setAttribute("aria-invalid", "true");
        return;
      }
      angleInput.removeAttribute("aria-invalid");
      model.angle = angleInput.value.trim();
      emit();
    });

    const stopsHost = h("div", { class: "cs-gradient-stops" });
    const renderStops = () => {
      clear(stopsHost);
      model.stops.forEach((stop, index) => {
        const color = h("input", {
          type: "text",
          class: "cs-input cs-input-sm",
          value: stop.color,
          "aria-label": `Gradient stop ${index + 1} color`,
          disabled,
        });
        const pos = h("input", {
          type: "text",
          class: "cs-input cs-input-sm cs-gradient-pos",
          value: stop.position,
          placeholder: "0%",
          "aria-label": `Gradient stop ${index + 1} position`,
          disabled,
        });
        color.addEventListener("change", () => {
          if (!validateValue("background-image", `linear-gradient(90deg, ${color.value}, red)`).ok) {
            color.setAttribute("aria-invalid", "true");
            return;
          }
          color.removeAttribute("aria-invalid");
          stop.color = color.value.trim();
          emit();
        });
        pos.addEventListener("change", () => {
          stop.position = pos.value.trim();
          emit();
        });
        stopsHost.appendChild(
          h(
            "div",
            { class: "cs-gradient-stop" },
            color,
            pos,
            iconBtn("trash", "Remove color stop", () => {
              if (model.stops.length <= 2) return;
              model.stops.splice(index, 1);
              emit();
              renderStops();
            }),
          ),
        );
      });
      stopsHost.appendChild(
        h("button", {
          type: "button",
          class: "cs-btn cs-btn-ghost cs-btn-sm",
          disabled,
          html: `${icon("plus", 13)}<span>Add color stop</span>`,
          onClick: () => {
            model.stops.push({ color: "#ffffff", position: "50%" });
            emit();
            renderStops();
          },
        }),
      );
    };
    renderStops();
    element.appendChild(h("div", { class: "cs-gradient-angle" }, angleRange, angleInput));
    element.appendChild(stopsHost);
    element.appendChild(
      h("button", {
        type: "button",
        class: "cs-btn cs-btn-ghost cs-btn-sm",
        disabled,
        html: `${icon("trash", 13)}<span>Remove gradient</span>`,
        onClick: () => {
          model = null;
          onChange("backgroundImage", "none", {});
          render();
        },
      }),
    );
  };
  render();
  return {
    element,
    setValue(next) {
      value = next;
      load(next);
      render();
    },
  };
}

/* ------------------------------------------------------------------ */
/* Transform chain                                                     */
/* ------------------------------------------------------------------ */

function parseTransformChain(text) {
  const source = String(text ?? "").trim();
  if (!source || source === "none") return [];
  const functions = [];
  let index = 0;
  while (index < source.length) {
    while (index < source.length && /\s/.test(source[index])) index += 1;
    if (index >= source.length) break;
    const nameMatch = source.slice(index).match(/^([a-zA-Z][\w-]*)\(/);
    if (!nameMatch) return null;
    const name = nameMatch[1];
    let cursor = index + name.length + 1;
    let depth = 1;
    let quote = "";
    while (cursor < source.length && depth > 0) {
      const char = source[cursor];
      if (quote) {
        if (char === quote) quote = "";
      } else if (char === '"' || char === "'") quote = char;
      else if (char === "(") depth += 1;
      else if (char === ")") depth -= 1;
      cursor += 1;
    }
    if (depth !== 0) return null;
    functions.push({ name, args: source.slice(index + name.length + 1, cursor - 1).trim() });
    index = cursor;
  }
  return functions;
}

const TRANSFORM_DEFS = {
  translate: {
    args: ["x", "y"],
    units: ["px", "%"],
    defaults: ["10px", "0px"],
    ranges: [
      [-200, 200],
      [-200, 200],
    ],
  },
  translateX: { args: ["x"], units: ["px", "%"], defaults: ["10px"], ranges: [[-200, 200]] },
  translateY: { args: ["y"], units: ["px", "%"], defaults: ["10px"], ranges: [[-200, 200]] },
  rotate: { args: ["angle"], units: ["deg", "turn"], defaults: ["0deg"], ranges: [[-360, 360]] },
  scale: {
    args: ["x", "y"],
    units: ["", ""],
    defaults: ["1", "1"],
    ranges: [
      [0.1, 3],
      [0.1, 3],
    ],
  },
  scaleX: { args: ["x"], units: [""], defaults: ["1"], ranges: [[0.1, 3]] },
  scaleY: { args: ["y"], units: [""], defaults: ["1"], ranges: [[0.1, 3]] },
  skew: {
    args: ["x", "y"],
    units: ["deg", "deg"],
    defaults: ["0deg", "0deg"],
    ranges: [
      [-60, 60],
      [-60, 60],
    ],
  },
  skewX: { args: ["x"], units: ["deg"], defaults: ["0deg"], ranges: [[-60, 60]] },
  skewY: { args: ["y"], units: ["deg"], defaults: ["0deg"], ranges: [[-60, 60]] },
};

export function createTransformEditor({ value, onChange, disabled = false }) {
  const element = h("div", { class: "cs-transform-editor" });
  let chain = [];
  let invalid = false;

  const load = (raw) => {
    const parsed = parseTransformChain(raw);
    invalid = parsed === null;
    chain = parsed ?? [];
  };
  load(value);

  const emit = (coalesceKey = null) => {
    if (invalid) return;
    const text = chain.length ? chain.map((fn) => `${fn.name}(${fn.args.join(", ")})`).join(" ") : "none";
    onChange("transform", text, { coalesceKey });
  };

  const render = () => {
    clear(element);
    if (invalid) {
      element.appendChild(
        h(
          "p",
          { class: "cs-field-warning" },
          "This transform expression is preserved exactly because it is not a simple function chain. Edit it in the CSS field or replace it explicitly.",
        ),
      );
      return;
    }
    chain.forEach((fn, index) => {
      const def = TRANSFORM_DEFS[fn.name];
      const row = h("div", { class: "cs-transform-row" });
      row.appendChild(
        h(
          "div",
          { class: "cs-transform-head" },
          h("code", { class: "cs-token" }, fn.name),
          !def ? h("span", { class: "cs-badge" }, "preserved") : null,
          iconBtn("arrowLeft", "Move transform function earlier", () => {
            if (index === 0) return;
            [chain[index - 1], chain[index]] = [chain[index], chain[index - 1]];
            emit();
            render();
          }),
          iconBtn("arrowRight", "Move transform function later", () => {
            if (index === chain.length - 1) return;
            [chain[index + 1], chain[index]] = [chain[index], chain[index + 1]];
            emit();
            render();
          }),
          iconBtn("trash", "Remove transform function", () => {
            chain.splice(index, 1);
            emit();
            render();
          }),
        ),
      );
      if (def) {
        const fields = h("div", { class: "cs-transform-fields" });
        def.args.forEach((argName, argIndex) => {
          const argValue = (fn.args[argIndex] ?? def.defaults[argIndex] ?? "").trim();
          if (argIndex >= fn.args.length) fn.args[argIndex] = argValue;
          const input = h("input", { type: "text", class: "cs-input cs-input-sm", value: argValue, "aria-label": `${fn.name} ${argName}`, disabled });
          const numeric = argValue.match(/^([+-]?(?:\d+\.?\d*|\.\d+))([a-z%]*)$/i);
          const range = h("input", {
            type: "range",
            min: String(def.ranges[argIndex][0]),
            max: String(def.ranges[argIndex][1]),
            step: fn.name.startsWith("scale") ? "0.01" : "1",
            value: numeric ? numeric[1] : def.ranges[argIndex][0],
            disabled: disabled || !numeric,
            "aria-label": `${fn.name} ${argName} slider`,
          });
          range.addEventListener("input", () => {
            const unit = numeric ? numeric[2] : def.units[argIndex];
            fn.args[argIndex] = `${range.value}${unit}`;
            input.value = fn.args[argIndex];
            emit(`transform-${index}-${argIndex}`);
          });
          input.addEventListener("change", () => {
            fn.args[argIndex] = input.value.trim();
            emit();
          });
          fields.appendChild(h("label", { class: "cs-transform-field" }, h("span", null, argName), h("div", { class: "cs-transform-arg" }, range, input)));
        });
        row.appendChild(fields);
      } else {
        row.appendChild(h("p", { class: "cs-field-hint" }, `Function preserved: ${fn.name}(${fn.args.join(", ")})`));
      }
      element.appendChild(row);
    });
    const select = h(
      "select",
      { class: "cs-select cs-select-sm", "aria-label": "Transform function to add", disabled },
      ...Object.keys(TRANSFORM_DEFS).map((name) => h("option", { value: name }, name)),
    );
    element.appendChild(
      h(
        "div",
        { class: "cs-transform-add" },
        select,
        h("button", {
          type: "button",
          class: "cs-btn cs-btn-ghost cs-btn-sm",
          disabled,
          html: `${icon("plus", 13)}<span>Add function</span>`,
          onClick: () => {
            const def = TRANSFORM_DEFS[select.value];
            chain.push({ name: select.value, args: [...def.defaults] });
            emit();
            render();
          },
        }),
        chain.length
          ? h("button", {
              type: "button",
              class: "cs-btn cs-btn-ghost cs-btn-sm",
              disabled,
              html: `${icon("trash", 13)}<span>Replace with none</span>`,
              onClick: () => {
                chain = [];
                emit();
                render();
              },
            })
          : null,
      ),
    );
  };
  render();
  return {
    element,
    setValue(next) {
      value = next;
      load(next);
      render();
    },
  };
}

/* ------------------------------------------------------------------ */
/* Cubic bezier editor                                                 */
/* ------------------------------------------------------------------ */

export function createBezierEditor({ points = [0.25, 0.1, 0.25, 1], onChange, disabled = false }) {
  const state = { points: [...points] };
  const NS = "http://www.w3.org/2000/svg";
  const size = 180;
  const pad = 14;
  const scale = (value, axis) => pad + value * (size - pad * 2);
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", `0 0 ${size} ${size}`);
  svg.setAttribute("class", "cs-bezier-svg");
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", "Cubic bezier curve editor. Use the numeric fields for keyboard editing.");
  const grid = document.createElementNS(NS, "g");
  grid.setAttribute("class", "cs-bezier-grid");
  for (const value of [0, 0.25, 0.5, 0.75, 1]) {
    for (const axis of ["x", "y"]) {
      const line = document.createElementNS(NS, "line");
      if (axis === "x") {
        line.setAttribute("x1", scale(value));
        line.setAttribute("x2", scale(value));
        line.setAttribute("y1", pad);
        line.setAttribute("y2", size - pad);
      } else {
        line.setAttribute("y1", scale(value));
        line.setAttribute("y2", scale(value));
        line.setAttribute("x1", pad);
        line.setAttribute("x2", size - pad);
      }
      grid.appendChild(line);
    }
  }
  const curve = document.createElementNS(NS, "path");
  curve.setAttribute("class", "cs-bezier-curve");
  const line1 = document.createElementNS(NS, "line");
  const line2 = document.createElementNS(NS, "line");
  line1.setAttribute("class", "cs-bezier-handle-line");
  line2.setAttribute("class", "cs-bezier-handle-line");
  const handle1 = document.createElementNS(NS, "circle");
  const handle2 = document.createElementNS(NS, "circle");
  for (const [handle, name] of [
    [handle1, "1"],
    [handle2, "2"],
  ]) {
    handle.setAttribute("r", "7");
    handle.setAttribute("class", "cs-bezier-handle");
    handle.setAttribute("tabindex", "-1");
    handle.dataset.handle = name;
  }
  svg.append(grid, line1, line2, curve, handle1, handle2);

  const fields = [0, 1, 2, 3].map((index) => {
    const input = h("input", {
      type: "number",
      class: "cs-input cs-input-sm",
      step: "0.01",
      min: index % 2 === 0 ? "0" : "-2",
      max: index % 2 === 0 ? "1" : "2",
      value: String(state.points[index]),
      disabled,
      "aria-label": `Bezier point ${index + 1}`,
    });
    input.addEventListener("input", () => {
      const value = Number(input.value);
      if (Number.isNaN(value)) return;
      if (index % 2 === 0) state.points[index] = Math.min(1, Math.max(0, value));
      else state.points[index] = Math.min(3, Math.max(-2, value));
      draw();
      onChange([...state.points]);
    });
    return input;
  });

  const draw = () => {
    const [x1, y1, x2, y2] = state.points;
    curve.setAttribute("d", `M ${scale(0)} ${scale(1)} C ${scale(x1)} ${scale(1 - y1)} ${scale(x2)} ${scale(1 - y2)} ${scale(1)} ${scale(0)}`);
    handle1.setAttribute("cx", scale(x1));
    handle1.setAttribute("cy", scale(1 - y1));
    handle2.setAttribute("cx", scale(x2));
    handle2.setAttribute("cy", scale(1 - y2));
    line1.setAttribute("x1", scale(0));
    line1.setAttribute("y1", scale(1));
    line1.setAttribute("x2", scale(x1));
    line1.setAttribute("y2", scale(1 - y1));
    line2.setAttribute("x1", scale(1));
    line2.setAttribute("y1", scale(0));
    line2.setAttribute("x2", scale(x2));
    line2.setAttribute("y2", scale(1 - y2));
  };

  let dragging = null;
  const pointerMove = (event) => {
    if (!dragging || disabled) return;
    const rect = svg.getBoundingClientRect();
    const x = (event.clientX - rect.left) / rect.width;
    const y = (event.clientY - rect.top) / rect.height;
    const px = Math.min(1, Math.max(0, (x * size - pad) / (size - pad * 2)));
    const py = Math.min(3, Math.max(-2, 1 - (y * size - pad) / (size - pad * 2)));
    if (dragging === 1) {
      state.points[0] = px;
      state.points[1] = py;
      fields[0].value = px.toFixed(2);
      fields[1].value = py.toFixed(2);
    } else {
      state.points[2] = px;
      state.points[3] = py;
      fields[2].value = px.toFixed(2);
      fields[3].value = py.toFixed(2);
    }
    draw();
    onChange([...state.points]);
  };
  const pointerUp = () => {
    dragging = null;
    window.removeEventListener("pointermove", pointerMove);
    window.removeEventListener("pointerup", pointerUp);
  };
  for (const [handle, index] of [
    [handle1, 1],
    [handle2, 2],
  ]) {
    handle.addEventListener("pointerdown", (event) => {
      if (disabled) return;
      event.preventDefault();
      dragging = index;
      window.addEventListener("pointermove", pointerMove);
      window.addEventListener("pointerup", pointerUp);
    });
  }
  draw();

  const presets = h(
    "select",
    { class: "cs-select cs-select-sm", "aria-label": "Easing preset", disabled },
    h("option", { value: "" }, "Preset…"),
    h("option", { value: "linear" }, "linear"),
    h("option", { value: "ease" }, "ease"),
    h("option", { value: "ease-in" }, "ease-in"),
    h("option", { value: "ease-out" }, "ease-out"),
    h("option", { value: "ease-in-out" }, "ease-in-out"),
  );
  const presetPoints = {
    linear: [0, 0, 1, 1],
    ease: [0.25, 0.1, 0.25, 1],
    "ease-in": [0.42, 0, 1, 1],
    "ease-out": [0, 0, 0.58, 1],
    "ease-in-out": [0.42, 0, 0.58, 1],
  };
  presets.addEventListener("change", () => {
    if (!presetPoints[presets.value]) return;
    state.points = [...presetPoints[presets.value]];
    fields.forEach((input, index) => {
      input.value = String(state.points[index]);
    });
    draw();
    onChange([...state.points]);
  });

  const element = h(
    "div",
    { class: "cs-bezier-editor" },
    h("div", { class: "cs-bezier-visual" }, svg),
    h(
      "div",
      { class: "cs-bezier-controls" },
      h(
        "div",
        { class: "cs-bezier-fields" },
        h("label", null, h("span", null, "P1 x"), fields[0]),
        h("label", null, h("span", null, "P1 y"), fields[1]),
        h("label", null, h("span", null, "P2 x"), fields[2]),
        h("label", null, h("span", null, "P2 y"), fields[3]),
      ),
      presets,
      h("p", { class: "cs-field-hint" }, "Drag the violet handles or type exact values. x stays between 0 and 1."),
    ),
  );
  return { element, getValue: () => [...state.points] };
}
