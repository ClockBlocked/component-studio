import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { chromium } from "@playwright/test";
import { projectRoot } from "./lib/config.js";
import { createStudioServer } from "./serve.js";

async function main() {
  const executable = chromium.executablePath();
  if (!executable || !existsSync(executable)) {
    console.error("Playwright Chromium is not installed. Run: npx playwright install chromium");
    process.exit(1);
  }
  if (!existsSync(path.join(projectRoot, "dist", "site", "index.html")) || !existsSync(path.join(projectRoot, "dist", "extension", "manifest.json"))) {
    console.error("Built artifacts are missing. Run: npm run build");
    process.exit(1);
  }
  let server;
  try {
    server = await createStudioServer({ port: 4173 });
  } catch (error) {
    console.error(`Could not start the local static server on port 4173: ${error.message}`);
    process.exit(1);
  }
  console.log(`E2E server: ${server.url}`);
  console.log(`Chromium executable: ${executable}`);
  const extraArgs = process.argv.slice(2);
  const cli = path.join(projectRoot, "node_modules", "@playwright", "test", "cli.js");
  const childEnv = {
    ...process.env,
    STUDIO_BASE_URL: server.url,
    STUDIO_FIXTURES_URL: `http://127.0.0.1:${server.port}/fixtures`,
    STUDIO_EXTENSION_DIR: path.join(projectRoot, "dist", "extension"),
  };
  // Optional local runtime for minimal Linux containers where Playwright's Chromium
  // needs extra shared libraries or fonts. Normal desktop installs need none of this.
  const localLibDir = process.env.CHROMIUM_LIB_DIR || "/tmp/apt/root/usr/lib/x86_64-linux-gnu";
  const localLibDir64 = process.env.CHROMIUM_LIB_DIR || "/tmp/apt/root/lib/x86_64-linux-gnu";
  if (existsSync(localLibDir)) {
    childEnv.LD_LIBRARY_PATH = [localLibDir, localLibDir64, process.env.LD_LIBRARY_PATH].filter(Boolean).join(":");
  }
  if (existsSync("/tmp/fonts.conf")) {
    childEnv.FONTCONFIG_FILE = process.env.FONTCONFIG_FILE || "/tmp/fonts.conf";
    childEnv.FONTCONFIG_PATH = process.env.FONTCONFIG_PATH || "/tmp/apt/root/etc/fonts";
  }
  if (!childEnv.CHROMIUM_EXECUTABLE_PATH) {
    const fullChrome = path.join(
      process.env.PLAYWRIGHT_BROWSERS_PATH || path.join(process.env.HOME || "", ".cache", "ms-playwright"),
      "chromium-1260",
      "chrome-linux64",
      "chrome",
    );
    if (existsSync(localLibDir) && existsSync(fullChrome)) childEnv.CHROMIUM_EXECUTABLE_PATH = fullChrome;
  }
  const child = spawn(process.execPath, [cli, "test", "--config=playwright.config.js", ...extraArgs], {
    cwd: projectRoot,
    stdio: "inherit",
    env: childEnv,
  });
  const code = await new Promise((resolve) => child.on("exit", (exitCode, signal) => resolve(exitCode ?? (signal ? 1 : 0))));
  await server.close();
  process.exit(code);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
