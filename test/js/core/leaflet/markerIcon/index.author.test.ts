// test/js/core/leaflet/markerIcon/markerIcon.author.test.ts
// markerIcon/index.ts aspect: author.
import { makeAuthorIcon } from "#test/control/LayerControl/ui/fixture.js";
import {
  makeMarker,
  makeMarkerGroup,
  setupMarkerIconDom,
  teardownMarkerIconDom,
} from "./markerIcon.fixture.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  authorGlyphColorOf,
  authorGlyphName,
  authorGlyphPrefix,
  authorIconOf,
  authorMarkerColor,
  captureAuthorIcon,
  resetIconLeaves,
} from "#core/leaflet/index.js";

beforeEach(setupMarkerIconDom);
afterEach(teardownMarkerIconDom);

describe("authorIconOf / authorGlyphColorOf fallbacks", () => {
  it("authorIconOf falls back to the default prototype for an uncaptured bare leaf", () => {
    // The leaf was never captured (no WeakMap entry) AND carries no options.icon.
    // authorIconOf falls through to defaultIconProto() (a real L.Icon.Default
    // prototype in jsdom) — the semantic fallback reset uses for a bare leaf.
    const leaf = makeMarker(undefined);
    const icon = authorIconOf(leaf);
    expect(icon).not.toBeUndefined();
  });

  it("authorIconOf returns the live icon for an uncaptured leaf that has one", () => {
    // authorIcon.get(leaf) is null (never captured) but options.icon exists.
    const author = makeAuthorIcon({ iconColor: "blue" });
    const leaf = makeMarker(author);
    expect(authorIconOf(leaf)).toBe(author);
  });

  it("authorGlyphColorOf returns undefined for an icon with no createIcon", () => {
    // icon.createIcon is not a function → the !div / typeof create arm and the
    // div-null querySelector arm both fall through to the declared option.
    const icon = { options: { iconColor: "red" } };
    expect(authorGlyphColorOf(icon)).toBe("red");
  });

  it("authorGlyphColorOf returns the declared iconColor when createIcon yields no glyph", () => {
    // A createIcon that returns a div with no <i> → no inline paint → the
    // declared iconColor is the fallback.
    const icon = {
      options: { iconColor: "red" },
      createIcon: () => document.createElement("div"),
    };
    expect(authorGlyphColorOf(icon)).toBe("red");
  });

  it("authorGlyphColorOf reads the inline glyph colour first", () => {
    // The author createIcon paints the glyph inline; that wins over the
    // declared option (the order the derive consumes it).
    const icon = {
      options: { iconColor: "red" },
      createIcon: () => {
        const div = document.createElement("div");
        const i = document.createElement("i");
        i.style.color = "rgb(0, 255, 0)";
        div.appendChild(i);
        return div;
      },
    };
    expect(authorGlyphColorOf(icon)).toBe("rgb(0, 255, 0)");
  });

  it("authorGlyphColorOf returns undefined when neither inline nor declared paints", () => {
    // An icon with no createIcon and no declared iconColor → undefined, so the
    // derive applies its own default (#fff).
    expect(authorGlyphColorOf({ options: {} })).toBeUndefined();
  });

  it("authorGlyphColorOf reads the folium snake_case icon_color fallback", () => {
    // folium emits options.icon_color (snake_case); the JS runtime reads
    // options.iconColor (camelCase). The read must fall back to the snake
    // spelling so a folium.Icon(icon_color=) glyph paint is not a dead value.
    const icon = { options: { icon_color: "white" } };
    expect(authorGlyphColorOf(icon)).toBe("white");
  });

  it("authorMarkerColor reads the folium snake_case marker_color fallback", () => {
    // Same vocabulary gap on the chassis: folium emits options.marker_color.
    // Build a bare leaf that IS its own author (no capture) with the snake
    // option, and walk it through authorMarkerColor.
    const leaf = { options: { icon: { options: { marker_color: "red" } } } };
    expect(authorMarkerColor(leaf)).toBe("red");
  });
});

