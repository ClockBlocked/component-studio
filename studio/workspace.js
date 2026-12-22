import { h, clear, icon, iconButton, actionButton, toast, openDialog, confirmDialog, promptDialog, copyToClipboard, formatDate, timeAgo } from "./ui.js";
import { readPref, writePref, writeDraftCopy, clearDraftCopy } from "./storage.js";
import { buildPreviewDocument, createPreviewFrame, buildRuntimeDocument, isRuntimeMessage } from "./preview.js";
import {
  parseComponentHtml,
  buildDomTree,
  selectorForPath,
  findElementByPath,
  elementIndexForPath,
  labelForElement,
  applyStructureEdit,
  applyNodeFieldEdits,
  safeAttributes,
} from "./domtree.js";
import {
  updateOverrideDeclaration,
  findOverrideValue,
  collectOverrides,
  validateCssText,
  renameVariableInCss,
  renameVariableInHtml,
  parseCss,
  ExportError,
} from "./css.js";
import { buildTransitionModel, buildAnimationModel, splitCssList } from "../shared/css-text.js";
import { PROPERTY_BY_CSS, validateValue, isCustomProperty } from "../shared/properties.js";
import { createVariation, createCheckpoint, structuredCloneSafe, newProjectId } from "../shared/project.js";
import { normalizeVariableName } from "../shared/variables.js";
import { renderDesignPanel, syncDesignControls, STATES } from "./panels/design.js";
import { renderStatesPanel } from "./panels/states.js";
import { renderVariablesPanel } from "./panels/variables.js";
import { renderConvertPanel, openConversionReview } from "./panels/convert.js";
import { openExportDialog } from "./panels/export.js";

const ROOT_SELECTOR = ".cs-component > :first-child";
const DEFAULT_LAYOUT = {
  left: 248,
  right: 348,
  code: 250,
  showLeft: true,
  showRight: true,
  showCode: true,
  codeFile: "html",
  editorFont: 13,
  mobileView: "canvas",
};
const CODE_FILES = [
  { id: "html", label: "HTML", field: "html", language: "html" },
  { id: "css", label: "CSS", field: "css", language: "css" },
  { id: "overrides", label: "Overrides", field: "overridesCss", language: "css" },
  { id: "js", label: "JS", field: "js", language: "js" },
];
const FIELD_BY_FILE = { html: "html", css: "css", overrides: "overridesCss", js: "js" };
const FILE_BY_FIELD = { html: "html", css: "css", overridesCss: "overrides", js: "js" };

export class ProjectWorkspace {
  constructor(app, host, project, options = {}) {
    this.app = app;
    this.bridge = app.bridge;
    this.host = host;
    this.project = project;
    this.destroyed = false;
    this.parsed = parseComponentHtml(project.component.html);
    this.selectionPath = [];
    this.editState = "default";
    this.editBreakpointId = "";
    this.inspectorTab = "design";
    this.designSearch = "";
    this.designEditedOnly = false;
    this.openAdvanced = false;
    this.openGroups = null;
    this.treeCollapsed = new Set();
    this.treeQuery = "";
    this.treeTruncated = false;
    this.motionDraft = null;

    this.previewTheme = "light";
    this.playbackState = { mode: "running", scrubMs: 0, original: false };
    this.containerWidth = null;
    this.zoomMode = "fit";
    this.actualZoom = 1;
    this.compareMode = false;
    this.compareLayout = "reveal";
    this.compareReveal = 50;

    const defaultBp = project.breakpoints?.[2] || project.breakpoints?.[0] || { id: "desktop", name: "Desktop", width: 1440, height: 900 };
    this.viewport = { width: Number(defaultBp.width) || 1440, height: Number(defaultBp.height) || 900, breakpointId: defaultBp.id, name: defaultBp.name };
    this.layout = { ...DEFAULT_LAYOUT, ...readPref("layout", {}) };
    this.layout.codeFile = CODE_FILES.some((file) => file.id === this.layout.codeFile) ? this.layout.codeFile : "html";
    this.inspectorTabs = ["design", "states", "variables", "convert"];

    this.editor = null;
    this.editorLoading = null;
    this.editorBuffers = {
      html: project.component.html,
      css: project.component.css,
      overridesCss: project.component.overridesCss,
      js: project.component.js,
    };
    this.editorViews = {};
    this.invalidDrafts = {};
    this.invalidDraftErrors = {};
    this.advancedDraft = { property: "", value: "", priority: "normal", error: "" };
    this.patchSelector = project.liveBinding?.sourceSelector || "";
    const savedConversion = project.conversion;
    this.convertDraft = {
      source: savedConversion?.source || (savedConversion?.applied ? "original" : "current"),
      classMode: savedConversion?.classMode || "scoped",
      prefix: savedConversion?.prefix || "cs",
      preserveMeaningful: true,
      renames: savedConversion?.renames || {},
      evidenceCss: "",
      evidenceName: "",
    };
    this.motionDraft = null;
    this.saveTimer = null;
    this.saveInFlight = null;
    this.saveStatus = { state: "saved", message: "Saved locally", at: project.updatedAt || null };
    this.previewTimer = null;
    this.previewBusy = false;
    this.previewPending = false;
    this.previewSeq = 0;
    this.previewDocs = { edited: null, original: null };
    this.runtime = null;
    this.runtimeDirty = false;
    this.banners = new Map();
    this.historyUndo = [];
    this.historyRedo = [];
    this.historyCoalesce = { key: null, at: 0 };
    this.resizeObserver = null;
    this.unsubscribers = [];
    this.stageWidth = 1000;

    if (options.recoveredEditorDrafts) {
      for (const [field, text] of Object.entries(options.recoveredEditorDrafts)) {
        if (typeof text === "string" && field in this.editorBuffers) {
          this.editorBuffers[field] = text;
          if (text !== project.component[field]) {
            this.invalidDrafts[field] = true;
            this.invalidDraftErrors[field] = [
              { message: "Recovered editor draft differs from the saved project. Review and fix any syntax errors to commit it.", line: null, column: null },
            ];
          }
        }
      }
    }
    this.mount();
  }

  /* ================================================================== */
  /* Mount and layout                                                   */
  /* ================================================================== */

  mount() {
    clear(this.host);
    this.root = h("div", { class: "ws-root" });
    this.toolbarHost = h("header", { class: "ws-toolbar", role: "banner" });
    this.bannerHost = h("div", { class: "ws-banners" });
    this.mobileBar = h("nav", { class: "ws-mobile-tabs", "aria-label": "Workspace views" });
    this.mobileButtons = [];
    for (const [id, label, iconName] of [
      ["canvas", "Canvas", "monitor"],
      ["dom", "DOM", "layers"],
      ["inspector", "Properties", "palette"],
      ["code", "Code", "code"],
    ]) {
      const button = h("button", {
        type: "button",
        class: "cs-tab",
        "aria-pressed": "false",
        dataset: { view: id },
        html: `${icon(iconName, 14)}<span>${label}</span>`,
      });
      button.addEventListener("click", () => this.setMobileView(id));
      this.mobileButtons.push(button);
      this.mobileBar.append(button);
    }

    this.leftPanel = h("aside", { class: "ws-left", "aria-label": "DOM hierarchy" });
    this.rightPanel = h("aside", { class: "ws-right", "aria-label": "Property inspector" });
    this.centerPanel = h("main", { class: "ws-center" });
    this.leftResizer = this.makeResizer("left");
    this.rightResizer = this.makeResizer("right");
    this.codeResizer = this.makeResizer("code");

    // Canvas area
    this.canvasToolbar = h("div", { class: "ws-canvas-toolbar" });
    this.stageHost = h("div", { class: "ws-stage" });
    this.canvasStatus = h("div", { class: "ws-canvas-status" });
    this.codePanel = h("section", { class: "ws-code-panel", "aria-label": "Code editor" });
    this.centerPanel.append(h("div", { class: "ws-canvas-area" }, this.canvasToolbar, this.stageHost, this.canvasStatus), this.codeResizer, this.codePanel);
    this.body = h("div", { class: "ws-body" }, this.leftPanel, this.leftResizer, this.centerPanel, this.rightResizer, this.rightPanel);
    this.root.append(this.toolbarHost, this.bannerHost, this.mobileBar, this.body);
    this.host.appendChild(this.root);

    this.applyLayout();
    this.renderToolbar();
    this.renderDomPanel();
    this.renderInspector();
    this.renderCodePanel();
    this.renderCanvasToolbar();
    this.setMobileView(this.layout.mobileView || "canvas", { silent: true });
    this.bindGlobalKeys();
    this.setupResizeObserver();

    this.renderPreview(0);
  }

  applyLayout() {
    const l = this.layout;
    this.root.style.setProperty("--ws-left-width", `${Math.max(180, Math.min(480, l.left))}px`);
    this.root.style.setProperty("--ws-right-width", `${Math.max(280, Math.min(600, l.right))}px`);
    this.root.style.setProperty("--ws-code-height", `${Math.max(140, Math.min(620, l.code))}px`);
    this.root.style.setProperty("--ws-editor-font", `${Math.max(10, Math.min(22, l.editorFont))}px`);
    this.root.classList.toggle("hide-left", !l.showLeft);
    this.root.classList.toggle("hide-right", !l.showRight);
    this.root.classList.toggle("hide-code", !l.showCode);
    this.root.dataset.mobileView = l.mobileView || "canvas";
    for (const button of this.mobileButtons) button.classList.toggle("is-active", button.dataset.view === (l.mobileView || "canvas"));
    this.leftResizer.setAttribute("aria-valuenow", String(l.left));
    this.rightResizer.setAttribute("aria-valuenow", String(l.right));
    this.codeResizer.setAttribute("aria-valuenow", String(l.code));
    this.codeResizer.setAttribute("aria-orientation", "horizontal");
    writePref("layout", this.layout);
  }

  saveLayout() {
    writePref("layout", this.layout);
  }

  setMobileView(view, { silent = false } = {}) {
    this.layout.mobileView = view;
    this.root.dataset.mobileView = view;
    for (const button of this.mobileButtons) {
      const active = button.dataset.view === view;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-pressed", String(active));
    }
    if (!silent) {
      if (view === "code") this.ensureEditor();
      if (view === "canvas") requestAnimationFrame(() => this.renderPreview(0));
    }
    writePref("layout", this.layout);
  }

  makeResizer(kind) {
    const separator = h("div", {
      class: `ws-resizer ws-resizer-${kind}`,
      role: "separator",
      tabindex: "0",
      "aria-label": `Resize ${kind} panel`,
      "aria-orientation": kind === "code" ? "horizontal" : "vertical",
      "aria-valuemin": "140",
      "aria-valuemax": "620",
      "aria-valuenow": "250",
    });
    const limits = () => {
      if (kind === "left") return { min: 180, max: 480 };
      if (kind === "right") return { min: 280, max: 600 };
      return { min: 140, max: 620 };
    };
    const setValue = (value) => {
      const { min, max } = limits();
      const next = Math.max(min, Math.min(max, Math.round(value)));
      this.layout[kind] = next;
      this.applyLayout();
    };
    separator.addEventListener("pointerdown", (event) => {
      event.preventDefault();
      separator.setPointerCapture?.(event.pointerId);
      const startX = event.clientX;
      const startY = event.clientY;
      const start = this.layout[kind];
      const onMove = (moveEvent) => {
        if (kind === "left") setValue(start + (moveEvent.clientX - startX));
        else if (kind === "right") setValue(start - (moveEvent.clientX - startX));
        else setValue(start - (moveEvent.clientY - startY));
      };
      const onUp = () => {
        separator.removeEventListener("pointermove", onMove);
        separator.removeEventListener("pointerup", onUp);
        separator.removeEventListener("pointercancel", onUp);
        this.saveLayout();
      };
      separator.addEventListener("pointermove", onMove);
      separator.addEventListener("pointerup", onUp);
      separator.addEventListener("pointercancel", onUp);
    });
    separator.addEventListener("keydown", (event) => {
      const step = event.shiftKey ? 48 : 16;
      const { min, max } = limits();
      let next = null;
      if (event.key === "ArrowLeft") next = kind === "left" ? this.layout[kind] - step : kind === "right" ? this.layout[kind] + step : null;
      else if (event.key === "ArrowRight") next = kind === "left" ? this.layout[kind] + step : kind === "right" ? this.layout[kind] - step : null;
      else if (event.key === "ArrowUp") next = kind === "code" ? this.layout.code + step : null;
      else if (event.key === "ArrowDown") next = kind === "code" ? this.layout.code - step : null;
      else if (event.key === "Home") next = kind === "left" || kind === "right" ? min : kind === "code" ? max : null;
      else if (event.key === "End") next = kind === "left" || kind === "right" ? max : kind === "code" ? min : null;
      if (next !== null) {
        event.preventDefault();
        setValue(next);
        separator.setAttribute("aria-valuenow", String(this.layout[kind]));
        this.saveLayout();
      }
    });
    return separator;
  }

  restoreDefaultLayout() {
    const mobileView = this.layout.mobileView;
    this.layout = { ...DEFAULT_LAYOUT, mobileView };
    this.applyLayout();
    this.saveLayout();
    toast("Default workspace layout restored.");
  }

  toggleFocusCanvas() {
    const entering = !this.root.classList.contains("focus-canvas");
    this.root.classList.toggle("focus-canvas", entering);
    if (entering) this.previousLayoutBeforeFocus = { showLeft: this.layout.showLeft, showRight: this.layout.showRight, showCode: this.layout.showCode };
    if (entering) {
      this.layout.showLeft = false;
      this.layout.showRight = false;
      this.layout.showCode = false;
    } else if (this.previousLayoutBeforeFocus) {
      Object.assign(this.layout, this.previousLayoutBeforeFocus);
    }
    this.root.classList.remove("focus-canvas");
    this.applyLayout();
    requestAnimationFrame(() => this.renderPreview(0));
    toast(entering ? "Focus canvas on. Press Esc to restore panels." : "Panels restored.");
  }

  bindGlobalKeys() {
    this.keyHandler = (event) => {
      if (this.destroyed) return;
      const typing =
        event.target instanceof Element && (event.target.matches("input, textarea, select, [contenteditable]") || event.target.closest(".cm-editor"));
      if (event.key === "Escape" && this.root.classList.contains("focus-canvas")) {
        this.toggleFocusCanvas();
        return;
      }
      if ((event.ctrlKey || event.metaKey) && !event.altKey && !typing) {
        const key = event.key.toLowerCase();
        if (key === "z" && !event.shiftKey) {
          event.preventDefault();
          this.undoProject();
        } else if ((key === "z" && event.shiftKey) || key === "y") {
          event.preventDefault();
          this.redoProject();
        } else if (key === "s") {
          event.preventDefault();
          this.saveNow({ manual: true });
        }
      }
    };
    window.addEventListener("keydown", this.keyHandler);
    this.unsubscribers.push(() => window.removeEventListener("keydown", this.keyHandler));
  }

  setupResizeObserver() {
    if (typeof ResizeObserver === "undefined") return;
    this.resizeObserver = new ResizeObserver(() => {
      const width = this.stageHost.clientWidth;
      if (width && Math.abs(width - this.stageWidth) > 4) {
        this.stageWidth = width;
        if (this.zoomMode === "fit") this.renderPreview(0);
      }
    });
    this.resizeObserver.observe(this.stageHost);
  }

  /* ================================================================== */
  /* Toolbar                                                            */
  /* ================================================================== */

