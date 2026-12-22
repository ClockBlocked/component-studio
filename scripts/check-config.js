import { buildRuntimeConfig, loadStudioConfig, ConfigError } from "./lib/config.js";

function report() {
  let failures = 0;
  let config;
  try {
    config = loadStudioConfig();
  } catch (error) {
    console.error(`✗ studio.config.json: ${error.message}`);
    process.exit(1);
  }
  console.log("Component Studio configuration");
  console.log(`  extension ID: ${config.extensionId}`);
  console.log(`  base path:    ${config.basePath}`);
  console.log(`  dev origins:  ${config.devOrigins.join(", ") || "(none)"}`);
  console.log(`  workspaceUrl: ${config.workspaceUrl || "(not configured)"}`);

  try {
    const dev = buildRuntimeConfig("dev");
    console.log(
      `✓ Development build is usable without a production URL. Trusted dev workspaces: ${dev.runtime.allowedWorkspaces.map((entry) => entry.origin).join(", ")}`,
    );
    console.log(`  Dev fixture host permissions: ${dev.runtime.devFixtureMatches.join(", ")}`);
  } catch (error) {
    failures += 1;
    console.error(`✗ Development config error: ${error.message}`);
  }

  try {
    const prod = buildRuntimeConfig("prod");
    console.log(
      `✓ Production build config is valid. Trusted workspace: ${prod.runtime.allowedWorkspaces[0].origin}${prod.runtime.allowedWorkspaces[0].pathPrefix}`,
    );
    console.log("  Development origins and fixture host permissions are excluded from production.");
  } catch (error) {
    if (error instanceof ConfigError && /workspaceUrl is not configured/.test(error.message)) {
      console.log("! Production config is not ready: workspaceUrl is empty.");
      console.log("  Set workspaceUrl in studio.config.json to your GitHub Pages URL, then rebuild the extension.");
      console.log("  This does not block dev builds (npm run build / npm run package).");
    } else {
      failures += 1;
      console.error(`✗ Production config error: ${error.message}`);
    }
  }
  process.exit(failures > 0 ? 1 : 0);
}

report();
