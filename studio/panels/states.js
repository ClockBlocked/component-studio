import { h, clear, icon, iconButton, actionButton, toast } from "../ui.js";
import { createBezierEditor } from "../../shared/ui/composites.js";
import { serializeTransitionModel, serializeAnimationModel } from "../../shared/css-text.js";
import { parseEasing, easingToCss } from "../css.js";
import { STATES } from "./design.js";

const STATE_LABELS = {
  default: "Default",
  hover: "Hover",
  focus: "Focus",
  "focus-visible": "Focus visible",
  active: "Active",
  disabled: "Disabled",
  checked: "Checked",
  "focus-within": "Focus within",
};

const FILL_OPTIONS = ["none", "forwards", "backwards", "both"];
const DIRECTION_OPTIONS = ["normal", "reverse", "alternate", "alternate-reverse"];
const PLAY_OPTIONS = ["running", "paused"];

export function renderStatesPanel(ws, host) {
  host.className = "cs-inspector-body";
  clear(host);

  const availability = ws.stateAvailability();
  const currentState = ws.editState || "default";
  const stateGrid = h("div", { class: "cs-state-grid", role: "group", "aria-label": "Simulated component states" });
  for (const state of STATES) {
    const info = availability[state] ?? { available: true, reason: "" };
    const pressed = currentState === state;
    const button = h(
      "button",
      {
        type: "button",
        class: `cs-state-button ${pressed ? "is-active" : ""}`,
        "aria-pressed": String(pressed),
        disabled: !info.available,
        title: info.available ? `Simulate :${state} in the isolated preview` : info.reason,
      },
      h("span", { class: "cs-state-dot", "aria-hidden": "true" }),
      h("span", { class: "cs-state-label" }, STATE_LABELS[state] || state),
      h("small", null, state === "default" ? "Observed" : info.available ? "Simulated" : "Unavailable"),
    );
    if (info.available) button.addEventListener("click", () => ws.setEditContext({ state }));
    stateGrid.append(button);
  }

  const stateCard = h(
    "section",
    { class: "cs-panel-card" },
    h(
      "div",
      { class: "cs-card-title-row" },
      h("h3", null, "Interactive states"),
      h("span", { class: "cs-badge cs-badge-accent" }, currentState === "default" ? "Default state" : `:${currentState} simulated`),
    ),
    stateGrid,
    h(
      "p",
      { class: "cs-field-hint", style: { margin: "0" } },
      "Forced previews only rewrite matching :state selectors in the isolated preview to a temporary data-cs-sim marker. No synthetic pointer events, form submissions, destructive actions, or :visited inspection are used. Natural hover and focus still work in the preview; states that need parent/sibling conditions or library JavaScript are not forced and must be tested with real interactions. Export keeps authored :state selectors.",
    ),
  );
  if (currentState !== "default") {
    stateCard.append(
      h(
        "div",
        { class: "cs-inline-actions" },
        actionButton({ label: "Return to default state", iconName: "reset", onClick: () => ws.setEditContext({ state: "default" }) }),
        h("span", { class: "cs-field-hint" }, "Design edits now write rules for the selected state."),
      ),
    );
  }
  host.append(stateCard);

  host.append(renderMotionSection(ws));
}

