import runtimeConfig from "./generated.config.json";
import { EXTENSION_PORT_NAME, NODE_MARKER_ATTR } from "../shared/constants.js";
import {
  ERROR_CODES,
  MESSAGE_TYPES,
  newId,
  makeMessage,
  errorMessage,
  validateMessage,
  isAllowedWorkspaceUrl,
  validatePreviewChanges,
} from "../shared/messages.js";
import { isCustomProperty, isSafeCustomProperty } from "../shared/properties.js";

const STORE_KEY = "cs:runtime";
const LIMITS = runtimeConfig.limits;
const RECENT_ERROR_LIMIT = 12;

let session = null;
let undoStack = [];
let redoStack = [];
let paired = false;
let pairedClientId = null;
let pairIntent = false;
let pendingTransfer = null;
let authorizedTabId = null;
let pinnedCandidateTabId = null;
let lastActiveWebTabId = null;
let sidebarPorts = new Set();
let externalClients = new Set();
let recentErrors = [];
let persistChain = Promise.resolve();
let mutationCounter = 0;

class AppError extends Error {
  constructor(code, message, details = undefined) {
    super(message);
    this.name = "AppError";
    this.code = code;
    this.details = details;
  }
}

function recordError(code, message) {
  const safe = String(message ?? "")
    .replace(/https?:\/\/\S+/gi, "[url]")
    .replace(/[\r\n]+/g, " ")
    .slice(0, 180);
  recentErrors.push({ at: new Date().toISOString(), code, message: safe });
  if (recentErrors.length > RECENT_ERROR_LIMIT) recentErrors = recentErrors.slice(-RECENT_ERROR_LIMIT);
}

function isWebUrl(url) {
  return /^(https?|file):/i.test(String(url ?? ""));
}

function isExtensionUrl(url) {
  return /^(chrome-extension|edge-extension|moz-extension):/i.test(String(url ?? ""));
}

function isRestrictedUrl(url) {
  const value = String(url ?? "");
  return (
    /^(chrome|edge|about|devtools|view-source|chrome-extension|edge-extension|chrome-untrusted|edge-untrusted|data|javascript|blob):/i.test(value) ||
    /chromewebstore\.google\.com|microsoftedge\.microsoft\.com\/addons|chrome\.google\.com\/webstore/i.test(value)
  );
}

function safePageUrl(url) {
  try {
    const parsed = new URL(url);
    if (!["http:", "https:", "file:"].includes(parsed.protocol)) return "";
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return "";
  }
}

function normalizePath(urlString) {
  try {
    return new URL(urlString).pathname || "/";
  } catch {
    return "/";
  }
}

function workspaceBaseUrl() {
  if (runtimeConfig.mode === "prod") return runtimeConfig.workspaceUrl;
  return runtimeConfig.devWorkspaceUrl || runtimeConfig.workspaceUrl || "";
}

function workspaceDisplay() {
  const url = workspaceBaseUrl();
  try {
    const parsed = new URL(url);
    return { url: `${parsed.origin}${parsed.pathname}`, origin: parsed.origin, path: parsed.pathname, mode: runtimeConfig.mode, configured: Boolean(url) };
  } catch {
    return { url: "", origin: "", path: "", mode: runtimeConfig.mode, configured: false };
  }
}

function currentState() {
  if (!session) return { revision: 0, values: {}, conflicts: [], status: "unpaired" };
  return {
    revision: session.revision,
    values: session.values,
    conflicts: session.conflicts,
    status: session.suspended ? "suspended" : "live",
  };
}

function targetSummary() {
  if (!session) return null;
  return {
    selector: session.selector,
    tag: session.tag,
    pageUrl: session.pageUrl,
    pageTitle: session.pageTitle,
    suspended: Boolean(session.suspended),
    ...(session.shadowBoundary ? { shadowBoundary: true } : {}),
    ...(session.candidate ? { candidate: session.candidate } : {}),
  };
}

async function safeTab(tabId) {
  if (!Number.isInteger(tabId)) return null;
  try {
    return await chrome.tabs.get(tabId);
  } catch {
    return null;
  }
}

async function candidateTarget(tabId = pinnedCandidateTabId) {
  const tab = await safeTab(tabId);
  if (!tab) return null;
  return {
    tabId: tab.id,
    title: tab.title || "Untitled tab",
    url: safePageUrl(tab.url || tab.pendingUrl || "") || "",
    hasSelection: false,
    candidateTarget: true,
  };
}

async function resolveActiveWebTab() {
  try {
    const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    const active = tabs[0];
    if (active && isWebUrl(active.url || active.pendingUrl)) return active;
  } catch {
    // Continue with the last web tab.
  }
  if (lastActiveWebTabId) {
    const tab = await safeTab(lastActiveWebTabId);
    if (tab && !isExtensionUrl(tab.url) && !isRestrictedUrl(tab.url)) return tab;
  }
  try {
    const tabs = await chrome.tabs.query({ active: true });
    const active = tabs.find((tab) => isWebUrl(tab.url || tab.pendingUrl) && !isExtensionUrl(tab.url));
    if (active) return active;
  } catch {
    // No active web tab.
  }
  return null;
}

async function resolveInitialCandidateTab() {
  for (const tabId of [pinnedCandidateTabId, authorizedTabId]) {
    const tab = await safeTab(tabId);
    if (tab && !isExtensionUrl(tab.url)) return tab;
  }
  return resolveActiveWebTab();
}

async function persist() {
  const snapshot = {
    session: session ? { ...session } : null,
    undoStack: undoStack.slice(-30),
    redoStack: redoStack.slice(-30),
    paired,
    pairedClientId,
    pinnedCandidateTabId,
    pendingTransfer,
  };
  persistChain = persistChain
    .then(() => chrome.storage.session.set({ [STORE_KEY]: snapshot }))
    .catch((error) => recordError("STORAGE", `Session recovery storage failed: ${error?.message || "unknown error"}`));
  return persistChain;
}

async function restoreRuntime() {
  try {
    const stored = await chrome.storage.session.get(STORE_KEY);
    const data = stored?.[STORE_KEY];
    if (!data || typeof data !== "object") return;
    if (data.pendingTransfer && data.pendingTransfer.expiresAt > Date.now()) pendingTransfer = data.pendingTransfer;
    if (Number.isInteger(data.pinnedCandidateTabId)) pinnedCandidateTabId = data.pinnedCandidateTabId;
    if (Array.isArray(data.undoStack)) undoStack = data.undoStack.slice(-30);
    if (Array.isArray(data.redoStack)) redoStack = data.redoStack.slice(-30);
    if (data.session && typeof data.session === "object" && data.session.sessionId) {
      const restored = data.session;
      const tab = await safeTab(restored.tabId);
      let valid = false;
      if (tab) {
        try {
          const pong = await sendToContent(restored.tabId, "cs.ping", {}, 2500);
          if (pong?.docId === restored.docId && pong.hasSelection) {
            const setResult = await sendToContent(
              restored.tabId,
              "cs.session.set",
              { sessionId: restored.sessionId, token: restored.token, selector: restored.selector },
              2500,
            );
            valid = Boolean(setResult?.ok);
          }
        } catch {
          valid = false;
        }
      }
      if (valid) {
        session = restored;
        paired = Boolean(data.paired);
        pairedClientId = paired ? (data.pairedClientId ?? null) : null;
        if (paired && !pairedClientId) paired = false;
      } else {
        undoStack = [];
        redoStack = [];
      }
    }
  } catch (error) {
    recordError("RESTORE", `Could not restore the previous live session: ${error?.message || "storage error"}`);
  }
}

