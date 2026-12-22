import { h, clear, setChildren, formatBytes, showDialog, closeDialog, debounce } from "../../shared/ui/dom.js";
import { icon, iconButton, actionButton } from "../../shared/ui/icons.js";
import { PROPERTY_BY_KEY, PROPERTY_BY_CSS, GROUPS, validateValue, isCustomProperty } from "../../shared/properties.js";
import { sanitizeMarkup } from "../../shared/sanitize.js";
import { sanitizeCssText } from "../../shared/css-text.js";
import { createPropertyField } from "../../shared/ui/controls.js";
import { renderEmptyState, renderSelectionMain, renderCapturePreview, renderInspectTab, renderDesignTab, renderStatesTab, renderChangesTab } from "./views.js";

const GROUP_STORE = "cs.sidebar.groups";
const THEME_STORE = "cs.theme";
const RECENT_STORE = "cs.recentColors";
const SWATCH_STORE = "cs.savedSwatches";

function readJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function writeJson(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage can be unavailable in private windows.
  }
}

function readText(key, fallback = "") {
  try {
    return localStorage.getItem(key) ?? fallback;
  } catch {
    return fallback;
  }
}

function writeText(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Ignore unavailable storage.
  }
}

export class SidePanelApp {
  constructor(root) {
    this.root = root;
    this.port = null;
    this.portState = "connecting";
    this.pendingRequests = new Map();
    this.requestCounter = 0;
    this.reconnectAttempt = 0;
    this.reconnectTimer = null;
    this.toastTimer = null;
    this.destroyed = false;

    this.state = { session: null, target: null, paired: false, canUndo: false, canRedo: false, pendingTransfer: null, workspace: {}, runtime: {}, limits: {} };
    this.inspect = null;
    this.activeTab = "design";
    this.picking = false;
    this.comparing = false;
    this.holding = false;
    this.banner = null;
    this.controls = new Map();
    this.flexPreviews = [];
    this.fontSample = null;
    this.priorities = {};
    this.openGroups = { layout: true, spacing: true, ...readJson(GROUP_STORE, {}) };
    this.search = "";
    this.editedOnly = false;
    this.inspectView = "declared";
    this.inspectQuery = "";
    this.palettePage = null;
    this.paletteLoading = false;
    this.advanced = { property: "", value: "", priority: "normal", error: "" };
    this.live = { inFlight: null, pending: new Map() };
    this.capture = {
      open: false,
      loading: false,
      busy: false,
      error: "",
      options: { redactText: true, sampleText: "", omitExternal: true },
      preview: null,
      notice: "",
    };
    this.wasSuspended = false;
    this.pendingTab = null;
    this.spacingBox = null;
    this.dom = null;
    this.tabRenderers = { inspect: renderInspectTab, design: renderDesignTab, states: renderStatesTab, changes: renderChangesTab };

    this.theme = readText(THEME_STORE, "system");
    this.applyTheme();
    this.buildShell();
    this.buildDialogs();
    this.connectPort();
  }

  /* ----------------------------- Theme ----------------------------- */

  applyTheme() {
    const prefersDark = window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? true;
    const resolved = this.theme === "system" ? (prefersDark ? "dark" : "light") : this.theme;
    document.documentElement.dataset.theme = resolved;
    if (window.matchMedia) {
      window.matchMedia("(prefers-color-scheme: dark)").removeEventListener?.("change", this.onSystemTheme);
      window.matchMedia("(prefers-color-scheme: dark)").addEventListener?.("change", this.onSystemTheme);
    }
  }

  onSystemTheme = () => {
    if (this.theme === "system") this.applyTheme();
  };

  cycleTheme() {
    const order = ["system", "dark", "light"];
    this.theme = order[(order.indexOf(this.theme) + 1) % order.length];
    writeText(THEME_STORE, this.theme);
    this.applyTheme();
    this.updateHeader();
  }

  /* ----------------------------- Shell ----------------------------- */

  buildShell() {
    clear(this.root);
    this.root.setAttribute("aria-busy", "false");
    this.root.className = "sp-app";

    this.brandLogo = h("div", { class: "sp-logo", "aria-hidden": "true" }, "CS");
    this.connBadge = h("span", { class: "cs-badge sp-connection-badge", id: "connection-badge" });
    this.themeButton = iconButton({ iconName: "monitor", label: "Change theme", title: "Theme", onClick: () => this.cycleTheme() });
    this.openStudioButton = iconButton({
      iconName: "external",
      label: "Open Studio",
      title: "Open Studio workspace in a new tab",
      onClick: () => this.openStudio(),
    });
    const brandRow = h(
      "div",
      { class: "sp-brand-row" },
      h("div", { class: "sp-brand" }, this.brandLogo, h("div", { class: "sp-brand-name" }, "Component Studio")),
      this.connBadge,
      this.themeButton,
      this.openStudioButton,
    );

    this.targetDot = h("span", { class: "sp-target-dot is-idle" });
    this.targetTitle = h("span", { class: "sp-target-title" }, "No target tab");
    this.targetUrl = h("span", { class: "sp-target-url" }, "Open a web page to begin");
    this.retargetButton = iconButton({
      iconName: "swap",
      label: "Retarget to the active tab",
      title: "Retarget to the active tab",
      onClick: () => this.retarget(),
      variant: "ghost",
    });
    const targetRow = h(
      "div",
      { class: "sp-target-row" },
      this.targetDot,
      h("div", { class: "sp-target-text" }, this.targetTitle, this.targetUrl),
      this.retargetButton,
    );

    this.pickButton = actionButton({ label: "Pick element", iconName: "picker", variant: "primary", onClick: () => this.togglePicking() });
    this.pickButton.classList.add("sp-pick-btn");
    const pickRow = h("div", { class: "sp-pick-row" }, this.pickButton);
    this.header = h("header", { class: "sp-header" }, brandRow, targetRow, pickRow);

    this.pickerBanner = h("div", { class: "sp-picker-banner", hidden: true });
    this.bannerHost = h("div", { class: "sp-banners" });
    this.main = h("main", { class: "sp-main", id: "main", tabindex: "-1" });
    this.toast = h("div", { class: "sp-toast", role: "status", "aria-live": "polite", hidden: true });
    this.root.append(this.header, this.pickerBanner, this.bannerHost, this.main, this.toast);
    this.updateHeader();
  }

