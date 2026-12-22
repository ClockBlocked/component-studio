import { h, clear, icon, iconButton, actionButton, copyToClipboard, toast } from "../ui.js";
import { createPropertyField } from "../../shared/ui/controls.js";
import { createBoxModel, createFlexPreview } from "../../shared/ui/composites.js";
import { PROPERTY_DEFS, PROPERTY_BY_KEY, PROPERTY_BY_CSS, GROUPS, GLOBAL_KEYWORDS, validateValue, isCustomProperty } from "../../shared/properties.js";
import { readPref, writePref } from "../storage.js";

export const STATES = ["default", "hover", "focus", "focus-visible", "active", "disabled", "checked", "focus-within"];

const GROUP_DEFAULTS = { layout: true, spacing: true };

function contextLabel(ws) {
  const state = ws.editState && ws.editState !== "default" ? `:${ws.editState}` : "default";
  const bp = ws.editBreakpointId ? ws.project.breakpoints?.find((entry) => entry.id === ws.editBreakpointId) : null;
  const breakpoint = bp ? `at or below ${bp.width}px` : "all widths";
  return `${state} state · ${breakpoint}`;
}

export function renderDesignPanel(ws, host) {
  host.className = "cs-inspector-body";
  ws.designControls = new Map();
  ws.flexPreviews = [];
  ws.fontSample = null;
  ws.spacingBox = null;

  const selector = ws.selector();
  const label = ws.selectedLabel();
  const rootSelection = ws.isRootSelection();

  const copyBtn = iconButton({
    iconName: "copy",
    label: "Copy selector",
    title: "Copy scoped selector",
    onClick: async () => {
      await copyToClipboard(selector);
      toast("Selector copied.");
    },
  });
  const selectorRow = h("div", { class: "cs-node-selector" }, h("code", { title: selector }, selector), copyBtn);

  const captures = ws.project.resolved?.nodes?.length;
  const nodeCard = h(
    "section",
    { class: "cs-panel-card" },
    h("div", { class: "cs-card-title-row" }, h("h3", null, "Selected node"), h("span", { class: "cs-badge" }, rootSelection ? "Component root" : "Descendant")),
    h("div", { class: "cs-node-name" }, label),
    selectorRow,
    h(
      "div",
      { class: "cs-inline-actions" },
      actionButton({ label: "Select parent", iconName: "arrowUp", disabled: rootSelection, onClick: () => ws.selectParent() }),
      actionButton({ label: "Copy HTML", iconName: "code", onClick: () => ws.copySelectedHtml() }),
    ),
    captures
      ? h(
          "p",
          { class: "cs-field-hint", style: { margin: "0" } },
          "Values without an override come from the captured computed baseline for this node. That baseline is a single viewport snapshot, not proof of responsive rules. Edit base CSS in the Code panel or override below.",
        )
      : h(
          "p",
          { class: "cs-field-hint", style: { margin: "0" } },
          "This project has no captured computed baseline. Property fields show blank starting values; base CSS and the preview show the real appearance.",
        ),
  );

  const stateSelect = h(
    "select",
    { class: "cs-select", "aria-label": "Editing state context" },
    ...STATES.map((state) => h("option", { value: state }, state === "default" ? "default" : `:${state}`)),
  );
  stateSelect.value = ws.editState || "default";
  stateSelect.addEventListener("change", () => ws.setEditContext({ state: stateSelect.value }));
  const bpSelect = h(
    "select",
    { class: "cs-select", "aria-label": "Editing breakpoint context" },
    h("option", { value: "" }, "Base rule (all widths)"),
    ...(ws.project.breakpoints ?? []).map((bp) => h("option", { value: bp.id }, `At or below ${bp.width}px — ${bp.name}`)),
  );
  bpSelect.value = ws.editBreakpointId || "";
  bpSelect.addEventListener("change", () => ws.setEditContext({ breakpointId: bpSelect.value }));

  const liveBound = ws.isLiveBound();
  const liveEligible = rootSelection && (ws.editState || "default") === "default" && !ws.editBreakpointId;
  const contextNote = liveBound
    ? liveEligible
      ? "Live preview is active for this base rule on the captured root element. Changes are sent to the source page and the sidebar; conditional or descendant edits stay in the workspace."
      : "This edit is saved to the workspace draft only. The live page accepts base declarations on the captured root element, not conditional rules or descendant nodes."
    : "Edits change this workspace project only. Connect a paired live session to preview approved base changes on the source page.";

  const contextCard = h(
    "section",
    { class: "cs-panel-card" },
    h("div", { class: "cs-card-title-row" }, h("h3", null, "Editing context"), h("span", { class: "cs-badge cs-badge-accent" }, contextLabel(ws))),
    h(
      "div",
      { class: "cs-context-grid" },
      h("label", { class: "cs-field" }, h("span", { class: "cs-field-label" }, "Rule scope"), bpSelect),
      h("label", { class: "cs-field" }, h("span", { class: "cs-field-label" }, "State"), stateSelect),
    ),
    h("p", { class: "cs-field-hint", style: { margin: "0" } }, contextNote),
  );

  const searchInput = h("input", {
    type: "search",
    class: "cs-input cs-search",
    placeholder: "Search properties…",
    "aria-label": "Search CSS properties",
    value: ws.designSearch || "",
    autocomplete: "off",
    spellcheck: "false",
  });
  const editedToggle = h("input", { type: "checkbox", checked: Boolean(ws.designEditedOnly) });
  const editedLabel = h("label", { class: "cs-chip cs-check-chip" }, editedToggle, h("span", null, "Overridden here"));
  const listHost = h("div", { class: "cs-design-list" });
  const toolbar = h("div", { class: "cs-panel-toolbar" }, searchInput, editedLabel);
  const advancedHost = h("div", { class: "cs-advanced-host" });

  searchInput.addEventListener("input", () => {
    ws.designSearch = searchInput.value;
    renderDesignList(ws, listHost);
  });
  editedToggle.addEventListener("change", () => {
    ws.designEditedOnly = editedToggle.checked;
    renderDesignList(ws, listHost);
  });

  host.append(
    nodeCard,
    contextCard,
    toolbar,
    listHost,
    h("details", { class: "cs-panel-section", open: Boolean(ws.openAdvanced) }, h("summary", null, "Advanced CSS declaration"), advancedHost),
  );
  const details = host.querySelector("details.cs-panel-section");
  details.addEventListener("toggle", () => {
    ws.openAdvanced = details.open;
  });
  renderAdvancedForm(ws, advancedHost);
  renderDesignList(ws, listHost);
}