function renderMotionSection(ws) {
  const draft = ws.motionDraft ?? ws.resetMotionDraft();
  const container = h("section", { class: "cs-panel-card cs-motion-section" });
  container.append(
    h("div", { class: "cs-card-title-row" }, h("h3", null, "Transitions & animation"), h("span", { class: "cs-badge" }, "Isolated to selected element")),
    h(
      "p",
      { class: "cs-field-hint", style: { margin: "0 0 8px" } },
      "Timing lists are read from Studio overrides and the selected element's captured CSS rules. Apply writes the longhands for the current Design context (state and breakpoint). Keyframe names are namespaced on export.",
    ),
  );

  const transitionsHost = h("div", { class: "cs-motion-list" });
  const animationsHost = h("div", { class: "cs-motion-list" });
  const renderRows = () => {
    clear(transitionsHost);
    clear(animationsHost);
    renderTransitionRows(ws, transitionsHost, draft, () => renderRows());
    renderAnimationRows(ws, animationsHost, draft, () => renderRows());
  };
  renderRows();

  const bezierHost = h("div", { class: "cs-bezier-host" });
  const easingInfo = h("p", { class: "cs-field-hint", style: { margin: "0" } });
  let bezierTarget = "transition";
  if (!draft.transitions.length && draft.animations.length) bezierTarget = "animation";
  const bezierSelect = h(
    "select",
    { class: "cs-select", "aria-label": "Easing curve target" },
    h("option", { value: "transition" }, "Transition easing"),
    h("option", { value: "animation" }, "Animation easing"),
  );
  bezierSelect.value = bezierTarget;
  const bezierMount = h("div");
  let bezierEditor = null;
  const mountBezier = () => {
    clear(bezierMount);
    let sourceValue = bezierTarget === "transition" ? draft.transitions[0]?.easing : draft.animations[0]?.easing;
    if (!sourceValue) {
      sourceValue = bezierTarget === "transition" ? "ease" : "linear";
      easingInfo.textContent = `No ${bezierTarget} entry exists yet. The curve writes a ${bezierTarget === "transition" ? "transition-timing-function" : "animation-timing-function"} override directly; add an entry to edit the full list.`;
    } else {
      easingInfo.textContent = `Curve edits write ${bezierTarget === "transition" ? "transition-timing-function" : "animation-timing-function"} for the selected element (one curve repeats across list entries).`;
    }
    const parsed = parseEasing(sourceValue);
    bezierEditor = createBezierEditor({
      points: parsed.points,
      onChange: (points) => {
        const cssValue = easingToCss(points, null);
        if (bezierTarget === "transition") {
          for (const entry of draft.transitions) entry.easing = cssValue;
        } else {
          for (const entry of draft.animations) entry.easing = cssValue;
        }
        ws.applyMotionEasing(bezierTarget, cssValue);
        renderRows();
      },
    });
    bezierMount.append(bezierEditor.element);
  };
  bezierSelect.addEventListener("change", () => {
    bezierTarget = bezierSelect.value;
    mountBezier();
  });
  mountBezier();
  bezierHost.append(h("h4", { class: "cs-subhead" }, "Cubic-bezier curve"), h("div", { class: "cs-inline-actions" }, bezierSelect), bezierMount, easingInfo);

  container.append(transitionsHost, animationsHost, bezierHost, renderPlaybackSection(ws));
  return container;
}

function renderTransitionRows(ws, host, draft, rerender) {
  host.append(h("h4", { class: "cs-subhead" }, "Transition list"));
  if (!draft.transitions.length) {
    host.append(
      h("p", { class: "cs-field-hint" }, "No transition entries were found in overrides or accessible base rules. Add one to animate a property change."),
    );
  }
  draft.transitions.forEach((entry, index) => {
    const row = h(
      "div",
      { class: "cs-motion-row" },
      h("input", {
        type: "text",
        class: "cs-input cs-input-sm",
        "aria-label": `Transition ${index + 1} property`,
        value: entry.property,
        placeholder: "property",
        onChange: (event) => {
          entry.property = event.target.value.trim() || "all";
        },
      }),
      h("input", {
        type: "text",
        class: "cs-input cs-input-sm",
        "aria-label": `Transition ${index + 1} duration`,
        value: entry.duration,
        placeholder: "200ms",
        onChange: (event) => {
          entry.duration = event.target.value.trim() || "0s";
        },
      }),
      h("input", {
        type: "text",
        class: "cs-input cs-input-sm",
        "aria-label": `Transition ${index + 1} easing`,
        value: entry.easing,
        placeholder: "ease",
        onChange: (event) => {
          entry.easing = event.target.value.trim() || "ease";
        },
      }),
      h("input", {
        type: "text",
        class: "cs-input cs-input-sm",
        "aria-label": `Transition ${index + 1} delay`,
        value: entry.delay,
        placeholder: "0ms",
        onChange: (event) => {
          entry.delay = event.target.value.trim() || "0s";
        },
      }),
      h(
        "div",
        { class: "cs-motion-actions" },
        iconButton({
          iconName: "arrowUp",
          label: `Move transition ${index + 1} up`,
          disabled: index === 0,
          onClick: () => {
            [draft.transitions[index - 1], draft.transitions[index]] = [draft.transitions[index], draft.transitions[index - 1]];
            rerender();
          },
        }),
        iconButton({
          iconName: "arrowDown",
          label: `Move transition ${index + 1} down`,
          disabled: index === draft.transitions.length - 1,
          onClick: () => {
            [draft.transitions[index + 1], draft.transitions[index]] = [draft.transitions[index], draft.transitions[index + 1]];
            rerender();
          },
        }),
        iconButton({
          iconName: "trash",
          label: `Remove transition ${index + 1}`,
          onClick: () => {
            draft.transitions.splice(index, 1);
            rerender();
          },
        }),
      ),
    );
    host.append(row);
  });
  host.append(
    h(
      "div",
      { class: "cs-inline-actions" },
      actionButton({
        label: "Add transition",
        iconName: "plus",
        onClick: () => {
          draft.transitions.push({ property: "all", duration: "200ms", easing: "ease", delay: "0ms" });
          rerender();
        },
      }),
      actionButton({ label: "Apply transitions", iconName: "check", variant: "primary", onClick: () => applyTransitions(ws, draft) }),
    ),
  );
}

