import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

export const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

export class ConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = "ConfigError";
  }
}

export function loadStudioConfig() {
  const configPath = path.join(projectRoot, "studio.config.json");
  if (!existsSync(configPath)) throw new ConfigError("studio.config.json is missing.");
  let config;
  try {
    config = JSON.parse(readFileSync(configPath, "utf8"));
  } catch (error) {
    throw new ConfigError(`studio.config.json is not valid JSON: ${error.message}`);
  }
  if (!/^[a-p]{32}$/.test(String(config.extensionId ?? ""))) {
    throw new ConfigError("studio.config.json extensionId must be a 32-character lowercase extension ID (a–p).");
  }
  const basePath = normalizeBasePath(config.basePath ?? "/");
  const devOrigins = Array.isArray(config.devOrigins) ? config.devOrigins : [];
  for (const origin of devOrigins) {
    let parsed;
    try {
      parsed = new URL(origin);
    } catch {
      throw new ConfigError(`studio.config.json devOrigins contains an invalid origin: ${origin}`);
    }
    if (!/^https?:$/.test(parsed.protocol) || parsed.origin !== origin) {
      throw new ConfigError(`devOrigins entries must be plain origins such as http://127.0.0.1:4173: ${origin}`);
    }
  }
  return { ...config, basePath, devOrigins };
}

export function normalizeBasePath(value) {
  let base = String(value ?? "/").trim();
  if (!base.startsWith("/")) base = `/${base}`;
  if (!base.endsWith("/")) base = `${base}/`;
  if (base.includes("//") || base.includes("?") || base.includes("#") || /\s/.test(base)) {
    throw new ConfigError(`basePath must be a clean URL path such as /component-studio/: ${value}`);
  }
  return base;
}

export function validateProductionWorkspaceUrl(rawUrl, basePath) {
  const value = String(rawUrl ?? "").trim();
  if (!value) {
    throw new ConfigError(
      'Production workspaceUrl is not configured. Set "workspaceUrl" in studio.config.json to your GitHub Pages URL (for example https://<owner>.github.io/<repository>/), then rebuild the extension and run npm run package:prod. Local development builds do not need this value.',
    );
  }
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw new ConfigError(`Production workspaceUrl is not a valid URL: ${value}`);
  }
  if (parsed.protocol !== "https:") {
    throw new ConfigError(`Production workspaceUrl must use https:// (GitHub Pages): ${value}`);
  }
  if (parsed.search || parsed.hash || parsed.username || parsed.password) {
    throw new ConfigError("Production workspaceUrl must not contain credentials, a query string, or a fragment.");
  }
  if (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1") {
    throw new ConfigError("Production workspaceUrl must be the public HTTPS workspace, not localhost.");
  }
  const pathname = parsed.pathname.endsWith("/") ? parsed.pathname : `${parsed.pathname}/`;
  if (pathname !== basePath) {
    throw new ConfigError(
      `Production workspaceUrl path “${pathname}” does not match basePath “${basePath}”. Set basePath to the repository subpath (or “/” for a custom domain root) so assets and trust rules agree.`,
    );
  }
  return `${parsed.origin}${basePath}`;
}

export function readExtensionKey() {
  const keyPath = path.join(projectRoot, "extension", "extension-key.txt");
  if (!existsSync(keyPath))
    throw new ConfigError("extension/extension-key.txt is missing. It holds the manifest public key that gives the unpacked extension a stable ID.");
  const raw = readFileSync(keyPath, "utf8");
  const match = raw.match(/KEY=([A-Za-z0-9+/=]+)/);
  if (!match) throw new ConfigError("extension/extension-key.txt must contain KEY=<base64 manifest public key>.");
  return match[1];
}

export function patternForWorkspace(origin, basePath) {
  const pathPart = basePath === "/" ? "/*" : `${basePath}*`;
  return `${origin}${pathPart}`;
}

/**
 * Derive the runtime config that is bundled into the service worker and the manifest.
 * Dev builds trust only the local origins in studio.config.json. Prod builds trust only the
 * configured HTTPS workspace origin and project path; development allowances never ship.
 */
export function buildRuntimeConfig(mode) {
  const config = loadStudioConfig();
  const isProd = mode === "prod";
  const basePath = config.basePath;
  const limits = config.limits ?? {};
  const extensionKey = readExtensionKey();

  if (isProd) {
    const workspaceUrl = validateProductionWorkspaceUrl(config.workspaceUrl, basePath);
    const parsed = new URL(workspaceUrl);
    const runtime = {
      mode: "prod",
      extensionId: config.extensionId,
      workspaceUrl,
      basePath,
      devOrigins: [],
      devWorkspaceUrl: "",
      allowedWorkspaces: [{ origin: parsed.origin, pathPrefix: basePath }],
      allowedMatches: [patternForWorkspace(parsed.origin, basePath)],
      devFixtureMatches: [],
      limits,
    };
    const manifest = buildManifest({ config, runtime, extensionKey, isProd: true });
    return { runtime, manifest, workspaceUrl, basePath };
  }

  const allowedOrigins = Array.from(new Set([...config.devOrigins, "http://localhost:4173"]));
  const devWorkspaceUrl = `http://127.0.0.1:4173${basePath}`;
  const fixtureOrigins = Array.from(new Set(config.devOrigins.map((origin) => new URL(origin).origin)));
  const runtime = {
    mode: "dev",
    extensionId: config.extensionId,
    workspaceUrl: "",
    basePath,
    devOrigins: config.devOrigins,
    devWorkspaceUrl,
    allowedWorkspaces: allowedOrigins.map((origin) => ({ origin, pathPrefix: basePath })),
    allowedMatches: allowedOrigins.map((origin) => patternForWorkspace(origin, basePath)),
    devFixtureMatches: fixtureOrigins.map((origin) => `${origin}/fixtures/*`),
    limits,
  };
  const manifest = buildManifest({ config, runtime, extensionKey, isProd: false });
  return { runtime, manifest, workspaceUrl: devWorkspaceUrl, basePath };
}

function buildManifest({ config, runtime, extensionKey, isProd }) {
  const icon = (size) => `icons/icon${size}.png`;
  const manifest = {
    manifest_version: 3,
    name: "Component Studio",
    short_name: "Component Studio",
    version: config.version ?? readPackageVersion(),
    description: "Pick a component on a real page, inspect its CSS, edit it safely, and continue in a static visual workspace.",
    minimum_chrome_version: "116",
    permissions: ["activeTab", "scripting", "sidePanel", "storage"],
    background: { service_worker: "background.js", type: "module" },
    side_panel: { default_path: "sidepanel.html" },
    action: {
      default_title: "Component Studio — pick an element",
      default_icon: { 16: icon(16), 32: icon(32), 48: icon(48), 128: icon(128) },
    },
    icons: { 16: icon(16), 32: icon(32), 48: icon(48), 128: icon(128) },
    externally_connectable: { matches: runtime.allowedMatches },
    content_security_policy: { extension_pages: "script-src 'self'; object-src 'self'" },
    key: extensionKey,
  };
  if (!isProd) manifest.host_permissions = runtime.devFixtureMatches;
  return manifest;
}

function readPackageVersion() {
  try {
    return JSON.parse(readFileSync(path.join(projectRoot, "package.json"), "utf8")).version ?? "1.0.0";
  } catch {
    return "1.0.0";
  }
}
