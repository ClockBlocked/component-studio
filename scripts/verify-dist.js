import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { projectRoot, loadStudioConfig, buildRuntimeConfig, ConfigError } from "./lib/config.js";

const failures = [];
const checks = [];
function check(condition, message) {
  if (condition) checks.push(message);
  else failures.push(message);
}

function walk(dir, output = []) {
  if (!existsSync(dir)) return output;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, output);
    else output.push(full);
  }
  return output;
}

function verifyExtension(mode) {
  const dir = path.join(projectRoot, "dist", "extension");
  if (!existsSync(path.join(dir, "manifest.json"))) {
    // A production package may have replaced dist/extension; accept either mode, check the manifest itself.
    failures.push("dist/extension/manifest.json is missing. Run npm run build:extension first.");
    return;
  }
  const manifest = JSON.parse(readFileSync(path.join(dir, "manifest.json"), "utf8"));
  check(manifest.manifest_version === 3, "Manifest is version 3");
  check(
    Array.isArray(manifest.permissions) && ["activeTab", "scripting", "sidePanel", "storage"].every((permission) => manifest.permissions.includes(permission)),
    "Minimal required permissions are declared",
  );
  check(!manifest.permissions?.includes("<all_urls>") && !manifest.permissions?.includes("tabs"), "No broad tabs or all-sites permissions");
  check(manifest.background?.service_worker === "background.js" && manifest.background?.type === "module", "Module service worker registered");
  check(manifest.side_panel?.default_path === "sidepanel.html", "Side panel path declared");
  check(manifest.key && manifest.externally_connectable?.matches?.length > 0, "Stable extension key and externally_connectable matches present");
  const refs = [
    manifest.background?.service_worker,
    manifest.side_panel?.default_path,
    ...Object.values(manifest.icons || {}),
    ...Object.values(manifest.action?.default_icon || {}),
  ].filter(Boolean);
  for (const ref of refs) check(existsSync(path.join(dir, ref)), `Manifest path exists: ${ref}`);
  for (const file of ["background.js", "content.js", "sidepanel.js", "sidepanel.css", "sidepanel.html"])
    check(existsSync(path.join(dir, file)), `Extension runtime file exists: ${file}`);
  const files = walk(dir);
  const manifestText = JSON.stringify(manifest);
  const jsText = ["background.js", "content.js", "sidepanel.js"].map((file) => readFileSync(path.join(dir, file), "utf8")).join("\n");
  const isProdManifest = !manifest.host_permissions;
  if (mode === "prod" || isProdManifest) {
    check(!manifestText.includes("localhost") && !manifestText.includes("127.0.0.1"), "Production manifest excludes development origins");
    check(!manifest.host_permissions, "Production manifest has no fixture host permissions");
    check(!/localhost:4173|127\.0\.0\.1:4173|localhost:5173|127\.0\.0\.1:5173/.test(jsText), "Production bundles contain no localhost development origins");
    check(
      manifest.externally_connectable.matches.every(
        (pattern) => pattern.startsWith("https://") && !pattern.includes("<all_urls>") && pattern !== "https://*/*",
      ),
      "Production externally_connectable matches are HTTPS and specific",
    );
  } else {
    check(manifestText.includes("127.0.0.1:4173") || manifestText.includes("localhost:4173"), "Development manifest trusts the local workspace origin(s)");
    check(
      Array.isArray(manifest.host_permissions) &&
        manifest.host_permissions.every((pattern) => /^http:\/\/(127\.0\.0\.1|localhost):(5173|4173)\/fixtures\/\*$/.test(pattern)),
      "Development fixture host permissions are narrowly scoped",
    );
    check(jsText.includes("127.0.0.1:4173"), "Development bundle includes the local workspace URL");
  }
  check(!files.some((file) => file.endsWith(".map")), "No source maps shipped in extension");
  check(!files.some((file) => /node_modules|studio|tests|scripts|docs/i.test(path.relative(dir, file))), "Extension package contains only runtime files");
  const total = files.reduce((sum, file) => sum + statSync(file).size, 0);
  checks.push(`Extension package: ${files.length} files, ${(total / 1024).toFixed(1)} kB`);
}

