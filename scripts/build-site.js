import { build } from "vite";
import { cpSync, existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { projectRoot, loadStudioConfig, ConfigError } from "./lib/config.js";

function walk(dir, output = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, output);
    else output.push(full);
  }
  return output;
}

async function main() {
  let config;
  try {
    config = loadStudioConfig();
  } catch (error) {
    if (error instanceof ConfigError) {
      console.error(`\nConfiguration error: ${error.message}\n`);
      process.exit(1);
    }
    throw error;
  }
  const outDir = path.join(projectRoot, "dist", "site");
  try {
    await build({ mode: "production", logLevel: "warn" });
  } catch (error) {
    console.error(`Site build failed: ${error?.message || error}`);
    process.exit(1);
  }
  if (!existsSync(path.join(outDir, "index.html"))) {
    console.error("Site build failed: dist/site/index.html was not produced.");
    process.exit(1);
  }
  // GitHub Pages: disable Jekyll processing and provide a fallback document for unknown paths.
  writeFileSync(path.join(outDir, ".nojekyll"), "");
  cpSync(path.join(outDir, "index.html"), path.join(outDir, "404.html"));
  const files = walk(outDir);
  const index = readFileSync(path.join(outDir, "index.html"), "utf8");
  if (!index.includes(`${config.basePath}assets/`)) {
    console.error(`Site build verification failed: index.html does not reference assets under ${config.basePath}.`);
    process.exit(1);
  }
  const total = files.reduce((sum, file) => sum + statSync(file).size, 0);
  const jsCount = files.filter((file) => file.endsWith(".js")).length;
  console.log(`Built GitHub Pages workspace → dist/site`);
  console.log(`  base path: ${config.basePath}`);
  console.log(`  files: ${files.length} · JS chunks: ${jsCount} · total ${(total / 1024).toFixed(1)} kB`);
  console.log("  entry: dist/site/index.html (plus .nojekyll and 404.html)");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
