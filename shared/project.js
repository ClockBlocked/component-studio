import { SCHEMA_VERSION, DEFAULT_LIMITS, COMPONENT_CLASS } from "./constants.js";
import { normalizeVariableName } from "./variables.js";
import { isSafeCustomProperty } from "./properties.js";

export function slugify(value, fallback = "component") {
  const text = String(value ?? "")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return text || fallback;
}

export function exportScopeFor(project) {
  return `cs-${slugify(project.component?.name || project.name, "component")}`;
}

export function newProjectId() {
  return `prj-${globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`}`;
}

export function nowIso() {
  return new Date().toISOString();
}

export function createProject(input = {}) {
  const timestamp = input.createdAt || nowIso();
  const name = String(input.name || "Untitled component").slice(0, 120);
  const component = {
    name: String(input.componentName || name).slice(0, 80),
    html: String(input.html ?? ""),
    css: String(input.css ?? ""),
    js: String(input.js ?? ""),
    overridesCss: String(input.overridesCss ?? ""),
  };
  return {
    schemaVersion: SCHEMA_VERSION,
    id: input.id || newProjectId(),
    name,
    description: String(input.description ?? "").slice(0, 600),
    tags: Array.isArray(input.tags) ? input.tags.map((tag) => String(tag).slice(0, 30)).slice(0, 20) : [],
    favorite: Boolean(input.favorite),
    archived: Boolean(input.archived),
    createdAt: timestamp,
    updatedAt: input.updatedAt || timestamp,
    rev: Number.isInteger(input.rev) ? input.rev : 1,
    component,
    original: {
      html: input.original?.html ?? component.html,
      css: input.original?.css ?? component.css,
      js: input.original?.js ?? component.js,
      overridesCss: input.original?.overridesCss ?? "",
    },
    variables: Array.isArray(input.variables) ? input.variables : [],
    variations: Array.isArray(input.variations) ? input.variations : [],
    checkpoints: Array.isArray(input.checkpoints) ? input.checkpoints : [],
    conversion: input.conversion ?? null,
    liveBinding: input.liveBinding ?? null,
    resolved: input.resolved ?? null,
    resourceReport: Array.isArray(input.resourceReport) ? input.resourceReport : [],
    assets: Array.isArray(input.assets) ? input.assets : [],
    breakpoints: Array.isArray(input.breakpoints)
      ? input.breakpoints
      : [
          { id: "phone", name: "Phone", width: 390, height: 844 },
          { id: "tablet", name: "Tablet", width: 768, height: 1024 },
          { id: "desktop", name: "Desktop", width: 1440, height: 900 },
        ],
  };
}

export function createProjectFromSnapshot(snapshot, options = {}) {
  if (!snapshot || snapshot.kind !== "component-snapshot" || snapshot.schemaVersion !== SCHEMA_VERSION) {
    throw new Error("This snapshot format is not supported.");
  }
  const root = snapshot.root ?? {};
  const baseName = options.name || `${root.tag || "component"}${root.id ? ` #${root.id}` : ""}`;
  const project = createProject({
    name: baseName,
    componentName: options.componentName || root.classes?.[0] || root.tag || "component",
    html: snapshot.html,
    css: snapshot.css,
    overridesCss: snapshot.overridesCss || "",
    js: "",
    tags: options.tags || [],
    resolved: snapshot.resolved ? structuredCloneSafe(snapshot.resolved) : null,
    resourceReport: snapshot.assets || [],
    liveBinding: snapshot.source?.selector
      ? {
          sourceSelector: snapshot.source.selector,
          fragile: Boolean(snapshot.source.fragileSelector),
          pageTitle: snapshot.source.title || "",
          captureRevision: snapshot.captureRevision || "",
          selector: `.${COMPONENT_CLASS} > :first-child`,
          boundAt: nowIso(),
        }
      : null,
    variables: (snapshot.variables ?? [])
      .filter((variable) => normalizeVariableName(variable.name).ok && isSafeCustomProperty(variable.name, variable.value || "initial"))
      .slice(0, 30)
      .map((variable, index) => ({
        id: `var-${index + 1}`,
        name: variable.name,
        group: "other",
        scope: "component",
        value: variable.value || "initial",
        darkValue: "",
      })),
  });
  project.description = `Imported from ${snapshot.source?.title || "a captured component"}. Review text and resources before export.`;
  return project;
}

export function duplicateProject(project, nameSuffix = "copy") {
  const timestamp = nowIso();
  return createProject({
    ...structuredCloneSafe(project),
    id: newProjectId(),
    name: `${project.name} (${nameSuffix})`.slice(0, 120),
    createdAt: timestamp,
    updatedAt: timestamp,
    rev: 1,
    original: structuredCloneSafe(project.original),
  });
}

export function structuredCloneSafe(value) {
  return JSON.parse(JSON.stringify(value));
}

export function createVariation(project, name) {
  return {
    id: `var-${globalThis.crypto?.randomUUID?.() ?? Date.now().toString(36)}`,
    name: String(name || "Variation").slice(0, 80),
    createdAt: nowIso(),
    component: structuredCloneSafe(project.component),
    variables: structuredCloneSafe(project.variables),
  };
}

export function createCheckpoint(project, label) {
  return {
    id: `chk-${globalThis.crypto?.randomUUID?.() ?? Date.now().toString(36)}`,
    label: String(label || "Checkpoint").slice(0, 80),
    createdAt: nowIso(),
    component: structuredCloneSafe(project.component),
    variables: structuredCloneSafe(project.variables),
  };
}

const MAX_HTML = 1500000;
const MAX_CSS = 1500000;
const MAX_JS = 500000;

export function validateProject(project, options = {}) {
  const limits = { ...DEFAULT_LIMITS, ...(options.limits || {}) };
  const errors = [];
  const fail = (message) => errors.push(message);
  if (!project || typeof project !== "object" || Array.isArray(project)) return { ok: false, errors: ["Project file must be a JSON object."] };
  if (project.schemaVersion !== SCHEMA_VERSION) {
    return { ok: false, errors: [`Unsupported project schema version ${project.schemaVersion}. This build supports version ${SCHEMA_VERSION}.`] };
  }
  if (typeof project.id !== "string" || !/^[a-zA-Z0-9_-]{4,120}$/.test(project.id)) fail("Project id is invalid.");
  if (typeof project.name !== "string" || !project.name.trim() || project.name.length > 120) fail("Project name is missing or too long.");
  const component = project.component;
  if (!component || typeof component !== "object") fail("Project component is missing.");
  else {
    for (const field of ["html", "css", "js", "overridesCss"]) {
      if (typeof component[field] !== "string") fail(`component.${field} must be text.`);
    }
    if ((component.html?.length ?? 0) > MAX_HTML) fail("component.html is too large.");
    if ((component.css?.length ?? 0) > MAX_CSS) fail("component.css is too large.");
    if ((component.js?.length ?? 0) > MAX_JS) fail("component.js is too large.");
    if (typeof component.name !== "string" || !component.name.trim()) fail("component.name is missing.");
  }
  if (!Array.isArray(project.variables)) fail("variables must be a list.");
  else {
    for (const [index, variable] of project.variables.entries()) {
      const normalized = normalizeVariableName(variable?.name);
      if (!normalized.ok) fail(`Variable ${index + 1}: ${normalized.error}`);
      if (typeof variable?.value !== "string" || !isSafeCustomProperty(normalized.name || "--x", variable.value))
        fail(`Variable ${index + 1} has an unsafe or empty value.`);
      if (variable?.scope && !["component", "root"].includes(variable.scope)) fail(`Variable ${index + 1} has an invalid scope.`);
    }
  }
  for (const field of ["variations", "checkpoints"]) {
    if (!Array.isArray(project[field])) fail(`${field} must be a list.`);
    else {
      if (project[field].length > 60) fail(`${field} has too many entries.`);
      for (const entry of project[field]) {
        if (!entry || typeof entry.id !== "string" || (typeof entry.name !== "string" && typeof entry.label !== "string"))
          fail(`${field} contains an invalid entry.`);
        if (!entry?.component || typeof entry.component.html !== "string" || typeof entry.component.css !== "string")
          fail(`${field} entry is missing component text.`);
      }
    }
  }
  if (!Array.isArray(project.assets)) fail("assets must be a list.");
  else {
    if (project.assets.length > 80) fail("Too many assets.");
    for (const asset of project.assets) {
      if (!asset || typeof asset !== "object") {
        fail("Asset entry is invalid.");
        continue;
      }
      if (typeof asset.name !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,80}$/.test(asset.name))
        fail(`Asset name “${String(asset.name).slice(0, 40)}” is not safe.`);
      if (typeof asset.dataUrl !== "string" || !/^data:image\/(?:png|jpe?g|gif|webp|avif|bmp|svg\+xml);base64,/i.test(asset.dataUrl))
        fail(`Asset ${asset.name} must be an embedded image.`);
      else {
        const estimated = Math.floor((asset.dataUrl.length - asset.dataUrl.indexOf(",") - 1) * 0.75);
        if (estimated > limits.maxAssetBytes) fail(`Asset ${asset.name} exceeds the ${Math.round(limits.maxAssetBytes / 1024)} KB limit.`);
      }
    }
  }
  if (project.tags !== undefined && (!Array.isArray(project.tags) || project.tags.some((tag) => typeof tag !== "string")))
    fail("tags must be a list of text values.");
  if (project.conversion !== undefined && project.conversion !== null && typeof project.conversion !== "object") fail("conversion must be an object or null.");
  return { ok: errors.length === 0, errors };
}

/** Validate an imported project, then make a safe copy with a fresh identity. */
export function prepareImportedProject(data, options = {}) {
  const validation = validateProject(data, options);
  if (!validation.ok) return { ok: false, errors: validation.errors };
  const copy = structuredCloneSafe(data);
  copy.id = options.id || newProjectId();
  copy.name = String(options.name || data.name).slice(0, 120);
  copy.createdAt = nowIso();
  copy.updatedAt = nowIso();
  copy.rev = 1;
  copy.archived = false;
  copy.liveBinding = null;
  if (typeof DOMPurify !== "undefined") {
    // Executable code stays inert; review is required before running it.
  }
  return { ok: true, project: copy, warnings: copy.component.js.trim() ? ["Imported JavaScript is kept inert until you press Run."] : [] };
}

export function projectToFile(project) {
  const copy = structuredCloneSafe(project);
  delete copy.rev;
  if (copy.liveBinding) {
    copy.liveBinding = {
      sourceSelector: copy.liveBinding.sourceSelector,
      fragile: Boolean(copy.liveBinding.fragile),
      captureRevision: copy.liveBinding.captureRevision || "",
      selector: copy.liveBinding.selector || `.${COMPONENT_CLASS} > :first-child`,
      boundAt: copy.liveBinding.boundAt || "",
    };
  }
  if (copy.resourceReport) {
    copy.resourceReport = copy.resourceReport.map((entry) => ({
      url: String(entry.url ?? "")
        .split(/[?#]/)[0]
        .slice(0, 160),
      kind: entry.kind,
      status: entry.status,
    }));
  }
  return JSON.stringify(copy, null, 2);
}

export function totalVariations(project) {
  return project.variations?.length ?? 0;
}
