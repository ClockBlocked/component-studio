import { MESSAGE_TYPES, validateMessage, makeMessage, newId, ERROR_CODES } from "../shared/messages.js";
import { EXTENSION_PORT_NAME } from "../shared/constants.js";

const CLIENT_KEY = "cs.studio.clientId";
const EXT_ID_KEY = "cs.studio.extensionId";
const RETRY_DELAYS = [800, 2000, 4500];

function readClientId() {
  try {
    const existing = localStorage.getItem(CLIENT_KEY);
    if (existing && /^[a-zA-Z0-9_-]{6,100}$/.test(existing)) return existing;
    const created = `client-${crypto.randomUUID()}`;
    localStorage.setItem(CLIENT_KEY, created);
    return created;
  } catch {
    return `client-${crypto.randomUUID()}`;
  }
}

function readStoredExtensionId() {
  try {
    return localStorage.getItem(EXT_ID_KEY) || "";
  } catch {
    return "";
  }
}

function writeStoredExtensionId(id) {
  try {
    if (id) localStorage.setItem(EXT_ID_KEY, id);
    else localStorage.removeItem(EXT_ID_KEY);
  } catch {
    // Preferences are optional.
  }
}

function isExtensionId(value) {
  return /^[a-p]{32}$/.test(String(value || ""));
}

export class ExtensionBridge {
  constructor({ configuredExtensionId, onChange, onComponent, onError, onNotice }) {
    this.configuredExtensionId = configuredExtensionId || "";
    const stored = readStoredExtensionId();
    this.extensionId = isExtensionId(stored) ? stored : this.configuredExtensionId;
    this.clientId = readClientId();
    this.onChange = onChange || (() => {});
    this.onComponent = onComponent || (() => {});
    this.onError = onError || (() => {});
    this.onNotice = onNotice || (() => {});
    this.port = null;
    this.phase = "idle";
    this.paired = false;
    this.mode = "";
    this.session = null; // { sessionId, revision, target, state, canUndo, canRedo }
    this.lastError = "";
    this.recentErrors = [];
    this.pending = new Map();
    this.previewQueue = new Map();
    this.previewInFlight = false;
    this.previewHistory = [];
    this.retryTimer = null;
    this.retryAttempt = 0;
    this.intentionalClose = true;
    this.destroyed = false;
    this.lastConnectedAt = null;
    this._boundMessage = (message) => this.onPortMessage(message);
    this._boundDisconnect = () => this.onPortDisconnect();
  }

  get supported() {
    return typeof chrome !== "undefined" && Boolean(chrome.runtime?.connect);
  }

  get busy() {
    return this.phase === "connecting" || this.phase === "retrying";
  }

  status() {
    return {
      phase: this.phase,
      supported: this.supported,
      extensionId: this.extensionId,
      configuredExtensionId: this.configuredExtensionId,
      paired: this.paired,
      connected: this.phase === "connected",
      mode: this.mode,
      session: this.session,
      lastError: this.lastError,
      lastConnectedAt: this.lastConnectedAt,
      recentErrors: this.recentErrors.slice(-10),
    };
  }

  recordError(code, message) {
    const safe = String(message || "")
      .replace(/https?:\/\/\S+/gi, "[url]")
      .replace(/[\r\n]+/g, " ")
      .slice(0, 200);
    this.recentErrors.push({ at: new Date().toISOString(), code: String(code || "ERROR"), message: safe });
    if (this.recentErrors.length > 20) this.recentErrors = this.recentErrors.slice(-20);
  }

  notify(reason = "change", extra = {}) {
    this.onChange({ reason, status: this.status(), ...extra });
  }

  setExtensionId(id, { persist = true } = {}) {
    const clean = String(id || "").trim();
    if (!isExtensionId(clean)) return { ok: false, error: "An extension ID must be 32 lowercase letters from a to p." };
    this.extensionId = clean;
    if (persist) writeStoredExtensionId(clean === this.configuredExtensionId ? "" : clean);
    return { ok: true };
  }

