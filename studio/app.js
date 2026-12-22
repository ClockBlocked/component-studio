import {
  h,
  clear,
  icon,
  iconButton,
  actionButton,
  toast,
  openDialog,
  confirmDialog,
  promptDialog,
  downloadText,
  formatDate,
  timeAgo,
  emptyState,
} from "./ui.js";
import {
  listProjects,
  getProject,
  saveProject as storageSaveProject,
  deleteProjectById,
  clearAllProjects,
  readPref,
  writePref,
  readDraftCopy,
  clearDraftCopy,
  clearDraftCopies,
  storageInfo,
  storageNamespace,
} from "./storage.js";
import { ExtensionBridge, isExtensionId } from "./connection.js";
import { parseRoute, navigate } from "./router.js";
import {
  createProject,
  createProjectFromSnapshot,
  duplicateProject,
  prepareImportedProject,
  projectToFile,
  structuredCloneSafe,
  newProjectId,
  slugify,
  validateProject,
} from "../shared/project.js";
import { DEFAULT_LIMITS } from "../shared/constants.js";
import { createThumbnailFrame } from "./preview.js";
import { ProjectWorkspace } from "./workspace.js";

const THEME_ORDER = ["system", "light", "dark"];
const RECENT_LIMIT = 40;
const SNAPSHOT_KIND = "component-snapshot";