  buildDialogs() {
    this.captureDialog = h("dialog", { class: "cs-dialog sp-dialog", id: "capture-dialog", "aria-labelledby": "capture-title" });
    this.confirmDialog = h("dialog", { class: "cs-dialog sp-dialog", id: "confirm-dialog", "aria-labelledby": "confirm-title" });
    this.diagDialog = h("dialog", { class: "cs-dialog sp-dialog", id: "diag-dialog", "aria-labelledby": "diag-title" });
    document.body.append(this.captureDialog, this.confirmDialog, this.diagDialog);
    this.captureDialog.addEventListener("cancel", () => {
      this.capture.open = false;
    });
    this.captureDialog.addEventListener("close", () => {
      this.capture.open = false;
    });
    this.confirmDialog.addEventListener("close", () => {
      this.confirmAction = null;
    });
  }

  /* ----------------------------- Port ----------------------------- */

  connectPort() {
    this.clearReconnect();
    try {
      this.port = chrome.runtime.connect({ name: "cs-sidebar" });
    } catch {
      this.port = null;
      this.scheduleReconnect();
      return;
    }
    this.portState = "connecting";
    this.port.onMessage.addListener((message) => this.onPortMessage(message));
    this.port.onDisconnect.addListener(() => {
      const lastError = chrome.runtime.lastError;
      void lastError;
      this.port = null;
      for (const entry of this.pendingRequests.values()) {
        clearTimeout(entry.timer);
        entry.reject({ code: "DISCONNECTED", message: "The extension connection closed. Reconnecting…" });
      }
      this.pendingRequests.clear();
      this.live.inFlight = null;
      if (this.destroyed) return;
      this.portState = "reconnecting";
      this.updateHeader();
      this.scheduleReconnect();
    });
    this.request("sidebar.ready", {}, 25000)
      .then((data) => {
        this.portState = "connected";
        this.reconnectAttempt = 0;
        this.applyReady(data);
      })
      .catch((error) => {
        if (this.portState === "reconnecting") return;
        this.setBanner("warn", error?.message || "Could not load the sidebar state. Retrying…", [{ label: "Retry", onClick: () => this.reconnectNow() }]);
      });
  }