function openGroups(ws) {
  if (!ws.openGroups) ws.openGroups = { ...GROUP_DEFAULTS, ...readPref("inspectorGroups", {}) };
  return ws.openGroups;
}

function saveGroups(ws) {
  writePref("inspectorGroups", ws.openGroups);
}

function baseComputed(ws, css) {
  return ws.currentBaseComputed(css) ?? "";
}

function currentEntry(ws, css) {
  return ws.currentOverrideEntry(css);
}

function controlContext(ws) {
  return {
    doc: document,
    refs: { rootFontSize: 16, parentFontSize: 16 },
    getRecentColors: () => readPref("recentColors", []),
    addRecentColor: (value) => {
      const list = readPref("recentColors", []).filter((entry) => entry !== value);
      list.push(value);
      writePref("recentColors", list.slice(-12));
    },
    getSwatches: () => readPref("swatches", []),
    addSwatch: (value) => {
      const list = readPref("swatches", []).filter((entry) => entry !== value);
      list.push(value);
      writePref("swatches", list.slice(-24));
      toast("Color saved to swatches.");
    },
    getBackgroundColor: () => baseComputed(ws, "background-color"),
    contrastCertainty: () => {
      if (!ws.project.resolved?.nodes?.length) return { certain: false, reason: "the captured baseline has no resolved background" };
      const bg = baseComputed(ws, "background-color");
      const image = baseComputed(ws, "background-image");
      const opacity = Number(baseComputed(ws, "opacity") || "1");
      if (image && image !== "none") return { certain: false, reason: "the background uses an image or gradient" };
      if (/rgba?\([^)]*[,\s/]\s*0?\.\d+\s*\)/.test(bg)) return { certain: false, reason: "the background is translucent" };
      if (opacity < 1) return { certain: false, reason: "opacity affects the result" };
      return { certain: true, reason: "" };
    },
  };
}