  renderToolbar() {
    clear(this.toolbarHost);
    const projectName = h("input", {
      type: "text",
      class: "ws-name-input",
      value: this.project.name,
      "aria-label": "Project name",
      maxlength: "120",
      title: "Project name",
    });
    const componentName = h("input", {
      type: "text",
      class: "ws-component-input",
      value: this.project.component.name,
      "aria-label": "Component name",
      maxlength: "80",
      title: "Component name",
    });
    const commitName = () => {
      const nextProject = projectName.value.trim() || "Untitled component";
      const nextComponent = componentName.value.trim() || nextProject;
      if (nextProject === this.project.name && nextComponent === this.project.component.name) return;
      const before = this.snapshot();
      this.project.name = nextProject.slice(0, 120);
      this.project.component.name = nextComponent.slice(0, 80);
      if (this.project.variables === undefined) this.project.variables = [];
      this.recordHistory(before, "Rename project", null);
      this.project.description = this.project.description || "";
      projectName.value = this.project.name;
      componentName.value = this.project.component.name;
      this.commitProjectChange(["name", "componentName"], { inspector: false });
    };
    projectName.addEventListener("change", commitName);
    componentName.addEventListener("change", commitName);
    const nameGroup = h(
      "div",
      { class: "ws-toolbar-group ws-name-group" },
      h("div", { class: "ws-name-stack" }, h("span", { class: "ws-name-label" }, "Project"), projectName),
      h("div", { class: "ws-name-stack" }, h("span", { class: "ws-name-label" }, "Component"), componentName),
    );

    const undoBtn = actionButton({ label: "Undo", iconName: "undo", title: "Undo the last draft edit (not editor text)", onClick: () => this.undoProject() });
    const redoBtn = actionButton({ label: "Redo", iconName: "redo", title: "Redo draft edit", onClick: () => this.redoProject() });
    this.undoBtn = undoBtn;
    this.redoBtn = redoBtn;
    const saveState = h("span", { class: "ws-save-status", role: "status", "aria-live": "polite" });
    this.saveStateNode = saveState;
    const stopBtn = actionButton({ label: "Stop runtime", iconName: "stop", hidden: true, onClick: () => this.stopRuntime() });
    this.runtimeStopBtn = stopBtn;

    const topRow = h(
      "div",
      { class: "ws-toolbar-row ws-toolbar-top" },
      iconButton({ iconName: "arrowLeft", label: "Back to project library", title: "Project library", onClick: () => this.app.goLibrary() }),
      nameGroup,
      h("div", { class: "ws-toolbar-group" }, undoBtn, redoBtn, saveState),
      h("div", { class: "ws-toolbar-group ws-toolbar-spacer" }),
      h(
        "div",
        { class: "ws-toolbar-group ws-panel-toggles" },
        actionButton({
          label: "DOM",
          iconName: "layers",
          pressed: this.layout.showLeft,
          title: "Show or hide DOM hierarchy",
          onClick: () => {
            this.layout.showLeft = !this.layout.showLeft;
            this.applyLayout();
            requestAnimationFrame(() => this.renderPreview(0));
          },
        }),
        actionButton({
          label: "Inspector",
          iconName: "palette",
          pressed: this.layout.showRight,
          title: "Show or hide property inspector",
          onClick: () => {
            this.layout.showRight = !this.layout.showRight;
            this.applyLayout();
            requestAnimationFrame(() => this.renderPreview(0));
          },
        }),
        actionButton({
          label: "Code",
          iconName: "code",
          pressed: this.layout.showCode,
          title: "Show or hide code editor",
          onClick: () => {
            this.layout.showCode = !this.layout.showCode;
            this.applyLayout();
            this.ensureEditor();
            requestAnimationFrame(() => this.renderPreview(0));
          },
        }),
        actionButton({ label: "Focus", iconName: "fit", title: "Distraction-free canvas (Esc restores panels)", onClick: () => this.toggleFocusCanvas() }),
        actionButton({ label: "Reset layout", iconName: "reset", title: "Restore default panel layout", onClick: () => this.restoreDefaultLayout() }),
      ),
    );

    const bpButtons = h("div", { class: "ws-device-presets", role: "group", "aria-label": "Device presets" });
    for (const bp of this.project.breakpoints ?? []) {
      const active = this.viewport.breakpointId === bp.id && this.viewport.width === bp.width;
      const button = h(
        "button",
        {
          type: "button",
          class: `cs-chip cs-device-chip ${active ? "is-active" : ""}`,
          "aria-pressed": String(active),
          title: `${bp.name}: ${bp.width} × ${bp.height}px`,
        },
        h("span", { html: icon(bp.width <= 480 ? "phone" : bp.width <= 900 ? "tablet" : "monitor", 14) }),
        h("span", null, `${bp.name} ${bp.width}`),
      );
      button.addEventListener("click", () => this.applyViewport({ width: bp.width, height: bp.height, breakpointId: bp.id, name: bp.name }));
      bpButtons.append(button);
    }
    bpButtons.append(
      iconButton({ iconName: "edit", label: "Edit breakpoints", title: "Add or edit responsive breakpoints", onClick: () => this.openBreakpointsDialog() }),
    );
    this.bpButtonsHost = bpButtons;

    const widthInput = h("input", {
      type: "number",
      class: "cs-input cs-input-sm ws-size-input",
      value: String(this.viewport.width),
      min: "160",
      max: "4000",
      "aria-label": "Viewport width in pixels",
    });
    const heightInput = h("input", {
      type: "number",
      class: "cs-input cs-input-sm ws-size-input",
      value: String(this.viewport.height),
      min: "160",
      max: "4000",
      "aria-label": "Viewport height in pixels",
    });
    this.widthInput = widthInput;
    this.heightInput = heightInput;
    const applySizeInputs = () => {
      const width = Math.max(160, Math.min(4000, Math.round(Number(widthInput.value) || this.viewport.width)));
      const height = Math.max(160, Math.min(4000, Math.round(Number(heightInput.value) || this.viewport.height)));
      this.applyViewport({ width, height, breakpointId: null, name: "Custom" });
    };
    widthInput.addEventListener("change", applySizeInputs);
    heightInput.addEventListener("change", applySizeInputs);
    const rotateBtn = iconButton({
      iconName: "swap",
      label: "Swap orientation",
      title: "Swap viewport width and height",
      onClick: () => this.applyViewport({ width: this.viewport.height, height: this.viewport.width, breakpointId: null, name: "Custom" }),
    });

    const zoomSelect = h(
      "select",
      { class: "cs-select cs-select-sm", "aria-label": "Canvas zoom" },
      h("option", { value: "fit" }, "Fit"),
      h("option", { value: "0.5" }, "50%"),
      h("option", { value: "0.75" }, "75%"),
      h("option", { value: "1" }, "100%"),
    );
    zoomSelect.value = this.zoomMode === "fit" ? "fit" : String(this.zoomMode);
    zoomSelect.title = "Zoom scales the preview visually after layout; it never changes the CSS viewport width.";
    zoomSelect.addEventListener("change", () => {
      this.zoomMode = zoomSelect.value === "fit" ? "fit" : Number(zoomSelect.value);
      this.renderPreview(0);
    });

    const containerInput = h("input", {
      type: "number",
      class: "cs-input cs-input-sm ws-size-input",
      placeholder: "auto",
      min: "120",
      max: "4000",
      value: this.containerWidth ? String(this.containerWidth) : "",
      "aria-label": "Independent container width in pixels",
      title: "Optional independent container width for container-query testing",
    });
    containerInput.addEventListener("change", () => {
      const value = Number(containerInput.value);
      this.containerWidth = Number.isFinite(value) && value >= 120 ? Math.round(value) : null;
      containerInput.value = this.containerWidth ? String(this.containerWidth) : "";
      this.renderPreview(0);
    });

    const themeBtn = actionButton({
      label: this.previewTheme === "dark" ? "Preview: dark" : "Preview: light",
      iconName: this.previewTheme === "dark" ? "moon" : "sun",
      pressed: this.previewTheme === "dark",
      title: "Toggle the component preview theme (independent from the Studio editor theme)",
      onClick: () => {
        this.previewTheme = this.previewTheme === "dark" ? "light" : "dark";
        this.renderToolbar();
        this.renderPreview(0);
      },
    });

    const compareBtn = actionButton({
      label: "Compare",
      iconName: "compare",
      pressed: this.compareMode,
      title: "Compare the original captured baseline with the current draft",
      onClick: () => {
        this.compareMode = !this.compareMode;
        this.renderToolbar();
        this.renderCanvasToolbar();
        this.renderPreview(0);
      },
    });

    const connectionButton = actionButton({
      label: "Connecting…",
      iconName: "connect",
      title: "Extension connection",
      onClick: () => this.openConnectionDialog(),
    });
    this.connectionButton = connectionButton;
    this.updateConnectionButton();

    const variationsBtn = actionButton({
      label: "Versions",
      iconName: "layers",
      title: "Variations and saved checkpoints",
      onClick: () => this.openVariationsDialog(),
    });
    const exportBtn = actionButton({ label: "Export", iconName: "download", variant: "primary", onClick: () => this.openExportDialog() });

    const bottomRow = h(
      "div",
      { class: "ws-toolbar-row ws-toolbar-bottom" },
      h(
        "div",
        { class: "ws-toolbar-group ws-device-group" },
        bpButtons,
        widthInput,
        h("span", { class: "ws-times", "aria-hidden": "true" }, "×"),
        heightInput,
        rotateBtn,
      ),
      h(
        "div",
        { class: "ws-toolbar-group" },
        zoomSelect,
        h("label", { class: "ws-inline-field" }, h("span", null, "Container"), containerInput, h("span", null, "px")),
        themeBtn,
        compareBtn,
      ),
      h("div", { class: "ws-toolbar-group ws-toolbar-spacer" }),
      h("div", { class: "ws-toolbar-group" }, variationsBtn, connectionButton, exportBtn),
    );
    this.toolbarHost.append(topRow, bottomRow);
    this.updateUndoButtons();
    this.updateSaveStatus();
  }

  updateUndoButtons() {
    if (!this.undoBtn) return;
    this.undoBtn.disabled = this.historyUndo.length === 0;
    this.redoBtn.disabled = this.historyRedo.length === 0;
    this.undoBtn.title = this.historyUndo.length ? `Undo: ${this.historyUndo[this.historyUndo.length - 1].label}` : "Nothing to undo";
    this.redoBtn.title = this.historyRedo.length ? `Redo: ${this.historyRedo[this.historyRedo.length - 1].label}` : "Nothing to redo";
  }

  /* ================================================================== */
  /* History                                                            */
  /* ================================================================== */

  snapshot() {
    return {
      component: structuredCloneSafe(this.project.component),
      variables: structuredCloneSafe(this.project.variables ?? []),
      conversion: structuredCloneSafe(this.project.conversion ?? null),
    };
  }

  recordHistory(before, label, coalesceKey = null) {
    const after = this.snapshot();
    if (JSON.stringify(before) === JSON.stringify(after)) return;
    const now = Date.now();
    const last = this.historyUndo[this.historyUndo.length - 1];
    if (
      coalesceKey &&
      last &&
      this.historyCoalesce.key === coalesceKey &&
      now - this.historyCoalesce.at < 900 &&
      last.after &&
      JSON.stringify(last.after.component) === JSON.stringify(before.component ?? null)
    ) {
      // Merge continuous drag input into one undoable transaction.
      last.after = after;
      this.historyCoalesce.at = now;
    } else {
      this.historyUndo.push({ label, before, after });
      if (this.historyUndo.length > 40) this.historyUndo.shift();
      this.historyCoalesce = { key: coalesceKey, at: now };
    }
    this.historyRedo = [];
    this.updateUndoButtons();
  }

  restoreSnapshot(snapshot) {
    this.project.component = structuredCloneSafe(snapshot.component);
    this.project.variables = structuredCloneSafe(snapshot.variables);
    this.project.conversion = snapshot.conversion ? structuredCloneSafe(snapshot.conversion) : null;
    this.parsed = parseComponentHtml(this.project.component.html);
    this.verifySelection();
    for (const field of ["html", "css", "overridesCss", "js"]) {
      this.editorBuffers[field] = this.project.component[field];
      delete this.invalidDrafts[field];
      delete this.invalidDraftErrors[field];
    }
    this.motionDraft = null;
    this.syncEditorFromProject(["html", "css", "overridesCss", "js"]);
    this.renderDomPanel();
    this.renderInspectorBody();
    this.commitProjectChange(["html", "css", "overridesCss", "js", "variables", "conversion"], { rebuildTree: false, inspector: false });
  }

  undoProject() {
    const entry = this.historyUndo.pop();
    if (!entry) return;
    this.historyRedo.push(entry);
    this.historyCoalesce = { key: null, at: 0 };
    this.restoreSnapshot(entry.before);
    this.updateUndoButtons();
    toast(`Undid: ${entry.label}.`);
  }

  redoProject() {
    const entry = this.historyRedo.pop();
    if (!entry) return;
    this.historyUndo.push(entry);
    this.historyCoalesce = { key: null, at: 0 };
    this.restoreSnapshot(entry.after);
    this.updateUndoButtons();
    toast(`Redid: ${entry.label}.`);
  }

  /* ================================================================== */
  /* Persistence                                                        */
  /* ================================================================== */

  collectEditorDrafts() {
    const drafts = {};
    for (const [field, text] of Object.entries(this.editorBuffers)) {
      if (text !== this.project.component[field]) drafts[field] = text;
    }
    return drafts;
  }

  writeSafetyCopy() {
    const copy = structuredCloneSafe(this.project);
    const drafts = this.collectEditorDrafts();
    if (Object.keys(drafts).length) copy._editorDrafts = drafts;
    writeDraftCopy(copy);
  }

  commitProjectChange(
    fields = ["html", "css", "overridesCss", "variables"],
    { rebuildTree = false, inspector = false, immediatePreview = false, editorFields = null } = {},
  ) {
    this.project.updatedAt = new Date().toISOString();
    this.setSaveStatus("unsaved", "Unsaved changes");
    this.writeSafetyCopy();
    this.scheduleSave();
    if (editorFields?.length) this.syncEditorFromProject(editorFields);
    if (rebuildTree) {
      this.parsed = parseComponentHtml(this.project.component.html);
      this.renderDomPanel();
    }
    if (inspector) this.renderInspectorBody();
    else if (this.inspectorTab === "design") syncDesignControls(this);
    this.schedulePreview(immediatePreview ? 20 : 180);
    this.runtimeDirty = Boolean(this.runtime);
    if (this.runtime) this.updateRuntimeNotice();
  }

