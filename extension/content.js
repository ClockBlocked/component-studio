import { OVERLAY_ATTR, NODE_MARKER_ATTR } from "../shared/constants.js";
import { inspectElement } from "../shared/inspect.js";
import { captureSnapshot, previewCapture } from "../shared/capture.js";
import { extractPalette } from "../shared/palette.js";
import { selectorInfo, queryDeep, queryDeepAll } from "../shared/selector.js";

if (!globalThis.__componentStudioContent) {
  globalThis.__componentStudioContent = true;
  initContent();
}

function initContent() {
  const state = {
    injectionCount: 1,
    docId: `doc-${crypto.randomUUID()}`,
    sessionId: null,
    token: null,
    selectedEl: null,
    markerPrevious: null,
    markerHadPrevious: false,
    pickerActive: false,
    hoverEl: null,
    overlayHost: null,
    overlay: null,
    rafId: 0,
    pickerListeners: [],
    overlayListeners: [],
    observers: [],
    resizeObserver: null,
    applied: new Map(),
    baseline: new Map(),
    pendingOwn: 0,
    compareOn: false,
    compareSnapshot: [],
    routeHref: location.href,
    lostReported: false,
    pickerCount: 0,
    lastTargetChangeAt: 0,
    applying: false,
  };

  const sendEvent = (type, payload = {}) => {
    try {
      const promise = chrome.runtime.sendMessage({ channel: "cs-internal", from: "content", type, docId: state.docId, payload });
      if (promise?.catch) promise.catch(() => {});
    } catch {
      // The extension context can disappear after a reload or removal.
    }
  };

  const addPickerListener = (target, type, handler, options = true) => {
    const opts = typeof options === "boolean" ? { capture: options, passive: false } : { capture: true, passive: false, ...options };
    target.addEventListener(type, handler, opts);
    state.pickerListeners.push({ target, type, handler, capture: Boolean(opts.capture) });
  };

  const addOverlayListener = (target, type, handler, options = true) => {
    const opts = typeof options === "boolean" ? { capture: options, passive: true } : { capture: true, passive: true, ...options };
    target.addEventListener(type, handler, opts);
    state.overlayListeners.push({ target, type, handler, capture: Boolean(opts.capture) });
  };

  const removePickerListeners = () => {
    for (const entry of state.pickerListeners) entry.target.removeEventListener(entry.type, entry.handler, entry.capture);
    state.pickerListeners = [];
  };

  const removeOverlayListeners = () => {
    for (const entry of state.overlayListeners) entry.target.removeEventListener(entry.type, entry.handler, entry.capture);
    state.overlayListeners = [];
  };

  const withOwnMutation = (fn) => {
    state.pendingOwn += 1;
    try {
      return fn();
    } finally {
      setTimeout(() => {
        state.pendingOwn = Math.max(0, state.pendingOwn - 1);
      }, 0);
    }
  };

  /* ----------------------------- Overlay ----------------------------- */

  const OVERLAY_CSS = `
    :host { all: initial; }
    .root { position: fixed; inset: 0; pointer-events: none; font-family: "Segoe UI Variable", "Segoe UI", system-ui, sans-serif; font-size: 12px; line-height: 1.3; color: #fff; z-index: 2147483646; }
    .box { position: fixed; left: 0; top: 0; display: none; box-sizing: border-box; pointer-events: none; }
    .hover-box { border: 2px solid #22d3ee; background: rgba(34, 211, 238, 0.12); border-radius: 2px; }
    .select-box { border: 2px solid #8b74ff; background: rgba(139, 116, 255, 0.08); border-radius: 2px; box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.45); }
    .label { position: fixed; left: 0; top: 0; max-width: min(360px, 92vw); padding: 4px 8px; border-radius: 6px; background: #15131f; border: 1px solid #5b4bc4; box-shadow: 0 4px 14px rgba(0,0,0,.35); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-size: 11.5px; font-weight: 600; color: #f1eeff; display: none; }
    .label.hover { background: #062a31; border-color: #1596a8; color: #d9fbff; }
    .label em { font-style: normal; font-weight: 500; opacity: .75; margin-left: 6px; }
    .pad { background: rgba(95, 211, 155, 0.28); border: 0; }
    .mar { background: rgba(243, 189, 92, 0.24); border: 0; }
    .content-outline { border: 1px dashed #63b3ff; background: rgba(99, 179, 255, 0.06); }
    .parent-outline { border: 1px dashed rgba(154, 136, 255, 0.8); background: transparent; }
    .guide { background: rgba(243, 189, 92, 0.9); height: 1px; width: 1px; }
    .guide.vertical { width: 1px; height: 1px; }
    .guide-label { position: fixed; padding: 2px 5px; border-radius: 4px; background: #2a1e08; border: 1px solid #8c6a24; color: #ffd98a; font-size: 10px; font-weight: 600; display: none; }
    .hint { position: fixed; left: 50%; bottom: 14px; transform: translateX(-50%); padding: 7px 12px; border-radius: 8px; background: #15131f; border: 1px solid #4a446a; color: #ece9ff; box-shadow: 0 8px 24px rgba(0,0,0,.4); font-size: 12px; max-width: 92vw; text-align: center; }
  `;

  const ensureOverlay = () => {
    if (state.overlayHost && state.overlayHost.isConnected) return state.overlay;
    const host = document.createElement("div");
    host.setAttribute(OVERLAY_ATTR, "");
    host.style.cssText = "all: initial; position: fixed; inset: 0; pointer-events: none; z-index: 2147483646; display: block;";
    const shadow = host.attachShadow({ mode: "open" });
    const style = document.createElement("style");
    style.textContent = OVERLAY_CSS;
    const root = document.createElement("div");
    root.className = "root";
    const palette = {};
    for (const name of ["hoverBox", "selectBox", "hoverLabel", "selectLabel", "parentOutline", "contentOutline", "guideH", "guideV", "gapLabel", "hint"]) {
      const element = document.createElement("div");
      palette[name] = element;
      root.appendChild(element);
    }
    palette.hoverBox.className = "box hover-box";
    palette.selectBox.className = "box select-box";
    palette.hoverLabel.className = "label hover";
    palette.selectLabel.className = "label";
    palette.parentOutline.className = "box parent-outline";
    palette.contentOutline.className = "box content-outline";
    palette.guideH.className = "guide";
    palette.guideV.className = "guide vertical";
    palette.gapLabel.className = "guide-label";
    palette.hint.className = "hint";
    palette.hint.textContent = "Arrow keys move · Enter picks · Esc cancels";
    for (const layer of ["marTop", "marRight", "marBottom", "marLeft", "padTop", "padRight", "padBottom", "padLeft"]) {
      const element = document.createElement("div");
      element.className = `box ${layer.startsWith("mar") ? "mar" : "pad"}`;
      palette[layer] = element;
      root.appendChild(element);
    }
    for (const name of [
      "hoverBox",
      "parentOutline",
      "contentOutline",
      "selectBox",
      ...["marTop", "marRight", "marBottom", "marLeft", "padTop", "padRight", "padBottom", "padLeft"],
    ]) {
      // Margin and padding boxes sit below the outlines and labels.
    }
    root.append(
      palette.parentOutline,
      palette.contentOutline,
      palette.selectBox,
      palette.hoverBox,
      palette.guideH,
      palette.guideV,
      palette.gapLabel,
      palette.selectLabel,
      palette.hoverLabel,
    );
    shadow.append(style, root);
    (document.documentElement || document.body).appendChild(host);
    state.overlayHost = host;
    state.overlay = palette;
    addOverlayListener(window, "scroll", scheduleOverlay, { capture: true, passive: true });
    addOverlayListener(window, "resize", scheduleOverlay, { capture: true, passive: true });
    if (window.visualViewport) {
      addOverlayListener(window.visualViewport, "resize", scheduleOverlay, { capture: true, passive: true });
      addOverlayListener(window.visualViewport, "scroll", scheduleOverlay, { capture: true, passive: true });
    }
    if (typeof ResizeObserver !== "undefined") {
      state.resizeObserver = new ResizeObserver(scheduleOverlay);
    }
    return palette;
  };

  const destroyOverlay = () => {
    cancelAnimationFrame(state.rafId);
    state.rafId = 0;
    removeOverlayListeners();
    if (state.resizeObserver) {
      state.resizeObserver.disconnect();
      state.resizeObserver = null;
    }
    if (state.overlayHost) state.overlayHost.remove();
    state.overlayHost = null;
    state.overlay = null;
  };

  const observeSize = (element) => {
    if (!state.resizeObserver || !element) return;
    try {
      state.resizeObserver.observe(element);
    } catch {
      // Ignore elements that cannot be observed.
    }
  };

  const setBox = (element, x, y, width, height) => {
    if (!element) return;
    const show = width > 0.2 && height > 0.2;
    element.style.display = show ? "block" : "none";
    if (!show) return;
    element.style.left = `${Math.round(x * 100) / 100}px`;
    element.style.top = `${Math.round(y * 100) / 100}px`;
    element.style.width = `${Math.round(width * 100) / 100}px`;
    element.style.height = `${Math.round(height * 100) / 100}px`;
  };

  const placeLabel = (label, rect, text, preferBelow = false) => {
    if (!label) return;
    if (!text) {
      label.style.display = "none";
      return;
    }
    label.style.display = "block";
    label.innerHTML = "";
    const main = document.createElement("span");
    main.textContent = text;
    label.appendChild(main);
    const width = Math.min(360, window.innerWidth - 12);
    label.style.maxWidth = `${width}px`;
    const labelHeight = 24;
    let top = rect.top - labelHeight - 6;
    if (top < 4 || preferBelow) top = rect.bottom + 6;
    if (top + labelHeight > window.innerHeight - 4) top = Math.max(4, Math.min(rect.top + 4, window.innerHeight - labelHeight - 4));
    const left = Math.max(4, Math.min(rect.left, window.innerWidth - width - 4));
    label.style.left = `${left}px`;
    label.style.top = `${top}px`;
  };

  const describeElement = (element) => {
    if (!element) return "";
    const id = element.id ? `#${element.id}` : "";
    const classes = Array.from(element.classList ?? [])
      .filter((name) => !name.startsWith("cs-"))
      .slice(0, 2);
    return `${element.localName || "element"}${id}${classes.length ? `.${classes.join(".")}` : ""}`;
  };

  const drawOverlay = () => {
    if (!state.overlayHost) return;
    if (!state.overlayHost.isConnected) {
      (document.documentElement || document.body).appendChild(state.overlayHost);
    }
    const overlay = state.overlay;
    const hovered = state.pickerActive ? state.hoverEl : null;
    if (hovered && hovered.isConnected) {
      const rect = hovered.getBoundingClientRect();
      setBox(overlay.hoverBox, rect.left, rect.top, rect.width, rect.height);
      placeLabel(overlay.hoverLabel, rect, `${describeElement(hovered)}  ${Math.round(rect.width)} × ${Math.round(rect.height)}`, false);
    } else {
      setBox(overlay.hoverBox, 0, 0, 0, 0);
      overlay.hoverLabel.style.display = "none";
    }

    overlay.hint.style.display = state.pickerActive ? "block" : "none";

    const target = state.selectedEl;
    if (!target || !target.isConnected) {
      for (const key of [
        "selectBox",
        "parentOutline",
        "contentOutline",
        "guideH",
        "guideV",
        "gapLabel",
        "selectLabel",
        "contentOutline",
        "marTop",
        "marRight",
        "marBottom",
        "marLeft",
        "padTop",
        "padRight",
        "padBottom",
        "padLeft",
      ]) {
        if (overlay[key]) overlay[key].style.display = "none";
      }
      return;
    }
    const rect = target.getBoundingClientRect();
    setBox(overlay.selectBox, rect.left, rect.top, rect.width, rect.height);
    const style = getComputedStyle(target);
    const transformNote = style.transform && style.transform !== "none" ? " · transformed bounds" : "";
    placeLabel(
      overlay.selectLabel,
      rect,
      `${describeElement(target)}  ${Math.round(rect.width)} × ${Math.round(rect.height)}${state.lostReported ? " · selection lost" : ""}${transformNote}`,
      false,
    );

    const px = (name) => Math.max(0, parseFloat(style.getPropertyValue(name)) || 0);
    const mt = px("margin-top"),
      mr = px("margin-right"),
      mb = px("margin-bottom"),
      ml = px("margin-left");
    const bt = px("border-top-width"),
      br = px("border-right-width"),
      bb = px("border-bottom-width"),
      bl = px("border-left-width");
    const pt = px("padding-top"),
      pr = px("padding-right"),
      pb = px("padding-bottom"),
      pl = px("padding-left");
    setBox(overlay.marTop, rect.left - ml, rect.top - mt, rect.width + ml + mr, mt);
    setBox(overlay.marBottom, rect.left - ml, rect.bottom, rect.width + ml + mr, mb);
    setBox(overlay.marLeft, rect.left - ml, rect.top, ml, rect.height);
    setBox(overlay.marRight, rect.right, rect.top, mr, rect.height);
    const innerX = rect.left + bl;
    const innerY = rect.top + bt;
    const innerW = Math.max(0, rect.width - bl - br);
    const innerH = Math.max(0, rect.height - bt - bb);
    setBox(overlay.padTop, innerX, innerY, innerW, pt);
    setBox(overlay.padBottom, innerX, innerY + innerH - pb, innerW, pb);
    setBox(overlay.padLeft, innerX, innerY, pl, innerH);
    setBox(overlay.padRight, innerX + innerW - pr, innerY, pr, innerH);
    setBox(overlay.contentOutline, innerX + pl, innerY + pt, Math.max(0, innerW - pl - pr), Math.max(0, innerH - pt - pb));

    const parent = target.parentElement;
    if (parent && parent !== document.body && parent !== document.documentElement) {
      const parentRect = parent.getBoundingClientRect();
      const parentStyle = getComputedStyle(parent);
      setBox(overlay.parentOutline, parentRect.left, parentRect.top, parentRect.width, parentRect.height);
      const isFlexOrGrid = /flex|grid/.test(parentStyle.display);
      const horizontal = parentStyle.flexDirection.startsWith("column") ? false : true;
      const gapValue = parentStyle.display.includes("grid")
        ? horizontal
          ? parentStyle.columnGap
          : parentStyle.rowGap
        : horizontal
          ? parentStyle.columnGap
          : parentStyle.rowGap;
      const gapPx = parseFloat(gapValue);
      if (isFlexOrGrid && Number.isFinite(gapPx) && gapPx > 0) {
        const axis = parentStyle.display.includes("grid")
          ? parentStyle.gridAutoFlow.includes("column")
            ? "column"
            : "row"
          : parentStyle.flexDirection.startsWith("column")
            ? "column"
            : "row";
        if (axis === "row") {
          setBox(overlay.guideH, parentRect.left, rect.top - gapPx / 2, parentRect.width, 1);
          overlay.guideH.style.display = "block";
          overlay.guideH.style.height = "1px";
          overlay.guideV.style.display = "none";
          overlay.gapLabel.style.display = "block";
          overlay.gapLabel.textContent = `gap ${gapValue}`;
          overlay.gapLabel.style.left = `${Math.max(4, Math.min(parentRect.right - 64, window.innerWidth - 70))}px`;
          overlay.gapLabel.style.top = `${Math.max(4, rect.top - gapPx / 2 - 20)}px`;
        } else {
          setBox(overlay.guideV, rect.left - gapPx / 2, parentRect.top, 1, parentRect.height);
          overlay.guideV.style.display = "block";
          overlay.guideV.style.width = "1px";
          overlay.guideH.style.display = "none";
          overlay.gapLabel.style.display = "block";
          overlay.gapLabel.textContent = `gap ${gapValue}`;
          overlay.gapLabel.style.left = `${Math.max(4, rect.left - gapPx / 2 + 6)}px`;
          overlay.gapLabel.style.top = `${Math.max(4, parentRect.top + 4)}px`;
        }
      } else {
        overlay.guideH.style.display = "none";
        overlay.guideV.style.display = "none";
        overlay.gapLabel.style.display = "none";
      }
    } else {
      setBox(overlay.parentOutline, 0, 0, 0, 0);
      overlay.guideH.style.display = "none";
      overlay.guideV.style.display = "none";
      overlay.gapLabel.style.display = "none";
    }
  };

  function scheduleOverlay() {
    if (state.rafId) return;
    state.rafId = requestAnimationFrame(() => {
      state.rafId = 0;
      drawOverlay();
    });
  }

  /* ----------------------------- Picker ----------------------------- */

  const elementFromPath = (path) => {
    for (const node of path ?? []) {
      if (node && node.nodeType === Node.ELEMENT_NODE) return node;
    }
    return null;
  };

  const isOverlayNode = (element) => !element || element === state.overlayHost || element.closest?.(`[${OVERLAY_ATTR}]`);

  const onPickerPointerMove = (event) => {
    if (!state.pickerActive) return;
    const candidate = elementFromPath(event.composedPath?.() ?? [event.target]);
    if (!candidate || isOverlayNode(candidate)) return;
    if (state.hoverEl !== candidate) {
      state.hoverEl = candidate;
      scheduleOverlay();
    }
  };

  const stopPickerEvent = (event) => {
    if (!state.pickerActive) return;
    const candidate = elementFromPath(event.composedPath?.() ?? [event.target]);
    if (isOverlayNode(candidate)) return;
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation?.();
  };

  const onPickerPointerDown = (event) => {
    if (!state.pickerActive) return;
    const candidate = elementFromPath(event.composedPath?.() ?? [event.target]);
    if (!candidate || isOverlayNode(candidate)) return;
    state.hoverEl = candidate;
    scheduleOverlay();
    stopPickerEvent(event);
  };

  const onPickerClick = (event) => {
    if (!state.pickerActive) return;
    const candidate = elementFromPath(event.composedPath?.() ?? [event.target]) ?? state.hoverEl;
    if (!candidate || isOverlayNode(candidate)) return;
    stopPickerEvent(event);
    state.hoverEl = candidate;
    lockSelection(candidate);
  };

  const onPickerSubmit = (event) => {
    if (state.pickerActive) stopPickerEvent(event);
  };

  const moveHover = (direction) => {
    let current = state.hoverEl;
    if (!current || !current.isConnected) current = state.selectedEl || document.body;
    if (direction === "parent") {
      if (current.parentElement && current !== document.body) state.hoverEl = current.parentElement;
    } else if (direction === "child") {
      const child = current.firstElementChild;
      if (child && !isOverlayNode(child)) state.hoverEl = child;
    } else if (direction === "prev") {
      const prev = current.previousElementSibling;
      if (prev && !isOverlayNode(prev)) state.hoverEl = prev;
      else if (current.parentElement) state.hoverEl = current.parentElement;
    } else if (direction === "next") {
      const next = current.nextElementSibling;
      if (next && !isOverlayNode(next)) state.hoverEl = next;
      else if (current.parentElement?.nextElementSibling) state.hoverEl = current.parentElement.nextElementSibling;
    }
    scheduleOverlay();
  };

  const onPickerKeyDown = (event) => {
    if (!state.pickerActive) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation?.();
      cancelPicker(true);
      return;
    }
    if (event.key === "Enter") {
      if (state.hoverEl) {
        event.preventDefault();
        event.stopPropagation();
        lockSelection(state.hoverEl);
      }
      return;
    }
    const map = { ArrowUp: "parent", ArrowDown: "child", ArrowLeft: "prev", ArrowRight: "next" };
    if (map[event.key]) {
      event.preventDefault();
      event.stopPropagation();
      moveHover(map[event.key]);
    }
  };

  const startPicker = () => {
    if (state.locked) {
      // Fresh picking replaces any local visual selection. The background owns session cleanup.
    }
    destroyOverlay();
    removePickerListeners();
    state.pickerActive = true;
    state.pickerCount += 1;
    state.hoverEl = document.activeElement && document.activeElement !== document.body ? document.activeElement : null;
    ensureOverlay();
    addPickerListener(window, "pointermove", onPickerPointerMove, { capture: true, passive: true });
    addPickerListener(window, "pointerdown", onPickerPointerDown, { capture: true, passive: false });
    addPickerListener(window, "mousedown", stopPickerEvent, { capture: true, passive: false });
    addPickerListener(window, "mouseup", stopPickerEvent, { capture: true, passive: false });
    addPickerListener(window, "pointerup", stopPickerEvent, { capture: true, passive: false });
    addPickerListener(window, "click", onPickerClick, { capture: true, passive: false });
    addPickerListener(window, "auxclick", stopPickerEvent, { capture: true, passive: false });
    addPickerListener(window, "dblclick", stopPickerEvent, { capture: true, passive: false });
    addPickerListener(window, "contextmenu", stopPickerEvent, { capture: true, passive: false });
    addPickerListener(window, "submit", onPickerSubmit, { capture: true, passive: false });
    addPickerListener(window, "keydown", onPickerKeyDown, { capture: true, passive: false });
    if (state.selectedEl && !state.selectedEl.isConnected) state.selectedEl = null;
    scheduleOverlay();
    return { ok: true };
  };

  const cancelPicker = (notify = true) => {
    state.pickerActive = false;
    state.hoverEl = null;
    removePickerListeners();
    scheduleOverlay();
    if (notify) sendEvent("cs.picker.cancelled", {});
    if (!state.selectedEl) destroyOverlay();
  };

  const restoreMarker = () => {
    if (!state.selectedEl || !state.token) return;
    if (state.selectedEl.getAttribute(NODE_MARKER_ATTR) === state.token) {
      if (state.markerHadPrevious) state.selectedEl.setAttribute(NODE_MARKER_ATTR, state.markerPrevious);
      else state.selectedEl.removeAttribute(NODE_MARKER_ATTR);
    }
  };

  const newToken = () => {
    for (let i = 0; i < 4; i += 1) {
      const token = `tok-${crypto.randomUUID()}`;
      if (!document.querySelector(`[${NODE_MARKER_ATTR}="${token}"]`)) return token;
    }
    return `tok-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  };

  const lockSelection = (element) => {
    if (!element || !element.isConnected) return;
    state.pickerActive = false;
    state.hoverEl = null;
    removePickerListeners();
    restoreMarker();
    const token = newToken();
    state.token = token;
    state.selectedEl = element;
    state.markerHadPrevious = element.hasAttribute(NODE_MARKER_ATTR);
    state.markerPrevious = element.getAttribute(NODE_MARKER_ATTR);
    element.setAttribute(NODE_MARKER_ATTR, token);
    state.lostReported = false;
    ensureOverlay();
    attachSelectionObservers(element);
    scheduleOverlay();
    sendSelection();
  };

  const sendSelection = () => {
    if (!state.selectedEl || !state.selectedEl.isConnected) return;
    const inspect = inspectElement(state.selectedEl);
    const info = selectorInfo(state.selectedEl);
    sendEvent("cs.selected", {
      token: state.token,
      inspect,
      selector: info.selector,
      fragile: info.fragile,
      shadowBoundary: Boolean(info.shadowBoundary),
      pageUrl: `${location.origin}${location.pathname}`,
      pageTitle: document.title,
    });
  };

  const currentInspect = () => (state.selectedEl && state.selectedEl.isConnected ? inspectElement(state.selectedEl) : null);

  /* ------------------------- Observers and loss ------------------------- */

  const disconnectObservers = () => {
    for (const observer of state.observers) observer.disconnect();
    state.observers = [];
    if (state.resizeObserver) state.resizeObserver.disconnect();
  };

  const attachSelectionObservers = (element) => {
    disconnectObservers();
    if (typeof ResizeObserver !== "undefined") {
      if (!state.resizeObserver) state.resizeObserver = new ResizeObserver(scheduleOverlay);
      observeSize(element);
      observeSize(element.parentElement);
    }
    if (typeof MutationObserver === "undefined") return;

    const removalObserver = new MutationObserver(() => {
      if (state.pendingOwn > 0) return;
      checkSelectionState();
    });
    const root = document.body || document.documentElement;
    removalObserver.observe(root, { childList: true, subtree: true });
    state.observers.push(removalObserver);

    const styleObserver = new MutationObserver(() => {
      if (state.pendingOwn > 0) return;
      scheduleOverlay();
      checkExternalChanges();
    });
    let cursor = element;
    while (cursor && cursor.nodeType === Node.ELEMENT_NODE) {
      styleObserver.observe(cursor, {
        attributes: true,
        attributeFilter: ["class", "style", "hidden", "open", "disabled", "checked", "aria-expanded", "data-state"],
      });
      cursor = cursor.parentElement;
    }
    styleObserver.observe(element, { attributes: true, subtree: true, attributeFilter: ["class", "style", "hidden", "open", "disabled", "checked"] });
    state.observers.push(styleObserver);
  };

  const candidateFor = () => {
    if (!state.token) return { selector: null, unique: false };
    const stored = state.selectorCache || null;
    const selector = stored || (state.selectedEl ? selectorInfo(state.selectedEl).selector : null);
    if (!selector) return { selector: null, unique: false };
    const matches = queryDeepAll(document, selector).filter((element) => !isOverlayNode(element));
    return { selector, unique: matches.length === 1, matches: matches.length };
  };

  const checkSelectionState = () => {
    if (!state.selectedEl) return;
    if (location.href !== state.routeHref) {
      handleRouteChange();
      return;
    }
    if (!state.selectedEl.isConnected && !state.lostReported) {
      state.lostReported = true;
      state.hoverEl = null;
      const candidate = candidateFor();
      sendEvent("cs.target.lost", { token: state.token, candidateSelector: candidate.selector, unique: candidate.unique, matches: candidate.matches });
      scheduleOverlay();
    }
  };

  const checkExternalChanges = () => {
    if (!state.selectedEl || state.lostReported || state.pendingOwn > 0 || state.compareOn) return [];
    const element = state.selectedEl;
    const computed = getComputedStyle(element);
    const conflicts = [];
    for (const [property, record] of state.applied) {
      if (!record.owned || record.external) continue;
      const inline = element.style.getPropertyValue(property);
      const computedValue = computed.getPropertyValue(property).trim();
      const inlineChanged = inline !== record.expectedInline;
      const computedChanged = computedValue !== record.lastComputed;
      if (!inlineChanged && !computedChanged) continue;
      if (!inlineChanged && computedChanged && record.settleAt && Date.now() < record.settleAt) {
        record.lastComputed = computedValue;
        continue;
      }
      record.owned = false;
      record.external = true;
      record.siteInline = inline;
      record.siteComputed = computedValue;
      conflicts.push({
        property,
        reason: inlineChanged ? "inline-style-changed" : "computed-style-changed",
        inlineValue: inline,
        computedValue,
        value: inline || computedValue,
      });
    }
    if (conflicts.length) {
      const now = Date.now();
      if (now - state.lastTargetChangeAt > 80) {
        state.lastTargetChangeAt = now;
        sendEvent("cs.target.changed", { token: state.token, conflicts, values: serializeApplied() });
      }
    }
    return conflicts;
  };

  const serializeApplied = () => {
    const values = {};
    for (const [property, record] of state.applied) {
      if (record.external) {
        values[property] = {
          value: record.owned ? record.value : record.siteInline || record.siteComputed || null,
          computedValue: record.siteComputed ?? record.lastComputed,
          owned: false,
          external: true,
        };
      } else if (record.owned) {
        values[property] = { value: record.value, computedValue: record.lastComputed, priority: record.priority, owned: true, external: false };
      }
    }
    return values;
  };

  const handleRouteChange = () => {
    if (location.href === state.routeHref) return;
    const previous = state.routeHref;
    state.routeHref = location.href;
    sendEvent("cs.route.changed", { previous: previous.split(/[?#]/)[0], current: location.href.split(/[?#]/)[0] });
    localCleanup(true);
  };

  /* --------------------------- Reversible edits --------------------------- */

  const baselineFor = (property) => {
    if (!state.baseline.has(property)) {
      state.baseline.set(property, {
        had: state.selectedEl.style.getPropertyValue(property) !== "",
        value: state.selectedEl.style.getPropertyValue(property),
        priority: state.selectedEl.style.getPropertyPriority(property),
      });
    }
    return state.baseline.get(property);
  };

  const pruneInlineStyle = (element) => {
    if (element?.getAttribute && element.getAttribute("style") !== null && !element.getAttribute("style").trim()) element.removeAttribute("style");
  };

  const applyInline = (property, value, priority) => {
    withOwnMutation(() => {
      if (value === null || value === undefined) state.selectedEl.style.removeProperty(property);
      else state.selectedEl.style.setProperty(property, value, priority === "important" ? "important" : "");
      pruneInlineStyle(state.selectedEl);
    });
  };

  const isMotionProperty = (property) => /^(?:transition|animation)/.test(property);
  const isCustom = (property) => property.startsWith("--");

  const verifyApplied = (property, requested, beforeComputed, priority) => {
    const element = state.selectedEl;
    const afterInline = element.style.getPropertyValue(property);
    const afterComputed = getComputedStyle(element).getPropertyValue(property).trim();
    if (!afterInline) return { ok: false, computedValue: afterComputed || "unset" };
    if (isCustom(property)) {
      // Custom property values are returned as authored.
      return afterInline.trim()
        ? { ok: true, computedValue: getComputedStyle(element).getPropertyValue(property).trim() || afterInline.trim() }
        : { ok: false, computedValue: "unset" };
    }
    if (isMotionProperty(property)) return { ok: true, computedValue: afterComputed };
    // Probe with priority to reveal a stronger !important rule without committing it.
    let probeComputed = afterComputed;
    if (priority !== "important") {
      withOwnMutation(() => {
        element.style.setProperty(property, requested, "important");
        probeComputed = getComputedStyle(element).getPropertyValue(property).trim();
        if (afterInline) element.style.setProperty(property, afterInline, "");
        else element.style.removeProperty(property);
      });
      if (probeComputed !== afterComputed) return { ok: false, computedValue: afterComputed || "unset", blockedBy: "important" };
    }
    return { ok: true, computedValue: afterComputed };
  };

  const transitionSettleTime = (property) => {
    try {
      const style = getComputedStyle(state.selectedEl);
      const durations = style.transitionDuration.split(",").map((token) => token.trim());
      const delays = style.transitionDelay.split(",").map((token) => token.trim());
      const properties = style.transitionProperty.split(",").map((token) => token.trim());
      const ms = (token) => (token.endsWith("ms") ? parseFloat(token) : token.endsWith("s") ? parseFloat(token) * 1000 : 0);
      let max = 0;
      for (let i = 0; i < Math.max(properties.length, durations.length); i += 1) {
        const name = properties[i % properties.length];
        if (["all", property].includes(name)) max = Math.max(max, ms(durations[i % durations.length]) + ms(delays[i % delays.length]));
      }
      return max > 0 ? Date.now() + max + 150 : 0;
    } catch {
      return 0;
    }
  };

  const applyChanges = (changes) => {
    if (!state.selectedEl || !state.selectedEl.isConnected) {
      return { ok: false, code: "TARGET_LOST", message: "The selected element is no longer in the page." };
    }
    if (state.lostReported) return { ok: false, code: "TARGET_SUSPENDED", message: "The selected element was replaced. Reselect it before editing." };
    if (state.pickerActive) cancelPicker(false);
    if (state.compareOn) setCompare(false);
    const external = checkExternalChanges();
    const externalMap = new Map(external.map((entry) => [entry.property, entry]));
    const results = [];
    const undoForRollback = [];
    const conflictsNow = [];
    const element = state.selectedEl;
    for (const change of changes) {
      const { property } = change;
      const existing = state.applied.get(property);
      const currentComputed = getComputedStyle(element).getPropertyValue(property).trim();
      const currentInline = element.style.getPropertyValue(property);
      if (existing?.external || externalMap.has(property)) {
        const conflict = externalMap.get(property) ?? existing;
        const actualValue = element.style.getPropertyValue(property) || getComputedStyle(element).getPropertyValue(property).trim();
        results.push({
          property,
          requested: change.remove ? null : change.value,
          value: change.remove ? null : actualValue,
          removed: Boolean(change.remove),
          computedValue: getComputedStyle(element).getPropertyValue(property).trim(),
          inlineValue: element.style.getPropertyValue(property),
          previousValue: null,
          previousOwned: null,
          preservedSiteChange: true,
          externalConflict: true,
          noop: true,
        });
        conflictsNow.push({ property, value: actualValue, computedValue: currentComputed, reason: "site-changed-during-session" });
        continue;
      }
      const baseline = baselineFor(property);
      const previousOwned = existing?.owned ? { value: existing.value, priority: existing.priority } : null;
      if (change.remove) {
        if (!existing?.owned) {
          results.push({
            property,
            requested: null,
            value: baseline.had ? baseline.value : null,
            removed: true,
            computedValue: currentComputed,
            inlineValue: currentInline,
            previousValue: null,
            previousOwned: null,
            noop: true,
          });
          continue;
        }
        applyInline(property, baseline.had ? baseline.value : null, baseline.priority);
        const afterComputed = getComputedStyle(element).getPropertyValue(property).trim();
        state.applied.delete(property);
        results.push({
          property,
          requested: null,
          value: null,
          removed: true,
          computedValue: afterComputed,
          inlineValue: element.style.getPropertyValue(property),
          previousValue: existing.value,
          previousComputed: existing.lastComputed,
          previousOwned,
        });
        undoForRollback.push({ type: "restore", property, record: existing });
        continue;
      }
      const priority = change.priority === "important" ? "important" : "normal";
      const beforeComputed = currentComputed;
      const beforeInline = currentInline;
      const beforePriority = element.style.getPropertyPriority(property);
      applyInline(property, change.value, priority);
      const verify = verifyApplied(property, change.value, beforeComputed, priority);
      if (!verify.ok) {
        applyInline(
          property,
          existing?.owned ? existing.expectedInline : baseline.had ? baseline.value : null,
          existing?.owned ? existing.priority : baseline.priority,
        );
        for (const rollback of undoForRollback.reverse()) {
          if (rollback.type === "restore") {
            applyInline(rollback.property, rollback.record.expectedInline, rollback.record.priority);
            state.applied.set(rollback.property, rollback.record);
          } else if (rollback.type === "remove") {
            if (rollback.previous?.owned) {
              applyInline(rollback.property, rollback.previous.expectedInline, rollback.previous.priority);
              state.applied.set(rollback.property, rollback.previous);
            } else {
              const base = baselineFor(rollback.property);
              applyInline(rollback.property, base.had ? base.value : null, base.priority);
              state.applied.delete(rollback.property);
            }
          }
        }
        return {
          ok: false,
          code: "STYLE_BLOCKED",
          message: `A stronger rule prevents ${property} from changing. The requested value was not applied.`,
          details: {
            property,
            requested: change.value,
            computedValue: verify.computedValue,
            previousValue: beforeComputed,
            canForce: priority !== "important",
          },
        };
      }
      const afterInline = element.style.getPropertyValue(property);
      const afterPriority = element.style.getPropertyPriority(property) || "normal";
      const record = {
        owned: true,
        external: false,
        value: change.value,
        expectedInline: afterInline,
        priority: afterPriority,
        baseline,
        lastComputed: verify.computedValue,
        lastBeforeComputed: beforeComputed,
        settleAt: transitionSettleTime(property),
      };
      state.applied.set(property, record);
      results.push({
        property,
        requested: change.value,
        value: change.value,
        computedValue: verify.computedValue,
        inlineValue: afterInline,
        priority: afterPriority,
        previousValue: existing?.owned ? existing.value : baseline.had ? baseline.value : null,
        previousComputed: existing ? existing.lastComputed : beforeComputed,
        previousOwned,
        beforeInline: beforeInline || null,
        beforePriority: beforePriority || null,
        removed: false,
      });
      undoForRollback.push({ type: "remove", property, previous: existing ?? null });
    }
    return { ok: true, changes: results, conflicts: conflictsNow, values: serializeApplied() };
  };

  const setCompare = (active) => {
    if (!state.selectedEl) return { ok: false, code: "TARGET_LOST", message: "There is no selected element." };
    if (active === state.compareOn) return { ok: true, active };
    if (active) {
      state.compareSnapshot = [];
      for (const [property, record] of state.applied) {
        if (!record.owned || record.external) continue;
        const currentInline = state.selectedEl.style.getPropertyValue(property);
        if (currentInline !== record.expectedInline) continue;
        state.compareSnapshot.push({ property, record });
        applyInline(property, record.baseline.had ? record.baseline.value : null, record.baseline.priority);
      }
      state.compareOn = true;
    } else {
      for (const entry of state.compareSnapshot) {
        const { property, record } = entry;
        if (!record.owned || record.external) continue;
        const currentInline = state.selectedEl.style.getPropertyValue(property);
        const baselineInline = record.baseline.had ? record.baseline.value : "";
        if (currentInline !== baselineInline) {
          record.owned = false;
          record.external = true;
          record.siteInline = currentInline;
          record.siteComputed = getComputedStyle(state.selectedEl).getPropertyValue(property).trim();
          continue;
        }
        applyInline(property, record.expectedInline, record.priority);
      }
      state.compareSnapshot = [];
      state.compareOn = false;
      scheduleOverlay();
    }
    return { ok: true, active: state.compareOn };
  };

  /* ----------------------------- Selection actions ----------------------------- */

  const navigateRelative = (direction) => {
    if (!state.selectedEl || !state.selectedEl.isConnected)
      return { ok: false, code: "TARGET_LOST", message: "The selected element is no longer in the page." };
    let next = null;
    if (direction === "parent") next = state.selectedEl.parentElement;
    else if (direction === "child") next = state.selectedEl.firstElementChild;
    else if (direction === "previous") next = state.selectedEl.previousElementSibling;
    else if (direction === "next") next = state.selectedEl.nextElementSibling;
    if (!next || isOverlayNode(next)) return { ok: false, message: `There is no ${direction} element for this selection.` };
    localCleanup(true);
    state.selectedEl = null;
    lockSelection(next);
    return { ok: true };
  };

  const selectAncestor = (levels) => {
    if (!state.selectedEl || !state.selectedEl.isConnected)
      return { ok: false, code: "TARGET_LOST", message: "The selected element is no longer in the page." };
    let next = state.selectedEl;
    const count = Math.max(1, Math.min(30, Number(levels) || 1));
    for (let i = 0; i < count && next.parentElement; i += 1) next = next.parentElement;
    if (next === state.selectedEl) return { ok: false, message: "This element has no higher ancestor in the page." };
    localCleanup(true);
    state.selectedEl = null;
    lockSelection(next);
    return { ok: true };
  };

  const reselect = (selector) => {
    const candidate = queryDeep(document, selector) ?? queryDeepAll(document, selector).find((element) => !isOverlayNode(element));
    if (!candidate || isOverlayNode(candidate)) return { ok: false, code: "TARGET_LOST", message: "No element matches the candidate selector now." };
    const matches = queryDeepAll(document, selector).filter((element) => !isOverlayNode(element));
    if (matches.length !== 1)
      return {
        ok: false,
        code: "TARGET_LOST",
        message: `The candidate selector matches ${matches.length} elements. Pick the element again to confirm identity.`,
      };
    const previous = state.selectedEl;
    const records = Array.from(state.applied.entries())
      .filter(([, record]) => record.owned && !record.external)
      .map(([property, record]) => ({ property, value: record.value, priority: record.priority }));
    if (previous && previous !== candidate) restoreMarker();
    state.token = newToken();
    state.selectedEl = candidate;
    state.markerHadPrevious = candidate.hasAttribute(NODE_MARKER_ATTR);
    state.markerPrevious = candidate.getAttribute(NODE_MARKER_ATTR);
    candidate.setAttribute(NODE_MARKER_ATTR, state.token);
    state.lostReported = false;
    state.applied.clear();
    state.baseline.clear();
    state.compareOn = false;
    state.compareSnapshot = [];
    const failures = [];
    for (const item of records) {
      const baseline = baselineFor(item.property);
      applyInline(item.property, item.value, item.priority);
      const verify = verifyApplied(item.property, item.value, getComputedStyle(candidate).getPropertyValue(item.property).trim(), item.priority);
      if (!verify.ok) {
        applyInline(item.property, baseline.had ? baseline.value : null, baseline.priority);
        failures.push({ property: item.property, message: `A stronger rule blocked ${item.property} on the new element.` });
        continue;
      }
      state.applied.set(item.property, {
        owned: true,
        external: false,
        value: item.value,
        expectedInline: candidate.style.getPropertyValue(item.property),
        priority: item.priority,
        baseline,
        lastComputed: verify.computedValue,
        settleAt: transitionSettleTime(item.property),
      });
    }
    ensureOverlay();
    attachSelectionObservers(candidate);
    scheduleOverlay();
    const info = selectorInfo(candidate);
    const inspect = inspectElement(candidate);
    sendEvent("cs.reselected", { token: state.token, inspect, selector: info.selector, fragile: info.fragile, failures, values: serializeApplied() });
    return { ok: true };
  };

  /* ------------------------------- Cleanup ------------------------------- */

  const localCleanup = (revertEdits = true) => {
    removePickerListeners();
    state.pickerActive = false;
    state.hoverEl = null;
    if (state.compareOn) {
      // Reapply owned edits before reverting to their baselines.
      for (const entry of state.compareSnapshot) {
        if (entry.record.owned && !entry.record.external) applyInline(entry.property, entry.record.expectedInline, entry.record.priority);
      }
      state.compareOn = false;
      state.compareSnapshot = [];
    }
    if (revertEdits && state.selectedEl) {
      for (const [property, record] of state.applied) {
        if (!record.owned || record.external) continue;
        const currentInline = state.selectedEl.style.getPropertyValue(property);
        if (currentInline !== record.expectedInline) continue; // Preserve a newer site change.
        applyInline(property, record.baseline.had ? record.baseline.value : null, record.baseline.priority);
      }
    }
    disconnectObservers();
    restoreMarker();
    destroyOverlay();
    state.selectedEl = null;
    state.token = null;
    state.sessionId = null;
    state.markerPrevious = null;
    state.markerHadPrevious = false;
    state.applied.clear();
    state.baseline.clear();
    state.lostReported = false;
    state.selectorCache = null;
  };

  const debugStats = () => ({
    injectionCount: state.injectionCount,
    docId: state.docId,
    pickerActive: state.pickerActive,
    pickerCount: state.pickerCount,
    sessionId: state.sessionId,
    hasOverlay: Boolean(state.overlayHost),
    overlayHosts: document.querySelectorAll(`[${OVERLAY_ATTR}]`).length,
    markers: document.querySelectorAll(`[${NODE_MARKER_ATTR}]`).length,
    sessionStyles: document.querySelectorAll("style[data-cs-session]").length,
    activeListeners: state.pickerListeners.length + state.overlayListeners.length,
    observers: state.observers.filter((observer) => observer).length + (state.resizeObserver ? 1 : 0),
    applied: state.applied.size,
    compareOn: state.compareOn,
    hasSelection: Boolean(state.selectedEl && state.selectedEl.isConnected),
  });

  /* ----------------------------- Messaging ----------------------------- */

  const ownedOverridesForCapture = () =>
    Array.from(state.applied.entries())
      .filter(([, record]) => record.owned && !record.external && record.value !== undefined)
      .map(([property, record]) => ({
        property,
        value: record.value,
        priority: record.priority === "important" ? "important" : "normal",
        baseline: { had: Boolean(record.baseline?.had), value: record.baseline?.value ?? "", priority: record.baseline?.priority ?? "" },
      }));

  const handlers = {
    "cs.ping": () => ({
      docId: state.docId,
      href: location.href,
      title: document.title,
      ready: true,
      hasSelection: Boolean(state.selectedEl && state.selectedEl.isConnected),
    }),
    "cs.picker.start": () => {
      if (state.sessionId) localCleanup(false);
      return startPicker();
    },
    "cs.picker.cancel": () => {
      cancelPicker(true);
      return { ok: true };
    },
    "cs.relative": (payload) => navigateRelative(payload.direction),
    "cs.ancestor": (payload) => selectAncestor(payload.levels),
    "cs.reselect": (payload) => reselect(payload.selector),
    "cs.palette.page": () => ({ ok: true, palette: extractPalette(document.body || document.documentElement, { maxNodes: 1500 }) }),
    "cs.capture.prepare": (payload) => {
      if (!state.selectedEl || !state.selectedEl.isConnected)
        return { ok: false, code: "TARGET_LOST", message: "Select an element before sending it to Studio." };
      const preview = previewCapture(state.selectedEl, payload.options ?? {});
      return { ok: true, preview };
    },
    "cs.capture.commit": (payload) => {
      if (!state.selectedEl || !state.selectedEl.isConnected)
        return { ok: false, code: "TARGET_LOST", message: "Select an element before sending it to Studio." };
      const snapshot = captureSnapshot(state.selectedEl, { ...(payload.options ?? {}), ownedOverrides: ownedOverridesForCapture() });
      return { ok: true, snapshot };
    },
    "cs.inspect": () => {
      if (!state.selectedEl || !state.selectedEl.isConnected) return { ok: false, code: "TARGET_LOST", message: "The selection is no longer available." };
      return { ok: true, inspect: currentInspect(), selector: selectorInfo(state.selectedEl).selector };
    },
    "cs.apply": (payload) => {
      if (!state.sessionId || payload.sessionId !== state.sessionId || payload.nodeToken !== state.token) {
        return { ok: false, code: "TARGET_LOST", message: "The live session does not match this selection. Pick the element again." };
      }
      return applyChanges(payload.changes);
    },
    "cs.compare": (payload) => setCompare(Boolean(payload.active)),
    "cs.session.set": (payload) => {
      if (payload.token === state.token) {
        state.sessionId = payload.sessionId;
        state.selectorCache = payload.selector || (state.selectedEl ? selectorInfo(state.selectedEl).selector : null);
        return { ok: true };
      }
      return { ok: false, code: "TARGET_LOST", message: "Selection changed before the session started." };
    },
    "cs.cleanup": (payload) => {
      if (payload?.sessionId && state.sessionId && payload.sessionId !== state.sessionId) {
        return { ok: false, code: "TARGET_LOST", message: "Session mismatch during cleanup." };
      }
      localCleanup(true);
      return { ok: true };
    },
    "cs.debug.stats": () => debugStats(),
  };

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!message || message.channel !== "cs-internal" || message.from !== "background") return false;
    if (sender?.id !== chrome.runtime.id) return false;
    const handler = handlers[message.type];
    if (!handler) return false;
    try {
      const result = handler(message.payload ?? {});
      sendResponse(result);
    } catch (error) {
      sendResponse({ ok: false, code: "INTERNAL", message: error?.message || "Content script operation failed." });
    }
    return false;
  });
}
