const ICONS = {
  picker: '<path d="M4 3l6.5 16 2.2-6.3L19 10.5 4 3z"/><path d="M12.7 12.7L19 19"/>',
  undo: '<path d="M9 7H5V3"/><path d="M5.5 7A8 8 0 1 1 4 14"/>',
  redo: '<path d="M15 7h4V3"/><path d="M18.5 7A8 8 0 1 0 20 14"/>',
  compare: '<path d="M12 3v18"/><path d="M5 6h4l-4 6h4"/><path d="M19 6h-4l4 6h-4"/><rect x="3" y="4" width="18" height="16" rx="2"/>',
  revert: '<path d="M4 4v6h6"/><path d="M4.5 10A8 8 0 1 1 6 17"/>',
  send: '<path d="M21 3L10 14"/><path d="M21 3l-7 18-4-7-7-4 18-7z"/>',
  external: '<path d="M14 4h6v6"/><path d="M20 4l-9 9"/><path d="M18 13v6H5V6h6"/>',
  chevron: '<path d="M6 9l6 6 6-6"/>',
  chevronRight: '<path d="M9 6l6 6-6 6"/>',
  reset: '<path d="M4 4v6h6"/><path d="M5 10a8 8 0 1 1 2 9"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  minus: '<path d="M5 12h14"/>',
  trash: '<path d="M4 7h16"/><path d="M9 7V4h6v3"/><path d="M6 7l1 13h10l1-13"/><path d="M10 11v6M14 11v6"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>',
  play: '<path d="M7 4l13 8-13 8V4z"/>',
  stop: '<rect x="6" y="6" width="12" height="12" rx="1"/>',
  restart: '<path d="M4 4v6h6"/><path d="M4.8 10A8 8 0 1 1 7 18"/><path d="M12 8v4l3 2"/>',
  download: '<path d="M12 3v12"/><path d="M7 10l5 5 5-5"/><path d="M4 20h16"/>',
  upload: '<path d="M12 17V5"/><path d="M7 10l5-5 5 5"/><path d="M4 20h16"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/>',
  lock: '<rect x="5" y="10" width="14" height="10" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/>',
  unlock: '<rect x="5" y="10" width="14" height="10" rx="2"/><path d="M8 10V7a4 4 0 0 1 7.5-2"/>',
  check: '<path d="M4 12l5 5L20 6"/>',
  close: '<path d="M5 5l14 14M19 5L5 19"/>',
  alert: '<path d="M12 3l10 18H2L12 3z"/><path d="M12 9v5M12 17v.5"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7v.5"/>',
  monitor: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>',
  tablet: '<rect x="5" y="3" width="14" height="18" rx="2"/><path d="M11 18h2"/>',
  phone: '<rect x="7" y="2" width="10" height="20" rx="2"/><path d="M11 18h2"/>',
  palette:
    '<path d="M12 3a9 9 0 1 0 0 18c1.5 0 2-1 2-2 0-1.5 1-2 2.5-2H18a3 3 0 0 0 3-3c0-5-4-11-9-11z"/><circle cx="7.5" cy="11" r="1"/><circle cx="10.5" cy="7.5" r="1"/><circle cx="15" cy="8" r="1"/>',
  code: '<path d="M8 6l-5 6 5 6M16 6l5 6-5 6M14 4l-4 16"/>',
  layers: '<path d="M12 3l9 5-9 5-9-5 9-5z"/><path d="M3 12l9 5 9-5"/><path d="M3 16l9 5 9-5"/>',
  library: '<rect x="3" y="4" width="5" height="16" rx="1"/><rect x="10" y="4" width="5" height="16" rx="1"/><path d="M17 5l4 1-3 14-4-1"/>',
  save: '<path d="M5 3h11l3 3v15H5V3z"/><path d="M8 3v6h8V3M8 21v-7h8v7"/>',
  connect: '<path d="M9 12h6"/><path d="M8 7H6a5 5 0 0 0 0 10h2"/><path d="M16 7h2a5 5 0 0 1 0 10h-2"/>',
  disconnect: '<path d="M4 4l16 16"/><path d="M8 7H6a5 5 0 0 0-2.8 9.1"/><path d="M16 7h2a5 5 0 0 1 4.1 7.9"/><path d="M9 12h2"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9L7 7M17 17l2.1 2.1M19.1 4.9L17 7M7 17l-2.1 2.1"/>',
  star: '<path d="M12 3l2.8 5.8 6.2.9-4.5 4.4 1 6.2L12 17.4 6.5 20.3l1-6.2L3 9.7l6.2-.9L12 3z"/>',
  folder: '<path d="M3 6h7l2 2h9v11H3V6z"/>',
  more: '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
  grip: '<circle cx="9" cy="6" r="1"/><circle cx="15" cy="6" r="1"/><circle cx="9" cy="12" r="1"/><circle cx="15" cy="12" r="1"/><circle cx="9" cy="18" r="1"/><circle cx="15" cy="18" r="1"/>',
  zoomIn: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4M11 8v6M8 11h6"/>',
  zoomOut: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4M8 11h6"/>',
  eyedropper: '<path d="M4 20l1-4L16 5l3 3L8 19l-4 1z"/><path d="M14 7l3 3"/>',
  keyboard: '<rect x="2" y="6" width="20" height="12" rx="2"/><path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M7 14h10"/>',
  fit: '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>',
  swap: '<path d="M7 4L3 8l4 4"/><path d="M3 8h14a4 4 0 0 1 4 4"/><path d="M17 20l4-4-4-4"/><path d="M21 16H7a4 4 0 0 1-4-4"/>',
  edit: '<path d="M4 20h4L20 8l-4-4L4 16v4z"/><path d="M14 6l4 4"/>',
  eye: '<path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
  image: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8.5" cy="9.5" r="1.5"/><path d="M21 16l-5-5-9 9"/>',
  arrowLeft: '<path d="M19 12H5M11 6l-6 6 6 6"/>',
  arrowRight: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  arrowUp: '<path d="M12 19V5M6 11l6-6 6 6"/>',
  arrowDown: '<path d="M12 5v14M6 13l6 6 6-6"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M19.1 4.9l-1.4 1.4M6.3 17.7l-1.4 1.4"/>',
  moon: '<path d="M20 14.5A8.5 8.5 0 0 1 9.5 4 8.5 8.5 0 1 0 20 14.5z"/>',
  tag: '<path d="M3 12V4a1 1 0 0 1 1-1h8l9 9-9 9-9-9z"/><circle cx="8" cy="8" r="1.4"/>',
};