  scheduleSave() {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.saveNow();
    }, 650);
  }

  async saveNow({ manual = false } = {}) {
    if (this.destroyed) return;
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    if (this.saveInFlight) {
      this.saveQueued = true;
      return this.saveInFlight;
    }
    this.setSaveStatus("saving", "Saving…");
    this.saveInFlight = (async () => {
      try {
        const result = await this.app.saveProject(this.project);
        if (!result.ok) throw result.error;
        const saved = result.project;
        this.project.rev = saved.rev;
        this.project.updatedAt = saved.updatedAt;
        const hasDrafts = Object.keys(this.collectEditorDrafts()).length > 0;
        if (!hasDrafts) clearDraftCopy(this.project.id);
        else this.writeSafetyCopy();
        this.setSaveStatus("saved", "Saved locally");
        this.setBanner("save", null);
        if (manual) toast("Project saved locally in this browser profile.");
      } catch (error) {
        const code = error?.code || "save";
        this.setSaveStatus("failed", "Save failed");
        const actions = [];
        if (code === "conflict") {
          actions.push({ label: "Load newer copy", onClick: () => this.app.reloadProjectFromStorage(this.project.id) });
          actions.push({ label: "Save my draft as new project", onClick: () => this.app.duplicateCurrentAsNew() });
        } else if (code === "quota" || code === "unavailable" || code === "blocked") {
          actions.push({ label: "Retry save", onClick: () => this.saveNow({ manual: true }) });
          actions.push({ label: "Export project backup", onClick: () => this.openExportDialog({ kind: "project" }) });
        } else {
          actions.push({ label: "Retry save", onClick: () => this.saveNow({ manual: true }) });
        }
        this.setBanner("save", { type: "error", message: error?.message || "The project could not be saved.", actions, persistent: true });
      } finally {
        this.saveInFlight = null;
        if (this.saveQueued) {
          this.saveQueued = false;
          this.scheduleSave();
        }
      }
    })();
    return this.saveInFlight;
  }

  setSaveStatus(state, message) {
    this.saveStatus = { state, message, at: new Date().toISOString() };
    this.updateSaveStatus();
  }

  updateSaveStatus() {
    const node = this.saveStateNode;
    if (!node) return;
    node.className = `ws-save-status ws-save-${this.saveStatus.state}`;
    node.dataset.state = this.saveStatus.state;
    const time = this.saveStatus.state === "saved" && this.project.updatedAt ? ` · ${timeAgo(this.project.updatedAt)}` : "";
    clear(node);
    node.append(h("span", { class: "ws-save-dot", "aria-hidden": "true" }), h("span", null, `${this.saveStatus.message}${time}`));
    node.title = this.saveStatus.at ? `Last update: ${formatDate(this.saveStatus.at)}` : "";
  }

  /* ================================================================== */
  /* Banners                                                            */
  /* ================================================================== */

  setBanner(key, banner) {
    if (!banner) this.banners.delete(key);
    else this.banners.set(key, banner);
    this.renderBanners();
  }

  renderBanners() {
    if (!this.bannerHost) return;
    clear(this.bannerHost);
    for (const [key, banner] of this.banners) {
      const row = h(
        "div",
        { class: `cs-banner cs-banner-${banner.type || "info"}`, role: banner.type === "error" ? "alert" : "status" },
        h("span", {
          class: "cs-banner-icon",
          html: icon(banner.type === "error" || banner.type === "warn" ? "alert" : banner.type === "success" ? "check" : "info", 16),
        }),
        h(
          "div",
          { class: "cs-banner-body" },
          h("span", null, banner.message),
          banner.actions?.length
            ? h(
                "div",
                { class: "cs-banner-actions" },
                ...banner.actions.map((action) => actionButton({ label: action.label, variant: "ghost", onClick: action.onClick })),
              )
            : null,
        ),
      );
      for (const button of row.querySelectorAll(".cs-btn")) button.classList.add("cs-btn-sm");
      if (!banner.persistent) row.append(iconButton({ iconName: "close", label: "Dismiss message", onClick: () => this.setBanner(key, null) }));
      this.bannerHost.appendChild(row);
    }
  }

  /* ================================================================== */
  /* Parsed DOM and selection                                           */
  /* ================================================================== */

  verifySelection() {
    if (!findElementByPath(this.parsed.container, this.selectionPath)) {
      this.selectionPath = [];
      if (this.parsed.root)
        this.setBanner("selection", {
          type: "info",
          message: "The previously selected element no longer exists in the HTML. Selection moved to the component root.",
          persistent: false,
        });
    }
  }

  selectedElement() {
    return findElementByPath(this.parsed.container, this.selectionPath);
  }

  selectedLabel() {
    return labelForElement(this.selectedElement());
  }

  isRootSelection() {
    return this.selectionPath.length === 0;
  }

  selector() {
    return selectorForPath(this.parsed.container, this.selectionPath);
  }

  selectedHtml() {
    const element = this.selectedElement();
    return element ? element.outerHTML : "";
  }

  selectPath(path) {
    if (path === null || path === undefined) return;
    if (!findElementByPath(this.parsed.container, path)) return;
    const same = path.join(".") === this.selectionPath.join(".");
    this.selectionPath = [...path];
    this.motionDraft = null;
    this.renderDomPanel();
    this.renderInspectorBody();
    if (!same) this.renderPreview(20);
    else this.syncSelectionOutline();
    if (this.layout.mobileView === "canvas") {
      // Selection from canvas/DOM on phones should reveal the inspector when requested.
    }
  }

  selectParent() {
    if (this.isRootSelection()) return;
    this.selectPath(this.selectionPath.slice(0, -1));
  }

  async copySelectedHtml() {
    const html = this.selectedHtml();
    if (!html) return;
    const ok = await copyToClipboard(html);
    toast(ok ? "Selected HTML copied." : "Clipboard is not available.", ok ? "info" : "error");
  }

  currentEditContext() {
    const breakpoint = this.editBreakpointId ? (this.project.breakpoints?.find((entry) => entry.id === this.editBreakpointId) ?? null) : null;
    return { selector: this.selector(), state: this.editState === "default" ? null : this.editState, breakpoint };
  }

  currentBaseComputed(css) {
    const nodes = this.project.resolved?.nodes;
    if (!Array.isArray(nodes) || nodes.length === 0) return null;
    const index = elementIndexForPath(this.parsed.container, this.selectionPath);
    if (index < 0 || index >= nodes.length) return null;
    const value = nodes[index]?.computed?.[css];
    return value === undefined ? null : value;
  }

  parentContext() {
    if (this.isRootSelection()) return null;
    const parentPath = this.selectionPath.slice(0, -1);
    const parent = findElementByPath(this.parsed.container, parentPath);
    if (!parent) return null;
    const index = elementIndexForPath(this.parsed.container, parentPath);
    const computed = index >= 0 && this.project.resolved?.nodes?.[index]?.computed ? this.project.resolved.nodes[index].computed : null;
    const inlineDisplay = parent.style?.display || "";
    void inlineDisplay;
    return {
      label: labelForElement(parent),
      tag: parent.localName,
      display: computed?.display || null,
      labelPath: parentPath,
      position: computed?.position || null,
      transform: computed?.transform || null,
      filter: computed?.filter || null,
      zIndex: computed?.zIndex || null,
      overflowX: computed?.overflowX || null,
      overflowY: computed?.overflowY || null,
    };
  }

  positionHints() {
    const hints = [];
    const pos = this.currentBaseComputed("position");
    const display = this.currentBaseComputed("display");
    if (pos === "static") hints.push("Position is static, so top, right, bottom, left, and inset offsets have no effect until position changes.");
    if (display && /flex|grid/.test(display))
      hints.push(`This element is a ${display} container; z-index applies to it as a flex/grid item even with static position.`);
    const transform = this.currentBaseComputed("transform");
    if (transform && transform !== "none")
      hints.push("This element is transformed, which creates a containing block for absolute and fixed descendants and a stacking context.");
    const opacity = Number(this.currentBaseComputed("opacity") || "1");
    if (opacity < 1) hints.push("Opacity below 1 creates a stacking context.");
    const filter = this.currentBaseComputed("filter");
    if (filter && filter !== "none") hints.push("A filter creates a containing block for fixed/absolute descendants and a stacking context.");
    const parent = this.parentContext();
    if (parent) {
      if (parent.transform && parent.transform !== "none")
        hints.push("The parent has a transform, so it becomes the containing block for positioned children.");
      if (parent.display && /flex|grid/.test(parent.display))
        hints.push(`The parent is a ${parent.display} container, so item alignment and z-index follow flex/grid rules.`);
      if (parent.overflowX && parent.overflowX !== "visible")
        hints.push(`The parent's overflow-x is ${parent.overflowX}; overflowing content may be clipped or scroll.`);
    }
    if (pos === "sticky") hints.push("Sticky positioning uses the nearest scroll container; offsets apply relative to that container.");
    if (pos === "fixed")
      hints.push(
        "Fixed positioning is relative to the viewport unless an ancestor creates a fixed-position containing block (transform, filter, contain, or backdrop-filter).",
      );
    return hints;
  }

  stateAvailability() {
    const element = this.selectedElement();
    const availability = {};
    for (const state of STATES) availability[state] = { available: true, reason: "" };
    if (!element) return availability;
    const tag = element.localName;
    const type = (element.getAttribute("type") || "text").toLowerCase();
    const formDisableable = ["button", "input", "select", "textarea", "fieldset", "optgroup", "option"].includes(tag);
    const checkable = tag === "option" || (tag === "input" && ["checkbox", "radio"].includes(type));
    const focusable = ["button", "a", "input", "select", "textarea", "summary", "area"].includes(tag)
      ? tag !== "a" || element.hasAttribute("href")
      : element.hasAttribute("tabindex") || element.hasAttribute("contenteditable");
    const hasFocusableDescendant = Boolean(element.querySelector("button, a[href], input, select, textarea, [tabindex]:not([tabindex='-1'])"));
    availability.disabled = formDisableable
      ? { available: true, reason: "" }
      : { available: false, reason: "Only form controls and fieldsets support :disabled." };
    availability.checked = checkable ? { available: true, reason: "" } : { available: false, reason: "Only checkboxes, radios, and options support :checked." };
    availability.focus = focusable
      ? { available: true, reason: "" }
      : { available: false, reason: "This element is not focusable; :focus rules can still apply through focusable descendants." };
    availability["focus-visible"] = focusable ? { available: true, reason: "" } : { available: false, reason: "This element is not keyboard focusable." };
    availability["focus-within"] =
      focusable || hasFocusableDescendant ? { available: true, reason: "" } : { available: false, reason: "This element has no focusable descendants." };
    return availability;
  }

  setEditContext({ state, breakpointId }) {
    if (state !== undefined) this.editState = STATES.includes(state) ? state : "default";
    if (breakpointId !== undefined) this.editBreakpointId = breakpointId || "";
    this.motionDraft = null;
    this.renderInspectorBody();
    this.renderPreview(0);
  }

  verifySelectedStateAvailability() {
    if (this.editState === "default") return;
    const availability = this.stateAvailability()[this.editState];
    if (availability && !availability.available) {
      this.setBanner("state", {
        type: "warn",
        message: `:${this.editState} does not apply to this element: ${availability.reason} Edits in that context would not preview; switched to default.`,
        persistent: false,
      });
      this.editState = "default";
    }
  }

  /* ================================================================== */
  /* Visual overrides                                                   */
  /* ================================================================== */

  currentOverrideEntry(css) {
    return findOverrideValue(this.project.component.overridesCss, this.currentEditContext(), css);
  }

  applyVisualOverride(property, value, options = {}) {
    const context = this.currentEditContext();
    const priority = options.priority === "important" ? "important" : "normal";
    const before = this.snapshot();
    let updated;
    try {
      updated = updateOverrideDeclaration(this.project.component.overridesCss, context, property, value, { priority });
    } catch (error) {
      return { ok: false, error: error instanceof ExportError ? error.message : error?.message || "The override stylesheet could not be parsed." };
    }
    if (!updated.changed) return { ok: true, unchanged: true };
    this.project.component.overridesCss = updated.css;
    this.recordHistory(
      before,
      `Set ${property}`,
      options.coalesceKey ?? `visual:${property}:${context.selector}:${context.state || "default"}:${this.editBreakpointId || "base"}`,
    );
    this.commitProjectChange(["overridesCss"], { inspector: false, editorFields: ["overridesCss"] });
    if (this.inspectorTab === "design") syncDesignControls(this);
    const live = this.queueLiveIfEligible(property, value, priority, false);
    return { ok: true, live };
  }

  applyVisualBatch(changes, options = {}) {
    const context = this.currentEditContext();
    const before = this.snapshot();
    let css = this.project.component.overridesCss;
    const applied = [];
    for (const change of changes) {
      const priority = change.priority === "important" ? "important" : "normal";
      try {
        const updated = updateOverrideDeclaration(css, context, change.property, change.remove ? "" : change.value, {
          remove: Boolean(change.remove),
          priority,
        });
        css = updated.css;
        if (updated.changed) applied.push({ ...change, priority });
      } catch (error) {
        return { ok: false, error: error instanceof ExportError ? error.message : error?.message || "The override stylesheet could not be parsed." };
      }
    }
    if (!applied.length) return { ok: true, unchanged: true };
    this.project.component.overridesCss = css;
    this.recordHistory(before, options.label || `Update ${applied.length} propert${applied.length === 1 ? "y" : "ies"}`, options.coalesceKey ?? null);
    this.commitProjectChange(["overridesCss"], { inspector: false, editorFields: ["overridesCss"] });
    if (this.inspectorTab === "design") syncDesignControls(this);
    for (const change of applied) this.queueLiveIfEligible(change.property, change.value, change.priority, Boolean(change.remove));
    return { ok: true };
  }

  removeVisualOverride(property) {
    const context = this.currentEditContext();
    const before = this.snapshot();
    let updated;
    try {
      updated = updateOverrideDeclaration(this.project.component.overridesCss, context, property, "", { remove: true });
    } catch (error) {
      return { ok: false, error: error instanceof ExportError ? error.message : error?.message || "The override stylesheet could not be parsed." };
    }
    if (!updated.changed) return { ok: true, unchanged: true };
    this.project.component.overridesCss = updated.css;
    this.recordHistory(before, `Remove ${property} override`, null);
    this.commitProjectChange(["overridesCss"], { inspector: false, editorFields: ["overridesCss"] });
    if (this.inspectorTab === "design") syncDesignControls(this);
    this.queueLiveIfEligible(property, "", "normal", true);
    return { ok: true };
  }

  /* ================================================================== */
  /* DOM panel                                                          */
  /* ================================================================== */

  renderDomPanel() {
    clear(this.leftPanel);
    const tree = buildDomTree(this.project.component.html, this.selectionPath);
    this.parsed = { container: tree.container, root: tree.root };
    this.treeCount = tree.count;
    this.treeTruncated = tree.truncated;
    const head = h(
      "div",
      { class: "ws-panel-head" },
      h("h2", null, "DOM hierarchy"),
      h("span", { class: "cs-badge", title: "Element count; truncated at 1500" }, `${tree.count} nodes`),
    );
    const searchInput = h("input", {
      type: "search",
      class: "cs-input cs-search",
      placeholder: "Search nodes…",
      "aria-label": "Search DOM hierarchy",
      value: this.treeQuery,
      autocomplete: "off",
      spellcheck: "false",
    });
    const treeHost = h("div", { class: "ws-tree", role: "tree", "aria-label": "Component elements" });
    searchInput.addEventListener("input", () => {
      this.treeQuery = searchInput.value;
      renderTree();
    });
    this.leftPanel.append(head, h("div", { class: "ws-panel-toolbar" }, searchInput));

    const editorHost = h("div", { class: "ws-node-editor" });

    const tokens = () =>
      String(this.treeQuery || "")
        .trim()
        .toLowerCase()
        .split(/\s+/)
        .filter(Boolean);
    const nodeMatches = (node, searchTokens) => {
      if (!searchTokens.length) return true;
      const hay = `${node.label} ${node.tag} ${node.textPreview} ${node.classes.join(" ")} ${node.id}`.toLowerCase();
      return searchTokens.every((token) => hay.includes(token));
    };
    const subtreeMatches = (node, searchTokens) => nodeMatches(node, searchTokens) || node.children.some((child) => subtreeMatches(child, searchTokens));

    const renderTree = () => {
      clear(treeHost);
      const searchTokens = tokens();
      const visible = (node) => !searchTokens.length || subtreeMatches(node, searchTokens);
      const renderNode = (node, depth) => {
        if (!visible(node)) return;
        const collapsed = this.treeCollapsed.has(node.key) && !searchTokens.length;
        const hasChildren = node.children.length > 0;
        const row = h(
          "div",
          {
            class: `ws-tree-row ${node.selected ? "is-selected" : ""}`,
            role: "treeitem",
            "aria-level": String(depth + 1),
            "aria-selected": String(node.selected),
            tabindex: node.selected ? "0" : "-1",
            dataset: { path: node.key || "root", key: node.key || "root" },
            style: { paddingLeft: `${6 + depth * 14}px` },
          },
          h("button", {
            type: "button",
            class: "ws-tree-toggle",
            tabindex: "-1",
            "aria-label": collapsed ? `Expand ${node.label}` : `Collapse ${node.label}`,
            disabled: !hasChildren,
            html: hasChildren ? icon(collapsed ? "chevronRight" : "chevron", 12) : "",
          }),
          h("span", { class: "ws-tree-tag" }, node.tag),
          node.id ? h("span", { class: "ws-tree-id" }, `#${node.id}`) : null,
          ...node.classes.slice(0, 2).map((name) => h("span", { class: "ws-tree-class" }, `.${name}`)),
          node.textPreview ? h("span", { class: "ws-tree-text" }, ` ${node.textPreview.slice(0, 22)}`) : null,
        );
        row.querySelector(".ws-tree-toggle").addEventListener("click", (event) => {
          event.stopPropagation();
          if (this.treeCollapsed.has(node.key)) this.treeCollapsed.delete(node.key);
          else this.treeCollapsed.add(node.key);
          renderTree();
        });
        row.addEventListener("click", () => this.selectPath(node.path));
        row.addEventListener("keydown", (event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            this.selectPath(node.path);
          } else if (event.key === "ArrowRight" && hasChildren) {
            event.preventDefault();
            if (collapsed) {
              this.treeCollapsed.delete(node.key);
              renderTree();
            }
          } else if (event.key === "ArrowLeft" && hasChildren) {
            event.preventDefault();
            if (!collapsed) {
              this.treeCollapsed.add(node.key);
              renderTree();
            }
          } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            const rows = Array.from(treeHost.querySelectorAll(".ws-tree-row"));
            const index = rows.indexOf(row);
            const next = rows[index + (event.key === "ArrowDown" ? 1 : -1)];
            if (next) next.focus();
          }
        });
        treeHost.append(row);
        if (hasChildren && !collapsed) for (const child of node.children) renderNode(child, depth + 1);
      };
      for (const node of tree.nodes) renderNode(node, 0);
      if (!tree.nodes.length)
        treeHost.append(
          h("p", { class: "cs-field-hint" }, "The component has no HTML elements. Add markup in the Code panel or convert a captured component."),
        );
      if (tree.truncated)
        treeHost.append(
          h("p", { class: "cs-field-warning" }, "The DOM hierarchy is limited to 1500 nodes. Later nodes are hidden here but remain in the HTML."),
        );
    };
    renderTree();
    this.leftPanel.append(treeHost);

    const selected = this.selectedElement();
    const actionsCard = h(
      "div",
      { class: "ws-tree-actions" },
      h(
        "div",
        { class: "cs-inline-actions" },
        actionButton({ label: "Add child", iconName: "plus", disabled: !selected, onClick: () => this.structureEdit("add-child") }),
        actionButton({ label: "Duplicate", iconName: "copy", disabled: !selected, onClick: () => this.structureEdit("duplicate") }),
        actionButton({ label: "Move up", iconName: "arrowUp", disabled: !selected, onClick: () => this.structureEdit("move-up") }),
        actionButton({ label: "Move down", iconName: "arrowDown", disabled: !selected, onClick: () => this.structureEdit("move-down") }),
        actionButton({
          label: "Delete",
          iconName: "trash",
          variant: "danger",
          disabled: !selected || this.isRootSelection(),
          title: this.isRootSelection() ? "The component root cannot be deleted" : "Delete the selected node",
          onClick: () => this.structureEdit("delete"),
        }),
      ),
      h(
        "p",
        { class: "cs-field-hint" },
        "Structural edits change this workspace project and its exports only. They are not sent to the live page. Visual state classes such as :hover are not copied to the preview.",
      ),
    );
    this.leftPanel.append(actionsCard);

    // Node field editor
    const element = selected;
    if (!element) {
      editorHost.append(h("p", { class: "cs-field-hint" }, "Select a node to edit its text and safe attributes."));
      this.leftPanel.append(editorHost);
      return;
    }
    const firstText = (() => {
      const textNodes = Array.from(element.childNodes).filter((node) => node.nodeType === Node.TEXT_NODE);
      const meaningful = textNodes.find((node) => node.textContent.trim());
      return (meaningful || textNodes[0])?.textContent ?? "";
    })();
    const textInput = h("input", {
      type: "text",
      class: "cs-input cs-input-sm",
      value: firstText,
      "aria-label": "Selected node text",
      placeholder: element.children.length ? "First text node (empty if none)" : "Text content",
    });
    const idInput = h("input", { type: "text", class: "cs-input cs-input-sm", value: element.id || "", "aria-label": "Element id", spellcheck: "false" });
    const classInput = h("input", {
      type: "text",
      class: "cs-input cs-input-sm",
      value: element.getAttribute("class") || "",
      "aria-label": "Element classes",
      spellcheck: "false",
    });
    const attrRows = safeAttributes(element)
      .slice(0, 12)
      .map((attr) => {
        const nameInput = h("input", { type: "text", class: "cs-input cs-input-sm", value: attr.name, "aria-label": "Attribute name", spellcheck: "false" });
        const valueInput = h("input", { type: "text", class: "cs-input cs-input-sm", value: attr.value, "aria-label": `Value for ${attr.name}` });
        const row = h(
          "div",
          { class: "ws-attr-row" },
          nameInput,
          valueInput,
          iconButton({ iconName: "trash", label: "Remove attribute", onClick: () => row.remove() }),
        );
        row.dataset.attr = attr.name;
        return row;
      });
    const attrsHost = h("div", { class: "ws-attr-list" }, ...attrRows);
    const errorBox = h("p", { class: "cs-field-error", role: "alert", hidden: true });
    const addAttrBtn = actionButton({
      label: "Add attribute",
      iconName: "plus",
      onClick: () => {
        const nameInput = h("input", {
          type: "text",
          class: "cs-input cs-input-sm",
          placeholder: "aria-label",
          "aria-label": "New attribute name",
          spellcheck: "false",
        });
        const valueInput = h("input", { type: "text", class: "cs-input cs-input-sm", placeholder: "value", "aria-label": "New attribute value" });
        const row = h(
          "div",
          { class: "ws-attr-row" },
          nameInput,
          valueInput,
          iconButton({ iconName: "trash", label: "Remove attribute", onClick: () => row.remove() }),
        );
        attrsHost.append(row);
        nameInput.focus();
      },
    });
    const applyBtn = actionButton({
      label: "Apply node edits",
      iconName: "check",
      variant: "primary",
      onClick: () => {
        const attributes = {};
        for (const row of attrsHost.children) {
          const inputs = row.querySelectorAll("input");
          const name = inputs[0]?.value.trim();
          const value = inputs[1]?.value ?? "";
          if (!name) continue;
          if (!/^[a-z][a-z0-9-]*$/i.test(name)) {
            errorBox.textContent = `“${name}” is not a valid attribute name.`;
            errorBox.hidden = false;
            return;
          }
          attributes[name] = value;
        }
        const before = this.snapshot();
        const result = applyNodeFieldEdits(this.parsed.container, this.selectionPath, {
          text: textInput.value,
          attributes: { id: idInput.value, class: classInput.value, ...attributes },
        });
        if (!result.ok) {
          errorBox.textContent = result.error;
          errorBox.hidden = false;
          return;
        }
        errorBox.hidden = true;
        const html = result.html;
        if (html === this.project.component.html) {
          toast("No node changes to apply.");
          return;
        }
        this.project.component.html = html;
        this.recordHistory(before, "Edit node text/attributes", `node-edit:${this.selector()}`);
        this.commitProjectChange(["html"], { rebuildTree: true, inspector: false, editorFields: ["html"] });
        toast("Node edits applied to the draft.");
      },
    });
    editorHost.append(
      h("h3", { class: "ws-node-editor-title" }, "Selected node"),
      h("label", { class: "cs-field" }, h("span", { class: "cs-field-label" }, "Text"), textInput),
      h(
        "div",
        { class: "cs-context-grid" },
        h("label", { class: "cs-field" }, h("span", { class: "cs-field-label" }, "ID"), idInput),
        h("label", { class: "cs-field" }, h("span", { class: "cs-field-label" }, "Classes"), classInput),
      ),
      h("span", { class: "cs-field-label" }, "Safe attributes"),
      attrsHost,
      h("div", { class: "cs-inline-actions" }, addAttrBtn, applyBtn),
      errorBox,
      h(
        "p",
        { class: "cs-field-hint" },
        "Event handlers, style attributes, executable URLs, and Studio markers are excluded from this form. Visual overrides stay in the editable Overrides stylesheet.",
      ),
    );
    this.leftPanel.append(editorHost);
  }

  structureEdit(action) {
    const before = this.snapshot();
    const result = applyStructureEdit(this.parsed.container, this.selectionPath, action);
    if (!result.ok) {
      if (action === "select-parent") return;
      toast(result.error, "warn");
      return;
    }
    if (!result.changed) {
      if (action === "select-parent") this.selectParent();
      return;
    }
    this.project.component.html = result.html;
    this.recordHistory(
      before,
      { duplicate: "Duplicate node", delete: "Delete node", "move-up": "Move node up", "move-down": "Move node down", "add-child": "Add child element" }[
        action
      ] || "Edit structure",
      null,
    );
    this.parsed = parseComponentHtml(result.html);
    this.selectionPath = result.path ?? [];
    this.verifySelectedStateAvailability();
    this.commitProjectChange(["html"], { rebuildTree: true, inspector: false, editorFields: ["html"] });
    toast("Structure updated in the draft. Use Export or preview only; the live page is unchanged.");
  }

  /* ================================================================== */
  /* Inspector                                                          */
  /* ================================================================== */

  renderInspector() {
    clear(this.rightPanel);
    const head = h("div", { class: "ws-panel-head" }, h("h2", null, "Inspector"));
    const tabBar = h("div", { class: "cs-tabs ws-inspector-tabs", role: "tablist", "aria-label": "Inspector sections" });
    this.inspectorTabButtons = [];
    for (const tab of this.inspectorTabs) {
      const labels = { design: "Design", states: "States", variables: "Variables", convert: "Convert" };
      const button = h(
        "button",
        { type: "button", class: "cs-tab", role: "tab", "aria-selected": String(this.inspectorTab === tab), tabindex: this.inspectorTab === tab ? "0" : "-1" },
        labels[tab],
      );
      button.addEventListener("click", () => this.setInspectorTab(tab));
      button.addEventListener("keydown", (event) => {
        if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
        event.preventDefault();
        const index = this.inspectorTabs.indexOf(this.inspectorTab);
        const next = this.inspectorTabs[(index + (event.key === "ArrowRight" ? 1 : -1) + this.inspectorTabs.length) % this.inspectorTabs.length];
        this.setInspectorTab(next);
        this.inspectorTabButtons.find((entry) => entry.dataset.tab === next)?.focus();
      });
      button.dataset.tab = tab;
      this.inspectorTabButtons.push(button);
      tabBar.append(button);
    }
    this.inspectorBody = h("div", { class: "ws-inspector-host", role: "tabpanel" });
    this.rightPanel.append(head, tabBar, this.inspectorBody);
    this.renderInspectorBody();
  }

  setInspectorTab(tab) {
    if (!this.inspectorTabs.includes(tab)) return;
    this.inspectorTab = tab;
    for (const button of this.inspectorTabButtons) {
      const active = button.dataset.tab === tab;
      button.setAttribute("aria-selected", String(active));
      button.tabIndex = active ? 0 : -1;
    }
    this.motionDraft = tab === "states" ? null : this.motionDraft;
    this.renderInspectorBody();
    if (this.layout.mobileView === "canvas") this.setMobileView("inspector");
  }

  renderInspectorBody() {
    if (!this.inspectorBody) return;
    clear(this.inspectorBody);
    this.designControls = new Map();
    this.flexPreviews = [];
    this.fontSample = null;
    this.spacingBox = null;
    if (this.runtime) this.motionDraft = null;
    try {
      if (this.inspectorTab === "design") renderDesignPanel(this, this.inspectorBody);
      else if (this.inspectorTab === "states") renderStatesPanel(this, this.inspectorBody);
      else if (this.inspectorTab === "variables") renderVariablesPanel(this, this.inspectorBody);
      else if (this.inspectorTab === "convert") renderConvertPanel(this, this.inspectorBody);
    } catch (error) {
      this.inspectorBody.append(h("p", { class: "cs-inline-error", role: "alert" }, `Inspector failed to render: ${error.message}`));
    }
  }

  /* ================================================================== */
  /* Code editor                                                        */
  /* ================================================================== */

  renderCodePanel() {
    if (this.editor) {
      try {
        this.editor.destroy();
      } catch {
        /* ignore */
      }
      this.editor = null;
    }
    clear(this.codePanel);
    const activeFile = this.layout.codeFile;
    const fileDef = CODE_FILES.find((file) => file.id === activeFile) || CODE_FILES[0];
    const head = h("div", { class: "ws-code-head" });
    const fileTabs = h("div", { class: "cs-tabs ws-code-tabs", role: "tablist", "aria-label": "Source files" });
    this.codeTabButtons = [];
    for (const file of CODE_FILES) {
      const active = file.id === activeFile;
      const hasDraft = Object.prototype.hasOwnProperty.call(this.invalidDrafts, file.field) && this.invalidDrafts[file.field];
      const button = h(
        "button",
        { type: "button", class: `cs-tab ${active ? "is-active" : ""}`, role: "tab", "aria-selected": String(active), tabindex: active ? "0" : "-1" },
        file.label,
        hasDraft ? h("span", { class: "ws-tab-warning", title: "Draft has errors and is not yet applied to the preview" }, "!") : null,
      );
      button.dataset.file = file.id;
      button.addEventListener("click", () => this.switchCodeFile(file.id));
      button.addEventListener("keydown", (event) => {
        if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
        event.preventDefault();
        const index = CODE_FILES.findIndex((entry) => entry.id === activeFile);
        const next = CODE_FILES[(index + (event.key === "ArrowRight" ? 1 : -1) + CODE_FILES.length) % CODE_FILES.length];
        this.switchCodeFile(next.id);
        this.codeTabButtons.find((entry) => entry.dataset.file === next.id)?.focus();
      });
      this.codeTabButtons.push(button);
      fileTabs.append(button);
    }
    const fontSelect = h(
      "select",
      { class: "cs-select cs-select-sm", "aria-label": "Editor font size" },
      ...[11, 12, 13, 14, 16, 18].map((size) => h("option", { value: String(size) }, `${size}px`)),
    );
    fontSelect.value = String(this.layout.editorFont || 13);
    fontSelect.addEventListener("change", () => {
      this.layout.editorFont = Number(fontSelect.value);
      this.root.style.setProperty("--ws-editor-font", `${this.layout.editorFont}px`);
      this.editor?.setFontSize(this.layout.editorFont);
      this.saveLayout();
    });
    const formatBtn = actionButton({ label: "Format", iconName: "code", onClick: () => this.formatCurrentCode() });
    const findBtn = actionButton({ label: "Find", iconName: "search", onClick: () => this.ensureEditor().then((editor) => editor.find()) });
    const copyBtn = actionButton({
      label: "Copy",
      iconName: "copy",
      onClick: async () => {
        const text = this.currentEditorText();
        const ok = await copyToClipboard(text);
        toast(ok ? `${fileDef.label} copied.` : "Clipboard is not available.", ok ? "info" : "error");
      },
    });
    const runBtn = actionButton({
      label: this.runtime ? "Restart JS runtime" : "Run JS",
      iconName: this.runtime ? "restart" : "play",
      title:
        activeFile === "js" || this.project.component.js.trim()
          ? "Run authored JavaScript in a disposable sandbox"
          : "No JavaScript is authored in this project",
      disabled: !this.project.component.js.trim(),
      onClick: () => this.startRuntime(),
    });
    const stopBtn = actionButton({ label: "Stop", iconName: "stop", disabled: !this.runtime, onClick: () => this.stopRuntime() });
    const hideBtn = iconButton({
      iconName: "close",
      label: "Hide code editor",
      title: "Hide code editor",
      onClick: () => {
        this.layout.showCode = false;
        this.applyLayout();
        requestAnimationFrame(() => this.renderPreview(0));
      },
    });
    this.codeRunBtn = runBtn;
    this.codeStopBtn = stopBtn;

    head.append(fileTabs, h("div", { class: "ws-code-actions" }, fontSelect, formatBtn, findBtn, copyBtn, runBtn, stopBtn, hideBtn));
    const diagnostics = h("div", { class: "ws-diagnostics", role: "status", "aria-live": "polite" });
    this.diagnosticsHost = diagnostics;
    const editorHost = h("div", { class: "ws-editor-host" });
    this.editorHost = editorHost;
    const cursor = h("div", { class: "ws-editor-status" });
    this.cursorHost = cursor;
    this.codePanel.append(head, diagnostics, editorHost, cursor);
    this.updateDiagnostics();
    this.updateRuntimeButtons();
    this.editorLoading = this.loadEditor();
  }

  async ensureEditor() {
    if (this.editor) return this.editor;
    if (!this.editorLoading) this.editorLoading = this.loadEditor();
    return this.editorLoading;
  }

  async loadEditor() {
    if (this.editor || this.destroyed) return this.editor;
    try {
      const { createStudioEditor } = await import("./editor.js");
      if (this.destroyed || !this.editorHost) return null;
      const file = CODE_FILES.find((entry) => entry.id === this.layout.codeFile) || CODE_FILES[0];
      const field = file.field;
      const text = this.editorBuffers[field] ?? this.project.component[field];
      this.editor = createStudioEditor({
        parent: this.editorHost,
        doc: text,
        language: file.language,
        fontSize: this.layout.editorFont || 13,
        readOnly: false,
        onChange: (value) => this.onEditorChange(FIELD_BY_FILE[this.layout.codeFile] || "html", value),
        onCursor: (position) => {
          if (!this.cursorHost) return;
          const currentFile = CODE_FILES.find((entry) => entry.id === this.layout.codeFile);
          this.cursorHost.textContent = `Ln ${position.line}, Col ${position.column}${position.selected ? ` · ${position.selected} selected` : ""} · ${currentFile?.label || "Code"}`;
        },
        onSave: () => this.saveNow({ manual: true }),
      });
      if (this.editorViews[field]) this.editor.setViewState(this.editorViews[field]);
      return this.editor;
    } catch (error) {
      if (this.editorHost)
        this.editorHost.append(
          h(
            "p",
            { class: "cs-inline-error", role: "alert" },
            `The code editor could not load: ${error.message}. HTML and CSS can still be edited through visual controls.`,
          ),
        );
      return null;
    }
  }

  currentEditorText() {
    const field = FIELD_BY_FILE[this.layout.codeFile] || "html";
    return this.editor && this.layout.codeFile === (FILE_BY_FIELD[field] || "html")
      ? this.editor.getValue()
      : (this.editorBuffers[field] ?? this.project.component[field]);
  }

  async switchCodeFile(fileId, { preserveView = true } = {}) {
    if (!FIELD_BY_FILE[fileId]) return;
    if (this.editor) {
      const oldField = FIELD_BY_FILE[this.layout.codeFile];
      this.editorViews[oldField] = this.editor.getViewState();
      this.editorBuffers[oldField] = this.editor.getValue();
    }
    this.layout.codeFile = fileId;
    this.saveLayout();
    this.renderCodePanel();
    const editor = await this.ensureEditor();
    if (!editor || !this.editorHost?.isConnected) return;
    const file = CODE_FILES.find((entry) => entry.id === fileId);
    const field = file.field;
    const text = this.editorBuffers[field] ?? this.project.component[field];
    editor.setLanguage(file.language);
    editor.setValue(text);
    if (preserveView && this.editorViews[field]) editor.setViewState(this.editorViews[field]);
  }

  onEditorChange(field, text) {
    this.editorBuffers[field] = text;
    this.validateAndCommitEditor(field, text);
  }

  validateAndCommitEditor(field, text) {
    const fileId = FILE_BY_FIELD[field];
    const file = CODE_FILES.find((entry) => entry.id === fileId);
    let errors = [];
    if (field === "css" || field === "overridesCss") {
      const result = validateCssText(text);
      errors = result.errors ?? [];
      const fatal = errors.some((error) => error.severity !== "warning");
      if (fatal) {
        this.invalidDrafts[field] = true;
        this.invalidDraftErrors[field] = errors;
        this.setSaveStatus("unsaved", "Unsaved draft (errors)");
        this.writeSafetyCopy();
        this.updateDiagnostics();
        this.updateCodeTabMarkers();
        return;
      }
    }
    // Valid code (or browser-tolerant HTML/JS): commit to the project and preview.
    delete this.invalidDrafts[field];
    delete this.invalidDraftErrors[field];
    if (this.project.component[field] === text) {
      this.updateDiagnostics(errors);
      this.updateCodeTabMarkers();
      return;
    }
    const before = this.snapshot();
    this.project.component[field] = text;
    this.recordHistory(before, `Edit ${file?.label || field}`, `code:${field}`);
    if (field === "html") {
      this.parsed = parseComponentHtml(text);
      this.verifySelection();
      this.verifySelectedStateAvailability();
      this.renderDomPanel();
    }
    this.commitProjectChange([field], {
      rebuildTree: false,
      inspector: field === "overridesCss" || field === "css" || field === "html",
      editorFields: null,
      immediatePreview: false,
    });
    if (field === "overridesCss") this.motionDraft = null;
    this.updateDiagnostics(errors);
    this.updateCodeTabMarkers();
  }

  syncEditorFromProject(fields) {
    for (const field of fields) {
      const fileId = FILE_BY_FIELD[field];
      if (!fileId) continue;
      if (!this.invalidDrafts[field]) {
        const value = this.project.component[field];
        this.editorBuffers[field] = value;
        if (this.editor && this.layout.codeFile === fileId && this.editor.getValue() !== value) {
          this.editor.setValue(value, { preserveCursor: true });
        }
      }
    }
    this.updateCodeTabMarkers();
    this.updateDiagnostics();
    if (this.codeRunBtn) this.codeRunBtn.disabled = !this.project.component.js.trim();
  }

  updateCodeTabMarkers() {
    if (!this.codeTabButtons) return;
    for (const button of this.codeTabButtons) {
      const file = CODE_FILES.find((entry) => entry.id === button.dataset.file);
      const bad = file && this.invalidDrafts[file.field];
      const label = file?.label || "";
      clear(button);
      button.append(label);
      if (bad) button.append(h("span", { class: "ws-tab-warning", title: "Draft has errors and is not yet applied to the preview" }, "!"));
      button.classList.toggle("is-active", button.dataset.file === this.layout.codeFile);
      button.setAttribute("aria-selected", String(button.dataset.file === this.layout.codeFile));
      button.tabIndex = button.dataset.file === this.layout.codeFile ? 0 : -1;
    }
  }

  updateDiagnostics(errors = null) {
    const host = this.diagnosticsHost;
    if (!host) return;
    const field = FIELD_BY_FILE[this.layout.codeFile] || "html";
    let list = errors;
    let draft = false;
    if (list === null) {
      if (this.invalidDrafts[field]) {
        list = this.invalidDraftErrors[field] || [];
        draft = true;
      } else {
        // Show warnings for CSS files even when they are valid drafts.
        if (field === "css" || field === "overridesCss")
          list = (validateCssText(this.editorBuffers[field] ?? "").errors ?? []).filter((error) => error.severity === "warning");
        else list = [];
      }
    } else {
      draft = Boolean(this.invalidDrafts[field]);
      list = list.filter((error) => error.severity === "warning" || draft);
    }
    clear(host);
    if (!list || list.length === 0) {
      host.hidden = true;
      return;
    }
    host.hidden = false;
    const fatal = list.filter((error) => error.severity !== "warning");
    host.className = `ws-diagnostics ${fatal.length ? "is-error" : "is-warning"}`;
    const title = fatal.length
      ? `Draft has ${fatal.length} error${fatal.length === 1 ? "" : "s"} — preview keeps the last valid code.`
      : `${list.length} warning${list.length === 1 ? "" : "s"}`;
    host.append(h("span", { class: "ws-diag-title" }, title));
    const ul = h("ul", null);
    for (const error of list.slice(0, 6)) {
      const where = error.line ? `Line ${error.line}${error.column ? `, Col ${error.column}` : ""}: ` : "";
      ul.append(h("li", null, `${where}${error.message}`));
    }
    host.append(ul);
  }

  formatCurrentCode() {
    const field = FIELD_BY_FILE[this.layout.codeFile] || "html";
    const text = this.currentEditorText();
    const { formatCode } = {
      formatCode: (value, language) => {
        let out = String(value)
          .replace(/\r\n?/g, "\n")
          .replace(/[ \t]+$/gm, "")
          .replace(/\t/g, "  ");
        out = out.replace(/\n{3,}/g, "\n\n");
        return `${out.replace(/\s+$/, "")}\n`;
      },
    };
    const language = CODE_FILES.find((file) => file.id === this.layout.codeFile)?.language || "html";
    const formatted = formatCode(text, language);
    if (formatted === text) {
      toast("Code is already formatted.");
      return;
    }
    if (this.editor) {
      const view = this.editor.getViewState();
      this.editor.setValue(formatted, { preserveCursor: true });
      this.editor.setViewState(view);
    }
    this.editorBuffers[field] = formatted;
    this.validateAndCommitEditor(field, formatted);
    toast("Formatted trailing whitespace, tabs, and blank lines without rewriting code structure.");
  }

  /* ================================================================== */
  /* Canvas toolbar and previews                                        */
  /* ================================================================== */

  renderCanvasToolbar() {
    clear(this.canvasToolbar);
    if (this.compareMode) {
      const layoutGroup = h("div", { class: "cs-segmented cs-segmented-sm", role: "radiogroup", "aria-label": "Comparison layout" });
      for (const [id, label] of [
        ["reveal", "Reveal slider"],
        ["split", "Side by side"],
      ]) {
        const button = h(
          "button",
          {
            type: "button",
            class: `cs-segment cs-segment-sm ${this.compareLayout === id ? "is-active" : ""}`,
            role: "radio",
            "aria-checked": String(this.compareLayout === id),
          },
          label,
        );
        button.addEventListener("click", () => {
          this.compareLayout = id;
          this.renderCanvasToolbar();
          this.renderPreview(0);
        });
        layoutGroup.append(button);
      }
      const reveal = h("input", {
        type: "range",
        class: "cs-reveal-range",
        min: "0",
        max: "100",
        step: "1",
        value: String(this.compareReveal),
        "aria-label": "Reveal original portion percentage",
      });
      reveal.addEventListener("input", () => {
        this.compareReveal = Number(reveal.value);
        const edited = this.stageHost.querySelector(".ws-compare-edited");
        if (edited) edited.style.clipPath = `inset(0 0 0 ${this.compareReveal}%)`;
        if (revealLabel) revealLabel.textContent = `${this.compareReveal}% original on the left`;
      });
      const revealLabel = h("output", { class: "cs-reveal-label" }, `${this.compareReveal}% original on the left`);
      this.canvasToolbar.append(
        ...[
          h("span", { class: "cs-badge cs-badge-accent" }, "Comparing original baseline with draft"),
          layoutGroup,
          this.compareLayout === "reveal" ? reveal : null,
          this.compareLayout === "reveal" ? revealLabel : null,
          actionButton({
            label: "Exit compare",
            iconName: "close",
            onClick: () => {
              this.compareMode = false;
              this.renderToolbar();
              this.renderCanvasToolbar();
              this.renderPreview(0);
            },
          }),
        ].filter(Boolean),
      );
    } else {
      const runtimeOn = Boolean(this.runtime);
      this.canvasToolbar.append(
        ...[
          h("span", { class: "cs-badge" }, `Viewport ${this.viewport.width} × ${this.viewport.height}px`),
          h(
            "span",
            { class: "cs-field-hint ws-canvas-hint" },
            this.zoomMode === "fit"
              ? "Zoom fits the panel after layout; media queries use the real width."
              : "Zoom is visual only; media queries use the real layout width.",
          ),
          runtimeOn
            ? h("span", { class: "cs-badge cs-badge-warning" }, "JS runtime running")
            : h("span", { class: "cs-badge cs-badge-success" }, "Inert preview"),
          runtimeOn ? actionButton({ label: "Stop", iconName: "stop", onClick: () => this.stopRuntime() }) : null,
          runtimeOn ? actionButton({ label: "Restart", iconName: "restart", onClick: () => this.startRuntime() }) : null,
          this.project.component.js.trim() && !runtimeOn
            ? actionButton({
                label: "Run JS",
                iconName: "play",
                title: "Execute authored JavaScript once in a disposable sandbox",
                onClick: () => this.startRuntime(),
              })
            : null,
          actionButton({
            label: "Compare",
            iconName: "compare",
            onClick: () => {
              this.compareMode = true;
              this.renderToolbar();
              this.renderCanvasToolbar();
              this.renderPreview(0);
            },
          }),
        ].filter(Boolean),
      );
    }
  }

  schedulePreview(delay = 180) {
    if (this.destroyed) return;
    if (this.previewTimer) clearTimeout(this.previewTimer);
    if (this.runtime) {
      this.updateRuntimeNotice();
      return;
    }
    this.previewTimer = setTimeout(() => {
      this.previewTimer = null;
      this.renderPreview(0);
    }, delay);
  }

  computeZoom() {
    if (this.zoomMode !== "fit") return Number(this.zoomMode) || 1;
    const available = Math.max(180, (this.stageHost?.clientWidth || this.stageWidth || 1000) - 32);
    const columns = this.compareMode && this.compareLayout === "split" ? 2 : 1;
    const target = columns === 2 ? (available - 12) / 2 : available;
    return Math.min(1, Math.max(0.1, target / Math.max(160, this.viewport.width)));
  }

  previewOptions(extra = {}) {
    const original = Boolean(this.playbackState.original && !this.compareMode);
    return {
      theme: this.previewTheme,
      containerWidth: this.containerWidth,
      selectedPath: this.compareMode || this.runtime || original ? null : this.selectionPath,
      state: !this.compareMode && !original ? this.editState : null,
      includeOverrides: !original,
      ...extra,
    };
  }

  playbackCss() {
    const playback = this.playbackState;
    if (playback.original) return "";
    const selector = this.selector();
    let css = "";
    const model = this.motionModel();
    const animations = model.animations ?? [];
    const transitions = model.transitions ?? [];
    const total = this.playbackTotalMs();
    if (playback.mode === "paused" && (animations.length || transitions.length)) {
      css += `\n${selector}{animation-play-state:paused !important;}`;
    } else if (playback.mode === "slow") {
      const scaleTime = (token, factor) => {
        const match = String(token || "")
          .trim()
          .match(/^([+-]?(?:\d+\.?\d*|\.\d+))(ms|s)$/i);
        if (!match) return token;
        const ms = Number(match[1]) * (match[2].toLowerCase() === "s" ? 1000 : 1) * factor;
        return `${Math.round(ms)}ms`;
      };
      if (animations.length) {
        const durations = animations.map((entry) => scaleTime(entry.duration, 4)).join(", ");
        const delays = animations.map((entry) => scaleTime(entry.delay, 4)).join(", ");
        css += `\n${selector}{animation-duration:${durations} !important;animation-delay:${delays} !important;}`;
      }
      if (transitions.length) {
        const durations = transitions.map((entry) => scaleTime(entry.duration, 4)).join(", ");
        const delays = transitions.map((entry) => scaleTime(entry.delay, 4)).join(", ");
        css += `\n${selector}{transition-duration:${durations} !important;transition-delay:${delays} !important;}`;
      }
    } else if (playback.mode === "scrub" && animations.length) {
      const offset = Math.max(0, Math.min(total, Number(playback.scrubMs) || 0));
      css += `\n${selector}{animation-play-state:paused !important;animation-delay:-${Math.round(offset)}ms !important;}`;
    }
    return css;
  }

  async renderPreview(delay = 0) {
    if (this.destroyed) return;
    if (this.previewBusy) {
      this.previewPending = true;
      return;
    }
    this.previewBusy = true;
    const seq = ++this.previewSeq;
    try {
      if (this.runtime) {
        this.previewBusy = false;
        return;
      }
      const extraCss = this.playbackCss();
      const options = this.previewOptions({ extraCss });
      const zoom = this.computeZoom();
      this.actualZoom = zoom;
      const frames = [];
      if (this.compareMode) {
        const originalDoc = await buildPreviewDocument(this.project, {
          includeOverrides: false,
          state: null,
          selectedPath: null,
          theme: this.previewTheme,
          containerWidth: this.containerWidth,
          extraCss: this.playbackCss(),
        });
        const editedDoc = await buildPreviewDocument(this.project, options);
        this.previewDocs = { edited: editedDoc, original: originalDoc };
        if (seq !== this.previewSeq) return;
        frames.push(this.buildCompareFrames(originalDoc, editedDoc, zoom));
      } else {
        const doc = await buildPreviewDocument(this.project, options);
        this.previewDocs = { edited: doc, original: null };
        if (seq !== this.previewSeq) return;
        frames.push(this.buildSingleFrame(doc, zoom));
      }
      clear(this.stageHost);
      this.stageHost.append(...frames);
      this.updateCanvasStatus(zoom);
    } catch (error) {
      if (seq !== this.previewSeq) return;
      clear(this.stageHost);
      this.stageHost.append(
        h(
          "div",
          { class: "ws-canvas-error" },
          h("h3", null, "Preview unavailable"),
          h("p", null, error?.message || "The component preview could not be rendered."),
          actionButton({ label: "Retry preview", iconName: "restart", onClick: () => this.renderPreview(0) }),
        ),
      );
    } finally {
      this.previewBusy = false;
      if (this.previewPending) {
        this.previewPending = false;
        this.renderPreview(0);
      }
    }
  }

  buildSingleFrame(doc, zoom) {
    const scaledWidth = Math.max(1, Math.round(this.viewport.width * zoom));
    const scaledHeight = Math.max(1, Math.round(this.viewport.height * zoom));
    const iframe = createPreviewFrame(doc.srcdoc, { title: "Isolated component preview", className: "cs-preview-frame ws-iframe" });
    iframe.style.width = `${this.viewport.width}px`;
    iframe.style.height = `${this.viewport.height}px`;
    const shell = h(
      "div",
      { class: "ws-frame-scroll" },
      h(
        "div",
        { class: "ws-frame-scaled", style: { width: `${scaledWidth}px`, height: `${scaledHeight}px` } },
        h(
          "div",
          { class: "ws-frame-inner", style: { width: `${this.viewport.width}px`, height: `${this.viewport.height}px`, transform: `scale(${zoom})` } },
          iframe,
        ),
      ),
    );
    shell.append(
      h(
        "p",
        { class: "ws-frame-caption" },
        `Edited draft · layout ${this.viewport.width}px · zoom ${Math.round(zoom * 100)}%${this.editState !== "default" ? ` · simulated :${this.editState}` : ""}${this.editBreakpointId ? " · breakpoint context selected" : ""}`,
      ),
    );
    return shell;
  }

  buildCompareFrames(originalDoc, editedDoc, zoom) {
    const width = this.viewport.width;
    const height = this.viewport.height;
    const scaledWidth = Math.max(1, Math.round(width * zoom));
    const scaledHeight = Math.max(1, Math.round(height * zoom));
    const make = (doc, title, className) => {
      const iframe = createPreviewFrame(doc.srcdoc, { title, className: `cs-preview-frame ws-iframe ${className}` });
      iframe.style.width = `${width}px`;
      iframe.style.height = `${height}px`;
      return iframe;
    };
    if (this.compareLayout === "split") {
      const original = make(originalDoc, "Original baseline preview", "ws-compare-original");
      const edited = make(editedDoc, "Edited draft preview", "ws-compare-edited");
      return h(
        "div",
        { class: "ws-compare-split" },
        h(
          "div",
          { class: "ws-compare-pane" },
          h("h3", { class: "ws-compare-title" }, "Original baseline"),
          h(
            "div",
            { class: "ws-frame-scaled", style: { width: `${scaledWidth}px`, height: `${scaledHeight}px` } },
            h("div", { class: "ws-frame-inner", style: { width: `${width}px`, height: `${height}px`, transform: `scale(${zoom})` } }, original),
          ),
        ),
        h(
          "div",
          { class: "ws-compare-pane" },
          h("h3", { class: "ws-compare-title" }, "Current draft"),
          h(
            "div",
            { class: "ws-frame-scaled", style: { width: `${scaledWidth}px`, height: `${scaledHeight}px` } },
            h("div", { class: "ws-frame-inner", style: { width: `${width}px`, height: `${height}px`, transform: `scale(${zoom})` } }, edited),
          ),
        ),
        h(
          "p",
          { class: "ws-frame-caption" },
          `Side-by-side · layout ${width}px · zoom ${Math.round(zoom * 100)}% · comparison does not change the draft or undo history`,
        ),
      );
    }
    const original = make(originalDoc, "Original baseline preview", "ws-compare-original");
    const edited = make(editedDoc, "Edited draft preview", "ws-compare-edited");
    const stack = h(
      "div",
      { class: "ws-compare-stack", style: { width: `${scaledWidth}px`, height: `${scaledHeight}px` } },
      h(
        "div",
        { class: "ws-compare-layer ws-compare-layer-original", style: { width: `${width}px`, height: `${height}px`, transform: `scale(${zoom})` } },
        original,
      ),
      h(
        "div",
        {
          class: "ws-compare-layer ws-compare-layer-edited",
          style: { width: `${width}px`, height: `${height}px`, transform: `scale(${zoom})`, clipPath: `inset(0 0 0 ${this.compareReveal}%)` },
        },
        edited,
      ),
    );
    return h(
      "div",
      { class: "ws-frame-scroll" },
      stack,
      h(
        "p",
        { class: "ws-frame-caption" },
        `Reveal · original on the left, edited draft on the right · layout ${width}px · zoom ${Math.round(zoom * 100)}% · drag the slider or use arrow keys`,
      ),
    );
  }

  updateCanvasStatus(zoom = this.actualZoom) {
    if (!this.canvasStatus) return;
    const pct = Math.round((zoom || 1) * 100);
    const activeMedia = (this.project.breakpoints ?? []).filter((bp) => this.viewport.width <= bp.width).map((bp) => `${bp.name} ≤${bp.width}px`);
    const parts = [
      `Layout width ${this.viewport.width}px (height ${this.viewport.height}px)`,
      `Zoom ${pct}% visual only`,
      this.containerWidth ? `Container ${this.containerWidth}px` : "Container auto",
      activeMedia.length ? `Media may match: ${activeMedia.join(", ")}` : "No saved max-width breakpoint matches this width",
      this.editState !== "default" ? `Simulated state :${this.editState}` : "State: default",
      this.editBreakpointId
        ? `Editing rules at or below ${this.project.breakpoints.find((bp) => bp.id === this.editBreakpointId)?.width}px`
        : "Editing base rules",
    ];
    this.canvasStatus.textContent = parts.join(" · ");
    this.actualZoom = zoom || 1;
  }

  applyViewport({ width, height, breakpointId, name }) {
    this.viewport = {
      width: Math.max(160, Math.min(4000, Math.round(width))),
      height: Math.max(160, Math.min(4000, Math.round(height))),
      breakpointId: breakpointId ?? null,
      name: name || "Custom",
    };
    if (this.widthInput) this.widthInput.value = String(this.viewport.width);
    if (this.heightInput) this.heightInput.value = String(this.viewport.height);
    if (this.bpButtonsHost) {
      for (const chip of this.bpButtonsHost.querySelectorAll(".cs-device-chip")) {
        const bp = this.project.breakpoints?.find(
          (entry) => chip.textContent.includes(entry.name) && entry.width === Number((chip.textContent.match(/(\d+)\s*$/) || [])[1]),
        );
        const active = Boolean(breakpointId && bp && bp.id === breakpointId && bp.width === this.viewport.width);
        chip.classList.toggle("is-active", active);
        chip.setAttribute("aria-pressed", String(active));
      }
    }
    this.renderPreview(0);
  }

  openBreakpointsDialog() {
    const draft = structuredCloneSafe(this.project.breakpoints ?? []);
    const list = h("div", { class: "cs-breakpoint-list" });
    const renderRows = () => {
      clear(list);
      draft.forEach((bp, index) => {
        const nameInput = h("input", { type: "text", class: "cs-input cs-input-sm", value: bp.name, "aria-label": `Breakpoint ${index + 1} name` });
        const widthInput = h("input", {
          type: "number",
          class: "cs-input cs-input-sm",
          value: String(bp.width),
          min: "200",
          max: "4000",
          "aria-label": `Breakpoint ${index + 1} width`,
        });
        const heightInput = h("input", {
          type: "number",
          class: "cs-input cs-input-sm",
          value: String(bp.height),
          min: "200",
          max: "4000",
          "aria-label": `Breakpoint ${index + 1} height`,
        });
        nameInput.addEventListener("input", () => {
          bp.name = nameInput.value;
        });
        widthInput.addEventListener("input", () => {
          bp.width = Math.max(200, Math.min(4000, Math.round(Number(widthInput.value) || bp.width)));
        });
        heightInput.addEventListener("input", () => {
          bp.height = Math.max(200, Math.min(4000, Math.round(Number(heightInput.value) || bp.height)));
        });
        list.append(
          h(
            "div",
            { class: "cs-breakpoint-row" },
            nameInput,
            widthInput,
            heightInput,
            iconButton({
              iconName: "trash",
              label: `Remove breakpoint ${bp.name}`,
              onClick: () => {
                draft.splice(index, 1);
                renderRows();
              },
            }),
          ),
        );
      });
      if (!draft.length) list.append(h("p", { class: "cs-field-hint" }, "No breakpoints yet. Add phone, tablet, and desktop widths."));
    };
    renderRows();
    const addBtn = actionButton({
      label: "Add breakpoint",
      iconName: "plus",
      onClick: () => {
        draft.push({ id: `bp-${newProjectId()}`, name: `Custom ${draft.length + 1}`, width: 1024, height: 768 });
        renderRows();
      },
    });
    let modal = null;
    const content = h(
      "div",
      { class: "cs-form-stack" },
      h(
        "p",
        { class: "cs-field-hint" },
        "Breakpoints are saved with the project and used for device presets, canvas sizes, and breakpoint-scoped rule editing (max-width). The last saved breakpoint is the initial canvas width.",
      ),
      list,
      h(
        "div",
        { class: "cs-inline-actions" },
        addBtn,
        actionButton({
          label: "Restore defaults",
          iconName: "reset",
          onClick: () => {
            draft.splice(0, draft.length, ...structuredCloneSafe(DEFAULT_BREAKPOINTS));
            renderRows();
          },
        }),
      ),
    );
    modal = openDialog({
      title: "Responsive breakpoints",
      size: "md",
      content,
      footer: h(
        "div",
        { class: "cs-inline-actions" },
        actionButton({ label: "Cancel", variant: "ghost", onClick: () => modal.close(false) }),
        actionButton({
          label: "Save breakpoints",
          variant: "primary",
          iconName: "check",
          onClick: () => {
            const clean = draft
              .filter((bp) => bp.name.trim() && bp.width >= 200)
              .map((bp) => ({
                id: bp.id || `bp-${newProjectId()}`,
                name: bp.name.trim().slice(0, 40),
                width: Math.round(bp.width),
                height: Math.round(bp.height),
              }));
            if (!clean.length) {
              toast("Keep at least one valid breakpoint.", "warn");
              return;
            }
            const before = this.snapshot();
            this.project.breakpoints = clean;
            this.recordHistory(before, "Edit breakpoints", null);
            this.commitProjectChange(["breakpoints"], { inspector: false });
            modal.close(true);
            this.renderToolbar();
            this.renderInspectorBody();
            toast("Breakpoints saved.");
          },
        }),
      ),
    });
  }

  /* ================================================================== */
  /* Runtime sandbox                                                    */
  /* ================================================================== */

  updateRuntimeButtons() {
    const running = Boolean(this.runtime);
    if (this.runtimeStopBtn) {
      this.runtimeStopBtn.hidden = !running;
      this.runtimeStopBtn.disabled = !running;
    }
    if (this.codeStopBtn) this.codeStopBtn.disabled = !running;
    if (this.codeRunBtn) {
      clear(this.codeRunBtn);
      this.codeRunBtn.append(h("span", { html: icon(running ? "restart" : "play", 15) }), h("span", null, running ? "Restart JS runtime" : "Run JS"));
      this.codeRunBtn.disabled = !this.project.component.js.trim();
      this.codeRunBtn.title = running ? "Restart the disposable runtime with the current draft" : "Execute authored JavaScript once in a disposable sandbox";
    }
    if (this.runtimeDirty) this.updateRuntimeNotice();
  }

  updateRuntimeNotice() {
    if (!this.runtime) return;
    this.runtime.dirty = true;
    if (this.runtimeNotice)
      this.runtimeNotice.textContent =
        "Draft changed since this run. Press Restart JS runtime to execute the new code; the current runtime keeps its old code.";
    if (this.codeRunBtn) this.codeRunBtn.title = "Draft changed — press to restart the runtime with the new code";
  }

  async startRuntime() {
    if (!this.project.component.js.trim()) {
      toast("No JavaScript is authored in this project. Add code in the JS tab first.", "warn");
      return;
    }
    await this.stopRuntime({ silent: true });
    await this.ensureEditor();
    if (this.editor) {
      const field = FIELD_BY_FILE[this.layout.codeFile];
      this.editorBuffers[field] = this.editor.getValue();
    }
    if (this.invalidDrafts.js) {
      toast("Fix JavaScript? The browser will report syntax errors in the runtime console. Running your reviewed draft.", "info");
    }
    const nonce = Math.random().toString(36).slice(2) + Date.now().toString(36);
    try {
      const runtimeDoc = await buildRuntimeDocument(this.project, {
        nonce,
        state: this.editState,
        theme: this.previewTheme,
        containerWidth: this.containerWidth,
        extraCss: this.playbackCss(),
      });
      const iframe = createPreviewFrame(runtimeDoc.srcdoc, {
        title: "Disposable JavaScript runtime preview",
        allowScripts: true,
        className: "cs-preview-frame ws-iframe ws-runtime-iframe",
      });
      const zoom = this.computeZoom();
      iframe.style.width = `${this.viewport.width}px`;
      iframe.style.height = `${this.viewport.height}px`;
      this.runtime = { iframe, nonce, lines: [], dirty: false, seq: ++this.runtimeSeq };
      const consoleHost = h("div", { class: "ws-runtime-console", role: "log", "aria-label": "Runtime console output" });
      const consoleList = h("div", { class: "ws-runtime-lines" });
      consoleHost.append(
        h(
          "div",
          { class: "ws-runtime-console-head" },
          h("strong", null, "Runtime console"),
          h("span", { class: "cs-badge cs-badge-warning" }, "Untrusted output"),
          h("span", { class: "cs-field-hint" }, "Sandboxed opaque origin · network, forms, popups, downloads blocked"),
        ),
      );
      consoleHost.append(consoleList);
      this.runtimeConsoleList = consoleList;
      this.runtimeNotice = h(
        "p",
        { class: "cs-field-warning", style: { margin: "4px 0 0" } },
        "Runtime is running in a disposable sandbox. Change the draft and press Restart to run new code.",
      );
      const scaledWidth = Math.max(1, Math.round(this.viewport.width * zoom));
      const scaledHeight = Math.max(1, Math.round(this.viewport.height * zoom));
      const shell = h(
        "div",
        { class: "ws-runtime-shell" },
        h(
          "div",
          { class: "ws-frame-scaled", style: { width: `${scaledWidth}px`, height: `${scaledHeight}px` } },
          h(
            "div",
            { class: "ws-frame-inner", style: { width: `${this.viewport.width}px`, height: `${this.viewport.height}px`, transform: `scale(${zoom})` } },
            iframe,
          ),
        ),
        this.runtimeNotice,
        consoleHost,
      );
      clear(this.stageHost);
      this.stageHost.append(shell);
      clear(this.runtimeConsoleList);
      const line = (level, text) => {
        if (!this.runtime) return;
        this.runtime.lines.push({ level, text: String(text).slice(0, 2000) });
        if (this.runtime.lines.length > 200) this.runtime.lines.shift();
        const row = h(
          "div",
          { class: `ws-runtime-line ws-runtime-${level}` },
          h("span", { class: "ws-runtime-level" }, level),
          h("span", null, String(text).slice(0, 2000)),
        );
        this.runtimeConsoleList.append(row);
        this.runtimeConsoleList.scrollTop = this.runtimeConsoleList.scrollHeight;
      };
      this.runtimeLine = line;
      this.runtimeMessageHandler = (event) => {
        if (!this.runtime) return;
        if (!isRuntimeMessage(event, this.runtime.iframe, this.runtime.nonce)) return;
        const level = ["log", "info", "warn", "error"].includes(event.data.level) ? event.data.level : "log";
        line(level, event.data.text);
      };
      window.addEventListener("message", this.runtimeMessageHandler);
      this.unsubscribers.push(() => window.removeEventListener("message", this.runtimeMessageHandler));
      this.renderCanvasToolbar();
      this.updateRuntimeButtons();
      this.updateCanvasStatus(zoom);
    } catch (error) {
      this.setBanner("runtime", { type: "error", message: `The runtime preview could not start: ${error.message}`, persistent: false });
    }
  }

  async stopRuntime({ silent = false } = {}) {
    if (!this.runtime) return;
    this.runtime = null;
    if (this.runtimeMessageHandler) window.removeEventListener("message", this.runtimeMessageHandler);
    this.runtimeMessageHandler = null;
    this.runtimeConsoleList = null;
    this.runtimeNotice = null;
    this.renderCanvasToolbar();
    this.updateRuntimeButtons();
    if (!silent) {
      await this.renderPreview(0);
      toast("Runtime stopped and removed. The inert preview is shown again.");
    }
  }

  /* ================================================================== */
  /* Motion helpers                                                     */
  /* ================================================================== */

  motionModel() {
    const declared = {};
    const camel = (prop) => prop.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
    const longhands = [
      "transition-property",
      "transition-duration",
      "transition-timing-function",
      "transition-delay",
      "animation-name",
      "animation-duration",
      "animation-timing-function",
      "animation-delay",
      "animation-iteration-count",
      "animation-direction",
      "animation-fill-mode",
      "animation-play-state",
    ];
    const element = this.selectedElement();
    const rootClasses = (this.parsed.root?.getAttribute("class") || "").split(/\s+/).filter(Boolean);
    const elementClasses = (element?.getAttribute("class") || "").split(/\s+/).filter(Boolean);
    const relevantClasses = new Set([...rootClasses, ...elementClasses]);
    const parsed = parseCss(this.project.component.css || "");
    const shorthands = {};
    if (parsed.ok) {
      parsed.root.walkRules((rule) => {
        if (rule.parent?.type === "atrule" && /keyframes$/i.test(rule.parent.name)) return;
        const selector = rule.selector || "";
        const mentionsComponent = Array.from(relevantClasses).some((name) => selector.includes(`.${name}`));
        const mentionsRoot = Array.from(rootClasses).some((name) => selector.includes(`.${name}`));
        if (!mentionsComponent && !(this.isRootSelection() && mentionsRoot)) return;
        // Do not absorb state-specific rules into the base timing model.
        if (/:(hover|focus|active|disabled|checked|focus-visible|focus-within)/.test(selector)) return;
        rule.walkDecls((decl) => {
          if (longhands.includes(decl.prop)) declared[camel(decl.prop)] = decl.value;
          else if (decl.prop === "transition" || decl.prop === "animation") shorthands[decl.prop] = decl.value;
        });
      });
    }
    // Expand base shorthands only where a longhand was not authored after/beside them.
    if (shorthands.transition) {
      for (const [key, value] of Object.entries(expandTransitionShorthand(shorthands.transition))) if (declared[key] === undefined) declared[key] = value;
    }
    if (shorthands.animation) {
      for (const [key, value] of Object.entries(expandAnimationShorthand(shorthands.animation))) if (declared[key] === undefined) declared[key] = value;
    }
    // Current context overrides win over base rules.
    for (const prop of longhands) {
      const entry = this.currentOverrideEntry(prop);
      if (entry) declared[camel(prop)] = entry.value;
    }
    const transitionOverride = this.currentOverrideEntry("transition");
    if (transitionOverride) {
      const expanded = expandTransitionShorthand(transitionOverride.value);
      for (const [key, value] of Object.entries(expanded))
        if (!this.currentOverrideEntry(longhands.find((prop) => camel(prop) === key) || "")) declared[key] = value;
    }
    const animationOverride = this.currentOverrideEntry("animation");
    if (animationOverride) {
      const expanded = expandAnimationShorthand(animationOverride.value);
      for (const [key, value] of Object.entries(expanded))
        if (!this.currentOverrideEntry(longhands.find((prop) => camel(prop) === key) || "")) declared[key] = value;
    }
    const transitions = buildTransitionModel({}, declared).map((entry) => ({
      property: entry.property,
      duration: entry.duration,
      easing: entry.easing,
      delay: entry.delay,
    }));
    const animations = buildAnimationModel({}, declared).map((entry) => ({
      name: entry.name,
      duration: entry.duration,
      easing: entry.easing,
      delay: entry.delay,
      iterations: entry.iterations,
      direction: entry.direction,
      fill: entry.fill,
      play: entry.play,
    }));
    return { transitions, animations };
  }

  resetMotionDraft() {
    this.motionDraft = structuredCloneSafe(this.motionModel());
    return this.motionDraft;
  }

  applyMotionEasing(target, cssValue) {
    const property = target === "transition" ? "transition-timing-function" : "animation-timing-function";
    this.applyVisualOverride(property, cssValue, { coalesceKey: `easing:${target}:${this.selector()}` });
  }

  playbackTotalMs() {
    const model = this.motionModel();
    const ms = (token) => {
      const match = String(token || "")
        .trim()
        .match(/^([+-]?(?:\d+\.?\d*|\.\d+))(ms|s)$/i);
      if (!match) return 0;
      return Number(match[1]) * (match[2].toLowerCase() === "s" ? 1000 : 1);
    };
    let total = 0;
    for (const entry of model.animations ?? []) {
      const duration = ms(entry.duration);
      const delay = Math.max(0, ms(entry.delay));
      const iterations = entry.iterations === "infinite" ? 1 : Math.max(1, Number(entry.iterations) || 1);
      total = Math.max(total, delay + duration * Math.min(iterations, 20));
    }
    for (const entry of model.transitions ?? []) total = Math.max(total, Math.max(0, ms(entry.delay)) + ms(entry.duration));
    return Math.min(60000, Math.round(total));
  }

  async setPlayback(next, options = {}) {
    this.playbackState = { ...this.playbackState, ...next };
    if (this.runtime) await this.stopRuntime({ silent: true });
    clear(this.stageHost);
    await this.renderPreview(0);
    void options;
  }

  restartPreview() {
    if (this.runtime) {
      this.startRuntime();
      return;
    }
    this.renderPreview(0);
  }

  /* ================================================================== */
  /* Variables                                                          */
  /* ================================================================== */

  addVariable({ name, value, darkValue = "", group = "color", scope = "component" }) {
    const normalized = normalizeVariableName(name);
    if (!normalized.ok) return { ok: false, error: normalized.error };
    if ((this.project.variables ?? []).some((entry) => entry.name === normalized.name))
      return { ok: false, error: `${normalized.name} already exists in this project.` };
    const check = validateValue(normalized.name, value);
    if (!check.ok) return { ok: false, error: check.error };
    if (darkValue) {
      const darkCheck = validateValue(normalized.name, darkValue);
      if (!darkCheck.ok) return { ok: false, error: `Dark value: ${darkCheck.error}` };
    }
    const before = this.snapshot();
    this.project.variables ??= [];
    this.project.variables.push({ id: `var-${crypto.randomUUID()}`, name: normalized.name, group, scope, value: value.trim(), darkValue: darkValue.trim() });
    this.recordHistory(before, `Add variable ${normalized.name}`, null);
    this.commitProjectChange(["variables"], { inspector: true });
    this.queueVariableLive(normalized.name, value.trim(), scope);
    return { ok: true };
  }

  updateVariable(id, patch) {
    const variable = this.project.variables?.find((entry) => entry.id === id);
    if (!variable) return { ok: false, error: "The variable no longer exists." };
    if (patch.name !== undefined && patch.name !== variable.name) {
      return this.renameVariable(id, patch.name);
    }
    if (patch.value !== undefined) {
      const check = validateValue(variable.name, patch.value);
      if (!check.ok) return { ok: false, error: check.error };
    }
    if (patch.darkValue) {
      const check = validateValue(variable.name, patch.darkValue);
      if (!check.ok) return { ok: false, error: `Dark value: ${check.error}` };
    }
    const before = this.snapshot();
    Object.assign(variable, patch);
    this.recordHistory(before, `Update variable ${variable.name}`, `variable:${variable.name}:${Object.keys(patch).join(",")}`);
    this.commitProjectChange(["variables"], { inspector: false });
    if (patch.value !== undefined || patch.scope !== undefined) this.queueVariableLive(variable.name, variable.value, variable.scope);
    if (this.inspectorTab === "variables") this.renderInspectorBody();
    return { ok: true };
  }

  removeVariable(id) {
    const index = this.project.variables?.findIndex((entry) => entry.id === id) ?? -1;
    if (index < 0) return { ok: false, error: "The variable no longer exists." };
    const before = this.snapshot();
    const [removed] = this.project.variables.splice(index, 1);
    this.recordHistory(before, `Delete variable ${removed.name}`, null);
    this.commitProjectChange(["variables"], { inspector: true });
    return { ok: true };
  }

  renameVariable(id, newName) {
    const variable = this.project.variables?.find((entry) => entry.id === id);
    if (!variable) return { ok: false, error: "The variable no longer exists." };
    const normalized = normalizeVariableName(newName);
    if (!normalized.ok) return { ok: false, error: normalized.error };
    if (normalized.name === variable.name) return { ok: true, updated: 0 };
    if (this.project.variables.some((entry) => entry.id !== id && entry.name === normalized.name))
      return { ok: false, error: "Another variable already uses this name." };
    const oldName = variable.name;
    const before = this.snapshot();
    variable.name = normalized.name;
    let updated = 0;
    for (const cssField of ["css", "overridesCss"]) {
      const result = renameVariableInCss(this.project.component[cssField] ?? "", oldName, normalized.name);
      if (result.ok && result.css !== this.project.component[cssField]) {
        this.project.component[cssField] = result.css;
        updated += 1;
        if (!this.invalidDrafts[cssField]) {
          this.editorBuffers[cssField] = result.css;
        }
      }
    }
    const htmlResult = renameVariableInHtml(this.project.component.html ?? "", oldName, normalized.name);
    if (htmlResult.count > 0) {
      this.project.component.html = htmlResult.html;
      updated += htmlResult.count;
      if (!this.invalidDrafts.html) this.editorBuffers.html = htmlResult.html;
      this.parsed = parseComponentHtml(htmlResult.html);
      this.verifySelection();
    }
    if (this.project.conversion?.applied) {
      const convHtml = renameVariableInHtml(this.project.conversion.html ?? "", oldName, normalized.name);
      const convCss = renameVariableInCss(this.project.conversion.css ?? "", oldName, normalized.name);
      this.project.conversion.html = convHtml.html;
      if (convCss.ok) this.project.conversion.css = convCss.css;
    }
    this.recordHistory(before, `Rename variable ${oldName}`, null);
    this.commitProjectChange(["variables", "css", "overridesCss", "html"], {
      rebuildTree: true,
      inspector: false,
      editorFields: ["html", "css", "overridesCss"],
    });
    return { ok: true, updated };
  }

  replaceVariable(id, targetName) {
    const variable = this.project.variables?.find((entry) => entry.id === id);
    if (!variable) return { ok: false, error: "The variable no longer exists." };
    if (variable.name === targetName) return { ok: false, error: "Choose a different target variable." };
    const target = this.project.variables?.find((entry) => entry.name === targetName);
    if (!target) return { ok: false, error: "The target variable does not exist." };
    const oldName = variable.name;
    const before = this.snapshot();
    let updated = 0;
    for (const cssField of ["css", "overridesCss"]) {
      const result = renameVariableInCss(this.project.component[cssField] ?? "", oldName, targetName);
      if (result.ok && result.css !== this.project.component[cssField]) {
        this.project.component[cssField] = result.css;
        updated += 1;
        if (!this.invalidDrafts[cssField]) this.editorBuffers[cssField] = result.css;
      }
    }
    const htmlResult = renameVariableInHtml(this.project.component.html ?? "", oldName, targetName);
    if (htmlResult.count > 0) {
      this.project.component.html = htmlResult.html;
      updated += htmlResult.count;
      if (!this.invalidDrafts.html) this.editorBuffers.html = htmlResult.html;
      this.parsed = parseComponentHtml(htmlResult.html);
      this.verifySelection();
    }
    this.project.variables = this.project.variables.filter((entry) => entry.id !== id);
    this.recordHistory(before, `Replace variable ${oldName} with ${targetName}`, null);
    this.commitProjectChange(["variables", "css", "overridesCss", "html"], {
      rebuildTree: true,
      inspector: false,
      editorFields: ["html", "css", "overridesCss"],
    });
    return { ok: true, updated };
  }

  queueVariableLive(name, value, scope) {
    if (scope === "root") return;
    if (!this.isLiveBound()) return;
    if (!PROPERTY_BY_CSS[`color`]) return;
    this.bridge.queuePreview({ property: name, value, priority: "normal" });
  }

  /* ================================================================== */
  /* Conversion                                                         */
  /* ================================================================== */

  runConversion() {
    let result;
    try {
      // Conversion is synchronous here; keep it off initial page load via dynamic import in callers if needed.
      result = this.convertNow();
    } catch (error) {
      return { ok: false, error: error?.message || "Conversion failed." };
    }
    return result;
  }

  convertNow() {
    const converter = this.app.converter;
    if (!converter) return { ok: false, error: "The converter module is not loaded yet." };
    const options = this.convertDraft;
    const result = converter.convertUtilityComponent(this.project, {
      source: options.source === "original" ? "original" : "current",
      classMode: options.classMode === "preserve" ? "preserve" : "scoped",
      prefix: options.prefix,
      preserveMeaningful: options.preserveMeaningful !== false,
      renames: options.renames || {},
      extraCss: options.evidenceCss || "",
    });
    if (!result.ok) return result;
    const sourceComponent = options.source === "original" ? this.project.original : this.project.component;
    const before = this.snapshot();
    this.project.conversion = {
      generatedAt: result.report.generatedAt,
      source: result.report.source,
      classMode: result.report.classMode,
      prefix: options.prefix,
      renames: { ...(options.renames || {}) },
      mapping: result.mapping,
      report: result.report,
      reportText: result.reportText,
      html: result.html,
      css: result.css,
      applied: false,
      sourceHtml: sourceComponent.html,
      sourceCss: sourceComponent.css,
      result,
    };
    this.recordHistory(before, "Run utility conversion", null);
    this.commitProjectChange(["conversion"], { inspector: false });
    return result;
  }

  async runAndOpenConversionReview() {
    if (!this.app.converter) {
      try {
        this.app.converter = await import("./tailwind.js");
      } catch (error) {
        toast(`Converter could not load: ${error.message}`, "error");
        return;
      }
    }
    const result = this.runConversion();
    if (!result.ok) {
      toast(result.error || "Conversion failed.", "error");
      return;
    }
    openConversionReview(this, result, this.project.conversion);
  }

  applyConversion(data) {
    const before = this.snapshot();
    this.project.component.html = data.html;
    this.project.component.css = data.css;
    this.project.component.overridesCss = "";
    for (const field of ["html", "css", "overridesCss"]) {
      this.editorBuffers[field] = this.project.component[field];
      delete this.invalidDrafts[field];
      delete this.invalidDraftErrors[field];
    }
    this.project.conversion = {
      ...(this.project.conversion || {}),
      generatedAt: data.report?.generatedAt || new Date().toISOString(),
      source: data.report?.source || (this.convertDraft?.source === "original" ? "original" : "current"),
      classMode: data.classMode,
      prefix: this.convertDraft?.prefix || "cs",
      renames: { ...(this.convertDraft?.renames || {}) },
      mapping: data.mapping,
      report: data.report,
      reportText: data.reportText,
      html: data.html,
      css: data.css,
      applied: true,
      sourceHtml: this.project.conversion?.sourceHtml ?? this.project.original.html,
      sourceCss: this.project.conversion?.sourceCss ?? this.project.original.css,
      result: data,
    };
    this.selectionPath = [];
    this.parsed = parseComponentHtml(this.project.component.html);
    this.motionDraft = null;
    this.recordHistory(before, "Apply converted HTML and CSS", null);
    this.commitProjectChange(["html", "css", "overridesCss", "conversion"], {
      rebuildTree: true,
      inspector: false,
      editorFields: ["html", "css", "overridesCss"],
    });
    this.renderDomPanel();
    this.renderInspectorBody();
    return { ok: true };
  }

  revertConversions() {
    const before = this.snapshot();
    const original = this.project.original || {};
    this.project.component.html = String(original.html ?? "");
    this.project.component.css = String(original.css ?? "");
    this.project.component.overridesCss = String(original.overridesCss ?? "");
    if (typeof original.js === "string") this.project.component.js = original.js;
    if (this.project.conversion) this.project.conversion = { ...this.project.conversion, applied: false };
    for (const field of ["html", "css", "overridesCss", "js"]) {
      this.editorBuffers[field] = this.project.component[field];
      delete this.invalidDrafts[field];
      delete this.invalidDraftErrors[field];
    }
    this.selectionPath = [];
    this.parsed = parseComponentHtml(this.project.component.html);
    this.motionDraft = null;
    this.recordHistory(before, "Restore original snapshot", null);
    this.commitProjectChange(["html", "css", "overridesCss", "js", "conversion"], {
      rebuildTree: true,
      inspector: false,
      editorFields: ["html", "css", "overridesCss", "js"],
    });
    this.renderDomPanel();
    this.renderInspectorBody();
    return { ok: true };
  }

  /* ================================================================== */
  /* Versions: variations and checkpoints                               */
  /* ================================================================== */

  applyVersion(version, label) {
    const before = this.snapshot();
    this.project.component = structuredCloneSafe(version.component);
    this.project.variables = structuredCloneSafe(version.variables ?? this.project.variables ?? []);
    for (const field of ["html", "css", "overridesCss", "js"]) {
      this.editorBuffers[field] = this.project.component[field];
      delete this.invalidDrafts[field];
      delete this.invalidDraftErrors[field];
    }
    this.selectionPath = [];
    this.parsed = parseComponentHtml(this.project.component.html);
    this.editState = "default";
    this.editBreakpointId = "";
    this.motionDraft = null;
    this.recordHistory(before, `Load ${label}`, null);
    this.commitProjectChange(["html", "css", "overridesCss", "js", "variables"], {
      rebuildTree: true,
      inspector: false,
      editorFields: ["html", "css", "overridesCss", "js"],
    });
    this.renderDomPanel();
    this.renderInspectorBody();
  }

  openVariationsDialog() {
    const modalState = { selectedA: "__current__", selectedB: null, compareHost: null };
    const content = h("div", { class: "cs-versions" });
    let bodyHost = null;
    let modal;

    const render = () => {
      clear(content);
      const variations = this.project.variations ?? [];
      const checkpoints = this.project.checkpoints ?? [];

      const createRow = h(
        "div",
        { class: "cs-inline-actions" },
        actionButton({
          label: "New variation from draft",
          iconName: "plus",
          variant: "primary",
          onClick: async () => {
            const name = await promptDialog({
              title: "Save variation",
              label: "Variation name",
              value: `Variation ${variations.length + 1}`,
              confirmLabel: "Save variation",
              validate: (text) => (text ? true : "Enter a name."),
            });
            if (!name) return;
            const before = this.snapshot();
            this.project.variations ??= [];
            this.project.variations.push(createVariation(this.project, name));
            this.recordHistory(before, `Save variation ${name}`, null);
            this.commitProjectChange(["variations"], { inspector: false });
            toast(`Variation “${name}” saved. Other versions are kept.`);
            render();
          },
        }),
        actionButton({
          label: "Save checkpoint",
          iconName: "save",
          onClick: async () => {
            const label = await promptDialog({
              title: "Save checkpoint",
              label: "Checkpoint label",
              value: `Checkpoint ${checkpoints.length + 1}`,
              confirmLabel: "Save checkpoint",
              helper: "Checkpoints are explicit saved versions, separate from transient undo history.",
              validate: (text) => (text ? true : "Enter a label."),
            });
            if (!label) return;
            const before = this.snapshot();
            this.project.checkpoints ??= [];
            this.project.checkpoints.push(createCheckpoint(this.project, label));
            if (this.project.checkpoints.length > 60) this.project.checkpoints.shift();
            this.recordHistory(before, `Save checkpoint ${label}`, null);
            this.commitProjectChange(["checkpoints"], { inspector: false });
            toast(`Checkpoint “${label}” saved.`);
            render();
          },
        }),
      );
      content.append(
        createRow,
        h(
          "p",
          { class: "cs-field-hint" },
          "Variations and checkpoints store component HTML, CSS, overrides, and JavaScript plus design variables. Loading a version changes the draft and is undoable; the saved versions remain. Export always uses the current draft, so load the version you want to export.",
        ),
      );

      const versionList = (entries, kind) => {
        if (!entries.length)
          return h(
            "p",
            { class: "cs-field-hint" },
            kind === "variation" ? "No variations yet. Save the current draft as Compact, Spacious, High Contrast, or any name." : "No checkpoints yet.",
          );
        const host = h("div", { class: "cs-version-list" });
        entries.forEach((entry, index) => {
          host.append(
            h(
              "article",
              { class: "cs-version-card" },
              h(
                "div",
                { class: "cs-version-head" },
                h("strong", null, entry.name || entry.label),
                h("span", { class: "cs-field-hint" }, formatDate(entry.createdAt)),
              ),
              h(
                "div",
                { class: "cs-inline-actions" },
                actionButton({
                  label: "Use in draft",
                  iconName: "check",
                  onClick: async () => {
                    const ok = await confirmDialog({
                      title: `Load “${entry.name || entry.label}” into the draft?`,
                      message:
                        "Current draft markup, CSS, overrides, JavaScript, and variables are replaced. Saved variations and checkpoints stay available, and this action can be undone with workspace Undo.",
                      confirmLabel: "Load version",
                    });
                    if (!ok) return;
                    this.applyVersion(entry, `${kind} ${entry.name || entry.label}`);
                    toast(`Loaded ${entry.name || entry.label} into the draft.`);
                    render();
                  },
                }),
                actionButton({
                  label: "Export…",
                  iconName: "download",
                  onClick: async () => {
                    const ok = await confirmDialog({
                      title: `Export “${entry.name || entry.label}”?`,
                      message: "This version is loaded into the draft so Export can use it. The other versions stay saved and the load is undoable.",
                      confirmLabel: "Load and open export",
                    });
                    if (!ok) return;
                    this.applyVersion(entry, `${kind} ${entry.name || entry.label}`);
                    setTimeout(() => this.openExportDialog(), 60);
                  },
                }),
                kind === "variation"
                  ? actionButton({
                      label: "Rename",
                      iconName: "edit",
                      onClick: async () => {
                        const next = await promptDialog({
                          title: "Rename variation",
                          label: "Variation name",
                          value: entry.name,
                          confirmLabel: "Rename",
                          validate: (text) => (text ? true : "Enter a name."),
                        });
                        if (!next) return;
                        const before = this.snapshot();
                        entry.name = next.slice(0, 80);
                        this.recordHistory(before, `Rename variation ${next}`, null);
                        this.commitProjectChange(["variations"], { inspector: false });
                        render();
                      },
                    })
                  : null,
                kind === "variation"
                  ? actionButton({
                      label: "Duplicate",
                      iconName: "copy",
                      onClick: () => {
                        const before = this.snapshot();
                        const copy = structuredCloneSafe(entry);
                        copy.id = `var-${crypto.randomUUID()}`;
                        copy.name = `${entry.name} copy`.slice(0, 80);
                        copy.createdAt = new Date().toISOString();
                        this.project.variations.push(copy);
                        this.recordHistory(before, `Duplicate variation ${entry.name}`, null);
                        this.commitProjectChange(["variations"], { inspector: false });
                        render();
                      },
                    })
                  : null,
                actionButton({
                  label: "Delete",
                  iconName: "trash",
                  variant: "danger",
                  onClick: async () => {
                    const ok = await confirmDialog({
                      title: `Delete ${kind}?`,
                      message: `Delete “${entry.name || entry.label}” permanently? The current draft is not changed.`,
                      confirmLabel: `Delete ${kind}`,
                      danger: true,
                    });
                    if (!ok) return;
                    const before = this.snapshot();
                    const list = kind === "variation" ? this.project.variations : this.project.checkpoints;
                    const idx = list.findIndex((item) => item.id === entry.id);
                    if (idx >= 0) list.splice(idx, 1);
                    this.recordHistory(before, `Delete ${kind} ${entry.name || entry.label}`, null);
                    this.commitProjectChange([kind === "variation" ? "variations" : "checkpoints"], { inspector: false });
                    render();
                  },
                }),
              ),
            ),
          );
        });
        return host;
      };

      content.append(h("h3", { class: "cs-subhead" }, `Variations (${variations.length})`), versionList(variations, "variation"));
      content.append(h("h3", { class: "cs-subhead" }, `Checkpoints (${checkpoints.length})`), versionList(checkpoints, "checkpoint"));

      const options = [
        { value: "__current__", label: "Current draft" },
        ...variations.map((entry) => ({ value: `variation:${entry.id}`, label: `Variation · ${entry.name}`, entry })),
        ...checkpoints.map((entry) => ({ value: `checkpoint:${entry.id}`, label: `Checkpoint · ${entry.name || entry.label}`, entry })),
      ];
      if (options.length < 2) {
        content.append(h("p", { class: "cs-field-hint" }, "Save a variation or checkpoint to compare versions."));
        return;
      }
      const selectA = h(
        "select",
        { class: "cs-select", "aria-label": "Compare version A" },
        ...options.map((option) => h("option", { value: option.value }, option.label)),
      );
      const selectB = h(
        "select",
        { class: "cs-select", "aria-label": "Compare version B" },
        ...options.map((option) => h("option", { value: option.value }, option.label)),
      );
      if (!options.some((option) => option.value === modalState.selectedB) || modalState.selectedB === "__current__") modalState.selectedB = options[1].value;
      selectA.value = options.some((option) => option.value === modalState.selectedA) ? modalState.selectedA : "__current__";
      selectB.value = modalState.selectedB;
      selectA.addEventListener("change", () => {
        modalState.selectedA = selectA.value;
      });
      selectB.addEventListener("change", () => {
        modalState.selectedB = selectB.value;
      });
      const compareHost = h("div", { class: "cs-version-compare" });
      const compareBtn = actionButton({
        label: "Compare A and B",
        iconName: "compare",
        onClick: async () => {
          compareBtn.disabled = true;
          clear(compareHost);
          compareHost.append(h("p", { class: "cs-field-hint" }, "Rendering inert previews…"));
          try {
            const buildProject = (value) => {
              const option = options.find((entry) => entry.value === value);
              const base = {
                ...this.project,
                component: { ...this.project.component, js: "", overridesCss: "" },
                liveBinding: this.project.liveBinding,
                resolved: null,
              };
              if (option.entry) {
                base.component = structuredCloneSafe(option.entry.component);
                base.variables = structuredCloneSafe(option.entry.variables ?? this.project.variables ?? []);
              }
              return base;
            };
            const projA = buildProject(modalState.selectedA);
            const projB = buildProject(modalState.selectedB);
            const [docA, docB] = await Promise.all([
              buildPreviewDocument(projA, { includeOverrides: true, theme: this.previewTheme }),
              buildPreviewDocument(projB, { includeOverrides: true, theme: this.previewTheme }),
            ]);
            clear(compareHost);
            const labelA = options.find((option) => option.value === modalState.selectedA)?.label || "A";
            const labelB = options.find((option) => option.value === modalState.selectedB)?.label || "B";
            const pane = (label, doc) =>
              h(
                "div",
                { class: "cs-version-pane" },
                h("h4", { class: "cs-subhead" }, label),
                h("iframe", { class: "cs-version-frame", title: `Preview of ${label}`, sandbox: "", referrerpolicy: "no-referrer", srcdoc: doc.srcdoc }),
              );
            compareHost.append(
              h("div", { class: "cs-version-panes" }, pane(`A · ${labelA}`, docA), pane(`B · ${labelB}`, docB)),
              h(
                "p",
                { class: "cs-field-hint" },
                "Both previews are inert and remote resources are blocked. Differences come from saved component HTML, CSS, overrides, JS omission, and variables.",
              ),
            );
          } catch (error) {
            clear(compareHost);
            compareHost.append(h("p", { class: "cs-inline-error" }, `Comparison failed: ${error.message}`));
          }
          compareBtn.disabled = false;
        },
      });
      bodyHost = h(
        "div",
        { class: "cs-inline-actions" },
        h("label", { class: "cs-field" }, h("span", { class: "cs-field-label" }, "Version A"), selectA),
        h("label", { class: "cs-field" }, h("span", { class: "cs-field-label" }, "Version B"), selectB),
        compareBtn,
      );
      content.append(h("h3", { class: "cs-subhead" }, "Compare versions"), bodyHost, compareHost);
    };
    render();
    modal = openDialog({ title: "Variations and checkpoints", subtitle: "Saved versions stay separate from the draft and undo history", size: "lg", content });
    return modal;
  }

  /* ================================================================== */
  /* Extension connection                                               */
  /* ================================================================== */

  isLiveBound() {
    return Boolean(this.bridge.canLiveEdit() && this.project.liveBinding?.sessionId && this.bridge.session?.sessionId === this.project.liveBinding.sessionId);
  }

  liveEligible() {
    return this.isLiveBound() && this.isRootSelection() && (this.editState || "default") === "default" && !this.editBreakpointId && !this.runtime;
  }

  queueLiveIfEligible(property, value, priority, remove) {
    if (!this.isLiveBound()) return { eligible: false, reason: "not-bound" };
    if (!this.liveEligible()) return { eligible: false, reason: "live-accepts-base-root-only" };
    const supported = Boolean(PROPERTY_BY_CSS[property]) || isCustomProperty(property);
    if (!supported) return { eligible: false, reason: "live-property-not-supported" };
    this.bridge.queuePreview(remove ? { property, remove: true, priority } : { property, value, priority: priority === "important" ? "important" : "normal" });
    return { eligible: true };
  }

  syncLiveFromDraft() {
    if (!this.bridge.canLiveEdit()) {
      toast("No paired live session is available.", "warn");
      return;
    }
    const context = { selector: ROOT_SELECTOR, state: null, breakpoint: null };
    const collected = collectOverrides(this.project.component.overridesCss);
    if (!collected.ok) {
      toast("The overrides stylesheet has a syntax error. Fix it before syncing live.", "error");
      return;
    }
    const seen = new Map();
    for (const entry of collected.entries) {
      if (entry.selector.trim() !== ROOT_SELECTOR) continue;
      if (entry.media || /:(hover|focus|focus-visible|active|disabled|checked|focus-within)/.test(entry.selector)) continue;
      if (!(PROPERTY_BY_CSS[entry.property] || isCustomProperty(entry.property))) continue;
      const validation = validateValue(isCustomProperty(entry.property) ? entry.property : PROPERTY_BY_CSS[entry.property], entry.value, {
        priority: entry.important ? "important" : "normal",
      });
      if (!validation.ok) continue;
      seen.set(entry.property, { property: entry.property, value: entry.value, priority: entry.important ? "important" : "normal" });
    }
    if (!seen.size) {
      toast("No supported base declarations exist on the root element to sync.", "warn");
      return;
    }
    for (const change of seen.values()) this.bridge.queuePreview(change);
    this.setBanner("live-error", {
      type: "info",
      message: `Retrying ${seen.size} root declaration${seen.size === 1 ? "" : "s"} against the current live revision. Conditional and descendant overrides stay in the draft.`,
      persistent: false,
      actions: [],
    });
    toast(`Queued ${seen.size} declaration${seen.size === 1 ? "" : "s"} for live preview.`);
  }

  async disconnectLive() {
    if (!this.bridge.session && !this.bridge.paired) return;
    await this.bridge.endSession("workspace-disconnect");
    this.setBanner("live-error", null);
    toast("Disconnected. The workspace keeps your project; the live page is restored to its original appearance.");
    this.updateConnectionButton();
    this.renderInspectorBody();
  }

  openConnectionDialog() {
    const status = this.bridge.status();
    const session = status.session;
    const bound = this.isLiveBound();
    const target = session?.target;
    const liveValues = Object.entries(session?.state?.values ?? {});
    const content = h("div", { class: "cs-form-stack" });
    const addRow = (label, value) => content.append(h("div", { class: "cs-kv-row" }, h("dt", null, label), h("dd", null, value)));
    if (!status.supported) {
      content.append(
        h(
          "p",
          { class: "cs-inline-error" },
          "Extension messaging is not available in this browser or embedded view. Local editing, project files, and exports still work. On desktop Microsoft Edge Canary, load the unpacked extension and open this workspace over HTTP or HTTPS.",
        ),
      );
    } else if (status.phase !== "connected") {
      content.append(h("p", { class: "cs-inline-error" }, status.lastError || "The workspace is not connected to the extension."));
      content.append(
        actionButton({
          label: status.phase === "retrying" ? "Retry now" : "Connect to extension",
          iconName: "connect",
          variant: "primary",
          onClick: () => {
            modal.close(true);
            this.bridge.retry();
          },
        }),
      );
    } else if (!status.paired) {
      content.append(
        h(
          "div",
          { class: "cs-panel-card" },
          h("h3", null, "Pair this workspace with the live sidebar"),
          h(
            "p",
            { class: "cs-field-hint" },
            "Opening the website alone does not authorize inspection. In the Component Studio sidebar: 1) pick an element, 2) click “Connect workspace” (or “Send to Studio” and approve the snapshot). Pairing binds this workspace tab to the selected component and source tab.",
          ),
        ),
        h(
          "p",
          { class: "cs-field-hint" },
          "If you already clicked Connect workspace and this tab was opened by the extension, the pairing event may still be arriving. You can ask the extension for the active session again.",
        ),
        actionButton({
          label: "Check for paired session",
          iconName: "restart",
          onClick: async () => {
            try {
              await this.bridge.requestSession();
              toast("Paired with the live session.");
              modal.close(true);
            } catch (error) {
              content.append(
                h(
                  "p",
                  { class: "cs-inline-error", role: "alert" },
                  error?.message || "No paired session is available yet. Click “Connect workspace” in the sidebar first.",
                ),
              );
            }
          },
        }),
      );
    } else {
      addRow("Status", bound ? "Paired and bound to this project" : "Paired to another active project/session");
      addRow("Target", target ? `${target.tag || "element"} · ${target.selector || "selector unavailable"}` : "No active selection");
      addRow("Source page", target ? `${target.pageTitle || "Untitled"} · ${target.pageUrl || ""}` : "—");
      addRow("Revision", session ? String(session.revision) : "—");
      addRow(
        "Live properties",
        liveValues.length
          ? liveValues.map(([property, entry]) => `${property}: ${entry.value ?? entry.computedValue ?? ""}${entry.external ? " (site value)" : ""}`).join("; ")
          : "none",
      );
      if (!bound && session)
        content.append(
          h(
            "p",
            { class: "cs-field-hint" },
            "A live session is paired with this workspace, but this project is not bound to it. Open the received project or capture again from the sidebar to bind a project to the session.",
          ),
        );
      if (target?.suspended)
        content.append(h("p", { class: "cs-field-warning" }, "The source element was replaced or removed. Live edits are paused; reselect it in the sidebar."));
      content.append(
        h(
          "p",
          { class: "cs-field-hint" },
          "Disconnect ends the live session, removes Studio's live overrides, markers, and overlay from the source page, and keeps this workspace project and all local drafts intact.",
        ),
      );
      content.append(
        actionButton({
          label: "Disconnect live session",
          iconName: "disconnect",
          variant: "danger",
          onClick: async () => {
            modal.close(true);
            await this.disconnectLive();
          },
        }),
      );
    }
    let modal = openDialog({ title: "Extension connection", size: "md", content });
  }

  updateConnectionButton() {
    const button = this.connectionButton;
    if (!button) return;
    const status = this.bridge.status();
    let label;
    let iconName = "connect";
    let variant = "ghost";
    let title = "Extension connection";
    if (!status.supported) {
      label = "Extension unavailable";
      iconName = "alert";
      title = "Extension messaging is not available in this browser; local editing and export still work";
    } else if (status.phase === "connecting" || status.phase === "retrying") {
      label = status.phase === "retrying" ? "Reconnecting…" : "Connecting…";
      iconName = "restart";
    } else if (status.phase !== "connected") {
      label = "Reconnect extension";
      iconName = "connect";
      title = status.lastError || "Reconnect to the extension";
    } else if (status.paired && this.isLiveBound()) {
      label = `Live · rev ${status.session?.revision ?? 0}`;
      iconName = "disconnect";
      variant = "ghost";
      title = "Paired live session. Click for details or Disconnect.";
    } else if (status.paired) {
      label = "Extension paired";
      iconName = "connect";
      title = "Paired to an active session not bound to this project. Click for details.";
    } else {
      label = "Connect workspace";
      title = "Click Connect workspace in the sidebar to pair; click for details";
    }
    clear(button);
    button.className = `cs-btn cs-btn-${variant} ws-connection-btn`;
    button.dataset.state = status.paired && this.isLiveBound() ? "live" : status.phase;
    button.append(h("span", { html: icon(iconName, 15) }), h("span", null, label));
    button.title = title;
    button.setAttribute("aria-label", `Extension connection: ${label}`);
  }

  onBridgeChange({ reason, status }) {
    if (this.destroyed) return;
    this.updateConnectionButton();
    if (reason === "applied") return;
    const rebuildInspector = ["ready", "session", "selection", "closed", "error", "sync"].includes(reason);
    if (reason === "closed") {
      this.setBanner("live-error", null);
      this.setBanner("live", {
        type: "info",
        message: "The live session ended. The source page is restored; this workspace project is unchanged.",
        persistent: false,
      });
    }
    if (reason === "error") return;
    if (rebuildInspector && ["design", "states"].includes(this.inspectorTab)) {
      // Re-render context notes only when the connection state changes, not on every preview ack.
      this.renderInspectorBody();
    }
    if (reason === "sync") {
      const t = status.session?.target;
      if (t?.suspended)
        this.setBanner("live", {
          type: "warn",
          message: "The source element was replaced or removed. Live edits are paused; reselect the element in the sidebar. Your workspace draft is unchanged.",
          persistent: true,
          actions: [],
        });
    }
  }

  onLiveError(error) {
    if (this.destroyed) return;
    const code = error?.code || "ERROR";
    const message = error?.message || "The live preview request failed.";
    if (code === "STALE_REVISION") {
      const state = error.details?.state;
      if (state && this.bridge.session) {
        this.bridge.session = {
          ...this.bridge.session,
          revision: state.revision ?? this.bridge.session.revision,
          state,
          target: error.details?.target ?? this.bridge.session.target,
        };
      }
      this.setBanner("live", {
        type: "warn",
        persistent: true,
        message: `${message} Your local override was saved in the workspace draft, but it was not applied to the page.`,
        actions: [
          { label: "Sync live page from draft", onClick: () => this.syncLiveFromDraft() },
          { label: "Dismiss", onClick: () => this.setBanner("live", null) },
        ],
      });
      this.updateConnectionButton();
      return;
    }
    if (code === "STYLE_BLOCKED") {
      this.setBanner("live", {
        type: "warn",
        persistent: true,
        message: `${message} The workspace override is saved; a stronger rule or !important declaration on the page prevents the live preview. Use the sidebar's priority option or export a patch.`,
        actions: [{ label: "Dismiss", onClick: () => this.setBanner("live", null) }],
      });
      return;
    }
    if (["TARGET_SUSPENDED", "TARGET_LOST", "NO_SESSION"].includes(code)) {
      this.setBanner("live", {
        type: "warn",
        persistent: true,
        message: `${message} Live preview is paused; your draft is safe. Pick or reselect the element in the sidebar.`,
        actions: [{ label: "Dismiss", onClick: () => this.setBanner("live", null) }],
      });
      this.updateConnectionButton();
      return;
    }
    if (code === "NOT_PAIRED") {
      this.setBanner("live", {
        type: "warn",
        persistent: true,
        message: message,
        actions: [{ label: "Dismiss", onClick: () => this.setBanner("live", null) }],
      });
      return;
    }
    if (code === "INVALID_PROPERTY" || code === "INVALID_VALUE") {
      this.setBanner("live", {
        type: "warn",
        persistent: true,
        message: `${message} The override remains in the workspace draft only.`,
        actions: [{ label: "Dismiss", onClick: () => this.setBanner("live", null) }],
      });
      return;
    }
    this.setBanner("live", {
      type: "warn",
      persistent: true,
      message: `Live preview: ${message}`,
      actions: [{ label: "Dismiss", onClick: () => this.setBanner("live", null) }],
    });
  }

  onBridgeApplied(extra) {
    if (this.destroyed) return;
    this.updateConnectionButton();
    if (extra?.origin === "workspace") {
      // Echo of this workspace's own preview request. Local overrides are already correct.
      return;
    }
    if (!this.isLiveBound() && this.project.liveBinding?.sessionId !== this.bridge.session?.sessionId) return;
    const changes = Array.isArray(extra?.changes) ? extra.changes : [];
    const rootContext = { selector: ROOT_SELECTOR, state: null, breakpoint: null };
    let css = this.project.component.overridesCss;
    let changed = false;
    for (const change of changes) {
      const property = change?.property;
      if (typeof property !== "string") continue;
      const supported = Boolean(PROPERTY_BY_CSS[property]) || isCustomProperty(property);
      if (!supported && !change.removed) continue;
      const removed = change.removed === true || change.remove === true;
      try {
        const updated = updateOverrideDeclaration(css, rootContext, property, removed ? "" : String(change.value ?? ""), {
          remove: removed,
          priority: change.priority === "important" ? "important" : "normal",
        });
        if (updated.changed) {
          css = updated.css;
          changed = true;
        }
      } catch {
        // The workspace draft keeps its current overrides if a change cannot be represented.
      }
    }
    if (changed) {
      const before = this.snapshot();
      this.project.component.overridesCss = css;
      this.recordHistory(before, `Sync from ${extra.origin === "sidebar" ? "sidebar" : extra.origin || "live page"}`, null);
      this.commitProjectChange(["overridesCss"], { inspector: false, editorFields: ["overridesCss"] });
      if (this.inspectorTab === "design") syncDesignControls(this);
      if (this.inspectorTab === "states") this.motionDraft = null;
    }
    this.setBanner("live", null);
    this.updateConnectionButton();
  }

  /* ================================================================== */
  /* Export                                                             */
  /* ================================================================== */

  openExportDialog() {
    this.flushPendingPreviewEdits();
    return openExportDialog(this);
  }

  flushPendingPreviewEdits() {
    if (this.editor) {
      const field = FIELD_BY_FILE[this.layout.codeFile];
      if (field) {
        const text = this.editor.getValue();
        this.editorBuffers[field] = text;
        if (!this.invalidDrafts[field] && this.project.component[field] !== text) {
          this.validateAndCommitEditor(field, text);
        }
      }
    }
  }

  /* ================================================================== */
  /* Cleanup                                                            */
  /* ================================================================== */

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    if (this.previewTimer) {
      clearTimeout(this.previewTimer);
      this.previewTimer = null;
    }
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    if (this.runtimeMessageHandler) window.removeEventListener("message", this.runtimeMessageHandler);
    for (const unsubscribe of this.unsubscribers) {
      try {
        unsubscribe();
      } catch {
        /* ignore */
      }
    }
    this.unsubscribers = [];
    try {
      this.editor?.destroy();
    } catch {
      /* ignore */
    }
    this.editor = null;
    clear(this.host);
  }
}

