import { h, clear, showDialog, closeDialog } from "../shared/ui/dom.js";
import { icon, iconButton, actionButton } from "../shared/ui/icons.js";

let toastHost = null;

export function ensureToastHost() {
  if (toastHost && document.body.contains(toastHost)) return toastHost;
  toastHost = h("div", { class: "cs-toast-host", role: "status", "aria-live": "polite" });
  document.body.appendChild(toastHost);
  return toastHost;
}

export function toast(message, type = "info", ms = 3600) {
  const host = ensureToastHost();
  const node = h(
    "div",
    { class: `cs-toast cs-toast-${type}` },
    h("span", { html: icon(type === "error" ? "alert" : type === "warn" ? "alert" : type === "success" ? "check" : "info", 15) }),
    h("span", { class: "cs-toast-text" }, message),
    iconButton({ iconName: "close", label: "Dismiss notification", onClick: () => node.remove() }),
  );
  host.appendChild(node);
  if (ms > 0) setTimeout(() => node.remove(), ms);
  return node;
}

/**
 * Generic modal dialog. Returns handles plus a body element; caller owns content.
 * Show modal dialogs on demand only; never keep a modal open for a routine change.
 */
export function openDialog({ title, subtitle = "", size = "md", content = null, footer = null, onClose = null, dismissible = true }) {
  const dialog = h("dialog", { class: `cs-dialog cs-dialog-${size}`, "aria-labelledby": "cs-dialog-title" });
  const body = h("div", { class: "cs-dialog-body" });
  const footerHost = h("div", { class: "cs-dialog-footer" });
  let closed = false;
  const close = (result) => {
    if (closed) return;
    closed = true;
    closeDialog(dialog);
    dialog.remove();
    onClose?.(result);
  };
  const header = h(
    "div",
    { class: "cs-dialog-header" },
    h("div", { class: "cs-dialog-heading" }, h("h2", { id: "cs-dialog-title" }, title), subtitle ? h("p", { class: "cs-dialog-subtitle" }, subtitle) : null),
    dismissible ? iconButton({ iconName: "close", label: "Close dialog", onClick: () => close(null) }) : null,
  );
  if (content instanceof Node) body.appendChild(content);
  else if (content) body.append(content);
  if (footer instanceof Node) footerHost.appendChild(footer);
  else if (footer) footerHost.append(footer);
  if (!footer) footerHost.remove();
  dialog.append(header, body);
  if (footerHost.isConnected || footerHost.parentNode === null) dialog.appendChild(footerHost);
  dialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    if (dismissible) close(null);
  });
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog && dismissible) close(null);
  });
  document.body.appendChild(dialog);
  showDialog(dialog);
  return { dialog, body, footer: footerHost, close };
}

export function confirmDialog({ title, message, confirmLabel = "Confirm", cancelLabel = "Cancel", danger = false }) {
  return new Promise((resolve) => {
    let answered = false;
    const modal = openDialog({
      title,
      size: "sm",
      content: h("p", { class: "cs-dialog-text" }, message),
      onClose: () => {
        if (!answered) resolve(false);
      },
    });
    const cancel = actionButton({
      label: cancelLabel,
      variant: "ghost",
      onClick: () => {
        answered = true;
        resolve(false);
        modal.close(false);
      },
    });
    const confirm = actionButton({
      label: confirmLabel,
      variant: danger ? "danger" : "primary",
      onClick: () => {
        answered = true;
        resolve(true);
        modal.close(true);
      },
    });
    modal.footer.append(cancel, confirm);
    confirm.focus();
  });
}

export function promptDialog({ title, label, value = "", placeholder = "", confirmLabel = "Save", helper = "", multiline = false, validate = null }) {
  return new Promise((resolve) => {
    let answered = false;
    const input = multiline
      ? h("textarea", { class: "cs-input cs-textarea", rows: "4", placeholder, "aria-label": label, value })
      : h("input", { type: "text", class: "cs-input", placeholder, "aria-label": label, value });
    const errorBox = h("p", { class: "cs-inline-error", role: "alert", hidden: true });
    const content = h(
      "div",
      { class: "cs-form-stack" },
      h("label", { class: "cs-field-label" }, label),
      input,
      helper ? h("p", { class: "cs-field-hint" }, helper) : null,
      errorBox,
    );
    const modal = openDialog({
      title,
      size: "sm",
      content,
      onClose: () => {
        if (!answered) resolve(null);
      },
    });
    const submit = () => {
      const text = input.value.trim();
      if (validate) {
        const result = validate(text);
        if (result !== true) {
          errorBox.textContent = typeof result === "string" ? result : "Enter a valid value.";
          errorBox.hidden = false;
          input.focus();
          return;
        }
      }
      answered = true;
      resolve(text);
      modal.close(text);
    };
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !multiline) {
        event.preventDefault();
        submit();
      }
    });
    modal.footer.append(
      actionButton({
        label: "Cancel",
        variant: "ghost",
        onClick: () => {
          answered = true;
          resolve(null);
          modal.close(null);
        },
      }),
      actionButton({ label: confirmLabel, variant: "primary", onClick: submit }),
    );
    setTimeout(() => {
      input.focus();
      if (!multiline) input.select();
    }, 0);
  });
}

export async function copyToClipboard(text) {
  try {
    await navigator.clipboard.writeText(String(text));
    return true;
  } catch {
    try {
      const area = h("textarea", { value: String(text), style: { position: "fixed", top: "-100px", opacity: "0" } });
      document.body.appendChild(area);
      area.select();
      const ok = document.execCommand("copy");
      area.remove();
      return ok;
    } catch {
      return false;
    }
  }
}

export function downloadBlob(filename, blob) {
  const url = URL.createObjectURL(blob);
  const link = h("a", { href: url, download: filename, style: { display: "none" } });
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export function downloadText(filename, content, mime = "text/plain;charset=utf-8") {
  const blob = content instanceof Uint8Array ? new Blob([content], { type: mime }) : new Blob([String(content)], { type: mime });
  downloadBlob(filename, blob);
}

export async function fileToText(file) {
  return await file.text();
}

export async function fileToBytes(file) {
  return new Uint8Array(await file.arrayBuffer());
}

export function formatDate(iso) {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

export function timeAgo(iso) {
  if (!iso) return "never";
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return "never";
  const diff = Math.max(0, Date.now() - then);
  if (diff < 60000) return "just now";
  if (diff < 3600000) return `${Math.round(diff / 60000)}m ago`;
  if (diff < 86400000) return `${Math.round(diff / 3600000)}h ago`;
  return `${Math.round(diff / 86400000)}d ago`;
}

export function emptyState({ iconName = "layers", title, message, actions = [] }) {
  return h(
    "div",
    { class: "cs-empty-state" },
    h("div", { class: "cs-empty-icon", html: icon(iconName, 22) }),
    h("h3", null, title),
    h("p", null, message),
    actions.length ? h("div", { class: "cs-empty-actions" }, ...actions) : null,
  );
}

export { h, clear, icon, iconButton, actionButton };
export { formatBytes } from "../shared/ui/dom.js";