let runtimeReadyResolve;
const runtimeReady = new Promise((resolve) => {
  runtimeReadyResolve = resolve;
});
restoreRuntime().finally(() => runtimeReadyResolve());

/* ----------------------------- Content transport ----------------------------- */

async function sendToContent(tabId, type, payload = {}, timeoutMs = 9000) {
  const operation = chrome.tabs.sendMessage(tabId, { channel: "cs-internal", from: "background", type, payload }, { frameId: 0 });
  let timer;
  try {
    const result = await Promise.race([
      operation,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("The page did not answer in time.")), timeoutMs);
      }),
    ]);
    return result;
  } finally {
    clearTimeout(timer);
  }
}

async function contentRequest(tabId, type, payload = {}, timeoutMs = 20000) {
  try {
    const result = await sendToContent(tabId, type, payload, timeoutMs);
    return result ?? { ok: false, code: "INTERNAL", message: "The page returned no result." };
  } catch (error) {
    return {
      ok: false,
      code: "NO_CONTENT",
      message: `Cannot reach the selected element. The page may have navigated, closed, or blocked access. ${String(error?.message || "")
        .replace(/^Error:\s*/, "")
        .slice(0, 140)}`,
    };
  }
}

async function ensureContent(tab) {
  const tabId = tab.id;
  if (isRestrictedUrl(tab.url || tab.pendingUrl)) {
    throw new AppError(
      "NOT_ALLOWED",
      "This page does not allow extensions. Open a normal web page or a local fixture and use the Component Studio toolbar button.",
    );
  }
  try {
    const existing = await sendToContent(tabId, "cs.ping", {}, 900);
    if (existing?.docId) return existing;
  } catch {
    // Not injected yet.
  }
  try {
    await chrome.scripting.executeScript({ target: { tabId, frameIds: [0] }, files: ["content.js"] });
  } catch (error) {
    throw new AppError(
      "INJECT_FAILED",
      "Component Studio cannot access this page. Browser-internal pages, extension stores, restricted sites, and some file URLs block content scripts. Open a normal web page or a local http fixture, then use the toolbar button.",
      { reason: String(error?.message || "").slice(0, 160) },
    );
  }
  try {
    const pong = await sendToContent(tabId, "cs.ping", {}, 2500);
    if (pong?.docId) return pong;
  } catch {
    // Fall through to the clear error below.
  }
  throw new AppError("INJECT_FAILED", "The content script was injected but did not answer. Reload the page and pick again.");
}

/* ----------------------------- Sidebar state ----------------------------- */

function pendingSummary() {
  if (!pendingTransfer) return null;
  return {
    transferId: pendingTransfer.transferId,
    status: pendingTransfer.status,
    expiresAt: pendingTransfer.expiresAt,
    expiresInMs: Math.max(0, pendingTransfer.expiresAt - Date.now()),
    selector: pendingTransfer.summary?.selector ?? "",
    root: pendingTransfer.summary?.root ?? "",
    bytes: pendingTransfer.summary?.estimatedBytes ?? 0,
    elements: pendingTransfer.summary?.elements ?? 0,
  };
}

async function buildSidebarState(extra = {}) {
  const live = session
    ? {
        sessionId: session.sessionId,
        revision: session.revision,
        selector: session.selector,
        fragile: Boolean(session.fragile),
        tag: session.tag,
        pageUrl: session.pageUrl,
        pageTitle: session.pageTitle,
        suspended: Boolean(session.suspended),
        candidate: session.candidate ?? null,
        shadowBoundary: Boolean(session.shadowBoundary),
        values: session.values,
        conflicts: session.conflicts,
        docId: session.docId,
      }
    : null;
  const target = session ? null : await candidateTarget(pinnedCandidateTabId);
  return {
    session: live,
    target: target ? { tabId: target.tabId, title: target.title, url: target.url, candidateTarget: true } : null,
    paired: Boolean(session && paired && pairedClientId),
    pairedWorkspace: session && paired && pairedClientId ? pairedClientInfo() : null,
    canUndo: undoStack.length > 0,
    canRedo: redoStack.length > 0,
    pendingTransfer: pendingSummary(),
    workspace: workspaceDisplay(),
    runtime: {
      mode: runtimeConfig.mode,
      extensionId: runtimeConfig.extensionId,
      version: chrome.runtime.getManifest().version,
    },
    limits: LIMITS,
    ...extra,
  };
}

function pairedClientInfo() {
  const client = findClientById(pairedClientId);
  if (!client) return { clientId: pairedClientId, url: "", connected: false };
  let url;
  try {
    const parsed = new URL(client.url);
    url = `${parsed.origin}${parsed.pathname}`;
  } catch {
    url = "";
  }
  return { clientId: client.clientId, url, connected: true, connectedAt: client.connectedAt };
}

function notifySidebar(name, data) {
  for (const port of sidebarPorts) {
    try {
      port.postMessage({ kind: "event", name, data });
    } catch {
      // The port will disconnect and be removed by its own handler.
    }
  }
}

function notifyState(extra = {}) {
  buildSidebarState(extra)
    .then((state) => notifySidebar("state", state))
    .catch(() => {});
}

/* ----------------------------- External clients ----------------------------- */

function findClientById(clientId) {
  for (const client of externalClients) if (client.clientId === clientId) return client;
  return null;
}

function mostRecentConnectedClient() {
  let best = null;
  for (const client of externalClients) {
    if (!client.clientId) continue;
    if (!best || client.lastSeen > best.lastSeen) best = client;
  }
  return best;
}

function externalOriginOf(client) {
  try {
    return new URL(client.url).origin;
  } catch {
    return "";
  }
}

function postExternal(client, type, payload, meta = {}) {
  if (!client?.port) return false;
  try {
    client.port.postMessage(makeMessage(type, payload, meta));
    client.lastSeen = Date.now();
    return true;
  } catch (error) {
    recordError("PORT", `Could not send ${type} to the workspace. ${error?.message || ""}`);
    return false;
  }
}

function sendErrorToClient(client, requestId, code, message, details, meta = {}) {
  if (!client?.port) return;
  try {
    client.port.postMessage(errorMessage(requestId, code, message, details, meta));
  } catch {
    // Ignore disconnected ports.
  }
}

function sendPanelStateToClient(client, extra = {}) {
  if (!session) return;
  postExternal(
    client,
    MESSAGE_TYPES.SESSION_READY,
    {
      target: targetSummary(),
      state: currentState(),
      canUndo: undoStack.length > 0,
      canRedo: redoStack.length > 0,
      ...extra,
    },
    { sessionId: session.sessionId, revision: session.revision },
  );
}

