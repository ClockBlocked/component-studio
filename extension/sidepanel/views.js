import { h, clear, formatBytes } from "../../shared/ui/dom.js";
import { icon, iconButton, actionButton } from "../../shared/ui/icons.js";
import { PROPERTY_DEFS, PROPERTY_BY_KEY, PROPERTY_BY_CSS, GROUPS, GLOBAL_KEYWORDS, validateValue, isCustomProperty } from "../../shared/properties.js";
import { INHERITED_KEYS } from "../../shared/inspect.js";
import { createBoxModel, createFlexPreview } from "../../shared/ui/composites.js";
import { sanitizeMarkup } from "../../shared/sanitize.js";
import { sanitizeCssText } from "../../shared/css-text.js";
import { parseColor, formatRgb } from "../../shared/color.js";

const COPY_ICON = "copy";
const GROUP_LABELS = Object.fromEntries(GROUPS.map((group) => [group.id, group.label]));

/* ------------------------------------------------------------------ */
/* Shared helpers                                                      */
/* ------------------------------------------------------------------ */

async function copyText(app, text, label = "Copied.") {
  try {
    await navigator.clipboard.writeText(String(text));
    app.showToast(label);
  } catch {
    try {
      const area = h("textarea", { value: String(text), style: { position: "fixed", opacity: "0" } });
      document.body.appendChild(area);
      area.select();
      const ok = document.execCommand("copy");
      area.remove();
      app.showToast(ok ? label : "Clipboard is not available.", ok ? "info" : "error");
    } catch {
      app.showToast("Clipboard is not available.", "error");
    }
  }
}

function copyButton(app, text, label, title = "Copy") {
  return iconButton({ iconName: COPY_ICON, label: title, title, onClick: () => copyText(app, text, label), dataset: { role: "copy" } });
}

function isSuspended(app) {
  return Boolean(app.state.session?.suspended);
}

function changeText(entry) {
  return entry.owned
    ? `${entry.value ?? entry.computedValue ?? ""}${entry.priority === "important" ? " !important" : ""}`
    : (entry.computedValue ?? entry.value ?? "");
}

function valueMap(app) {
  return app.state.session?.values ?? {};
}

function oldValueFor(app, css) {
  const definition = PROPERTY_BY_CSS[css];
  if (definition) {
    const value = app.inspect?.computed?.[definition.key];
    return value !== undefined && value !== "" ? value : "—";
  }
  return css.startsWith("--") ? app.inspect?.variables?.find((variable) => variable.name === css)?.value || "—" : "—";
}

/* ------------------------------------------------------------------ */
/* Empty state                                                         */
/* ------------------------------------------------------------------ */

export function renderEmptyState(app) {
  const target = app.state.target;
  const session = app.state.session;
  const wrapper = h("div", { class: "sp-empty" });

  if (session && !app.inspect) {
    wrapper.append(
      h(
        "div",
        { class: "sp-empty-hero" },
        h("h1", null, "Inspector data is unavailable"),
        h(
          "p",
          null,
          "A live selection exists, but the source document did not return inspector data. The page may have navigated or restricted access. Pick the element again to recover; any workspace draft is kept.",
        ),
      ),
    );
  } else {
    wrapper.append(
      h(
        "div",
        { class: "sp-empty-hero" },
        h("h1", null, app.picking ? "Choose an element on the page" : "Pick an element to begin"),
        h(
          "p",
          null,
          app.picking
            ? "Move over the target page. Hovering never captures or transfers anything. Click an element to lock the selection."
            : "Select one element on the real page, inspect its CSS, and edit it in place. Studio stays pinned to the tab you choose.",
        ),
      ),
    );
  }

  const targetCard = h(
    "div",
    { class: "sp-card" },
    h("div", { class: "sp-card-title" }, h("span", { html: icon("monitor", 15) }), "Target page"),
    h("p", { style: { margin: "0 0 4px", fontSize: "12px", fontWeight: "650" } }, target?.title || "No target tab yet"),
    h(
      "p",
      { class: "cs-field-hint", style: { margin: "0 0 8px", overflowWrap: "anywhere" } },
      target?.url || "Open a local fixture or any http(s) page in this browser window.",
    ),
    h(
      "div",
      { class: "sp-dock-actions", style: { display: "flex", flexWrap: "wrap", gap: "6px" } },
      actionButton({
        label: app.picking ? "Cancel picking" : "Pick element",
        iconName: app.picking ? "close" : "picker",
        variant: "primary",
        onClick: () => app.togglePicking(),
      }),
      actionButton({ label: "Retarget to active tab", iconName: "swap", onClick: () => app.retarget() }),
    ),
  );
  wrapper.append(targetCard);

  wrapper.append(
    h(
      "ol",
      { class: "sp-steps" },
      h(
        "li",
        { class: "sp-step" },
        h("span", { class: "sp-step-num" }, "1"),
        h(
          "div",
          null,
          h("strong", null, "Pick one element"),
          h("span", null, "Click it on the page, or use keyboard picking. Parent, child, and sibling navigation stay in the sidebar."),
        ),
      ),
      h(
        "li",
        { class: "sp-step" },
        h("span", { class: "sp-step-num" }, "2"),
        h(
          "div",
          null,
          h("strong", null, "Inspect and edit live"),
          h("span", null, "Read declared and resolved CSS, then change values. Changes apply to this element only and are undoable."),
        ),
      ),
      h(
        "li",
        { class: "sp-step" },
        h("span", { class: "sp-step-num" }, "3"),
        h(
          "div",
          null,
          h("strong", null, "Approve what leaves the page"),
          h("span", null, "Send a sanitized component snapshot to Studio, or open Studio directly to start from blank, pasted code, or a project file."),
        ),
      ),
    ),
  );

  wrapper.append(
    h(
      "div",
      { style: { display: "flex", flexWrap: "wrap", gap: "6px" } },
      actionButton({ label: "Open Studio", iconName: "external", onClick: () => app.openStudio() }),
      actionButton({ label: "Diagnostics", iconName: "info", onClick: () => app.openDiagnostics() }),
    ),
  );

  wrapper.append(
    h(
      "p",
      { class: "sp-footer-note" },
      "Switching browser tabs does not retarget the inspector. Use Retarget to deliberately move the session to the active tab. Structured pages (edge://, extension pages, stores) and cross-origin frames are restricted by the browser. Unpaired workspaces receive no session data.",
    ),
  );
  app.main.appendChild(wrapper);
}

/* ------------------------------------------------------------------ */
/* Selected component shell                                            */
/* ------------------------------------------------------------------ */