function renderAnimationRows(ws, host, draft, rerender) {
  host.append(h("h4", { class: "cs-subhead" }, "Animation list"));
  if (!draft.animations.length) {
    host.append(
      h("p", { class: "cs-field-hint" }, "No animation entries were found in overrides or accessible base rules. Add one to edit keyframe playback timing."),
    );
  }
  draft.animations.forEach((entry, index) => {
    const select = (label, value, options, key) => {
      const element = h(
        "select",
        {
          class: "cs-select cs-select-sm",
          "aria-label": `Animation ${index + 1} ${label}`,
          onChange: (event) => {
            entry[key] = event.target.value;
          },
        },
        ...options.map((option) => h("option", { value: option }, option)),
      );
      if (!options.includes(value)) element.append(h("option", { value }, value));
      element.value = value;
      return element;
    };
    const row = h(
      "div",
      { class: "cs-motion-row cs-motion-row-animation" },
      h("input", {
        type: "text",
        class: "cs-input cs-input-sm",
        "aria-label": `Animation ${index + 1} keyframe name`,
        value: entry.name,
        placeholder: "keyframes",
        onChange: (event) => {
          entry.name = event.target.value.trim() || "none";
        },
      }),
      h("input", {
        type: "text",
        class: "cs-input cs-input-sm",
        "aria-label": `Animation ${index + 1} duration`,
        value: entry.duration,
        placeholder: "600ms",
        onChange: (event) => {
          entry.duration = event.target.value.trim() || "0s";
        },
      }),
      h("input", {
        type: "text",
        class: "cs-input cs-input-sm",
        "aria-label": `Animation ${index + 1} delay`,
        value: entry.delay,
        placeholder: "0ms",
        onChange: (event) => {
          entry.delay = event.target.value.trim() || "0s";
        },
      }),
      h("input", {
        type: "text",
        class: "cs-input cs-input-sm",
        "aria-label": `Animation ${index + 1} easing`,
        value: entry.easing,
        placeholder: "ease",
        onChange: (event) => {
          entry.easing = event.target.value.trim() || "ease";
        },
      }),
      h("input", {
        type: "text",
        class: "cs-input cs-input-sm",
        "aria-label": `Animation ${index + 1} iterations`,
        value: entry.iterations,
        placeholder: "1",
        onChange: (event) => {
          entry.iterations = event.target.value.trim() || "1";
        },
      }),
      select("direction", entry.direction || "normal", DIRECTION_OPTIONS, "direction"),
      select("fill mode", entry.fill || "none", FILL_OPTIONS, "fill"),
      select("play state", entry.play || "running", PLAY_OPTIONS, "play"),
      h(
        "div",
        { class: "cs-motion-actions" },
        iconButton({
          iconName: "arrowUp",
          label: `Move animation ${index + 1} up`,
          disabled: index === 0,
          onClick: () => {
            [draft.animations[index - 1], draft.animations[index]] = [draft.animations[index], draft.animations[index - 1]];
            rerender();
          },
        }),
        iconButton({
          iconName: "arrowDown",
          label: `Move animation ${index + 1} down`,
          disabled: index === draft.animations.length - 1,
          onClick: () => {
            [draft.animations[index + 1], draft.animations[index]] = [draft.animations[index], draft.animations[index + 1]];
            rerender();
          },
        }),
        iconButton({
          iconName: "trash",
          label: `Remove animation ${index + 1}`,
          onClick: () => {
            draft.animations.splice(index, 1);
            rerender();
          },
        }),
      ),
    );
    host.append(row);
  });
  host.append(
    h(
      "div",
      { class: "cs-inline-actions" },
      actionButton({
        label: "Add animation",
        iconName: "plus",
        onClick: () => {
          draft.animations.push({
            name: "none",
            duration: "600ms",
            easing: "ease",
            delay: "0ms",
            iterations: "1",
            direction: "normal",
            fill: "none",
            play: "running",
          });
          rerender();
        },
      }),
      actionButton({ label: "Apply animations", iconName: "check", variant: "primary", onClick: () => applyAnimations(ws, draft) }),
    ),
  );
}

