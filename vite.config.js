import { defineConfig } from "vite";
import { readFileSync, existsSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadStudioConfig } from "./scripts/lib/config.js";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)));
const pkg = JSON.parse(readFileSync(path.join(projectRoot, "package.json"), "utf8"));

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
  ".woff2": "font/woff2",
  ".map": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
};

/** Serve repository fixtures during Vite development only. They are not part of the studio bundle. */
function fixturesMiddleware() {
  const fixturesRoot = path.join(projectRoot, "fixtures");
  return (req, res, next) => {
    if (!req.url || !req.url.startsWith("/fixtures/")) return next();
    let pathname;
    try {
      pathname = decodeURIComponent(req.url.split("?")[0]);
    } catch {
      res.statusCode = 400;
      res.end("Bad request");
      return;
    }
    let filePath = path.resolve(projectRoot, `.${pathname}`);
    if (!filePath.startsWith(fixturesRoot + path.sep) && filePath !== fixturesRoot) {
      res.statusCode = 403;
      res.end("Forbidden");
      return;
    }
    try {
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
        res.end("Not found");
        return;
      }
      const type = MIME[path.extname(filePath).toLowerCase()] || "application/octet-stream";
      res.statusCode = 200;
      res.setHeader("Content-Type", type);
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.end(readFileSync(filePath));
    } catch (error) {
      res.statusCode = 500;
      res.end(`Fixture server error: ${error.message}`);
    }
  };
}

export default defineConfig(() => {
  const config = loadStudioConfig();
  const publicConfig = {
    extensionId: config.extensionId,
    basePath: config.basePath,
    devOrigins: config.devOrigins,
    limits: config.limits,
    workspaceUrlConfigured: Boolean(config.workspaceUrl),
  };
  return {
    root: projectRoot,
    base: config.basePath,
    publicDir: false,
    appType: "spa",
    define: {
      __APP_VERSION__: JSON.stringify(pkg.version),
      __APP_CONFIG__: JSON.stringify(publicConfig),
    },
    plugins: [
      {
        name: "component-studio-fixtures",
        configureServer(server) {
          server.middlewares.use(fixturesMiddleware());
        },
        configurePreviewServer(server) {
          server.middlewares.use(fixturesMiddleware());
        },
      },
    ],
    server: {
      host: "127.0.0.1",
      port: 5173,
      strictPort: true,
      fs: { strict: true, allow: [projectRoot] },
    },
    preview: {
      host: "127.0.0.1",
      port: 4173,
      strictPort: true,
    },
    build: {
      outDir: "dist/site",
      emptyOutDir: true,
      target: "es2022",
      sourcemap: false,
      cssCodeSplit: true,
      rollupOptions: {
        input: path.join(projectRoot, "index.html"),
        output: {
          entryFileNames: "assets/studio-[hash].js",
          chunkFileNames: "assets/[name]-[hash].js",
          assetFileNames: "assets/[name]-[hash][extname]",
        },
      },
    },
  };
});
