import { h, clear, icon, iconButton, actionButton, confirmDialog, openDialog, copyToClipboard, downloadText, toast, formatDate } from "../ui.js";
import { buildPreviewDocument, createPreviewFrame } from "../preview.js";
import { validateConversionRename, conversionSummary } from "../tailwind.js";

export function renderConvertPanel(ws, host) {
  host.className = "cs-inspector-body";
  clear(host);
  const draft = ws.convertDraft;
  const saved = ws.project.conversion;

  const summaryCard = h(
    "section",
    { class: "cs-panel-card" },
    h(
      "div",
      { class: "cs-card-title-row" },
      h("h3", null, "Tailwind & utility conversion"),
      h("span", { class: "cs-badge cs-badge-accent" }, "Evidence based"),
    ),
    h(
      "p",
      { class: "cs-field-hint", style: { margin: "0" } },
      "Convert utility-styled components (including Tailwind v3/v4 output and Tailwind-based libraries such as Preline UI) into readable HTML and ordinary CSS with no Tailwind runtime. The converter uses compiled CSS rules as evidence: a class name alone is never treated as proof of its meaning. It does not guess unobserved states, variants, or breakpoints.",
    ),
    saved
      ? h(
          "div",
          { class: "cs-conversion-status" },
          h(
            "span",
            { class: `cs-badge ${saved.applied ? "cs-badge-success" : "cs-badge-warning"}` },
            saved.applied ? "Applied to draft" : "Review saved, not applied",
          ),
          h("span", null, `${conversionSummary(saved.report)} · ${formatDate(saved.generatedAt)}`),
        )
      : null,
    saved?.applied
      ? h(
          "div",
          { class: "cs-inline-actions" },
          actionButton({
            label: "Review saved conversion",
            iconName: "eye",
            onClick: () => openConversionReview(ws, saved.result ?? ws.project.conversion, saved),
          }),
          actionButton({ label: "Revert draft to original snapshot", iconName: "revert", variant: "danger", onClick: () => revertConversion(ws) }),
        )
      : null,
  );
  host.append(summaryCard);

  const sourceSelect = h(
    "select",
    { class: "cs-select", "aria-label": "Conversion source" },
    h("option", { value: "original" }, "Original captured snapshot"),
    h("option", { value: "current" }, "Current draft HTML and CSS"),
  );
  sourceSelect.value = draft.source || (saved?.applied ? "original" : "current");
  const classMode = h(
    "select",
    { class: "cs-select", "aria-label": "Generated class strategy" },
    h("option", { value: "scoped" }, "Generate component-scoped names (remove utility classes)"),
    h("option", { value: "preserve" }, "Keep existing utility class names in markup"),
  );
  classMode.value = draft.classMode || "scoped";
  const prefix = h("input", { type: "text", class: "cs-input", value: draft.prefix || "cs", "aria-label": "Generated class prefix", spellcheck: "false" });
  const preserveMeaningful = h("input", { type: "checkbox", checked: draft.preserveMeaningful !== false });
  const evidenceInput = h("input", { type: "file", accept: ".css,text/css", class: "cs-file-input", "aria-label": "Import compiled stylesheet" });
  const evidenceNote = h(
    "p",
    { class: "cs-field-hint", style: { margin: "0" } },
    draft.evidenceName
      ? `Imported stylesheet: ${draft.evidenceName} (${draft.evidenceCss.length.toLocaleString()} characters)`
      : "Optional: import a compiled stylesheet if page rules could not be read from CSSOM. Evidence is read as text only; nothing is fetched.",
  );
  evidenceInput.addEventListener("change", async () => {
    const file = evidenceInput.files?.[0];
    if (!file) return;
    if (file.size > 900000) {
      toast("Stylesheet is larger than 900 KB. Import a smaller compiled component stylesheet.", "error");
      evidenceInput.value = "";
      return;
    }
    draft.evidenceCss = await file.text();
    draft.evidenceName = file.name;
    ws.convertDraft = { ...draft };
    evidenceNote.textContent = `Imported stylesheet: ${draft.evidenceName} (${draft.evidenceCss.length.toLocaleString()} characters)`;
    toast("Compiled stylesheet attached as conversion evidence.");
  });

  const form = h(
    "section",
    { class: "cs-panel-card" },
    h("div", { class: "cs-card-title-row" }, h("h3", null, "Conversion options")),
    h("label", { class: "cs-field" }, h("span", { class: "cs-field-label" }, "Source markup & CSS"), sourceSelect),
    h("label", { class: "cs-field" }, h("span", { class: "cs-field-label" }, "Class strategy"), classMode),
    h(
      "div",
      { class: "cs-context-grid" },
      h("label", { class: "cs-field" }, h("span", { class: "cs-field-label" }, "Generated name prefix"), prefix),
      h("label", { class: "cs-field" }, h("span", { class: "cs-field-label" }, "Evidence stylesheet"), evidenceInput),
    ),
    h(
      "label",
      { class: "cs-chip cs-check-chip" },
      preserveMeaningful,
      h("span", null, "Preserve meaningful application classes in markup and a reference mapping"),
    ),
    evidenceNote,
    h(
      "p",
      { class: "cs-field-hint" },
      "Rules come from the captured CSS (or the imported stylesheet). Selector escaping, source order, media/container conditions, custom properties, fallbacks, !important, and keyframe references are preserved. Tailwind cascade layers are flattened to component CSS in source order. A local .cs-tw wrapper keeps preflight effects away from the destination page.",
    ),
  );
  const runButton = actionButton({
    label: "Run conversion",
    iconName: "play",
    variant: "primary",
    onClick: async () => {
      ws.convertDraft = {
        source: sourceSelect.value,
        classMode: classMode.value,
        prefix: prefix.value.trim() || "cs",
        preserveMeaningful: preserveMeaningful.checked,
        renames: draft.renames || {},
        evidenceCss: draft.evidenceCss || "",
        evidenceName: draft.evidenceName || "",
      };
      runButton.disabled = true;
      clear(runButton);
      runButton.append(h("span", { class: "cs-spinner", "aria-hidden": "true" }), h("span", null, "Converting…"));
      await new Promise((resolve) => setTimeout(resolve, 30));
      const result = ws.runConversion();
      runButton.disabled = false;
      clear(runButton);
      runButton.append(h("span", null, "Run conversion"));
      if (!result.ok) {
        toast(result.error || "Conversion failed.", "error", 6000);
        return;
      }
      openConversionReview(ws, result, ws.project.conversion);
      renderConvertPanel(ws, host);
    },
  });
  form.append(h("div", { class: "cs-inline-actions" }, runButton));
  host.append(form);

  if (saved && saved.report) {
    host.append(
      h(
        "section",
        { class: "cs-panel-card" },
        h("h4", { class: "cs-subhead", style: { marginTop: "0" } }, "Latest report summary"),
        h(
          "dl",
          { class: "cs-kv-list" },
          kv("Utility classes", String(saved.report.utilityCount ?? 0)),
          kv("Sourced from rules", String(saved.report.sourcedCount ?? 0)),
          kv("Unresolved items", String(saved.report.unresolvedCount ?? 0)),
          kv("Rules copied", String(saved.report.ruleCount ?? 0)),
          kv("Variables emitted", String(saved.report.variableCount ?? 0)),
          kv("Source", saved.report.source === "original" ? "Original snapshot" : "Draft at conversion time"),
        ),
        h(
          "div",
          { class: "cs-inline-actions" },
          actionButton({
            label: "Copy report",
            iconName: "copy",
            onClick: async () => {
              await copyToClipboard(saved.reportText || "");
              toast("Conversion report copied.");
            },
          }),
          actionButton({
            label: "Download report",
            iconName: "download",
            onClick: () => downloadText("CONVERSION_REPORT.md", saved.reportText || "", "text/markdown;charset=utf-8"),
          }),
        ),
      ),
    );
  }
}