export function renderSelectionMain(app) {
  app.spacingBox = null;
  const inspect = app.inspect;
  const session = app.state.session;
  const info = inspect.info;

  const elementName = h(
    "div",
    { class: "sp-element-name" },
    h(
      "div",
      { class: "sp-element-tag" },
      info.tag,
      info.id ? h("span", { class: "sp-tag-id" }, `#${info.id}`) : null,
      ...info.classes.slice(0, 3).map((name) => h("span", { class: "sp-tag-class" }, `.${name}`)),
      info.classes.length > 3 ? h("span", { class: "sp-tag-class" }, ` +${info.classes.length - 3}`) : null,
    ),
    h(
      "div",
      { class: "sp-element-dims" },
      `${Math.round(inspect.rect.width * 10) / 10} × ${Math.round(inspect.rect.height * 10) / 10} px · ${inspect.computed.display} · ${inspect.computed.position}`,
    ),
  );

  const liveRevisionBadge = h("span", { class: "cs-badge cs-badge-accent", dataset: { role: "live-revision" } }, `Live rev ${session.revision}`);
  app.liveRevisionBadge = liveRevisionBadge;
  const badges = h(
    "div",
    { class: "sp-badges" },
    liveRevisionBadge,
    app.state.paired ? h("span", { class: "cs-badge cs-badge-success" }, "Paired") : null,
    info.fragile
      ? h("span", { class: "cs-badge cs-badge-warning", title: "Selector depends on positional structure. Review it before export." }, "Fragile selector")
      : null,
    info.shadowBoundary ? h("span", { class: "cs-badge cs-badge-info", title: `Open shadow root inside ${info.shadowHost}` }, "Shadow boundary") : null,
  );

  const selectorRow = h(
    "div",
    { class: "sp-selector-row" },
    h("code", { class: "sp-selector-code", title: info.selector }, info.selector),
    copyButton(app, info.selector, "Selector copied.", "Copy CSS selector"),
  );

  const path = h("nav", { class: "sp-path", "aria-label": "Ancestor path" });
  const domPath = info.domPath ?? [];
  domPath.forEach((node, index) => {
    if (index > 0) path.append(h("span", { class: "sp-path-sep", "aria-hidden": "true" }, "›"));
    const current = index === domPath.length - 1;
    const short = node.label.length > 26 ? `${node.label.slice(0, 25)}…` : node.label;
    const levels = domPath.length - 1 - index;
    const button = h(
      "button",
      {
        type: "button",
        title: current ? "Current selection" : `Select ${node.label} (${levels} level${levels === 1 ? "" : "s"} up)`,
        "aria-current": current ? "true" : null,
        disabled: current || isSuspended(app),
      },
      short,
    );
    if (!current) button.addEventListener("click", () => app.selectAncestor(levels));
    path.append(button);
  });

  const summary = h(
    "section",
    { class: "sp-summary", "aria-label": "Selected element" },
    h("div", { class: "sp-summary-top" }, elementName, copyButton(app, info.selector, "Selector copied.", "Copy CSS selector")),
    badges,
    selectorRow,
    path,
  );

  const recoveryHost = h("div", { class: "sp-recovery", hidden: true });
  app.recoveryHost = recoveryHost;
  app.updateRecovery = () => updateRecovery(app);
  updateRecovery(app);

  const undoBtn = actionButton({ label: "Undo", iconName: "undo", title: "Undo the last live change", onClick: () => app.undo() });
  const redoBtn = actionButton({ label: "Redo", iconName: "redo", title: "Redo the next live change", onClick: () => app.redo() });
  const holdBtn = actionButton({
    label: "Hold original",
    iconName: "eye",
    title: "Press and hold to see the original values (Space or Enter also work)",
    onClick: () => {},
  });
  holdBtn.setAttribute("aria-pressed", "false");
  holdBtn.addEventListener("pointerdown", (event) => {
    if (holdBtn.disabled) return;
    event.preventDefault();
    try {
      holdBtn.setPointerCapture(event.pointerId);
    } catch {
      /* ignore */
    }
    app.beginHold();
  });
  const endHold = () => app.endHold();
  holdBtn.addEventListener("pointerup", endHold);
  holdBtn.addEventListener("pointercancel", endHold);
  holdBtn.addEventListener("lostpointercapture", endHold);
  holdBtn.addEventListener("keydown", (event) => {
    if ((event.key === " " || event.key === "Enter") && !event.repeat) {
      event.preventDefault();
      app.beginHold();
    }
  });
  holdBtn.addEventListener("keyup", (event) => {
    if (event.key === " " || event.key === "Enter") {
      event.preventDefault();
      app.endHold();
    }
  });
  holdBtn.addEventListener("blur", endHold);
  const compareBtn = actionButton({
    label: "Compare",
    iconName: "compare",
    title: "Toggle a persistent original view on the page",
    onClick: () => app.onCompareToggle(),
  });
  compareBtn.setAttribute("aria-pressed", "false");
  const revertBtn = actionButton({
    label: "Revert",
    iconName: "revert",
    title: "Restore the page and end the live session",
    onClick: () => app.requestRevert(),
  });
  const connectBtn = actionButton({
    label: "Connect workspace",
    iconName: "connect",
    title: "Pair the open Studio workspace with this live session",
    onClick: () => app.connectWorkspace(),
  });
  connectBtn.setAttribute("aria-label", "Connect workspace");
  connectBtn.classList.add("sp-connect");
  const sendBtn = actionButton({
    label: "Send to Studio",
    iconName: "send",
    variant: "primary",
    title: "Review and approve the component snapshot",
    onClick: () => app.openCaptureDialog(),
  });
  sendBtn.classList.add("sp-send");

  const dock = h(
    "section",
    { class: "sp-dock", "aria-label": "Live session actions" },
    h("div", { class: "sp-dock-row" }, undoBtn, redoBtn, compareBtn, holdBtn),
    h("div", { class: "sp-dock-row" }, revertBtn, connectBtn, sendBtn),
  );
  app.dom = { undoBtn, redoBtn, holdBtn, compareBtn, revertBtn, connectBtn, sendBtn };

  const tabDefs = [
    { id: "inspect", label: "Inspect", icon: "search" },
    { id: "design", label: "Design", icon: "palette" },
    { id: "states", label: "States", icon: "play" },
    { id: "changes", label: "Changes", icon: "edit", count: Object.keys(valueMap(app)).length },
  ];
  const tabList = h("div", { class: "cs-tabs sp-tabs", role: "tablist", "aria-label": "Sidebar views" });
  app.tabButtons = [];
  for (const tab of tabDefs) {
    const selected = app.activeTab === tab.id;
    const button = h(
      "button",
      {
        type: "button",
        class: "cs-tab",
        role: "tab",
        id: `sb-tab-${tab.id}`,
        "aria-controls": "sidebar-tabpanel",
        "aria-selected": String(selected),
        tabindex: selected ? "0" : "-1",
        dataset: { tab: tab.id },
      },
      tab.label,
      tab.count ? h("span", { class: "cs-tab-count" }, String(tab.count)) : null,
    );
    button.addEventListener("click", () => app.setTab(tab.id));
    button.addEventListener("keydown", (event) => {
      const order = tabDefs.map((entry) => entry.id);
      let nextIndex = null;
      if (event.key === "ArrowRight") nextIndex = (order.indexOf(tab.id) + 1) % order.length;
      else if (event.key === "ArrowLeft") nextIndex = (order.indexOf(tab.id) - 1 + order.length) % order.length;
      else if (event.key === "Home") nextIndex = 0;
      else if (event.key === "End") nextIndex = order.length - 1;
      if (nextIndex !== null) {
        event.preventDefault();
        app.setTab(order[nextIndex]);
        app.tabButtons.find((entry) => entry.dataset.tab === order[nextIndex])?.focus();
      }
    });
    app.tabButtons.push(button);
    tabList.append(button);
  }

  app.tabBody = h("section", { class: "sp-tab-body", id: "sidebar-tabpanel", role: "tabpanel", "aria-labelledby": `sb-tab-${app.activeTab}` });
  app.main.append(summary, recoveryHost, dock, tabList, app.tabBody);
  app.updateDock();
  app.renderTabBody();
}

function updateRecovery(app) {
  const host = app.recoveryHost;
  if (!host) return;
  const session = app.state.session;
  clear(host);
  if (!session?.suspended) {
    host.hidden = true;
    return;
  }
  host.hidden = false;
  const candidate = session.candidate;
  const reason =
    session.suspendReason === "replaced"
      ? "The selected element was replaced by the page. Live edits are paused and stale changes cannot be applied."
      : session.suspendReason === "removed"
        ? "The selected element was removed from the page. Live edits are paused until you confirm a target."
        : "The selected element is no longer available in its original position. Live edits are paused.";
  const actions = h("div", { class: "sp-banner-actions" });
  if (candidate?.unique) {
    actions.append(actionButton({ label: "Reselect verified candidate", iconName: "check", variant: "primary", onClick: () => app.reselectCandidate() }));
  }
  actions.append(actionButton({ label: "Pick element again", iconName: "picker", onClick: () => app.togglePicking() }));
  actions.append(actionButton({ label: "Revert & end", iconName: "revert", onClick: () => app.requestRevert() }));
  host.append(
    h(
      "div",
      { class: "sp-suspended", role: "alert" },
      h("div", null, h("strong", null, reason)),
      candidate
        ? h("div", null, "Candidate: ", h("code", null, candidate.selector), candidate.unique ? " (unique match)" : " (not unique — confirm by picking)")
        : h("div", null, "No unique replacement candidate was found. Pick the element again to confirm identity."),
      h("div", null, "Your workspace draft is preserved. Replaced-node tracking uses element identity, not only the selector."),
      actions,
    ),
  );
}

/* ------------------------------------------------------------------ */
/* Capture preview                                                     */
/* ------------------------------------------------------------------ */

export function renderCapturePreview(app, host, snapshot) {
  const root = host.attachShadow({ mode: "open" });
  const safeHtml = sanitizeMarkup(snapshot.html, { baseUrl: "", stripRemote: true, forCapture: false, redactText: false, doc: document }).html;
  const safeCss = sanitizeCssText(snapshot.css, { baseUrl: "", stripRemote: true }).css;
  const variablesCss = (snapshot.variables ?? [])
    .filter((variable) => variable.name && variable.value)
    .slice(0, 60)
    .map((variable) => `${variable.name}: ${variable.value};`)
    .join("\n");
  root.innerHTML = `<style>:host{display:block;color:#161821;font:13px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif}.cs-approval-root{display:block}${variablesCss ? `.cs-approval-root{${variablesCss}}` : ""}\n${safeCss}</style><div class="cs-approval-root">${safeHtml}</div>`;
}

/* ------------------------------------------------------------------ */
/* Design tab                                                          */
/* ------------------------------------------------------------------ */

function saveOpenGroups(app) {
  try {
    localStorage.setItem("cs.sidebar.groups", JSON.stringify(app.openGroups));
  } catch {
    // Preferences are optional.
  }
}