  resetExtensionId() {
    this.extensionId = this.configuredExtensionId;
    writeStoredExtensionId("");
  }

  clearRetry() {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
  }

  connect({ auto = false } = {}) {
    if (this.destroyed) return;
    this.clearRetry();
    if (!this.supported) {
      this.phase = "unsupported";
      this.lastError =
        "Extension messaging (chrome.runtime.connect) is not available in this browser or embedded view. Local editing, import, and export still work; use desktop Edge or Chrome with the extension installed to connect.";
      this.notify("unavailable");
      return;
    }
    if (!isExtensionId(this.extensionId)) {
      this.phase = "error";
      this.lastError =
        "No valid extension ID is configured. Enter the 32-character ID from edge://extensions in Settings, or open the workspace from the extension.";
      this.notify("unavailable");
      return;
    }
    this.teardownPort();
    this.intentionalClose = false;
    this.phase = auto ? "retrying" : "connecting";
    this.lastError = "";
    this.notify("connecting");
    let port;
    try {
      port = chrome.runtime.connect(this.extensionId, { name: EXTENSION_PORT_NAME });
    } catch (error) {
      this.phase = "error";
      this.lastError =
        `Could not reach the Component Studio extension (${this.extensionId}). Confirm it is loaded and enabled, that this workspace origin and path are allowed, then retry. ${String(error?.message || "").slice(0, 140)}`.trim();
      this.recordError("CONNECT", this.lastError);
      this.notify("unavailable");
      return;
    }
    this.port = port;
    port.onMessage.addListener(this._boundMessage);
    port.onDisconnect.addListener(this._boundDisconnect);
    const requestId = newId("req");
    const hello = makeMessage(MESSAGE_TYPES.HELLO, { clientId: this.clientId, extensionId: this.extensionId, workspaceUrl: location.origin }, { requestId });
    const validation = validateMessage(hello, "ws->ext");
    if (!validation.ok) {
      this.failPort(`Could not build studio.hello: ${validation.error}`);
      return;
    }
    this.expect(requestId, [MESSAGE_TYPES.STUDIO_READY], 8000)
      .then((message) => {
        this.phase = "connected";
        this.retryAttempt = 0;
        this.lastConnectedAt = new Date().toISOString();
        this.paired = Boolean(message.payload.paired);
        this.mode = message.payload.mode || this.mode;
        if (message.payload.session) this.applySessionSummary(message.payload.session, message.sessionId);
        this.notify("ready");
      })
      .catch((error) => {
        if (this.phase === "connected") return;
        this.failPort(
          error.message ||
            "The extension did not answer the workspace handshake. Confirm the installed extension ID matches the workspace and that this origin is allowed.",
        );
      });
    try {
      port.postMessage(hello);
    } catch (error) {
      this.failPort(`Could not send studio.hello: ${error?.message || "port closed"}`);
    }
  }

  failPort(message) {
    this.recordError("HANDSHAKE", message);
    this.lastError = message;
    const hadPort = Boolean(this.port);
    this.phase = "error";
    this.paired = false;
    this.rejectAllPending({ code: "DISCONNECTED", message });
    if (hadPort) {
      this.intentionalClose = true;
      this.teardownPort();
    }
    this.notify("error");
  }

  teardownPort() {
    if (!this.port) return;
    try {
      this.port.onMessage.removeListener(this._boundMessage);
    } catch {
      /* ignore */
    }
    try {
      this.port.onDisconnect.removeListener(this._boundDisconnect);
    } catch {
      /* ignore */
    }
    try {
      this.port.disconnect();
    } catch {
      /* ignore */
    }
    this.port = null;
  }

