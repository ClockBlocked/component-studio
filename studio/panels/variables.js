import { h, clear, icon, iconButton, actionButton, confirmDialog, promptDialog, openDialog, copyToClipboard, toast } from "../ui.js";
import {
  VARIABLE_GROUPS,
  analyzeVariables,
  normalizeVariableName,
  buildExportVariablesCss,
  buildPreviewVariablesCss,
  variableUsageCount,
} from "../../shared/variables.js";
import { validateValue } from "../../shared/properties.js";

const GROUP_LABELS = {
  color: "Color",
  spacing: "Spacing",
  typography: "Typography",
  radius: "Radius",
  shadow: "Shadow",
  motion: "Motion",
  other: "Other",
};

export function renderVariablesPanel(ws, host) {
  host.className = "cs-inspector-body";
  clear(host);
  const variables = ws.project.variables ?? [];
  const analysis = analyzeVariables(variables);
  const cssTexts = [ws.project.component.css, ws.project.component.overridesCss];

  const headerCard = h(
    "section",
    { class: "cs-panel-card" },
    h(
      "div",
      { class: "cs-card-title-row" },
      h("h3", null, "Design variables"),
      h("span", { class: "cs-badge cs-badge-accent" }, `${variables.length} variable${variables.length === 1 ? "" : "s"}`),
    ),
    h(
      "p",
      { class: "cs-field-hint", style: { margin: "0" } },
      "Variables are stored with this project and applied to the isolated component wrapper. The live page's global :root variables are never changed; a live preview can only set a component-scoped variable inline on the captured element. Exports: standalone output includes component-scoped variables, while root-scoped variables are emitted only by the CSS patch when you enable that option.",
    ),
    analysis.missing.length || analysis.cycles.length
      ? h(
          "p",
          { class: "cs-field-warning", style: { margin: "6px 0 0" } },
          [
            analysis.missing.length ? `Missing dependencies: ${analysis.missing.join(", ")}.` : "",
            analysis.cycles.length ? `Cycles: ${analysis.cycles.map((cycle) => cycle.cycle.join(" → ")).join("; ")}.` : "",
          ]
            .filter(Boolean)
            .join(" "),
        )
      : null,
  );
  host.append(headerCard);

  const addButton = actionButton({ label: "Add variable", iconName: "plus", variant: "primary", onClick: () => openVariableDialog(ws, null) });
  const cssPreview = h("details", { class: "cs-panel-section" }, h("summary", null, "Exportable variables CSS"));
  const exportCss = buildExportVariablesCss(variables, { includeRoot: true });
  const previewCss = buildPreviewVariablesCss(variables);
  cssPreview.append(
    h(
      "p",
      { class: "cs-field-hint" },
      "Copy or download the variable definitions. The patch export includes root variables only when explicitly enabled; the standalone export uses component-scoped variables only.",
    ),
    h("pre", { class: "cs-code-preview" }, exportCss || "/* No variables defined. */"),
    h(
      "div",
      { class: "cs-inline-actions" },
      actionButton({
        label: "Copy variables CSS",
        iconName: "copy",
        disabled: !exportCss,
        onClick: async () => {
          await copyToClipboard(exportCss);
          toast("Variables CSS copied.");
        },
      }),
      actionButton({
        label: "Copy preview wrapper CSS",
        iconName: "copy",
        disabled: !previewCss,
        onClick: async () => {
          await copyToClipboard(previewCss);
          toast("Preview variables CSS copied.");
        },
      }),
    ),
  );

  if (variables.length === 0) {
    host.append(
      h(
        "div",
        { class: "cs-empty-state cs-empty-compact" },
        h("div", { class: "cs-empty-icon", html: icon("palette", 22) }),
        h("h3", null, "No variables yet"),
        h(
          "p",
          null,
          "Create a color, spacing, typography, radius, shadow, or motion variable. Captured components arrive with any custom properties that were found in their CSS.",
        ),
        h("div", { class: "cs-empty-actions" }, addButton),
      ),
      cssPreview,
    );
    return;
  }

  const toolbar = h("div", { class: "cs-panel-toolbar" }, addButton);
  host.append(toolbar);

  for (const variable of analysis.results) {
    const usage = variableUsageCount(cssTexts, variable.name);
    const row = h("article", { class: "cs-variable-card" });
    const nameRow = h(
      "div",
      { class: "cs-variable-head" },
      h("code", { class: "cs-variable-name", title: variable.name }, variable.name),
      h("span", { class: "cs-badge" }, GROUP_LABELS[variable.group] || "Other"),
      h(
        "span",
        { class: `cs-badge ${variable.scope === "root" ? "cs-badge-warning" : ""}` },
        variable.scope === "root" ? "Root scope (patch only)" : "Component scope",
      ),
      h("span", { class: "cs-badge cs-badge-accent", title: "var() references in CSS" }, `${usage} use${usage === 1 ? "" : "s"}`),
    );
    const valueInput = h("input", {
      type: "text",
      class: "cs-input cs-input-sm",
      "aria-label": `${variable.name} value`,
      value: variable.value || "",
      spellcheck: "false",
    });
    const darkInput = h("input", {
      type: "text",
      class: "cs-input cs-input-sm",
      "aria-label": `${variable.name} dark theme value`,
      value: variable.darkValue || "",
      placeholder: "Dark value (optional)",
      spellcheck: "false",
    });
    const errorBox = h("p", { class: "cs-field-error", role: "alert", hidden: true });
    const commit = (patch, input, label) => {
      const next = patch.value !== undefined ? patch : variable;
      if (patch.value !== undefined) {
        const validation = validateValue(variable.name, patch.value);
        if (!validation.ok) {
          errorBox.textContent = validation.error;
          errorBox.hidden = false;
          input.setAttribute("aria-invalid", "true");
          return;
        }
      }
      if (patch.darkValue) {
        const validation = validateValue(variable.name, patch.darkValue);
        if (!validation.ok) {
          errorBox.textContent = `Dark value: ${validation.error}`;
          errorBox.hidden = false;
          input.setAttribute("aria-invalid", "true");
          return;
        }
      }
      errorBox.hidden = true;
      input.removeAttribute("aria-invalid");
      const result = ws.updateVariable(variable.id, { ...patch, darkValue: patch.darkValue === undefined ? variable.darkValue : patch.darkValue.trim() });
      if (!result.ok) {
        errorBox.textContent = result.error;
        errorBox.hidden = false;
        return;
      }
      toast(`${label} updated. Component preview refreshed.`);
    };
    valueInput.addEventListener("change", () => commit({ value: valueInput.value.trim() }, valueInput, "Variable"));
    darkInput.addEventListener("change", () => commit({ darkValue: darkInput.value.trim() }, darkInput, "Dark value"));

    const groupSelect = h(
      "select",
      { class: "cs-select cs-select-sm", "aria-label": `${variable.name} group` },
      ...VARIABLE_GROUPS.map((group) => h("option", { value: group }, GROUP_LABELS[group])),
    );
    groupSelect.value = variable.group || "other";
    groupSelect.addEventListener("change", () => ws.updateVariable(variable.id, { group: groupSelect.value }));
    const scopeSelect = h(
      "select",
      { class: "cs-select cs-select-sm", "aria-label": `${variable.name} scope` },
      h("option", { value: "component" }, "Component scope"),
      h("option", { value: "root" }, "Root scope (CSS patch only)"),
    );
    scopeSelect.value = variable.scope || "component";
    scopeSelect.addEventListener("change", () => {
      const result = ws.updateVariable(variable.id, { scope: scopeSelect.value });
      if (result.ok) ws.renderInspectorBody();
    });

    const resolvedLine = [];
    resolvedLine.push(
      variable.ok
        ? `Resolved: ${variable.resolved}`
        : `Unresolved${variable.missing.length ? ` (missing ${variable.missing.join(", ")})` : ""}${variable.cycle ? ` (cycle ${variable.cycle.join(" → ")})` : ""}`,
    );
    if (variable.darkValue) resolvedLine.push(`Dark resolved: ${variable.resolvedDark ?? "unresolved"}`);
    if (variable.references?.length)
      resolvedLine.push(`References: ${variable.references.map((ref) => `${ref.name}${ref.fallback ? ` fallback ${ref.fallback}` : ""}`).join(", ")}`);
    if (variable.scope === "root") resolvedLine.push("Preview wraps component only; global :root is not modified.");

    const actions = h(
      "div",
      { class: "cs-variable-actions" },
      actionButton({ label: "Rename", iconName: "edit", onClick: () => renameVariable(ws, variable) }),
      actionButton({
        label: "Replace…",
        iconName: "swap",
        disabled: variables.length < 2,
        title:
          variables.length < 2
            ? "Add another variable to replace references with it"
            : "Rewrite references to this variable with another variable, then remove it",
        onClick: () => replaceVariable(ws, variable, variables),
      }),
      actionButton({ label: "Delete", iconName: "trash", variant: "danger", onClick: () => deleteVariable(ws, variable) }),
    );

    row.append(
      nameRow,
      h(
        "div",
        { class: "cs-variable-grid" },
        h("label", { class: "cs-field" }, h("span", { class: "cs-field-label" }, "Value"), valueInput),
        h("label", { class: "cs-field" }, h("span", { class: "cs-field-label" }, "Dark theme value"), darkInput),
        h("label", { class: "cs-field" }, h("span", { class: "cs-field-label" }, "Group"), groupSelect),
        h("label", { class: "cs-field" }, h("span", { class: "cs-field-label" }, "Scope"), scopeSelect),
      ),
      errorBox,
      h("p", { class: "cs-variable-meta" }, resolvedLine.join(" · ")),
      actions,
    );
    host.append(row);
  }

  host.append(cssPreview);
}

