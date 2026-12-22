/** Hash routing keeps every route refreshable on static GitHub Pages hosting. */

export function parseRoute(hash = location.hash) {
  const raw = String(hash || "").replace(/^#/, "");
  const clean = raw.startsWith("/") ? raw.slice(1) : raw;
  const [pathPart, queryPart = ""] = clean.split("?");
  const segments = pathPart
    .split("/")
    .filter(Boolean)
    .map((segment) => decodeURIComponent(segment));
  const query = Object.fromEntries(new URLSearchParams(queryPart));
  if (segments.length === 0) return { name: "library", params: {}, query };
  if (segments[0] === "project" && segments[1]) return { name: "project", params: { id: segments[1] }, query };
  if (segments[0] === "settings") return { name: "settings", params: {}, query };
  if (segments[0] === "library") return { name: "library", params: {}, query };
  return { name: "notfound", params: { path: segments.join("/") }, query };
}

export function routeHref(name, params = {}, query = {}) {
  let path = "#/";
  if (name === "project") path = `#/project/${encodeURIComponent(params.id)}`;
  else if (name === "settings") path = "#/settings";
  else if (name === "library") path = "#/library";
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== null && value !== "") search.set(key, value);
  }
  const suffix = search.toString();
  return suffix ? `${path}?${suffix}` : path;
}

export function navigate(name, params = {}, query = {}, options = {}) {
  const href = routeHref(name, params, query);
  if (options.replace) history.replaceState(null, "", href);
  else location.hash = href;
  if (options.replace) window.dispatchEvent(new HashChangeEvent("hashchange"));
}

export function onRouteChange(handler) {
  const listener = () => handler(parseRoute());
  window.addEventListener("hashchange", listener);
  window.addEventListener("popstate", listener);
  return () => {
    window.removeEventListener("hashchange", listener);
    window.removeEventListener("popstate", listener);
  };
}