function groupHeader(app, listHost, groupId, label, count, open, forceOpen) {
  const button = h(
    "button",
    {
      type: "button",
      class: "sp-section-head sp-group-head",
      "aria-expanded": String(open || forceOpen),
      disabled: forceOpen,
      title: forceOpen ? "Expanded because a filter is active" : open ? `Collapse ${label}` : `Expand ${label}`,
    },
    h("span", { class: "sp-group-chevron", "aria-hidden": "true", html: icon("chevronRight", 14) }),
    h("span", null, label),
    h("span", { class: "sp-count" }, String(count)),
  );
  if (!forceOpen) {
    button.addEventListener("click", () => {
      app.openGroups[groupId] = !open;
      saveOpenGroups(app);
      renderDesignList(app, listHost);
    });
  }
  return button;
}

export function renderDesignTab(app, host) {
  host.className = "sp-tab-body";
  const searchInput = h("input", {
    type: "search",
    class: "cs-input cs-search",
    placeholder: "Search properties…",
    "aria-label": "Search CSS properties",
    value: app.search,
    autocomplete: "off",
    spellcheck: "false",
  });
  const editedToggle = h("input", { type: "checkbox", checked: app.editedOnly });
  const editedLabel = h(
    "label",
    { class: "cs-chip sp-edited-toggle", title: "Show only properties with a Studio override" },
    editedToggle,
    h("span", null, "Edited only"),
  );
  const listHost = h("div", { class: "sp-design-list" });
  searchInput.addEventListener("input", () => {
    app.search = searchInput.value;
    renderDesignList(app, listHost);
  });
  editedToggle.addEventListener("change", () => {
    app.editedOnly = editedToggle.checked;
    renderDesignList(app, listHost);
  });
  host.append(h("div", { class: "sp-toolbar" }, searchInput, editedLabel), listHost);
  renderDesignList(app, listHost);
}

function definitionMatches(definition, tokens, groupLabel) {
  if (tokens.length === 0) return true;
  const haystack =
    `${definition.label} ${definition.css} ${definition.key} ${groupLabel} ${(definition.options ?? []).join(" ")} ${(definition.keywords ?? []).join(" ")}`.toLowerCase();
  return tokens.every((token) => haystack.includes(token));
}

