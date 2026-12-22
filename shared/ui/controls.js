import { h, clear } from "./dom.js";
import { icon } from "./icons.js";
import { PROPERTY_BY_KEY, GLOBAL_KEYWORDS, validateValue, convertLength, isSimpleTrack } from "../properties.js";
import {
  parseColor,
  parseColorWithCanvas,
  rgbToHex,
  formatRgb,
  formatHsl,
  formatOklch,
  contrastRatio,
  contrastLabel,
  suggestAccessibleColor,
  withAlpha,
} from "../color.js";
import { createTrackEditor, createShadowEditor, createGradientEditor, createTransformEditor } from "./composites.js";

let controlCounter = 0;

function splitNumeric(value) {
  const text = String(value ?? "").trim();
  const match = text.match(/^([+-]?(?:\d+\.?\d*|\.\d+))([a-zA-Z%]*)$/);
  if (match) return { number: match[1], unit: match[2] };
  return { number: "", unit: "", keyword: text };
}

function swatchStyle(color) {
  if (!color) return "background: transparent";
  return `background-color: ${color}`;
}

export class PropertyControl {
  constructor(options) {
    this.definition = options.definition;
    this.value = String(options.value ?? "");
    this.meta = { ...(options.meta ?? {}) };
    this.context = options.context ?? {};
    this.onChange = options.onChange;
    this.onReset = options.onReset ?? (() => {});
    this.disabled = Boolean(options.disabled);
    this.priority = options.priority ?? "normal";
    this.id = options.id ?? `cs-prop-${this.definition.key}-${++controlCounter}`;
    this._internal = false;
    this._composite = null;
    this._colorTools = null;
    this._colorToolsOpen = false;
    this._lastError = null;
    this._suggestion = null;
    this._build();
    this._buildVisual();
    this._refreshMeta();
    this._syncVisual(this.value, true);
  }

  get element() {
    return this.root;
  }

