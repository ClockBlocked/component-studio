import { SidePanelApp } from "./sidepanel/app.js";

const root = document.getElementById("app");
const app = new SidePanelApp(root);

window.addEventListener("pagehide", () => {
  app.destroyed = true;
  if (app.reconnectTimer) clearTimeout(app.reconnectTimer);
  if (app.toastTimer) clearTimeout(app.toastTimer);
  for (const entry of app.pendingRequests.values()) clearTimeout(entry.timer);
  app.pendingRequests.clear();
  try {
    app.port?.disconnect();
  } catch {
    // Port already closed.
  }
});