function verifySite() {
  const dir = path.join(projectRoot, "dist", "site");
  if (!existsSync(path.join(dir, "index.html"))) {
    failures.push("dist/site/index.html is missing. Run npm run build:site first.");
    return;
  }
  const index = readFileSync(path.join(dir, "index.html"), "utf8");
  const assetRefs = [...index.matchAll(/(?:src|href)="([^"]+)"/g)]
    .map((match) => match[1])
    .filter((ref) => !ref.startsWith("data:") && !ref.startsWith("http"));
  check(assetRefs.length > 0, "Site index references built assets");
  for (const ref of assetRefs) {
    const relative = ref.replace(/^\/component-studio\//, "").replace(/^\//, "");
    check(existsSync(path.join(dir, relative)), `Site asset exists: ${ref}`);
  }
  check(existsSync(path.join(dir, ".nojekyll")), "GitHub Pages .nojekyll marker present");
  check(existsSync(path.join(dir, "404.html")), "GitHub Pages fallback 404.html present");
  const files = walk(dir);
  const jsFiles = files.filter((file) => file.endsWith(".js"));
  check(jsFiles.length >= 1, "Site includes JavaScript entry/chunks");
  check(
    jsFiles.some((file) => path.basename(file).startsWith("studio-")),
    "Hashed Studio entry chunk exists",
  );
  check(
    !files.some((file) => /manifest\.json$|background\.js$|sidepanel\.(js|html|css)$/.test(path.basename(file))),
    "Extension-only files are absent from the public site",
  );
  check(!files.some((file) => file.endsWith(".map")), "No source maps shipped in site");
  check(!files.some((file) => /^test|^tests|^docs/i.test(path.relative(dir, file))), "Tests and docs are absent from the public site");
  const jsText = jsFiles.map((file) => readFileSync(file, "utf8")).join("\n");
  check(!/chrome\.sidePanel|chrome\.scripting|chrome\.tabs/.test(jsText), "Public site bundle has no extension-only API calls");
  const total = files.reduce((sum, file) => sum + statSync(file).size, 0);
  checks.push(`Site package: ${files.length} files, ${jsFiles.length} JS chunks, ${(total / 1024).toFixed(1)} kB`);
}

function main() {
  let config;
  try {
    config = loadStudioConfig();
  } catch (error) {
    console.error(`Configuration error: ${error.message}`);
    process.exit(1);
  }
  check(existsSync(path.join(projectRoot, "package-lock.json")), "Dependency lockfile exists");
  verifyExtension("auto");
  verifySite();
  try {
    const prod = buildRuntimeConfig("prod");
    check(Boolean(prod.workspaceUrl), "Production workspace URL is configured and valid");
    if (existsSync(path.join(projectRoot, "dist", "extension", "manifest.json"))) {
      const manifest = JSON.parse(readFileSync(path.join(projectRoot, "dist", "extension", "manifest.json"), "utf8"));
      const allowed = prod.runtime.allowedMatches;
      check(
        manifest.externally_connectable.matches.every((pattern) => allowed.includes(pattern)),
        "Built manifest matches the production trust rules",
      );
    }
  } catch (error) {
    if (error instanceof ConfigError && /workspaceUrl is not configured/.test(error.message)) {
      checks.push("Production URL is not configured yet — dev build is valid; npm run package:prod will fail with a precise message until workspaceUrl is set");
    } else {
      failures.push(`Production config error: ${error.message}`);
    }
  }
  console.log("Component Studio dist verification");
  for (const message of checks) console.log(`  ✓ ${message}`);
  for (const message of failures) console.error(`  ✗ ${message}`);
  console.log(`  base path: ${config.basePath}`);
  if (failures.length) {
    console.error(`\n${failures.length} verification check(s) failed.`);
    process.exit(1);
  }
  console.log("\nAll dist verification checks passed.");
}

main();