  _build() {
    const def = this.definition;
    this.label = h("label", { for: this.id, html: `${icon(this._iconFor(def), 13)} <span>${def.label}</span>` });
    this.originBadge = h("span", { class: "cs-field-origin" });
    this.modifiedDot = h("span", { class: "cs-field-modified-dot", hidden: true, title: "Has a Studio override" });
    this.resetButton = h("button", {
      type: "button",
      class: "cs-icon-btn cs-btn-ghost cs-btn-sm",
      title: "Reset this property",
      "aria-label": `Reset ${def.label}`,
      html: icon("reset", 14),
    });
    this.resetButton.addEventListener("click", () => this.onReset(def.key, this));
    this.previous = h("p", { class: "cs-field-previous", hidden: true });
    this.visualHost = h("div", { class: "cs-field-visual" });
    this.cssInput = h("input", {
      type: "text",
      class: "cs-input",
      id: this.id,
      value: this.value,
      spellcheck: "false",
      autocomplete: "off",
      autocapitalize: "off",
      "aria-label": `CSS value for ${def.label}`,
      "data-property": def.css,
      disabled: this.disabled,
    });
    this.cssPrefix = h("span", { class: "cs-css-prefix", "aria-hidden": "true" }, "CSS");
    this.errorBox = h("p", { class: "cs-field-error", role: "alert", hidden: true });
    this.hint = h("p", { class: "cs-field-hint", hidden: true });

    this.cssInput.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        this.cssInput.blur();
      } else if (event.key === "Escape") {
        this.cssInput.value = this.value;
        this.setError(null);
        this.cssInput.removeAttribute("aria-invalid");
        this.cssInput.blur();
      }
    });
    this.cssInput.addEventListener("change", () => {
      this.cssInput.removeAttribute("aria-invalid");
      this.commit(this.cssInput.value, { coalesceKey: null, source: "css" });
    });
    this.cssInput.addEventListener("focus", () => this.cssInput.select());

    this.root = h(
      "div",
      { class: "cs-field", dataset: { property: def.key, cssProperty: def.css } },
      h("div", { class: "cs-field-head" }, this.label, this.modifiedDot, this.originBadge, this.resetButton),
      this.visualHost,
      h("div", { class: "cs-css-line" }, this.cssPrefix, this.cssInput),
      this.previous,
      this.errorBox,
      this.hint,
    );
  }

  _iconFor(def) {
    if (def.type === "color") return "palette";
    if (def.group === "transforms") return "swap";
    if (def.group === "motion") return "play";
    if (def.group === "grid") return "layers";
    return "edit";
  }

  _setVisual(...children) {
    clear(this.visualHost);
    for (const child of children.flat()) if (child) this.visualHost.appendChild(child);
  }

  _buildVisual() {
    const def = this.definition;
    if (def.control === "tracks") {
      this._composite = createTrackEditor({
        definition: def,
        value: this.value,
        disabled: this.disabled,
        onChange: (key, value, opts) => this._emitInternal(key, value, opts, "tracks"),
      });
      this._setVisual(this._composite.element);
      return;
    }
    if (def.control === "shadow") {
      this._composite = createShadowEditor({
        definition: def,
        value: this.value,
        disabled: this.disabled,
        onChange: (key, value, opts) => this._emitInternal(key, value, opts, "shadow"),
      });
      this._setVisual(this._composite.element);
      return;
    }
    if (def.control === "gradient") {
      this._composite = createGradientEditor({
        value: this.value,
        disabled: this.disabled,
        onChange: (key, value, opts) => this._emitInternal(key, value, opts, "gradient"),
      });
      this._setVisual(this._composite.element);
      return;
    }
    if (def.control === "transform") {
      this._composite = createTransformEditor({
        value: this.value,
        disabled: this.disabled,
        onChange: (key, value, opts) => this._emitInternal(key, value, opts, "transform"),
      });
      this._setVisual(this._composite.element);
      return;
    }
    if (def.control === "direction") {
      this.directionButtons = {};
      const arrows = { row: "→", "row-reverse": "←", column: "↓", "column-reverse": "↑" };
      const host = h("div", { class: "cs-segmented cs-direction-picker", role: "group", "aria-label": "Flex direction" });
      for (const option of def.options) {
        const button = h("button", {
          type: "button",
          "aria-pressed": "false",
          disabled: this.disabled,
          html: `<span class="cs-direction-arrow">${arrows[option]}</span> ${option}`,
        });
        button.addEventListener("click", () => this.commit(option, { coalesceKey: null }));
        this.directionButtons[option] = button;
        host.appendChild(button);
      }
      this._setVisual(host);
      return;
    }
    if (def.type === "select") {
      this.selectInput = h(
        "select",
        { class: "cs-select", "aria-label": `${def.label} preset`, disabled: this.disabled },
        ...def.options.map((option) => h("option", { value: option }, option)),
      );
      this.selectInput.addEventListener("change", () => this.commit(this.selectInput.value, { coalesceKey: null }));
      this._setVisual(this.selectInput);
      return;
    }
    if (def.type === "color") {
      this.colorSwatch = h("input", { type: "color", class: "cs-swatch", "aria-label": `${def.label} color picker`, disabled: this.disabled });
      this.colorSwatch.addEventListener("input", () => {
        const old = parseColor(this.value);
        const next = old && old.a < 0.999 ? formatRgb({ ...parseColor(this.colorSwatch.value), a: old.a }) : this.colorSwatch.value;
        this.commit(next, { coalesceKey: `color-${def.key}`, live: true });
      });
      this.colorSwatch.addEventListener("change", () => this.commit(this.colorSwatch.value, { coalesceKey: `color-${def.key}`, final: true }));
      this.colorToolsButton = h("button", {
        type: "button",
        class: "cs-btn cs-btn-ghost cs-btn-sm",
        "aria-expanded": "false",
        html: `${icon("palette", 14)}<span>Color tools</span>`,
        disabled: this.disabled,
      });
      this.colorToolsButton.addEventListener("click", () => this.toggleColorTools());
      this._setVisual(h("div", { class: "cs-field-row" }, this.colorSwatch, this.colorToolsButton));
      return;
    }
    if (def.type === "length") {
      const parsed = splitNumeric(this.value);
      const units = (def.units ?? ["px"]).filter((unit) => unit !== "");
      this.lengthNumber = h("input", {
        type: "text",
        inputmode: "decimal",
        class: "cs-input cs-input-sm",
        value: parsed.unit ? parsed.number : "",
        placeholder: parsed.keyword || "16",
        "aria-label": `${def.label} number`,
        disabled: this.disabled,
      });
      this.lengthUnit = h(
        "select",
        { class: "cs-select cs-select-sm", "aria-label": `${def.label} unit`, disabled: this.disabled },
        ...units.map((unit) => h("option", { value: unit }, unit)),
      );
      if (parsed.unit && !units.includes(parsed.unit)) this.lengthUnit.appendChild(h("option", { value: parsed.unit }, parsed.unit));
      this.lengthUnit.value = parsed.unit && units.concat(parsed.unit).includes(parsed.unit) ? parsed.unit : units[0] || "px";
      this.lengthNumber.addEventListener("change", () => {
        const number = this.lengthNumber.value.trim();
        if (!number) return;
        this.commit(`${number}${this.lengthUnit.value}`, { coalesceKey: `length-${def.key}` });
      });
      this.lengthUnit.addEventListener("change", () => {
        const oldUnit = parsed.unit || units[0];
        const number = this.lengthNumber.value.trim();
        if (!number) return;
        if (this.context.refs && oldUnit !== this.lengthUnit.value) {
          const converted = convertLength(`${number}${oldUnit}`, this.lengthUnit.value, this.context.refs);
          if (!converted.ok) {
            this.lengthUnit.value = oldUnit;
            this.setError(converted.error);
            return;
          }
          this.setHint(
            converted.lossy
              ? `Converted ${number}${oldUnit} to ${converted.value} using the available reference size. Check the result.`
              : `Converted ${number}${oldUnit} to ${converted.value}.`,
          );
          this.lengthNumber.value = splitNumeric(converted.value).number;
          this.commit(converted.value, { coalesceKey: null });
        } else {
          this.commit(`${number}${this.lengthUnit.value}`, { coalesceKey: null });
        }
      });
      const rows = [];
      if (def.slider) {
        const slider = def.slider;
        const canUseSlider = !parsed.keyword && (parsed.unit === (slider.unit || "") || parsed.unit === "");
        this.lengthRange = h("input", {
          type: "range",
          min: String(slider.min),
          max: String(slider.max),
          step: String(slider.step),
          value: canUseSlider && parsed.number ? parsed.number : String(slider.min),
          "aria-label": `${def.label} slider`,
          disabled: this.disabled || !canUseSlider,
          title: canUseSlider
            ? "Drag to adjust"
            : `Slider uses ${slider.unit || "unitless"} values and is disabled for ${this.value}. Use the CSS field to keep the current unit.`,
        });
        this.lengthRange.addEventListener("input", () => {
          this.lengthNumber.value = this.lengthRange.value;
          this.commit(`${this.lengthRange.value}${slider.unit || ""}`, { coalesceKey: `slider-${def.key}`, live: true });
        });
        this.lengthRange.addEventListener("change", () =>
          this.commit(`${this.lengthRange.value}${slider.unit || ""}`, { coalesceKey: `slider-${def.key}`, final: true }),
        );
        rows.push(this.lengthRange);
      }
      rows.push(h("div", { class: "cs-unit-row" }, this.lengthNumber, this.lengthUnit));
      this._setVisual(rows);
      return;
    }
    if (def.type === "number") {
      const parsed = splitNumeric(this.value);
      if (def.slider) {
        const slider = def.slider;
        const canUseSlider = !parsed.keyword;
        this.numberRange = h("input", {
          type: "range",
          min: String(slider.min),
          max: String(slider.max),
          step: String(slider.step),
          value: canUseSlider && parsed.number ? parsed.number : String(slider.min),
          "aria-label": `${def.label} slider`,
          disabled: this.disabled || !canUseSlider,
        });
        this.numberInput = h("input", {
          type: "text",
          inputmode: "decimal",
          class: "cs-input cs-input-sm",
          value: this.value,
          "aria-label": `${def.label} number`,
          disabled: this.disabled,
        });
        this.numberRange.addEventListener("input", () => {
          this.numberInput.value = this.numberRange.value;
          this.commit(this.numberRange.value, { coalesceKey: `number-${def.key}`, live: true });
        });
        this.numberRange.addEventListener("change", () => this.commit(this.numberRange.value, { coalesceKey: `number-${def.key}`, final: true }));
        this.numberInput.addEventListener("change", () => this.commit(this.numberInput.value, { coalesceKey: null }));
        this._setVisual(h("div", { class: "cs-range-row" }, this.numberRange, this.numberInput));
      } else {
        this.numberInput = h("input", {
          type: "text",
          inputmode: "decimal",
          class: "cs-input cs-input-sm",
          value: this.value,
          "aria-label": `${def.label} number`,
          disabled: this.disabled,
        });
        this.numberInput.addEventListener("change", () => this.commit(this.numberInput.value, { coalesceKey: null }));
        this._setVisual(this.numberInput);
      }
      return;
    }
    if (def.control === "fontFamily") {
      const listId = `${this.id}-fonts`;
      this.cssInput.setAttribute("list", listId);
      const datalist = h(
        "datalist",
        { id: listId },
        ...["system-ui", "Segoe UI", "Arial", "Georgia", "Times New Roman", "Verdana", "Inter", "Consolas", "monospace", "sans-serif", "serif"].map((name) =>
          h("option", { value: name }),
        ),
      );
      this._setVisual(h("p", { class: "cs-field-hint" }, "Font stacks are preserved. Missing fonts can substitute; check the live sample."), datalist);
      return;
    }
    this._setVisual();
  }

  _emitInternal(key, value, options = {}) {
    this._internal = true;
    this.commit(value, { coalesceKey: options.coalesceKey ?? null, fromComposite: true, final: options.final });
    this._internal = false;
  }

  _syncVisual(value, force = false) {
    this.value = value;
    const def = this.definition;
    const parsed = splitNumeric(value);
    if (!force && this._composite && this._composite.element.contains(document.activeElement)) return;
    if (this.cssInput && document.activeElement !== this.cssInput) this.cssInput.value = value;
    if (this.selectInput) {
      if (!Array.from(this.selectInput.options).some((option) => option.value === value)) this.selectInput.appendChild(h("option", { value }, value));
      this.selectInput.value = value;
    }
    if (this.directionButtons) {
      for (const [option, button] of Object.entries(this.directionButtons)) button.setAttribute("aria-pressed", String(option === value));
    }
    if (this.colorSwatch) {
      const parsedColor = parseColorWithCanvas(value, this.context.doc ?? globalThis.document);
      this.colorSwatch.value = parsedColor ? rgbToHex({ ...parsedColor, a: 1 }) : "#000000";
      this.colorSwatch.style.backgroundColor = parsedColor ? formatRgb(parsedColor) : "transparent";
    }
    if (this.lengthNumber) {
      this.lengthNumber.value = parsed.unit ? parsed.number : "";
      if (parsed.unit && !Array.from(this.lengthUnit.options).some((option) => option.value === parsed.unit))
        this.lengthUnit.appendChild(h("option", { value: parsed.unit }, parsed.unit));
      if (parsed.unit) this.lengthUnit.value = parsed.unit;
      if (this.lengthRange) {
        const unit = def.slider.unit || "";
        const usable = !parsed.keyword && (parsed.unit === unit || parsed.unit === "");
        this.lengthRange.disabled = this.disabled || !usable;
        this.lengthRange.title = usable
          ? "Drag to adjust"
          : `Slider uses ${unit || "unitless"} values. The current value uses ${parsed.unit || "another unit"}.`;
        if (usable && parsed.number) this.lengthRange.value = parsed.number;
      }
    }
    if (this.numberInput) this.numberInput.value = value;
    if (this.numberRange) {
      this.numberRange.disabled = this.disabled || Boolean(parsed.keyword);
      if (!parsed.keyword && parsed.number) this.numberRange.value = parsed.number;
    }
    if (this._composite && (force || !this.root.contains(document.activeElement) || this.cssInput === document.activeElement)) {
      this._composite.setValue(value);
    }
    if (this._colorToolsOpen) this._renderColorTools();
  }

  commit(raw, options = {}) {
    if (this.disabled) return false;
    const validation = validateValue(this.definition, raw, { priority: this.priority });
    if (!validation.ok) {
      this.setError(validation.error);
      return false;
    }
    this._lastError = null;
    this.setError(null);
    this.setHint(this.hint.dataset.keep === "true" ? this.hint.textContent : "");
    this.value = validation.value;
    if (this.cssInput && document.activeElement !== this.cssInput) this.cssInput.value = this.value;
    this._syncVisual(this.value, false);
    if (this.cssInput && document.activeElement === this.cssInput) this.cssInput.value = this.value;
    if (!options.fromComposite) {
      this.onChange(this.definition.key, this.value, {
        coalesceKey: options.coalesceKey ?? null,
        live: Boolean(options.live),
        final: Boolean(options.final),
        property: this.definition.css,
        source: options.source ?? "control",
      });
    }
    return true;
  }

  setValue(value, meta = {}) {
    const next = String(value ?? "");
    this.meta = { ...this.meta, ...meta };
    this.priority = meta.priority ?? this.priority;
    const activeElement = document.activeElement;
    const editing =
      activeElement === this.cssInput ||
      (this.lengthNumber && (activeElement === this.lengthNumber || activeElement === this.lengthUnit)) ||
      (this.numberInput && activeElement === this.numberInput);
    this.value = next;
    if (!editing) {
      this._syncVisual(next, true);
    } else if (this._composite) {
      // Do not interrupt a drag inside a composite widget.
    }
    this._refreshMeta();
  }

  _refreshMeta() {
    const meta = this.meta;
    this.originBadge.textContent = meta.originLabel || "Computed";
    this.originBadge.classList.toggle("is-override", meta.origin === "override" || meta.origin === "inline");
    this.originBadge.title = meta.originTitle || meta.originLabel || "Value origin";
    this.modifiedDot.hidden = !meta.modified;
    this.resetButton.disabled = this.disabled || !meta.modified;
    this.resetButton.hidden = !meta.modified;
    if (meta.modified && meta.previousValue !== undefined && meta.previousValue !== null && String(meta.previousValue) !== String(this.value)) {
      this.previous.hidden = false;
      this.previous.textContent = `Previous: ${meta.previousValue}`;
    } else {
      this.previous.hidden = true;
    }
  }

  setError(message, actionLabel = null, onAction = null) {
    if (!message) {
      this.errorBox.hidden = true;
      this.errorBox.textContent = "";
      this.cssInput?.removeAttribute("aria-invalid");
      return;
    }
    this.errorBox.hidden = false;
    clear(this.errorBox);
    this.errorBox.append(h("span", null, message));
    if (actionLabel && onAction) {
      const button = h("button", { type: "button", class: "cs-btn cs-btn-sm cs-btn-danger", onClick: onAction }, actionLabel);
      this.errorBox.append(button);
    }
    this.cssInput?.setAttribute("aria-invalid", "true");
  }

  setHint(message) {
    if (!message) {
      this.hint.hidden = true;
      this.hint.textContent = "";
      return;
    }
    this.hint.hidden = false;
    this.hint.textContent = message;
  }

  focusCss() {
    this.cssInput?.focus();
  }

  /* ------------------------- Color tools ------------------------- */

  toggleColorTools(force) {
    this._colorToolsOpen = force ?? !this._colorToolsOpen;
    this.colorToolsButton?.setAttribute("aria-expanded", String(this._colorToolsOpen));
    if (this._colorToolsOpen) this._renderColorTools();
    else if (this._colorTools) this._colorTools.hidden = true;
  }

  _renderColorTools() {
    if (!this.colorToolsButton) return;
    if (!this._colorTools) {
      this._colorTools = h("div", { class: "cs-color-tools", role: "group", "aria-label": `${this.definition.label} color tools` });
      this.root.insertBefore(this._colorTools, this.previous);
    }
    this._colorTools.hidden = false;
    clear(this._colorTools);
    const doc = this.context.doc ?? globalThis.document;
    const parsed = parseColorWithCanvas(this.value, doc);
    const color = parsed ?? { r: 0, g: 0, b: 0, a: 1 };
    const colorValue = parsed ? rgbToHex(color) : this.value;

    const formatRow = (label, formatted) => {
      const code = h("code", { title: formatted }, `${label} ${formatted}`);
      const copy = h("button", { type: "button", title: `Copy ${label}`, "aria-label": `Copy ${label} value`, html: icon("copy", 13) });
      copy.addEventListener("click", async () => {
        const result = await this._copy(formatted);
        copy.innerHTML = icon(result ? "check" : "close", 13);
      });
      return h("div", { class: "cs-color-format" }, code, copy);
    };
    this._colorTools.appendChild(
      h(
        "div",
        { class: "cs-color-formats" },
        formatRow("HEX", rgbToHex(color)),
        formatRow("RGB", formatRgb(color)),
        formatRow("HSL", formatHsl(color)),
        formatRow("OKLCH", formatOklch(color)),
      ),
    );

    const alpha = h("input", { type: "range", min: "0", max: "1", step: "0.01", value: String(color.a ?? 1), "aria-label": "Alpha" });
    const alphaValue = h("input", {
      type: "text",
      class: "cs-input cs-input-sm",
      value: String(Math.round((color.a ?? 1) * 100) / 100),
      "aria-label": "Alpha value",
    });
    alpha.addEventListener("input", () => {
      alphaValue.value = alpha.value;
      this.commit(formatRgb(withAlpha(color, Number(alpha.value))), { coalesceKey: `alpha-${this.definition.key}`, live: true });
    });
    alpha.addEventListener("change", () =>
      this.commit(formatRgb(withAlpha(color, Number(alpha.value))), { coalesceKey: `alpha-${this.definition.key}`, final: true }),
    );
    alphaValue.addEventListener("change", () => {
      const next = Math.min(1, Math.max(0, Number(alphaValue.value) || 0));
      this.commit(formatRgb(withAlpha(color, next)), { coalesceKey: null });
    });
    this._colorTools.appendChild(h("div", { class: "cs-field-row" }, h("span", { class: "cs-field-hint" }, "Alpha"), alpha, alphaValue));

    const swatchRow = h("div", { class: "cs-swatch-row" });
    const addSwatch = (value, title) => {
      const parsedColor = parseColor(value);
      if (!parsedColor) return null;
      const button = h("button", {
        type: "button",
        class: "cs-color-swatch-btn",
        title: title || value,
        "aria-label": `Use color ${value}`,
        style: { backgroundColor: formatRgb(parsedColor) },
      });
      button.addEventListener("click", () => this.commit(value, { coalesceKey: null }));
      return button;
    };
    const recent = this.context.getRecentColors?.() ?? [];
    if (recent.length)
      swatchRow.append(
        h("span", { class: "cs-field-hint" }, "Recent"),
        ...recent
          .slice(0, 8)
          .map((value) => addSwatch(value, `Recent ${value}`))
          .filter(Boolean),
      );
    const palette = this.context.palette?.colors?.slice(0, 12) ?? [];
    if (palette.length)
      swatchRow.append(
        h("span", { class: "cs-field-hint" }, "In component"),
        ...palette.map((entry) => addSwatch(entry.value, `${entry.value} · ${entry.count} use(s)`)).filter(Boolean),
      );
    const hostRow = h(
      "div",
      { class: "cs-field-row" },
      h("button", {
        type: "button",
        class: "cs-btn cs-btn-ghost cs-btn-sm",
        html: `${icon("plus", 13)}<span>Save swatch</span>`,
        onClick: () => {
          this.context.addSwatch?.(this.value);
          this._renderColorTools();
        },
      }),
    );
    if (globalThis.EyeDropper) {
      hostRow.appendChild(
        h("button", {
          type: "button",
          class: "cs-btn cs-btn-ghost cs-btn-sm",
          html: `${icon("eyedropper", 13)}<span>Pick</span>`,
          title: "Pick a color from the screen",
          onClick: async () => {
            try {
              const picked = await new globalThis.EyeDropper().open();
              this.commit(picked.sRGBHex, { coalesceKey: null });
              this._renderColorTools();
            } catch {
              this.setHint("Eyedropper was canceled.");
            }
          },
        }),
      );
    } else {
      hostRow.appendChild(h("span", { class: "cs-field-hint" }, "Eyedropper is not available in this browser context."));
    }
    this._colorTools.append(swatchRow, hostRow);

    const saved = this.context.getSwatches?.() ?? [];
    if (saved.length) {
      const savedRow = h("div", { class: "cs-swatch-row" }, h("span", { class: "cs-field-hint" }, "Saved"));
      for (const value of saved.slice(-16)) {
        const swatch = addSwatch(value, `Saved ${value}`);
        if (swatch) savedRow.appendChild(swatch);
      }
      this._colorTools.appendChild(savedRow);
    }

    const backgroundValue = this.context.getBackgroundColor?.();
    const background = parseColor(backgroundValue);
    if (parsed && background) {
      const certainty = this.context.contrastCertainty?.() ?? { certain: true, reason: "" };
      if (certainty.certain) {
        const ratio = contrastRatio(color, background);
        const label = contrastLabel(ratio);
        const sample = h("span", { class: "cs-contrast-sample", style: { color: this.value, backgroundColor: formatRgb(background) } }, "Aa text");
        const info = h("div", { class: "cs-contrast-row" }, sample, h("span", null, `${ratio.toFixed(2)}:1 · ${label}`));
        this._colorTools.appendChild(info);
        if (ratio < 4.5) {
          const suggestion = suggestAccessibleColor(color, background, 4.5);
          if (suggestion) {
            const suggestedValue = rgbToHex(suggestion);
            const previewSample = h(
              "span",
              { class: "cs-contrast-sample", style: { color: suggestedValue, backgroundColor: formatRgb(background) } },
              "Aa text",
            );
            const apply = h("button", { type: "button", class: "cs-btn cs-btn-ghost cs-btn-sm", html: `${icon("check", 13)}<span>Apply suggestion</span>` });
            apply.addEventListener("click", () => {
              this.commit(suggestedValue, { coalesceKey: null });
            });
            const preview = h(
              "div",
              { class: "cs-inline-info" },
              previewSample,
              h(
                "span",
                null,
                `Preview ${suggestedValue}: ${suggestion.ratio?.toFixed(2) ?? contrastRatio(suggestion, background).toFixed(2)}:1. Better contrast on this background.`,
              ),
              apply,
            );
            this._colorTools.appendChild(preview);
          }
        }
      } else {
        this._colorTools.appendChild(h("p", { class: "cs-field-hint" }, `Contrast could not be evaluated reliably: ${certainty.reason}`));
      }
    }
    if (parsed?.outOfGamut)
      this._colorTools.appendChild(
        h("p", { class: "cs-field-warning" }, "This OKLCH color is outside the sRGB gamut. Other formats show the clipped sRGB value."),
      );
  }

  async _copy(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      return false;
    }
  }
}

export function createPropertyField(options) {
  return new PropertyControl(options);
}

export { PROPERTY_BY_KEY, GLOBAL_KEYWORDS, isSimpleTrack };
