import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { zipSync } from "fflate";
import { projectRoot, buildRuntimeConfig, readExtensionKey, loadStudioConfig, ConfigError } from "./lib/config.js";

function parseMode(argv) {
  const flag = argv.find((arg) => arg.startsWith("--mode="));
  const mode = flag ? flag.split("=")[1] : "dev";
  if (!["dev", "prod"].includes(mode)) throw new ConfigError(`Unknown package mode “${mode}”. Use --mode=dev or --mode=prod.`);
  return mode;
}

function walk(dir, base = dir, output = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, base, output);
    else output.push({ full, rel: path.relative(base, full).split(path.sep).join("/") });
  }
  return output;
}

function runNode(script, args = []) {
  const result = spawnSync(process.execPath, [path.join(projectRoot, script), ...args], { cwd: projectRoot, stdio: "inherit" });
  if (result.status !== 0) {
    throw new Error(`${script} ${args.join(" ")} failed with exit code ${result.status}.`);
  }
}

function zipDirectory(sourceDir, zipPath) {
  const files = {};
  const entries = walk(sourceDir);
  for (const { full, rel } of entries) {
    const bytes = new Uint8Array(readFileSync(full));
    files[rel] = [bytes, { mtime: new Date(Date.UTC(1980, 0, 1, 0, 0, 0)), level: 6 }];
  }
  const archive = zipSync(files, { level: 6 });
  writeFileSync(zipPath, archive);
  return { count: entries.length, bytes: archive.length };
}

async function main() {
  const mode = parseMode(process.argv.slice(2));
  const config = loadStudioConfig();
  const pkg = JSON.parse(readFileSync(path.join(projectRoot, "package.json"), "utf8"));
  const version = pkg.version || "1.0.0";

  try {
    buildRuntimeConfig(mode);
  } catch (error) {
    if (error instanceof ConfigError) {
      console.error(`\nConfiguration error: ${error.message}\n`);
      process.exit(1);
    }
    throw error;
  }

  // Always rebuild both products so the packages match studio.config.json.
  runNode("scripts/build-extension.js", [`--mode=${mode}`]);
  runNode("scripts/build-site.js");

  const packagesDir = path.join(projectRoot, "dist", "packages");
  rmSync(packagesDir, { recursive: true, force: true });
  mkdirSync(packagesDir, { recursive: true });

  const extensionDir = path.join(projectRoot, "dist", "extension");
  const siteDir = path.join(projectRoot, "dist", "site");
  const extensionZip = path.join(packagesDir, `component-studio-extension-${version}-${mode}.zip`);
  const siteZip = path.join(packagesDir, `component-studio-site-${version}.zip`);
  const ext = zipDirectory(extensionDir, extensionZip);
  const site = zipDirectory(siteDir, siteZip);

  // Verify archive integrity by listing entries back through fflate.
  const { unzipSync } = await import("fflate");
  const extEntries = Object.keys(unzipSync(new Uint8Array(readFileSync(extensionZip))));
  if (!extEntries.includes("manifest.json") || extEntries.some((name) => name.startsWith("dist/"))) {
    throw new Error("Extension ZIP verification failed: manifest.json must be at the archive root.");
  }
  const siteEntries = Object.keys(unzipSync(new Uint8Array(readFileSync(siteZip))));
  if (!siteEntries.includes("index.html")) throw new Error("Site ZIP verification failed: index.html must be at the archive root.");

  const manifest = JSON.parse(readFileSync(path.join(extensionDir, "manifest.json"), "utf8"));
  if (!manifest.key || manifest.key !== readExtensionKey()) throw new Error("Extension manifest key does not match extension/extension-key.txt.");
  if (mode === "prod") {
    const manifestText = JSON.stringify(manifest);
    if (
      !manifest.externally_connectable?.matches?.length ||
      manifestText.includes("localhost") ||
      manifestText.includes("127.0.0.1") ||
      manifest.host_permissions
    ) {
      throw new Error("Production package verification failed: development origins or host permissions leaked into the production manifest.");
    }
  }

  console.log(`\nPackaged Component Studio (${mode})`);
  console.log(`  extension ZIP: ${path.relative(projectRoot, extensionZip)} (${ext.count} files, ${(ext.bytes / 1024).toFixed(1)} kB)`);
  console.log(`  website ZIP:   ${path.relative(projectRoot, siteZip)} (${site.count} files, ${(site.bytes / 1024).toFixed(1)} kB)`);
  console.log(`  unpacked extension folder: dist/extension`);
  console.log(`  deployable website folder: dist/site (serve under ${config.basePath})`);
  if (mode === "dev") console.log("  Dev packages trust only the configured local origins and fixture host permissions. Use package:prod for GitHub Pages.");
  else console.log(`  Production trust: ${manifest.externally_connectable.matches.join(", ")}`);
  void statSync;
  void existsSync;
}

main().catch((error) => {
  console.error(`\nPackaging failed: ${error.message}\n`);
  process.exit(1);
});