export function icon(name, size = 16, className = "cs-icon") {
  const body = ICONS[name] ?? ICONS.info;
  return `<svg class="${className}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${body}</svg>`;
}

export function iconElement(name, size = 16, title = "") {
  const wrapper = document.createElement("span");
  wrapper.className = "cs-icon-wrap";
  wrapper.innerHTML = icon(name, size);
  if (title) {
    wrapper.querySelector("svg")?.setAttribute("aria-label", title);
    wrapper.querySelector("svg")?.setAttribute("role", "img");
  }
  return wrapper;
}

export function iconButton({ iconName, label, title, variant = "ghost", disabled = false, onClick, pressed = null, dataset = {} }) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = `cs-icon-btn cs-btn-${variant}`;
  button.innerHTML = icon(iconName, 16);
  button.setAttribute("aria-label", label);
  if (title || label) button.title = title || label;
  if (pressed !== null) button.setAttribute("aria-pressed", String(Boolean(pressed)));
  button.disabled = Boolean(disabled);
  for (const [key, value] of Object.entries(dataset)) button.dataset[key] = value;
  if (onClick) button.addEventListener("click", onClick);
  return button;
}

export function actionButton({ label, iconName, variant = "ghost", onClick, title, disabled = false, pressed = null, dataset = {}, type = "button" }) {
  const button = document.createElement("button");
  button.type = type;
  button.className = `cs-btn cs-btn-${variant}`;
  button.disabled = Boolean(disabled);
  if (title) button.title = title;
  if (pressed !== null) button.setAttribute("aria-pressed", String(Boolean(pressed)));
  for (const [key, value] of Object.entries(dataset)) button.dataset[key] = value;
  button.innerHTML = `${iconName ? icon(iconName, 15) : ""}<span>${escapeText(label)}</span>`;
  if (onClick) button.addEventListener("click", onClick);
  return button;
}

export function escapeText(text) {
  return String(text ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
}