function kv(label, value) {
  return h("div", { class: "cs-kv-row" }, h("dt", null, label), h("dd", null, value));
}

function revertConversion(ws) {
  confirmDialog({
    title: "Revert draft to the original snapshot?",
    message:
      "This restores the captured HTML and CSS saved in the project's original snapshot. Conversion reports stay in history only if you export first; current draft markup and CSS, including visual overrides, are replaced. Variations and assets are kept.",
    confirmLabel: "Restore original snapshot",
    danger: true,
  }).then((ok) => {
    if (!ok) return;
    const result = ws.revertConversions();
    if (!result.ok) {
      toast(result.error, "error");
      return;
    }
    toast("Draft restored from the original snapshot.", "success");
  });
}

export async function openConversionReview(ws, result, savedMeta = null) {
  const draft = ws.convertDraft;
  const data = result.result ?? result;
  const storedSource = savedMeta?.sourceHtml !== undefined ? { html: savedMeta.sourceHtml, css: savedMeta.sourceCss ?? "" } : null;
  const sourceProject =
    result.sourceProject ?? storedSource ?? (draft?.source === "original" || savedMeta?.source === "original" ? ws.project.original : ws.project.component);
  const sourceHtml = String(sourceProject?.html ?? ws.project.original.html);
  const originalCss = String(sourceProject?.css ?? ws.project.original.css);

  const mappingRenames = { ...(draft.renames || {}) };
  const applyBtn = actionButton({
    label: "Apply to draft",
    iconName: "check",
    variant: "primary",
    onClick: async () => {
      const ok = await confirmDialog({
        title: "Apply converted HTML and CSS?",
        message:
          "The draft HTML and CSS are replaced by the converted output. Visual overrides that targeted the previous root are cleared; the original captured snapshot stays available for comparison and reconversion. Your authored JavaScript is kept and stays inert until Run.",
        confirmLabel: "Apply conversion",
      });
      if (!ok) return;
      const applied = ws.applyConversion(data);
      if (!applied.ok) {
        toast(applied.error, "error");
        return;
      }
      modal.close(true);
      toast("Converted markup and CSS applied to the draft.", "success");
    },
  });
  let modal = null;
  const bodyHost = h("div", { class: "cs-review" });
  const tabs = [
    ["review", "Differences"],
    ["mapping", "Class mapping"],
    ["css", "Generated CSS"],
    ["report", "Report"],
    ["preview", "Preview"],
  ];
  let active = "review";
  const tabBar = h("div", { class: "cs-tabs", role: "tablist", "aria-label": "Conversion review views" });
  const content = h("div", { class: "cs-review-body" });
  const renderTab = async () => {
    clear(content);
    for (const button of tabBar.children) button.setAttribute("aria-selected", String(button.dataset.tab === active));
    if (active === "review") {
      const stats = h(
        "div",
        { class: "cs-review-stats" },
        stat("Source", data.report?.source === "original" ? "Original snapshot" : "Current draft"),
        stat("Utility classes", `${data.report?.sourcedCount ?? 0} sourced / ${data.report?.utilityCount ?? 0} used`),
        stat("Unresolved", String(data.report?.unresolvedCount ?? 0)),
        stat("Rules copied", String(data.report?.ruleCount ?? 0)),
        stat("Variables emitted", String(data.report?.variableCount ?? 0)),
        stat("Wrapper", `.${data.wrapper || "cs-tw"}`),
      );
      content.append(stats);
      const unresolved = data.unresolved ?? [];
      if (unresolved.length) {
        content.append(h("h4", { class: "cs-subhead" }, "Unresolved dependencies and behavior"));
        const list = h("ul", { class: "cs-review-list cs-review-warn" });
        for (const item of unresolved) list.append(h("li", null, h("strong", null, `${item.token}: `), item.message));
        content.append(list);
      }
      const deps = data.dependencies ?? [];
      if (deps.length) {
        content.append(h("h4", { class: "cs-subhead" }, "Context dependencies"));
        const list = h("ul", { class: "cs-review-list" });
        for (const item of deps) list.append(h("li", null, h("code", null, item.name), ` — ${item.hint} (${item.count} reference(s))`));
        content.append(list);
      }
      if (data.warnings?.length) {
        content.append(h("h4", { class: "cs-subhead" }, "Warnings"));
        content.append(h("ul", { class: "cs-review-list cs-review-warn" }, ...data.warnings.map((warning) => h("li", null, warning))));
      }
      content.append(h("h4", { class: "cs-subhead" }, "Original markup"));
      content.append(h("pre", { class: "cs-code-preview cs-code-compact" }, sourceHtml.trim() || "/* empty */"));
      content.append(h("h4", { class: "cs-subhead" }, "Proposed markup"));
      content.append(h("pre", { class: "cs-code-preview cs-code-compact" }, data.html || "/* empty */"));
      content.append(
        h(
          "p",
          { class: "cs-field-hint" },
          `Meaningful classes preserved: ${data.meaningful?.length ? data.meaningful.map((name) => `.${name}`).join(", ") : "none"}. A .${data.wrapper || "cs-tw"} wrapper is added around the component so base/preflight rules stay local.`,
        ),
      );
    } else if (active === "mapping") {
      content.append(
        h(
          "p",
          { class: "cs-field-hint" },
          "Rename generated classes below, then regenerate the review. Changes are applied only when you choose “Apply to draft”. Preserve-meaningful classes stays a clear reference mapping.",
        ),
      );
      const table = h("div", { class: "cs-mapping-table" });
      table.append(
        h(
          "div",
          { class: "cs-mapping-row cs-mapping-head" },
          h("span", null, "Original utility"),
          h("span", null, "Exported class"),
          h("span", null, "Rules"),
          h("span", null, "Status"),
          h("span", null, "Variants"),
        ),
      );
      for (const row of data.mapping ?? []) {
        const input = h("input", {
          type: "text",
          class: "cs-input cs-input-sm",
          "aria-label": `Rename generated class for ${row.token}`,
          value: mappingRenames[row.token] ?? row.className,
          disabled: data.classMode === "preserve",
          spellcheck: "false",
        });
        input.addEventListener("change", () => {
          const check = validateConversionRename(input.value);
          if (!check.ok) {
            input.setAttribute("aria-invalid", "true");
            toast(check.error, "error");
            return;
          }
          input.removeAttribute("aria-invalid");
          if (check.value) mappingRenames[row.token] = check.value;
          else delete mappingRenames[row.token];
        });
        table.append(
          h(
            "div",
            { class: "cs-mapping-row" },
            h("code", null, row.token),
            h("div", null, input, data.classMode === "preserve" ? h("small", { class: "cs-field-hint" }, "Markup keeps original class") : null),
            h("span", null, String(row.rules)),
            h("span", { class: `cs-badge ${row.status === "sourced" ? "cs-badge-success" : "cs-badge-warning"}` }, row.status),
            h("span", null, row.variants?.join(" : ") || "base"),
          ),
        );
      }
      content.append(table);
      content.append(
        h(
          "div",
          { class: "cs-inline-actions" },
          actionButton({
            label: "Apply renames & regenerate",
            iconName: "restart",
            onClick: async () => {
              const opts = {
                ...(draft || {}),
                source: savedMeta?.source || draft?.source || (data.report?.source === "original" ? "original" : "current"),
                classMode: data.classMode,
                prefix: data.prefix || draft?.prefix || "cs",
                renames: mappingRenames,
              };
              ws.convertDraft = opts;
              modal.close(true);
              await ws.runAndOpenConversionReview();
            },
          }),
        ),
      );
    } else if (active === "css") {
      content.append(
        h(
          "div",
          { class: "cs-inline-actions" },
          actionButton({
            label: "Copy CSS",
            iconName: "copy",
            onClick: async () => {
              await copyToClipboard(data.css || "");
              toast("Converted CSS copied.");
            },
          }),
          actionButton({ label: "Download CSS", iconName: "download", onClick: () => downloadText("component.css", data.css || "", "text/css;charset=utf-8") }),
        ),
      );
      content.append(h("pre", { class: "cs-code-preview" }, data.css?.trim() || "/* No CSS rules could be sourced. */"));
      content.append(
        h(
          "p",
          { class: "cs-field-hint" },
          `Evidence CSS length: ${(originalCss || "").length.toLocaleString()} characters${draft?.evidenceName ? ` + imported ${draft.evidenceName}` : ""}. Selectors are unscoped in the review; the preview and exports scope everything under the component wrapper.`,
        ),
      );
    } else if (active === "report") {
      content.append(
        h(
          "div",
          { class: "cs-inline-actions" },
          actionButton({
            label: "Copy report",
            iconName: "copy",
            onClick: async () => {
              await copyToClipboard(data.reportText || "");
              toast("Report copied.");
            },
          }),
          actionButton({
            label: "Download report",
            iconName: "download",
            onClick: () => downloadText("CONVERSION_REPORT.md", data.reportText || "", "text/markdown;charset=utf-8"),
          }),
        ),
      );
      content.append(h("pre", { class: "cs-code-preview" }, data.reportText || "No report was produced."));
    } else if (active === "preview") {
      content.append(
        h(
          "p",
          { class: "cs-field-hint" },
          "Both previews are inert, sandboxed frames with remote resources disabled. The converted preview uses only the proposed HTML and CSS; Tailwind and Preline are not loaded.",
        ),
      );
      const frames = h("div", { class: "cs-review-previews" });
      const convertedHost = h(
        "div",
        { class: "cs-review-preview-pane" },
        h("h4", { class: "cs-subhead" }, "Converted output"),
        h("div", { class: "cs-review-frame" }, h("span", { class: "cs-field-hint" }, "Rendering…")),
      );
      const currentHost = h(
        "div",
        { class: "cs-review-preview-pane" },
        h("h4", { class: "cs-subhead" }, "Current draft"),
        h("div", { class: "cs-review-frame" }, h("span", { class: "cs-field-hint" }, "Rendering…")),
      );
      frames.append(currentHost, convertedHost);
      content.append(frames);
      try {
        const convertedProject = {
          ...ws.project,
          component: { ...ws.project.component, html: data.html, css: data.css, overridesCss: "", js: "" },
          variables: [],
        };
        const convertedDoc = await buildPreviewDocument(convertedProject, { includeOverrides: true, theme: ws.previewTheme || "light" });
        const convertedFrame = createPreviewFrame(convertedDoc.srcdoc, { title: "Converted component preview" });
        clear(convertedHost.querySelector(".cs-review-frame"));
        convertedHost.querySelector(".cs-review-frame").appendChild(convertedFrame);
      } catch (error) {
        clear(convertedHost.querySelector(".cs-review-frame"));
        convertedHost.querySelector(".cs-review-frame").append(h("p", { class: "cs-inline-error" }, `Could not render converted preview: ${error.message}`));
      }
      try {
        const currentDoc = await buildPreviewDocument(ws.project, {
          includeOverrides: true,
          state: ws.editState,
          selectedPath: ws.selectionPath,
          theme: ws.previewTheme || "light",
        });
        const currentFrame = createPreviewFrame(currentDoc.srcdoc, { title: "Current draft preview" });
        clear(currentHost.querySelector(".cs-review-frame"));
        currentHost.querySelector(".cs-review-frame").appendChild(currentFrame);
      } catch (error) {
        clear(currentHost.querySelector(".cs-review-frame"));
        currentHost.querySelector(".cs-review-frame").append(h("p", { class: "cs-inline-error" }, `Could not render current draft: ${error.message}`));
      }
    }
  };
  for (const [id, label] of tabs) {
    const button = h("button", { type: "button", class: "cs-tab", role: "tab", "aria-selected": String(id === active), dataset: { tab: id } }, label);
    button.addEventListener("click", () => {
      active = id;
      renderTab();
    });
    tabBar.append(button);
  }
  bodyHost.append(tabBar, content);
  modal = openDialog({
    title: "Conversion review",
    subtitle: savedMeta?.applied ? "Saved conversion — review or reapply" : "Review before applying to the draft",
    size: "xl",
    content: bodyHost,
    footer: h("div", { class: "cs-dialog-footer-row" }, actionButton({ label: "Close", variant: "ghost", onClick: () => modal.close(null) }), applyBtn),
    onClose: () => {
      ws.convertDraft = { ...(ws.convertDraft || {}), renames: mappingRenames };
    },
  });
  renderTab();
}

function stat(label, value) {
  return h("div", { class: "cs-stat" }, h("span", null, label), h("strong", null, value));
}