function renderDesignList(app, listHost) {
  clear(listHost);
  app.controls = new Map();
  app.flexPreviews = [];
  app.fontSample = null;
  app.spacingBox = null;
  const tokens = app.search.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const hasFilter = tokens.length > 0 || app.editedOnly;
  const values = valueMap(app);
  let totalShown = 0;

  const makeControl = (definition) => {
    const control = app.makeControl(definition);
    return control.element;
  };

  for (const group of GROUPS) {
    if (group.id === "motion") continue;
    const groupLabel = group.label.toLowerCase();
    const allGroupDefs = PROPERTY_DEFS.filter((definition) => definition.group === group.id);
    const defs = allGroupDefs.filter(
      (definition) => definitionMatches(definition, tokens, groupLabel) && (!app.editedOnly || Boolean(values[definition.css]?.owned)),
    );
    if (defs.length === 0) continue;
    const open = Boolean(app.openGroups[group.id]);
    const forced = hasFilter;
    const header = groupHeader(app, listHost, group.id, group.label, defs.length, open, forced);
    totalShown += defs.length;
    if (!open && !forced) {
      listHost.append(h("div", { class: "sp-group" }, header));
      continue;
    }
    const body = h("div", { class: "sp-group-body" });
    const wrap = h("div", { class: "sp-group" }, header, body);
    listHost.append(wrap);

    if (group.id === "spacing" && !hasFilter) {
      const marginValues = {};
      const paddingValues = {};
      for (const side of ["Top", "Right", "Bottom", "Left"]) {
        marginValues[`margin${side}`] = app.currentValueForDefinition(PROPERTY_BY_KEY[`margin${side}`]);
        paddingValues[`padding${side}`] = app.currentValueForDefinition(PROPERTY_BY_KEY[`padding${side}`]);
      }
      const box = createBoxModel({
        marginValues,
        paddingValues,
        onChange: (key, value, options) => app.handleControlChange(key, value, { coalesceKey: options?.coalesceKey, property: PROPERTY_BY_KEY[key].css }),
      });
      app.spacingBox = box;
      body.append(box.element);
      body.append(h("h4", { class: "sp-subhead" }, "Gap"));
      for (const definition of defs.filter((entry) => !entry.subgroup)) body.append(makeControl(definition));
      const logical = defs.filter((entry) => entry.subgroup === "logical");
      if (logical.length) {
        const details = h("details", { class: "sp-logical" }, h("summary", null, `Logical properties (${logical.length})`));
        for (const definition of logical) details.append(makeControl(definition));
        body.append(details);
      }
    } else if (group.id === "flex") {
      const preview = createFlexPreview(app.currentFlexValues());
      app.flexPreviews.push(preview);
      const display = app.currentValueForDefinition(PROPERTY_BY_KEY.display);
      const containerDefs = defs.filter((definition) => definition.role === "container");
      const itemDefs = defs.filter((definition) => definition.role === "item");
      body.append(preview.element);
      if (containerDefs.length) {
        body.append(h("h4", { class: "sp-subhead" }, "Flex container"));
        if (!/flex/.test(display)) {
          body.append(
            h(
              "p",
              { class: "cs-field-warning" },
              `Display is currently “${display}”. Direction and alignment take effect when display is flex, inline-flex, grid, or inline-grid.`,
            ),
          );
        }
        for (const definition of containerDefs) body.append(makeControl(definition));
      }
      if (itemDefs.length) {
        body.append(h("h4", { class: "sp-subhead" }, "Flex or grid item"));
        const parent = app.inspect.parentContext;
        body.append(
          h(
            "p",
            { class: "cs-field-hint" },
            parent
              ? `Parent: ${parent.label} · display ${parent.display}. Item controls apply to the selected element inside that parent.`
              : "This element is the document root and has no parent item context.",
          ),
        );
        if (!parent || !(parent.isFlex || parent.isGrid)) {
          body.append(
            h(
              "p",
              { class: "cs-field-warning" },
              "The parent is not currently a flex or grid container, so grow, shrink, basis, order, and align-self have no visible effect until it becomes one.",
            ),
          );
        }
        if (parent) {
          body.append(
            h(
              "div",
              { class: "sp-inline-actions" },
              actionButton({ label: "Select parent container", iconName: "arrowUp", onClick: () => app.selectRelative("parent") }),
            ),
          );
        }
        for (const definition of itemDefs) body.append(makeControl(definition));
      }
    } else if (group.id === "grid") {
      const display = app.currentValueForDefinition(PROPERTY_BY_KEY.display);
      const parent = app.inspect.parentContext;
      const containerDefs = defs.filter((definition) => definition.role === "container");
      const itemDefs = defs.filter((definition) => definition.role === "item");
      if (containerDefs.length) {
        body.append(h("h4", { class: "sp-subhead" }, "Grid container"));
        if (!/grid/.test(display))
          body.append(
            h("p", { class: "cs-field-warning" }, `Display is currently “${display}”. Column and row tracks apply when display is grid or inline-grid.`),
          );
        for (const definition of containerDefs) body.append(makeControl(definition));
      }
      if (itemDefs.length) {
        body.append(h("h4", { class: "sp-subhead" }, "Grid item"));
        body.append(
          h(
            "p",
            { class: "cs-field-hint" },
            parent
              ? `Parent: ${parent.label} · display ${parent.display}. Line and span controls place this element inside its parent's grid.`
              : "The root element has no parent grid.",
          ),
        );
        if (parent && !parent.isGrid)
          body.append(h("p", { class: "cs-field-warning" }, "The parent is not currently a grid container. Item placement has no effect until it is."));
        if (parent)
          body.append(
            h(
              "div",
              { class: "sp-inline-actions" },
              actionButton({ label: "Select parent container", iconName: "arrowUp", onClick: () => app.selectRelative("parent") }),
            ),
          );
        for (const definition of itemDefs) body.append(makeControl(definition));
      }
    } else if (group.id === "typography") {
      const sample = h("div", { class: "sp-sample", "aria-label": "Live type sample" }, "The quick brown fox jumps 0123456789");
      app.fontSample = sample;
      app.updateFontSample();
      body.append(sample);
      const missing = (app.inspect.fonts ?? []).filter((font) => font.available === false).map((font) => font.family);
      body.append(
        h(
          "p",
          { class: "cs-field-hint" },
          missing.length
            ? `Not detected on this device: ${missing.join(", ")}. The browser substitutes a fallback; computed styles do not prove which font file rendered.`
            : "Font stack matches installed or loaded fonts where detectable. Font substitution for web fonts cannot be confirmed from computed styles.",
        ),
      );
      for (const definition of defs) body.append(makeControl(definition));
    } else {
      let lastSubgroup = null;
      for (const definition of defs) {
        if (definition.subgroup && definition.subgroup !== lastSubgroup) {
          lastSubgroup = definition.subgroup;
          body.append(
            h(
              "h4",
              { class: "sp-subhead" },
              definition.subgroup === "borders"
                ? "Borders"
                : definition.subgroup === "radius"
                  ? "Corner radius"
                  : definition.subgroup === "outline"
                    ? "Outline"
                    : definition.subgroup === "effects"
                      ? "Effects"
                      : definition.subgroup,
            ),
          );
        }
        body.append(makeControl(definition));
      }
      if (group.id === "layout") {
        body.append(
          h(
            "p",
            { class: "cs-field-hint" },
            "Width and height show authored values when available. Computed dimensions are measured from the current layout, not an intentional CSS dimension.",
          ),
        );
      }
      if (group.id === "appearance") {
        const p = app.inspect.parentContext;
        const bg = parseColorWithDom(app.inspect.computed.backgroundColor);
        body.append(
          h(
            "p",
            { class: "cs-field-hint" },
            bg
              ? `Resolved background: ${formatRgb(bg)}${p ? ` over parent ${p.backgroundColor || "transparent"}` : ""}.`
              : "Background color is resolved by the browser.",
          ),
        );
      }
      if (group.id === "position") {
        const hints = app.inspect.stackingHints ?? [];
        body.append(
          h(
            "div",
            { class: "sp-card" },
            h("div", { class: "sp-card-title" }, "Containing block & stacking hints"),
            hints.length
              ? h("ul", { class: "sp-hint-list" }, ...hints.slice(0, 5).map((hint) => h("li", null, hint)))
              : h("p", { class: "cs-field-hint", style: { margin: "0" } }, "No special containing block or stacking context was detected for this element."),
            h(
              "p",
              { class: "cs-field-hint", style: { margin: "4px 0 0" } },
              "Offsets have no effect on position: static. Transformed, filtered, or contained ancestors can create a new containing block.",
            ),
          ),
        );
      }
      if (group.id === "transforms") {
        body.append(
          h(
            "p",
            { class: "cs-field-hint" },
            app.inspect.transformedBounds
              ? "The element has a transform. Overlay bounds are approximate axis-aligned bounds of the transformed box."
              : "No transform is applied. Translation, rotation, scale, and skew can be combined as ordered functions; text mode preserves complex chains.",
          ),
        );
      }
    }
  }

  /* Motion pointer when searching, or as a link in the unfiltered layout. */
  const motionMatches = PROPERTY_DEFS.filter(
    (definition) => definition.group === "motion" && definitionMatches(definition, tokens, "motion transitions animation"),
  ).length;
  if (motionMatches > 0 && !app.editedOnly) {
    const row = h(
      "div",
      { class: "sp-group sp-motion-hint" },
      h(
        "p",
        { class: "cs-field-hint", style: { margin: "6px 0 4px" } },
        `${motionMatches} transition and animation field${motionMatches === 1 ? "" : "s"} live in the States tab, with the state previews and keyframe summaries.`,
      ),
      actionButton({ label: "Open States", iconName: "play", variant: "ghost", onClick: () => app.setTab("states") }),
    );
    listHost.append(row);
  }

  /* Variables in use. */
  const variables = app.inspect.variables ?? [];
  const variableMatches = variables.filter((variable) => {
    if (tokens.length === 0) return true;
    return tokens.every(
      (token) => token === "variable" || token === "variables" || variable.name.toLowerCase().includes(token) || /var|token|theme/.test(token),
    );
  });
  const visibleVars = app.editedOnly ? variableMatches.filter((variable) => values[variable.name]?.owned) : variableMatches;
  if (variables.length && visibleVars.length) {
    const open = Boolean(app.openGroups.variables);
    const header = groupHeader(app, listHost, "variables", "Variables in use", visibleVars.length, open, hasFilter);
    totalShown += visibleVars.length;
    if (open || hasFilter) {
      const body = h(
        "div",
        { class: "sp-group-body" },
        h(
          "p",
          { class: "cs-field-hint" },
          "Edits change this element's custom property only. The page's :root variables are never modified without a separate scope decision.",
        ),
      );
      for (const variable of visibleVars.slice(0, 60)) {
        const definition = {
          key: `variable:${variable.name}`,
          css: variable.name,
          label: variable.name,
          group: "variables",
          type: "custom",
          placeholder: "CSS value",
        };
        const control = app.makeControl(definition, "sbvar");
        body.append(control.element);
        if (variable.chain?.length > 1 || variable.cycle || variable.missing?.length || variable.fallback) {
          const notes = [];
          if (variable.origin) notes.push(`origin: ${variable.origin}${variable.source ? ` (${variable.source})` : ""}`);
          if (variable.chain?.length > 1) notes.push(`chain: ${variable.chain.join(" → ")}`);
          if (variable.fallback) notes.push(`fallback: ${variable.fallback}`);
          if (variable.missing?.length) notes.push(`missing: ${variable.missing.join(", ")}`);
          if (variable.cycle) notes.push("cycle detected");
          body.append(h("p", { class: "sp-variable-chain" }, notes.join(" · ")));
        }
      }
      listHost.append(h("div", { class: "sp-group" }, header, body));
    } else {
      listHost.append(h("div", { class: "sp-group" }, header));
    }
  }

  /* Component palette and deliberate page scan. */
  const palette = app.inspect.palette;
  const paletteMatches = tokens.length === 0 || tokens.some((token) => /color|colour|palette|swatch|hex|rgb/.test(token));
  if (paletteMatches && !app.editedOnly && palette?.colors?.length) {
    const open = Boolean(app.openGroups.palette);
    const header = groupHeader(app, listHost, "palette", "Component colors", palette.colors.length, open, hasFilter);
    const group = h("div", { class: "sp-group" }, header);
    if (open || hasFilter) {
      const body = h("div", { class: "sp-group-body" });
      body.append(renderPalette(app, palette, "component"));
      if (app.palettePage) {
        body.append(h("h4", { class: "sp-subhead" }, "Page-wide palette (deliberate scan)"));
        body.append(renderPalette(app, app.palettePage, "page"));
      }
      body.append(
        h(
          "div",
          { class: "sp-inline-actions" },
          actionButton({
            label: app.paletteLoading ? "Scanning page…" : "Scan page-wide colors",
            iconName: "palette",
            disabled: app.paletteLoading,
            title: "A separate deliberate scan of visual design values across the page's light DOM",
            onClick: async () => {
              app.paletteLoading = true;
              renderDesignList(app, listHost);
              try {
                const result = await app.request("palette.page", {}, 12000);
                app.palettePage = result.palette;
              } catch (error) {
                app.setBanner("error", error?.message || "Could not scan the page.", []);
              }
              app.paletteLoading = false;
              renderDesignList(app, listHost);
            },
          }),
        ),
      );
      body.append(
        h(
          "p",
          { class: "cs-field-hint" },
          "Counts come from the selected subtree. Exact values stay separate; near-duplicates are listed separately without merging. Page-wide scans read only computed visual values from accessible light DOM.",
        ),
      );
      group.append(body);
    }
    listHost.append(group);
  }

  /* Advanced CSS declarations. */
  const advancedMatches = tokens.length === 0 || tokens.some((token) => /advanced|custom|declaration|add|priority|keyword/.test(token));
  if (advancedMatches && !app.editedOnly) {
    const open = Boolean(app.openGroups.advanced);
    const header = groupHeader(app, listHost, "advanced", "Advanced CSS", PROPERTY_DEFS.length, open, hasFilter);
    const group = h("div", { class: "sp-group" }, header);
    if (open || hasFilter) {
      group.append(renderAdvancedForm(app));
    }
    listHost.append(group);
  }

  if (totalShown === 0 && !app.palettePage) {
    listHost.append(
      h(
        "div",
        { class: "sp-card", style: { marginTop: "10px" } },
        h("div", { class: "sp-card-title" }, "No matching properties"),
        h(
          "p",
          { class: "cs-field-hint", style: { margin: "0" } },
          app.editedOnly
            ? "No Studio-owned property matches this search. Clear “Edited only” to search all supported fields."
            : `No supported visual property matches “${app.search.trim()}”. Clear the search, or add the declaration under Advanced CSS.`,
        ),
      ),
    );
  }

  if (app.editedOnly) {
    listHost.append(
      h(
        "p",
        { class: "sp-footer-note" },
        "Showing only properties with a Studio-owned override on this element. Site-authored inline values and computed baselines are not counted as edits.",
      ),
    );
  }
}

function parseColorWithDom(value) {
  if (!value) return null;
  try {
    return parseColor(value);
  } catch {
    return null;
  }
}