function sendStateSync(client, status, extra = {}) {
  if (!client) return;
  postExternal(
    client,
    MESSAGE_TYPES.STATE_SYNC,
    {
      status,
      target: targetSummary(),
      state: currentState(),
      ...extra,
    },
    { sessionId: session?.sessionId, revision: session?.revision },
  );
}

function broadcastApplied(origin, changes, requestId = newId("applied")) {
  const client = paired && pairedClientId ? findClientById(pairedClientId) : null;
  if (client && client.port) {
    postExternal(
      client,
      MESSAGE_TYPES.PREVIEW_APPLIED,
      {
        origin,
        changes,
        state: currentState(),
        target: targetSummary(),
      },
      { requestId, sessionId: session?.sessionId, revision: session?.revision },
    );
  }
}

function broadcastStateSync(status, extra = {}) {
  const client = paired && pairedClientId ? findClientById(pairedClientId) : mostRecentConnectedClient();
  if (client) sendStateSync(client, status, extra);
  notifyState();
}

function sendSessionClosed(reason) {
  const closedSessionId = session?.sessionId;
  if (!closedSessionId) return;
  const client = pairedClientId ? findClientById(pairedClientId) : null;
  if (client?.port) {
    postExternal(client, MESSAGE_TYPES.SESSION_CLOSED, { clientId: client.clientId, reason }, { sessionId: closedSessionId });
  }
}

function findExistingWorkspaceClient() {
  return mostRecentConnectedClient();
}

function openWorkspaceTab(action = "open") {
  const base = workspaceBaseUrl();
  if (!base) throw new AppError("CONFIG", "The workspace URL is not configured. Set workspaceUrl in studio.config.json and rebuild the extension.");
  let url;
  try {
    const parsed = new URL(base);
    parsed.hash = `cs-ext=${encodeURIComponent(runtimeConfig.extensionId)}&cs-action=${action}`;
    url = parsed.toString();
  } catch {
    throw new AppError("CONFIG", "The configured workspace URL is not valid. Check workspaceUrl in studio.config.json.");
  }
  return chrome.tabs.create({ url, active: true }).catch((error) => {
    throw new AppError("OPEN_FAILED", `Could not open the workspace: ${error?.message || "browser error"}`);
  });
}

function pendingForClient(client) {
  if (!pendingTransfer) return false;
  if (!session || pendingTransfer.sessionId !== session.sessionId || pendingTransfer.docId !== session.docId) {
    pendingTransfer = null;
    notifyState();
    return false;
  }
  if (pendingTransfer.expiresAt <= Date.now()) {
    pendingTransfer = null;
    notifyState();
    return false;
  }
  paired = true;
  pairedClientId = client.clientId;
  pairIntent = false;
  const sent = postExternal(
    client,
    MESSAGE_TYPES.COMPONENT_RECEIVED,
    {
      transferId: pendingTransfer.transferId,
      snapshot: pendingTransfer.snapshot,
      session: { sessionId: session.sessionId, revision: session.revision, target: targetSummary() },
      expiresAt: pendingTransfer.expiresAt,
    },
    { requestId: newId("transfer"), sessionId: session.sessionId, revision: session.revision },
  );
  if (sent) {
    pendingTransfer.status = "delivered";
    pendingTransfer.deliveredTo = client.clientId;
  }
  persist();
  return sent;
}

/* ----------------------------- External messages ----------------------------- */

async function handleExternalHello(client, message) {
  const payload = message.payload;
  if (client.clientId && client.clientId !== payload.clientId) {
    sendErrorToClient(client, message.requestId, ERROR_CODES.NOT_ALLOWED, "This connection is already bound to another workspace client.");
    return;
  }
  client.clientId = payload.clientId;
  client.lastSeen = Date.now();

  if (pendingTransfer && pendingTransfer.expiresAt <= Date.now()) pendingTransfer = null;
  const canPair = pairIntent || (session && paired && pairedClientId === client.clientId);
  if (canPair && session) {
    paired = true;
    pairedClientId = client.clientId;
    pairIntent = false;
    postExternal(
      client,
      MESSAGE_TYPES.STUDIO_READY,
      {
        paired: true,
        extensionId: runtimeConfig.extensionId,
        mode: runtimeConfig.mode,
        session: { sessionId: session.sessionId, revision: session.revision, target: targetSummary() },
      },
      { requestId: message.requestId, sessionId: session.sessionId },
    );
    if (pendingTransfer) pendingForClient(client);
    else sendPanelStateToClient(client);
  } else {
    if (pendingTransfer) {
      // A pending transfer is itself an explicit transfer action from the extension.
      pairIntent = true;
      peerReadyForPending(client, message.requestId);
    } else {
      postExternal(
        client,
        MESSAGE_TYPES.STUDIO_READY,
        {
          paired: false,
          extensionId: runtimeConfig.extensionId,
          mode: runtimeConfig.mode,
          session: null,
        },
        { requestId: message.requestId },
      );
    }
  }
  await persist();
  notifyState();
}

function peerReadyForPending(client, requestId) {
  postExternal(
    client,
    MESSAGE_TYPES.STUDIO_READY,
    {
      paired: true,
      extensionId: runtimeConfig.extensionId,
      mode: runtimeConfig.mode,
      session: session ? { sessionId: session.sessionId, revision: session.revision, target: targetSummary() } : null,
    },
    { requestId, sessionId: session?.sessionId },
  );
  if (pendingTransfer) pendingForClient(client);
  else if (session) sendPanelStateToClient(client);
}

async function handleExternalSessionRequest(client, message) {
  if (!client.clientId) {
    sendErrorToClient(client, message.requestId, ERROR_CODES.BAD_REQUEST, "Send studio.hello before session.request.");
    return;
  }
  if (!session) {
    sendErrorToClient(client, message.requestId, ERROR_CODES.NO_SESSION, "Pick an element in Component Studio first.");
    return;
  }
  const existingPair = paired && pairedClientId === client.clientId;
  if (!pairIntent && !existingPair) {
    sendErrorToClient(
      client,
      message.requestId,
      ERROR_CODES.NOT_PAIRED,
      "Click “Connect workspace” in the Component Studio sidebar to pair this workspace. Opening the website alone does not grant access.",
    );
    return;
  }
  paired = true;
  pairedClientId = client.clientId;
  pairIntent = false;
  await persist();
  sendPanelStateToClient(client, { requestId: message.requestId });
  notifyState();
}

function validateExternalChanges(message) {
  const result = validatePreviewChanges(message.payload.changes);
  if (!result.ok) throw new AppError(ERROR_CODES.INVALID_VALUE, result.error);
  return result.changes;
}

async function handleExternalPreviewRequest(client, message) {
  if (!paired || pairedClientId !== client.clientId) {
    sendErrorToClient(
      client,
      message.requestId,
      ERROR_CODES.NOT_PAIRED,
      "This workspace is not paired. Click “Connect workspace” in the Component Studio sidebar.",
      undefined,
      { sessionId: message.sessionId },
    );
    return;
  }
  if (!session || session.sessionId !== message.sessionId) {
    sendErrorToClient(client, message.requestId, ERROR_CODES.NO_SESSION, "The live selection session has ended. Pick the element again to reconnect.");
    return;
  }
  const changes = validateExternalChanges(message);
  const result = await commitLive({ origin: "workspace", changes, baseRevision: message.revision, requestId: message.requestId });
  if (!result.ok) {
    sendErrorToClient(client, message.requestId, result.code, result.message, result.details, { sessionId: session.sessionId });
  }
}