function controlMeta(ws, definition) {
  const entry = currentEntry(ws, definition.css);
  const base = baseComputed(ws, definition.css);
  if (entry) {
    return {
      origin: "override",
      originLabel: entry.important ? "Override !important" : "Override",
      modified: true,
      previousValue: base || "not captured",
      priority: entry.important ? "important" : "normal",
      originTitle: "Studio visual override stored in component.overridesCss for this context",
    };
  }
  return {
    origin: "computed",
    originLabel: ws.project.resolved?.nodes?.length ? "Captured" : "No baseline",
    modified: false,
    previousValue: null,
    priority: "normal",
    originTitle: ws.project.resolved?.nodes?.length
      ? "Computed value from the captured snapshot (not an authored declaration)"
      : "No captured baseline; type a value to create an override",
  };
}

function currentValue(ws, definition) {
  const entry = currentEntry(ws, definition.css);
  if (entry) return entry.value;
  return baseComputed(ws, definition.css);
}

function makeControl(ws, definition, idPrefix = "ws") {
  const control = createPropertyField({
    definition,
    value: currentValue(ws, definition),
    meta: controlMeta(ws, definition),
    context: controlContext(ws),
    onChange: (propKey, value, options) => {
      const def = PROPERTY_BY_KEY[propKey];
      const property = options?.property || def?.css;
      if (!property) return;
      const result = ws.applyVisualOverride(property, value, { priority: "normal", coalesceKey: options?.coalesceKey });
      if (!result.ok) control.setError(result.error);
      else control.setError(null);
    },
    onReset: (propKey, instance) => {
      const property = instance?.definition?.css || PROPERTY_BY_KEY[propKey]?.css;
      if (!property) return;
      const result = ws.removeVisualOverride(property);
      if (!result.ok) instance?.setError(result.error);
      else instance?.setError(null);
    },
    id: `${idPrefix}-${definition.css.replace(/[^a-zA-Z0-9_-]/g, "-")}`,
  });
  ws.designControls.set(definition.css, control);
  return control;
}

function matches(definition, tokens, groupLabel) {
  if (tokens.length === 0) return true;
  const haystack =
    `${definition.label} ${definition.css} ${definition.key} ${groupLabel} ${(definition.options ?? []).join(" ")} ${(definition.keywords ?? []).join(" ")}`.toLowerCase();
  return tokens.every((token) => haystack.includes(token));
}

export function syncDesignControls(ws) {
  if (!ws.designControls?.size) return;
  for (const [css, control] of ws.designControls) {
    const definition = control.definition;
    control.setValue(currentValue(ws, definition), controlMeta(ws, definition));
  }
  const flexValues = {};
  for (const key of ["flexDirection", "flexWrap", "justifyContent", "alignItems"]) flexValues[key] = currentValue(ws, PROPERTY_BY_KEY[key]);
  for (const preview of ws.flexPreviews ?? []) preview.set(flexValues);
  if (ws.spacingBox) {
    const margins = {};
    const paddings = {};
    for (const side of ["Top", "Right", "Bottom", "Left"]) {
      margins[`margin${side}`] = currentValue(ws, PROPERTY_BY_KEY[`margin${side}`]);
      paddings[`padding${side}`] = currentValue(ws, PROPERTY_BY_KEY[`padding${side}`]);
    }
    ws.spacingBox.setValues(margins, paddings);
  }
  updateFontSample(ws);
  if (ws.advancedError) {
    ws.advancedError.textContent = ws.advancedDraft?.error || "";
    ws.advancedError.hidden = !ws.advancedDraft?.error;
  }
}