function renderPalette(app, palette, scope) {
  const wrap = h("div", { class: "sp-palette" });
  for (const entry of (palette.colors ?? []).slice(0, 24)) {
    const swatch = h("span", { class: "sp-palette-swatch", style: { backgroundColor: entry.hex || entry.value } });
    const roles = entry.samples?.length ? ` · ${entry.samples.slice(0, 4).join(", ")}` : "";
    wrap.append(
      h(
        "div",
        { class: "sp-palette-row", title: `${entry.hex || entry.value} · used by ${entry.roles?.join(", ") || "unknown role"}${roles}` },
        swatch,
        h("code", null, entry.hex || entry.value),
        h("span", null, `${entry.count} use${entry.count === 1 ? "" : "s"} · ${(entry.roles ?? []).slice(0, 2).join("/")}`),
        copyButton(app, entry.hex || entry.value, "Color copied.", "Copy color"),
      ),
    );
  }
  if (!(palette.colors ?? []).length) wrap.append(h("p", { class: "cs-field-hint" }, "No visual colors were found."));
  return wrap;
}

function renderAdvancedForm(app) {
  const draft = app.advanced;
  const group = h("div", { class: "sp-group-body" });
  const propInput = h("input", {
    type: "text",
    class: "cs-input",
    placeholder: "property-name",
    "aria-label": "CSS property name",
    value: draft.property,
    spellcheck: "false",
    list: "sb-known-properties",
  });
  const valueInput = h("input", {
    type: "text",
    class: "cs-input",
    placeholder: "CSS value",
    "aria-label": "CSS value",
    value: draft.value,
    spellcheck: "false",
  });
  const prioritySelect = h(
    "select",
    { class: "cs-select", "aria-label": "Declaration priority" },
    h("option", { value: "normal" }, "Normal priority"),
    h("option", { value: "important" }, "!important"),
  );
  prioritySelect.value = draft.priority || "normal";
  const errorBox = h("p", { class: "cs-field-error", role: "alert", hidden: !draft.error }, draft.error || "");
  const datalist = h(
    "datalist",
    { id: "sb-known-properties" },
    ...Array.from(new Set(PROPERTY_DEFS.map((definition) => definition.css))).map((css) => h("option", { value: css })),
  );
  const applyButton = actionButton({
    label: "Apply declaration",
    iconName: "check",
    onClick: async () => {
      const property = propInput.value.trim();
      const raw = valueInput.value.trim();
      const priority = prioritySelect.value;
      draft.property = property;
      draft.value = raw;
      draft.priority = priority;
      if (!/^(--[a-zA-Z0-9_-]+|[a-zA-Z][a-zA-Z0-9-]*)$/.test(property)) {
        draft.error = "Enter a valid CSS property name, such as outline-offset, or a custom property such as --brand-accent.";
        errorBox.textContent = draft.error;
        errorBox.hidden = false;
        return;
      }
      const definition = PROPERTY_BY_CSS[property];
      const validation = definition
        ? validateValue(definition, raw, { priority })
        : isCustomProperty(property)
          ? validateValue(property, raw, { priority })
          : validateValue(property, raw, { allowArbitraryProperty: true, priority });
      if (!validation.ok) {
        draft.error = validation.error;
        errorBox.textContent = draft.error;
        errorBox.hidden = false;
        return;
      }
      draft.error = "";
      errorBox.hidden = true;
      await app.stopCompareIfNeeded();
      const change = { property, value: validation.value };
      if (priority === "important") change.priority = "important";
      else delete app.priorities[property];
      if (priority === "important") app.priorities[property] = "important";
      app.queueLive(change, {});
      draft.value = "";
      app.showToast(`Applied ${property} to the selected element.`);
      renderDesignList(app, listHostFromElement(group));
      applyButton.blur();
    },
  });
  for (const input of [propInput, valueInput])
    input.addEventListener("input", () => {
      draft.property = propInput.value;
      draft.value = valueInput.value;
    });
  prioritySelect.addEventListener("change", () => {
    draft.priority = prioritySelect.value;
  });
  group.append(
    h(
      "p",
      { class: "cs-field-hint" },
      "Add a validated declaration that is not in the visual fields. Resource URLs, imports, expressions, and markup are rejected.",
    ),
    h("div", { class: "sp-advanced" }, propInput, valueInput, h("div", { class: "sp-advanced-wide sp-advanced-actions" }, prioritySelect, applyButton)),
    datalist,
    errorBox,
  );
  return group;
}

function listHostFromElement(element) {
  return element.closest(".sp-design-list") || element;
}

/* ------------------------------------------------------------------ */
/* Inspect tab                                                         */
/* ------------------------------------------------------------------ */

export function renderInspectTab(app, host) {
  host.className = "sp-tab-body";
  const inspect = app.inspect;
  const info = inspect.info;
  const filterInput = h("input", {
    type: "search",
    class: "cs-input cs-search",
    placeholder: "Filter styles, rules, values…",
    "aria-label": "Filter inspector content",
    value: app.inspectQuery,
    autocomplete: "off",
    spellcheck: "false",
  });
  const listHost = h("div", { class: "sp-inspect-list" });
  const views = [
    ["declared", "Declared"],
    ["resolved", "Resolved"],
    ["inherited", "Inherited"],
    ["pending", "Pending"],
  ];
  const subtabs = h("div", { class: "cs-tabs sp-subtabs", role: "tablist", "aria-label": "Style views" });
  const buttons = new Map();
  for (const [id, label] of views) {
    const button = h(
      "button",
      { type: "button", class: "cs-tab", role: "tab", "aria-selected": String(app.inspectView === id), tabindex: app.inspectView === id ? "0" : "-1" },
      label,
    );
    button.addEventListener("click", () => {
      app.inspectView = id;
      for (const [key, instance] of buttons) {
        instance.setAttribute("aria-selected", String(key === id));
        instance.tabIndex = key === id ? 0 : -1;
      }
      renderInspectList(app, listHost);
    });
    buttons.set(id, button);
    subtabs.append(button);
  }
  filterInput.addEventListener("input", () => {
    app.inspectQuery = filterInput.value;
    renderInspectList(app, listHost);
  });

  host.append(
    h(
      "div",
      { class: "sp-overview" },
      h(
        "dl",
        { class: "sp-kv" },
        h("dt", null, "Dimensions"),
        h("dd", null, `${inspect.rect.width} × ${inspect.rect.height} px at (${inspect.rect.x}, ${inspect.rect.y})`),
        h("dt", null, "Display / position"),
        h("dd", null, `${inspect.computed.display} / ${inspect.computed.position}`),
        h("dt", null, "Box sizing"),
        h("dd", null, inspect.computed.boxSizing),
        h("dt", null, "Parent"),
        h("dd", null, inspect.parentContext ? `${inspect.parentContext.label} · ${inspect.parentContext.display}` : "document root"),
        h("dt", null, "Classes"),
        h("dd", null, info.classes.length ? info.classes.join(" ") : "none"),
        info.attributes.length ? h("dt", null, "Attributes") : null,
        info.attributes.length ? h("dd", null, info.attributes.map((attribute) => `${attribute.name}="${attribute.value}"`).join(" ")) : null,
        info.textPreview ? h("dt", null, "Text sample") : null,
        info.textPreview ? h("dd", null, info.textPreview) : null,
      ),
      h("p", { class: "cs-field-hint", style: { margin: "6px 0 0" } }, "Dimensions are measured from the current layout, not an intentional CSS size."),
    ),
    h("div", { class: "sp-toolbar", style: { marginTop: "8px" } }, filterInput),
    subtabs,
    listHost,
  );
  renderInspectList(app, listHost);
}

function inspectTokens(app) {
  return app.inspectQuery.trim().toLowerCase().split(/\s+/).filter(Boolean);
}

function matchesTokens(tokens, text) {
  if (tokens.length === 0) return true;
  const hay = String(text).toLowerCase();
  return tokens.every((token) => hay.includes(token));
}