  onPortDisconnect() {
    const port = this.port;
    this.port = null;
    void port;
    this.previewInFlight = false;
    this.rejectAllPending({ code: "DISCONNECTED", message: "The connection to the extension closed. Your drafts are safe." });
    if (this.destroyed || this.intentionalClose) return;
    this.paired = false;
    this.session = null;
    this.previewQueue.clear();
    this.recordError("DISCONNECT", "The extension port closed unexpectedly.");
    if (this.retryAttempt < RETRY_DELAYS.length) {
      const delay = RETRY_DELAYS[this.retryAttempt];
      this.retryAttempt += 1;
      this.phase = "retrying";
      this.lastError = `Connection lost. Reconnecting (attempt ${this.retryAttempt} of ${RETRY_DELAYS.length})…`;
      this.notify("disconnected");
      this.clearRetry();
      this.retryTimer = setTimeout(() => {
        this.retryTimer = null;
        this.connect({ auto: true });
      }, delay);
    } else {
      this.phase = "disconnected";
      this.lastError =
        "The connection to the extension closed. Use Retry connection when the extension is available again. Your draft and local project are unchanged.";
      this.notify("disconnected");
    }
  }

  retry() {
    this.retryAttempt = 0;
    this.connect();
  }

  expect(requestId, types, timeoutMs = 12000) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        reject({ code: "TIMEOUT", message: "The extension did not answer in time." });
      }, timeoutMs);
      this.pending.set(requestId, { resolve, reject, types: new Set(types), timer });
    });
  }

  settle(requestId, message) {
    const entry = this.pending.get(requestId);
    if (!entry) return false;
    clearTimeout(entry.timer);
    this.pending.delete(requestId);
    entry.resolve(message);
    return true;
  }

  rejectAllPending(error) {
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(error);
    }
    this.pending.clear();
  }

  send(type, payload, meta = {}, { expect = [], timeoutMs = 12000 } = {}) {
    return new Promise((resolve, reject) => {
      if (!this.port || this.phase !== "connected") {
        reject({ code: "DISCONNECTED", message: "The workspace is not connected to the extension." });
        return;
      }
      const requestId = newId("req");
      const message = makeMessage(type, payload, { ...meta, requestId });
      const validation = validateMessage(message, "ws->ext");
      if (!validation.ok) {
        reject({ code: validation.code || ERROR_CODES.BAD_REQUEST, message: validation.error || "The message is not valid." });
        return;
      }
      this.expect(requestId, expect, timeoutMs).then(resolve).catch(reject);
      try {
        this.port.postMessage(validation.message);
      } catch (error) {
        const entry = this.pending.get(requestId);
        if (entry) clearTimeout(entry.timer);
        this.pending.delete(requestId);
        reject({ code: "DISCONNECTED", message: error?.message || "The port is closed." });
      }
    });
  }

  onPortMessage(raw) {
    const validation = validateMessage(raw, "ext->ws");
    if (!validation.ok) {
      this.recordError(raw?.type || "INVALID", validation.error || "Rejected a malformed extension message.");
      return;
    }
    const message = validation.message;
    const payload = message.payload;
    switch (message.type) {
      case MESSAGE_TYPES.STUDIO_READY: {
        this.settle(message.requestId, message);
        break;
      }
      case MESSAGE_TYPES.SESSION_READY: {
        this.applySessionPayload(message, payload);
        this.paired = true;
        this.settle(message.requestId, message);
        this.notify("session");
        break;
      }
      case MESSAGE_TYPES.SELECTION_CHANGED: {
        this.applySessionPayload(message, payload);
        this.notify("selection", { reason: payload.reason || "changed" });
        break;
      }
      case MESSAGE_TYPES.STATE_SYNC: {
        if (this.session || payload.strategy) {
          const base = this.session ?? { sessionId: message.sessionId, revision: message.revision, target: {}, state: {}, canUndo: false, canRedo: false };
          this.session = {
            ...base,
            sessionId: message.sessionId ?? base.sessionId,
            revision: message.revision ?? payload.state?.revision ?? base.revision,
            target: payload.target ?? base.target,
            state: payload.state ?? base.state,
            status: payload.status,
          };
        }
        this.settle(message.requestId, message);
        this.notify("sync", { status: payload.status, reason: payload.reason || "" });
        break;
      }
      case MESSAGE_TYPES.COMPONENT_RECEIVED: {
        const summary = payload.session || {};
        if (summary.sessionId) {
          this.session = {
            sessionId: summary.sessionId,
            revision: summary.revision ?? 0,
            target: summary.target ?? {},
            state:
              this.session?.sessionId === summary.sessionId
                ? this.session.state
                : { revision: summary.revision ?? 0, values: {}, conflicts: [], status: "live" },
            canUndo: false,
            canRedo: false,
          };
        }
        this.paired = true;
        try {
          this.send(
            MESSAGE_TYPES.TRANSFER_ACK,
            { clientId: this.clientId, transferId: payload.transferId },
            { sessionId: summary.sessionId || message.sessionId },
          ).catch(() => {});
        } catch {
          // Acknowledgment is best-effort; the extension expires undelivered transfers.
        }
        this.onComponent(payload.snapshot, {
          transferId: payload.transferId,
          sessionId: summary.sessionId || message.sessionId || null,
          revision: summary.revision ?? 0,
          target: summary.target || null,
          expiresAt: payload.expiresAt || null,
        });
        this.requestSession().catch(() => {});
        this.notify("component");
        break;
      }
      case MESSAGE_TYPES.PREVIEW_APPLIED: {
        if (this.session) {
          this.session = {
            ...this.session,
            revision: message.revision ?? payload.state?.revision ?? this.session.revision,
            state: payload.state ?? this.session.state,
            target: payload.target ?? this.session.target,
          };
        }
        this.settle(message.requestId, message);
        this.notify("applied", { origin: payload.origin, changes: payload.changes, state: payload.state, target: payload.target, revision: message.revision });
        break;
      }
      case MESSAGE_TYPES.REQUEST_ERROR: {
        const error = { code: payload.code, message: payload.message, details: payload.details, requestId: message.requestId };
        this.recordError(error.code, error.message);
        if (this.settleReject(message.requestId, error)) {
          if (!this.pending.has(message.requestId)) {
            // handled by the waiting request's rejection path
          }
        }
        this.onError(error);
        this.notify("error", { error });
        break;
      }
      case MESSAGE_TYPES.SESSION_CLOSED: {
        const reason = payload.reason || "session-closed";
        this.session = null;
        this.paired = false;
        this.previewQueue.clear();
        this.previewInFlight = false;
        this.notify("closed", { reason });
        break;
      }
      default:
        break;
    }
  }

  settleReject(requestId, error) {
    const entry = this.pending.get(requestId);
    if (!entry) return false;
    clearTimeout(entry.timer);
    this.pending.delete(requestId);
    entry.reject(error);
    return true;
  }

  applySessionSummary(summary, fallbackSessionId) {
    if (!summary) return;
    this.session = {
      sessionId: summary.sessionId || fallbackSessionId || this.session?.sessionId || null,
      revision: summary.revision ?? 0,
      target: summary.target ?? this.session?.target ?? null,
      state: this.session?.state ?? { revision: summary.revision ?? 0, values: {}, conflicts: [], status: "live" },
      canUndo: false,
      canRedo: false,
    };
  }

  applySessionPayload(message, payload) {
    const sessionId = message.sessionId || this.session?.sessionId || null;
    const revision = message.revision ?? payload.state?.revision ?? payload.revision ?? this.session?.revision ?? 0;
    const target = payload.target ?? this.session?.target ?? null;
    this.session = {
      sessionId,
      revision,
      target,
      state: payload.state ?? { revision, values: {}, conflicts: [], status: "live" },
      canUndo: Boolean(payload.canUndo),
      canRedo: Boolean(payload.canRedo),
    };
  }

  requestSession() {
    if (!this.port || this.phase !== "connected") return Promise.reject({ code: "DISCONNECTED", message: "Not connected to the extension." });
    return this.send(MESSAGE_TYPES.SESSION_REQUEST, { clientId: this.clientId }, {}, { expect: [MESSAGE_TYPES.SESSION_READY], timeoutMs: 9000 });
  }

  /** Queue a live preview declaration change; rapid updates for one property coalesce. */
  queuePreview(change) {
    if (!this.canLiveEdit()) return false;
    const key = change.property;
    if (change.remove) this.previewQueue.set(key, { property: key, remove: true, priority: change.priority || "normal" });
    else this.previewQueue.set(key, { property: key, value: change.value, priority: change.priority === "important" ? "important" : "normal" });
    this.pumpPreview();
    return true;
  }

  canLiveEdit() {
    return Boolean(this.port && this.phase === "connected" && this.paired && this.session?.sessionId && !this.session.target?.suspended);
  }

  async pumpPreview() {
    if (this.previewInFlight || !this.canLiveEdit() || this.previewQueue.size === 0) return;
    const batch = Array.from(this.previewQueue.values()).slice(0, 30);
    for (const change of batch) this.previewQueue.delete(change.property);
    const session = this.session;
    this.previewInFlight = true;
    try {
      await this.send(
        MESSAGE_TYPES.PREVIEW_REQUEST,
        { clientId: this.clientId, changes: batch },
        { sessionId: session.sessionId, revision: session.revision },
        { expect: [MESSAGE_TYPES.PREVIEW_APPLIED], timeoutMs: 14000 },
      );
      this.previewHistory.push({ at: Date.now(), count: batch.length, ok: true });
    } catch (error) {
      if (error?.code === "STALE_REVISION" && error.details?.state && this.session && this.session.sessionId === session.sessionId) {
        this.session = {
          ...this.session,
          revision: error.details.state.revision ?? this.session.revision,
          state: error.details.state,
          target: error.details.target ?? this.session.target,
        };
      }
      this.previewHistory.push({ at: Date.now(), count: batch.length, ok: false, code: error?.code || "ERROR" });
      if (this.previewHistory.length > 20) this.previewHistory = this.previewHistory.slice(-20);
    } finally {
      this.previewInFlight = false;
      this.notify("preview-queue");
      this.pumpPreview();
    }
  }

  async revertLive(properties = null) {
    if (!this.canLiveEdit()) throw { code: "NOT_PAIRED", message: "The workspace is not paired with a live session." };
    const payload = { clientId: this.clientId };
    if (Array.isArray(properties) && properties.length) payload.properties = properties;
    const session = this.session;
    const result = await this.send(
      MESSAGE_TYPES.PREVIEW_REVERT,
      payload,
      { sessionId: session.sessionId, revision: session.revision },
      { expect: [MESSAGE_TYPES.PREVIEW_APPLIED], timeoutMs: 14000 },
    );
    this.notify("revert", {});
    return result;
  }

  async endSession(reason = "workspace-disconnect") {
    const session = this.session;
    if (!session) return;
    try {
      await this.send(MESSAGE_TYPES.SESSION_CLOSED, { clientId: this.clientId, reason }, { sessionId: session.sessionId }, { timeoutMs: 7000 });
    } catch (error) {
      // Even if the acknowledgment times out, clear the local binding; the extension cleans up on port/session expiry.
      if (error?.code !== "NO_SESSION") this.recordError(error?.code || "DISCONNECT", error?.message || "Disconnect was not acknowledged.");
    }
    this.session = null;
    this.paired = false;
    this.previewQueue.clear();
    this.previewInFlight = false;
    this.notify("closed", { reason });
  }

  /** Release resources when the workspace page unloads. The extension ends the session separately on disconnect. */
  destroy() {
    this.destroyed = true;
    this.intentionalClose = true;
    this.clearRetry();
    this.rejectAllPending({ code: "DISCONNECTED", message: "The workspace is closing." });
    this.teardownPort();
  }
}

export { isExtensionId, EXT_ID_KEY };