function updateFontSample(ws) {
  const sample = ws.fontSample;
  if (!sample) return;
  const read = (key) => currentValue(ws, PROPERTY_BY_KEY[key]);
  sample.style.fontFamily = read("fontFamily");
  sample.style.fontSize = read("fontSize");
  sample.style.fontWeight = read("fontWeight");
  sample.style.fontStyle = read("fontStyle");
  sample.style.lineHeight = read("lineHeight");
  sample.style.letterSpacing = read("letterSpacing");
  sample.style.wordSpacing = read("wordSpacing");
  sample.style.textTransform = read("textTransform");
  sample.style.textAlign = read("textAlign");
  sample.style.textDecorationLine = read("textDecorationLine");
  sample.style.whiteSpace = "normal";
  sample.style.color = "var(--cs-text)";
}

function renderDesignList(ws, listHost) {
  clear(listHost);
  ws.designControls = new Map();
  ws.flexPreviews = [];
  ws.fontSample = null;
  ws.spacingBox = null;
  const tokens = String(ws.designSearch || "")
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  const hasFilter = tokens.length > 0 || Boolean(ws.designEditedOnly);
  const groups = openGroups(ws);
  let shown = 0;

  for (const group of GROUPS) {
    if (group.id === "motion") continue;
    const groupLabel = group.label.toLowerCase();
    const allDefs = PROPERTY_DEFS.filter((definition) => definition.group === group.id);
    const defs = allDefs.filter((definition) => matches(definition, tokens, groupLabel) && (!ws.designEditedOnly || Boolean(currentEntry(ws, definition.css))));
    if (!defs.length) continue;
    shown += defs.length;
    const open = Boolean(groups[group.id]);
    const header = h(
      "button",
      {
        type: "button",
        class: "cs-group-head",
        "aria-expanded": String(open || hasFilter),
        disabled: hasFilter,
        title: hasFilter ? "Expanded because a filter is active" : open ? "Collapse" : "Expand",
      },
      h("span", { class: "cs-group-chevron", html: icon("chevronRight", 14) }),
      h("span", null, group.label),
      h("span", { class: "cs-count" }, String(defs.length)),
    );
    if (!hasFilter) {
      header.addEventListener("click", () => {
        groups[group.id] = !open;
        saveGroups(ws);
        renderDesignList(ws, listHost);
      });
    }
    const wrap = h("div", { class: "cs-prop-group" }, header);
    if (open || hasFilter) {
      const body = h("div", { class: "cs-prop-group-body" });
      wrap.appendChild(body);
      if (group.id === "spacing" && !hasFilter) {
        const marginValues = {};
        const paddingValues = {};
        for (const side of ["Top", "Right", "Bottom", "Left"]) {
          marginValues[`margin${side}`] = currentValue(ws, PROPERTY_BY_KEY[`margin${side}`]);
          paddingValues[`padding${side}`] = currentValue(ws, PROPERTY_BY_KEY[`padding${side}`]);
        }
        const box = createBoxModel({
          marginValues,
          paddingValues,
          onChange: (key, value, options) => {
            const property = PROPERTY_BY_KEY[key].css;
            ws.applyVisualOverride(property, value, { coalesceKey: options?.coalesceKey });
          },
        });
        ws.spacingBox = box;
        body.append(box.element, h("h4", { class: "cs-subhead" }, "Gap"));
        for (const definition of defs.filter((entry) => !entry.subgroup)) body.append(makeControl(ws, definition).element);
        const logical = defs.filter((entry) => entry.subgroup === "logical");
        if (logical.length) {
          const details = h("details", { class: "cs-logical" }, h("summary", null, `Logical properties (${logical.length})`));
          for (const definition of logical) details.append(makeControl(ws, definition).element);
          body.append(details);
        }
      } else if (group.id === "flex") {
        const preview = createFlexPreview({});
        const flexValues = {};
        for (const key of ["flexDirection", "flexWrap", "justifyContent", "alignItems"]) flexValues[key] = currentValue(ws, PROPERTY_BY_KEY[key]);
        preview.set(flexValues);
        ws.flexPreviews.push(preview);
        body.append(preview.element);
        const display = currentValue(ws, PROPERTY_BY_KEY.display) || "block";
        const containerDefs = defs.filter((entry) => entry.role === "container");
        const itemDefs = defs.filter((entry) => entry.role === "item");
        if (containerDefs.length) {
          body.append(h("h4", { class: "cs-subhead" }, "Flex container"));
          if (!/flex/.test(display))
            body.append(
              h(
                "p",
                { class: "cs-field-warning" },
                `Current display is “${display || "unknown"}”. Direction and alignment take effect when display is flex, inline-flex, grid, or inline-grid.`,
              ),
            );
          for (const definition of containerDefs) body.append(makeControl(ws, definition).element);
        }
        if (itemDefs.length) {
          body.append(h("h4", { class: "cs-subhead" }, "Flex item"));
          const parent = ws.parentContext();
          body.append(
            h(
              "p",
              { class: "cs-field-hint" },
              parent
                ? `Parent: ${parent.label} · display ${parent.display || "unknown"}. These properties change the selected element inside its parent.`
                : "The selected element is the root, so item alignment depends on its parent in the destination page.",
            ),
          );
          if (parent && !/flex|grid/.test(parent.display || ""))
            body.append(
              h(
                "p",
                { class: "cs-field-warning" },
                "The parent is not a flex or grid container, so grow, shrink, basis, order, and align-self have no visible effect until it becomes one.",
              ),
            );
          if (parent)
            body.append(
              h(
                "div",
                { class: "cs-inline-actions" },
                actionButton({ label: "Select parent container", iconName: "arrowUp", onClick: () => ws.selectParent() }),
              ),
            );
          for (const definition of itemDefs) body.append(makeControl(ws, definition).element);
        }
      } else if (group.id === "grid") {
        const display = currentValue(ws, PROPERTY_BY_KEY.display) || "block";
        const parent = ws.parentContext();
        const containerDefs = defs.filter((entry) => entry.role === "container");
        const itemDefs = defs.filter((entry) => entry.role === "item");
        if (containerDefs.length) {
          body.append(h("h4", { class: "cs-subhead" }, "Grid container"));
          if (!/grid/.test(display))
            body.append(
              h(
                "p",
                { class: "cs-field-warning" },
                `Current display is “${display}”. Column and row tracks apply when display is grid or inline-grid. Track handles support simple units; complex named lines and areas stay in text mode.`,
              ),
            );
          for (const definition of containerDefs) body.append(makeControl(ws, definition).element);
        }
        if (itemDefs.length) {
          body.append(h("h4", { class: "cs-subhead" }, "Grid item"));
          body.append(
            h(
              "p",
              { class: "cs-field-hint" },
              parent
                ? `Parent: ${parent.label} · display ${parent.display || "unknown"}.`
                : "The root element's placement depends on its parent in the destination page.",
            ),
          );
          if (parent && !/grid/.test(parent.display || ""))
            body.append(h("p", { class: "cs-field-warning" }, "The parent is not a grid container. Placement has no effect until it is."));
          if (parent)
            body.append(
              h(
                "div",
                { class: "cs-inline-actions" },
                actionButton({ label: "Select parent container", iconName: "arrowUp", onClick: () => ws.selectParent() }),
              ),
            );
          for (const definition of itemDefs) body.append(makeControl(ws, definition).element);
        }
      } else if (group.id === "typography") {
        const sample = h("div", { class: "cs-type-sample", "aria-label": "Live type sample" }, "The quick brown fox jumps 0123456789");
        ws.fontSample = sample;
        updateFontSample(ws);
        body.append(
          sample,
          h(
            "p",
            { class: "cs-field-hint" },
            "Font stacks are preserved. Missing fonts can substitute; check the live sample. Web-font files are not embedded unless supplied as local assets.",
          ),
        );
        for (const definition of defs) body.append(makeControl(ws, definition).element);
      } else {
        let lastSubgroup = null;
        for (const definition of defs) {
          if (definition.subgroup && definition.subgroup !== lastSubgroup) {
            lastSubgroup = definition.subgroup;
            const names = { borders: "Borders", radius: "Corner radius", outline: "Outline", effects: "Effects" };
            body.append(h("h4", { class: "cs-subhead" }, names[definition.subgroup] || definition.subgroup));
          }
          body.append(makeControl(ws, definition).element);
        }
        if (group.id === "layout")
          body.append(
            h(
              "p",
              { class: "cs-field-hint" },
              "Use authored units when the browser exposes them. Percentages and viewport units stay symbolic; no lossy unit conversion is applied automatically.",
            ),
          );
        if (group.id === "position") {
          const hints = ws.positionHints();
          body.append(
            h(
              "div",
              { class: "cs-panel-card" },
              h("h4", { class: "cs-subhead", style: { marginTop: "0" } }, "Containing block & stacking hints"),
              hints.length
                ? h("ul", { class: "cs-hint-list" }, ...hints.map((hint) => h("li", null, hint)))
                : h(
                    "p",
                    { class: "cs-field-hint", style: { margin: "0" } },
                    "No special containing block or stacking context was detected in the captured baseline.",
                  ),
              h(
                "p",
                { class: "cs-field-hint", style: { margin: "4px 0 0" } },
                "Offsets have no effect on position: static. Transformed, filtered, or contained ancestors can create a new containing block.",
              ),
            ),
          );
        }
        if (group.id === "transforms")
          body.append(
            h("p", { class: "cs-field-hint" }, "The transform chain is ordered. Edit it as text to add functions that are not shown in the quick controls."),
          );
      }
      listHost.appendChild(wrap);
    } else {
      listHost.appendChild(wrap);
    }
  }

  const motionDefs = PROPERTY_DEFS.filter((definition) => definition.group === "motion" && matches(definition, tokens, "motion transitions animation")).length;
  if (motionDefs && !ws.designEditedOnly) {
    listHost.append(
      h(
        "div",
        { class: "cs-prop-group" },
        h(
          "p",
          { class: "cs-field-hint", style: { margin: "8px 0 6px" } },
          "Transition and animation timing controls, easing curves, and the timeline live in the States tab.",
        ),
        actionButton({ label: "Open States", iconName: "play", onClick: () => ws.setInspectorTab("states") }),
      ),
    );
  }

  const advancedOpen = ws.openAdvanced;
  if (!advancedOpen) {
    // Search still points to the advanced form when the query names custom declarations.
    const wantsAdvanced = tokens.some((token) => /advanced|declaration|custom|add|priority/.test(token));
    if (wantsAdvanced) listHost.append(h("p", { class: "cs-field-hint" }, "Advanced declarations are under “Advanced CSS declaration” below."));
  }

  if (shown === 0) {
    listHost.append(
      h(
        "div",
        { class: "cs-panel-card" },
        h("h4", null, "No matching properties"),
        h(
          "p",
          { class: "cs-field-hint", style: { margin: "0" } },
          ws.designEditedOnly
            ? "No override in this context matches the search. Clear “Overridden here” to see all properties."
            : `No supported visual property matches “${ws.designSearch}”. Clear the search or add the declaration under Advanced CSS.`,
        ),
      ),
    );
  }
}