function renderInspectList(app, listHost) {
  clear(listHost);
  const inspect = app.inspect;
  const tokens = inspectTokens(app);

  if (app.inspectView === "declared") {
    const entries = inspect.declaredKeys.filter((entry) => {
      const definition = PROPERTY_BY_KEY[entry.key];
      return matchesTokens(tokens, `${definition?.css} ${definition?.label} ${entry.value} ${entry.origin?.selector ?? ""} ${entry.origin?.source ?? ""}`);
    });
    if (entries.length === 0) {
      listHost.append(
        h(
          "p",
          { class: "cs-field-hint" },
          "No authored declarations match this filter. Resolved values come from the browser and are listed in the Resolved view.",
        ),
      );
    } else {
      const list = h("div", { class: "sp-list" });
      for (const entry of entries.slice(0, 160)) {
        const definition = PROPERTY_BY_KEY[entry.key];
        const css = definition?.css ?? entry.key;
        const text = `${css}: ${entry.value};`;
        const origin = entry.origin ?? {};
        list.append(
          h(
            "div",
            { class: "sp-decl", style: { padding: "6px 8px", border: "1px solid var(--cs-border)", borderRadius: "8px", background: "var(--cs-surface)" } },
            h(
              "div",
              { style: { display: "flex", flexDirection: "column", gap: "2px", minWidth: "0", flex: "1 1 auto" } },
              h(
                "div",
                null,
                h("span", { class: "sp-decl-prop" }, css),
                ": ",
                h("span", { class: "sp-decl-value" }, entry.value),
                origin.important ? h("span", { class: "sp-decl-important" }, " !important") : null,
              ),
              h(
                "small",
                { style: { color: "var(--cs-text-faint)", fontSize: "10px", overflowWrap: "anywhere" } },
                origin.origin === "rule"
                  ? `${origin.selector || "rule"} · ${origin.source || "accessible CSSOM"}${origin.conditions?.length ? ` · @${origin.conditions.join(" / @")}` : ""}`
                  : origin.origin === "inline"
                    ? "inline style on this element"
                    : origin.origin === "inherited"
                      ? "inherited from parent"
                      : "resolved by getComputedStyle",
              ),
            ),
            copyButton(app, text, "Declaration copied.", "Copy declaration"),
          ),
        );
      }
      listHost.append(list);
    }
  } else if (app.inspectView === "resolved") {
    const defs = PROPERTY_DEFS.filter((definition) => matchesTokens(tokens, `${definition.css} ${definition.label} ${inspect.computed[definition.key] ?? ""}`));
    listHost.append(
      renderPropertyTable(
        app,
        defs.map((definition) => ({
          label: definition.label,
          css: definition.css,
          value: inspect.computed[definition.key] ?? "",
          origin: inspect.origins[definition.key]?.origin ?? "resolved",
        })),
        "No resolved properties match.",
      ),
    );
  } else if (app.inspectView === "inherited") {
    const rows = Array.from(INHERITED_KEYS)
      .map((key) => {
        const definition = PROPERTY_BY_KEY[key];
        const origin = inspect.origins[key];
        return {
          label: definition?.label ?? key,
          css: definition?.css ?? key,
          value: inspect.computed[key] ?? "",
          origin: origin?.origin === "inherited" ? "inherited" : "declared/resolved",
        };
      })
      .filter((row) => matchesTokens(tokens, `${row.css} ${row.label} ${row.value} ${row.origin}`));
    listHost.append(
      h("p", { class: "cs-field-hint" }, "Inherited and inherited-capable properties. Computed values are shown; inherited values come from the parent chain."),
    );
    listHost.append(renderPropertyTable(app, rows, "No inherited properties match."));
  } else {
    listHost.append(
      h("p", { class: "cs-field-hint" }, "Pending changes are live inline overrides owned by Studio for this element. Workspace draft overrides are separate."),
    );
    const values = valueMap(app);
    const entries = Object.entries(values).filter(([css, entry]) => matchesTokens(tokens, `${css} ${entry.value ?? ""} ${entry.computedValue ?? ""}`));
    if (entries.length === 0) listHost.append(h("p", { class: "cs-field-hint" }, "No pending live changes."));
    for (const [css, entry] of entries) listHost.append(renderChangeCard(app, css, entry));
  }

  listHost.append(renderPseudoAndMotionSections(app, tokens));
  listHost.append(renderMatchedRules(app, tokens));
  listHost.append(renderElementNotes(app, tokens));
}

function renderPropertyTable(app, rows, emptyText) {
  if (rows.length === 0) return h("p", { class: "cs-field-hint" }, emptyText);
  const wrap = h("div", { class: "sp-list" });
  for (const row of rows) {
    wrap.append(
      h(
        "div",
        { class: "sp-decl", style: { padding: "5px 8px", border: "1px solid var(--cs-border)", borderRadius: "8px", background: "var(--cs-surface)" } },
        h("span", { class: "sp-decl-prop", title: row.label }, row.css),
        h("span", { class: "sp-decl-value" }, row.value || "—"),
        copyButton(app, row.value || "", "Value copied.", "Copy value"),
      ),
    );
  }
  return wrap;
}

function renderPseudoAndMotionSections(app, tokens) {
  const inspect = app.inspect;
  const host = h("div");
  const pseudoEntries = Object.entries(inspect.pseudoElements ?? {});
  if (pseudoEntries.length) {
    const details = h(
      "details",
      { class: "sp-section", open: true },
      h("summary", null, "Pseudo-elements", h("span", { class: "sp-count" }, String(pseudoEntries.length))),
    );
    for (const [pseudo, data] of pseudoEntries.slice(0, 8)) {
      details.append(
        h(
          "div",
          { class: "sp-rule" },
          h(
            "div",
            { class: "sp-rule-head" },
            h("code", { class: "sp-rule-selector" }, pseudo),
            copyButton(app, `${inspect.info.selector}${pseudo}`, "Selector copied.", "Copy pseudo-element selector"),
          ),
          h("div", { class: "sp-rule-meta" }, `content: ${data.content || "normal"}`, data.rules?.length ? `· ${data.rules.length} rule(s)` : ""),
          ...Object.entries(data.computed ?? {})
            .slice(0, 12)
            .map(([prop, value]) => h("div", { class: "sp-decl" }, h("span", { class: "sp-decl-prop" }, prop), h("span", { class: "sp-decl-value" }, value))),
        ),
      );
    }
    host.append(details);
  }
  const motion = inspect.motion;
  if (motion) {
    const details = h(
      "details",
      { class: "sp-section" },
      h("summary", null, "Transitions & keyframes", h("span", { class: "sp-count" }, `${motion.transitions?.length ?? 0} / ${motion.animations?.length ?? 0}`)),
    );
    if (motion.transitions?.length) {
      details.append(h("h4", { class: "sp-subhead" }, "Transitions"));
      for (const entry of motion.transitions.slice(0, 8))
        details.append(h("p", { class: "sp-variable-chain" }, `${entry.property} · ${entry.duration} ${entry.timingFunction} delay ${entry.delay}`));
    }
    if (motion.animations?.length) {
      details.append(h("h4", { class: "sp-subhead" }, "Animations"));
      for (const entry of motion.animations.slice(0, 8))
        details.append(
          h(
            "p",
            { class: "sp-variable-chain" },
            `${entry.name || "none"} · ${entry.duration} ${entry.timingFunction} delay ${entry.delay} · ${entry.iterationCount} ${entry.direction} ${entry.fillMode}`,
          ),
        );
    }
    details.append(
      h(
        "p",
        { class: "cs-field-hint" },
        `Keyframes in accessible stylesheets: ${motion.keyframes?.length ? motion.keyframes.map((entry) => entry.name).join(", ") : "none"}. Reduced motion preference: ${motion.reducedMotion ? "reduce" : "no-preference"}.`,
      ),
    );
    host.append(details);
  }
  return host;
}

