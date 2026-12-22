import { PROTOCOL_VERSION, MAX_VALUE_LENGTH, DEFAULT_LIMITS } from "./constants.js";
import { isCustomProperty, isSafeCustomProperty, isUnsafeCssValue, validateValue, PROPERTY_BY_CSS } from "./properties.js";

export const MESSAGE_TYPES = {
  // workspace -> extension
  HELLO: "studio.hello",
  SESSION_REQUEST: "session.request",
  PREVIEW_REQUEST: "preview.request",
  PREVIEW_REVERT: "preview.revert",
  SESSION_CLOSED: "session.closed",
  TRANSFER_ACK: "transfer.ack",
  // extension -> workspace
  STUDIO_READY: "studio.ready",
  SESSION_READY: "session.ready",
  SELECTION_CHANGED: "selection.changed",
  COMPONENT_RECEIVED: "component.received",
  PREVIEW_APPLIED: "preview.applied",
  REQUEST_ERROR: "request.error",
  STATE_SYNC: "state.sync",
};

export const WS_TO_EXT = new Set([
  MESSAGE_TYPES.HELLO,
  MESSAGE_TYPES.SESSION_REQUEST,
  MESSAGE_TYPES.PREVIEW_REQUEST,
  MESSAGE_TYPES.PREVIEW_REVERT,
  MESSAGE_TYPES.SESSION_CLOSED,
  MESSAGE_TYPES.TRANSFER_ACK,
]);

export const EXT_TO_WS = new Set([
  MESSAGE_TYPES.STUDIO_READY,
  MESSAGE_TYPES.SESSION_READY,
  MESSAGE_TYPES.SELECTION_CHANGED,
  MESSAGE_TYPES.COMPONENT_RECEIVED,
  MESSAGE_TYPES.PREVIEW_APPLIED,
  MESSAGE_TYPES.REQUEST_ERROR,
  MESSAGE_TYPES.STATE_SYNC,
  MESSAGE_TYPES.SESSION_CLOSED,
]);

export const ERROR_CODES = {
  BAD_REQUEST: "BAD_REQUEST",
  UNSUPPORTED_VERSION: "UNSUPPORTED_VERSION",
  UNKNOWN_TYPE: "UNKNOWN_TYPE",
  NOT_ALLOWED: "NOT_ALLOWED",
  NOT_PAIRED: "NOT_PAIRED",
  NO_SESSION: "NO_SESSION",
  STALE_REVISION: "STALE_REVISION",
  TARGET_LOST: "TARGET_LOST",
  TARGET_SUSPENDED: "TARGET_SUSPENDED",
  INVALID_PROPERTY: "INVALID_PROPERTY",
  INVALID_VALUE: "INVALID_VALUE",
  STYLE_BLOCKED: "STYLE_BLOCKED",
  TRANSFER_EXPIRED: "TRANSFER_EXPIRED",
  TOO_LARGE: "TOO_LARGE",
  INTERNAL: "INTERNAL",
};

const ID_RE = /^[a-zA-Z0-9_-]{6,100}$/;
const REQUEST_ID_RE = /^[a-zA-Z0-9_.:-]{6,100}$/;
const CLIENT_ID_RE = /^[a-zA-Z0-9_-]{6,100}$/;
const ORIGIN_RE = /^https?:\/\/[^\s]+$/i;

export function newId(prefix = "id") {
  const random = globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
  return `${prefix}-${random}`;
}

export function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
}

function fail(error) {
  return { ok: false, error };
}

function byteLength(value) {
  try {
    return new TextEncoder().encode(JSON.stringify(value)).length;
  } catch {
    return Infinity;
  }
}

function checkPayloadKeys(payload, allowed, required = []) {
  for (const key of Object.keys(payload)) if (!allowed.includes(key)) return `Unexpected field “${key}”.`;
  for (const key of required) if (!(key in payload)) return `Missing field “${key}”.`;
  return null;
}

