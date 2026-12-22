import { describe, expect, test } from "vitest";
import { validateValue, convertLength, isSafeCustomProperty, PROPERTY_BY_CSS, isCustomProperty, formatCssDeclaration } from "../../shared/properties.js";
import { parseColor, rgbToHex, formatRgb, contrastRatio, suggestAccessibleColor } from "../../shared/color.js";
import { escapeIdent, isLikelyUtilityClass, uniqueSelector, selectorFragility, selectorInfo } from "../../shared/selector.js";
import {
  MESSAGE_TYPES,
  ERROR_CODES,
  makeMessage,
  validateMessage,
  validatePreviewChange,
  validatePreviewChanges,
  isAllowedWorkspaceUrl,
  newId,
} from "../../shared/messages.js";
import { PROTOCOL_VERSION } from "../../shared/constants.js";

describe("shared property definitions", () => {
  test("accepts valid values with units, keywords, and expressions", () => {
    expect(validateValue("gap", "18px").ok).toBe(true);
    expect(validateValue("width", "50%").ok).toBe(true);
    expect(validateValue("width", "clamp(240px, 50vw, 560px)").ok).toBe(true);
    expect(validateValue("border-radius", "16px").ok).toBe(true);
    expect(validateValue("display", "flex").ok).toBe(true);
    expect(validateValue("--brand-accent", "#6d5cff").ok).toBe(true);
    expect(formatCssDeclaration("gap", "18px", "important")).toBe("gap: 18px !important;");
    expect(Object.keys(PROPERTY_BY_CSS).length).toBeGreaterThan(50);
  });

  test("rejects invalid, negative, unsafe, and unknown values", () => {
    expect(validateValue("gap", "18").ok).toBe(false);
    expect(validateValue("border-radius", "-4px").ok).toBe(false);
    expect(validateValue("opacity", "12px").ok).toBe(false);
    expect(validateValue("color", "not-a-color").ok).toBe(false);
    expect(validateValue("background-image", "url(javascript:alert(1))").ok).toBe(false);
    expect(validateValue("gap", "18px !important").ok).toBe(false);
    expect(validateValue("gap", "<b>18px</b>").ok).toBe(false);
    expect(validateValue("not-a-property", "1px").ok).toBe(false);
    expect(validateValue("--bad name", "1px").ok).toBe(false);
    expect(isSafeCustomProperty("--brand", "url(https://example.com/a.png)")).toBe(false);
    expect(isCustomProperty("--brand")).toBe(true);
  });

  test("converts lengths only with a reliable reference", () => {
    expect(convertLength("1rem", "px", { rootFontSize: 16 })).toMatchObject({ ok: true, value: "16px" });
    expect(convertLength("50%", "px")).toMatchObject({ ok: false });
    expect(convertLength("50%", "px", { referenceSize: 320 })).toMatchObject({ ok: true, value: "160px" });
    expect(convertLength("auto", "px").ok).toBe(false);
  });
});

describe("shared color utilities", () => {
  test("parses hex/rgb colors and formats them consistently", () => {
    const teal = parseColor("#0f9d8a");
    expect(teal).toMatchObject({ r: 15, g: 157, b: 138, a: 1 });
    expect(rgbToHex(teal)).toBe("#0f9d8a");
    expect(formatRgb(teal)).toBe("rgb(15 157 138)");
    expect(formatRgb(teal, true)).toBe("rgb(15, 157, 138)");
    expect(parseColor("rgb(15 157 138 / 50%)").a).toBeCloseTo(0.5, 2);
    expect(parseColor("nonsense")).toBeNull();
  });

  test("computes contrast and suggests accessible improvements", () => {
    expect(contrastRatio(parseColor("#000000"), parseColor("#ffffff"))).toBeCloseTo(21, 1);
    const start = parseColor("#777777");
    const background = parseColor("#ffffff");
    expect(contrastRatio(start, background)).toBeLessThan(4.5);
    const suggestion = suggestAccessibleColor(start, background, 4.5);
    expect(suggestion).toBeTruthy();
    expect(contrastRatio(suggestion, background)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(start, background)).toBeLessThan(4.5);
    expect(suggestAccessibleColor(parseColor("#000000"), background, 4.5)).toEqual(parseColor("#000000"));
  });
});

describe("shared selector generator", () => {
  test("prefers stable ids, then meaningful classes, and flags positional selectors", () => {
    document.body.innerHTML = `
      <section id="playlist">
        <ul class="music-list">
          <li class="music-row" data-track-id="a">A</li>
          <li class="music-row" data-track-id="b">B</li>
          <li class="music-row" data-track-id="c">C</li>
        </ul>
        <div id="account-card" class="card">Account</div>
      </section>`;
    const rows = document.querySelectorAll(".music-row");
    expect(uniqueSelector(document.querySelector("#account-card"))).toBe("#account-card");
    const second = uniqueSelector(rows[1]);
    expect(document.querySelector(second)).toBe(rows[1]);
    expect(second).toContain("music-row");
    expect(second).not.toBe(".music-row");
    const info = selectorInfo(rows[1]);
    expect(info.selector).toBe(second);
    expect(info.fragile).toBe(true);
    expect(document.querySelectorAll(second)).toHaveLength(1);
    expect(selectorInfo(document.querySelector("#account-card")).fragile).toBe(false);
    expect(selectorFragility("li.music-row:nth-of-type(2)")).toBe(true);
    expect(selectorFragility("#account-card")).toBe(false);
    expect(escapeIdent("a b:c")).toContain("\\");
    expect(isLikelyUtilityClass("bg-indigo-600")).toBe(true);
    expect(isLikelyUtilityClass("md:flex-row")).toBe(true);
    expect(isLikelyUtilityClass("product-card")).toBe(false);
  });
});