function renderMatchedRules(app, tokens) {
  const inspect = app.inspect;
  const details = h(
    "details",
    { class: "sp-section", open: Boolean(tokens.length) },
    h(
      "summary",
      null,
      "Matched rules",
      h(
        "span",
        { class: "sp-count" },
        `${inspect.matchedRules.length}${inspect.sheetInfo.inaccessible.length ? ` · ${inspect.sheetInfo.inaccessible.length} unreadable` : ""}`,
      ),
    ),
  );
  details.append(
    h(
      "p",
      { class: "cs-field-hint" },
      "Rules come from accessible CSSOM and matching selectors. Overridden declarations are marked only when the winning declaration is known. Source lines, layer precedence, and container conditions can be unavailable.",
    ),
  );

  const inlineEntries = Object.entries(inspect.inlineStyle ?? {});
  if (inlineEntries.length) {
    const inlineText = inlineEntries.map(([prop, entry]) => `${prop}: ${entry.value}${entry.important ? " !important" : ""};`).join(" ");
    details.append(
      h(
        "div",
        { class: "sp-rule" },
        h(
          "div",
          { class: "sp-rule-head" },
          h("code", { class: "sp-rule-selector" }, "element.style (inline)"),
          copyButton(app, `${inspect.info.selector} { ${inlineText} }`, "Scoped inline rule copied.", "Copy as scoped rule"),
        ),
        h("div", { class: "sp-rule-meta" }, "inline style attribute"),
        ...inlineEntries
          .slice(0, 40)
          .map(([prop, entry]) =>
            h(
              "div",
              { class: "sp-decl" },
              h("span", { class: "sp-decl-prop" }, prop),
              h("span", { class: "sp-decl-value" }, entry.value, entry.important ? h("span", { class: "sp-decl-important" }, " !important") : null),
              copyButton(app, `${prop}: ${entry.value}${entry.important ? " !important" : ""};`, "Declaration copied.", "Copy declaration"),
            ),
          ),
      ),
    );
  }

  const rules = inspect.matchedRules.filter(
    (rule) =>
      tokens.length === 0 ||
      matchesTokens(
        tokens,
        `${rule.selector} ${rule.source} ${rule.declarations.map((declaration) => `${declaration.property}: ${declaration.value}`).join(" ")}`,
      ),
  );
  if (rules.length === 0 && inlineEntries.length === 0) {
    details.append(
      h(
        "p",
        { class: "cs-field-hint" },
        inspect.sheetInfo.inlineOnly ? "Only inline styles apply to this element." : "No matching accessible style rules were found for this filter.",
      ),
    );
  }
  for (const rule of rules.slice(0, 90)) {
    const conditional = rule.conditions?.length ? ` @${rule.conditions.join(" / @")}` : "";
    const layer = rule.layer ? ` layer(${rule.layer})` : "";
    const cssText = `${rule.selector}${conditional}${layer} { ${rule.declarations.map((declaration) => `${declaration.property}: ${declaration.value}${declaration.important ? " !important" : ""};`).join(" ")} }`;
    const head = h(
      "div",
      { class: "sp-rule-head" },
      h("code", { class: "sp-rule-selector" }, rule.selector),
      copyButton(app, rule.selector, "Selector copied.", "Copy selector"),
      copyButton(app, cssText, "Rule copied.", "Copy rule"),
    );
    const meta = h(
      "div",
      { class: "sp-rule-meta" },
      h("span", { class: "cs-badge" }, `specificity ${rule.specificity.join(",")}`),
      rule.conditions?.length ? h("span", { class: "cs-badge cs-badge-info" }, `@${rule.conditions.join(" / @")}`) : null,
      rule.layer ? h("span", { class: "cs-badge" }, `layer ${rule.layer}`) : null,
      rule.uncertain
        ? h("span", { class: "cs-badge cs-badge-warning", title: "Layer or order precedence could not be confirmed" }, "priority uncertain")
        : null,
      h("span", { title: rule.href || "" }, rule.source || "accessible stylesheet"),
    );
    const decls = h("div");
    for (const declaration of rule.declarations.slice(0, 60)) {
      const state = declarationOverrideState(inspect, rule, declaration);
      decls.append(
        h(
          "div",
          {
            class: `sp-decl ${state === "overridden" ? "is-overridden" : ""}`,
            title:
              state === "overridden"
                ? "Another declaration wins this property in the cascade"
                : state === "uncertain"
                  ? "This declaration's priority could not be confirmed"
                  : "",
          },
          h("span", { class: "sp-decl-prop" }, declaration.property),
          h("span", { class: "sp-decl-value" }, declaration.value, declaration.important ? h("span", { class: "sp-decl-important" }, " !important") : null),
          state === "overridden" ? h("span", { class: "cs-badge cs-badge-warning", style: { fontSize: "9px", padding: "0 4px" } }, "overridden") : null,
          copyButton(
            app,
            `${declaration.property}: ${declaration.value}${declaration.important ? " !important" : ""};`,
            "Declaration copied.",
            "Copy declaration",
          ),
        ),
      );
    }
    details.append(h("div", { class: "sp-rule" }, head, meta, decls));
  }
  if (inspect.sheetInfo.inaccessible.length) {
    details.append(
      h(
        "div",
        { class: "sp-card", style: { marginTop: "8px" } },
        h(
          "div",
          { class: "sp-card-title" },
          "Unreadable stylesheets",
          h("span", { class: "cs-badge cs-badge-warning" }, String(inspect.sheetInfo.inaccessible.length)),
        ),
        h(
          "p",
          { class: "cs-field-hint", style: { margin: "0" } },
          "Cross-origin or browser-restricted stylesheets cannot be read through CSSOM. Their effects may appear in computed values, but rule sources are unavailable. Studio does not bypass this restriction.",
        ),
      ),
    );
  }
  return details;
}

function declarationOverrideState(inspect, rule, declaration) {
  if (isCustomProperty(declaration.property)) {
    const winner = null;
    void winner;
    return "uncertain";
  }
  const definition = PROPERTY_BY_CSS[declaration.property];
  if (!definition) return "uncertain";
  const winner = inspect.origins[definition.key];
  if (!winner) return "uncertain";
  if (winner.origin === "inline") return "overridden";
  if (winner.origin === "rule") {
    const sameRule = winner.selector === rule.selector && winner.source === rule.source;
    if (!sameRule) return "overridden";
    if (Boolean(winner.important) !== Boolean(declaration.important)) return "overridden";
    return "winner";
  }
  return "uncertain";
}

function renderElementNotes(app) {
  const inspect = app.inspect;
  const info = inspect.info;
  const details = h(
    "details",
    { class: "sp-section" },
    h("summary", null, "Element, fonts & sources", h("span", { class: "sp-count" }, `${inspect.sheetInfo.accessible} readable sheet(s)`)),
  );
  if (info.shadowBoundary) {
    details.append(
      h(
        "div",
        { class: "sp-card" },
        h("div", { class: "sp-card-title" }, "Shadow DOM"),
        h(
          "p",
          { class: "cs-field-hint", style: { margin: "0" } },
          `This element is inside an open shadow root hosted by ${info.shadowHost}. Studio inspects and edits inside the open root; closed shadow roots cannot be accessed.`,
        ),
      ),
    );
  } else if (info.closedOrOpenShadowNote) {
    details.append(h("p", { class: "cs-field-hint" }, info.closedOrOpenShadowNote));
  }
  const fonts = inspect.fonts ?? [];
  details.append(h("h4", { class: "sp-subhead" }, "Fonts"));
  if (fonts.length) {
    for (const font of fonts)
      details.append(
        h(
          "p",
          { class: "sp-variable-chain" },
          `${font.family} — ${font.available === true ? "detected" : font.available === false ? "not detected (substitution likely)" : "availability unknown"}`,
        ),
      );
    details.append(
      h(
        "p",
        { class: "cs-field-hint" },
        "Detection uses document.fonts.check. It cannot prove which font file rendered or whether a web font was substituted.",
      ),
    );
  } else {
    details.append(h("p", { class: "cs-field-hint" }, "No font stack was resolved."));
  }
  details.append(h("h4", { class: "sp-subhead" }, "Sources and limits"));
  details.append(h("p", { class: "cs-field-hint" }, inspect.sheetInfo.note));
  details.append(
    h(
      "p",
      { class: "cs-field-hint" },
      `Accessible stylesheets: ${inspect.sheetInfo.accessible}. Total rules seen: ${inspect.sheetInfo.totalRules}${inspect.sheetInfo.truncated ? " (truncated)" : ""}. Unreadable sheets: ${inspect.sheetInfo.inaccessible.length}. DOM tree nodes captured: ${inspect.tree?.count ?? 0}${inspect.tree?.truncated ? " (truncated)" : ""}.`,
    ),
  );
  if (inspect.cascade?.propertyOrderUncertain) {
    details.append(
      h(
        "p",
        { class: "cs-field-warning" },
        "Some rules use cascade layers, nesting, or unreadable sources. Overridden declarations may be marked “priority uncertain” instead of being guessed.",
      ),
    );
  }
  details.append(
    h(
      "div",
      { class: "sp-inline-actions" },
      actionButton({ label: "Open diagnostics", iconName: "info", onClick: () => app.openDiagnostics() }),
      actionButton({ label: "Open Studio", iconName: "external", onClick: () => app.openStudio() }),
    ),
  );
  return details;
}

/* ------------------------------------------------------------------ */
/* States tab                                                          */
/* ------------------------------------------------------------------ */