function renderAdvancedForm(ws, host) {
  clear(host);
  const draft = ws.advancedDraft ?? { property: "", value: "", priority: "normal", error: "" };
  ws.advancedDraft = draft;
  const propInput = h("input", {
    type: "text",
    class: "cs-input",
    placeholder: "property-name",
    "aria-label": "CSS property name",
    value: draft.property,
    spellcheck: "false",
    list: "ws-known-properties",
  });
  const valueInput = h("input", {
    type: "text",
    class: "cs-input",
    placeholder: "CSS value",
    "aria-label": "CSS value",
    value: draft.value,
    spellcheck: "false",
  });
  const priority = h(
    "select",
    { class: "cs-select", "aria-label": "Declaration priority" },
    h("option", { value: "normal" }, "Normal priority"),
    h("option", { value: "important" }, "!important"),
  );
  priority.value = draft.priority || "normal";
  const errorBox = h("p", { class: "cs-field-error", role: "alert", hidden: !draft.error }, draft.error || "");
  ws.advancedError = errorBox;
  const datalist = h(
    "datalist",
    { id: "ws-known-properties" },
    ...Array.from(new Set(PROPERTY_DEFS.map((definition) => definition.css))).map((css) => h("option", { value: css })),
  );
  propInput.addEventListener("input", () => {
    draft.property = propInput.value;
  });
  valueInput.addEventListener("input", () => {
    draft.value = valueInput.value;
  });
  priority.addEventListener("change", () => {
    draft.priority = priority.value;
  });
  const apply = actionButton({
    label: "Apply declaration",
    iconName: "check",
    variant: "primary",
    onClick: () => {
      const property = propInput.value.trim();
      const raw = valueInput.value.trim();
      const chosenPriority = priority.value;
      draft.property = property;
      draft.value = raw;
      draft.priority = chosenPriority;
      if (!/^(--[a-zA-Z0-9_-]+|[a-zA-Z][a-zA-Z0-9-]*)$/.test(property)) {
        draft.error = "Enter a valid CSS property name, such as outline-offset, or a custom property such as --brand-accent.";
        errorBox.textContent = draft.error;
        errorBox.hidden = false;
        return;
      }
      const definition = PROPERTY_BY_CSS[property];
      const validation = definition
        ? validateValue(definition, raw, { priority: chosenPriority })
        : isCustomProperty(property)
          ? validateValue(property, raw, { priority: chosenPriority })
          : validateValue(property, raw, { allowArbitraryProperty: true, priority: chosenPriority });
      if (!validation.ok) {
        draft.error = validation.error;
        errorBox.textContent = validation.error;
        errorBox.hidden = false;
        return;
      }
      const result = ws.applyVisualOverride(property, validation.value, { priority: chosenPriority });
      if (!result.ok) {
        draft.error = result.error;
        errorBox.textContent = result.error;
        errorBox.hidden = false;
        return;
      }
      draft.error = "";
      draft.value = "";
      errorBox.hidden = true;
      valueInput.value = "";
      const liveSupported = Boolean(PROPERTY_BY_CSS[property] || isCustomProperty(property));
      toast(
        liveSupported
          ? `Applied ${property} in the workspace.`
          : `Saved ${property} in the workspace draft. Live preview accepts only visual properties and custom properties.`,
      );
    },
  });
  host.append(
    h(
      "div",
      { class: "cs-advanced-form" },
      h(
        "p",
        { class: "cs-field-hint", style: { margin: "0 0 6px" } },
        "Add a validated declaration that is not in the visual fields. Values are checked with the browser's CSS parser; URLs, imports, expressions, and markup are rejected.",
      ),
      h("div", { class: "cs-advanced-grid" }, propInput, valueInput),
      h("div", { class: "cs-inline-actions" }, priority, apply),
      datalist,
      errorBox,
      h(
        "p",
        { class: "cs-field-hint", style: { margin: "6px 0 0" } },
        `Global keywords (${GLOBAL_KEYWORDS.join(", ")}) can be typed as values. Removing an override restores the captured base; a keyword is written deliberately.`,
      ),
    ),
  );
}