describe("versioned external message contract", () => {
  const clientId = "client-abc123";
  const sessionId = "session-abc123";
  const base = (type, payload = {}, extra = {}) => ({
    type,
    protocolVersion: PROTOCOL_VERSION,
    requestId: newId("req"),
    payload,
    ...extra,
  });

  test("accepts valid workspace messages in the correct direction", () => {
    const hello = base(MESSAGE_TYPES.HELLO, { clientId, workspaceUrl: "https://user.github.io/component-studio/" });
    expect(validateMessage(hello, "ws->ext").ok).toBe(true);
    const preview = base(MESSAGE_TYPES.PREVIEW_REQUEST, { clientId, changes: [{ property: "gap", value: "18px" }] }, { sessionId, revision: 7 });
    const accepted = validateMessage(preview, "ws->ext");
    expect(accepted.ok).toBe(true);
    expect(accepted.message.payload.changes[0]).toMatchObject({ property: "gap", value: "18px", priority: "normal" });
    const remove = base(MESSAGE_TYPES.PREVIEW_REQUEST, { clientId, changes: [{ property: "gap", remove: true }] }, { sessionId, revision: 8 });
    expect(validateMessage(remove, "ws->ext").ok).toBe(true);
    expect(validateMessage(base(MESSAGE_TYPES.TRANSFER_ACK, { clientId, transferId: "transfer-123456" }), "ws->ext").ok).toBe(true);
  });

  test("rejects wrong versions, directions, malformed revisions, and unknown fields", () => {
    const preview = base(MESSAGE_TYPES.PREVIEW_REQUEST, { clientId, changes: [{ property: "gap", value: "18px" }] }, { sessionId, revision: 7 });
    expect(validateMessage({ ...preview, protocolVersion: 99 }, "ws->ext")).toMatchObject({ ok: false, code: ERROR_CODES.UNSUPPORTED_VERSION });
    expect(validateMessage(base(MESSAGE_TYPES.STUDIO_READY, { paired: true }), "ws->ext")).toMatchObject({ ok: false, code: ERROR_CODES.UNKNOWN_TYPE });
    expect(
      validateMessage(base(MESSAGE_TYPES.PREVIEW_REQUEST, { clientId, changes: [{ property: "gap", value: "18px" }] }, { sessionId, revision: "7" }), "ws->ext")
        .ok,
    ).toBe(false);
    expect(
      validateMessage(base(MESSAGE_TYPES.PREVIEW_REQUEST, { clientId, changes: [{ property: "gap", value: "18px" }] }, { revision: 7 }), "ws->ext").ok,
    ).toBe(false);
    expect(
      validateMessage(
        base(MESSAGE_TYPES.PREVIEW_REQUEST, { clientId, changes: [{ property: "gap", value: "18px" }], injected: true }, { sessionId, revision: 7 }),
        "ws->ext",
      ).ok,
    ).toBe(false);
    expect(validateMessage(base(MESSAGE_TYPES.HELLO, { clientId, extra: 1 }), "ws->ext").ok).toBe(false);
    expect(validateMessage(base(MESSAGE_TYPES.HELLO, { clientId }), "ws->ext", { maxBytes: 20 }).ok).toBe(false);
  });

  test("rejects disallowed properties and unsafe values before they reach the page", () => {
    expect(validatePreviewChange({ property: "not-a-property", value: "1" }).ok).toBe(false);
    expect(validatePreviewChange({ property: "behavior", value: "url(x)" }).ok).toBe(false);
    expect(validatePreviewChange({ property: "background-image", value: "url(https://evil.example/x.png)" }).ok).toBe(false);
    expect(validatePreviewChange({ property: "background-image", value: "image-set(url(x) 1x)" }).ok).toBe(false);
    expect(validatePreviewChange({ property: "gap", value: "18px", remove: true }).ok).toBe(false);
    expect(validatePreviewChange({ property: "gap", value: "18px", extra: true }).ok).toBe(false);
    expect(validatePreviewChange({ property: "gap", value: "x".repeat(300) }).ok).toBe(false);
    expect(validatePreviewChanges([]).ok).toBe(false);
    expect(validatePreviewChanges(Array.from({ length: 31 }, () => ({ property: "gap", value: "2px" }))).ok).toBe(false);
  });

  test("matches only the configured workspace origin and path prefix", () => {
    const rules = [{ origin: "https://user.github.io", pathPrefix: "/component-studio/" }];
    expect(isAllowedWorkspaceUrl("https://user.github.io/component-studio/", rules)).toBe(true);
    expect(isAllowedWorkspaceUrl("https://user.github.io/component-studio/#/project/prj-1", rules)).toBe(true);
    expect(isAllowedWorkspaceUrl("https://user.github.io/other-project/", rules)).toBe(false);
    expect(isAllowedWorkspaceUrl("https://user.github.io.evil.example/component-studio/", rules)).toBe(false);
    expect(isAllowedWorkspaceUrl("http://user.github.io/component-studio/", rules)).toBe(false);
    expect(isAllowedWorkspaceUrl("javascript:alert(1)", rules)).toBe(false);
    expect(isAllowedWorkspaceUrl("not a url", rules)).toBe(false);
    expect(makeMessage(MESSAGE_TYPES.PREVIEW_REVERT, { clientId }, { sessionId, revision: 3 }).protocolVersion).toBe(PROTOCOL_VERSION);
  });
});