function openVariableDialog(ws, existing) {
  const nameInput = h("input", {
    type: "text",
    class: "cs-input",
    placeholder: "--brand-accent",
    value: existing?.name || "",
    spellcheck: "false",
    "aria-label": "Variable name",
  });
  const valueInput = h("input", {
    type: "text",
    class: "cs-input",
    placeholder: "#6d4cff or 12px",
    value: existing?.value || "",
    spellcheck: "false",
    "aria-label": "Variable value",
  });
  const darkInput = h("input", {
    type: "text",
    class: "cs-input",
    placeholder: "Optional dark theme value",
    value: existing?.darkValue || "",
    spellcheck: "false",
    "aria-label": "Dark theme value",
  });
  const groupSelect = h(
    "select",
    { class: "cs-select", "aria-label": "Variable group" },
    ...VARIABLE_GROUPS.map((group) => h("option", { value: group }, GROUP_LABELS[group])),
  );
  groupSelect.value = existing?.group || "color";
  const scopeSelect = h(
    "select",
    { class: "cs-select", "aria-label": "Variable scope" },
    h("option", { value: "component" }, "Component scope (default)"),
    h("option", { value: "root" }, "Root scope (CSS patch export only)"),
  );
  scopeSelect.value = existing?.scope || "component";
  const errorBox = h("p", { class: "cs-field-error", role: "alert", hidden: true });
  const form = h(
    "div",
    { class: "cs-form-stack" },
    h(
      "label",
      { class: "cs-field" },
      h("span", { class: "cs-field-label" }, "Name"),
      nameInput,
      h("p", { class: "cs-field-hint" }, "Starts with --. Renaming updates parsed var() references in CSS and inline styles."),
    ),
    h("label", { class: "cs-field" }, h("span", { class: "cs-field-label" }, "Value"), valueInput),
    h("label", { class: "cs-field" }, h("span", { class: "cs-field-label" }, "Dark theme value"), darkInput),
    h(
      "div",
      { class: "cs-context-grid" },
      h("label", { class: "cs-field" }, h("span", { class: "cs-field-label" }, "Group"), groupSelect),
      h("label", { class: "cs-field" }, h("span", { class: "cs-field-label" }, "Scope"), scopeSelect),
    ),
    h(
      "p",
      { class: "cs-field-hint" },
      "Component scope is applied to the component wrapper in previews and exports. Root scope is emitted only by the CSS patch export when explicitly enabled, so the destination page's :root is never changed by default.",
    ),
    errorBox,
  );
  let modal = null;
  const submit = () => {
    const normalized = normalizeVariableName(nameInput.value);
    if (!normalized.ok) {
      errorBox.textContent = normalized.error;
      errorBox.hidden = false;
      return;
    }
    const value = valueInput.value.trim();
    const validation = validateValue(normalized.name, value);
    if (!validation.ok) {
      errorBox.textContent = validation.error;
      errorBox.hidden = false;
      return;
    }
    if (darkInput.value.trim()) {
      const darkValidation = validateValue(normalized.name, darkInput.value.trim());
      if (!darkValidation.ok) {
        errorBox.textContent = `Dark value: ${darkValidation.error}`;
        errorBox.hidden = false;
        return;
      }
    }
    const result = existing
      ? ws.updateVariable(existing.id, { name: normalized.name, value, darkValue: darkInput.value.trim(), group: groupSelect.value, scope: scopeSelect.value })
      : ws.addVariable({ name: normalized.name, value, darkValue: darkInput.value.trim(), group: groupSelect.value, scope: scopeSelect.value });
    if (!result.ok) {
      errorBox.textContent = result.error;
      errorBox.hidden = false;
      return;
    }
    modal.close(true);
    toast(existing ? "Variable updated." : `Variable ${normalized.name} created.`);
    ws.renderInspectorBody();
  };
  modal = openDialog({
    title: existing ? "Edit variable" : "Add design variable",
    size: "sm",
    content: form,
    footer: h(
      "div",
      { class: "cs-inline-actions" },
      actionButton({ label: "Cancel", variant: "ghost", onClick: () => modal.close(false) }),
      actionButton({ label: existing ? "Save variable" : "Create variable", variant: "primary", iconName: "check", onClick: submit }),
    ),
  });
  nameInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      submit();
    }
  });
  setTimeout(() => nameInput.focus(), 0);
}

