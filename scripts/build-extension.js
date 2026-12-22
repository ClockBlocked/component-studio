import { build } from "esbuild";
import { cpSync, mkdirSync, rmSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { projectRoot, buildRuntimeConfig, ConfigError } from "./lib/config.js";

function parseMode(argv) {
  const flag = argv.find((arg) => arg.startsWith("--mode="));
  const mode = flag ? flag.split("=")[1] : "dev";
  if (!["dev", "prod"].includes(mode)) throw new ConfigError(`Unknown build mode “${mode}”. Use --mode=dev or --mode=prod.`);
  return mode;
}

async function main() {
  const mode = parseMode(process.argv.slice(2));
  let result;
  try {
    result = buildRuntimeConfig(mode);
  } catch (error) {
    if (error instanceof ConfigError) {
      console.error(`\nConfiguration error: ${error.message}\n`);
      process.exit(1);
    }
    throw error;
  }
  const outDir = path.join(projectRoot, "dist", "extension");
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });

  // background.js imports ./generated.config.json. Write it, bundle it, then remove the source copy
  // so the runtime value always comes from the build mode and studio.config.json.
  const generatedConfigPath = path.join(projectRoot, "extension", "generated.config.json");
  writeFileSync(generatedConfigPath, `${JSON.stringify(result.runtime, null, 2)}\n`);

  try {
    await build({
      absWorkingDir: projectRoot,
      entryPoints: ["extension/background.js"],
      outfile: path.join(outDir, "background.js"),
      bundle: true,
      format: "esm",
      target: ["chrome116"],
      platform: "browser",
      legalComments: "none",
      logLevel: "warning",
    });
    await build({
      absWorkingDir: projectRoot,
      entryPoints: ["extension/content.js"],
      outfile: path.join(outDir, "content.js"),
      bundle: true,
      format: "iife",
      target: ["chrome116"],
      platform: "browser",
      legalComments: "none",
      logLevel: "warning",
    });
    await build({
      absWorkingDir: projectRoot,
      entryPoints: ["extension/sidepanel.js"],
      outfile: path.join(outDir, "sidepanel.js"),
      bundle: true,
      format: "iife",
      target: ["chrome116"],
      platform: "browser",
      legalComments: "none",
      logLevel: "warning",
    });
    await build({
      absWorkingDir: projectRoot,
      entryPoints: ["extension/sidepanel.css"],
      outfile: path.join(outDir, "sidepanel.css"),
      bundle: true,
      loader: { ".css": "css" },
      logLevel: "warning",
    });
  } finally {
    rmSync(generatedConfigPath, { force: true });
  }

  cpSync(path.join(projectRoot, "extension", "sidepanel.html"), path.join(outDir, "sidepanel.html"));
  const iconsSource = path.join(projectRoot, "extension", "icons");
  if (!existsSync(path.join(iconsSource, "icon16.png"))) {
    throw new ConfigError("Extension icons are missing. Run npm run icons before building.");
  }
  cpSync(iconsSource, path.join(outDir, "icons"), { recursive: true });
  writeFileSync(path.join(outDir, "manifest.json"), `${JSON.stringify(result.manifest, null, 2)}\n`);

  // Verify every manifest-referenced path exists before reporting success.
  const manifest = JSON.parse(readFileSync(path.join(outDir, "manifest.json"), "utf8"));
  const refs = [
    manifest.background?.service_worker,
    manifest.side_panel?.default_path,
    ...Object.values(manifest.icons ?? {}),
    ...Object.values(manifest.action?.default_icon ?? {}),
  ].filter(Boolean);
  for (const ref of refs) {
    if (!existsSync(path.join(outDir, ref))) {
      console.error(`Build failed: manifest references missing file ${ref}`);
      process.exit(1);
    }
  }
  for (const file of ["content.js", "sidepanel.js", "sidepanel.css"]) {
    if (!existsSync(path.join(outDir, file))) {
      console.error(`Build failed: missing ${file}`);
      process.exit(1);
    }
  }
  const bytes = ["background.js", "content.js", "sidepanel.js", "sidepanel.css"].map(
    (file) => `${file}: ${(readFileSync(path.join(outDir, file)).length / 1024).toFixed(1)} kB`,
  );
  console.log(`Built extension (${mode}) → dist/extension`);
  console.log(`  workspace: ${result.workspaceUrl}`);
  console.log(`  ${bytes.join(" · ")}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
