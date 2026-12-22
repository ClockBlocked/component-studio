/**
 * Local persistence for the workspace. Projects live in IndexedDB scoped by
 * deployment origin + base path. UI preferences use localStorage separately.
 */

const DB_VERSION = 1;
const STORE = "projects";
let dbPromise = null;

export class StorageError extends Error {
  constructor(code, message, cause) {
    super(message);
    this.name = "StorageError";
    this.code = code;
    this.cause = cause;
  }
}

function dbName() {
  const base = import.meta.env.BASE_URL || "/";
  return `component-studio@${location.origin}${base}`;
}

function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new StorageError("unavailable", "IndexedDB is not available in this browser context. Private browsing or strict storage settings can block it."));
      return;
    }
    let request;
    try {
      request = indexedDB.open(dbName(), DB_VERSION);
    } catch (error) {
      reject(new StorageError("unavailable", "The local project database could not be opened.", error));
      return;
    }
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE)) {
        const store = db.createObjectStore(STORE, { keyPath: "id" });
        store.createIndex("updatedAt", "updatedAt");
      }
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => db.close();
      resolve(db);
    };
    request.onerror = () => {
      const error = request.error;
      const message =
        error?.name === "QuotaExceededError"
          ? "Browser storage is full. Delete archived projects or export a backup, then try again."
          : `Local project storage is unavailable: ${error?.message || "unknown error"}.`;
      reject(new StorageError(error?.name === "QuotaExceededError" ? "quota" : "unavailable", message, error));
    };
    request.onblocked = () => {
      reject(new StorageError("blocked", "Another tab is holding an older version of the project database. Close other Studio tabs and retry."));
    };
  });
  dbPromise.catch(() => {
    dbPromise = null;
  });
  return dbPromise;
}

function wrapRequest(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => {
      const error = request.error;
      const quota = error?.name === "QuotaExceededError";
      reject(
        new StorageError(
          quota ? "quota" : "unavailable",
          quota
            ? "Browser storage is full. Export a backup and delete projects you no longer need."
            : `Local storage failed: ${error?.message || "unknown error"}.`,
          error,
        ),
      );
    };
  });
}

function wrapTransaction(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => {
      const error = tx.error;
      const quota = error?.name === "QuotaExceededError";
      reject(
        new StorageError(
          quota ? "quota" : "unavailable",
          quota
            ? "Browser storage is full. Export a backup and delete projects you no longer need."
            : `Local storage failed: ${error?.message || "unknown error"}.`,
          error,
        ),
      );
    };
    tx.onabort = () => reject(new StorageError("aborted", tx.error?.message || "The storage transaction was aborted."));
  });
}

export async function listProjects() {
  const db = await openDb();
  const tx = db.transaction(STORE, "readonly");
  const all = await wrapRequest(tx.objectStore(STORE).getAll());
  return all.sort((a, b) => String(b.updatedAt || "").localeCompare(String(a.updatedAt || "")));
}

export async function getProject(id) {
  const db = await openDb();
  const tx = db.transaction(STORE, "readonly");
  return (await wrapRequest(tx.objectStore(STORE).get(id))) || null;
}

/**
 * Save only when this draft is not older than the stored copy. If another tab
 * saved a newer revision, reject instead of silently overwriting its work.
 */
export async function saveProject(project, options = {}) {
  const db = await openDb();
  const tx = db.transaction(STORE, "readwrite");
  const store = tx.objectStore(STORE);
  const existing = await wrapRequest(store.get(project.id));
  if (existing && !options.force && (existing.rev || 0) > (project.rev || 0)) {
    tx.abort();
    throw new StorageError("conflict", "This project was changed in another tab after you opened it. Your draft was not saved over the newer copy.", {
      existingRev: existing.rev,
    });
  }
  const next = JSON.parse(JSON.stringify(project));
  next.rev = existing ? (existing.rev || 0) + 1 : 1;
  next.updatedAt = next.updatedAt || new Date().toISOString();
  store.put(next);
  await wrapTransaction(tx);
  return next;
}

export async function deleteProjectById(id) {
  const db = await openDb();
  const tx = db.transaction(STORE, "readwrite");
  tx.objectStore(STORE).delete(id);
  await wrapTransaction(tx);
}

export async function clearAllProjects() {
  const db = await openDb();
  const tx = db.transaction(STORE, "readwrite");
  tx.objectStore(STORE).clear();
  await wrapTransaction(tx);
}

export async function storageInfo() {
  const info = { db: dbName(), persisted: false, usage: null, quota: null };
  try {
    if (navigator.storage?.persisted) info.persisted = await navigator.storage.persisted();
    if (navigator.storage?.estimate) {
      const estimate = await navigator.storage.estimate();
      info.usage = estimate.usage ?? null;
      info.quota = estimate.quota ?? null;
    }
  } catch {
    // Estimates are optional.
  }
  return info;
}

/* ----------------------------- Preferences and drafts ----------------------------- */

const PREFIX = "cs.studio.";

export function readPref(key, fallback = null) {
  try {
    const raw = localStorage.getItem(`${PREFIX}${key}`);
    return raw === null ? fallback : JSON.parse(raw);
  } catch {
    return fallback;
  }
}

export function writePref(key, value) {
  try {
    localStorage.setItem(`${PREFIX}${key}`, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

export function removePref(key) {
  try {
    localStorage.removeItem(`${PREFIX}${key}`);
  } catch {
    // Ignore unavailable storage.
  }
}

/** Small synchronous safety copy so a refresh during a debounce does not lose the draft. */
export function writeDraftCopy(project) {
  try {
    const copy = { ...project, assets: project.assets ?? [], savedAt: new Date().toISOString() };
    const text = JSON.stringify(copy);
    if (text.length > 1200000) return false;
    localStorage.setItem(`${PREFIX}draft.${project.id}`, text);
    return true;
  } catch {
    return false;
  }
}

export function readDraftCopy(id) {
  try {
    const raw = localStorage.getItem(`${PREFIX}draft.${id}`);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function clearDraftCopy(id) {
  try {
    localStorage.removeItem(`${PREFIX}draft.${id}`);
  } catch {
    // Ignore.
  }
}

export function clearDraftCopies() {
  try {
    for (let i = localStorage.length - 1; i >= 0; i -= 1) {
      const key = localStorage.key(i);
      if (key && key.startsWith(`${PREFIX}draft.`)) localStorage.removeItem(key);
    }
  } catch {
    // Ignore.
  }
}

export { dbName as storageNamespace };