async function handleExternalPreviewRevert(client, message) {
  if (!paired || pairedClientId !== client.clientId) {
    sendErrorToClient(client, message.requestId, ERROR_CODES.NOT_PAIRED, "This workspace is not paired.");
    return;
  }
  if (!session || session.sessionId !== message.sessionId) {
    sendErrorToClient(client, message.requestId, ERROR_CODES.NO_SESSION, "The live selection session has ended.");
    return;
  }
  const properties = message.payload.properties ?? Object.keys(session.values).filter((property) => session.values[property]?.owned);
  const changes = properties.map((property) => ({ property, remove: true }));
  if (changes.length === 0) {
    sendErrorToClient(client, message.requestId, ERROR_CODES.NO_SESSION, "There are no Studio-owned properties to revert.");
    return;
  }
  const result = await commitLive({ origin: "revert", changes, baseRevision: message.revision, requestId: message.requestId });
  if (!result.ok) sendErrorToClient(client, message.requestId, result.code, result.message, result.details, { sessionId: session.sessionId });
}

async function handleExternalSessionClosed(client, message) {
  if (!paired || pairedClientId !== client.clientId) {
    sendErrorToClient(client, message.requestId, ERROR_CODES.NOT_PAIRED, "This workspace is not paired.", undefined, { sessionId: message.sessionId });
    return;
  }
  if (session && message.sessionId !== session.sessionId) {
    sendErrorToClient(client, message.requestId, ERROR_CODES.NO_SESSION, "The session is no longer active.");
    return;
  }
  if (session) await cleanupLive({ reason: message.payload.reason || "workspace-disconnect", origin: "workspace" });
}

async function handleExternalTransferAck(client, message) {
  if (pendingTransfer && pendingTransfer.transferId === message.payload.transferId) {
    pendingTransfer = null;
    await persist();
    notifyState();
  }
}

async function handleExternalPortMessage(client, raw) {
  const validation = validateMessage(raw, "ws->ext", { maxBytes: LIMITS.maxMessageBytes });
  if (!validation.ok) {
    const requestId = typeof raw?.requestId === "string" ? raw.requestId : newId("req");
    recordError(validation.code || ERROR_CODES.BAD_REQUEST, validation.error);
    sendErrorToClient(client, requestId, validation.code || ERROR_CODES.BAD_REQUEST, validation.error);
    return;
  }
  const message = validation.message;
  try {
    switch (message.type) {
      case MESSAGE_TYPES.HELLO:
        await handleExternalHello(client, message);
        break;
      case MESSAGE_TYPES.SESSION_REQUEST:
        if (client.clientId !== message.payload.clientId) throw new AppError(ERROR_CODES.NOT_ALLOWED, "Client ID does not match this connection.");
        await handleExternalSessionRequest(client, message);
        break;
      case MESSAGE_TYPES.PREVIEW_REQUEST:
        if (client.clientId !== message.payload.clientId) throw new AppError(ERROR_CODES.NOT_ALLOWED, "Client ID does not match this connection.");
        await handleExternalPreviewRequest(client, message);
        break;
      case MESSAGE_TYPES.PREVIEW_REVERT:
        if (client.clientId !== message.payload.clientId) throw new AppError(ERROR_CODES.NOT_ALLOWED, "Client ID does not match this connection.");
        await handleExternalPreviewRevert(client, message);
        break;
      case MESSAGE_TYPES.SESSION_CLOSED:
        await handleExternalSessionClosed(client, message);
        break;
      case MESSAGE_TYPES.TRANSFER_ACK:
        if (client.clientId !== message.payload.clientId) throw new AppError(ERROR_CODES.NOT_ALLOWED, "Client ID does not match this connection.");
        await handleExternalTransferAck(client, message);
        break;
      default:
        throw new AppError(ERROR_CODES.UNKNOWN_TYPE, "Unsupported message type.");
    }
  } catch (error) {
    const code = error instanceof AppError ? error.code : ERROR_CODES.INTERNAL;
    recordError(code, error?.message || "Workspace request failed.");
    sendErrorToClient(client, message.requestId, code, error?.message || "Workspace request failed.", error?.details, { sessionId: message.sessionId });
  }
}

function onExternalConnect(port) {
  let allowed;
  try {
    allowed = port.name === EXTENSION_PORT_NAME && Boolean(port.sender?.url) && isAllowedWorkspaceUrl(port.sender.url, runtimeConfig.allowedWorkspaces);
  } catch {
    allowed = false;
  }
  if (!allowed) {
    recordError(ERROR_CODES.NOT_ALLOWED, `Rejected an external connection from ${port.sender?.origin || "an unknown origin"}.`);
    try {
      port.postMessage(errorMessage(newId("req"), ERROR_CODES.NOT_ALLOWED, "This origin is not an allowed Component Studio workspace."));
      port.disconnect();
    } catch {
      // Ignore a port that closed immediately.
    }
    return;
  }
  const client = {
    port,
    clientId: null,
    url: port.sender.url,
    origin: externalOriginOf({ url: port.sender.url }),
    connectedAt: Date.now(),
    lastSeen: Date.now(),
    paired: false,
  };
  externalClients.add(client);
  port.onMessage.addListener((raw) => {
    runtimeReady
      .then(() => handleExternalPortMessage(client, raw))
      .catch((error) => recordError(ERROR_CODES.INTERNAL, error?.message || "Message handling failed."));
  });
  port.onDisconnect.addListener(() => {
    externalClients.delete(client);
    if (session && paired && pairedClientId === client.clientId) notifyState();
  });
}

/* ----------------------------- Live editing core ----------------------------- */

function mergeConflicts(existing, incoming) {
  const map = new Map();
  for (const item of existing ?? []) map.set(item.property, item);
  for (const item of incoming ?? []) map.set(item.property, item);
  for (const [property, value] of Object.entries(session?.values ?? {})) {
    if (value.external) {
      const previous = map.get(property);
      map.set(property, { property, value: value.value, computedValue: value.computedValue, reason: previous?.reason || "site-changed-during-session" });
    } else if (map.has(property) && !value.external) {
      map.delete(property);
    }
  }
  return Array.from(map.values());
}

function buildHistoryEntry(applied, fallbackChanges) {
  const undoChanges = [];
  const redoChanges = [];
  for (const change of applied.res.changes) {
    if (change.noop || change.preservedSiteChange) continue;
    if (change.removed) {
      if (change.previousOwned) {
        undoChanges.push({ property: change.property, value: change.previousOwned.value, priority: change.previousOwned.priority });
        redoChanges.push({ property: change.property, remove: true });
      }
    } else {
      redoChanges.push({ property: change.property, value: change.value, priority: change.priority });
      if (change.previousOwned) undoChanges.push({ property: change.property, value: change.previousOwned.value, priority: change.previousOwned.priority });
      else undoChanges.push({ property: change.property, remove: true });
    }
  }
  if (undoChanges.length === 0) {
    for (const change of fallbackChanges ?? []) {
      if (change.remove) continue;
    }
  }
  return { undoChanges, redoChanges };
}

