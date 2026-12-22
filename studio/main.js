import "./styles.css";
import { StudioApp } from "./app.js";

const appConfig =
  typeof __APP_CONFIG__ !== "undefined"
    ? __APP_CONFIG__
    : {
        extensionId: "",
        basePath: "/",
        devOrigins: [],
        limits: {},
        workspaceUrlConfigured: false,
      };
const appVersion = typeof __APP_VERSION__ !== "undefined" ? __APP_VERSION__ : "1.0.0";

const root = document.getElementById("app");

try {
  const app = new StudioApp({ root, config: appConfig, version: appVersion });
  window.__componentStudio = app;
  app.start().catch((error) => showFatal(error));
} catch (error) {
  showFatal(error);
}

function showFatal(error) {
  const message = error?.message || String(error);
  root.textContent = "";
  const panel = document.createElement("div");
  panel.className = "fatal-error";
  panel.setAttribute("role", "alert");
  const title = document.createElement("h1");
  title.textContent = "Component Studio could not start";
  const detail = document.createElement("p");
  detail.textContent = message;
  const hint = document.createElement("p");
  hint.textContent = "Reload the page. If this repeats, open the browser console for this site and check the build with npm run verify:dist.";
  panel.append(title, detail, hint);
  root.appendChild(panel);
  console.error("[Component Studio] startup failed", error);
}
