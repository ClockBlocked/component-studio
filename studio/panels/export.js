import { h, clear, icon, actionButton, openDialog, copyToClipboard, downloadText, toast, formatBytes } from "../ui.js";
import { slugify } from "../../shared/project.js";
import { selectorFragility } from "../../shared/selector.js";
import { validatePatchSelector } from "../../shared/export.js";

const enc = new TextEncoder();

function toBytes(value) {
  if (typeof value === "string") return enc.encode(value);
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  return enc.encode(String(value ?? ""));
}

function isTextPath(path, value) {
  if (typeof value === "string") return true;
  return /\.(html|css|js|json|md|txt|svg)$/i.test(path);
}

function decodeText(bytes) {
  return new TextDecoder().decode(bytes);
}

export function openExportDialog(ws) {
  const project = ws.project;
  const state = {
    kind: "standalone",
    includeJs: false,
    includeRootVariables: false,
    selector: ws.patchSelector || project.liveBinding?.sourceSelector || "",
    result: null,
    files: {},
    fileList: [],
    selected: null,
    error: "",
    busy: false,
    builtAt: null,
  };
  if ((project.variables ?? []).some((variable) => variable.scope === "root")) state.includeRootVariables = false;

  const controlsHost = h("div", { class: "cs-export-controls" });
  const resultHost = h("div", { class: "cs-export-result" });
  const body = h("div", { class: "cs-export-layout" }, controlsHost, resultHost);
  const modal = openDialog({
    title: "Export component",
    subtitle: "Clean files without Studio, extension, or session artifacts",
    size: "xl",
    content: body,
  });

  const effectiveProject = () => {
    if (state.kind !== "patch") return project;
    const cleanSelector = state.selector.trim();
    const fragileInfo = cleanSelector ? selectorFragility(cleanSelector, { hasStableAnchor: false }) : { fragile: true };
    const copy = JSON.parse(JSON.stringify(project));
    copy.liveBinding = { ...(copy.liveBinding || {}), sourceSelector: cleanSelector, fragile: Boolean(fragileInfo.fragile) };
    return copy;
  };

  const renderControls = () => {
    clear(controlsHost);
    const kindGroup = h("div", { class: "cs-segmented", role: "radiogroup", "aria-label": "Export type" });
    const kinds = [
      ["standalone", "Standalone component", "HTML, scoped CSS, optional JS, assets, demo page, integration notes"],
      ["patch", "Minimal CSS patch", "Only Studio-owned overrides and component variables for an existing page"],
      ["project", "Editable project file", "Portable project JSON with variations, checkpoints, variables, and settings"],
    ];
    for (const [id, label, hint] of kinds) {
      const selected = state.kind === id;
      const button = h(
        "button",
        { type: "button", class: `cs-segment ${selected ? "is-active" : ""}`, role: "radio", "aria-checked": String(selected), title: hint },
        h("strong", null, label),
        h("small", null, hint),
      );
      button.addEventListener("click", () => {
        state.kind = id;
        state.result = null;
        state.files = {};
        state.fileList = [];
        state.selected = null;
        state.error = "";
        renderControls();
        renderResult();
      });
      kindGroup.append(button);
    }
    controlsHost.append(kindGroup);

    const options = h("div", { class: "cs-export-options" });
    if (state.kind === "standalone") {
      if (project.component.js?.trim()) {
        const includeJs = h("input", { type: "checkbox", checked: state.includeJs });
        includeJs.addEventListener("change", () => {
          state.includeJs = includeJs.checked;
        });
        options.append(
          h("label", { class: "cs-chip cs-check-chip" }, includeJs, h("span", null, "Include Studio-authored JavaScript (component.js)")),
          h(
            "p",
            { class: "cs-field-hint" },
            "JavaScript from the source page was never captured. Only code written in the workspace is exported, and only when you select this option. It is not run during export.",
          ),
        );
      } else {
        options.append(h("p", { class: "cs-field-hint" }, "No JavaScript is authored in this project, so component.js is omitted."));
      }
      if ((project.variables ?? []).some((variable) => variable.scope === "root")) {
        options.append(
          h(
            "p",
            { class: "cs-field-warning" },
            "Root-scoped variables are omitted from the standalone export so the destination page is not changed. Use the CSS patch export with root variables enabled if the host page should receive them.",
          ),
        );
      }
    } else if (state.kind === "patch") {
      const input = h("input", {
        type: "text",
        class: "cs-input cs-input-mono",
        value: state.selector,
        placeholder: ".music-row:nth-of-type(2)",
        "aria-label": "Destination selector",
        spellcheck: "false",
      });
      const info = h("p", { class: "cs-field-hint", style: { margin: "0" } });
      const updateInfo = () => {
        const validation = validatePatchSelector(input.value);
        if (!validation.ok) {
          info.textContent = validation.error;
          info.className = "cs-field-error";
          input.setAttribute("aria-invalid", "true");
          return;
        }
        input.removeAttribute("aria-invalid");
        const fragile = selectorFragility(validation.value, { hasStableAnchor: false });
        info.className = fragile.fragile ? "cs-field-warning" : "cs-field-hint";
        info.textContent = fragile.fragile
          ? `Fragile positional selector: ${fragile.reasons.join("; ")}. Review it on the destination page; a broader rule could match multiple elements.`
          : "This selector looks stable. It still applies to every element it matches.";
      };
      input.addEventListener("input", () => {
        state.selector = input.value;
        updateInfo();
      });
      updateInfo();
      options.append(
        h("label", { class: "cs-field" }, h("span", { class: "cs-field-label" }, "Destination selector (review or replace)"), input, info),
        h(
          "p",
          { class: "cs-field-hint" },
          "The patch contains only overrides in component.overridesCss and variable definitions. If the selector changes, the exported rule targets the new selector; markup changes are never included in a patch.",
        ),
      );
      if ((project.variables ?? []).some((variable) => variable.scope === "root")) {
        const rootToggle = h("input", { type: "checkbox", checked: state.includeRootVariables });
        rootToggle.addEventListener("change", () => {
          state.includeRootVariables = rootToggle.checked;
        });
        options.append(
          h("label", { class: "cs-chip cs-check-chip" }, rootToggle, h("span", null, "Include root-scoped variables in :root")),
          h(
            "p",
            { class: "cs-field-warning" },
            "Root-scoped variables affect the whole destination page when enabled. Keep this off if the component should stay self-contained.",
          ),
        );
      }
    } else {
      options.append(
        h(
          "p",
          { class: "cs-field-hint" },
          "The project file keeps schema version, component sources, original snapshot, variables, states, responsive settings, variations, checkpoints, conversion report, approved assets, and metadata. Opening it in a clean workspace restores the editable project. Live binding is limited to safe source metadata.",
        ),
        project.component.js?.trim()
          ? h("p", { class: "cs-field-hint" }, "Authored JavaScript is kept inert inside the project file until you press Run.")
          : null,
      );
    }
    controlsHost.append(options);

    const buildBtn = actionButton({
      label: state.busy ? "Preparing export…" : "Prepare export",
      iconName: state.busy ? "settings" : "layers",
      variant: "primary",
      disabled: state.busy,
      onClick: () => buildExport(),
    });
    controlsHost.append(h("div", { class: "cs-inline-actions" }, buildBtn));
  };

  const renderResult = () => {
    clear(resultHost);
    if (state.error) {
      resultHost.append(h("p", { class: "cs-inline-error", role: "alert" }, state.error));
      return;
    }
    if (!state.result) {
      resultHost.append(
        h(
          "div",
          { class: "cs-export-placeholder" },
          h("div", { class: "cs-empty-icon", html: icon("download", 20) }),
          h("h3", null, "Nothing is exported yet"),
          h(
            "p",
            null,
            "Choose an export type and press Prepare export. You will review the final file list, dependencies, missing assets, and unresolved behavior before downloading anything.",
          ),
        ),
      );
      return;
    }
    const { result, files, fileList } = state;
    const summary = h(
      "div",
      { class: "cs-export-summary" },
      h(
        "div",
        { class: "cs-card-title-row" },
        h("h3", null, "Final export"),
        h("span", { class: "cs-badge cs-badge-success" }, `${fileList.length} file${fileList.length === 1 ? "" : "s"}`),
      ),
      h(
        "dl",
        { class: "cs-kv-list" },
        kv("Export type", state.kind === "standalone" ? "Standalone component" : state.kind === "patch" ? "Minimal CSS patch" : "Editable Studio project"),
        kv("Total size", formatBytes(fileList.reduce((sum, entry) => sum + entry.bytes, 0))),
        valueOrNull("Scope class", result.scope ? `.${result.scope}` : null),
        valueOrNull("Selected", state.selected),
      ),
    );
    if (result.warnings?.length) {
      const list = h("ul", { class: "cs-review-list cs-review-warn" });
      for (const warning of result.warnings) list.append(h("li", null, warning));
      summary.append(h("h4", { class: "cs-subhead" }, "Warnings"), list);
    }
    if (result.missingAssets?.length) {
      summary.append(h("h4", { class: "cs-subhead" }, "Missing or external assets"));
      const list = h("ul", { class: "cs-review-list cs-review-warn" });
      for (const asset of result.missingAssets) {
        list.append(
          h(
            "li",
            null,
            `${asset.kind || "resource"} · ${asset.url || asset.resolved || "(unresolved)"} — ${asset.status || "not embedded"}. Add a local replacement asset if the exported component needs it.`,
          ),
        );
      }
      summary.append(
        list,
        h("p", { class: "cs-field-hint" }, "External resource references are disabled in the exported preview and are not fetched automatically."),
      );
    }
    if (result.behaviorNotes?.length) {
      summary.append(h("h4", { class: "cs-subhead" }, "Behavior and dependencies"));
      const list = h("ul", { class: "cs-review-list" });
      for (const note of result.behaviorNotes) list.append(h("li", null, note));
      summary.append(list);
    }
    if (result.report?.selector) {
      summary.append(
        h(
          "p",
          { class: "cs-field-hint" },
          `Patch selector: ${result.report.selector}. ${result.report.fragile ? "Marked fragile in the project binding." : "Marked stable."} Root variables included: ${result.report.rootVariablesIncluded ? "yes" : "no"}.`,
        ),
      );
    }

    const fileListHost = h("div", { class: "cs-export-files" });
    for (const entry of fileList) {
      const selected = state.selected === entry.path;
      const button = h(
        "button",
        {
          type: "button",
          class: `cs-export-file ${selected ? "is-active" : ""}`,
          "aria-pressed": String(selected),
          onClick: () => {
            state.selected = entry.path;
            renderResult();
          },
        },
        h("span", { class: "cs-export-file-name" }, entry.path),
        h("span", { class: "cs-export-file-meta" }, `${entry.kind || "file"} · ${formatBytes(entry.bytes)}`),
      );
      fileListHost.append(button);
    }
    const selectedValue = state.selected ? files[state.selected] : null;
    const previewText =
      selectedValue === null || selectedValue === undefined
        ? ""
        : isTextPath(state.selected, selectedValue)
          ? typeof selectedValue === "string"
            ? selectedValue
            : decodeText(selectedValue)
          : "";
    const preview = h(
      "div",
      { class: "cs-export-preview" },
      h("h4", { class: "cs-subhead" }, state.selected ? `Preview — ${state.selected}` : "Select a file"),
      previewText
        ? h(
            "pre",
            { class: "cs-code-preview cs-code-compact" },
            previewText.length > 16000 ? `${previewText.slice(0, 16000)}\n… preview truncated; copy or download for the complete file.` : previewText,
          )
        : h(
            "p",
            { class: "cs-field-hint" },
            state.selected
              ? "Binary asset. Download the file or ZIP to inspect it."
              : "Select a file from the list to preview its text. Binary assets are included in downloads.",
          ),
    );
    const actions = h(
      "div",
      { class: "cs-inline-actions cs-export-actions" },
      actionButton({
        label: "Copy selected file",
        iconName: "copy",
        disabled: !state.selected || !previewText,
        onClick: async () => {
          const ok = await copyToClipboard(previewText);
          toast(ok ? `${state.selected} copied.` : "Clipboard is not available.", ok ? "info" : "error");
        },
      }),
      actionButton({ label: "Download selected file", iconName: "download", disabled: !state.selected, onClick: () => downloadSelected() }),
      actionButton({ label: "Download ZIP bundle", iconName: "layers", variant: "primary", onClick: () => downloadZip() }),
      actionButton({
        label: "Download project JSON",
        iconName: "save",
        title: "Always available: portable editable project",
        onClick: () => downloadProjectJson(),
      }),
    );
    resultHost.append(summary, fileListHost, preview, actions);
  };

  const buildExport = async () => {
    state.error = "";
    state.busy = true;
    state.result = null;
    renderControls();
    renderResult();
    try {
      await new Promise((resolve) => setTimeout(resolve, 25));
      let result;
      if (state.kind === "patch") {
        const validation = validatePatchSelector(state.selector);
        if (!validation.ok) throw new Error(validation.error);
        const { buildCssPatch } = await import("../../shared/export.js");
        result = buildCssPatch(effectiveProject(), { selector: validation.value, includeRootVariables: state.includeRootVariables });
        ws.patchSelector = validation.value;
      } else if (state.kind === "project") {
        const { buildProjectExport } = await import("../../shared/export.js");
        result = buildProjectExport(project);
        result.files = { [result.filename]: result.json };
      } else {
        const { buildStandaloneExport } = await import("../../shared/export.js");
        result = await buildStandaloneExport(project, { includeJs: state.includeJs });
      }
      const files = result.files || {};
      const orderedPaths = Object.keys(files).sort((a, b) => a.localeCompare(b));
      const sortedFiles = Object.fromEntries(orderedPaths.map((path) => [path, files[path]]));
      const fileList = (
        result.fileList?.length ? [...result.fileList] : orderedPaths.map((path) => ({ path, bytes: toBytes(files[path]).byteLength, kind: "file" }))
      ).sort((a, b) => a.path.localeCompare(b.path));
      state.result = result;
      state.files = sortedFiles;
      state.fileList = fileList;
      state.selected = orderedPaths.find((path) => path.endsWith(".html")) || orderedPaths[0] || null;
      state.builtAt = new Date().toISOString();
      if (!orderedPaths.length) state.error = "The export produced no files. Check the project content and warnings.";
    } catch (error) {
      state.error = error?.name === "ExportError" ? error.message : error?.message || "The export could not be prepared.";
    }
    state.busy = false;
    renderControls();
    renderResult();
  };

  const downloadSelected = async () => {
    if (!state.selected) return;
    const value = state.files[state.selected];
    const name = state.selected.split("/").pop();
    const bytes = toBytes(value);
    const mime = /\.html$/.test(name)
      ? "text/html;charset=utf-8"
      : /\.css$/.test(name)
        ? "text/css;charset=utf-8"
        : /\.js$/.test(name)
          ? "text/javascript;charset=utf-8"
          : /\.json$/.test(name)
            ? "application/json;charset=utf-8"
            : /\.md$/.test(name)
              ? "text/markdown;charset=utf-8"
              : "application/octet-stream";
    const blob = new Blob([bytes], { type: mime });
    const { downloadBlob } = await import("../ui.js");
    downloadBlob(name, blob);
    toast(`${name} downloaded.`);
  };

  const downloadZip = async () => {
    try {
      const { zipSync } = await import("fflate");
      const zippable = {};
      for (const path of Object.keys(state.files).sort((a, b) => a.localeCompare(b))) {
        zippable[path] = [toBytes(state.files[path]), { mtime: new Date(Date.UTC(1980, 0, 1, 0, 0, 0)) }];
      }
      // Include the editable project file beside the exported output so the ZIP is self-contained.
      if (state.kind !== "project") {
        const { buildProjectExport } = await import("../../shared/export.js");
        const projectFile = buildProjectExport(project);
        zippable[projectFile.filename] = [toBytes(projectFile.json), { mtime: new Date(Date.UTC(1980, 0, 1, 0, 0, 0)) }];
      }
      const bytes = zipSync(zippable, { level: 6 });
      const baseName = slugify(project.name, "component");
      const suffix = state.kind === "standalone" ? "standalone" : state.kind === "patch" ? "css-patch" : "project";
      const { downloadBlob } = await import("../ui.js");
      downloadBlob(`${baseName}-${suffix}.zip`, new Blob([bytes], { type: "application/zip" }));
      toast("ZIP bundle downloaded.");
    } catch (error) {
      toast(`ZIP could not be generated: ${error.message}`, "error");
    }
  };

  const downloadProjectJson = () => {
    try {
      // Project JSON is synchronous and safe to generate from the current draft.
      import("../../shared/export.js")
        .then(({ buildProjectExport }) => {
          const projectFile = buildProjectExport(project);
          downloadText(projectFile.filename, projectFile.json, "application/json;charset=utf-8");
          toast("Project file downloaded.");
        })
        .catch((error) => toast(error.message, "error"));
    } catch (error) {
      toast(error.message, "error");
    }
  };

  renderControls();
  renderResult();
  return modal;
}

function kv(label, value) {
  return h("div", { class: "cs-kv-row" }, h("dt", null, label), h("dd", null, value));
}

function valueOrNull(label, value) {
  return value ? kv(label, value) : null;
}