async function renameVariable(ws, variable) {
  const next = await promptDialog({
    title: "Rename variable",
    label: "New variable name",
    value: variable.name,
    helper:
      "References in component CSS, overrides, and inline styles are updated by parsing selectors and var() calls. Unrelated identifiers and strings stay unchanged.",
    confirmLabel: "Rename variable",
    validate: (text) => {
      const normalized = normalizeVariableName(text);
      if (!normalized.ok) return normalized.error;
      if (normalized.name !== variable.name && ws.project.variables.some((entry) => entry.name === normalized.name))
        return "Another variable already uses this name.";
      return true;
    },
  });
  if (!next) return;
  const normalized = normalizeVariableName(next);
  if (!normalized.ok || normalized.name === variable.name) return;
  const result = ws.renameVariable(variable.id, normalized.name);
  if (!result.ok) {
    toast(result.error, "error");
    return;
  }
  toast(`Renamed to ${normalized.name} and updated ${result.updated} location(s).`, "success");
  ws.renderInspectorBody();
}

async function replaceVariable(ws, variable, variables) {
  const choices = variables.filter((entry) => entry.id !== variable.id).map((entry) => entry.name);
  const target = await promptDialog({
    title: `Replace ${variable.name}`,
    label: "Target variable name",
    placeholder: choices[0] || "--target",
    helper: `Rewrite references of ${variable.name} to another defined variable, then remove ${variable.name}. Available: ${choices.join(", ")}.`,
    confirmLabel: "Replace and remove",
    validate: (text) => {
      const normalized = normalizeVariableName(text);
      if (!normalized.ok) return normalized.error;
      if (normalized.name === variable.name) return "Choose a different target variable.";
      if (!ws.project.variables.some((entry) => entry.name === normalized.name)) return "The target variable does not exist in this project.";
      return true;
    },
  });
  if (!target) return;
  const normalized = normalizeVariableName(target);
  if (!normalized.ok) return;
  const result = ws.replaceVariable(variable.id, normalized.name);
  if (!result.ok) {
    toast(result.error, "error");
    return;
  }
  toast(`Replaced ${variable.name} with ${normalized.name} in ${result.updated} location(s) and removed it.`, "success");
  ws.renderInspectorBody();
}

async function deleteVariable(ws, variable) {
  const usage = variableUsageCount([ws.project.component.css, ws.project.component.overridesCss], variable.name);
  const confirmed = await confirmDialog({
    title: "Delete variable?",
    message:
      usage > 0
        ? `${variable.name} is referenced ${usage} time(s) in CSS. Deleting the definition leaves those references unresolved unless you rename or replace first. Continue?`
        : `Delete ${variable.name} from this project?`,
    confirmLabel: "Delete variable",
    danger: true,
  });
  if (!confirmed) return;
  const result = ws.removeVariable(variable.id);
  if (!result.ok) {
    toast(result.error, "error");
    return;
  }
  toast(`${variable.name} deleted.${usage > 0 ? " References are now unresolved." : ""}`, usage > 0 ? "warn" : "info");
  ws.renderInspectorBody();
}