function formatBytes(bytes) {
  const value = Number(bytes) || 0;
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / (1024 * 1024)).toFixed(2)} MB`;
}

function sanitizeLogText(value) {
  return String(value ?? "")
    .replace(/https?:\/\/\S+/gi, "[url]")
    .replace(/\b(?:data|blob):\S+/gi, "[resource]")
    .replace(/[\r\n\t]+/g, " ")
    .slice(0, 240);
}

export class StudioApp {
  constructor({ root, config, version = "1.0.0" }) {
    this.root = root;
    this.config = { ...config, limits: { ...DEFAULT_LIMITS, ...(config?.limits || {}) } };
    this.version = version;
    this.tabId = `tab-${newProjectId()}`;
    this.themePref = THEME_ORDER.includes(readPref("theme", "system")) ? readPref("theme", "system") : "system";
    this.route = { name: "library", params: {}, query: {} };
    this.workspace = null;
    this.projects = [];
    this.library = { search: "", tab: "all", tag: "", sort: "recent" };
    this.logs = [];
    this.bridge = null;
    this.converter = null;
    this.routeToken = 0;
    this.channel = null;
    this.started = false;
    this.header = null;
    this.connChip = null;
    this.themeButton = null;
    this.diagnosticsLog = [];
    this.mediaQuery = null;
  }

  async start() {
    if (this.started) return;
    this.started = true;
    this.applyTheme(this.themePref);
    this.buildShell();
    this.setupBridge();
    this.stripHandshake();
    this.bridge.connect();

    import("./tailwind.js")
      .then((module) => {
        this.converter = module;
      })
      .catch(() => {
        this.pushLog("CONVERTER", "The utility conversion module could not be loaded.");
      });

    window.addEventListener("hashchange", () => {
      this.handleRoute();
    });
    window.addEventListener("beforeunload", () => this.onBeforeUnload());
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden" && this.workspace) {
        this.workspace.writeSafetyCopy();
        this.workspace.saveNow().catch(() => {});
      }
    });

    if (typeof BroadcastChannel !== "undefined") {
      try {
        this.channel = new BroadcastChannel("component-studio-sync");
        this.channel.onmessage = (event) => this.onChannelMessage(event.data);
      } catch {
        this.channel = null;
      }
    }
    await this.handleRoute();
  }

  /* ================================================================== */
  /* Shell, theme and header                                            */
  /* ================================================================== */

  buildShell() {
    clear(this.root);
    this.header = h("header", { class: "app-header" });
    this.main = h("main", { class: "app-main", id: "app-main", tabindex: "-1" });
    this.shell = h("div", { class: "app-shell" }, this.header, this.main);
    this.root.appendChild(this.shell);
  }

  applyTheme(preference) {
    const pref = THEME_ORDER.includes(preference) ? preference : "system";
    this.themePref = pref;
    writePref("theme", pref);
    if (!this.mediaQuery && typeof window.matchMedia === "function") {
      this.mediaQuery = window.matchMedia("(prefers-color-scheme: dark)");
      this.mediaQuery.addEventListener?.("change", () => {
        if (this.themePref === "system") this.applyTheme("system");
      });
    }
    const resolved = pref === "system" ? (this.mediaQuery?.matches ? "dark" : "light") : pref;
    document.documentElement.dataset.theme = resolved;
    document.documentElement.dataset.themePref = pref;
    if (this.themeButton) this.updateThemeButton();
  }

  cycleTheme() {
    const next = THEME_ORDER[(THEME_ORDER.indexOf(this.themePref) + 1) % THEME_ORDER.length];
    this.applyTheme(next);
    if (this.route.name === "settings") this.renderSettings(this.route);
  }

  updateThemeButton() {
    if (!this.themeButton) return;
    const label = `Theme: ${this.themePref[0].toUpperCase()}${this.themePref.slice(1)}`;
    const iconName = this.themePref === "dark" ? "moon" : this.themePref === "light" ? "sun" : "monitor";
    clear(this.themeButton);
    this.themeButton.append(h("span", { html: icon(iconName, 15) }), h("span", null, label));
    this.themeButton.setAttribute("aria-label", `${label}. Activate to change theme.`);
    this.themeButton.title = "Switch between system, light, and dark Studio themes";
  }

  syncHeader() {
    if (!this.header) return;
    const isWorkspace = this.route.name === "project" && Boolean(this.workspace);
    const workspaceRoute = this.route.name === "project";
    this.shell.classList.toggle("app-workspace-mode", workspaceRoute);
    this.header.hidden = workspaceRoute;
    this.main.classList.toggle("workspace-main", workspaceRoute);
    if (workspaceRoute) return;
    clear(this.header);
    const brand = h(
      "a",
      { class: "app-brand", href: "#/library", "aria-label": "Component Studio library" },
      h("span", { class: "app-brand-mark", html: icon("layers", 18) }),
      h("span", { class: "app-brand-text" }, h("strong", null, "Component Studio"), h("small", null, "Local visual workspace")),
    );
    const navLink = (name, label, iconName) => {
      const active = this.route.name === name;
      return h("a", {
        class: `app-nav-link ${active ? "is-active" : ""}`,
        href: `#/${name}`,
        "aria-current": active ? "page" : null,
        html: `${icon(iconName, 15)}<span>${label}</span>`,
      });
    };
    const nav = h("nav", { class: "app-nav", "aria-label": "Primary" }, navLink("library", "Library", "library"), navLink("settings", "Settings", "settings"));
    this.themeButton = actionButton({ label: "Theme", iconName: "sun", onClick: () => this.cycleTheme() });
    this.updateThemeButton();
    this.connChip = h("button", { type: "button", class: "cs-chip app-conn-chip", onClick: () => this.onConnectionChipClick() });
    this.header.append(brand, h("div", { class: "app-header-spacer" }), nav, h("div", { class: "app-header-actions" }, this.connChip, this.themeButton));
    this.updateConnectionChip();
    void isWorkspace;
  }

  connectionLabel(status) {
    if (!status.supported)
      return {
        text: "Extension unavailable",
        iconName: "alert",
        state: "unsupported",
        title: "Extension messaging is not available in this browser. Local editing, import, and export work without it.",
      };
    if (status.phase === "connecting" || status.phase === "retrying")
      return {
        text: status.phase === "retrying" ? "Extension: reconnecting…" : "Extension: connecting…",
        iconName: "restart",
        state: status.phase,
        title: "Connecting to the installed extension.",
      };
    if (status.phase === "connected" && status.paired)
      return {
        text: "Extension paired",
        iconName: "connect",
        state: "paired",
        title: "The extension is paired with this workspace. Open Settings for session details and diagnostics.",
      };
    if (status.phase === "connected")
      return {
        text: "Extension: not paired",
        iconName: "connect",
        state: "unpaired",
        title: "The extension is reachable but no paired session is active. Pick an element and click Connect workspace in the sidebar.",
      };
    if (status.phase === "idle") return { text: "Extension: idle", iconName: "connect", state: "idle", title: "The extension connection has not started." };
    if (status.phase === "error")
      return { text: "Extension: action needed", iconName: "alert", state: "error", title: status.lastError || "The extension could not be reached." };
    return { text: "Extension: disconnected", iconName: "disconnect", state: "disconnected", title: status.lastError || "The extension connection closed." };
  }

  updateConnectionChip() {
    if (!this.connChip || !this.bridge) return;
    const status = this.bridge.status();
    const info = this.connectionLabel(status);
    clear(this.connChip);
    this.connChip.dataset.state = info.state;
    this.connChip.append(h("span", { html: icon(info.iconName, 14) }), h("span", null, info.text));
    this.connChip.title = info.title;
    this.connChip.setAttribute("aria-label", `${info.text}. ${info.title}`);
  }

  onConnectionChipClick() {
    const status = this.bridge.status();
    if (status.supported && !status.connected && status.phase !== "connecting" && status.phase !== "retrying") {
      this.bridge.retry();
    } else if (this.route.name !== "settings") {
      navigate("settings");
    }
  }

  /* ================================================================== */
  /* Bridge wiring                                                      */
  /* ================================================================== */

  setupBridge() {
    this.bridge = new ExtensionBridge({
      configuredExtensionId: this.config.extensionId || "",
      onChange: (event) => this.onBridgeChange(event),
      onComponent: (snapshot, meta) => this.onComponentReceived(snapshot, meta),
      onError: (error) => this.onBridgeError(error),
      onNotice: (notice) => this.pushLog("NOTICE", notice?.message || String(notice || "")),
    });
  }

  stripHandshake() {
    const raw = String(location.hash || "").replace(/^#/, "");
    if (!raw.includes("cs-ext=")) {
      if (!location.hash) history.replaceState(null, "", `${location.pathname}${location.search}#/library`);
      return;
    }
    const params = new URLSearchParams(raw.includes("?") ? raw.slice(raw.indexOf("?") + 1) : raw);
    const extId = params.get("cs-ext");
    const action = params.get("cs-action") || "";
    if (isExtensionId(extId)) {
      const result = this.bridge.setExtensionId(extId);
      if (result.ok)
        this.pushLog("HANDSHAKE", action === "pair" ? "Extension ID received from the sidebar pair action." : "Extension ID received from the sidebar.");
    }
    // Remove the handshake fragment completely; it is setup data, not a route.
    const cleanPath = raw.includes("?") && !raw.startsWith("cs-ext=") ? `#/${raw.slice(0, raw.indexOf("?"))}` : "#/library";
    history.replaceState(null, "", `${location.pathname}${location.search}${cleanPath}`);
  }

  onBridgeChange(event) {
    this.updateConnectionChip();
    const { reason } = event;
    if (["session", "closed", "disconnected", "error", "unavailable"].includes(reason)) {
      const label = this.connectionLabel(event.status).text;
      if (this.lastLoggedConnection !== `${reason}:${event.status.phase}:${event.status.paired}`) {
        this.lastLoggedConnection = `${reason}:${event.status.phase}:${event.status.paired}`;
        this.pushLog("CONNECTION", label);
      }
    }
    if (this.workspace) {
      this.workspace.onBridgeChange(event);
      if (reason === "applied") this.workspace.onBridgeApplied(event);
    }
    if (this.route.name === "settings" && ["ready", "session", "closed", "disconnected", "error", "unavailable", "selection"].includes(reason)) {
      this.refreshSettingsConnection();
    }
  }

  onBridgeError(error) {
    this.pushLog(error?.code || "ERROR", error?.message || "The extension reported an error.");
    if (this.workspace) this.workspace.onLiveError(error);
  }

  async onComponentReceived(snapshot, meta) {
    try {
      if (!snapshot) {
        toast("The extension transfer did not contain a component snapshot.", "error", 6000);
        return;
      }
      if (this.workspace) await this.workspace.saveNow().catch(() => {});
      const base = createProjectFromSnapshot(snapshot, {});
      const project = base;
      const timestamp = new Date().toISOString();
      project.id = newProjectId();
      project.rev = 1;
      project.createdAt = timestamp;
      project.updatedAt = timestamp;
      project.resolved = base.resolved ? structuredCloneSafe(base.resolved) : null;
      project.liveBinding = {
        ...project.liveBinding,
        sessionId: meta?.sessionId || null,
        revision: Number.isInteger(meta?.revision) ? meta.revision : 0,
        sourceSelector: project.liveBinding?.sourceSelector || snapshot.source?.selector || "",
        fragile: Boolean(project.liveBinding?.fragile ?? snapshot.source?.fragileSelector),
        pageUrl: snapshot.source?.url || "",
        pageTitle: snapshot.source?.title || "",
        targetTag: meta?.target?.tag || snapshot.root?.tag || "",
        boundAt: new Date().toISOString(),
      };
      const validation = validateProject(project);
      if (!validation.ok) throw new Error(validation.errors.join(" "));
      const saved = await storageSaveProject(project);
      this.pushLog("TRANSFER", `Stored an approved component snapshot as a new project (${saved.component.html.length.toLocaleString()} HTML characters).`);
      this.broadcast({ type: "saved", id: saved.id, rev: saved.rev, updatedAt: saved.updatedAt });
      toast("Component received from the sidebar. Review redactions and missing resources before export.", "success", 5000);
      if (parseRoute().name === "project" && parseRoute().params.id === saved.id) {
        // Already on this project route (unlikely) — reload through the router.
        await this.handleRoute();
      } else {
        navigate("project", { id: saved.id });
      }
    } catch (error) {
      this.pushLog("TRANSFER", error?.message || "The received component could not be stored.");
      toast(`The received component could not be opened: ${error?.message || "unknown error"}`, "error", 7000);
    }
  }

  pushLog(code, message) {
    const entry = { at: new Date().toISOString(), code: String(code || "INFO").slice(0, 40), message: sanitizeLogText(message) };
    this.logs.unshift(entry);
    if (this.logs.length > RECENT_LIMIT) this.logs.length = RECENT_LIMIT;
    if (this.route.name === "settings") this.refreshSettingsDiagnostics?.();
  }

  broadcast(message) {
    try {
      this.channel?.postMessage({ ...message, source: this.tabId });
    } catch {
      /* BroadcastChannel is optional. */
    }
  }

  onChannelMessage(message) {
    if (!message || message.source === this.tabId) return;
    if (message.type === "saved" && message.id) {
      if (this.workspace && this.workspace.project.id === message.id && (message.rev || 0) > (this.workspace.project.rev || 0)) {
        this.workspace.setBanner("remote", {
          type: "warn",
          persistent: true,
          message: `This project was saved in another tab (revision ${message.rev}). Your next save here will be refused instead of overwriting it.`,
          actions: [
            { label: "Load newer copy", onClick: () => this.loadNewerCopy(this.workspace.project.id) },
            { label: "Save my draft as new project", onClick: () => this.duplicateCurrentAsNew() },
          ],
        });
      }
      if (this.route.name === "library") this.renderLibrary(this.route).catch(() => {});
    }
  }

  async saveProject(project) {
    try {
      const saved = await storageSaveProject(project);
      this.broadcast({ type: "saved", id: saved.id, rev: saved.rev, updatedAt: saved.updatedAt });
      return { ok: true, project: saved };
    } catch (error) {
      const normalized = { code: error?.code || "save", message: error?.message || "The project could not be saved." };
      this.pushLog(normalized.code.toUpperCase(), normalized.message);
      return { ok: false, error: normalized };
    }
  }

  async loadNewerCopy(projectId) {
    const ok = await confirmDialog({
      title: "Load the newer saved copy?",
      message:
        "The open draft in this tab is replaced by the copy saved in another tab. Load it only if you do not need this tab's unsaved edits, or save them as a new project first.",
      confirmLabel: "Load newer copy",
      danger: true,
    });
    if (!ok) return;
    try {
      const stored = await getProject(projectId);
      if (!stored) {
        toast("The newer copy is no longer in local storage.", "error");
        return;
      }
      const old = this.workspace;
      if (old) {
        old.discardOnLeave = true;
        this.workspace = null;
        old.destroy();
      }
      clearDraftCopy(projectId);
      this.mountWorkspace(stored);
      toast(`Loaded the saved copy at revision ${stored.rev}.`);
    } catch (error) {
      toast(`Could not load the newer copy: ${error.message}`, "error", 6000);
    }
  }

  async duplicateCurrentAsNew() {
    const ws = this.workspace;
    if (!ws) return;
    try {
      const source = ws.project;
      const copy = duplicateProject(
        {
          ...source,
          name: `${source.name} (my draft)`.slice(0, 100),
          component: structuredCloneSafe(source.component),
          variables: structuredCloneSafe(source.variables ?? []),
        },
        "my draft",
      );
      copy.component = structuredCloneSafe(source.component);
      copy.variables = structuredCloneSafe(source.variables ?? []);
      copy.variations = structuredCloneSafe(source.variations ?? []);
      copy.checkpoints = structuredCloneSafe(source.checkpoints ?? []);
      copy.liveBinding = null;
      const validation = validateProject(copy);
      if (!validation.ok) throw new Error(validation.errors.join(" "));
      const saved = await storageSaveProject(copy);
      ws.discardOnLeave = true;
      clearDraftCopy(source.id);
      this.broadcast({ type: "saved", id: saved.id, rev: saved.rev, updatedAt: saved.updatedAt });
      this.pushLog("CONFLICT", "Saved the open draft as a new project to preserve it beside a newer copy.");
      toast("Your draft is now a separate project. The newer saved copy in the original project is untouched.");
      navigate("project", { id: saved.id });
    } catch (error) {
      toast(`Could not save the draft as a new project: ${error.message}`, "error", 7000);
    }
  }

  reloadProjectFromStorage(projectId) {
    return this.loadNewerCopy(projectId);
  }

  onBeforeUnload() {
    if (this.workspace) this.workspace.writeSafetyCopy();
  }

  /* ================================================================== */
  /* Routing                                                            */
  /* ================================================================== */

  async handleRoute() {
    const token = ++this.routeToken;
    const route = parseRoute();
    if (this.workspace) {
      const ws = this.workspace;
      if (route.name === "project" && route.params.id === ws.project.id) return;
      if (!ws.discardOnLeave) {
        try {
          await ws.saveNow();
        } catch {
          /* the workspace shows save failures */
        }
      }
      if (token !== this.routeToken) return;
      this.workspace = null;
      ws.destroy();
    }
    this.route = route;
    clear(this.main);
    this.main.scrollTop = 0;
    this.syncHeader();
    if (route.name === "library") {
      document.title = "Library · Component Studio";
      await this.renderLibrary(route, token);
    } else if (route.name === "project") {
      await this.openProjectRoute(route.params.id, token);
    } else if (route.name === "settings") {
      document.title = "Settings · Component Studio";
      await this.renderSettings(route);
    } else {
      document.title = "Not found · Component Studio";
      this.renderNotFound(`No workspace route matches “${route.params.path || ""}”.`);
    }
  }

  mountWorkspace(project, options = {}) {
    this.shell.classList.add("app-workspace-mode");
    this.header.hidden = true;
    this.main.classList.add("workspace-main");
    clear(this.main);
    document.title = `${project.name} · Component Studio`;
    this.workspace = new ProjectWorkspace(this, this.main, project, options);
  }

  goLibrary() {
    navigate("library");
  }

  renderNotFound(message) {
    clear(this.main);
    this.main.append(
      h(
        "div",
        { class: "page-center" },
        emptyState({
          iconName: "search",
          title: "Nothing here",
          message: message || "That page does not exist in this workspace.",
          actions: [h("a", { class: "cs-btn cs-btn-primary", href: "#/library" }, "Back to library")],
        }),
      ),
    );
  }

  /* ================================================================== */
  /* Library                                                            */
  /* ================================================================== */

  async renderLibrary(route, token = this.routeToken) {
    let projects;
    let listError = null;
    try {
      projects = await listProjects();
    } catch (error) {
      projects = [];
      listError = error;
    }
    if (token !== this.routeToken) return;
    this.projects = projects;
    const host = h("div", { class: "library-page" });
    clear(this.main);
    this.main.append(host);
    this.syncHeader();

    const hero = h(
      "section",
      { class: "library-hero" },
      h(
        "div",
        { class: "library-hero-text" },
        h("h1", null, "Component library"),
        h(
          "p",
          null,
          "Capture a component from Microsoft Edge Canary, refine it here, and export clean HTML and CSS. Projects are stored only in this browser profile and origin — publishing the website never uploads your library.",
        ),
      ),
      h(
        "div",
        { class: "library-hero-actions" },
        actionButton({ label: "New component", iconName: "plus", variant: "primary", onClick: () => this.createBlankComponent() }),
        actionButton({ label: "Paste HTML & CSS", iconName: "code", onClick: () => this.openPasteDialog() }),
        actionButton({ label: "Import project", iconName: "upload", onClick: () => this.projectInput.click() }),
        actionButton({ label: "Import HTML/CSS files", iconName: "folder", onClick: () => this.filesInput.click() }),
      ),
    );
    host.append(hero);

    this.projectInput = h("input", { type: "file", accept: ".json,application/json", hidden: true, "aria-hidden": "true", tabindex: "-1" });
    this.projectInput.addEventListener("change", () => {
      const file = this.projectInput.files?.[0];
      this.projectInput.value = "";
      if (file) this.importProjectFile(file);
    });
    this.filesInput = h("input", {
      type: "file",
      accept: ".html,.htm,.css,.js,text/html,text/css,text/javascript",
      multiple: true,
      hidden: true,
      "aria-hidden": "true",
      tabindex: "-1",
    });
    this.filesInput.addEventListener("change", () => {
      const files = Array.from(this.filesInput.files || []);
      this.filesInput.value = "";
      if (files.length) this.importComponentFiles(files);
    });
    host.append(this.projectInput, this.filesInput);

    if (listError) {
      host.append(
        emptyState({
          iconName: "alert",
          title: "Local storage is unavailable",
          message: `${listError.message || "IndexedDB could not be opened."} Private browsing or strict site storage settings can block local projects. You can still paste code and export files in this session.`,
          actions: [actionButton({ label: "Retry", iconName: "restart", onClick: () => this.handleRoute() })],
        }),
      );
      return;
    }

    const toolbar = h("div", { class: "library-toolbar" });
    const searchInput = h("input", {
      type: "search",
      class: "cs-input cs-search library-search",
      placeholder: "Search projects, components, tags…",
      "aria-label": "Search projects",
      value: this.library.search,
      autocomplete: "off",
      spellcheck: "false",
    });
    const tabs = h("div", { class: "cs-segmented", role: "tablist", "aria-label": "Project filters" });
    const tabDefs = [
      ["all", "All"],
      ["favorites", "Favorites"],
      ["archived", "Archived"],
    ];
    const tabButtons = [];
    for (const [id, label] of tabDefs) {
      const button = h(
        "button",
        { type: "button", class: "cs-segment", role: "tab", "aria-selected": String(this.library.tab === id), dataset: { tab: id } },
        label,
      );
      button.addEventListener("click", () => {
        this.library.tab = id;
        for (const entry of tabButtons) entry.setAttribute("aria-selected", String(entry.dataset.tab === id));
        renderGrid();
      });
      tabButtons.push(button);
      tabs.append(button);
    }
    const allTags = Array.from(new Set(projects.flatMap((project) => project.tags || []))).sort((a, b) => a.localeCompare(b));
    const tagSelect = h(
      "select",
      { class: "cs-select", "aria-label": "Filter by tag" },
      h("option", { value: "" }, "All tags"),
      ...allTags.map((tag) => h("option", { value: tag }, tag)),
    );
    tagSelect.value = allTags.includes(this.library.tag) ? this.library.tag : "";
    this.library.tag = tagSelect.value;
    tagSelect.addEventListener("change", () => {
      this.library.tag = tagSelect.value;
      renderGrid();
    });
    const sortSelect = h(
      "select",
      { class: "cs-select", "aria-label": "Sort projects" },
      h("option", { value: "recent" }, "Recently updated"),
      h("option", { value: "name" }, "Name A–Z"),
      h("option", { value: "created" }, "Newest created"),
    );
    sortSelect.value = this.library.sort;
    sortSelect.addEventListener("change", () => {
      this.library.sort = sortSelect.value;
      renderGrid();
    });
    searchInput.addEventListener("input", () => {
      this.library.search = searchInput.value;
      renderGrid();
    });
    toolbar.append(
      h("div", { class: "library-search-wrap" }, h("span", { class: "library-search-icon", html: icon("search", 15) }), searchInput),
      tabs,
      h("div", { class: "library-filters" }, tagSelect, sortSelect),
    );
    host.append(toolbar);
    const statusLine = h("p", { class: "library-count", role: "status", "aria-live": "polite" });
    const gridHost = h("div", { class: "library-content" });
    host.append(statusLine, gridHost);

    const filtered = () => {
      const query = this.library.search.trim().toLowerCase();
      let list = projects.filter((project) => {
        if (this.library.tab === "archived" && !project.archived) return false;
        if (this.library.tab !== "archived" && project.archived) return false;
        if (this.library.tab === "favorites" && !project.favorite) return false;
        if (this.library.tag && !(project.tags || []).includes(this.library.tag)) return false;
        if (!query) return true;
        const hay = [
          project.name,
          project.component?.name,
          project.description,
          ...(project.tags || []),
          ...(project.variables || []).map((variable) => variable.name),
        ]
          .join(" ")
          .toLowerCase();
        return query.split(/\s+/).every((token) => hay.includes(token));
      });
      if (this.library.sort === "name") list = [...list].sort((a, b) => a.name.localeCompare(b.name));
      else if (this.library.sort === "created") list = [...list].sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
      else list = [...list].sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
      return list;
    };

    const renderGrid = () => {
      clear(gridHost);
      const list = filtered();
      const archivedCount = projects.filter((project) => project.archived).length;
      statusLine.textContent = `${list.length} of ${projects.length} local project${projects.length === 1 ? "" : "s"} shown · stored only in this browser profile (${storageNamespace() || "local IndexedDB"})${archivedCount && this.library.tab !== "archived" ? ` · ${archivedCount} archived` : ""}`;
      if (projects.length === 0) {
        gridHost.append(
          emptyState({
            iconName: "layers",
            title: "Start with a component",
            message:
              "Pick an element with the Component Studio sidebar and send it here, create a blank component, paste HTML and CSS, import local files, or open an exported Studio project.",
            actions: [
              actionButton({ label: "New component", iconName: "plus", variant: "primary", onClick: () => this.createBlankComponent() }),
              actionButton({ label: "Paste HTML & CSS", iconName: "code", onClick: () => this.openPasteDialog() }),
            ],
          }),
        );
        return;
      }
      if (list.length === 0) {
        gridHost.append(
          emptyState({
            iconName: "search",
            title: "No projects match",
            message:
              this.library.tab === "archived"
                ? "No archived projects are stored. Archived projects keep their content and can be restored at any time."
                : "Adjust the search, tag, or filter. Archived projects are listed under Archived.",
            actions: [
              actionButton({
                label: "Clear filters",
                iconName: "reset",
                onClick: () => {
                  this.library = { ...this.library, search: "", tab: "all", tag: "", sort: this.library.sort };
                  this.renderLibrary(this.route, this.routeToken);
                },
              }),
            ],
          }),
        );
        return;
      }
      const grid = h("div", { class: "library-grid" });
      for (const project of list) grid.append(this.buildProjectCard(project, () => this.renderLibrary(this.route, this.routeToken)));
      gridHost.append(grid);
    };
    renderGrid();
    void route;
  }

  buildProjectCard(project, refresh) {
    const open = () => navigate("project", { id: project.id });
    const thumbnail = h(
      "button",
      { type: "button", class: "lib-thumb-btn", onClick: open, "aria-label": `Open ${project.name}` },
      createThumbnailFrame(project),
    );
    const draft = readDraftCopy(project.id);
    const hasNewerDraft = draft && draft.savedAt && new Date(draft.savedAt).getTime() > new Date(project.updatedAt || 0).getTime();
    const title = h("button", { type: "button", class: "lib-title-btn", onClick: open }, project.name);
    const tags = (project.tags || []).length
      ? h("div", { class: "lib-tags" }, ...(project.tags || []).slice(0, 4).map((tag) => h("span", { class: "cs-badge" }, tag)))
      : null;
    const meta = h(
      "div",
      { class: "lib-meta" },
      h("span", null, `Updated ${timeAgo(project.updatedAt)}`),
      h("span", null, `· rev ${project.rev || 1}`),
      project.favorite ? h("span", { class: "lib-fav-flag", title: "Favorite" }, "★") : null,
      project.archived ? h("span", { class: "cs-badge cs-badge-warning" }, "Archived") : null,
      project.liveBinding?.sourceSelector ? h("span", { class: "cs-badge" }, "Captured") : null,
    );
    const actions = h(
      "div",
      { class: "lib-card-actions" },
      iconButton({
        iconName: "star",
        label: project.favorite ? `Remove ${project.name} from favorites` : `Add ${project.name} to favorites`,
        title: project.favorite ? "Unfavorite" : "Favorite",
        pressed: Boolean(project.favorite),
        onClick: async (event) => {
          event.stopPropagation();
          await this.updateProject(project, { favorite: !project.favorite }, refresh);
        },
      }),
      iconButton({ iconName: "edit", label: `Rename ${project.name}`, title: "Rename", onClick: () => this.renameProject(project, refresh) }),
      iconButton({ iconName: "tag", label: `Edit tags for ${project.name}`, title: "Edit tags", onClick: () => this.editTags(project, refresh) }),
      iconButton({ iconName: "copy", label: `Duplicate ${project.name}`, title: "Duplicate", onClick: () => this.duplicateProject(project, refresh) }),
      iconButton({
        iconName: "download",
        label: `Export ${project.name} as a Studio project file`,
        title: "Export project file",
        onClick: () => this.exportProjectFile(project),
      }),
      iconButton({
        iconName: project.archived ? "unlock" : "folder",
        label: project.archived ? `Restore ${project.name} from archive` : `Archive ${project.name}`,
        title: project.archived ? "Restore from archive" : "Archive",
        onClick: () => this.updateProject(project, { archived: !project.archived }, refresh),
      }),
      iconButton({
        iconName: "trash",
        label: `Delete ${project.name}`,
        title: "Delete permanently",
        variant: "danger",
        onClick: () => this.deleteProject(project, refresh),
      }),
    );
    return h(
      "article",
      { class: `lib-card ${project.archived ? "is-archived" : ""}`, dataset: { projectId: project.id } },
      thumbnail,
      h(
        "div",
        { class: "lib-card-body" },
        h(
          "div",
          { class: "lib-card-heading" },
          title,
          hasNewerDraft
            ? h(
                "span",
                { class: "cs-badge cs-badge-accent", title: "An unsaved draft from this browser is available; open the project to recover it" },
                "Draft to recover",
              )
            : null,
        ),
        h("p", { class: "lib-component-name" }, project.component?.name || "component"),
        tags,
        meta,
        actions,
      ),
    );
  }

  async updateProject(project, patch, refresh) {
    try {
      const next = { ...structuredCloneSafe(project), ...patch, updatedAt: new Date().toISOString() };
      const validation = validateProject(next);
      if (!validation.ok) throw new Error(validation.errors.join(" "));
      const saved = await storageSaveProject(next);
      this.broadcast({ type: "saved", id: saved.id, rev: saved.rev, updatedAt: saved.updatedAt });
      await refresh();
    } catch (error) {
      toast(error?.message || "The project could not be updated.", "error", 6000);
      await refresh();
    }
  }

  async renameProject(project, refresh) {
    const name = await promptDialog({
      title: "Rename project",
      label: "Project name",
      value: project.name,
      confirmLabel: "Rename",
      validate: (text) => (!text ? "Enter a project name." : text.length > 120 ? "Use 120 characters or fewer." : true),
    });
    if (!name || name === project.name) return;
    const patch = { name };
    if (project.component?.name === project.name) patch.component = { ...project.component, name };
    await this.updateProject(project, patch, refresh);
    toast("Project renamed.");
  }

  async editTags(project, refresh) {
    const value = await promptDialog({
      title: `Tags for ${project.name}`,
      label: "Tags (comma separated)",
      value: (project.tags || []).join(", "),
      helper: "Tags help you organize and filter local projects. Up to 20 tags, 30 characters each.",
      confirmLabel: "Save tags",
      validate: (text) => {
        const tags = text
          .split(",")
          .map((tag) => tag.trim())
          .filter(Boolean);
        if (tags.length > 20) return "Use 20 tags or fewer.";
        if (tags.some((tag) => tag.length > 30)) return "Each tag must be 30 characters or fewer.";
        return true;
      },
    });
    if (value === null) return;
    const tags = Array.from(
      new Set(
        value
          .split(",")
          .map((tag) => tag.trim())
          .filter(Boolean),
      ),
    ).slice(0, 20);
    await this.updateProject(project, { tags }, refresh);
    toast("Tags updated.");
  }

  async duplicateProject(project, refresh) {
    try {
      let copy = duplicateProject(project, "copy");
      const existingNames = new Set((await listProjects()).map((entry) => entry.name));
      if (existingNames.has(copy.name)) copy.name = `${project.name} (copy ${Date.now().toString(36).slice(-4)})`.slice(0, 120);
      copy.archived = false;
      copy.liveBinding = null;
      copy.variations = structuredCloneSafe(project.variations || []);
      copy.checkpoints = structuredCloneSafe(project.checkpoints || []);
      const validation = validateProject(copy);
      if (!validation.ok) throw new Error(validation.errors.join(" "));
      await storageSaveProject(copy);
      await refresh();
      toast(`Duplicated as “${copy.name}”.`);
    } catch (error) {
      toast(`Duplicate failed: ${error.message}`, "error", 6000);
    }
  }

  exportProjectFile(project) {
    try {
      const content = projectToFile(project);
      downloadText(`${slugify(project.name, "component")}.studio.json`, content, "application/json;charset=utf-8");
      this.pushLog("EXPORT", "Downloaded an editable Studio project file.");
      toast("Project file downloaded. Import it in any Studio workspace to restore the editable project.");
    } catch (error) {
      toast(`Export failed: ${error.message}`, "error");
    }
  }

  async deleteProject(project, refresh) {
    const ok = await confirmDialog({
      title: `Delete “${project.name}”?`,
      message:
        "This permanently removes the project, its variations, checkpoints, and any crash-recovery draft from this browser profile. Export a project file first if you may need it. Other projects are not affected.",
      confirmLabel: "Delete permanently",
      danger: true,
    });
    if (!ok) return;
    try {
      await deleteProjectById(project.id);
      clearDraftCopy(project.id);
      await refresh();
      toast("Project deleted from this browser.");
    } catch (error) {
      toast(`Delete failed: ${error.message}`, "error", 6000);
    }
  }

  async createBlankComponent() {
    const name = await promptDialog({
      title: "New component",
      label: "Project name",
      value: "Untitled component",
      confirmLabel: "Create component",
      validate: (text) => (!text ? "Enter a project name." : text.length > 120 ? "Use 120 characters or fewer." : true),
    });
    if (!name) return;
    try {
      const project = createProject({ name, componentName: slugify(name), html: "", css: "", js: "" });
      const saved = await storageSaveProject(project);
      this.broadcast({ type: "saved", id: saved.id, rev: saved.rev, updatedAt: saved.updatedAt });
      navigate("project", { id: saved.id });
    } catch (error) {
      toast(`The component could not be created: ${error.message}`, "error", 6000);
    }
  }

  openPasteDialog() {
    const nameInput = h("input", { type: "text", class: "cs-input", value: "Pasted component", "aria-label": "Project name" });
    const htmlInput = h("textarea", {
      class: "cs-input cs-textarea cs-code-input",
      rows: "7",
      placeholder: '<section class="card">…</section>',
      "aria-label": "HTML",
      spellcheck: "false",
    });
    const cssInput = h("textarea", {
      class: "cs-input cs-textarea cs-code-input",
      rows: "5",
      placeholder: ".card { padding: 16px; }",
      "aria-label": "CSS",
      spellcheck: "false",
    });
    const jsInput = h("textarea", {
      class: "cs-input cs-textarea cs-code-input",
      rows: "3",
      placeholder: "// Optional. Stays inert until you press Run.",
      "aria-label": "JavaScript",
      spellcheck: "false",
    });
    const errorBox = h("p", { class: "cs-inline-error", role: "alert", hidden: true });
    const content = h(
      "div",
      { class: "cs-form-stack" },
      h("label", { class: "cs-field" }, h("span", { class: "cs-field-label" }, "Project name"), nameInput),
      h("label", { class: "cs-field" }, h("span", { class: "cs-field-label" }, "HTML"), htmlInput),
      h("label", { class: "cs-field" }, h("span", { class: "cs-field-label" }, "CSS"), cssInput),
      h("label", { class: "cs-field" }, h("span", { class: "cs-field-label" }, "JavaScript (optional, inert until Run)"), jsInput),
      h(
        "p",
        { class: "cs-field-hint" },
        "Markup is sanitized for previews and exports. Scripts, inline event handlers, executable URLs, and remote loading are removed from the isolated preview. Remote resources are never fetched automatically.",
      ),
      errorBox,
    );
    let modal = null;
    const submit = async () => {
      const name = nameInput.value.trim();
      if (!name) {
        errorBox.textContent = "Enter a project name.";
        errorBox.hidden = false;
        nameInput.focus();
        return;
      }
      const html = htmlInput.value;
      const css = cssInput.value;
      const js = jsInput.value;
      if (html.length > 1500000 || css.length > 1500000 || js.length > 500000) {
        errorBox.textContent = "The pasted code exceeds the project size limits (1.5 MB HTML, 1.5 MB CSS, 500 KB JS).";
        errorBox.hidden = false;
        return;
      }
      try {
        const project = createProject({ name, componentName: slugify(name), html, css, js });
        const validation = validateProject(project);
        if (!validation.ok) throw new Error(validation.errors.join(" "));
        const saved = await storageSaveProject(project);
        this.broadcast({ type: "saved", id: saved.id, rev: saved.rev, updatedAt: saved.updatedAt });
        modal.close(true);
        navigate("project", { id: saved.id });
      } catch (error) {
        errorBox.textContent = error.message;
        errorBox.hidden = false;
      }
    };
    modal = openDialog({
      title: "Paste HTML and CSS",
      subtitle: "Creates a new local project in this browser profile",
      size: "md",
      content,
      footer: h(
        "div",
        { class: "cs-inline-actions" },
        actionButton({ label: "Cancel", variant: "ghost", onClick: () => modal.close(false) }),
        actionButton({ label: "Create project", iconName: "check", variant: "primary", onClick: submit }),
      ),
    });
    setTimeout(() => nameInput.focus(), 0);
  }

  showImportErrors(title, errors) {
    const content = h(
      "div",
      { class: "cs-form-stack" },
      h("p", { class: "cs-inline-error" }, "Nothing was written to local storage. Fix the file and try again."),
      h("ul", { class: "cs-error-list" }, ...errors.slice(0, 12).map((error) => h("li", null, error))),
    );
    const modal = openDialog({ title, size: "md", content, footer: actionButton({ label: "Close", variant: "primary", onClick: () => modal.close(null) }) });
  }

  async importProjectFile(file) {
    const limit = this.config.limits.maxImportBytes;
    if (file.size > limit) {
      this.showImportErrors("Project import rejected", [`The file is ${formatBytes(file.size)}, larger than the ${formatBytes(limit)} import limit.`]);
      return;
    }
    let data;
    try {
      data = JSON.parse(await file.text());
    } catch (error) {
      this.showImportErrors("Project import failed", [`The file is not valid JSON: ${error.message}`]);
      return;
    }
    if (data?.kind === SNAPSHOT_KIND) {
      await this.importSnapshotData(data);
      return;
    }
    const validation = validateProject(data);
    if (!validation.ok) {
      this.showImportErrors("Project import rejected", validation.errors);
      return;
    }
    const name = await promptDialog({
      title: "Import Studio project",
      label: "Project name for the imported copy",
      value: `${data.name} (imported)`.slice(0, 120),
      helper: "Imports always create a new project with a fresh identity. Any existing project with the original name stays intact.",
      confirmLabel: "Import project",
      validate: (text) => (!text ? "Enter a project name." : text.length > 120 ? "Use 120 characters or fewer." : true),
    });
    if (!name) return;
    try {
      const prepared = prepareImportedProject(data, { id: newProjectId(), name });
      if (!prepared.ok) {
        this.showImportErrors("Project import rejected", prepared.errors);
        return;
      }
      const saved = await storageSaveProject(prepared.project);
      this.broadcast({ type: "saved", id: saved.id, rev: saved.rev, updatedAt: saved.updatedAt });
      this.pushLog("IMPORT", `Imported a project file as a new project${prepared.warnings.length ? " with inert JavaScript" : ""}.`);
      toast(prepared.warnings[0] || "Project imported as a new copy. The original project is unchanged.", "success", 5000);
      navigate("project", { id: saved.id });
    } catch (error) {
      this.showImportErrors("Project import failed", [error.message || "The project could not be stored."]);
    }
  }

  async importSnapshotData(data) {
    try {
      const base = createProjectFromSnapshot(data, {});
      const name = await promptDialog({
        title: "Import captured snapshot",
        label: "Project name",
        value: `${base.name} (snapshot)`.slice(0, 120),
        confirmLabel: "Import snapshot",
        helper:
          "Captured content is untrusted page content. It is sanitized for previews and exports, scripts stay inert, and remote resources are not loaded automatically.",
        validate: (text) => (!text ? "Enter a project name." : text.length > 120 ? "Use 120 characters or fewer." : true),
      });
      if (!name) return;
      base.id = newProjectId();
      base.name = name;
      base.createdAt = new Date().toISOString();
      base.updatedAt = base.createdAt;
      base.rev = 1;
      base.liveBinding = null;
      const validation = validateProject(base);
      if (!validation.ok) {
        this.showImportErrors("Snapshot import rejected", validation.errors);
        return;
      }
      const saved = await storageSaveProject(base);
      this.broadcast({ type: "saved", id: saved.id, rev: saved.rev, updatedAt: saved.updatedAt });
      toast("Snapshot imported as a new local project. Review its resources and text before export.", "success", 5000);
      navigate("project", { id: saved.id });
    } catch (error) {
      this.showImportErrors("Snapshot import failed", [error.message || "The snapshot format is not supported."]);
    }
  }

  async importComponentFiles(files) {
    const limit = this.config.limits.maxImportBytes;
    if (files.length > 50) {
      this.showImportErrors("File import rejected", ["Select 50 files or fewer."]);
      return;
    }
    const total = files.reduce((sum, file) => sum + file.size, 0);
    if (total > limit) {
      this.showImportErrors("File import rejected", [`The selected files total ${formatBytes(total)}, larger than the ${formatBytes(limit)} limit.`]);
      return;
    }
    const parts = { html: [], css: [], js: [] };
    const ignored = [];
    for (const file of files) {
      const lower = file.name.toLowerCase();
      if (file.size > 1500000) {
        this.showImportErrors("File import rejected", [`${file.name} is larger than 1.5 MB.`]);
        return;
      }
      try {
        if (lower.endsWith(".html") || lower.endsWith(".htm")) parts.html.push({ name: file.name, text: await file.text() });
        else if (lower.endsWith(".css")) parts.css.push({ name: file.name, text: await file.text() });
        else if (lower.endsWith(".js") || lower.endsWith(".mjs")) parts.js.push({ name: file.name, text: await file.text() });
        else ignored.push(file.name);
      } catch (error) {
        this.showImportErrors("File import failed", [`${file.name} could not be read: ${error.message}`]);
        return;
      }
    }
    if (!parts.html.length) {
      this.showImportErrors("File import needs HTML", ["Choose at least one .html or .htm file. CSS and JavaScript files are attached when present."]);
      return;
    }
    const html = parts.html.map((part) => part.text).join("\n");
    const css = parts.css.map((part) => `/* ${part.name} */\n${part.text}`).join("\n\n");
    const js = parts.js.map((part) => `/* ${part.name} */\n${part.text}`).join("\n\n");
    const fallbackName = parts.html[0].name.replace(/\.html?$/i, "") || "Imported component";
    const name = await promptDialog({
      title: "Import local files",
      label: "Project name",
      value: fallbackName.slice(0, 120),
      confirmLabel: "Import files",
      helper: `HTML: ${parts.html.map((part) => part.name).join(", ")}${parts.css.length ? ` · CSS: ${parts.css.map((part) => part.name).join(", ")}` : ""}${parts.js.length ? ` · JS: ${parts.js.map((part) => part.name).join(", ")}` : ""}${ignored.length ? ` · Ignored: ${ignored.join(", ")}` : ""}`,
      validate: (text) => (!text ? "Enter a project name." : text.length > 120 ? "Use 120 characters or fewer." : true),
    });
    if (!name) return;
    try {
      const project = createProject({ name, componentName: slugify(name), html, css, js });
      const validation = validateProject(project);
      if (!validation.ok) {
        this.showImportErrors("File import rejected", validation.errors);
        return;
      }
      const saved = await storageSaveProject(project);
      this.broadcast({ type: "saved", id: saved.id, rev: saved.rev, updatedAt: saved.updatedAt });
      this.pushLog("IMPORT", "Created a project from local HTML, CSS, and JavaScript files. Remote assets and imports are not fetched automatically.");
      toast("Files imported as a new local project. Attach local assets in the project before export if the markup references images.", "success", 5000);
      navigate("project", { id: saved.id });
    } catch (error) {
      this.showImportErrors("File import failed", [error.message || "The files could not be stored."]);
    }
  }

  /* ================================================================== */
  /* Project route and draft recovery                                   */
  /* ================================================================== */

  async openProjectRoute(id, token) {
    let stored;
    try {
      stored = await getProject(id);
    } catch (error) {
      if (token !== this.routeToken) return;
      clear(this.main);
      this.main.append(
        h(
          "div",
          { class: "page-center" },
          emptyState({
            iconName: "alert",
            title: "Local storage is unavailable",
            message: `${error.message} Private browsing or strict storage settings can block IndexedDB. Local editing cannot open saved projects in this state.`,
            actions: [
              actionButton({ label: "Retry", iconName: "restart", onClick: () => this.handleRoute() }),
              actionButton({ label: "Back to library", variant: "primary", onClick: () => this.goLibrary() }),
            ],
          }),
        ),
      );
      return;
    }
    if (token !== this.routeToken) return;
    if (!stored) {
      this.renderNotFound("That project is not in this browser profile or was deleted. Return to the library to open or import another project.");
      return;
    }
    let project = stored;
    let recoveredDrafts = null;
    const draft = readDraftCopy(id);
    const draftDiffers =
      (draft && ["html", "css", "overridesCss", "js"].some((field) => draft.component?.[field] !== stored.component?.[field])) ||
      Boolean(draft?._editorDrafts && Object.keys(draft._editorDrafts).length) ||
      (Boolean(draft?.variations) && JSON.stringify(draft.variations) !== JSON.stringify(stored.variations)) ||
      (Boolean(draft?.variables) && JSON.stringify(draft.variables) !== JSON.stringify(stored.variables));
    const draftNewer = draft && draftDiffers && draft.savedAt && new Date(draft.savedAt).getTime() > new Date(stored.updatedAt || 0).getTime();
    if (draft && !draftNewer && !draft._editorDrafts) clearDraftCopy(id);
    if (draftNewer) {
      const choice = await this.askDraftRecovery(draft, stored);
      if (token !== this.routeToken) return;
      if (choice === "restore") {
        const { savedAt, _editorDrafts, ...copy } = draft;
        void savedAt;
        copy.rev = stored.rev;
        copy.updatedAt = new Date().toISOString();
        project = copy;
        recoveredDrafts = _editorDrafts || null;
        try {
          const saved = await storageSaveProject(copy);
          project = saved;
          if (!recoveredDrafts) clearDraftCopy(id);
          this.broadcast({ type: "saved", id: saved.id, rev: saved.rev, updatedAt: saved.updatedAt });
          toast("Unsaved changes were recovered from this browser's crash-recovery copy.");
        } catch (error) {
          toast(`Recovered draft is open in memory, but saving it failed: ${error.message}`, "warn", 6000);
        }
      } else if (choice === "discard") {
        clearDraftCopy(id);
      }
    }
    if (token !== this.routeToken) return;
    this.mountWorkspace(project, { recoveredEditorDrafts: recoveredDrafts || undefined });
  }

  askDraftRecovery(draft, stored) {
    return new Promise((resolve) => {
      let settled = false;
      const finish = (choice) => {
        if (settled) return;
        settled = true;
        resolve(choice);
      };
      const content = h(
        "div",
        { class: "cs-form-stack" },
        h(
          "p",
          null,
          `A newer unsaved draft for “${stored.name}” was found in this browser's recovery copy, written ${draft.savedAt ? formatDate(draft.savedAt) : "earlier"}. The last saved version is revision ${stored.rev || 1}, updated ${formatDate(stored.updatedAt)}.`,
        ),
        h(
          "p",
          { class: "cs-field-hint" },
          "Restoring uses the recovery copy as the open draft and saves it. Discarding deletes only the recovery copy and opens the last saved version. Closing this dialog leaves the recovery copy on disk and opens the saved version for now.",
        ),
        draft._editorDrafts && Object.keys(draft._editorDrafts).length
          ? h(
              "p",
              { class: "cs-field-warning" },
              `Editor drafts with errors are also present for: ${Object.keys(draft._editorDrafts).join(", ")}. Restore to recover them in the editor without applying invalid CSS to the preview.`,
            )
          : null,
      );
      const modal = openDialog({
        title: "Recover unsaved draft?",
        size: "md",
        content,
        onClose: () => finish("keep"),
        footer: h(
          "div",
          { class: "cs-inline-actions" },
          actionButton({
            label: "Discard draft",
            variant: "danger",
            onClick: () => {
              finish("discard");
              modal.close("discard");
            },
          }),
          actionButton({
            label: "Open saved version",
            variant: "ghost",
            onClick: () => {
              finish("keep");
              modal.close("keep");
            },
          }),
          actionButton({
            label: "Restore draft",
            iconName: "revert",
            variant: "primary",
            onClick: () => {
              finish("restore");
              modal.close("restore");
            },
          }),
        ),
      });
    });
  }

  /* ================================================================== */
  /* Settings                                                           */
  /* ================================================================== */

  async renderSettings(route) {
    clear(this.main);
    document.title = "Settings · Component Studio";
    const page = h("div", { class: "settings-page" });
    const header = h(
      "div",
      { class: "settings-head" },
      h("h1", null, "Settings"),
      h("p", null, "Preferences and connection details apply to this browser profile only. The workspace does not use accounts, analytics, or cloud storage."),
    );
    page.append(header);
    this.main.append(page);

    // Appearance
    const themeGroup = h("div", { class: "cs-segmented", role: "radiogroup", "aria-label": "Studio theme" });
    for (const [value, label, iconName] of [
      ["system", "System", "monitor"],
      ["light", "Light", "sun"],
      ["dark", "Dark", "moon"],
    ]) {
      const button = h("button", {
        type: "button",
        class: `cs-segment ${this.themePref === value ? "is-active" : ""}`,
        role: "radio",
        "aria-checked": String(this.themePref === value),
        html: `${icon(iconName, 14)}<span>${label}</span>`,
      });
      button.addEventListener("click", () => {
        this.applyTheme(value);
        this.renderSettings(this.route);
      });
      themeGroup.append(button);
    }
    page.append(
      h(
        "section",
        { class: "settings-card" },
        h("h2", null, "Appearance"),
        h(
          "p",
          { class: "cs-field-hint" },
          "The editor theme is independent from the component preview theme, which is toggled on the workspace canvas toolbar.",
        ),
        themeGroup,
      ),
    );

    // Connection
    this.settingsConnHost = h("div", { class: "settings-conn" });
    const idInput = h("input", {
      type: "text",
      class: "cs-input settings-id-input",
      value: this.bridge.status().extensionId || "",
      "aria-label": "Extension ID",
      spellcheck: "false",
      autocomplete: "off",
      maxlength: "32",
    });
    const idError = h("p", { class: "cs-inline-error", role: "alert", hidden: true });
    const saveId = async () => {
      const result = this.bridge.setExtensionId(idInput.value.trim());
      if (!result.ok) {
        idError.textContent = result.error;
        idError.hidden = false;
        idInput.setAttribute("aria-invalid", "true");
        return;
      }
      idError.hidden = true;
      idInput.removeAttribute("aria-invalid");
      this.pushLog("CONNECTION", "Extension ID updated manually.");
      this.bridge.retry();
      this.refreshSettingsConnection();
      toast("Extension ID saved. Reconnecting…");
    };
    const connForm = h(
      "div",
      { class: "cs-form-stack" },
      h(
        "label",
        { class: "cs-field" },
        h("span", { class: "cs-field-label" }, "Extension ID"),
        idInput,
        h(
          "p",
          { class: "cs-field-hint" },
          "Find the 32-character ID (letters a–p) on edge://extensions after loading the unpacked extension. Opening the workspace from the sidebar fills this in automatically; the public ID is setup data, not an authorization.",
        ),
      ),
      idError,
      h(
        "div",
        { class: "cs-inline-actions" },
        actionButton({ label: "Save ID & connect", iconName: "check", variant: "primary", onClick: saveId }),
        actionButton({
          label: "Reset to configured",
          iconName: "reset",
          onClick: () => {
            this.bridge.resetExtensionId();
            idInput.value = this.bridge.status().extensionId;
            idError.hidden = true;
            this.bridge.retry();
            this.refreshSettingsConnection();
            toast("Extension ID reset to the configured value.");
          },
        }),
        actionButton({
          label: "Retry connection",
          iconName: "restart",
          onClick: () => {
            this.bridge.retry();
            this.refreshSettingsConnection();
          },
        }),
      ),
    );
    this.settingsDiagnosticsHost = h("div", { class: "settings-diagnostics" });
    page.append(
      h(
        "section",
        { class: "settings-card" },
        h("h2", null, "Extension connection"),
        h(
          "p",
          { class: "cs-field-hint" },
          "The workspace connects to the extension through an explicit named port. The extension authorizes inspection only after you pair or approve a transfer from the sidebar. The workspace never holds extension privileges.",
        ),
        this.settingsConnHost,
        connForm,
        h(
          "div",
          { class: "cs-inline-actions" },
          actionButton({ label: "Download diagnostics", iconName: "download", onClick: () => this.downloadDiagnostics() }),
        ),
        this.settingsDiagnosticsHost,
      ),
    );

    // Storage
    this.settingsStorageHost = h("div", { class: "settings-storage" });
    const refreshStorage = async () => {
      try {
        const info = await storageInfo();
        const projects = await listProjects();
        const savedCount = projects.length;
        const archivedCount = projects.filter((project) => project.archived).length;
        clear(this.settingsStorageHost);
        this.settingsStorageHost.append(
          h(
            "dl",
            { class: "cs-kv-list" },
            kv("Storage namespace", storageNamespace()),
            kv("Projects", `${savedCount} (${archivedCount} archived)`),
            kv("Estimated usage", info.usage !== null ? formatBytes(info.usage) : "not reported by this browser"),
            kv("Estimated quota", info.quota !== null ? formatBytes(info.quota) : "not reported by this browser"),
            kv("Persistent storage", info.persisted ? "granted" : "not persisted (browser may evict data under pressure)"),
          ),
          h(
            "p",
            { class: "cs-field-hint" },
            "IndexedDB stores structured projects, variations, checkpoints, and drafts. Preferences and crash-recovery copies use localStorage. Both belong to this origin and browser profile; another device or browser does not see them.",
          ),
        );
      } catch (error) {
        clear(this.settingsStorageHost);
        this.settingsStorageHost.append(h("p", { class: "cs-inline-error" }, `Storage details are unavailable: ${error.message}`));
      }
    };
    const clearBtn = actionButton({
      label: "Clear local projects and drafts",
      iconName: "trash",
      variant: "danger",
      onClick: async () => {
        const ok = await confirmDialog({
          title: "Clear all local Studio data?",
          message:
            "This deletes every project in this browser profile's library, including archived projects, variations, checkpoints, and crash-recovery drafts. Export project files first if you may need them. Preferences and the installed extension are not changed.",
          confirmLabel: "Delete all local projects",
          danger: true,
        });
        if (!ok) return;
        try {
          await clearAllProjects();
          clearDraftCopies();
          this.pushLog("STORAGE", "Cleared local projects and crash-recovery drafts on request.");
          toast("All local projects and drafts were cleared.");
          await refreshStorage();
        } catch (error) {
          toast(`Could not clear local data: ${error.message}`, "error", 6000);
        }
      },
    });
    page.append(
      h(
        "section",
        { class: "settings-card" },
        h("h2", null, "Local data"),
        h(
          "p",
          { class: "cs-field-hint" },
          "Deleting data here affects only this origin's Studio storage. To remove everything, also clear site data for this origin in the browser and remove the unpacked extension from edge://extensions.",
        ),
        this.settingsStorageHost,
        h("div", { class: "cs-inline-actions" }, actionButton({ label: "Refresh storage details", iconName: "restart", onClick: refreshStorage }), clearBtn),
      ),
    );

    // About and limits
    const limits = this.config.limits;
    page.append(
      h(
        "section",
        { class: "settings-card" },
        h("h2", null, "Diagnostics and limits"),
        h(
          "dl",
          { class: "cs-kv-list" },
          kv("Studio version", this.version),
          kv("Schema version", "1"),
          kv("Base path", import.meta.env.BASE_URL || "/"),
          kv("Extension ID (configured)", this.bridge.status().configuredExtensionId || "not configured"),
          kv("Extension messaging supported", this.bridge.status().supported ? "yes" : "no — local editing and export still work"),
          kv("Maximum capture size", formatBytes(limits.maxCaptureBytes)),
          kv("Maximum snapshot nodes", String(limits.maxSnapshotNodes)),
          kv("Maximum captured CSS rules", String(limits.maxRules)),
          kv("Maximum message size", formatBytes(limits.maxMessageBytes)),
          kv("Undo history depth", `${limits.maxHistory} (workspace draft history shows 40 steps)`),
          kv("Maximum embedded asset", formatBytes(limits.maxAssetBytes)),
          kv("Maximum project import", formatBytes(limits.maxImportBytes)),
          kv("Pending transfer lifetime", `${Math.round(limits.pendingTransferMs / 1000)} seconds`),
        ),
        h(
          "p",
          { class: "cs-field-hint" },
          "Limits are configured in studio.config.json under “limits”. Rebuild the workspace and extension after changing them. Large components beyond a limit are never silently truncated; capture and import fail with a specific message.",
        ),
      ),
    );

    this.refreshSettingsConnection = () => {
      if (!this.settingsConnHost) return;
      const status = this.bridge.status();
      const info = this.connectionLabel(status);
      const session = status.session;
      const target = session?.target;
      clear(this.settingsConnHost);
      this.settingsConnHost.append(
        h(
          "dl",
          { class: "cs-kv-list" },
          kv("Status", `${info.text}${status.lastError ? ` — ${sanitizeLogText(status.lastError)}` : ""}`),
          kv("Mode", status.mode || "—"),
          kv("Effective extension ID", status.extensionId || "not set"),
          kv("Paired session", status.paired && session?.sessionId ? "paired" : "none"),
          kv(
            "Target identity",
            target
              ? `${target.tag || "element"}${target.id ? `#${target.id}` : ""} · ${target.suspended ? "suspended — reselect in sidebar" : "active"}`
              : session
                ? "session has no active target"
                : "—",
          ),
          kv("Revision", session ? String(session.revision ?? "—") : "—"),
          kv("Last connected", status.lastConnectedAt ? formatDate(status.lastConnectedAt) : "—"),
        ),
      );
      if (session && status.connected) {
        this.settingsConnHost.append(
          h(
            "div",
            { class: "cs-inline-actions" },
            actionButton({
              label: "Disconnect live session",
              iconName: "disconnect",
              variant: "danger",
              onClick: async () => {
                await this.bridge.endSession("settings-disconnect");
                toast("Disconnected live session. Workspace projects are unchanged.");
                this.refreshSettingsConnection();
              },
            }),
          ),
        );
      }
    };
    this.refreshSettingsDiagnostics = () => {
      if (!this.settingsDiagnosticsHost) return;
      const status = this.bridge.status();
      const recent = [
        ...this.logs,
        ...(status.recentErrors || []).map((error) => ({ at: error.at, code: error.code, message: error.message, source: "bridge" })),
      ]
        .sort((a, b) => String(b.at).localeCompare(String(a.at)))
        .slice(0, 12);
      clear(this.settingsDiagnosticsHost);
      this.settingsDiagnosticsHost.append(
        h("h3", { class: "cs-subhead" }, "Recent sanitized operations"),
        recent.length
          ? h(
              "ul",
              { class: "settings-log" },
              ...recent.map((entry) =>
                h(
                  "li",
                  null,
                  h("time", { datetime: entry.at }, timeAgo(entry.at)),
                  h("span", { class: "cs-badge" }, entry.code),
                  h("span", null, entry.message),
                ),
              ),
            )
          : h("p", { class: "cs-field-hint" }, "No operation errors or connection events have been recorded in this tab."),
        h(
          "p",
          { class: "cs-field-hint" },
          "Logs omit captured page text, raw messages, private URLs, and tokens. The diagnostics download includes browser version, build info, connection state, storage namespace, and these sanitized entries.",
        ),
      );
    };
    this.refreshSettingsConnection();
    this.refreshSettingsDiagnostics();
    await refreshStorage();
    void route;
  }

  downloadDiagnostics() {
    const status = this.bridge.status();
    const session = status.session;
    const diagnostics = {
      generatedAt: new Date().toISOString(),
      app: { name: "Component Studio", version: this.version, basePath: import.meta.env.BASE_URL || "/", schemaVersion: 1 },
      browser: { userAgent: navigator.userAgent, language: navigator.language, origin: location.origin, path: location.pathname },
      theme: { preference: this.themePref, resolved: document.documentElement.dataset.theme },
      connection: {
        supported: status.supported,
        phase: status.phase,
        paired: status.paired,
        mode: status.mode || "",
        extensionId: status.extensionId || "",
        configuredExtensionId: status.configuredExtensionId || "",
        lastConnectedAt: status.lastConnectedAt,
        target: session?.target
          ? {
              tag: session.target.tag || "",
              id: session.target.id || "",
              suspended: Boolean(session.target.suspended),
              hasSelection: Boolean(session.target.selector),
            }
          : null,
        revision: session?.revision ?? null,
        recentErrors: status.recentErrors || [],
      },
      storage: { namespace: storageNamespace(), projectCount: this.projects.length },
      limits: this.config.limits,
      logs: this.logs.map((entry) => ({ at: entry.at, code: entry.code, message: sanitizeLogText(entry.message) })),
      notes: [
        "The website runs without extension privileges. Extension permissions are managed at edge://extensions.",
        "Diagnostics omit captured page text, page URLs, raw protocol messages, and project content.",
      ],
    };
    downloadText("component-studio-diagnostics.json", JSON.stringify(diagnostics, null, 2), "application/json;charset=utf-8");
    toast("Diagnostics downloaded as readable JSON. Review it before sharing.");
  }
}

function kv(label, value) {
  return h("div", { class: "cs-kv-row" }, h("dt", null, label), h("dd", null, value ?? "—"));
}
