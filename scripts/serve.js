import { createServer } from "node:http";
import { existsSync, readFileSync, statSync, createReadStream } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { projectRoot, loadStudioConfig } from "./lib/config.js";

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".map": "application/json; charset=utf-8",
};

function sendFile(res, filePath, { head = false } = {}) {
  const ext = path.extname(filePath).toLowerCase();
  const type = MIME[ext] || "application/octet-stream";
  const stats = statSync(filePath);
  res.statusCode = 200;
  res.setHeader("Content-Type", type);
  res.setHeader("Content-Length", String(stats.size));
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Frame-Options", "SAMEORIGIN");
  if (head) {
    res.end();
    return;
  }
  createReadStream(filePath).pipe(res);
}

function resolveInside(rootDir, relativePath) {
  const resolved = path.resolve(rootDir, `.${relativePath.startsWith("/") ? relativePath : `/${relativePath}`}`);
  if (resolved !== rootDir && !resolved.startsWith(rootDir + path.sep)) return null;
  return resolved;
}

/**
 * Static server for the built workspace under its configured base path, plus
 * repository fixtures. Used for local production verification and tests.
 */
export function createStudioServer(options = {}) {
  const config = loadStudioConfig();
  const basePath = options.basePath || config.basePath;
  const siteDir = path.resolve(options.siteDir || path.join(projectRoot, "dist", "site"));
  const fixturesDir = path.resolve(options.fixturesDir || path.join(projectRoot, "fixtures"));
  const port = Number(options.port ?? 4173);
  const host = options.host || "127.0.0.1";
  if (!existsSync(path.join(siteDir, "index.html"))) {
    throw new Error(`The built workspace was not found at ${siteDir}. Run npm run build:site first.`);
  }

  const server = createServer((req, res) => {
    const method = req.method || "GET";
    if (method !== "GET" && method !== "HEAD") {
      res.statusCode = 405;
      res.setHeader("Allow", "GET, HEAD");
      res.end("Method not allowed");
      return;
    }
    const head = method === "HEAD";
    let url;
    try {
      url = new URL(req.url || "/", `http://${host}:${port}`);
    } catch {
      res.statusCode = 400;
      res.end("Bad request");
      return;
    }
    let pathname;
    try {
      pathname = decodeURIComponent(url.pathname);
    } catch {
      res.statusCode = 400;
      res.end("Bad request");
      return;
    }

    if (pathname === "/favicon.ico") {
      res.statusCode = 204;
      res.end();
      return;
    }

    if (pathname === "/" || pathname === "") {
      res.statusCode = 302;
      res.setHeader("Location", basePath);
      res.end();
      return;
    }

    if (pathname === basePath.replace(/\/$/, "")) {
      res.statusCode = 301;
      res.setHeader("Location", basePath);
      res.end();
      return;
    }

    if (pathname.startsWith("/fixtures/")) {
      let filePath = resolveInside(fixturesDir, pathname.slice("/fixtures".length));
      if (!filePath) {
        res.statusCode = 403;
        res.end("Forbidden");
        return;
      }
      if (existsSync(filePath) && statSync(filePath).isDirectory()) {
        if (!pathname.endsWith("/")) {
          res.statusCode = 302;
          res.setHeader("Location", `${pathname}/`);
          res.end();
          return;
        }
        filePath = path.join(filePath, "index.html");
      }
      if (!existsSync(filePath) || !statSync(filePath).isFile()) {
        res.statusCode = 404;
        res.end("Fixture not found");
        return;
      }
      sendFile(res, filePath, { head });
      return;
    }

    if (pathname === "/component-studio/" || pathname === `${basePath}` || pathname.startsWith(basePath)) {
      if (!pathname.startsWith(basePath)) {
        res.statusCode = 302;
        res.setHeader("Location", basePath);
        res.end();
        return;
      }
      const relative = pathname.slice(basePath.length);
      let filePath = resolveInside(siteDir, relative || "/");
      if (!filePath) {
        res.statusCode = 403;
        res.end("Forbidden");
        return;
      }
      if (existsSync(filePath) && statSync(filePath).isDirectory()) {
        filePath = path.join(filePath, "index.html");
      }
      if (!existsSync(filePath) || !statSync(filePath).isFile()) {
        // For a path beneath the base without a file extension, serve the SPA shell (GitHub Pages 404.html fallback in production).
        if (!path.extname(relative)) {
          const fallback = path.join(siteDir, "404.html");
          const indexFile = existsSync(fallback) ? fallback : path.join(siteDir, "index.html");
          // Only fall back for navigation-style requests that accept HTML.
          if (String(req.headers.accept || "").includes("text/html")) {
            sendFile(res, indexFile, { head });
            return;
          }
        }
        res.statusCode = 404;
        res.end("Not found");
        return;
      }
      sendFile(res, filePath, { head });
      return;
    }

    res.statusCode = 404;
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    res.end("Not found. The workspace is served under " + basePath + " and fixtures under /fixtures/.");
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      const address = server.address();
      resolve({
        server,
        port: typeof address === "object" && address ? address.port : port,
        basePath,
        url: `http://${host}:${typeof address === "object" && address ? address.port : port}${basePath}`,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}

async function main() {
  const args = process.argv.slice(2);
  const portFlag = args.find((arg) => arg.startsWith("--port="));
  const port = portFlag ? Number(portFlag.split("=")[1]) : 4173;
  try {
    const instance = await createStudioServer({ port });
    console.log(`Component Studio static server listening at ${instance.url}`);
    console.log(`Fixtures: http://127.0.0.1:${instance.port}/fixtures/music-rows.html`);
    console.log("Press Ctrl+C to stop. This server only serves static files; it does not run in GitHub Pages.");
    const shutdown = async () => {
      await instance.close();
      process.exit(0);
    };
    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);
  } catch (error) {
    console.error(`Server failed: ${error.message}`);
    process.exit(1);
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) main();