export function renderStatesTab(app, host) {
  host.className = "sp-tab-body";
  const inspect = app.inspect;
  const states = inspect.states?.states ?? {};
  const entries = Object.entries(states);
  const availableCount = entries.filter(([, state]) => state.available).length;
  const grid = h("div", { class: "sp-state-grid" });
  for (const [name, state] of entries) {
    const observed = Boolean(state.observed);
    const label = name === "default" ? "Default" : `:${name}`;
    const badgeText = observed ? "Observed" : !state.available ? "Unavailable" : "Simulated in workspace";
    const badgeClass = observed ? "cs-badge cs-badge-success" : !state.available ? "cs-badge" : "cs-badge cs-badge-accent";
    const reason = observed
      ? state.rules?.length
        ? `${state.rules.length} matching rule${state.rules.length === 1 ? "" : "s"} apply to the current state.`
        : "Current live state."
      : state.available
        ? state.rules?.length
          ? `${state.rules.length} rule${state.rules.length === 1 ? "" : "s"} target this state. ${state.reason || ""}`
          : `No accessible rule targets this state. ${state.reason || ""}`
        : state.reason || "This state does not apply to this element.";
    grid.append(
      h(
        "div",
        { class: `sp-state-card ${!state.available ? "is-unavailable" : ""}` },
        h("div", { class: "sp-state-name" }, label, h("span", { class: badgeClass }, badgeText)),
        h("small", null, reason.trim()),
        state.rules?.length
          ? h(
              "small",
              { title: state.rules.map((rule) => rule.selectors?.join(", ") ?? "").join("\n") },
              `Rules: ${state.rules
                .slice(0, 3)
                .map((rule) => rule.selectors?.[0] ?? "rule")
                .join(" · ")}`,
            )
          : null,
      ),
    );
  }
  host.append(
    h(
      "div",
      { class: "sp-card", style: { marginBottom: "10px" } },
      h(
        "div",
        { class: "sp-card-title" },
        "Interactive states",
        h("span", { class: "cs-badge cs-badge-accent" }, `${availableCount}/${entries.length} applicable`),
      ),
      h(
        "p",
        { class: "cs-field-hint", style: { margin: "0" } },
        "The live page is never faked: pointer and keyboard states appear naturally when you use the page. Forced state previews and comparison use the isolated workspace canvas with rewritten temporary selectors. Hover, focus, and other interactive library behavior need real JavaScript and are not reproduced by CSS simulation.",
      ),
    ),
    grid,
    h(
      "div",
      { class: "sp-inline-actions", style: { marginTop: "8px" } },
      actionButton({
        label: "Open States in Studio",
        iconName: "external",
        title: "Use the isolated workspace preview for forced states and animation playback",
        onClick: () => app.openStudio(),
      }),
    ),
  );

  const motion = inspect.motion ?? {};
  const transitions = motion.transitions ?? [];
  const animations = motion.animations ?? [];
  const details = h(
    "details",
    { class: "sp-section", open: true },
    h(
      "summary",
      null,
      "Transitions & animation",
      h(
        "span",
        { class: "sp-count" },
        `${transitions.length} transition${transitions.length === 1 ? "" : "s"} · ${animations.length} animation${animations.length === 1 ? "" : "s"}`,
      ),
    ),
  );
  details.append(
    h(
      "p",
      { class: "cs-field-hint" },
      "Editing timing here changes the selected element's live CSS longhands. Keyframe timeline editing, playback control, and cubic-bezier construction are isolated in the workspace States tab and do not interfere with live-site animations.",
    ),
  );
  if (transitions.length) {
    details.append(h("h4", { class: "sp-subhead" }, "Active transition list"));
    for (const entry of transitions)
      details.append(h("p", { class: "sp-variable-chain" }, `${entry.property} · ${entry.duration} · ${entry.timingFunction} · delay ${entry.delay}`));
  }
  if (animations.length) {
    details.append(h("h4", { class: "sp-subhead" }, "Active animation list"));
    for (const entry of animations)
      details.append(
        h(
          "p",
          { class: "sp-variable-chain" },
          `${entry.name || "none"} · ${entry.duration} · ${entry.timingFunction} · delay ${entry.delay} · ${entry.iterationCount} · ${entry.direction} · ${entry.fillMode} · ${entry.playState}`,
        ),
      );
  }
  if (motion.keyframes?.length) {
    details.append(h("h4", { class: "sp-subhead" }, "Available keyframes"));
    for (const entry of motion.keyframes.slice(0, 12))
      details.append(
        h(
          "p",
          { class: "sp-variable-chain" },
          `${entry.name} · ${entry.source || "accessible CSSOM"}${entry.conditions?.length ? ` · @${entry.conditions.join(" / @")}` : ""}`,
        ),
      );
  }
  if (motion.unusedKeyframes?.length)
    details.append(h("p", { class: "cs-field-hint" }, `Keyframes not used by this element: ${motion.unusedKeyframes.join(", ")}.`));
  details.append(h("p", { class: "cs-field-hint" }, `Reduced motion preference on the source device: ${motion.reducedMotion ? "reduce" : "no-preference"}.`));

  const motionDefs = PROPERTY_DEFS.filter((definition) => definition.group === "motion");
  details.append(h("h4", { class: "sp-subhead" }, "Timing controls on this element"));
  for (const definition of motionDefs) details.append(app.makeControl(definition).element);
  details.append(
    h(
      "p",
      { class: "cs-field-hint" },
      "The Fields hold the computed list for this element, such as transition-property, duration, easing, and delay. Edit text values for functions not shown in the presets. Easing lists apply per property in order.",
    ),
  );
  host.append(details);
}

/* ------------------------------------------------------------------ */
/* Changes tab                                                         */
/* ------------------------------------------------------------------ */

export function renderChangesTab(app, host) {
  host.className = "sp-tab-body";
  const session = app.state.session;
  const values = Object.entries(valueMap(app));
  const ownedCount = values.filter(([, entry]) => entry.owned).length;

  host.append(
    h(
      "div",
      { class: "sp-card", style: { marginBottom: "10px" } },
      h(
        "div",
        { class: "sp-card-title" },
        `Live changes on the page (rev ${session.revision})`,
        h("span", { class: "cs-badge cs-badge-accent" }, `${ownedCount} owned`),
      ),
      h(
        "p",
        { class: "cs-field-hint", style: { margin: "0" } },
        "Only the selected element is changed, through tracked inline overrides. Workspace draft edits and structural changes are saved separately and are not listed here.",
      ),
    ),
  );

  if (values.length === 0) {
    host.append(
      h(
        "p",
        { class: "cs-field-hint" },
        "No live changes yet. Edit a property in the Design tab; each property can be reset, replaced with a CSS keyword, or reverted together.",
      ),
    );
    return;
  }

  for (const [css, entry] of values) host.append(renderChangeCard(app, css, entry));

  host.append(
    h(
      "div",
      { class: "sp-inline-actions", style: { marginTop: "12px" } },
      actionButton({ label: "Revert all page changes", iconName: "revert", variant: "danger", onClick: () => app.requestRevert() }),
    ),
  );
  host.append(
    h(
      "p",
      { class: "sp-footer-note" },
      "Remove override restores the element's pre-Studio inline value (or removes the property when none existed). A keyword such as initial, inherit, unset, or revert is written as a deliberate override. Site-owned newer values are preserved and never overwritten by Revert.",
    ),
  );
}

function renderChangeCard(app, css, entry) {
  const definition = PROPERTY_BY_CSS[css];
  const label = definition?.label ?? (css.startsWith("--") ? "Custom property" : "CSS property");
  const oldValue = definition
    ? app.inspect.computed?.[definition.key]
    : css.startsWith("--")
      ? app.inspect.variables?.find((variable) => variable.name === css)?.value
      : null;
  const card = h(
    "div",
    { class: `sp-change ${entry.external ? "sp-change-external" : ""}`, style: { marginTop: "6px" } },
    h(
      "div",
      { class: "sp-change-head" },
      h("span", { class: "sp-change-name", title: `${label} · ${css}` }, css),
      entry.external
        ? h("span", { class: "cs-badge cs-badge-warning" }, "Site value preserved")
        : h("span", { class: "cs-badge cs-badge-accent" }, entry.priority === "important" ? "!important" : "Studio"),
    ),
    h(
      "div",
      { class: "sp-change-values" },
      h("span", { class: "sp-change-old", title: "Original computed value before Studio" }, oldValue || "—"),
      h("span", { "aria-hidden": "true" }, "→"),
      h("span", { class: "sp-change-new" }, changeText(entry)),
      entry.computedValue && entry.computedValue !== entry.value ? h("span", { title: "Computed result" }, ` (computes to ${entry.computedValue})`) : null,
    ),
  );
  if (entry.external) {
    card.append(
      h(
        "p",
        { class: "cs-field-hint", style: { margin: "0" } },
        "The page changed this property during the session. Studio released its override and kept the site's newer value. Edit again to take ownership at the current revision.",
      ),
    );
    return card;
  }
  const actions = h("div", { class: "sp-change-actions" });
  actions.append(
    actionButton({
      label: "Remove override",
      iconName: "reset",
      onClick: async () => {
        await app.stopCompareIfNeeded();
        delete app.priorities[css];
        app.queueLive({ property: css, remove: true }, { control: app.controls.get(css) || null });
      },
    }),
  );
  const keywordSelect = h(
    "select",
    { class: "cs-select", "aria-label": `Set ${css} to a CSS keyword` },
    h("option", { value: "" }, "Set keyword…"),
    ...GLOBAL_KEYWORDS.map((keyword) => h("option", { value: keyword }, keyword)),
  );
  keywordSelect.addEventListener("change", async () => {
    const keyword = keywordSelect.value;
    if (!keyword) return;
    await app.stopCompareIfNeeded();
    const priority = entry.priority === "important" ? "important" : "normal";
    app.syncControlPriority(css, priority);
    const change = { property: css, value: keyword };
    if (priority === "important") change.priority = "important";
    app.queueLive(change, { control: app.controls.get(css) || null });
    app.showToast(`Set ${css} to ${keyword}.`);
  });
  actions.append(keywordSelect);
  actions.append(copyButton(app, `${css}: ${changeText(entry)};`, "Declaration copied.", "Copy declaration"));
  card.append(actions);
  return card;
}