const DEFAULT_BREAKPOINTS = [
  { id: "phone", name: "Phone", width: 390, height: 844 },
  { id: "tablet", name: "Tablet", width: 768, height: 1024 },
  { id: "desktop", name: "Desktop", width: 1440, height: 900 },
];

const TIMING_KEYWORDS = new Set(["ease", "ease-in", "ease-out", "ease-in-out", "linear", "step-start", "step-end"]);
const ITERATION_KEYWORDS = new Set(["infinite"]);
const DIRECTION_KEYWORDS = new Set(["normal", "reverse", "alternate", "alternate-reverse"]);
const FILL_KEYWORDS = new Set(["none", "forwards", "backwards", "both"]);
const PLAY_KEYWORDS = new Set(["running", "paused"]);
const TIME_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:ms|s)$/i;

function motionTokens(text) {
  const tokens = [];
  let current = "";
  let depth = 0;
  for (const char of String(text || "")) {
    if (char === "(") depth += 1;
    if (char === ")") depth = Math.max(0, depth - 1);
    if (/\s/.test(char) && depth === 0) {
      if (current) tokens.push(current);
      current = "";
    } else current += char;
  }
  if (current) tokens.push(current);
  return tokens;
}

function isTimingToken(token) {
  return TIMING_KEYWORDS.has(token) || /^(?:cubic-bezier|steps|linear)\(/i.test(token);
}

/** Expand CSS transition shorthand entries into longhand model strings. */
function expandTransitionShorthand(value) {
  const entries = splitCssList(value).map((part) => {
    const tokens = motionTokens(part);
    let duration = null;
    let delay = null;
    let easing = null;
    let property = null;
    for (const token of tokens) {
      if (TIME_RE.test(token)) {
        if (duration === null) duration = token;
        else if (delay === null) delay = token;
      } else if (isTimingToken(token)) easing = token;
      else if (property === null) property = token;
    }
    return { property: property || "all", duration: duration || "0s", easing: easing || "ease", delay: delay || "0s" };
  });
  return {
    transitionProperty: entries.map((entry) => entry.property).join(", "),
    transitionDuration: entries.map((entry) => entry.duration).join(", "),
    transitionTimingFunction: entries.map((entry) => entry.easing).join(", "),
    transitionDelay: entries.map((entry) => entry.delay).join(", "),
  };
}

/** Expand CSS animation shorthand entries, including named keyframes. */
function expandAnimationShorthand(value) {
  const entries = splitCssList(value).map((part) => {
    const tokens = motionTokens(part);
    const entry = { name: "none", duration: "0s", easing: "ease", delay: "0s", iterations: "1", direction: "normal", fill: "none", play: "running" };
    const names = [];
    let delaySet = false;
    for (const token of tokens) {
      if (TIME_RE.test(token)) {
        if (entry.duration === "0s" && !entry._durationSet) {
          entry.duration = token;
          entry._durationSet = true;
        } else if (!delaySet) {
          entry.delay = token;
          delaySet = true;
        }
      } else if (isTimingToken(token)) entry.easing = token;
      else if (ITERATION_KEYWORDS.has(token) || /^(?:\d+\.?\d*|\.\d+)$/.test(token)) entry.iterations = token;
      else if (DIRECTION_KEYWORDS.has(token)) entry.direction = token;
      else if (FILL_KEYWORDS.has(token)) entry.fill = token;
      else if (PLAY_KEYWORDS.has(token)) entry.play = token;
      else names.push(token);
    }
    delete entry._durationSet;
    entry.name = names[0] || "none";
    return entry;
  });
  return {
    animationName: entries.map((entry) => entry.name).join(", "),
    animationDuration: entries.map((entry) => entry.duration).join(", "),
    animationTimingFunction: entries.map((entry) => entry.easing).join(", "),
    animationDelay: entries.map((entry) => entry.delay).join(", "),
    animationIterationCount: entries.map((entry) => entry.iterations).join(", "),
    animationDirection: entries.map((entry) => entry.direction).join(", "),
    animationFillMode: entries.map((entry) => entry.fill).join(", "),
    animationPlayState: entries.map((entry) => entry.play).join(", "),
  };
}

export { CODE_FILES, FIELD_BY_FILE, FILE_BY_FIELD, ROOT_SELECTOR };