async function applyBatch({ origin, changes, baseRevision }) {
  if (!session) return { ok: false, code: ERROR_CODES.NO_SESSION, message: "There is no live selection. Pick an element first." };
  if (session.suspended)
    return {
      ok: false,
      code: ERROR_CODES.TARGET_SUSPENDED,
      message: "The selected element was replaced or lost. Reselect it before editing.",
      details: { target: targetSummary(), state: currentState() },
    };
  if (baseRevision !== session.revision) {
    return {
      ok: false,
      code: ERROR_CODES.STALE_REVISION,
      message: `The live component moved to revision ${session.revision}. Your change was not applied.`,
      details: { state: currentState(), target: targetSummary(), currentRevision: session.revision },
    };
  }
  const result = await contentRequest(session.tabId, "cs.apply", { sessionId: session.sessionId, nodeToken: session.token, changes }, 16000);
  if (!result.ok) {
    if (result.code === "TARGET_LOST" || result.code === "TARGET_SUSPENDED") {
      session.suspended = true;
      session.candidate = session.candidate ?? { selector: session.selector, unique: false };
      await persist();
      broadcastStateSync("suspended", { reason: result.message });
    }
    return { ok: false, code: result.code || ERROR_CODES.INTERNAL, message: result.message || "The page rejected the change.", details: result.details };
  }
  session.revision += 1;
  session.values = { ...(result.values ?? {}) };
  session.conflicts = mergeConflicts(session.conflicts, result.conflicts ?? []);
  const history = buildHistoryEntry({ res: result }, changes);
  await persist();
  return { ok: true, res: result, ...history, origin };
}

async function finalizeApplied(applied, origin, requestId) {
  broadcastApplied(origin, applied.res.changes, requestId);
  notifyState();
}

async function commitLive({ origin, changes, baseRevision, requestId }) {
  const applied = await applyBatch({ origin, changes, baseRevision });
  if (!applied.ok) return applied;
  if (applied.undoChanges.length) {
    undoStack.push({ undoChanges: applied.undoChanges, redoChanges: applied.redoChanges, origin, at: Date.now() });
    if (undoStack.length > 30) undoStack.shift();
  }
  redoStack = [];
  await finalizeApplied(applied, origin, requestId ?? newId("applied"));
  return { ok: true, state: currentState(), changes: applied.res.changes, revision: session.revision, target: targetSummary() };
}

async function undoLive() {
  if (!session) return { ok: false, code: ERROR_CODES.NO_SESSION, message: "There is no live selection." };
  const action = undoStack[undoStack.length - 1];
  if (!action) return { ok: false, code: "NO_HISTORY", message: "There is nothing to undo." };
  const applied = await applyBatch({ origin: "undo", changes: action.undoChanges, baseRevision: session.revision });
  if (!applied.ok) return applied;
  undoStack.pop();
  redoStack.push(action);
  await finalizeApplied(applied, "undo", newId("applied"));
  return { ok: true, state: currentState(), changes: applied.res.changes, revision: session.revision };
}

async function redoLive() {
  if (!session) return { ok: false, code: ERROR_CODES.NO_SESSION, message: "There is no live selection." };
  const action = redoStack[redoStack.length - 1];
  if (!action) return { ok: false, code: "NO_HISTORY", message: "There is nothing to redo." };
  const applied = await applyBatch({ origin: "redo", changes: action.redoChanges, baseRevision: session.revision });
  if (!applied.ok) return applied;
  redoStack.pop();
  undoStack.push(action);
  await finalizeApplied(applied, "redo", newId("applied"));
  return { ok: true, state: currentState(), changes: applied.res.changes, revision: session.revision };
}

async function cleanupLive({ reason = "disconnected", origin = "sidebar", alreadyGone = false, revertEdits = true }) {
  const old = session;
  if (!old) {
    paired = false;
    pairedClientId = null;
    pairIntent = false;
    notifyState();
    return { ok: true, state: currentState() };
  }
  if (!alreadyGone) {
    await contentRequest(old.tabId, "cs.cleanup", { sessionId: old.sessionId }, 8000);
  }
  sendSessionClosed(reason);
  session = null;
  undoStack = [];
  redoStack = [];
  paired = false;
  pairedClientId = null;
  pairIntent = false;
  session = null;
  void revertEdits;
  void origin;
  await persist();
  notifyState();
  return { ok: true, state: currentState() };
}

async function closeSessionForReplacement(reason) {
  sendSessionClosed(reason);
  session = null;
  undoStack = [];
  redoStack = [];
  paired = false;
  pairedClientId = null;
  await persist();
}

/* ----------------------------- Content events ----------------------------- */

async function handleContentSelected(sender, payload) {
  const tabId = sender.tab?.id;
  if (!Number.isInteger(tabId)) return;
  if (!payload || !payload.inspect || !payload.token) return;
  const tab = await safeTab(tabId);
  if (!tab) return;
  if (session) {
    // Relative navigation already reverted and switched the page selection.
    await closeSessionForReplacement("selection-replaced");
  }
  const sessionId = newId("ses");
  const pageUrl = safePageUrl(payload.pageUrl || tab.url || "");
  session = {
    sessionId,
    tabId,
    frameId: 0,
    docId: sender.documentId && typeof sender.documentId === "string" ? sender.documentId : null,
    token: payload.token,
    selector: payload.selector,
    fragile: Boolean(payload.fragile),
    tag: payload.inspect.info.tag,
    pageUrl,
    pageTitle: String(payload.pageTitle || tab.title || "Untitled page").slice(0, 200),
    shadowBoundary: Boolean(payload.shadowBoundary),
    revision: 0,
    values: {},
    conflicts: [],
    suspended: false,
    candidate: null,
    createdAt: Date.now(),
  };
  undoStack = [];
  redoStack = [];
  paired = false;
  pairedClientId = null;
  pairIntent = false;
  pinnedCandidateTabId = tabId;
  authorizedTabId = tabId;
  if (isWebUrl(tab.url)) lastActiveWebTabId = tabId;
  const setResult = await contentRequest(tabId, "cs.session.set", { sessionId, token: payload.token, selector: payload.selector }, 4000);
  if (!setResult.ok) {
    session = null;
    recordError(setResult.code || ERROR_CODES.TARGET_LOST, setResult.message || "The selection changed before the session started.");
    notifySidebar("error", { code: setResult.code || "TARGET_LOST", message: "The selection changed before the session started. Pick the element again." });
    await persist();
    notifyState();
    return;
  }
  // Confirm the document identity with the content script so route changes can invalidate the session.
  const pong = await contentRequest(tabId, "cs.ping", {}, 2500);
  if (pong.ok !== false && pong.docId) session.docId = pong.docId;
  await persist();
  notifySidebar("inspect", { inspect: payload.inspect, session: { sessionId, revision: 0 } });
  notifyState();
}

