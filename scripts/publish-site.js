import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { projectRoot } from "./lib/config.js";

// Publishes the built static workspace (dist/site) to the gh-pages branch.
// GitHub Pages serves that branch (legacy branch build); GitHub Actions is not required.
// Usage: npm run publish:site   (set GIT_ASKPASS/GITHUB_TOKEN or normal git credentials for the push)

const remote = process.env.PUBLISH_REMOTE || "origin";
const branch = process.env.PUBLISH_BRANCH || "gh-pages";
const siteDir = path.join(projectRoot, "dist", "site");

function git(args, env = {}) {
  return execFileSync("git", args, { cwd: projectRoot, env: { ...process.env, ...env }, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] }).trim();
}

function main() {
  try {
    execFileSync(process.execPath, [path.join(projectRoot, "scripts", "build-site.js")], { cwd: projectRoot, stdio: "inherit" });
  } catch {
    console.error("Publish failed: site build did not complete.");
    process.exit(1);
  }

  const tempDir = mkdtempSync(path.join(os.tmpdir(), "component-studio-publish-"));
  const env = { GIT_INDEX_FILE: path.join(tempDir, "index") };
  try {
    git([`--work-tree=${siteDir}`, "add", "-A", "-f", "."], env);
    const tree = git(["write-tree"], env);
    const message = `Deploy workspace site from ${git(["rev-parse", "--short", "HEAD"])}`;
    const commit = git(["commit-tree", tree, "-m", message]);
    git(["push", remote, `${commit}:refs/heads/${branch}`, "--force"]);
    console.log(`Published dist/site as ${branch} on ${remote} (${commit.slice(0, 7)}).`);
  } catch (error) {
    console.error(`Publish failed: ${error?.message || error}`);
    process.exit(1);
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

main();
