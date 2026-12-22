export const SCHEMA_VERSION = 1;
export const PROTOCOL_VERSION = 1;
export const EXTENSION_PORT_NAME = "component-studio";
export const COMPONENT_CLASS = "cs-component";
export const COMPONENT_ATTR = "data-cs-component";
export const NODE_MARKER_ATTR = "data-cs-node";
export const OVERLAY_ATTR = "data-cs-overlay";
export const SIM_STATE_ATTR = "data-cs-sim";
export const MAX_SELECTOR_LENGTH = 900;
export const MAX_VALUE_LENGTH = 240;
export const MAX_CSS_BYTES = 1500000;

export const DEFAULT_LIMITS = {
  maxCaptureBytes: 2000000,
  maxSnapshotNodes: 4000,
  maxRules: 1800,
  maxMessageBytes: 2200000,
  maxHistory: 80,
  maxAssetBytes: 524288,
  maxImportBytes: 15728640,
  maxImportFiles: 200,
  pendingTransferMs: 300000,
};

export const BREAKPOINT_PRESETS = [
  { id: "phone", name: "Phone", width: 390, height: 844 },
  { id: "tablet", name: "Tablet", width: 768, height: 1024 },
  { id: "desktop", name: "Desktop", width: 1440, height: 900 },
];

export const STATES = ["default", "hover", "focus", "focus-visible", "active", "disabled", "checked", "focus-within"];

export const THEMES = ["dark", "light", "system"];