export function validatePreviewChange(change) {
  if (!isPlainObject(change)) return { ok: false, error: "Each change must be an object." };
  const keyError = checkPayloadKeys(change, ["property", "value", "remove", "priority"], ["property"]);
  if (keyError) return { ok: false, error: keyError };
  const { property } = change;
  if (typeof property !== "string" || property.length === 0 || property.length > 80) return { ok: false, error: "Invalid property name." };
  const custom = isCustomProperty(property);
  const definition = custom ? null : PROPERTY_BY_CSS[property];
  if (!custom && !definition) return { ok: false, error: `Property “${property}” is not allowed for live preview.` };
  const priority = change.priority ?? "normal";
  if (!["normal", "important"].includes(priority)) return { ok: false, error: "Priority must be normal or important." };
  const remove = change.remove === true;
  if (remove) {
    if (change.value !== undefined && change.value !== null) return { ok: false, error: "A remove operation must not include a value." };
    return { ok: true, change: { property, remove: true, priority } };
  }
  if (typeof change.value !== "string" || change.value.length === 0 || change.value.length > MAX_VALUE_LENGTH)
    return { ok: false, error: "Enter a valid CSS value." };
  if (custom) {
    if (!isSafeCustomProperty(property, change.value) || isUnsafeCssValue(change.value)) return { ok: false, error: `Invalid value for ${property}.` };
    return { ok: true, change: { property, value: change.value.trim(), priority } };
  }
  const validation = validateValue(definition, change.value, { priority });
  if (!validation.ok) return { ok: false, error: validation.error };
  return { ok: true, change: { property, value: validation.value, priority } };
}

export function validatePreviewChanges(changes) {
  if (!Array.isArray(changes) || changes.length === 0) return fail("At least one change is required.");
  if (changes.length > 30) return fail("No more than 30 changes are allowed in one request.");
  const output = [];
  for (const change of changes) {
    const result = validatePreviewChange(change);
    if (!result.ok) return fail(result.error);
    output.push(result.change);
  }
  return { ok: true, changes: output };
}

function validateTarget(target) {
  if (!isPlainObject(target)) return fail("Invalid target summary.");
  const error = checkPayloadKeys(target, ["selector", "tag", "pageUrl", "pageTitle", "suspended", "candidate", "shadowBoundary"], ["selector", "tag"]);
  if (error) return fail(error);
  if (typeof target.selector !== "string" || !target.selector || target.selector.length > 900) return fail("Invalid target selector.");
  if (typeof target.tag !== "string" || target.tag.length > 80) return fail("Invalid target tag.");
  return { ok: true };
}

function validateStatePayload(state) {
  if (!isPlainObject(state)) return fail("Invalid live state.");
  const error = checkPayloadKeys(state, ["revision", "values", "conflicts", "status"], ["revision"]);
  if (error) return fail(error);
  if (!Number.isInteger(state.revision) || state.revision < 0) return fail("Invalid revision.");
  if (state.values !== undefined) {
    if (!isPlainObject(state.values)) return fail("Invalid live values.");
    for (const [property, entry] of Object.entries(state.values)) {
      if (typeof property !== "string" || property.length > 80 || !isPlainObject(entry)) return fail("Invalid live value entry.");
      if (entry.value !== null && typeof entry.value !== "string") return fail("Invalid live value.");
    }
  }
  return { ok: true };
}

/**
 * Validate the shared external protocol envelope and its payload.
 * direction is "ws->ext" (website to extension) or "ext->ws".
 */
