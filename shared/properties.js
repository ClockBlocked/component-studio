import { parseColor } from "./color.js";

export const CSS_KEYWORDS = ["initial", "inherit", "unset", "revert", "revert-layer"];
export const GLOBAL_KEYWORDS = ["initial", "inherit", "unset", "revert"];
export const LENGTH_UNITS = ["px", "rem", "em", "%", "vw", "vh", "vmin", "vmax", "ch", "ex", "cm", "mm", "in", "pt", "pc"];
export const TIME_UNITS = ["ms", "s"];

const UNSAFE_VALUE = /(url\s*\(|@import|expression\s*\(|javascript:|<\/?|;|\{|\}|[\\]|\b(?:behavior|-moz-binding)\b)/i;
const SAFE_CUSTOM_PROPERTY = /^--[a-zA-Z0-9_-]+$/;
const NUMBER_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i;

const length = (extra = {}) => ({
  type: "length",
  units: LENGTH_UNITS,
  placeholder: "e.g. 16px, 2rem, auto",
  ...extra,
});
const number = (extra = {}) => ({ type: "number", placeholder: "Number", ...extra });
const text = (extra = {}) => ({ type: "text", placeholder: "CSS value", ...extra });
const select = (options, extra = {}) => ({ type: "select", options, ...extra });
const color = (extra = {}) => ({ type: "color", placeholder: "e.g. #7c5cff", ...extra });
const box = (group, extra = {}) => ({ group: "spacing", subgroup: "box", ...extra });

/** Canonical visual property definitions shared by the extension and workspace. */
export const PROPERTY_DEFS = [
  // Layout and sizing
  {
    key: "display",
    css: "display",
    label: "Display",
    group: "layout",
    type: "select",
    options: ["block", "inline", "inline-block", "flex", "inline-flex", "grid", "inline-grid", "contents", "flow-root", "none"],
    default: "block",
  },
  { key: "boxSizing", css: "box-sizing", label: "Box sizing", group: "layout", type: "select", options: ["content-box", "border-box"], default: "content-box" },
  { key: "width", css: "width", label: "Width", group: "layout", ...length(), keywords: ["auto", "min-content", "max-content", "fit-content"] },
  { key: "height", css: "height", label: "Height", group: "layout", ...length(), keywords: ["auto", "min-content", "max-content", "fit-content"] },
  {
    key: "minWidth",
    css: "min-width",
    label: "Min width",
    group: "layout",
    ...length(),
    keywords: ["auto", "none", "min-content", "max-content", "fit-content"],
  },
  {
    key: "minHeight",
    css: "min-height",
    label: "Min height",
    group: "layout",
    ...length(),
    keywords: ["auto", "none", "min-content", "max-content", "fit-content"],
  },
  { key: "maxWidth", css: "max-width", label: "Max width", group: "layout", ...length(), keywords: ["none", "min-content", "max-content", "fit-content"] },
  { key: "maxHeight", css: "max-height", label: "Max height", group: "layout", ...length(), keywords: ["none", "min-content", "max-content", "fit-content"] },
  { key: "aspectRatio", css: "aspect-ratio", label: "Aspect ratio", group: "layout", ...text({ placeholder: "e.g. 16 / 9 or auto" }), keywords: ["auto"] },
  { key: "overflowX", css: "overflow-x", label: "Overflow X", group: "layout", ...select(["visible", "hidden", "clip", "scroll", "auto"]) },
  { key: "overflowY", css: "overflow-y", label: "Overflow Y", group: "layout", ...select(["visible", "hidden", "clip", "scroll", "auto"]) },
  { key: "visibility", css: "visibility", label: "Visibility", group: "layout", ...select(["visible", "hidden", "collapse"]) },
  { key: "objectFit", css: "object-fit", label: "Object fit", group: "layout", ...select(["fill", "contain", "cover", "none", "scale-down"]) },
  { key: "objectPosition", css: "object-position", label: "Object position", group: "layout", ...text({ placeholder: "e.g. center top" }) },

  // Spacing
  {
    key: "marginTop",
    css: "margin-top",
    label: "Top",
    group: "spacing",
    subgroup: "box",
    ...box("spacing", { boxSide: "margin-top" }),
    ...length(),
    allowNegative: true,
    keywords: ["auto"],
  },
  {
    key: "marginRight",
    css: "margin-right",
    label: "Right",
    group: "spacing",
    subgroup: "box",
    ...box("spacing", { boxSide: "margin-right" }),
    ...length(),
    allowNegative: true,
    keywords: ["auto"],
  },
  {
    key: "marginBottom",
    css: "margin-bottom",
    label: "Bottom",
    group: "spacing",
    subgroup: "box",
    ...box("spacing", { boxSide: "margin-bottom" }),
    ...length(),
    allowNegative: true,
    keywords: ["auto"],
  },
  {
    key: "marginLeft",
    css: "margin-left",
    label: "Left",
    group: "spacing",
    subgroup: "box",
    ...box("spacing", { boxSide: "margin-left" }),
    ...length(),
    allowNegative: true,
    keywords: ["auto"],
  },
  { key: "paddingTop", css: "padding-top", label: "Top", group: "spacing", subgroup: "box", boxSide: "padding-top", ...length(), keywords: ["auto"] },
  { key: "paddingRight", css: "padding-right", label: "Right", group: "spacing", subgroup: "box", boxSide: "padding-right", ...length(), keywords: ["auto"] },
  {
    key: "paddingBottom",
    css: "padding-bottom",
    label: "Bottom",
    group: "spacing",
    subgroup: "box",
    boxSide: "padding-bottom",
    ...length(),
    keywords: ["auto"],
  },
  { key: "paddingLeft", css: "padding-left", label: "Left", group: "spacing", subgroup: "box", boxSide: "padding-left", ...length(), keywords: ["auto"] },
  { key: "gap", css: "gap", label: "Gap", group: "spacing", ...length(), keywords: ["normal"], placeholder: "e.g. 12px or 12px 16px" },
  { key: "rowGap", css: "row-gap", label: "Row gap", group: "spacing", ...length(), keywords: ["normal"] },
  { key: "columnGap", css: "column-gap", label: "Column gap", group: "spacing", ...length(), keywords: ["normal"] },
  {
    key: "marginInlineStart",
    css: "margin-inline-start",
    label: "Margin inline start",
    group: "spacing",
    subgroup: "logical",
    ...length(),
    allowNegative: true,
    keywords: ["auto"],
  },
  {
    key: "marginInlineEnd",
    css: "margin-inline-end",
    label: "Margin inline end",
    group: "spacing",
    subgroup: "logical",
    ...length(),
    allowNegative: true,
    keywords: ["auto"],
  },
  {
    key: "marginBlockStart",
    css: "margin-block-start",
    label: "Margin block start",
    group: "spacing",
    subgroup: "logical",
    ...length(),
    allowNegative: true,
    keywords: ["auto"],
  },
  {
    key: "marginBlockEnd",
    css: "margin-block-end",
    label: "Margin block end",
    group: "spacing",
    subgroup: "logical",
    ...length(),
    allowNegative: true,
    keywords: ["auto"],
  },
  { key: "paddingInlineStart", css: "padding-inline-start", label: "Padding inline start", group: "spacing", subgroup: "logical", ...length() },
  { key: "paddingInlineEnd", css: "padding-inline-end", label: "Padding inline end", group: "spacing", subgroup: "logical", ...length() },
  { key: "paddingBlockStart", css: "padding-block-start", label: "Padding block start", group: "spacing", subgroup: "logical", ...length() },
  { key: "paddingBlockEnd", css: "padding-block-end", label: "Padding block end", group: "spacing", subgroup: "logical", ...length() },

  // Positioning
  { key: "position", css: "position", label: "Position", group: "position", ...select(["static", "relative", "absolute", "fixed", "sticky"]) },
  { key: "top", css: "top", label: "Top", group: "position", ...length(), allowNegative: true, keywords: ["auto"] },
  { key: "right", css: "right", label: "Right", group: "position", ...length(), allowNegative: true, keywords: ["auto"] },
  { key: "bottom", css: "bottom", label: "Bottom", group: "position", ...length(), allowNegative: true, keywords: ["auto"] },
  { key: "left", css: "left", label: "Left", group: "position", ...length(), allowNegative: true, keywords: ["auto"] },
  { key: "insetInlineStart", css: "inset-inline-start", label: "Inset inline start", group: "position", ...length(), allowNegative: true, keywords: ["auto"] },
  { key: "insetInlineEnd", css: "inset-inline-end", label: "Inset inline end", group: "position", ...length(), allowNegative: true, keywords: ["auto"] },
  {
    key: "zIndex",
    css: "z-index",
    label: "Z-index",
    group: "position",
    type: "number",
    allowNegative: true,
    keywords: ["auto"],
    placeholder: "auto or integer",
  },

  // Flexbox
  {
    key: "flexDirection",
    css: "flex-direction",
    label: "Direction",
    group: "flex",
    role: "container",
    ...select(["row", "row-reverse", "column", "column-reverse"]),
    control: "direction",
  },
  { key: "flexWrap", css: "flex-wrap", label: "Wrap", group: "flex", role: "container", ...select(["nowrap", "wrap", "wrap-reverse"]) },
  {
    key: "justifyContent",
    css: "justify-content",
    label: "Justify content",
    group: "flex",
    role: "container",
    ...select(["flex-start", "flex-end", "center", "space-between", "space-around", "space-evenly", "start", "end", "normal"]),
  },
  {
    key: "alignItems",
    css: "align-items",
    label: "Align items",
    group: "flex",
    role: "container",
    ...select(["stretch", "flex-start", "flex-end", "center", "baseline", "start", "end", "normal"]),
  },
  {
    key: "alignContent",
    css: "align-content",
    label: "Align content",
    group: "flex",
    role: "container",
    ...select(["stretch", "flex-start", "flex-end", "center", "space-between", "space-around", "space-evenly", "start", "end", "normal"]),
  },
  { key: "order", css: "order", label: "Order", group: "flex", role: "item", ...number(), allowNegative: true },
  { key: "flexGrow", css: "flex-grow", label: "Grow", group: "flex", role: "item", ...number(), slider: { min: 0, max: 5, step: 0.1 } },
  { key: "flexShrink", css: "flex-shrink", label: "Shrink", group: "flex", role: "item", ...number(), slider: { min: 0, max: 5, step: 0.1 } },
  {
    key: "flexBasis",
    css: "flex-basis",
    label: "Basis",
    group: "flex",
    role: "item",
    ...length(),
    keywords: ["auto", "content", "min-content", "max-content", "fit-content"],
    allowNegative: true,
  },
  {
    key: "alignSelf",
    css: "align-self",
    label: "Align self",
    group: "flex",
    role: "item",
    ...select(["auto", "stretch", "flex-start", "flex-end", "center", "baseline", "start", "end"]),
  },

  // Grid
  {
    key: "gridTemplateColumns",
    css: "grid-template-columns",
    label: "Columns",
    group: "grid",
    role: "container",
    control: "tracks",
    axis: "columns",
    ...text({ placeholder: "e.g. repeat(3, 1fr) or 120px 1fr" }),
    keywords: ["none", "subgrid"],
  },
  {
    key: "gridTemplateRows",
    css: "grid-template-rows",
    label: "Rows",
    group: "grid",
    role: "container",
    control: "tracks",
    axis: "rows",
    ...text({ placeholder: "e.g. auto 1fr auto" }),
    keywords: ["none", "subgrid"],
  },
  {
    key: "gridAutoFlow",
    css: "grid-auto-flow",
    label: "Auto flow",
    group: "grid",
    role: "container",
    ...select(["row", "column", "row dense", "column dense"]),
  },
  { key: "gridAutoRows", css: "grid-auto-rows", label: "Auto rows", group: "grid", role: "container", ...text({ placeholder: "e.g. minmax(120px, auto)" }) },
  {
    key: "gridAutoColumns",
    css: "grid-auto-columns",
    label: "Auto columns",
    group: "grid",
    role: "container",
    ...text({ placeholder: "e.g. minmax(120px, 1fr)" }),
  },
  {
    key: "justifyItems",
    css: "justify-items",
    label: "Justify items",
    group: "grid",
    role: "container",
    ...select(["stretch", "start", "end", "center", "normal"]),
  },
  {
    key: "gridColumnStart",
    css: "grid-column-start",
    label: "Column start",
    group: "grid",
    role: "item",
    ...text({ placeholder: "auto, 1, span 2, or line name" }),
    keywords: ["auto"],
  },
  {
    key: "gridColumnEnd",
    css: "grid-column-end",
    label: "Column end",
    group: "grid",
    role: "item",
    ...text({ placeholder: "auto, 3, or span 2" }),
    keywords: ["auto"],
  },
  {
    key: "gridRowStart",
    css: "grid-row-start",
    label: "Row start",
    group: "grid",
    role: "item",
    ...text({ placeholder: "auto, 1, span 2, or line name" }),
    keywords: ["auto"],
  },
  { key: "gridRowEnd", css: "grid-row-end", label: "Row end", group: "grid", role: "item", ...text({ placeholder: "auto, 2, or span 2" }), keywords: ["auto"] },
  { key: "justifySelf", css: "justify-self", label: "Justify self", group: "grid", role: "item", ...select(["auto", "stretch", "start", "end", "center"]) },

  // Typography
  {
    key: "fontFamily",
    css: "font-family",
    label: "Font family",
    group: "typography",
    control: "fontFamily",
    ...text({ placeholder: "Inter, system-ui, sans-serif" }),
  },
  {
    key: "fontWeight",
    css: "font-weight",
    label: "Weight",
    group: "typography",
    ...select(["100", "200", "300", "400", "500", "600", "700", "800", "900", "normal", "bold"]),
    control: "weight",
  },
  { key: "fontStyle", css: "font-style", label: "Style", group: "typography", ...select(["normal", "italic", "oblique"]) },
  { key: "fontSize", css: "font-size", label: "Size", group: "typography", ...length(), slider: { min: 8, max: 96, step: 1, unit: "px" } },
  {
    key: "lineHeight",
    css: "line-height",
    label: "Line height",
    group: "typography",
    ...text({ placeholder: "e.g. 1.5 or 24px" }),
    keywords: ["normal"],
    units: ["", "px", "rem", "em", "%"],
  },
  { key: "letterSpacing", css: "letter-spacing", label: "Letter spacing", group: "typography", ...length(), allowNegative: true, keywords: ["normal"] },
  { key: "wordSpacing", css: "word-spacing", label: "Word spacing", group: "typography", ...length(), allowNegative: true, keywords: ["normal"] },
  { key: "textAlign", css: "text-align", label: "Align", group: "typography", ...select(["start", "end", "left", "right", "center", "justify"]) },
  {
    key: "textDecorationLine",
    css: "text-decoration-line",
    label: "Decoration",
    group: "typography",
    ...select(["none", "underline", "overline", "line-through", "underline line-through"]),
  },
  {
    key: "textDecorationStyle",
    css: "text-decoration-style",
    label: "Decoration style",
    group: "typography",
    ...select(["solid", "double", "dotted", "dashed", "wavy"]),
  },
  { key: "textDecorationColor", css: "text-decoration-color", label: "Decoration color", group: "typography", ...color() },
  { key: "textTransform", css: "text-transform", label: "Transform", group: "typography", ...select(["none", "capitalize", "uppercase", "lowercase"]) },
  {
    key: "whiteSpace",
    css: "white-space",
    label: "White space",
    group: "typography",
    ...select(["normal", "nowrap", "pre", "pre-wrap", "pre-line", "break-spaces"]),
  },
  { key: "overflowWrap", css: "overflow-wrap", label: "Overflow wrap", group: "typography", ...select(["normal", "break-word", "anywhere"]) },
  { key: "wordBreak", css: "word-break", label: "Word break", group: "typography", ...select(["normal", "break-all", "keep-all", "break-word"]) },
  { key: "textOverflow", css: "text-overflow", label: "Overflow", group: "typography", ...select(["clip", "ellipsis"]) },
  { key: "textIndent", css: "text-indent", label: "Indent", group: "typography", ...length(), allowNegative: true },

  // Appearance
  { key: "color", css: "color", label: "Text color", group: "appearance", ...color() },
  { key: "backgroundColor", css: "background-color", label: "Background", group: "appearance", control: "background", ...color() },
  {
    key: "backgroundImage",
    css: "background-image",
    label: "Background layers",
    group: "appearance",
    control: "gradient",
    ...text({ placeholder: "none, url(), or linear-gradient()" }),
    keywords: ["none"],
  },
  {
    key: "backgroundSize",
    css: "background-size",
    label: "Background size",
    group: "appearance",
    ...text({ placeholder: "e.g. cover or 100% auto" }),
    keywords: ["auto", "cover", "contain"],
  },
  {
    key: "backgroundPosition",
    css: "background-position",
    label: "Background position",
    group: "appearance",
    ...text({ placeholder: "e.g. center" }),
    keywords: ["center", "top", "bottom", "left", "right"],
  },
  {
    key: "backgroundRepeat",
    css: "background-repeat",
    label: "Background repeat",
    group: "appearance",
    ...select(["no-repeat", "repeat", "repeat-x", "repeat-y", "space", "round"]),
  },
  {
    key: "backgroundBlendMode",
    css: "background-blend-mode",
    label: "Background blend",
    group: "appearance",
    ...select([
      "normal",
      "multiply",
      "screen",
      "overlay",
      "darken",
      "lighten",
      "color-dodge",
      "color-burn",
      "hard-light",
      "soft-light",
      "difference",
      "exclusion",
      "hue",
      "saturation",
      "color",
      "luminosity",
    ]),
  },
  { key: "opacity", css: "opacity", label: "Opacity", group: "appearance", ...number({ slider: { min: 0, max: 1, step: 0.01 } }), default: "1" },
  ...["Top", "Right", "Bottom", "Left"].flatMap((side) => [
    {
      key: `border${side}Width`,
      css: `border-${side.toLowerCase()}-width`,
      label: `Border ${side.toLowerCase()} width`,
      group: "appearance",
      subgroup: "borders",
      ...box("appearance"),
      ...length({ slider: { min: 0, max: 24, step: 1, unit: "px" } }),
      keywords: ["thin", "medium", "thick"],
    },
    {
      key: `border${side}Style`,
      css: `border-${side.toLowerCase()}-style`,
      label: `Border ${side.toLowerCase()} style`,
      group: "appearance",
      subgroup: "borders",
      boxSide: `border-${side.toLowerCase()}-style`,
      ...select(["none", "hidden", "solid", "dashed", "dotted", "double", "groove", "ridge", "inset", "outset"]),
    },
    {
      key: `border${side}Color`,
      css: `border-${side.toLowerCase()}-color`,
      label: `Border ${side.toLowerCase()} color`,
      group: "appearance",
      subgroup: "borders",
      boxSide: `border-${side.toLowerCase()}-color`,
      ...color(),
    },
  ]),
  {
    key: "borderRadius",
    css: "border-radius",
    label: "Corner radius",
    group: "appearance",
    subgroup: "radius",
    control: "radius",
    ...length(),
    slider: { min: 0, max: 64, step: 1, unit: "px" },
    allowNegative: false,
    keywords: ["0"],
  },
  ...["TopLeft", "TopRight", "BottomRight", "BottomLeft"].map((corner) => ({
    key: `border${corner}Radius`,
    css: `border${corner.replace(/([A-Z])/g, "-$1").toLowerCase()}-radius`,
    label: `${corner.replace(/([A-Z])/g, " $1")} radius`,
    group: "appearance",
    subgroup: "radius",
    control: "radius",
    ...length(),
    slider: { min: 0, max: 64, step: 1, unit: "px" },
    allowNegative: false,
  })),
  {
    key: "outlineWidth",
    css: "outline-width",
    label: "Outline width",
    group: "appearance",
    subgroup: "outline",
    ...length(),
    keywords: ["thin", "medium", "thick"],
  },
  {
    key: "outlineStyle",
    css: "outline-style",
    label: "Outline style",
    group: "appearance",
    subgroup: "outline",
    ...select(["none", "auto", "solid", "dashed", "dotted", "double"]),
  },
  { key: "outlineColor", css: "outline-color", label: "Outline color", group: "appearance", subgroup: "outline", ...color() },
  { key: "outlineOffset", css: "outline-offset", label: "Outline offset", group: "appearance", subgroup: "outline", ...length(), allowNegative: true },
  {
    key: "boxShadow",
    css: "box-shadow",
    label: "Box shadow",
    group: "appearance",
    subgroup: "effects",
    control: "shadow",
    ...text({ placeholder: "none or 0 8px 24px rgb(0 0 0 / 0.2)" }),
    keywords: ["none"],
  },
  {
    key: "textShadow",
    css: "text-shadow",
    label: "Text shadow",
    group: "appearance",
    subgroup: "effects",
    control: "shadow",
    ...text({ placeholder: "none or 0 1px 2px black" }),
    keywords: ["none"],
  },
  {
    key: "filter",
    css: "filter",
    label: "Filter",
    group: "appearance",
    subgroup: "effects",
    ...text({ placeholder: "e.g. blur(2px) saturate(1.2)" }),
    keywords: ["none"],
  },
  {
    key: "backdropFilter",
    css: "backdrop-filter",
    label: "Backdrop filter",
    group: "appearance",
    subgroup: "effects",
    ...text({ placeholder: "e.g. blur(12px)" }),
    keywords: ["none"],
  },
  {
    key: "mixBlendMode",
    css: "mix-blend-mode",
    label: "Blend mode",
    group: "appearance",
    subgroup: "effects",
    ...select(["normal", "multiply", "screen", "overlay", "darken", "lighten", "difference", "exclusion", "hue", "saturation", "color", "luminosity"]),
  },

  // Transforms
  {
    key: "transform",
    css: "transform",
    label: "Transform chain",
    group: "transforms",
    control: "transform",
    ...text({ placeholder: "none or translate(0px, 0px) rotate(0deg)" }),
    keywords: ["none"],
  },
  {
    key: "transformOrigin",
    css: "transform-origin",
    label: "Transform origin",
    group: "transforms",
    ...text({ placeholder: "e.g. center or 50% 50%" }),
    keywords: ["center", "top", "bottom", "left", "right"],
  },
  { key: "translate", css: "translate", label: "Translate", group: "transforms", ...text({ placeholder: "e.g. 8px 10px" }), keywords: ["none"] },
  { key: "rotate", css: "rotate", label: "Rotate", group: "transforms", ...text({ placeholder: "e.g. 12deg or x 45deg" }), keywords: ["none"] },
  { key: "scale", css: "scale", label: "Scale", group: "transforms", ...text({ placeholder: "e.g. 1.1 or 1.1 0.9" }), keywords: ["none"] },

  // Motion
  {
    key: "transitionProperty",
    css: "transition-property",
    label: "Transition properties",
    group: "motion",
    control: "list",
    ...text({ placeholder: "e.g. background-color, transform or all" }),
    keywords: ["none", "all"],
  },
  {
    key: "transitionDuration",
    css: "transition-duration",
    label: "Transition duration",
    group: "motion",
    control: "timeList",
    ...text({ placeholder: "e.g. 200ms" }),
  },
  {
    key: "transitionTimingFunction",
    css: "transition-timing-function",
    label: "Transition easing",
    group: "motion",
    control: "easingList",
    ...text({ placeholder: "e.g. ease or cubic-bezier(.2, .8, .2, 1)" }),
    keywords: ["ease", "linear", "ease-in", "ease-out", "ease-in-out", "step-start", "step-end"],
  },
  { key: "transitionDelay", css: "transition-delay", label: "Transition delay", group: "motion", control: "timeList", ...text({ placeholder: "e.g. 0ms" }) },
  { key: "animationName", css: "animation-name", label: "Keyframe name", group: "motion", ...text({ placeholder: "e.g. pulse" }), keywords: ["none"] },
  {
    key: "animationDuration",
    css: "animation-duration",
    label: "Animation duration",
    group: "motion",
    control: "timeList",
    ...text({ placeholder: "e.g. 600ms" }),
  },
  {
    key: "animationTimingFunction",
    css: "animation-timing-function",
    label: "Animation easing",
    group: "motion",
    control: "easingList",
    ...text({ placeholder: "e.g. ease-out" }),
    keywords: ["ease", "linear", "ease-in", "ease-out", "ease-in-out", "step-start", "step-end"],
  },
  { key: "animationDelay", css: "animation-delay", label: "Animation delay", group: "motion", control: "timeList", ...text({ placeholder: "e.g. 0ms" }) },
  {
    key: "animationIterationCount",
    css: "animation-iteration-count",
    label: "Iterations",
    group: "motion",
    ...text({ placeholder: "1, 3, or infinite" }),
    keywords: ["infinite"],
  },
  {
    key: "animationDirection",
    css: "animation-direction",
    label: "Direction",
    group: "motion",
    ...select(["normal", "reverse", "alternate", "alternate-reverse"]),
  },
  { key: "animationFillMode", css: "animation-fill-mode", label: "Fill mode", group: "motion", ...select(["none", "forwards", "backwards", "both"]) },
  { key: "animationPlayState", css: "animation-play-state", label: "Play state", group: "motion", ...select(["running", "paused"]) },
];

export const PROPERTY_BY_KEY = Object.fromEntries(PROPERTY_DEFS.map((definition) => [definition.key, definition]));
export const PROPERTY_BY_CSS = Object.fromEntries(PROPERTY_DEFS.map((definition) => [definition.css, definition]));

export const GROUPS = [
  { id: "layout", label: "Layout and sizing" },
  { id: "spacing", label: "Spacing" },
  { id: "position", label: "Positioning" },
  { id: "flex", label: "Flexbox" },
  { id: "grid", label: "Grid" },
  { id: "typography", label: "Typography" },
  { id: "appearance", label: "Appearance" },
  { id: "transforms", label: "Transforms" },
  { id: "motion", label: "Transitions and animation" },
];

/** Shorthand → longhand candidates used when reading declared values from CSSOM. */
export const SHORTHAND_CHILDREN = {
  margin: ["marginTop", "marginRight", "marginBottom", "marginLeft", "marginInlineStart", "marginInlineEnd", "marginBlockStart", "marginBlockEnd"],
  "margin-inline": ["marginInlineStart", "marginInlineEnd"],
  "margin-block": ["marginBlockStart", "marginBlockEnd"],
  padding: ["paddingTop", "paddingRight", "paddingBottom", "paddingLeft", "paddingInlineStart", "paddingInlineEnd", "paddingBlockStart", "paddingBlockEnd"],
  "padding-inline": ["paddingInlineStart", "paddingInlineEnd"],
  "padding-block": ["paddingBlockStart", "paddingBlockEnd"],
  gap: ["rowGap", "columnGap"],
  inset: ["top", "right", "bottom", "left", "insetInlineStart", "insetInlineEnd"],
  "inset-inline": ["insetInlineStart", "insetInlineEnd"],
  overflow: ["overflowX", "overflowY"],
  "border-radius": ["borderTopLeftRadius", "borderTopRightRadius", "borderBottomRightRadius", "borderBottomLeftRadius"],
  "border-width": ["borderTopWidth", "borderRightWidth", "borderBottomWidth", "borderLeftWidth"],
  "border-style": ["borderTopStyle", "borderRightStyle", "borderBottomStyle", "borderLeftStyle"],
  "border-color": ["borderTopColor", "borderRightColor", "borderBottomColor", "borderLeftColor"],
  border: [
    "borderTopWidth",
    "borderRightWidth",
    "borderBottomWidth",
    "borderLeftWidth",
    "borderTopStyle",
    "borderRightStyle",
    "borderBottomStyle",
    "borderLeftStyle",
    "borderTopColor",
    "borderRightColor",
    "borderBottomColor",
    "borderLeftColor",
  ],
  "border-top": ["borderTopWidth", "borderTopStyle", "borderTopColor"],
  "border-right": ["borderRightWidth", "borderRightStyle", "borderRightColor"],
  "border-bottom": ["borderBottomWidth", "borderBottomStyle", "borderBottomColor"],
  "border-left": ["borderLeftWidth", "borderLeftStyle", "borderLeftColor"],
  background: ["backgroundColor", "backgroundImage", "backgroundSize", "backgroundPosition", "backgroundRepeat", "backgroundBlendMode"],
  font: ["fontFamily", "fontWeight", "fontStyle", "fontSize", "lineHeight"],
  flex: ["flexGrow", "flexShrink", "flexBasis"],
  "flex-flow": ["flexDirection", "flexWrap"],
  placeItems: ["alignItems", "justifyItems"],
  "place-items": ["alignItems", "justifyItems"],
  transition: ["transitionProperty", "transitionDuration", "transitionTimingFunction", "transitionDelay"],
  animation: [
    "animationName",
    "animationDuration",
    "animationTimingFunction",
    "animationDelay",
    "animationIterationCount",
    "animationDirection",
    "animationFillMode",
    "animationPlayState",
  ],
  outline: ["outlineWidth", "outlineStyle", "outlineColor"],
};

export function isCustomProperty(property) {
  return typeof property === "string" && property.startsWith("--");
}

export function isUnsafeCssValue(value) {
  return typeof value !== "string" || value.length === 0 || value.length > 240 || UNSAFE_VALUE.test(value);
}

export function isSafeCustomProperty(name, value) {
  return SAFE_CUSTOM_PROPERTY.test(name) && !isUnsafeCssValue(value);
}

export function hasNativeSupports() {
  return typeof CSS !== "undefined" && typeof CSS.supports === "function";
}

/** Validate a value for a defined property or a custom property. */
export function validateValue(definitionOrCss, rawValue, options = {}) {
  const raw = String(rawValue ?? "").trim();
  const definition =
    typeof definitionOrCss === "string"
      ? isCustomProperty(definitionOrCss)
        ? { key: definitionOrCss, css: definitionOrCss, type: "custom" }
        : PROPERTY_BY_CSS[definitionOrCss]
      : definitionOrCss;
  const css = definition?.css ?? String(definitionOrCss);

  if (!raw) return { ok: false, error: "Enter a CSS value." };
  if (raw.length > 240) return { ok: false, error: "The value is longer than 240 characters." };
  if (UNSAFE_VALUE.test(raw)) {
    return { ok: false, error: "Resource URLs, imports, expressions, and markup are not allowed in live style values." };
  }
  if (raw.includes("!important")) {
    return { ok: false, error: "Set priority in the priority control. Do not type !important in the value." };
  }
  if (isCustomProperty(css) && !isSafeCustomProperty(css, raw)) {
    return { ok: false, error: "Custom properties must start with -- and contain only letters, digits, dashes, or underscores." };
  }
  if (options.allowArbitraryProperty) {
    if (!/^-{0,2}[a-zA-Z][a-zA-Z0-9-]*$/.test(css)) return { ok: false, error: "Enter a valid CSS property name." };
    if (!hasNativeSupports() || !CSS.supports(css, raw)) return { ok: false, error: `CSS does not accept ${css}: ${raw}.` };
    return { ok: true, value: raw, definition: definition ?? { key: css, css, type: "custom" } };
  }
  if (!definition) return { ok: false, error: "This property is not part of the visual editor." };

  if (hasNativeSupports() && definition.type !== "custom") {
    const accepted = CSS.supports(css, raw);
    if (!accepted) return { ok: false, error: `The browser does not accept “${raw}” for ${css}.` };
  }
  const check = validateByType(definition, raw);
  if (!check.ok) return check;

  if (options.priority && !["normal", "important"].includes(options.priority)) {
    return { ok: false, error: "Priority must be normal or important." };
  }
  return { ok: true, value: raw, definition };
}

function validateByType(definition, raw) {
  const type = definition.type;
  if (type === "custom" || type === "text" || type === "transform" || type === "shadow" || type === "gradient" || type === "select") return { ok: true };
  if (type === "color") {
    if (GLOBAL_KEYWORDS.includes(raw) || ["transparent", "currentcolor", "canvas", "canvastext"].includes(raw.toLowerCase())) return { ok: true };
    if (!parseColor(raw)) return { ok: false, error: "Use a HEX, RGB, HSL, OKLCH, or named CSS color." };
    return { ok: true };
  }
  if (type === "length") {
    const allowed = [...(definition.keywords ?? []), ...GLOBAL_KEYWORDS];
    if (allowed.includes(raw) || /^(?:calc|clamp|min|max|var|env)\(/i.test(raw)) return { ok: true };
    const match = raw.match(/^([+-]?(?:\d+\.?\d*|\.\d+))([a-zA-Z%]*)$/);
    if (!match) return { ok: false, error: "Enter a number with a CSS unit, a keyword, or a CSS function." };
    const [, num, unit] = match;
    const units = definition.units ?? LENGTH_UNITS;
    const validUnits = unit === "" ? ["0"] : units.filter((entry) => entry !== "");
    if (!validUnits.includes(unit)) return { ok: false, error: `Unit “${unit || "none"}” is not valid for this field.` };
    if (unit === "" && Number(num) !== 0) return { ok: false, error: "A non-zero length needs a unit." };
    if (!definition.allowNegative && unit !== "%" && Number(num) < 0) return { ok: false, error: "Negative values are not valid for this property." };
    return { ok: true };
  }
  if (type === "number") {
    const allowed = [...(definition.keywords ?? []), ...GLOBAL_KEYWORDS];
    if (allowed.includes(raw) || /^(?:calc|clamp|min|max|var)\(/i.test(raw)) return { ok: true };
    if (!NUMBER_RE.test(raw)) return { ok: false, error: "Enter a number, a keyword such as auto, or a CSS function." };
    if (!definition.allowNegative && Number(raw) < 0) return { ok: false, error: "Negative values are not valid for this property." };
    return { ok: true };
  }
  return { ok: true };
}

/** Convert simple lengths only when a reliable reference is available. */
export function convertLength(raw, toUnit, refs = {}) {
  const match = String(raw)
    .trim()
    .match(/^([+-]?(?:\d+\.?\d*|\.\d+))([a-zA-Z%]*)$/);
  if (!match) return { ok: false, error: "Only a single number with a unit can be converted." };
  const value = Number(match[1]);
  const fromUnit = match[2] || "px";
  const rootFontSize = refs.rootFontSize || 16;
  const parentFontSize = refs.parentFontSize || rootFontSize;
  let pixels;
  let lossy = false;
  const pxPer = { px: 1, rem: rootFontSize, em: parentFontSize, in: 96, cm: 96 / 2.54, mm: 96 / 25.4, pt: 96 / 72, pc: 16 };
  if (fromUnit === "%") {
    if (!Number.isFinite(refs.referenceSize)) {
      return { ok: false, error: "A percentage needs the containing block size. Set a reference size before converting." };
    }
    pixels = (value / 100) * refs.referenceSize;
    lossy = true;
  } else if (fromUnit in pxPer) {
    pixels = value * pxPer[fromUnit];
  } else {
    return { ok: false, error: `Studio cannot convert ${fromUnit} without measuring in the page.` };
  }
  let result;
  if (toUnit === "px") result = pixels;
  else if (toUnit in pxPer) {
    result = pixels / pxPer[toUnit];
    lossy = lossy || toUnit === "rem" || toUnit === "em";
  } else if (toUnit === "%") {
    if (!Number.isFinite(refs.referenceSize)) return { ok: false, error: "A percentage needs the containing block size." };
    result = (pixels / refs.referenceSize) * 100;
    lossy = true;
  } else {
    return { ok: false, error: `Studio cannot convert to ${toUnit}.` };
  }
  const rounded = Math.round(result * 1000) / 1000;
  return { ok: true, value: `${rounded}${toUnit}`, lossy };
}

const LENGTH_TOKEN = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:px|rem|em|%|vw|vh|vmin|vmax|ch|ex|cm|mm|in|pt|pc)$/i;

/** Parse a simple track list and keep complex functions as single tokens. */
export function parseTrackList(value) {
  const source = String(value ?? "").trim();
  if (!source) return [];
  const tokens = [];
  let current = "";
  let depth = 0;
  let quote = "";
  for (const char of source) {
    if (quote) {
      current += char;
      if (char === quote) quote = "";
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      current += char;
      continue;
    }
    if (char === "(") depth += 1;
    if (char === ")") depth = Math.max(0, depth - 1);
    if (/\s/.test(char) && depth === 0) {
      if (current) tokens.push(current);
      current = "";
      continue;
    }
    current += char;
  }
  if (current) tokens.push(current);
  return tokens;
}

export function isSimpleTrack(token) {
  return (
    token === "auto" ||
    /^min-content$|^max-content$/.test(token) ||
    LENGTH_TOKEN.test(token) ||
    /^[+-]?(?:\d+\.?\d*|\.\d+)fr$/i.test(token) ||
    /^minmax\(\s*(?:[^,()]+)\s*,\s*(?:[^,()]+)\s*\)$/.test(token) ||
    /^repeat\(\s*\d+\s*,\s*(?:[^,()]+)\s*\)$/.test(token)
  );
}

export function formatCssDeclaration(property, value, priority = "normal") {
  return `${property}: ${value}${priority === "important" ? " !important" : ""};`;
}

export function loadoutGroups() {
  return GROUPS;
}