async function handleContentReselected(sender, payload) {
  if (!session || sender.tab?.id !== session.tabId) return;
  if (payload.token !== session.token) {
    // The content script generated a new token; accept only after checking the page still has the session.
    const verify = await contentRequest(session.tabId, "cs.ping", {}, 2500);
    if (!verify.hasSelection) return;
  }
  session.token = payload.token;
  session.selector = payload.selector;
  session.fragile = Boolean(payload.fragile);
  session.suspended = false;
  session.candidate = null;
  session.revision += 1;
  session.values = { ...(payload.values ?? {}) };
  const failures = (payload.failures ?? []).map((failure) => ({
    property: failure.property,
    value: session.values[failure.property]?.computedValue ?? "blocked",
    computedValue: session.values[failure.property]?.computedValue ?? "blocked",
    reason: "reselect-blocked",
    message: failure.message,
  }));
  session.conflicts = mergeConflicts([], failures);
  redoStack = [];
  await persist();
  const client = paired && pairedClientId ? findClientById(pairedClientId) : null;
  if (client?.port) {
    postExternal(
      client,
      MESSAGE_TYPES.SELECTION_CHANGED,
      { target: targetSummary(), revision: session.revision, state: currentState(), reason: "reselect" },
      { sessionId: session.sessionId, revision: session.revision },
    );
    sendStateSync(client, "live", { reason: "reselect" });
  }
  notifySidebar("inspect", { inspect: payload.inspect, session: { sessionId: session.sessionId, revision: session.revision } });
  notifyState();
}

async function handleContentTargetLost(sender, payload) {
  if (!session || sender.tab?.id !== session.tabId || payload.token !== session.token) return;
  session.suspended = true;
  session.candidate = {
    selector: payload.candidateSelector || session.selector,
    unique: Boolean(payload.unique),
    matches: Number(payload.matches) || 0,
  };
  await persist();
  broadcastStateSync("suspended", { reason: "The selected element is no longer connected to the page. Studio kept your draft and suspended live edits." });
}

async function handleContentTargetChanged(sender, payload) {
  if (!session || sender.tab?.id !== session.tabId || payload.token !== session.token) return;
  if (payload.values) session.values = { ...payload.values };
  session.conflicts = mergeConflicts(
    session.conflicts,
    (payload.conflicts ?? []).map((entry) => ({ ...entry, reason: entry.reason || "site-changed-during-session" })),
  );
  await persist();
  broadcastStateSync("live", { reason: "The page changed a Studio-owned property. Studio preserved the page's newer value and released its override." });
}

async function handleContentRouteChanged(sender) {
  if (!session || sender.tab?.id !== session.tabId) return;
  await cleanupLive({ reason: "navigation", origin: "system", alreadyGone: true });
  notifySidebar("error", { code: "TARGET_LOST", message: "The page navigated. The live session ended and Studio kept your draft." });
}

async function handleContentMessage(message, sender, sendResponse) {
  if (!message || message.channel !== "cs-internal" || message.from !== "content") return false;
  if (sender?.id !== chrome.runtime.id) return false;
  if ((sender.frameId ?? 0) !== 0) return false;
  await runtimeReady;
  try {
    switch (message.type) {
      case "cs.selected":
        await handleContentSelected(sender, message.payload);
        break;
      case "cs.reselected":
        await handleContentReselected(sender, message.payload);
        break;
      case "cs.picker.cancelled":
        notifySidebar("pickerCancelled", {});
        break;
      case "cs.target.lost":
        await handleContentTargetLost(sender, message.payload);
        break;
      case "cs.target.changed":
        await handleContentTargetChanged(sender, message.payload);
        break;
      case "cs.route.changed":
        await handleContentRouteChanged(sender);
        break;
      default:
        break;
    }
    sendResponse({ ok: true });
  } catch (error) {
    recordError(ERROR_CODES.INTERNAL, error?.message || "Content event failed.");
    sendResponse({ ok: false, message: error?.message || "Content event failed." });
  }
  return true;
}

/* ----------------------------- Sidebar requests ----------------------------- */

function sanitizeCaptureOptions(raw) {
  return {
    redactText: raw?.redactText !== false,
    sampleText: typeof raw?.sampleText === "string" ? raw.sampleText.slice(0, 80) : "",
    omitExternal: raw?.omitExternal !== false,
  };
}

function requireSessionForCapture() {
  if (!session) throw new AppError(ERROR_CODES.NO_SESSION, "Pick and lock an element before sending it to Studio.");
  if (session.suspended) throw new AppError(ERROR_CODES.TARGET_SUSPENDED, "The selected element was replaced. Reselect it before sending the component.");
}

async function transferToStudio(options) {
  requireSessionForCapture();
  const result = await contentRequest(session.tabId, "cs.capture.commit", { options }, 30000);
  if (!result.ok) throw new AppError(result.code || ERROR_CODES.INTERNAL, result.message || "Could not capture the selected component.");
  const snapshot = result.snapshot;
  if (!snapshot || typeof snapshot !== "object") throw new AppError(ERROR_CODES.INTERNAL, "The page returned an invalid snapshot.");
  const bytes = snapshot.stats?.estimatedBytes ?? JSON.stringify(snapshot).length;
  if (bytes > LIMITS.maxCaptureBytes) {
    throw new AppError(
      ERROR_CODES.TOO_LARGE,
      `This capture is ${(bytes / 1024 / 1024).toFixed(2)} MB, above the ${(LIMITS.maxCaptureBytes / 1024 / 1024).toFixed(1)} MB limit. Select a smaller component or reduce its subtree.`,
      { bytes, limit: LIMITS.maxCaptureBytes },
    );
  }
  pendingTransfer = {
    transferId: newId("tr"),
    snapshot,
    summary: {
      selector: snapshot.source?.selector || session.selector,
      root: snapshot.root?.tag || session.tag,
      estimatedBytes: bytes,
      elements: snapshot.stats?.elements ?? 1,
    },
    expiresAt: Date.now() + LIMITS.pendingTransferMs,
    approvedAt: Date.now(),
    sessionId: session.sessionId,
    docId: session.docId,
    status: "pending",
    deliveredTo: null,
  };
  const client = findExistingWorkspaceClient();
  if (client) {
    pairIntent = false;
    pendingForClient(client);
    await persist();
    notifyState();
    return { delivery: "sent", transferId: pendingTransfer.transferId, expiresAt: pendingTransfer.expiresAt, workspace: pairedClientInfo() };
  }
  pairIntent = true;
  await persist();
  await openWorkspaceTab("pair");
  return { delivery: "pending", transferId: pendingTransfer.transferId, expiresAt: pendingTransfer.expiresAt, workspace: workspaceDisplay() };
}

function disconnectViaSidebar() {
  return cleanupLive({ reason: "disconnected", origin: "sidebar" });
}