export function validateMessage(message, direction, options = {}) {
  const maxBytes = options.maxBytes ?? DEFAULT_LIMITS.maxMessageBytes;
  if (!isPlainObject(message)) return fail("Message must be an object.");
  if (byteLength(message) > maxBytes) return fail("Message is larger than the configured limit.");
  const { type, protocolVersion, requestId, sessionId, componentId, revision, payload } = message;
  if (typeof type !== "string") return fail("Message type is required.");
  if (protocolVersion !== PROTOCOL_VERSION)
    return { ok: false, error: `Unsupported protocol version. Expected ${PROTOCOL_VERSION}.`, code: ERROR_CODES.UNSUPPORTED_VERSION };
  const allowed = direction === "ws->ext" ? WS_TO_EXT : EXT_TO_WS;
  if (!allowed.has(type)) return { ok: false, error: `Message type “${type}” is not allowed in this direction.`, code: ERROR_CODES.UNKNOWN_TYPE };
  if (typeof requestId !== "string" || !REQUEST_ID_RE.test(requestId)) return fail("Invalid request ID.");
  if (sessionId !== undefined && (typeof sessionId !== "string" || !ID_RE.test(sessionId))) return fail("Invalid session ID.");
  if (componentId !== undefined && (typeof componentId !== "string" || !CLIENT_ID_RE.test(componentId))) return fail("Invalid component ID.");
  if (revision !== undefined && (!Number.isInteger(revision) || revision < 0)) return fail("Invalid revision.");
  if (!isPlainObject(payload)) return fail("Payload must be an object.");

  switch (type) {
    case MESSAGE_TYPES.HELLO: {
      const error = checkPayloadKeys(payload, ["clientId", "extensionId", "workspaceUrl"], ["clientId"]);
      if (error) return fail(error);
      if (typeof payload.clientId !== "string" || !CLIENT_ID_RE.test(payload.clientId)) return fail("Invalid client ID.");
      if (payload.workspaceUrl !== undefined && (typeof payload.workspaceUrl !== "string" || !ORIGIN_RE.test(payload.workspaceUrl)))
        return fail("Invalid workspace URL.");
      break;
    }
    case MESSAGE_TYPES.SESSION_REQUEST: {
      const error = checkPayloadKeys(payload, ["clientId"], ["clientId"]);
      if (error) return fail(error);
      if (typeof payload.clientId !== "string" || !CLIENT_ID_RE.test(payload.clientId)) return fail("Invalid client ID.");
      break;
    }
    case MESSAGE_TYPES.PREVIEW_REQUEST: {
      const error = checkPayloadKeys(payload, ["clientId", "changes"], ["clientId", "changes"]);
      if (error) return fail(error);
      if (typeof payload.clientId !== "string" || !CLIENT_ID_RE.test(payload.clientId)) return fail("Invalid client ID.");
      if (!sessionId) return fail("sessionId is required.");
      if (!Number.isInteger(revision) || revision < 0) return fail("Base revision is required.");
      const changes = validatePreviewChanges(payload.changes);
      if (!changes.ok) return { ok: false, error: changes.error, code: ERROR_CODES.INVALID_VALUE };
      return { ok: true, message: { ...message, payload: { clientId: payload.clientId, changes: changes.changes } } };
    }
    case MESSAGE_TYPES.PREVIEW_REVERT: {
      const error = checkPayloadKeys(payload, ["clientId", "properties"], ["clientId"]);
      if (error) return fail(error);
      if (typeof payload.clientId !== "string" || !CLIENT_ID_RE.test(payload.clientId)) return fail("Invalid client ID.");
      if (!sessionId) return fail("sessionId is required.");
      if (!Number.isInteger(revision) || revision < 0) return fail("Base revision is required.");
      if (payload.properties !== undefined) {
        if (!Array.isArray(payload.properties) || payload.properties.length > 60) return fail("Invalid property list.");
        for (const property of payload.properties) {
          if (typeof property !== "string" || (!isCustomProperty(property) && !PROPERTY_BY_CSS[property])) return fail("Invalid property in revert list.");
        }
      }
      break;
    }
    case MESSAGE_TYPES.SESSION_CLOSED: {
      const error = checkPayloadKeys(payload, ["clientId", "reason"], direction === "ws->ext" ? ["clientId"] : []);
      if (error) return fail(error);
      if (payload.clientId !== undefined && (typeof payload.clientId !== "string" || !CLIENT_ID_RE.test(payload.clientId))) return fail("Invalid client ID.");
      if (!sessionId) return fail("sessionId is required.");
      break;
    }
    case MESSAGE_TYPES.TRANSFER_ACK: {
      const error = checkPayloadKeys(payload, ["clientId", "transferId"], ["clientId", "transferId"]);
      if (error) return fail(error);
      if (typeof payload.transferId !== "string" || !ID_RE.test(payload.transferId)) return fail("Invalid transfer ID.");
      break;
    }
    case MESSAGE_TYPES.STUDIO_READY: {
      if (payload.paired !== undefined && typeof payload.paired !== "boolean") return fail("Invalid paired flag.");
      break;
    }
    case MESSAGE_TYPES.SESSION_READY: {
      if (!sessionId) return fail("sessionId is required.");
      if (!Number.isInteger(revision) || revision < 0) return fail("Revision is required.");
      const target = validateTarget(payload.target);
      if (!target.ok) return fail(target.error);
      const state = validateStatePayload({ revision, ...payload.state });
      if (!state.ok) return fail(state.error);
      break;
    }
    case MESSAGE_TYPES.SELECTION_CHANGED: {
      const target = validateTarget(payload.target);
      if (!target.ok) return fail(target.error);
      if (!Number.isInteger(payload.revision) || payload.revision < 0) return fail("Revision is required.");
      break;
    }
    case MESSAGE_TYPES.COMPONENT_RECEIVED: {
      const error = checkPayloadKeys(payload, ["transferId", "snapshot", "session", "expiresAt"], ["transferId", "snapshot", "session"]);
      if (error) return fail(error);
      if (typeof payload.transferId !== "string" || !ID_RE.test(payload.transferId)) return fail("Invalid transfer ID.");
      if (!isPlainObject(payload.snapshot)) return fail("Invalid snapshot.");
      if (!isPlainObject(payload.session)) return fail("Invalid session summary.");
      break;
    }
    case MESSAGE_TYPES.PREVIEW_APPLIED: {
      const error = checkPayloadKeys(payload, ["origin", "changes", "state", "target"], ["origin", "changes", "state"]);
      if (error) return fail(error);
      if (!["sidebar", "workspace", "undo", "redo", "revert", "compare", "system"].includes(payload.origin)) return fail("Invalid origin.");
      if (!Array.isArray(payload.changes)) return fail("Invalid change list.");
      const state = validateStatePayload(payload.state);
      if (!state.ok) return fail(state.error);
      break;
    }
    case MESSAGE_TYPES.REQUEST_ERROR: {
      const error = checkPayloadKeys(payload, ["code", "message", "details"], ["code", "message"]);
      if (error) return fail(error);
      if (typeof payload.code !== "string" || typeof payload.message !== "string" || payload.message.length > 500) return fail("Invalid error payload.");
      break;
    }
    case MESSAGE_TYPES.STATE_SYNC: {
      const error = checkPayloadKeys(payload, ["status", "target", "state", "reason"], ["status", "state"]);
      if (error) return fail(error);
      if (!["live", "suspended", "invalid", "paired", "unpaired"].includes(payload.status)) return fail("Invalid sync status.");
      const state = validateStatePayload(payload.state);
      if (!state.ok) return fail(state.error);
      break;
    }
    default:
      return fail("Unhandled message type.");
  }
  return { ok: true, message };
}

