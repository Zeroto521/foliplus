// test/js/core/leaflet/markerIcon/index.test.ts
// markerIcon/index.ts aspect: index.
import {
  makeMarker,
  setupMarkerIconDom,
  teardownMarkerIconDom,
} from "./markerIcon.fixture.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  PICKER_GLYPHS,
  composeColorAlpha,
  isGlyphAvailable,
  glyphHtml,
  isGlyphSyntax,
  isIconLeaf,
  parseColorAlpha,
  resolveGlyph,
} from "#core/leaflet/index.js";

beforeEach(setupMarkerIconDom);
afterEach(teardownMarkerIconDom);

describe("isIconLeaf", () => {
  it("accepts a marker (runtime setIcon)", () => {
    expect(isIconLeaf(makeMarker())).toBe(true);
  });
  it("declines a non-marker leaf", () => {
    expect(isIconLeaf({ options: {} })).toBe(false);
  });
});

describe("parseColorAlpha / composeColorAlpha", () => {
  it("parses a 6-digit hex as opaque", () => {
    expect(parseColorAlpha("#12abef")).toEqual({ hex: "#12abef", alpha: 100 });
  });
  it("expands a 3-digit hex and lowercases", () => {
    expect(parseColorAlpha("#ABC")).toEqual({ hex: "#aabbcc", alpha: 100 });
  });
  it("parses a normalized rgb() as opaque", () => {
    expect(parseColorAlpha("rgb(255, 0, 0)")).toEqual({ hex: "#ff0000", alpha: 100 });
  });
  it("parses a normalized rgba() with a 0-1 alpha", () => {
    expect(parseColorAlpha("rgba(255, 0, 0, 0.5)")).toEqual({
      hex: "#ff0000",
      alpha: 50,
    });
  });
  it("rounds a fractional rgba alpha to a whole percent", () => {
    expect(parseColorAlpha("rgba(18, 171, 239, 0.33)")).toEqual({
      hex: "#12abef",
      alpha: 33,
    });
  });
  it("returns null for a named color, CSS variable, or empty string", () => {
    expect(parseColorAlpha("blue")).toBeNull();
    expect(parseColorAlpha("var(--x)")).toBeNull();
    expect(parseColorAlpha("")).toBeNull();
    expect(parseColorAlpha("  ")).toBeNull();
  });
  it("composes an opaque alpha as the bare hex", () => {
    expect(composeColorAlpha("#12abef", 100)).toBe("#12abef");
  });
  it("composes a translucent alpha as rgba with a 0-1 fraction", () => {
    expect(composeColorAlpha("#ff0000", 50)).toBe("rgba(255, 0, 0, 0.5)");
    expect(composeColorAlpha("#12abef", 33)).toBe("rgba(18, 171, 239, 0.33)");
  });
  it("composes 0 alpha as fully transparent", () => {
    expect(composeColorAlpha("#0000ff", 0)).toBe("rgba(0, 0, 255, 0)");
  });
});

describe("glyphSource", () => {
  it("resolves a syntactically valid name to itself and renders a FontAwesome element", () => {
    expect(resolveGlyph("star")).toBe("star");
    const html = glyphHtml("star");
    expect(html).toContain('class="foliplus-marker-glyph fa-solid fa-star"');
  });
  it("accepts any syntactically valid name — the grid is not a whitelist", () => {
    // A valid FA6 name outside the 40-slot grid round-trips: resolveGlyph
    // keeps it, isGlyphSyntax admits it. Only syntax is the gate.
    expect(resolveGlyph("map-location-dot")).toBe("map-location-dot");
    expect(isGlyphSyntax("map-location-dot")).toBe(true);
    expect(isGlyphSyntax("star")).toBe(true);
    expect(isGlyphSyntax("circle-info")).toBe(true);
  });
  it("rejects a syntactically invalid name", () => {
    // Empty, too long, bad characters, leading/trailing/double hyphens.
    expect(isGlyphSyntax("")).toBe(false);
    expect(isGlyphSyntax("Map-Pin")).toBe(false); // uppercase
    expect(isGlyphSyntax("map_pin")).toBe(false); // underscore
    expect(isGlyphSyntax("map pin")).toBe(false); // space
    expect(isGlyphSyntax("-pin")).toBe(false); // leading hyphen
    expect(isGlyphSyntax("pin-")).toBe(false); // trailing hyphen
    expect(isGlyphSyntax("a--b")).toBe(false); // double hyphen
    expect(isGlyphSyntax("a".repeat(65))).toBe(false); // too long
    expect(resolveGlyph("nope-!")).toBeNull();
  });
  it("reports availability by the loaded stylesheet paint", () => {
    // Default stub paints ::before; a real FA class gives a codepoint.
    (window as Window & { __glyphProbePainted?: boolean }).__glyphProbePainted = true;
    expect(isGlyphAvailable("star")).toBe(true);
    // Flip to "none" for a fresh name: the stylesheet does not paint it.
    (window as Window & { __glyphProbePainted?: boolean }).__glyphProbePainted = false;
    expect(isGlyphAvailable("nonexistent")).toBe(false);
  });
  it("reports unavailable when there is no document (Leaflet-free DOM)", () => {
    // The no-document branch of isGlyphAvailable — a non-browser context has no
    // stylesheet to probe, so every name is unavailable. vi.stubGlobal
    // handles jsdom's getter-only document property.
    vi.stubGlobal("document", undefined);
    try {
      expect(isGlyphAvailable("no-doc-probe")).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it("caches a probe result so a second read never re-queries", () => {
    const spy = vi.mocked(window.getComputedStyle);
    (window as Window & { __glyphProbePainted?: boolean }).__glyphProbePainted = true;
    isGlyphAvailable("cached-star");
    const callsAfterFirst = spy.mock.calls.length;
    isGlyphAvailable("cached-star");
    expect(spy.mock.calls.length).toBe(callsAfterFirst);
  });
  it("keeps the 40-slot shortcut grid", () => {
    expect(PICKER_GLYPHS).toContain("star");
    expect(PICKER_GLYPHS.length).toBe(40);
  });
});