async function handleSidebarRequest(type, payload = {}) {
  switch (type) {
    case "sidebar.ready": {
      if (!session) {
        const candidate = await resolveInitialCandidateTab();
        if ((candidate && isWebUrl(candidate.url || candidate.pendingUrl || "")) || (candidate && !isRestrictedUrl(candidate.url))) {
          pinnedCandidateTabId = candidate.id;
          if (isWebUrl(candidate.url)) lastActiveWebTabId = candidate.id;
        }
      }
      let inspect = null;
      if (session) {
        const result = await contentRequest(session.tabId, "cs.inspect", {}, 8000);
        if (result.ok) inspect = result.inspect;
        else if (result.code === "TARGET_LOST") {
          session.suspended = true;
          session.candidate = session.candidate ?? { selector: session.selector, unique: false };
          await persist();
        }
      }
      await persist();
      return { state: await buildSidebarState(), inspect };
    }
    case "picker.start": {
      const existingTabId = session?.tabId ?? pinnedCandidateTabId;
      let tab = await safeTab(existingTabId);
      if (!tab) tab = await resolveActiveWebTab();
      if (!tab)
        throw new AppError(ERROR_CODES.NO_SESSION, "No inspectable web tab is available. Open an http(s) page, then use the Component Studio toolbar button.");
      if (session) await cleanupLive({ reason: "replaced", origin: "system" });
      const injected = await ensureContent(tab);
      pinnedCandidateTabId = tab.id;
      authorizedTabId = tab.id;
      const result = await contentRequest(tab.id, "cs.picker.start", {}, 5000);
      if (!result.ok) throw new AppError(result.code || ERROR_CODES.INTERNAL, result.message || "Could not start picking.");
      await persist();
      return { state: await buildSidebarState({ picking: true }), docId: injected.docId, target: await candidateTarget(tab.id) };
    }
    case "picker.cancel": {
      if (session) await contentRequest(session.tabId, "cs.picker.cancel", {}, 3000);
      else if (pinnedCandidateTabId) await contentRequest(pinnedCandidateTabId, "cs.picker.cancel", {}, 3000);
      return { ok: true };
    }
    case "selection.relative": {
      if (!session) throw new AppError(ERROR_CODES.NO_SESSION, "Pick an element first.");
      const result = await contentRequest(session.tabId, "cs.relative", { direction: payload.direction }, 5000);
      if (!result?.ok) throw new AppError(result?.code || ERROR_CODES.NOT_ALLOWED, result?.message || "There is no element in that direction.");
      return { ok: true };
    }
    case "selection.ancestor": {
      if (!session) throw new AppError(ERROR_CODES.NO_SESSION, "Pick an element first.");
      const result = await contentRequest(session.tabId, "cs.ancestor", { levels: Number(payload.levels) || 1 }, 5000);
      if (!result?.ok) throw new AppError(result?.code || ERROR_CODES.NOT_ALLOWED, result?.message || "That ancestor is not available.");
      return { ok: true };
    }
    case "palette.page": {
      if (!session) throw new AppError(ERROR_CODES.NO_SESSION, "Pick an element first.");
      const result = await contentRequest(session.tabId, "cs.palette.page", {}, 8000);
      if (!result?.ok) throw new AppError(result?.code || ERROR_CODES.INTERNAL, result?.message || "Could not scan page colors.");
      return { palette: result.palette };
    }
    case "selection.reselect": {
      if (!session) throw new AppError(ERROR_CODES.NO_SESSION, "Pick an element first.");
      if (!session.candidate || !session.candidate.unique)
        throw new AppError(ERROR_CODES.NOT_ALLOWED, "Reselect needs a verified unique candidate. Pick the element again to confirm identity.");
      const candidateSelector = payload.selector || session.candidate.selector;
      if (candidateSelector !== session.candidate.selector)
        throw new AppError(ERROR_CODES.NOT_ALLOWED, "Only the verified candidate selector can be reselected.");
      const result = await contentRequest(session.tabId, "cs.reselect", { selector: candidateSelector }, 8000);
      if (!result?.ok) throw new AppError(result?.code || ERROR_CODES.TARGET_LOST, result?.message || "Could not reselect the candidate.");
      return { ok: true };
    }
    case "apply.request": {
      const changes = validatePreviewChanges(payload.changes);
      if (!changes.ok) throw new AppError(ERROR_CODES.INVALID_VALUE, changes.error);
      if (!Number.isInteger(payload.baseRevision)) throw new AppError(ERROR_CODES.BAD_REQUEST, "A base revision is required.");
      const result = await commitLive({ origin: "sidebar", changes: changes.changes, baseRevision: payload.baseRevision });
      if (!result.ok) throw new AppError(result.code, result.message, result.details);
      return { state: currentState(), changes: result.changes, revision: result.revision, target: result.target };
    }
    case "command.undo": {
      const result = await undoLive();
      if (!result.ok) throw new AppError(result.code, result.message, result.details);
      return { state: result.state, revision: result.revision };
    }
    case "command.redo": {
      const result = await redoLive();
      if (!result.ok) throw new AppError(result.code, result.message, result.details);
      return { state: result.state, revision: result.revision };
    }
    case "command.revert":
      return disconnectViaSidebar();
    case "compare.set": {
      if (!session) throw new AppError(ERROR_CODES.NO_SESSION, "Pick an element first.");
      if (session.suspended) throw new AppError(ERROR_CODES.TARGET_SUSPENDED, "The selected element was replaced. Reselect it first.");
      const result = await contentRequest(session.tabId, "cs.compare", { active: Boolean(payload.active) }, 4000);
      if (!result?.ok) throw new AppError(result?.code || ERROR_CODES.INTERNAL, result?.message || "Could not change the comparison view.");
      return { active: Boolean(result.active) };
    }
    case "capture.prepare": {
      requireSessionForCapture();
      const options = sanitizeCaptureOptions(payload.options);
      const result = await contentRequest(session.tabId, "cs.capture.prepare", { options }, 30000);
      if (!result.ok) throw new AppError(result.code || ERROR_CODES.INTERNAL, result.message || "Could not prepare the capture.");
      const preview = result.preview;
      const bytes = preview?.snapshot?.stats?.estimatedBytes ?? JSON.stringify(preview).length;
      if (bytes > LIMITS.maxCaptureBytes) {
        throw new AppError(
          ERROR_CODES.TOO_LARGE,
          `This capture is ${(bytes / 1024 / 1024).toFixed(2)} MB, above the ${(LIMITS.maxCaptureBytes / 1024 / 1024).toFixed(1)} MB limit. Select a smaller component or reduce its subtree.`,
          { bytes, limit: LIMITS.maxCaptureBytes },
        );
      }
      return { preview, options };
    }
    case "capture.commit": {
      const options = sanitizeCaptureOptions(payload.options);
      return transferToStudio(options);
    }
    case "transfer.cancel": {
      if (!pendingTransfer) throw new AppError("NO_TRANSFER", "There is no pending transfer to cancel.");
      if (pendingTransfer.status === "delivered")
        throw new AppError(
          "TRANSFER_DELIVERED",
          "The workspace already received this transfer. Use Disconnect or close the workspace tab to stop the session.",
        );
      pendingTransfer = null;
      pairIntent = false;
      await persist();
      notifyState();
      return { ok: true, state: await buildSidebarState() };
    }
    case "connect.workspace": {
      if (!session) throw new AppError(ERROR_CODES.NO_SESSION, "Pick an element first, then connect the workspace.");
      if (session.suspended) throw new AppError(ERROR_CODES.TARGET_SUSPENDED, "The selected element was replaced. Reselect it before connecting.");
      const client = findExistingWorkspaceClient();
      if (client) {
        paired = true;
        pairedClientId = client.clientId;
        pairIntent = false;
        await persist();
        sendPanelStateToClient(client, { requestId: newId("pair") });
        if (pendingTransfer) pendingForClient(client);
        notifyState();
        return { mode: "existing", state: await buildSidebarState(), workspace: pairedClientInfo() };
      }
      pairIntent = true;
      await persist();
      await openWorkspaceTab("pair");
      return { mode: "opened", state: await buildSidebarState(), workspace: workspaceDisplay() };
    }
    case "open.studio": {
      await openWorkspaceTab("open");
      return { opened: true, workspace: workspaceDisplay() };
    }
    case "target.retarget": {
      const tab = await resolveActiveWebTab();
      if (!tab) throw new AppError(ERROR_CODES.NO_SESSION, "No inspectable web tab is active. Switch to a normal web page and try again.");
      if (tab.id === pinnedCandidateTabId && !session) return { state: await buildSidebarState(), target: await candidateTarget(tab.id) };
      if (session) await cleanupLive({ reason: "retargeted", origin: "sidebar" });
      pinnedCandidateTabId = tab.id;
      authorizedTabId = tab.id;
      await persist();
      return { state: await buildSidebarState(), target: await candidateTarget(tab.id) };
    }
    case "disconnect":
      return disconnectViaSidebar();
    case "diagnostics": {
      const manifest = chrome.runtime.getManifest();
      let activeTab;
      try {
        const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
        activeTab = tabs[0] ? { id: tabs[0].id, isWeb: isWebUrl(tabs[0].url), windowId: tabs[0].windowId } : null;
      } catch {
        activeTab = null;
      }
      return {
        version: manifest.version,
        mode: runtimeConfig.mode,
        extensionId: runtimeConfig.extensionId,
        workspace: workspaceDisplay(),
        permissions: manifest.permissions ?? [],
        hostPermissions: manifest.host_permissions ?? [],
        allowedWorkspaces: runtimeConfig.allowedWorkspaces.map((rule) => `${rule.origin}${rule.pathPrefix}`),
        target: session ? targetSummary() : await candidateTarget(pinnedCandidateTabId),
        session: session
          ? {
              sessionId: session.sessionId,
              revision: session.revision,
              suspended: session.suspended,
              values: Object.keys(session.values).length,
              conflicts: session.conflicts.length,
              paired: Boolean(paired),
              pairedClientId,
            }
          : null,
        activeTab,
        lastActiveWebTabId,
        recentErrors,
        storage: "chrome.storage.session for recovery metadata; project data stays in the website's IndexedDB.",
      };
    }
    default:
      throw new AppError(ERROR_CODES.BAD_REQUEST, `Unknown sidebar request “${type}”.`);
  }
}