export function makeMessage(type, payload, meta = {}) {
  const message = { type, protocolVersion: PROTOCOL_VERSION, requestId: meta.requestId ?? newId("req"), payload };
  if (meta.sessionId) message.sessionId = meta.sessionId;
  if (meta.componentId) message.componentId = meta.componentId;
  if (meta.revision !== undefined) message.revision = meta.revision;
  return message;
}

export function errorMessage(requestId, code, message, details = undefined, meta = {}) {
  const payload = { code, message };
  if (details !== undefined) payload.details = details;
  return {
    type: MESSAGE_TYPES.REQUEST_ERROR,
    protocolVersion: PROTOCOL_VERSION,
    requestId: requestId ?? newId("req"),
    payload,
    ...(meta.sessionId ? { sessionId: meta.sessionId } : {}),
  };
}

/** Check a workspace URL against an allowed origin and path prefix. */
export function isAllowedWorkspaceUrl(urlString, rules) {
  let url;
  try {
    url = new URL(urlString);
  } catch {
    return false;
  }
  if (!["http:", "https:"].includes(url.protocol)) return false;
  return rules.some((rule) => {
    if (url.origin !== rule.origin) return false;
    const prefix = rule.pathPrefix || "/";
    return url.pathname === prefix || url.pathname.startsWith(prefix.endsWith("/") ? prefix : `${prefix}/`) || url.pathname === prefix.replace(/\/$/, "");
  });
}