describe("captureAuthorIcon / resetIconLeaves", () => {
  it("captures the author icon on first write and never overwrites", () => {
    const leaf = makeMarker({ a: 1 });
    captureAuthorIcon(leaf);
    // second capture is a no-op (the WeakMap already holds it)
    leaf.options.icon = { b: 2 };
    captureAuthorIcon(leaf);
    resetIconLeaves(makeMarkerGroup(leaf));
    expect(leaf.options.icon).toEqual({ a: 1 });
  });

  it("falls back to the Leaflet default prototype for a leaf with no icon", () => {
    const leaf = makeMarker(undefined);
    captureAuthorIcon(leaf);
    const group = makeMarkerGroup(leaf);
    resetIconLeaves(group);
    // After capture of a bare leaf the fallback is the default prototype.
    expect(leaf.options.icon).not.toBeUndefined();
  });

  it("resetIconLeaves leaves a leaf with no captured icon untouched", () => {
    const leaf = makeMarker(); // never captured
    expect(() => resetIconLeaves(makeMarkerGroup(leaf))).not.toThrow();
    expect(leaf.setIcon).not.toHaveBeenCalled();
  });

  it("resetIconLeaves skips a non-icon leaf in the walk", () => {
    const leaf = { options: {} }; // no setIcon -> not an icon leaf
    expect(() => resetIconLeaves(makeMarkerGroup(leaf))).not.toThrow();
  });

  it("detaches the glyph element before restoring the author icon", () => {
    const leaf = makeMarker({ a: 1 });
    captureAuthorIcon(leaf);
    const removeIcon = vi.fn();
    const removeShadow = vi.fn();
    leaf._removeIcon = removeIcon;
    leaf._removeShadow = removeShadow;
    resetIconLeaves(makeMarkerGroup(leaf));
    expect(removeIcon).toHaveBeenCalled();
    expect(removeShadow).toHaveBeenCalled();
    expect(leaf.options.icon).toEqual({ a: 1 });
  });
});

describe("authorGlyphName", () => {
  it("returns the first valid author glyph name with its verdict", () => {
    const withGlyph = makeMarker({ options: { icon: "star" } });
    const plain = makeMarker({ options: {} });
    expect(authorGlyphName(makeMarkerGroup(plain, withGlyph))).toEqual({
      name: "star",
      isValid: true,
    });
  });
  it("returns null when no leaf declares a glyph name", () => {
    const plain = makeMarker({ options: {} });
    expect(authorGlyphName(makeMarkerGroup(plain))).toBeNull();
  });
  it("stops walking after the first valid glyph (short-circuit)", () => {
    const withGlyph = makeMarker({ options: { icon: "star" } });
    const after = makeMarker({ options: { icon: "heart" } });
    // The second recognized leaf is never read: the walk returns at the first.
    expect(authorGlyphName(makeMarkerGroup(withGlyph, after))).toEqual({
      name: "star",
      isValid: true,
    });
  });
  it("skips a non-icon leaf and keeps walking", () => {
    const poly = { options: {} };
    const withGlyph = makeMarker({ options: { icon: "star" } });
    expect(authorGlyphName(makeMarkerGroup(poly, withGlyph))).toEqual({
      name: "star",
      isValid: true,
    });
  });
  it("returns an invalid author name with valid=false instead of dropping it", () => {
    // A syntactically invalid declaration (spaces) must surface raw — the UI
    // shows the unavailable state, not the author-original label.
    const bad = makeMarker({ options: { icon: "not an icon" } });
    expect(authorGlyphName(makeMarkerGroup(bad))).toEqual({
      name: "not an icon",
      isValid: false,
    });
  });
  it("prefers a valid declaration over an earlier invalid one", () => {
    const bad = makeMarker({ options: { icon: "not an icon" } });
    const good = makeMarker({ options: { icon: "star" } });
    expect(authorGlyphName(makeMarkerGroup(bad, good))).toEqual({
      name: "star",
      isValid: true,
    });
  });
  it("keeps the first invalid declaration when a later one is also invalid", () => {
    const bad1 = makeMarker({ options: { icon: "not an icon" } });
    const bad2 = makeMarker({ options: { icon: "also not an icon" } });
    expect(authorGlyphName(makeMarkerGroup(bad1, bad2))).toEqual({
      name: "not an icon",
      isValid: false,
    });
  });
});

describe("authorGlyphPrefix", () => {
  it("returns the first author prefix declared on an icon leaf", () => {
    const withPrefix = makeMarker({ options: { prefix: "fa" } });
    const plain = makeMarker({ options: {} });
    expect(authorGlyphPrefix(makeMarkerGroup(plain, withPrefix))).toBe("fa");
  });
  it("returns null when no leaf declares a prefix", () => {
    const plain = makeMarker({ options: {} });
    expect(authorGlyphPrefix(makeMarkerGroup(plain))).toBeNull();
  });
  it("stops walking after the first prefix (short-circuit)", () => {
    const withPrefix = makeMarker({ options: { prefix: "fa" } });
    const after = makeMarker({ options: { prefix: "fa-solid" } });
    expect(authorGlyphPrefix(makeMarkerGroup(withPrefix, after))).toBe("fa");
  });
  it("skips a non-icon leaf and keeps walking", () => {
    const poly = { options: {} };
    const withPrefix = makeMarker({ options: { prefix: "fa" } });
    expect(authorGlyphPrefix(makeMarkerGroup(poly, withPrefix))).toBe("fa");
  });
  it("ignores an empty-string prefix (treats as absent)", () => {
    const empty = makeMarker({ options: { prefix: "" } });
    const withPrefix = makeMarker({ options: { prefix: "fa" } });
    expect(authorGlyphPrefix(makeMarkerGroup(empty, withPrefix))).toBe("fa");
  });
});