/* ----------------------------- Ports and browser events ----------------------------- */

function onSidebarConnect(port) {
  if (port.name !== "cs-sidebar") {
    try {
      port.disconnect();
    } catch {
      /* ignore */
    }
    return;
  }
  sidebarPorts.add(port);
  port.onMessage.addListener((raw) => {
    const requestId = raw?.requestId;
    runtimeReady
      .then(() => handleSidebarRequest(raw?.type, raw?.payload ?? {}))
      .then((data) => {
        try {
          port.postMessage({ kind: "response", requestId, ok: true, data });
        } catch {
          /* disconnected */
        }
      })
      .catch((error) => {
        const code = error instanceof AppError ? error.code : ERROR_CODES.INTERNAL;
        const message = error?.message || "The request failed.";
        if (code !== ERROR_CODES.STALE_REVISION) recordError(code, message);
        try {
          port.postMessage({ kind: "response", requestId, ok: false, error: { code, message, details: error?.details } });
        } catch {
          /* disconnected */
        }
      });
  });
  port.onDisconnect.addListener(() => {
    sidebarPorts.delete(port);
  });
}

async function onActionClicked(tab) {
  try {
    await chrome.sidePanel.open({ windowId: tab.windowId });
  } catch (error) {
    recordError("SIDEPANEL", `Could not open the sidebar: ${error?.message || "browser error"}`);
  }
  await runtimeReady;
  authorizedTabId = tab.id;
  pinnedCandidateTabId = tab.id;
  if (isWebUrl(tab.url)) lastActiveWebTabId = tab.id;
  await persist();
  notifyState();
}

async function onTabRemoved(tabId) {
  await runtimeReady;
  if (session && session.tabId === tabId) {
    await cleanupLive({ reason: "target-closed", origin: "system", alreadyGone: true });
    notifySidebar("error", { code: "TARGET_LOST", message: "The source tab was closed. The live session ended and Studio kept your draft." });
  }
  if (pinnedCandidateTabId === tabId) {
    pinnedCandidateTabId = null;
    await persist();
    notifyState();
  }
}

async function onTabUpdated(tabId, changeInfo, tab) {
  await runtimeReady;
  if (isWebUrl(tab.url || changeInfo.url)) lastActiveWebTabId = tabId;
  if (session && session.tabId === tabId) {
    const navigated = Boolean(changeInfo.url) || changeInfo.status === "loading";
    if (navigated) {
      await cleanupLive({ reason: "navigation", origin: "system", alreadyGone: changeInfo.status === "loading" && !changeInfo.url });
      notifySidebar("error", { code: "TARGET_LOST", message: "The source page navigated. The live session ended and Studio kept your draft." });
    }
  }
}

async function onTabActivated(activeInfo) {
  await runtimeReady;
  const tab = await safeTab(activeInfo.tabId);
  if (tab && isWebUrl(tab.url || tab.pendingUrl)) lastActiveWebTabId = tab.id;
}

chrome.runtime.onInstalled.addListener(() => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: false }).catch(() => {});
});
chrome.runtime.onStartup.addListener(() => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: false }).catch(() => {});
});
chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: false }).catch(() => {});
chrome.action.onClicked.addListener((tab) => {
  onActionClicked(tab).catch((error) => recordError("ACTION", error?.message || "Action click failed."));
});
chrome.runtime.onConnect.addListener(onSidebarConnect);
chrome.runtime.onConnectExternal.addListener(onExternalConnect);
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  handleContentMessage(message, sender, sendResponse).catch((error) => {
    recordError(ERROR_CODES.INTERNAL, error?.message || "Message handler failed.");
    try {
      sendResponse({ ok: false, message: "Message handler failed." });
    } catch {
      /* ignore */
    }
  });
  return true;
});
chrome.tabs.onRemoved.addListener((tabId) => {
  onTabRemoved(tabId).catch(() => {});
});
chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  onTabUpdated(tabId, changeInfo, tab).catch(() => {});
});
chrome.tabs.onActivated.addListener((activeInfo) => {
  onTabActivated(activeInfo).catch(() => {});
});

export { isAllowedWorkspaceUrl };