  scheduleReconnect() {
    if (this.destroyed || this.reconnectTimer) return;
    const delay = Math.min(5000, 350 * 2 ** Math.min(4, this.reconnectAttempt));
    this.reconnectAttempt += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connectPort();
    }, delay);
  }

  clearReconnect() {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
  }

  reconnectNow() {
    this.clearReconnect();
    if (this.port) {
      try {
        this.port.disconnect();
      } catch {
        /* ignore */
      }
    }
    this.portState = "connecting";
    this.connectPort();
  }

  request(type, payload = {}, timeoutMs = 20000) {
    return new Promise((resolve, reject) => {
      if (!this.port) {
        reject({ code: "DISCONNECTED", message: "The extension worker is not connected yet." });
        return;
      }
      const requestId = `sb-${++this.requestCounter}-${Date.now()}`;
      const timer = setTimeout(() => {
        this.pendingRequests.delete(requestId);
        reject({ code: "TIMEOUT", message: "The operation took too long. Try again." });
      }, timeoutMs);
      this.pendingRequests.set(requestId, { resolve, reject, timer, type });
      try {
        this.port.postMessage({ type, payload, requestId });
      } catch (error) {
        clearTimeout(timer);
        this.pendingRequests.delete(requestId);
        reject({ code: "DISCONNECTED", message: error?.message || "Could not send the request." });
      }
    });
  }

  onPortMessage(message) {
    if (!message || typeof message !== "object") return;
    if (message.kind === "response") {
      const pending = this.pendingRequests.get(message.requestId);
      if (!pending) return;
      clearTimeout(pending.timer);
      this.pendingRequests.delete(message.requestId);
      if (pending.type === "sidebar.ready" && message.ok && this.portState !== "connected") {
        this.portState = "connected";
        this.reconnectAttempt = 0;
      }
      if (message.ok) pending.resolve(message.data);
      else pending.reject(message.error || { code: "INTERNAL", message: "The request failed." });
      return;
    }
    if (message.kind === "event") this.onEvent(message.name, message.data ?? {});
  }

  onEvent(name, data) {
    switch (name) {
      case "state":
        this.onStateEvent(data);
        break;
      case "inspect":
        this.onInspectEvent(data);
        break;
      case "pickerCancelled":
        this.picking = false;
        this.updateHeader();
        this.updatePickerBanner();
        break;
      case "error":
        this.setBanner("error", data.message || "An operation failed.", []);
        break;
      default:
        break;
    }
  }

  applyReady(data) {
    this.state = data.state;
    this.inspect = data.inspect || null;
    this.portState = "connected";
    this.reconnectAttempt = 0;
    if (this.inspect) {
      this.wasSuspended = Boolean(this.state.session?.suspended);
      if (!this._initialized) this.activeTab = "design";
    }
    this._initialized = true;
    this.refreshAll();
    if (data.inspect === null && this.state.session) {
      this.setBanner("warn", "A live selection exists, but its inspector data could not be read. Pick the element again to recover.", []);
    }
  }

  onInspectEvent(data) {
    this.inspect = data.inspect || null;
    this.picking = false;
    this.pendingTab = null;
    if (this.state.session && data.session) {
      this.state.session.revision = data.session.revision ?? this.state.session.revision;
      this.state.session.sessionId = data.session.sessionId ?? this.state.session.sessionId;
    }
    this.activeTab = "design";
    this.search = "";
    this.editedOnly = false;
    this.inspectQuery = "";
    this.inspectView = "declared";
    this.pagePalette = null;
    this.advanced = { property: "", value: "", priority: "normal", error: "" };
    this.wasSuspended = Boolean(this.state.session?.suspended);
    this.setBanner(null);
    this.refreshAll();
  }

  onStateEvent(state) {
    const previousSession = this.state.session;
    this.state = state;
    if (state.paired && this.banner?.clearOnPair) this.banner = null;
    const session = state.session;
    if (!session) {
      this.picking = Boolean(state.picking) || this.picking;
      if (this.inspect) {
        this.inspect = null;
        this.refreshAll();
        return;
      }
      this.updateHeader();
      this.updatePickerBanner();
      this.renderBanners();
      this.renderMain();
      return;
    }
    if (!this.inspect) {
      this.request("sidebar.ready", {}, 15000)
        .then((data) => {
          this.state = data.state;
          this.inspect = data.inspect || null;
          this.wasSuspended = Boolean(this.state.session?.suspended);
          this.refreshAll();
        })
        .catch((error) => this.setBanner("error", error?.message || "Could not reload the inspector.", []));
      return;
    }
    const suspended = Boolean(session.suspended);
    if (!previousSession || suspended !== this.wasSuspended || previousSession.sessionId !== session.sessionId) {
      this.wasSuspended = suspended;
      this.refreshAll();
      return;
    }
    this.refreshDynamic();
  }

  refreshAll() {
    this.updateHeader();
    this.updatePickerBanner();
    if (this.inspect && this.state.session) {
      this.picking = false;
      this.renderMain();
    } else {
      this.renderMain();
    }
    this.renderBanners();
  }

  refreshDynamic() {
    this.updateHeader();
    this.updatePickerBanner();
    this.renderBanners();
    this.updateDock();
    this.updateLiveIndicators();
    this.syncFromState();
    this.updateRecovery();
    const session = this.state.session;
    if (session && this.activeTab === "changes") this.renderTabBody();
    if (session && this.activeTab === "inspect" && this.inspectView === "pending") this.renderTabBody();
  }

  /* ----------------------------- Header and banners ----------------------------- */

  updateHeader() {
    const session = this.state.session;
    const target = session ? { title: session.pageTitle || "Untitled page", url: session.pageUrl || "URL unavailable" } : this.state.target;
    if (target) {
      this.targetTitle.textContent = target.title || "Untitled tab";
      this.targetUrl.textContent = target.url || "URL unavailable (use Pick to grant access)";
      this.targetDot.classList.remove("is-idle");
    } else {
      this.targetTitle.textContent = "No target tab";
      this.targetUrl.textContent = "Open a web page, then choose Pick element";
      this.targetDot.classList.add("is-idle");
    }
    let label = "No selection";
    let badgeClass = "cs-badge";
    if (this.portState !== "connected") {
      label = this.portState === "reconnecting" ? "Reconnecting…" : "Connecting…";
      badgeClass = "cs-badge cs-badge-warning";
    } else if (session?.suspended) {
      label = "Live · paused";
      badgeClass = "cs-badge cs-badge-warning";
    } else if (session && this.state.paired) {
      label = "Live · paired";
      badgeClass = "cs-badge cs-badge-success";
    } else if (session) {
      label = "Live · not paired";
      badgeClass = "cs-badge cs-badge-accent";
    }
    this.connBadge.className = `${badgeClass} sp-connection-badge`;
    this.connBadge.textContent = label;
    this.connBadge.title = session ? `Revision ${session.revision}` : "Pick an element to start a live session";

    const disconnected = this.portState === "reconnecting" || this.portState === "connecting";
    this.pickButton.disabled = disconnected;
    this.pickButton.classList.toggle("is-picking", this.picking);
    clear(this.pickButton);
    this.pickButton.innerHTML = `${icon(this.picking ? "close" : "picker", 15)}<span>${this.picking ? "Cancel picking" : "Pick element"}</span>`;
    this.pickButton.setAttribute("aria-pressed", String(this.picking));
    this.pickButton.title = this.picking ? "Stop picking and keep the page unchanged" : "Pick an element on the target page";
    this.retargetButton.disabled = disconnected || this.picking;
    this.openStudioButton.disabled = disconnected;
    const themeIcon = this.theme === "system" ? "monitor" : this.theme === "dark" ? "moon" : "sun";
    this.themeButton.innerHTML = icon(themeIcon, 16);
    this.themeButton.title = `Theme: ${this.theme}. Click for next.`;
    this.themeButton.setAttribute("aria-label", `Theme: ${this.theme}. Change theme.`);
  }

  updateLiveIndicators() {
    const session = this.state.session;
    if (this.liveRevisionBadge && session) this.liveRevisionBadge.textContent = `Live rev ${session.revision}`;
    const count = Object.keys(session?.values ?? {}).length;
    const changesButton = (this.tabButtons ?? []).find((button) => button.dataset.tab === "changes");
    if (changesButton) {
      let badge = changesButton.querySelector(".cs-tab-count");
      if (count > 0 && !badge) {
        badge = h("span", { class: "cs-tab-count" });
        changesButton.appendChild(badge);
      }
      if (badge) {
        badge.textContent = String(count);
        if (count === 0) badge.remove();
      }
    }
  }

  updatePickerBanner() {
    this.pickerBanner.hidden = !this.picking;
    if (!this.picking) return;
    const target = this.state.session ? { title: this.state.session.pageTitle, url: this.state.session.pageUrl } : this.state.target;
    clear(this.pickerBanner);
    this.pickerBanner.append(
      h("span", { html: icon("picker", 15) }),
      h(
        "span",
        null,
        `Picking on “${target?.title || "the target page"}”. Hover the page, then click an element. Arrow keys move · Enter picks · Esc cancels.`,
      ),
    );
  }

  setBanner(type, message, actions = [], extra = {}) {
    this.banner = message ? { type: type || "info", message, actions, ...extra } : null;
    this.renderBanners();
  }

  renderBanners() {
    clear(this.bannerHost);
    const blocks = [];
    if (this.banner) blocks.push({ ...this.banner, dismissible: true });
    const session = this.state.session;
    const conflicts = session?.conflicts ?? [];
    if (conflicts.length) {
      blocks.push({
        type: "warn",
        message: `The page changed ${conflicts.length === 1 ? `“${conflicts[0].property}”` : `${conflicts.length} Studio-owned properties`}. Studio preserved the site's newer value and released its override.`,
        actions: [],
        dismissible: false,
      });
    }
    const pending = this.state.pendingTransfer;
    if (pending && pending.status === "pending") {
      blocks.push({
        type: "info",
        message: `Transfer pending for “${pending.root}” (${formatBytes(pending.bytes)}). Open Studio to finish delivery. It expires in ${Math.max(1, Math.ceil(pending.expiresInMs / 60000))} min.`,
        actions: [{ label: "Cancel transfer", onClick: () => this.cancelTransfer() }],
        dismissible: false,
      });
    }
    if (this.portState === "reconnecting") {
      blocks.unshift({
        type: "warn",
        message: "The extension worker restarted. Reconnecting to your live session…",
        actions: [{ label: "Retry now", onClick: () => this.reconnectNow() }],
        dismissible: false,
      });
    }
    for (const block of blocks) {
      const body = h(
        "div",
        { class: "sp-banner-body" },
        h("span", null, block.message),
        block.actions?.length
          ? h(
              "div",
              { class: "sp-banner-actions" },
              ...block.actions.map((action) => {
                const button = actionButton({ label: action.label, variant: "ghost", onClick: action.onClick });
                button.classList.add("cs-btn-sm");
                return button;
              }),
            )
          : null,
      );
      const row = h(
        "div",
        { class: `sp-banner is-${block.type}`, role: block.type === "error" ? "alert" : "status" },
        h("span", { html: icon(block.type === "error" ? "alert" : block.type === "warn" ? "alert" : block.type === "success" ? "check" : "info", 15) }),
        body,
      );
      if (block.dismissible)
        row.append(
          iconButton({
            iconName: "close",
            label: "Dismiss message",
            title: "Dismiss",
            variant: "ghost",
            onClick: () => this.setBanner(null),
            dataset: { role: "dismiss" },
          }),
        );
      this.bannerHost.appendChild(row);
    }
  }

  showToast(message, type = "info") {
    if (this.toastTimer) clearTimeout(this.toastTimer);
    clear(this.toast);
    this.toast.className = `sp-toast ${type === "error" ? "is-error" : ""}`;
    this.toast.hidden = false;
    this.toast.append(h("span", { html: icon(type === "error" ? "alert" : "check", 15) }), h("span", null, message));
    this.toastTimer = setTimeout(() => {
      this.toast.hidden = true;
    }, 4200);
  }

  /* ----------------------------- Main layout ----------------------------- */

  renderMain() {
    clear(this.main);
    this.controls = new Map();
    this.flexPreviews = [];
    this.fontSample = null;
    this.spacingBox = null;
    this.dom = null;
    this.liveRevisionBadge = null;
    if (!this.inspect || !this.state.session) {
      renderEmptyState(this);
      this.updateDock?.();
      return;
    }
    renderSelectionMain(this);
    this.updateDock();
  }

  setTab(tab) {
    if (!this.inspect || !this.state.session) return;
    this.activeTab = tab;
    for (const button of this.tabButtons ?? []) {
      const selected = button.dataset.tab === tab;
      button.setAttribute("aria-selected", String(selected));
      button.tabIndex = selected ? 0 : -1;
    }
    this.renderTabBody();
  }

  renderTabBody() {
    if (!this.tabBody) return;
    this.controls = new Map();
    this.flexPreviews = [];
    this.fontSample = null;
    clear(this.tabBody);
    this.tabBody.className = "sp-tab-body";
    this.tabBody.dataset.tab = this.activeTab;
    this.tabInitialized?.delete?.(this.activeTab);
    const loader = this.tabRenderers?.[this.activeTab];
    if (loader) loader(this, this.tabBody);
  }

  /* ----------------------------- Dock actions ----------------------------- */

  updateDock() {
    if (!this.dom?.undoBtn) return;
    const session = this.state.session;
    const hasSession = Boolean(session);
    const values = Object.values(session?.values ?? {});
    const ownedCount = values.filter((entry) => entry.owned).length;
    this.dom.undoBtn.disabled = !hasSession || !this.state.canUndo || Boolean(session?.suspended);
    this.dom.redoBtn.disabled = !hasSession || !this.state.canRedo || Boolean(session?.suspended);
    this.dom.holdBtn.disabled = !hasSession || Boolean(session?.suspended) || ownedCount === 0;
    this.dom.compareBtn.disabled = !hasSession || Boolean(session?.suspended) || ownedCount === 0;
    this.dom.revertBtn.disabled = !hasSession;
    this.dom.sendBtn.disabled = !hasSession || Boolean(session?.suspended);
    this.dom.sendBtn.title = !hasSession
      ? "Pick an element first"
      : session?.suspended
        ? "Reselect the element before sending"
        : "Review and approve a sanitized component snapshot";
    this.dom.connectBtn.disabled = !hasSession || Boolean(session?.suspended) || this.portState !== "connected";
    this.dom.connectBtn.title = !hasSession
      ? "Pick an element first"
      : session?.suspended
        ? "Reselect the element before pairing"
        : this.state.paired
          ? "Reconnect this workspace tab to the live session"
          : "Pair the open Studio workspace with this live session";
    this.dom.holdBtn.setAttribute("aria-pressed", String(this.holding));
    this.dom.compareBtn.setAttribute("aria-pressed", String(this.comparing));
    this.dom.compareBtn.classList.toggle("cs-btn-active", this.comparing);
    this.dom.holdBtn.classList.toggle("cs-btn-active", this.holding);
  }

  async runCommand(type) {
    try {
      const data = await this.request(type, {});
      if (this.state.session) {
        this.state.session = { ...this.state.session, ...data.state, revision: data.revision ?? data.state?.revision ?? this.state.session.revision };
      }
      this.refreshDynamic();
    } catch (error) {
      this.setBanner("error", error?.message || "The command failed.", []);
    }
  }

  async undo() {
    await this.stopCompareIfNeeded();
    await this.runCommand("command.undo");
  }

  async redo() {
    await this.stopCompareIfNeeded();
    await this.runCommand("command.redo");
  }

  /* ----------------------------- Compare ----------------------------- */

  async stopCompareIfNeeded() {
    if (!this.comparing && !this.holding) return;
    this.comparing = false;
    this.holding = false;
    this.updateDock();
    try {
      await this.request("compare.set", { active: false });
    } catch {
      // The next edit will also end comparison in the content script.
    }
  }

  async toggleCompare() {
    if (this.comparing || this.holding) {
      await this.stopCompareIfNeeded();
      return;
    }
    await this.setCompare(true);
    if (this.comparing) this.comparing = false;
  }

  async setCompare(active) {
    if (!this.state.session) return;
    try {
      await this.request("compare.set", { active });
    } catch (error) {
      this.comparing = false;
      this.holding = false;
      this.updateDock();
      this.setBanner("error", error?.message || "Comparison is not available.", []);
    }
  }

  onCompareToggle() {
    if (this.comparing || this.holding) {
      this.comparing = false;
      this.holding = false;
      this.updateDock();
      this.request("compare.set", { active: false }).catch(() => {});
      return;
    }
    this.comparing = true;
    this.updateDock();
    this.request("compare.set", { active: true }).catch((error) => {
      this.comparing = false;
      this.updateDock();
      this.setBanner("error", error?.message || "Comparison is not available.", []);
    });
  }

  async beginHold() {
    if (this.holding || !this.state.session || this.dom?.holdBtn?.disabled) return;
    this.holding = true;
    this.updateDock();
    try {
      await this.request("compare.set", { active: true });
    } catch (error) {
      this.holding = false;
      this.updateDock();
      this.setBanner("error", error?.message || "Comparison is not available.", []);
    }
  }

  async endHold() {
    if (!this.holding) return;
    this.holding = false;
    this.updateDock();
    try {
      await this.request("compare.set", { active: false });
    } catch {
      // Content also restores comparison when needed.
    }
  }

  /* ----------------------------- Picking and target ----------------------------- */

  async togglePicking() {
    if (this.picking) {
      this.picking = false;
      this.updateHeader();
      this.updatePickerBanner();
      this.request("picker.cancel", {}).catch(() => {});
      return;
    }
    await this.stopCompareIfNeeded();
    try {
      const result = await this.request("picker.start", {});
      this.picking = true;
      this.pendingTab = result.target ?? null;
      if (result.state) {
        this.state = { ...this.state, ...result.state, session: null };
        this.inspect = null;
      }
      this.activeTab = "design";
      this.refreshAll();
    } catch (error) {
      this.setBanner("error", error?.message || "Could not start picking.", error?.details?.reason ? [] : []);
    }
  }

  async cancelPicking() {
    if (!this.picking) return;
    this.picking = false;
    this.updateHeader();
    this.updatePickerBanner();
    try {
      await this.request("picker.cancel", {});
    } catch {
      // Picker is already canceled in the page.
    }
  }

  async retarget() {
    if (this.picking) await this.cancelPicking();
    await this.stopCompareIfNeeded();
    try {
      const result = await this.request("target.retarget", {});
      this.state = result.state;
      this.inspect = null;
      this.setBanner(null);
      this.refreshAll();
    } catch (error) {
      this.setBanner("error", error?.message || "Could not retarget.", []);
    }
  }

  async selectAncestor(levels) {
    if (!this.state.session) return;
    await this.stopCompareIfNeeded();
    try {
      await this.request("selection.ancestor", { levels });
    } catch (error) {
      this.setBanner("error", error?.message || "That ancestor is not available.", []);
    }
  }

  async selectRelative(direction) {
    if (!this.state.session) return;
    await this.stopCompareIfNeeded();
    try {
      await this.request("selection.relative", { direction });
    } catch (error) {
      this.setBanner("error", error?.message || "No element exists in that direction.", []);
    }
  }

  async reselectCandidate() {
    const candidate = this.state.session?.candidate;
    if (!candidate?.unique) return;
    try {
      await this.request("selection.reselect", { selector: candidate.selector });
    } catch (error) {
      this.setBanner("error", error?.message || "Could not reselect the candidate.", []);
    }
  }

  async openStudio() {
    try {
      await this.request("open.studio", {});
      this.showToast("Studio opened in a new browser tab.");
    } catch (error) {
      this.setBanner("error", error?.message || "Could not open Studio.", []);
    }
  }

  async connectWorkspace() {
    try {
      const result = await this.request("connect.workspace", {}, 20000);
      if (result?.mode === "existing") {
        const target = result.workspace?.url || "the open workspace tab";
        this.setBanner("success", `Paired with ${target}. Style edits now stay in sync in both directions.`, [], { clearOnPair: true });
      } else {
        this.showToast("Studio opened in a new tab and will pair with this session.");
      }
    } catch (error) {
      this.setBanner("error", error?.message || "Could not connect the workspace.", []);
    }
  }

  async cancelTransfer() {
    try {
      const result = await this.request("transfer.cancel", {});
      if (result.state) this.state = result.state;
      this.setBanner(null);
      this.refreshDynamic();
      this.showToast("Pending transfer canceled. Nothing was sent.");
    } catch (error) {
      this.setBanner("error", error?.message || "Could not cancel the transfer.", []);
    }
  }

  /* ----------------------------- Control state ----------------------------- */

  baselineForDefinition(definition) {
    if (!this.inspect) return "";
    if (definition.css.startsWith("--")) {
      return this.inspect.variables?.find((variable) => variable.name === definition.css)?.value ?? "";
    }
    return this.inspect.declared?.[definition.key] ?? this.inspect.computed?.[definition.key] ?? "";
  }

  currentValueForDefinition(definition) {
    const entry = this.state.session?.values?.[definition.css];
    if (entry) return entry.value ?? entry.computedValue ?? this.baselineForDefinition(definition);
    return this.baselineForDefinition(definition);
  }

  controlMeta(definition) {
    const entry = this.state.session?.values?.[definition.css];
    const origins = this.inspect?.origins?.[definition.key];
    const priority = entry?.priority ?? this.priorities[definition.css] ?? "normal";
    if (entry?.external) {
      return {
        origin: "inline",
        originLabel: "Site",
        modified: false,
        previousValue: null,
        priority,
        originTitle: "The page changed this property during the live session. Studio preserved it.",
      };
    }
    if (entry?.owned) {
      const previous = definition.css.startsWith("--")
        ? this.inspect?.variables?.find((variable) => variable.name === definition.css)?.value
        : this.inspect?.computed?.[definition.key];
      return {
        origin: "inline",
        originLabel: priority === "important" ? "Live · !important" : "Live",
        modified: true,
        previousValue: previous,
        priority,
        originTitle: priority === "important" ? "Studio inline override with !important" : "Studio inline override on this element",
      };
    }
    if (origins?.origin === "inline")
      return {
        origin: "inline",
        originLabel: "Inline",
        modified: false,
        previousValue: null,
        priority,
        originTitle: "Authored inline style on the source element",
      };
    if (origins?.origin === "rule")
      return {
        origin: "declared",
        originLabel: "Declared",
        modified: false,
        previousValue: null,
        priority,
        originTitle: `${origins.selector || "rule"} · ${origins.source || ""}`,
      };
    if (origins?.origin === "inherited")
      return {
        origin: "inherited",
        originLabel: "Inherited",
        modified: false,
        previousValue: null,
        priority,
        originTitle: "Inherited from the parent element",
      };
    return {
      origin: "computed",
      originLabel: "Computed",
      modified: false,
      previousValue: null,
      priority,
      originTitle: "Resolved by getComputedStyle; no authored declaration was found",
    };
  }

  controlContext(definition) {
    const inspect = this.inspect;
    const isBackground = definition.css === "background-color";
    const bgSource = isBackground
      ? inspect?.parentContext
        ? { backgroundColor: inspect.parentContext.backgroundColor, backgroundImage: inspect.parentContext.backgroundImage }
        : null
      : { backgroundColor: inspect?.computed.backgroundColor, backgroundImage: inspect?.computed.backgroundImage };
    return {
      doc: document,
      palette: inspect?.palette,
      refs: { rootFontSize: inspect?.page?.rootFontSize ?? 16, parentFontSize: inspect?.page?.parentFontSize ?? 16 },
      getRecentColors: () => readJson(RECENT_STORE, []),
      addRecentColor: (value) => {
        const list = readJson(RECENT_STORE, []).filter((item) => item !== value);
        list.push(value);
        writeJson(RECENT_STORE, list.slice(-12));
      },
      getSwatches: () => readJson(SWATCH_STORE, []),
      addSwatch: (value) => {
        const list = readJson(SWATCH_STORE, []).filter((item) => item !== value);
        list.push(value);
        writeJson(SWATCH_STORE, list.slice(-24));
        this.showToast("Color saved to swatches.");
      },
      getBackgroundColor: () => bgSource?.backgroundColor ?? "",
      contrastCertainty: () => {
        if (!bgSource) return { certain: false, reason: "the parent background is unknown" };
        if (Number(inspect?.computed.opacity ?? 1) < 1) return { certain: false, reason: "opacity affects the result" };
        if (bgSource.backgroundImage && bgSource.backgroundImage !== "none") return { certain: false, reason: "the background uses an image or gradient" };
        if (/rgba?\([^)]*\/\s*0?\.\d+|rgba\([^)]*,\s*0?\.\d+\s*\)/.test(bgSource.backgroundColor || ""))
          return { certain: false, reason: "the background is translucent" };
        return { certain: true, reason: "" };
      },
    };
  }

  currentFlexValues() {
    const values = {};
    for (const key of ["flexDirection", "flexWrap", "justifyContent", "alignItems"]) {
      const def = PROPERTY_BY_KEY[key];
      values[key] = this.currentValueForDefinition(def);
    }
    return values;
  }

  async handleControlChange(propKey, value, options = {}) {
    const definition = PROPERTY_BY_KEY[propKey];
    const property = options.property || definition?.css;
    if (!property) return;
    const control = this.controls.get(property) || null;
    await this.stopCompareIfNeeded();
    if (control) control.setError(null);
    const priority = this.priorities[property] || "normal";
    const change = { property, value };
    if (priority === "important") change.priority = "important";
    if (control && control.definition.type === "color") {
      const context = control.context;
      context.addRecentColor?.(value);
    }
    this.queueLive(change, { control, coalesceKey: options.coalesceKey });
  }

  async handleResetKey(propKey, control) {
    const property = control?.definition?.css || PROPERTY_BY_KEY[propKey]?.css;
    if (!property) return;
    await this.stopCompareIfNeeded();
    control?.setError(null);
    delete this.priorities[property];
    this.queueLive({ property, remove: true }, { control });
  }

  syncControlPriority(property, priority) {
    if (priority === "important") this.priorities[property] = "important";
    else delete this.priorities[property];
  }

  makeControl(definition, idPrefix = "sb") {
    const control = createPropertyField({
      definition,
      value: this.currentValueForDefinition(definition),
      meta: this.controlMeta(definition),
      context: this.controlContext(definition),
      onChange: (key, value, options) => this.handleControlChange(key, value, options),
      onReset: (key, instance) => this.handleResetKey(key, instance),
      id: `${idPrefix}-${definition.css.replace(/[^a-zA-Z0-9_-]/g, "-")}`,
    });
    this.controls.set(definition.css, control);
    return control;
  }

  /* ----------------------------- Live sync queue ----------------------------- */

  queueLive(change, options = {}) {
    const property = change.property;
    const existing = this.state.session?.values?.[property];
    if (change.remove) {
      if (!existing?.owned) return;
    } else if (existing?.owned && existing.value === change.value && (existing.priority || "normal") === (change.priority || "normal")) {
      return;
    }
    this.live.pending.set(property, { ...change, _control: options.control ?? null });
    this.pumpLive();
  }

  pumpLive() {
    if (this.live.inFlight || !this.port || this.portState !== "connected") return;
    if (!this.state.session) return;
    const batch = Array.from(this.live.pending.values());
    if (batch.length === 0) return;
    this.live.pending.clear();
    const token = Symbol("live");
    this.live.inFlight = token;
    const changes = batch.map(({ _control, ...change }) => change);
    const baseRevision = this.state.session.revision;
    this.request("apply.request", { baseRevision, changes }, 16000)
      .then((result) => {
        if (this.live.inFlight === token) this.live.inFlight = null;
        if (this.state.session) {
          this.state.session = { ...this.state.session, revision: result.revision, values: result.state.values, conflicts: result.state.conflicts };
        }
        this.renderBanners();
        this.syncFromState();
        this.updateDock();
        this.updateHeader();
        this.updateLiveIndicators();
        if (this.activeTab === "changes") this.renderTabBody();
        this.pumpLive();
      })
      .catch((error) => {
        if (this.live.inFlight === token) this.live.inFlight = null;
        this.handleLiveError(error, batch);
        this.pumpLive();
      });
  }

  handleLiveError(error, batch) {
    const code = error?.code;
    if (code === "STALE_REVISION") {
      const details = error.details ?? {};
      if (details.state && this.state.session) {
        this.state.session = {
          ...this.state.session,
          revision: details.state.revision,
          values: details.state.values ?? this.state.session.values,
          conflicts: details.state.conflicts ?? this.state.session.conflicts,
        };
      }
      this.live.pending.clear();
      this.syncFromState();
      this.updateDock();
      this.setBanner("warn", `${error.message || "Another edit moved the component."} The live value is shown now. Edit again to apply your change.`, []);
      return;
    }
    if (code === "STYLE_BLOCKED") {
      const details = error.details ?? {};
      const control = this.controls.get(details.property) || batch[0]?._control || null;
      const message = `A stronger rule prevents “${details.property}” from changing. It currently computes as ${details.computedValue || "unset"}.`;
      if (control && details.canForce) {
        control.setError(message, "Apply with priority", () => {
          this.syncControlPriority(details.property, "important");
          control.setError(null);
          const change = { property: details.property, value: details.requested, priority: "important" };
          this.queueLive(change, { control });
        });
      } else {
        this.setBanner(
          "error",
          message,
          details.canForce
            ? [
                {
                  label: "Apply with priority",
                  onClick: () => {
                    this.syncControlPriority(details.property, "important");
                    this.queueLive({ property: details.property, value: details.requested, priority: "important" }, {});
                  },
                },
              ]
            : [],
        );
      }
      return;
    }
    if (["TARGET_SUSPENDED", "TARGET_LOST", "NO_SESSION"].includes(code)) {
      this.setBanner("error", error?.message || "The live target is no longer available. Pick the element again.", []);
      this.request("sidebar.ready", {}, 12000)
        .then((data) => {
          this.state = data.state;
          if (data.inspect) this.inspect = data.inspect;
          this.refreshAll();
        })
        .catch(() => {});
      return;
    }
    this.setBanner("error", error?.message || "The change could not be applied.", []);
  }

  syncFromState() {
    if (!this.inspect) return;
    const values = this.state.session?.values ?? {};
    for (const [property, control] of this.controls) {
      const definition = control.definition;
      const entry = values[property];
      const value = entry ? (entry.value ?? entry.computedValue ?? "") : this.baselineForDefinition(definition);
      if (entry?.owned) this.priorities[property] = entry.priority || "normal";
      else delete this.priorities[property];
      control.setValue(value, this.controlMeta(definition));
    }
    const flex = this.currentFlexValues();
    for (const preview of this.flexPreviews) preview.set(flex);
    if (this.spacingBox) {
      const margins = {};
      const paddings = {};
      for (const side of ["Top", "Right", "Bottom", "Left"]) {
        margins[`margin${side}`] = this.currentValueForDefinition(PROPERTY_BY_KEY[`margin${side}`]);
        paddings[`padding${side}`] = this.currentValueForDefinition(PROPERTY_BY_KEY[`padding${side}`]);
      }
      this.spacingBox.setValues(margins, paddings);
    }
    this.updateFontSample();
  }

  updateFontSample() {
    if (!this.fontSample) return;
    const read = (key) => {
      const def = PROPERTY_BY_KEY[key];
      return this.currentValueForDefinition(def);
    };
    const sample = this.fontSample;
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
    sample.style.textDecorationStyle = read("textDecorationStyle");
    sample.style.whiteSpace = "normal";
  }

  /* ----------------------------- Revert / disconnect ----------------------------- */

  openConfirm({ title, message, confirmLabel = "Confirm", danger = true, onConfirm }) {
    clear(this.confirmDialog);
    const close = () => closeDialog(this.confirmDialog);
    const header = h(
      "div",
      { class: "cs-dialog-header" },
      h("h2", { id: "confirm-title" }, title),
      iconButton({ iconName: "close", label: "Close dialog", onClick: close }),
    );
    const body = h("div", { class: "cs-dialog-body" }, h("p", { style: { margin: "0" } }, message));
    const confirmBtn = actionButton({
      label: confirmLabel,
      variant: danger ? "danger" : "primary",
      onClick: () => {
        close();
        onConfirm();
      },
    });
    const footer = h("div", { class: "cs-dialog-footer" }, actionButton({ label: "Cancel", variant: "ghost", onClick: close }), confirmBtn);
    this.confirmDialog.append(header, body, footer);
    showDialog(this.confirmDialog);
  }

  requestRevert() {
    if (!this.state.session) return;
    const values = Object.values(this.state.session.values ?? {});
    const owned = values.filter((entry) => entry.owned).length;
    this.openConfirm({
      title: "Revert page changes?",
      message: owned
        ? `Studio will restore the original inline styles for ${owned} Studio-owned ${owned === 1 ? "property" : "properties"}, remove its overlay and markers, and end the live session. Your workspace draft is kept.`
        : "There are no Studio-owned properties. Studio will end the live session, remove its overlay and markers, and keep your workspace draft.",
      confirmLabel: "Revert page",
      danger: true,
      onConfirm: async () => {
        await this.stopCompareIfNeeded();
        try {
          const result = await this.request("command.revert", {});
          this.inspect = null;
          this.picking = false;
          this.activeTab = "design";
          this.setBanner(null);
          if (result.state) this.state = { ...this.state, ...result.state };
          this.refreshAll();
          this.showToast("Page restored. Studio removed its live session.");
        } catch (error) {
          this.setBanner("error", error?.message || "Could not revert the page.", []);
        }
      },
    });
  }

  /* ----------------------------- Capture dialog ----------------------------- */

  async openCaptureDialog() {
    if (!this.state.session || this.state.session.suspended) return;
    await this.stopCompareIfNeeded();
    this.capture = {
      open: true,
      loading: true,
      busy: false,
      error: "",
      options: { redactText: true, sampleText: "", omitExternal: true },
      preview: null,
      notice: "",
    };
    showDialog(this.captureDialog);
    this.renderCaptureDialog();
    await this.loadCapturePreview();
  }

  async loadCapturePreview() {
    this.capture.loading = true;
    this.capture.error = "";
    this.renderCaptureDialog();
    try {
      const result = await this.request("capture.prepare", { options: this.capture.options }, 45000);
      this.capture.preview = result.preview;
    } catch (error) {
      this.capture.error = error?.message || "Could not prepare the capture preview.";
      if (error?.code === "TOO_LARGE") this.capture.error = `${error.message}`;
    }
    this.capture.loading = false;
    this.renderCaptureDialog();
  }

  renderCaptureDialog() {
    const dialog = this.captureDialog;
    const state = this.capture;
    clear(dialog);
    const close = () => {
      if (state.busy) return;
      state.open = false;
      closeDialog(dialog);
    };
    const header = h(
      "div",
      { class: "cs-dialog-header" },
      h("h2", { id: "capture-title" }, "Send component to Studio"),
      iconButton({ iconName: "close", label: "Close transfer preview", onClick: close, disabled: state.busy }),
    );
    const body = h("div", { class: "cs-dialog-body" });
    const footer = h("div", { class: "cs-dialog-footer" });

    if (state.loading) {
      body.append(h("p", { style: { margin: "0", color: "var(--cs-text-muted)" } }, "Preparing a sanitized snapshot preview…"));
    } else if (state.error) {
      body.append(h("p", { class: "cs-inline-error", role: "alert" }, state.error));
      body.append(actionButton({ label: "Try again", iconName: "restart", onClick: () => this.loadCapturePreview() }));
    } else if (state.preview) {
      const { summary, snapshot } = state.preview;
      const options = state.options;
      const limit = this.state.limits?.maxCaptureBytes || 2000000;
      const stats = h(
        "div",
        { class: "sp-capture-stats" },
        h("div", { class: "sp-stat" }, h("span", null, "Root element"), h("strong", null, summary.root)),
        h("div", { class: "sp-stat" }, h("span", null, "Elements / descendants"), h("strong", null, `${summary.elements} / ${summary.descendants}`)),
        h("div", { class: "sp-stat" }, h("span", null, "CSS rules"), h("strong", null, String(summary.cssRules))),
        h("div", { class: "sp-stat" }, h("span", null, "Estimated size"), h("strong", null, `${formatBytes(summary.estimatedBytes)} / ${formatBytes(limit)}`)),
        h("div", { class: "sp-stat" }, h("span", null, "Resource references"), h("strong", null, String(summary.assets))),
        h("div", { class: "sp-stat" }, h("span", null, "Text / form redactions"), h("strong", null, `${summary.textNodes} / ${summary.formValues}`)),
      );
      body.append(stats);
      body.append(
        h(
          "div",
          { class: "sp-card" },
          h("div", { class: "sp-card-title" }, "What will leave the source tab", h("span", { class: "cs-badge cs-badge-accent" }, "Approval required")),
          h(
            "p",
            { class: "cs-field-hint", style: { margin: "0" } },
            `Selector: ${summary.selector}. Scripts, inline handlers, hidden inputs, private form values, iframes, and non-visual application state are excluded. Hovering never transfers a subtree.`,
          ),
        ),
      );
      if (summary.warnings?.length) {
        const list = h("ul", { class: "cs-field-warning", style: { margin: "0", paddingLeft: "22px", display: "block" } });
        for (const warning of summary.warnings) list.append(h("li", null, warning));
        body.append(list);
      }

      const redact = h("input", { type: "checkbox", checked: options.redactText });
      redact.addEventListener("change", () => {
        options.redactText = redact.checked;
        this.capture.notice = "Options changed. Refresh the preview to review the new snapshot.";
        this.renderCaptureDialog();
      });
      const sample = h("input", {
        type: "text",
        class: "cs-input",
        value: options.sampleText,
        placeholder: "Sample replacement text (optional)",
        "aria-label": "Sample replacement text",
        disabled: !options.redactText,
        maxlength: "80",
      });
      sample.addEventListener("input", () => {
        options.sampleText = sample.value;
        this.capture.notice = "Options changed. Refresh the preview to review the new snapshot.";
      });
      const omit = h("input", { type: "checkbox", checked: options.omitExternal });
      omit.addEventListener("change", () => {
        options.omitExternal = omit.checked;
        this.capture.notice = "Options changed. Refresh the preview to review the new snapshot.";
        this.renderCaptureDialog();
      });
      body.append(
        h(
          "div",
          { class: "sp-card", style: { display: "flex", flexDirection: "column", gap: "7px" } },
          h(
            "label",
            { class: "sp-check-row" },
            redact,
            h(
              "span",
              null,
              h("strong", null, "Redact text"),
              " — replace all text nodes with neutral sample text. Off means you reviewed and choose to keep public text.",
            ),
          ),
          sample,
          h(
            "label",
            { class: "sp-check-row" },
            omit,
            h(
              "span",
              null,
              h("strong", null, "Omit external resources"),
              " — remove remote URLs and stylesheet imports. Off keeps URLs as unresolved references; the preview never loads them.",
            ),
          ),
          this.capture.notice ? h("p", { class: "cs-field-warning", style: { margin: "0" } }, this.capture.notice) : null,
        ),
      );

      body.append(h("div", { class: "sp-preview-frame", role: "img", "aria-label": "Sanitized preview of the component that will be sent" }));
      const previewHost = body.lastChild;
      renderCapturePreview(this, previewHost, snapshot);

      if (state.notice) body.append(h("p", { class: "cs-field-hint", style: { margin: "0" } }, state.notice));
      footer.append(
        actionButton({ label: "Cancel", variant: "ghost", onClick: close, disabled: state.busy }),
        actionButton({ label: "Refresh preview", iconName: "restart", onClick: () => this.loadCapturePreview(), disabled: state.busy }),
        actionButton({
          label: state.busy ? "Preparing transfer…" : "Approve and send",
          iconName: "send",
          variant: "primary",
          disabled: state.busy,
          onClick: () => this.approveCapture(),
        }),
      );
    }
    if (state.loading || state.error || !state.preview) {
      footer.append(actionButton({ label: "Close", variant: "ghost", onClick: close, disabled: state.busy }));
    }
    dialog.append(header, body, footer);
  }

  async approveCapture() {
    if (this.capture.busy || !this.capture.preview) return;
    this.capture.busy = true;
    this.capture.notice = "Capturing the current element again with these options and validating the size limit…";
    this.renderCaptureDialog();
    try {
      const result = await this.request("capture.commit", { options: this.capture.options }, 60000);
      this.capture.busy = false;
      this.capture.open = false;
      closeDialog(this.captureDialog);
      if (result.delivery === "sent") {
        const workspace = result.workspace?.url || "the connected workspace";
        this.setBanner("success", `Approved snapshot sent to ${workspace}. Studio receives only this component.`, [], { clearOnPair: true });
      } else {
        this.setBanner("info", "Studio is opening in a new tab. The approved transfer waits for it to connect and expires in 5 minutes.", [], {
          clearOnPair: true,
        });
      }
      this.request("sidebar.ready", {}, 12000)
        .then((data) => {
          this.state = data.state;
          this.renderBanners();
          this.updateHeader();
        })
        .catch(() => {});
    } catch (error) {
      this.capture.busy = false;
      this.capture.error = "";
      this.capture.notice = "";
      this.capture.preview = null;
      this.capture.error = error?.message || "The transfer could not be approved.";
      this.renderCaptureDialog();
    }
  }

  /* ----------------------------- Diagnostics ----------------------------- */

  async openDiagnostics() {
    clear(this.diagDialog);
    const close = () => closeDialog(this.diagDialog);
    const header = h(
      "div",
      { class: "cs-dialog-header" },
      h("h2", { id: "diag-title" }, "Diagnostics"),
      iconButton({ iconName: "close", label: "Close diagnostics", onClick: close }),
    );
    const body = h("div", { class: "cs-dialog-body" }, h("p", { class: "cs-field-hint", style: { margin: "0" } }, "Loading sanitized diagnostics…"));
    const footer = h("div", { class: "cs-dialog-footer" });
    this.diagDialog.append(header, body, footer);
    showDialog(this.diagDialog);
    try {
      const data = await this.request("diagnostics", {});
      const pre = h("pre", { class: "sp-diag" }, JSON.stringify(data, null, 2));
      clear(body);
      body.append(
        h(
          "p",
          { class: "cs-field-hint", style: { margin: "0" } },
          "Diagnostics omit captured page text, raw messages, and page query strings. Review before sharing.",
        ),
        pre,
      );
      clear(footer);
      footer.append(
        actionButton({
          label: "Copy diagnostics",
          iconName: "copy",
          onClick: async () => {
            try {
              await navigator.clipboard.writeText(pre.textContent);
              this.showToast("Diagnostics copied.");
            } catch {
              this.showToast("Could not copy diagnostics.", "error");
            }
          },
        }),
        actionButton({ label: "Close", variant: "ghost", onClick: close }),
      );
    } catch (error) {
      clear(body);
      body.append(h("p", { class: "cs-inline-error" }, error?.message || "Could not load diagnostics."));
    }
  }

  /* ----------------------------- Subscriptions ----------------------------- */

  subscribeTab(tab, renderer) {
    this.tabRenderers ??= {};
    this.tabRenderers[tab] = renderer;
  }
}