function applyTransitions(ws, draft) {
  if (!draft.transitions.length) {
    const result = ws.applyVisualBatch([
      { property: "transition-property", value: "none" },
      { property: "transition-duration", value: "0s" },
    ]);
    toast(result.ok ? "Transitions removed from this context." : result.error, result.ok ? "success" : "error");
    return;
  }
  const model = serializeTransitionModel(draft.transitions);
  const result = ws.applyVisualBatch([
    { property: "transition-property", value: model.transitionProperty },
    { property: "transition-duration", value: model.transitionDuration },
    { property: "transition-timing-function", value: model.transitionTimingFunction },
    { property: "transition-delay", value: model.transitionDelay },
  ]);
  toast(result.ok ? "Transition timing applied." : result.error, result.ok ? "success" : "error");
}

function applyAnimations(ws, draft) {
  if (!draft.animations.length) {
    const result = ws.applyVisualOverride("animation-name", "none");
    toast(result.ok ? "Animation removed from this context." : result.error, result.ok ? "success" : "error");
    return;
  }
  const model = serializeAnimationModel(draft.animations);
  const result = ws.applyVisualBatch([
    { property: "animation-name", value: model.animationName },
    { property: "animation-duration", value: model.animationDuration },
    { property: "animation-timing-function", value: model.animationTimingFunction },
    { property: "animation-delay", value: model.animationDelay },
    { property: "animation-iteration-count", value: model.animationIterationCount },
    { property: "animation-direction", value: model.animationDirection },
    { property: "animation-fill-mode", value: model.animationFillMode },
    { property: "animation-play-state", value: model.animationPlayState },
  ]);
  toast(result.ok ? "Animation settings applied." : result.error, result.ok ? "success" : "error");
}

function renderPlaybackSection(ws) {
  const playback = ws.playbackState ?? { mode: "running", scrubMs: 0, original: false };
  const total = ws.playbackTotalMs();
  const section = h("div", { class: "cs-playback" });
  section.append(
    h("h4", { class: "cs-subhead" }, "Playback & timeline"),
    h(
      "p",
      { class: "cs-field-hint" },
      "Playback overrides apply only to the selected element inside the isolated preview. Transitions animate between values on state changes; timeline scrubbing pauses CSS animations at a time offset. Slow motion multiplies durations by 4.",
    ),
  );
  const controls = h("div", { class: "cs-inline-actions" });
  const setMode = (mode, extra = {}) => {
    ws.setPlayback({ ...playback, mode, ...extra });
  };
  controls.append(
    actionButton({ label: "Play", iconName: "play", pressed: playback.mode === "running" && !playback.original, onClick: () => setMode("running") }),
    actionButton({ label: "Pause", iconName: "stop", pressed: playback.mode === "paused", onClick: () => setMode("paused") }),
    actionButton({
      label: "Restart",
      iconName: "restart",
      onClick: () => {
        ws.setPlayback({ ...playback, mode: "running" });
        ws.restartPreview();
      },
    }),
    actionButton({ label: "Slow ×0.25", iconName: "monitor", pressed: playback.mode === "slow", onClick: () => setMode("slow") }),
  );
  const originalToggle = h("input", { type: "checkbox", checked: Boolean(playback.original) });
  originalToggle.addEventListener("change", () => {
    ws.setPlayback({ ...playback, original: originalToggle.checked });
  });
  section.append(controls, h("label", { class: "cs-chip cs-check-chip" }, originalToggle, h("span", null, "Play original baseline (without overrides)")));

  const range = h("input", {
    type: "range",
    class: "cs-timeline-range",
    min: "0",
    max: String(Math.max(1000, total)),
    step: "10",
    value: String(Math.min(playback.scrubMs || 0, Math.max(1000, total))),
    "aria-label": "Animation timeline scrub",
    disabled: total <= 0,
  });
  const timeLabel = h("output", { class: "cs-timeline-time" }, `${Math.round(playback.scrubMs || 0)} ms / ${Math.round(total)} ms`);
  range.addEventListener("input", () => {
    const value = Number(range.value);
    timeLabel.textContent = `${Math.round(value)} ms / ${Math.round(total)} ms`;
    ws.setPlayback({ ...playback, mode: "scrub", scrubMs: value, original: originalToggle.checked }, { immediate: true });
  });
  if (total <= 0) {
    section.append(
      h(
        "p",
        { class: "cs-field-hint" },
        "No animation or transition duration is available for the selected element. Add an animation entry or transition timing to enable the timeline.",
      ),
    );
  } else {
    section.append(
      h("label", { class: "cs-field-label", for: "ws-timeline" }, "Timeline scrub (paused animation position)"),
      h("div", { class: "cs-timeline-row" }, range, timeLabel),
    );
    range.id = "ws-timeline";
  }
  return section;
}

export { STATE_LABELS };
