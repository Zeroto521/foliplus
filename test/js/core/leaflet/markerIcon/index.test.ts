// core/leaflet/markerIcon/index — pure Leaflet logic for the per-layer marker
// icon dimension (relocated from control/LayerControl/ui/style/icon.test.ts).
// No DOM/panel: this file pins the capture / derive / reset / probe
// contracts at the Leaflet-object level.
import {
  makeAuthorIcon,
  makeDefaultIconAuthor,
} from "#test/control/LayerControl/ui/fixture.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  PICKER_GLYPHS,
  applyIconColorToLeaves,
  applyIconToLeaves,
  applyMarkerColorToLeaves,
  authorGlyphColorOf,
  authorGlyphName,
  authorGlyphPrefix,
  authorIconOf,
  authorMarkerColor,
  buildMarkerIcon,
  captureAuthorIcon,
  composeColorAlpha,
  glyphAvailable,
  glyphHtml,
  isGlyphSyntax,
  isIconLeaf,
  parseColorAlpha,
  registerIconReplay,
  resetIconLeaves,
  resolveGlyph,
  unregisterIconReplay,
} from "#core/leaflet/index.js";

// The shared L stub (test/js/setup.ts) defines no Icon key; the lead's
// buildMarkerIcon branch reads L.Icon.Default (task #932 step 1). Provide a
// minimal Default class here so `author instanceof L.Icon.Default` does not
// throw, and so the default-icon tests below can build an author that IS an
// instance of it. Scoped to this file — the shared stub stays generic.
class TestDivIcon {
  options: any;
  constructor(options: any) {
    this.options = options;
  }
}
beforeEach(() => {
  (window.L as any).Icon = { Default: class {} };
  (window.L as any).DivIcon = TestDivIcon;
  (window.L as any).divIcon = vi.fn((options: any) => new TestDivIcon(options));
  // jsdom has no FontAwesome stylesheet, so getComputedStyle(..).content is
  // "none" and glyphAvailable probes every name unavailable. Stub it to a
  // glyph codepoint by default so the render tests exercise the paint path;
  // the dedicated unavailable test flips the flag back to "none".
  (window as any).__glyphProbePainted = true;
  vi.spyOn(window, "getComputedStyle").mockImplementation(
    (el: Element, pseudo?: string | null) =>
      ({
        content:
          (window as any).__glyphProbePainted && pseudo === "::before"
            ? '"\\f00a"'
            : "none",
      }) as CSSStyleDeclaration,
  );
});
afterEach(() => {
  vi.clearAllMocks();
});

// A marker leaf: the layer type the icon dimension owns. It carries a
// runtime `setIcon` (the duck-type the capability probe keys on) and an
// `options.icon` that `setIcon` replaces in place.
const makeMarker = (icon?: unknown): any => {
  const leaf: any = {
    options: { icon },
    setIcon: vi.fn((next: unknown) => {
      leaf.options.icon = next;
      return leaf;
    }),
  };
  return leaf;
};

const makeMarkerGroup = (...markers: any[]): any => ({
  options: {},
  eachLayer: vi.fn((fn: (child: unknown) => void) => {
    for (const marker of markers) fn(marker);
  }),
});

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

describe("isIconLeaf", () => {
  it("accepts a marker (runtime setIcon)", () => {
    expect(isIconLeaf(makeMarker())).toBe(true);
  });
  it("declines a non-marker leaf", () => {
    expect(isIconLeaf({ options: {} })).toBe(false);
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

describe("applyIconToLeaves", () => {
  it("applies the glyph to every marker leaf, capturing each author once", () => {
    const author = makeAuthorIcon();
    const mA = makeMarker(author);
    const mB = makeMarker(author);
    applyIconToLeaves(makeMarkerGroup(mA, mB), "star");
    expect(mA.options.icon).not.toBe(author);
    expect(mB.options.icon).not.toBe(author);
    expect(Object.getPrototypeOf(mA.options.icon)).toBe(author);
    expect(Object.getPrototypeOf(mB.options.icon)).toBe(author);
  });
  it("skips a non-marker leaf in the walk", () => {
    const leaf = { options: {} };
    expect(() => applyIconToLeaves(makeMarkerGroup(leaf), "star")).not.toThrow();
  });

  it("applyIconColorToLeaves skips a non-icon leaf in the walk", () => {
    const leaf = { options: {} };
    expect(() =>
      applyIconColorToLeaves(makeMarkerGroup(leaf), "#ff0000", null),
    ).not.toThrow();
  });

  it("applyIconColorToLeaves captures each author once and derives in one construction", () => {
    const author = makeAuthorIcon({ iconColor: "blue" });
    const mA = makeMarker(author);
    applyIconColorToLeaves(makeMarkerGroup(mA), "#00ff00", "star");
    expect(mA.setIcon).toHaveBeenCalledTimes(1);
    const div = mA.options.icon.createIcon();
    const inner = div.querySelector("i") as HTMLElement;
    expect(inner.style.color).toBe("rgb(0, 255, 0)");
    expect(inner.className).toContain("fa-star");
  });
  it("applyIconColorToLeaves falls back to the circle glyph when none is given", () => {
    const author = makeAuthorIcon({ iconColor: "" });
    const m = makeMarker(author);
    applyIconColorToLeaves(makeMarkerGroup(m), "#00ff00", null);
    expect(m.setIcon).toHaveBeenCalledTimes(1);
    const div = m.options.icon.createIcon();
    const inner = div.querySelector("i") as HTMLElement;
    expect(inner.className).toContain("fa-circle");
  });
});

describe("applyMarkerColorToLeaves", () => {
  it("keeps the author icon for a default chassis with a non-renderable glyph", () => {
    // buildMarkerIcon's isDefaultIcon branch: an L.Icon.Default author with a
    // non-renderable glyph (glyphAvailable false) must return the author icon
    // unchanged — the honest degradation, never a substituted symbol.
    (window as any).__glyphProbePainted = false;
    const author = makeDefaultIconAuthor();
    const m = makeMarker(author);
    applyMarkerColorToLeaves(
      makeMarkerGroup(m),
      "red",
      "marker-color-probe",
      "#ff0000",
    );
    expect(m.setIcon).toHaveBeenCalledTimes(1);
    expect(m.options.icon).toBe(author);
  });

  it("derives the chassis through the author options prototype chain", () => {
    // The markerColor branch inherits the author's options object (defaults
    // stay reachable) instead of spreading it — Object.create path.
    const author = makeAuthorIcon({ iconColor: "blue" });
    const m = makeMarker(author);
    applyMarkerColorToLeaves(makeMarkerGroup(m), "#d63e2a", "star", "#ff0000");
    expect(m.setIcon).toHaveBeenCalledTimes(1);
    const div = m.options.icon.createIcon();
    expect(div.className).toContain("awesome-marker");
  });

  it("derives the chassis through a null author options object (?? null arm)", () => {
    // The author declares no options object at all — Object.assign inherits
    // from Object.create(null) so the markerColor write still lands.
    const author: any = {
      createIcon: vi.fn(() => {
        const div = document.createElement("div");
        div.className = "bare-icon";
        return div;
      }),
    };
    const m = makeMarker(author);
    applyMarkerColorToLeaves(makeMarkerGroup(m), "#d63e2a", null);
    expect(m.setIcon).toHaveBeenCalledTimes(1);
    const div = m.options.icon.createIcon();
    expect(div.className).toContain("bare-icon");
  });

  it("skips a non-icon leaf in the walk", () => {
    const leaf = { options: {} };
    expect(() =>
      applyMarkerColorToLeaves(makeMarkerGroup(leaf), "#d63e2a", null),
    ).not.toThrow();
  });
});

describe("in-place paint (no rebuild)", () => {
  // A mounted leaf: the marker carries a _icon element (as Leaflet does once
  // the marker is on the map) and setIcon swaps it, mirroring Leaflet's
  // Marker._initIcon. A pure colour/opacity write must paint that element's
  // inner nodes directly and NOT call setIcon.
  const makeMountedMarker = (icon: unknown): any => {
    const m = makeMarker(icon);
    m._icon = m.options.icon.createIcon();
    m.setIcon = vi.fn((next: unknown) => {
      m.options.icon = next;
      m._icon = (next as { createIcon: () => HTMLElement }).createIcon();
      return m;
    });
    return m;
  };

  it("applyIconColorToLeaves paints a mounted glyph in place (no setIcon, same <i>)", () => {
    const author = makeAuthorIcon({ iconColor: "blue" });
    const m = makeMountedMarker(author);
    // First write mounts the derived icon and sets _icon.
    applyIconToLeaves(makeMarkerGroup(m), "star");
    const el = m._icon as HTMLElement;
    const innerBefore = el.querySelector("i") as HTMLElement;
    expect(innerBefore?.className).toContain("fa-star");
    // Now a pure colour write: glyph "star" is already mounted under fa-solid.
    applyIconColorToLeaves(
      makeMarkerGroup(m),
      "#00ff00",
      "star",
      undefined,
      "fa-solid",
    );
    const innerAfter = el.querySelector("i") as HTMLElement;
    // Same element reference (no rebuild), no setIcon, colour applied.
    expect(innerAfter).toBe(innerBefore);
    expect(m.setIcon).toHaveBeenCalledTimes(1); // only the glyph write
    expect(innerAfter.style.color).toBe("rgb(0, 255, 0)");
  });

  it("applyIconColorToLeaves rebuilds when the mounted glyph differs", () => {
    const author = makeAuthorIcon({ iconColor: "blue" });
    const m = makeMountedMarker(author);
    applyIconToLeaves(makeMarkerGroup(m), "star");
    // A glyph change must rebuild (the mounted symbol is "star", we ask "heart").
    applyIconColorToLeaves(makeMarkerGroup(m), "#00ff00", "heart");
    expect(m.setIcon).toHaveBeenCalledTimes(2);
  });

  it("applyIconColorToLeaves falls back to setIcon on a detached leaf", () => {
    const author = makeAuthorIcon({ iconColor: "blue" });
    const m = makeMarker(author); // no _icon — detached
    applyIconToLeaves(makeMarkerGroup(m), "star");
    applyIconColorToLeaves(makeMarkerGroup(m), "#00ff00", "star");
    expect(m.setIcon).toHaveBeenCalledTimes(2);
  });

  it("applyMarkerColorToLeaves paints a mounted chassis span in place", () => {
    const author = makeAuthorIcon({ iconColor: "blue" });
    const m = makeMountedMarker(author);
    // Build the derived icon so the chassis span exists (custom hex to span).
    applyMarkerColorToLeaves(makeMarkerGroup(m), "#ff9900", "star", undefined, 50);
    const el = m._icon as HTMLElement;
    const span = el.querySelector(".foliplus-marker-chassis") as HTMLElement;
    expect(span).toBeTruthy();
    const setIconCalls = m.setIcon.mock.calls.length;
    // A pure chassis re-paint that KEEPS a span (preset at alpha 50 to the
    // custom-to-preset mechanism switch is still one in-place write): same span
    // reference, no rebuild, and the sprite offset/opacity are re-derived.
    applyMarkerColorToLeaves(makeMarkerGroup(m), "#38aadd", "star", undefined, 50);
    expect(m.setIcon).toHaveBeenCalledTimes(setIconCalls);
    expect(el.querySelector(".foliplus-marker-chassis")).toBe(span);
    expect(span.style.opacity).toBe("0.5");
  });

  it("applyMarkerColorToLeaves re-paints a mounted span to a custom hex (mask + flat colour)", () => {
    const author = makeAuthorIcon({ iconColor: "blue" });
    const m = makeMountedMarker(author);
    // A preset at alpha 50 builds a chassis span carrying the sprite face.
    applyMarkerColorToLeaves(makeMarkerGroup(m), "#38aadd", "star", undefined, 50);
    const el = m._icon as HTMLElement;
    const span = el.querySelector(".foliplus-marker-chassis") as HTMLElement;
    expect(span).toBeTruthy();
    const setIconCalls = m.setIcon.mock.calls.length;
    // Re-paint to a custom hex: the same span keeps its reference, the sprite
    // face is swapped for a mask + flat colour, no rebuild.
    applyMarkerColorToLeaves(makeMarkerGroup(m), "#ff9900", "star", undefined, 50);
    expect(m.setIcon).toHaveBeenCalledTimes(setIconCalls);
    expect(el.querySelector(".foliplus-marker-chassis")).toBe(span);
    expect(span.style.maskImage).toContain("url(");
    expect(span.style.backgroundColor).toBe("rgb(255, 153, 0)");
    expect(span.style.opacity).toBe("0.5");
  });

  it("applyMarkerColorToLeaves rebuilds when the new paint drops the span", () => {
    const author = makeAuthorIcon({ iconColor: "blue" });
    const m = makeMountedMarker(author);
    // A custom hex builds a chassis span.
    applyMarkerColorToLeaves(makeMarkerGroup(m), "#ff9900", "star", undefined, 50);
    const el = m._icon as HTMLElement;
    expect(el.querySelector(".foliplus-marker-chassis")).toBeTruthy();
    const setIconCalls = m.setIcon.mock.calls.length;
    // A preset at alpha 100 drops the span entirely — not paintable in place,
    // so the write must rebuild through setLeafIcon.
    applyMarkerColorToLeaves(makeMarkerGroup(m), "#38aadd", "star", undefined, 100);
    expect(m.setIcon).toHaveBeenCalledTimes(setIconCalls + 1);
  });

  it("applyMarkerColorToLeaves falls back to setIcon when no chassis span is mounted", () => {
    const author = makeAuthorIcon({ iconColor: "blue" });
    const m = makeMountedMarker(author);
    // A preset at alpha 100 to sprite class only, NO span.
    applyMarkerColorToLeaves(makeMarkerGroup(m), "#38aadd", "star");
    const setIconCalls = m.setIcon.mock.calls.length;
    // A chassis colour change with no span mounted must rebuild.
    applyMarkerColorToLeaves(makeMarkerGroup(m), "#d63e2a", "star");
    expect(m.setIcon).toHaveBeenCalledTimes(setIconCalls + 1);
  });

  it("applyIconColorToLeaves matches a mounted fa- token (no fa- prefix on the glyph name)", () => {
    const author = makeAuthorIcon({ iconColor: "blue" });
    const m = makeMountedMarker(author);
    applyIconToLeaves(makeMarkerGroup(m), "star");
    const el = m._icon as HTMLElement;
    const innerBefore = el.querySelector("i") as HTMLElement;
    expect(innerBefore.className).toContain("fa-star");
    // A colour write under the panel default prefix matches the mounted fa-star
    // (the glyph name is bare "star", not "fa-star").
    applyIconColorToLeaves(
      makeMarkerGroup(m),
      "#00ff00",
      "star",
      undefined,
      "fa-solid",
    );
    const innerAfter = el.querySelector("i") as HTMLElement;
    expect(innerAfter).toBe(innerBefore);
    expect(m.setIcon).toHaveBeenCalledTimes(1);
    expect(innerAfter.style.color).toBe("rgb(0, 255, 0)");
  });

  it("applyIconColorToLeaves treats a null glyph as the panel default circle", () => {
    const author = makeAuthorIcon({ iconColor: "blue" });
    const m = makeMountedMarker(author);
    applyIconToLeaves(makeMarkerGroup(m), "star");
    const setIconCalls = m.setIcon.mock.calls.length;
    // A colour write that names no glyph falls back to circle and rebuilds
    // when the mounted symbol is not the default.
    applyIconColorToLeaves(makeMarkerGroup(m), "#00ff00", null);
    expect(m.setIcon).toHaveBeenCalledTimes(setIconCalls + 1);
  });

  it("applyMarkerColorToLeaves re-paints a mounted span from preset to a custom hex (mask + flat colour)", () => {
    const author = makeAuthorIcon({ iconColor: "blue" });
    const m = makeMountedMarker(author);
    applyMarkerColorToLeaves(makeMarkerGroup(m), "#38aadd", "star", undefined, 50);
    const el = m._icon as HTMLElement;
    const span = el.querySelector(".foliplus-marker-chassis") as HTMLElement;
    expect(span).toBeTruthy();
    const setIconCalls = m.setIcon.mock.calls.length;
    applyMarkerColorToLeaves(makeMarkerGroup(m), "#ff9900", "star", undefined, 50);
    expect(m.setIcon).toHaveBeenCalledTimes(setIconCalls);
    expect(el.querySelector(".foliplus-marker-chassis")).toBe(span);
    expect(span.style.maskImage).toContain("url(");
    expect(span.style.backgroundColor).toBe("rgb(255, 153, 0)");
    expect(span.style.opacity).toBe("0.5");
  });

  it("applyMarkerColorToLeaves re-paints a mounted span from custom to a preset hex (sprite face)", () => {
    const author = makeAuthorIcon({ iconColor: "blue" });
    const m = makeMountedMarker(author);
    applyMarkerColorToLeaves(makeMarkerGroup(m), "#ff9900", "star", undefined, 50);
    const el = m._icon as HTMLElement;
    const span = el.querySelector(".foliplus-marker-chassis") as HTMLElement;
    expect(span).toBeTruthy();
    const setIconCalls = m.setIcon.mock.calls.length;
    applyMarkerColorToLeaves(makeMarkerGroup(m), "#38aadd", "star", undefined, 50);
    expect(m.setIcon).toHaveBeenCalledTimes(setIconCalls);
    expect(el.querySelector(".foliplus-marker-chassis")).toBe(span);
    expect(span.style.backgroundImage).toContain("url(");
    expect(span.style.maskImage).toBe("");
    expect(span.style.opacity).toBe("0.5");
  });

  it("applyIconColorToLeaves matches a mounted fa- token with an already-prefixed glyph name", () => {
    const author = makeAuthorIcon({ iconColor: "blue" });
    const m = makeMountedMarker(author);
    applyIconToLeaves(makeMarkerGroup(m), "star");
    const inner = m._icon.querySelector("i") as HTMLElement;
    expect(inner.className).toContain("fa-star");
    const setIconCalls = m.setIcon.mock.calls.length;
    // A glyph name already carrying the fa- prefix takes the consequent arm of
    // the prefix ternary — the mounted token matches verbatim, so the write
    // paints in place with no rebuild.
    applyIconColorToLeaves(
      makeMarkerGroup(m),
      "#00ff00",
      "fa-star",
      undefined,
      "fa-solid",
    );
    expect(m.setIcon).toHaveBeenCalledTimes(setIconCalls);
    expect(inner.style.color).toBe("rgb(0, 255, 0)");
  });

  it("applyMarkerColorToLeaves keeps the span when a re-paint preset sprite is unreadable", () => {
    const author = makeAuthorIcon({ iconColor: "blue" });
    const m = makeMountedMarker(author);
    applyMarkerColorToLeaves(makeMarkerGroup(m), "#38aadd", "star", undefined, 50);
    const el = m._icon as HTMLElement;
    const span = el.querySelector(".foliplus-marker-chassis") as HTMLElement;
    expect(span).toBeTruthy();
    const setIconCalls = m.setIcon.mock.calls.length;
    // Purple (#d252b9) is a preset no earlier test read, so its sprite is not
    // cached; the mounted container cleared its own background when the blue
    // span was built, so readChassisSprite returns null in jsdom. The span is
    // still kept (mechanism preserved) and the write stays in place.
    applyMarkerColorToLeaves(makeMarkerGroup(m), "#d252b9", "star", undefined, 50);
    expect(m.setIcon).toHaveBeenCalledTimes(setIconCalls);
    expect(el.querySelector(".foliplus-marker-chassis")).toBe(span);
    expect(span.style.opacity).toBe("0.5");
  });

  it("applyIconColorToLeaves paints a mounted glyph with a named color it cannot parse", () => {
    const author = makeAuthorIcon({ iconColor: "blue" });
    const m = makeMountedMarker(author);
    applyIconToLeaves(makeMarkerGroup(m), "star");
    const inner = m._icon.querySelector("i") as HTMLElement;
    const setIconCalls = m.setIcon.mock.calls.length;
    // parseColorAlpha rejects a named color, so the compose falls back to the
    // raw string (the author painted a name the derive must not re-invent).
    applyIconColorToLeaves(makeMarkerGroup(m), "blue", "star");
    expect(m.setIcon).toHaveBeenCalledTimes(setIconCalls);
    expect(inner.style.color).toBe("blue");
  });
});

describe("authorGlyphName", () => {
  it("returns the first valid author glyph name with its verdict", () => {
    const withGlyph = makeMarker({ options: { icon: "star" } });
    const plain = makeMarker({ options: {} });
    expect(authorGlyphName(makeMarkerGroup(plain, withGlyph))).toEqual({
      name: "star",
      valid: true,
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
      valid: true,
    });
  });
  it("skips a non-icon leaf and keeps walking", () => {
    const poly = { options: {} };
    const withGlyph = makeMarker({ options: { icon: "star" } });
    expect(authorGlyphName(makeMarkerGroup(poly, withGlyph))).toEqual({
      name: "star",
      valid: true,
    });
  });
  it("returns an invalid author name with valid=false instead of dropping it", () => {
    // A syntactically invalid declaration (spaces) must surface raw — the UI
    // shows the unavailable state, not the author-original label.
    const bad = makeMarker({ options: { icon: "not an icon" } });
    expect(authorGlyphName(makeMarkerGroup(bad))).toEqual({
      name: "not an icon",
      valid: false,
    });
  });
  it("prefers a valid declaration over an earlier invalid one", () => {
    const bad = makeMarker({ options: { icon: "not an icon" } });
    const good = makeMarker({ options: { icon: "star" } });
    expect(authorGlyphName(makeMarkerGroup(bad, good))).toEqual({
      name: "star",
      valid: true,
    });
  });
  it("keeps the first invalid declaration when a later one is also invalid", () => {
    const bad1 = makeMarker({ options: { icon: "not an icon" } });
    const bad2 = makeMarker({ options: { icon: "also not an icon" } });
    expect(authorGlyphName(makeMarkerGroup(bad1, bad2))).toEqual({
      name: "not an icon",
      valid: false,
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

describe("buildMarkerIcon chassis span", () => {
  it("preset hex at alpha 100 keeps the sprite class and NO chassis span", () => {
    const author = makeAuthorIcon();
    const derived = buildMarkerIcon({
      author,
      glyph: "circle",
      markerColor: "#38aadd",
    }) as any;
    const div = derived.createIcon();
    expect(div.className).toContain("awesome-marker-icon-blue");
    expect(div.querySelector(".foliplus-marker-chassis")).toBeNull();
  });

  it("preset hex below 100 takes a chassis span carrying the sprite + opacity", () => {
    const author = makeAuthorIcon();
    const derived = buildMarkerIcon({
      author,
      glyph: "circle",
      markerColor: "#38aadd",
      markerColorOpacity: 50,
    }) as any;
    const div = derived.createIcon();
    const span = div.querySelector(".foliplus-marker-chassis") as HTMLElement;
    expect(span).not.toBeNull();
    expect(span.style.backgroundImage).toContain("url(");
    expect(span.style.opacity).toBe("0.5");
    expect(div.style.backgroundImage).toBe("none");
  });

  it("custom hex takes a chassis span with the sprite as a mask and background-color paint", () => {
    const author = makeAuthorIcon();
    const derived = buildMarkerIcon({
      author,
      glyph: "circle",
      markerColor: "#ff9900",
    }) as any;
    const div = derived.createIcon();
    const span = div.querySelector(".foliplus-marker-chassis") as HTMLElement;
    expect(span).not.toBeNull();
    expect(span.style.maskImage).toContain("url(");
    expect(span.style.backgroundColor).toBe("rgb(255, 153, 0)");
  });

  it("chassis opacity leaves the glyph sibling fully painted", () => {
    const author = makeAuthorIcon({ iconColor: "blue" });
    const derived = buildMarkerIcon({
      author,
      glyph: "star",
      markerColor: "#38aadd",
      markerColorOpacity: 0,
    }) as any;
    const div = derived.createIcon();
    const span = div.querySelector(".foliplus-marker-chassis") as HTMLElement;
    expect(span.style.opacity).toBe("0");
    const inner = div.querySelector("i") as HTMLElement;
    expect(inner).not.toBeNull();
    expect(inner.style.color).toBe("blue");
  });

  it("falls back to a probe div for a preset whose sprite is not yet readable", () => {
    // A preset not yet cached + an author with no inline background forces
    // the readChassisSprite probe-div branch (append + getComputedStyle).
    // jsdom does not resolve the class stylesheet, so no sprite is found and
    // no span is painted — but the branch must run without throwing.
    const author = makeAuthorIcon({ bg: "none" });
    const derived = buildMarkerIcon({
      author,
      glyph: "circle",
      markerColor: "#436978",
      markerColorOpacity: 50,
    }) as any;
    const div = derived.createIcon();
    expect(div.querySelector(".foliplus-marker-chassis")).toBeNull();
  });
  it("removes the probe div even when getComputedStyle throws (try/finally)", () => {
    // The probe-div branch attaches a probe to the body, then reads its
    // computed background. If getComputedStyle throws (a hostile or broken
    // CSS environment), the try/finally must still remove the probe — the
    // live document is never left with a stray hidden div.
    const author = makeAuthorIcon({ bg: "none" });
    const spy = vi.spyOn(window, "getComputedStyle").mockImplementation(() => {
      throw new Error("computed style unavailable");
    });
    try {
      const derived = buildMarkerIcon({
        author,
        glyph: "circle",
        markerColor: "#436978",
        markerColorOpacity: 50,
      }) as any;
      const div = derived.createIcon();
      expect(div.querySelector(".foliplus-marker-chassis")).toBeNull();
    } finally {
      spy.mockRestore();
    }
    // The probe div appended to body must be gone.
    const stray = Array.from(document.body.children).filter(
      el =>
        el.className === "awesome-marker-icon-preset awesome-marker" &&
        (el as HTMLElement).style.visibility === "hidden",
    );
    expect(stray.length).toBe(0);
  });
  it("skips the probe div when the document body is unavailable", () => {
    // The probe-div branch guards on document.body (a detached/headless
    // context). With no body, readChassisSprite must return null without
    // touching getComputedStyle — no throw, no span.
    const author = makeAuthorIcon({ bg: "none" });
    const body = document.body;
    Object.defineProperty(document, "body", { value: null, configurable: true });
    try {
      const derived = buildMarkerIcon({
        author,
        glyph: "circle",
        markerColor: "#ffcb92",
        markerColorOpacity: 50,
      }) as any;
      const div = derived.createIcon();
      expect(div.querySelector(".foliplus-marker-chassis")).toBeNull();
    } finally {
      Object.defineProperty(document, "body", { value: body, configurable: true });
    }
  });
  it("defaults an author sprite position to 0 0 when the inline position is empty", () => {
    // The readChassisSprite fallback for a missing backgroundPosition.
    // darkred is NOT cached by earlier tests (readChassisSprite caches per preset
    // name), so this exercises the inline empty-position fallback.
    const author = makeAuthorIcon({ bgPosition: "" });
    const derived = buildMarkerIcon({
      author,
      glyph: "circle",
      markerColor: "#a23336",
      markerColorOpacity: 50,
    }) as any;
    const div = derived.createIcon();
    const span = div.querySelector(".foliplus-marker-chassis") as HTMLElement;
    expect(span).not.toBeNull();
    expect(span.style.backgroundPosition).toBe("0px 0px");
  });
  it("no chassis write adds no span even for a preset-looking hex", () => {
    const author = makeAuthorIcon();
    const derived = buildMarkerIcon({ author, glyph: "circle" }) as any;
    const div = derived.createIcon();
    expect(div.querySelector(".foliplus-marker-chassis")).toBeNull();
  });
});
describe("buildMarkerIcon", () => {
  it("derives from the author and swaps only the inner symbol", () => {
    const author = makeAuthorIcon();
    const derived = buildMarkerIcon({ author, glyph: "circle" }) as any;
    expect(derived).not.toBe(author);
    expect(Object.getPrototypeOf(derived)).toBe(author);
    const div = derived.createIcon();
    const authorDiv = author.createIcon();
    expect(div.className).toBe(authorDiv.className);
    expect(div.style.backgroundImage).toBe(authorDiv.style.backgroundImage);
    expect(div.style.backgroundPosition).toBe(authorDiv.style.backgroundPosition);
    expect(div.style.width).toBe(authorDiv.style.width);
    expect(div.style.height).toBe(authorDiv.style.height);
    const glyphEl = div.querySelector(".foliplus-marker-glyph") as HTMLElement;
    expect(glyphEl).not.toBeNull();
    expect(glyphEl.className).toContain("fa-solid");
    expect(glyphEl.className).toContain("fa-circle");
    expect(div.innerHTML).not.toContain("fa-map-marker");
    expect(!!derived.createShadow?.()).toBe(!!author.createShadow?.());
  });

  it("returns null when the author chassis cannot be built", () => {
    const author = { ...makeAuthorIcon(), createIcon: vi.fn(() => null) };
    const derived = buildMarkerIcon({ author, glyph: "star" }) as any;
    expect(derived.createIcon()).toBeNull();
  });

  it("keeps the shadow absence identical when the author has none", () => {
    const author = makeAuthorIcon({ withShadow: false });
    const derived = buildMarkerIcon({ author, glyph: "star" }) as any;
    expect(derived.createShadow).toBeUndefined();
  });

  it("returns the author unchanged when it is not a Leaflet icon", () => {
    const author = { html: "raw" };
    expect(buildMarkerIcon({ author, glyph: "circle" })).toBe(author);
  });

  it("carries the author inner <i> class and color into the glyph", () => {
    // The author declares no options.iconColor, so the inner <i> inline color
    // is the fallback and must carry into the glyph.
    const author = makeAuthorIcon({ iconColor: "" });
    author.createIcon = vi.fn(() => {
      const div = document.createElement("div");
      div.className = "awesome-marker";
      div.innerHTML = '<i class="fa icon-white" style="color: rgb(255, 255, 255)"></i>';
      return div;
    });
    const derived = buildMarkerIcon({ author, glyph: "star" }) as any;
    const inner = derived.createIcon().querySelector("i");
    expect(inner.className).toContain("foliplus-marker-glyph");
    expect(inner.className).toContain("icon-white");
    expect(inner.style.color).toBe("rgb(255, 255, 255)");
  });

  it("defaults the glyph color to white when the author has none", () => {
    const author = makeAuthorIcon({ iconColor: "" });
    const derived = buildMarkerIcon({ author, glyph: "star" }) as any;
    expect(derived.createIcon().querySelector("i")?.style.color).toBe(
      "rgb(255, 255, 255)",
    );
  });

  it("uses the author iconColor when the inner <i> declares no inline color", () => {
    // The author declares options.iconColor (the glyph-color face on options)
    // with NO inline style on the inner <i>. The derive must read that declared
    // glyph color, not fall through to white — otherwise Reset/derive loses an
    // awesome-markers-only author paint.
    const author = makeAuthorIcon({ iconColor: "red" });
    author.createIcon = vi.fn(() => {
      const div = document.createElement("div");
      div.className = "awesome-marker";
      div.innerHTML = '<i class="fa fa-map-marker"></i>';
      return div;
    });
    const derived = buildMarkerIcon({ author, glyph: "star" }) as any;
    const inner = derived.createIcon().querySelector("i");
    expect(inner.style.color).toBe("red");
  });

  it("prefers the author inner inline color over the declared iconColor", () => {
    // The inner <i> inline color is the author's actual painted glyph (the
    // same paint the author's createIcon produced) and WINS over a declared
    // options.iconColor — the derive must reproduce the author's real glyph,
    // not an option the author may have set but never painted.
    const author = makeAuthorIcon({ iconColor: "blue" });
    author.createIcon = vi.fn(() => {
      const div = document.createElement("div");
      div.className = "awesome-marker";
      div.innerHTML = '<i class="fa icon-white" style="color: rgb(255, 0, 0)"></i>';
      return div;
    });
    const derived = buildMarkerIcon({ author, glyph: "star" }) as any;
    const inner = derived.createIcon().querySelector("i");
    expect(inner.style.color).toBe("rgb(255, 0, 0)");
  });

  it("defaults to white and no author paint when the author div has no inner <i>", () => {
    const author = makeAuthorIcon({ iconColor: "" });
    author.createIcon = vi.fn(() => {
      const div = document.createElement("div");
      div.className = "awesome-marker";
      return div;
    });
    const derived = buildMarkerIcon({ author, glyph: "star" }) as any;
    const inner = derived.createIcon().querySelector("i") as HTMLElement;
    expect(inner).not.toBeNull();
    expect(inner.className).toContain("foliplus-marker-glyph");
    expect(inner.className).toContain("fa-solid");
    expect(inner.className).not.toContain("fa ");
    expect(inner.style.color).toBe("rgb(255, 255, 255)");
  });

  it("keeps the author icon for a syntactically invalid name (no substitute glyph)", () => {
    // "nope!" is invalid syntax: resolveGlyph returns null, so the author icon
    // stays. (A valid-but-unpainted name is the availability branch's job.)
    const author = makeAuthorIcon();
    expect(buildMarkerIcon({ author, glyph: "nope!" })).toBe(author);
  });
  it("keeps the author icon and warns once when the stylesheet does not paint the glyph", () => {
    // A syntactically valid name the loaded FA CSS does not paint: honest
    // degradation to the author icon, with a single warn per name.
    (window as any).__glyphProbePainted = false;
    const author = makeAuthorIcon();
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(buildMarkerIcon({ author, glyph: "map-location-dot" })).toBe(author);
    expect(warnSpy).toHaveBeenCalledTimes(1);
    // Second encounter of the same name warns no more (cache + warned set).
    expect(buildMarkerIcon({ author, glyph: "map-location-dot" })).toBe(author);
    expect(warnSpy).toHaveBeenCalledTimes(1);
    warnSpy.mockRestore();
    (window as any).__glyphProbePainted = true;
  });

  it("takes a Leaflet default icon down a dedicated divIcon branch", () => {
    const author = makeDefaultIconAuthor();
    const derived = buildMarkerIcon({ author, glyph: "map-pin" }) as any;
    expect(derived).toBeInstanceOf((window.L as any).DivIcon);
    expect(derived.options).toMatchObject({
      className: "foliplus-marker-default",
      iconSize: [25, 41],
      iconAnchor: [12, 41],
    });
    expect(derived.options.html).toContain("foliplus-marker-glyph");
    expect(derived.options.html).toContain("fa-solid");
    expect(derived.options.html).toContain("fa-map-pin");
  });
  it("scales the div-icon box and anchor by a declared icon_size", () => {
    // The author-declared icon pixel size is a WHOLE-ICON scale: the built-in
    // 25x41 box and its [12,41] anchor grow by one factor so the pin tip stays
    // pinned. A declared size that is ignored would render the built-in box.
    const author = makeDefaultIconAuthor();
    const derived = buildMarkerIcon({ author, glyph: "map-pin", iconSize: 50 }) as any;
    expect(derived.options.iconSize).toEqual([50, 82]);
    expect(derived.options.iconAnchor).toEqual([25, 82]);
  });

  it("leaves the built-in box untouched when no icon_size is declared", () => {
    // The pure-additive contract: a layer that declares no icon_size renders
    // at the built-in 25x41 / [12,41], byte-identical to before the channel.
    const author = makeDefaultIconAuthor();
    const derived = buildMarkerIcon({ author, glyph: "map-pin" }) as any;
    expect(derived.options.iconSize).toEqual([25, 41]);
    expect(derived.options.iconAnchor).toEqual([12, 41]);
  });
  it("is a no-op when the declared icon_size equals the built-in 25", () => {
    // The declared-size boundary: a size equal to the built-in width scales by
    // exactly 1, so the box and anchor round back to the built-in 25x41 /
    // [12,41]. A branch that rescaled unconditionally would drift the anchor
    // (round(12.5) vs floor(12.5)) even at scale 1.
    const author = makeDefaultIconAuthor();
    const derived = buildMarkerIcon({ author, glyph: "map-pin", iconSize: 25 }) as any;
    expect(derived.options.iconSize).toEqual([25, 41]);
    expect(derived.options.iconAnchor).toEqual([12, 41]);
  });

  it("falls back to the built-in box for an invalid icon_size (0 / negative / NaN)", () => {
    // A declared size that cannot scale (0, negative, NaN) degrades to the
    // built-in 25x41 / [12,41] rather than producing a zero or NaN box that
    // would drop the glyph below the point. Deleting the guard in scaleBox
    // makes every one of these produce a degenerate box and turns this red.
    const author = makeDefaultIconAuthor();
    for (const bad of [0, -5, Number.NaN]) {
      const derived = buildMarkerIcon({
        author,
        glyph: "map-pin",
        iconSize: bad,
      }) as any;
      expect(derived.options.iconSize, String(bad)).toEqual([25, 41]);
      expect(derived.options.iconAnchor, String(bad)).toEqual([12, 41]);
    }
  });

  it("scales the awesome-markers chassis by one uniform transform (and skips it when invalid)", () => {
    // The sprite path never recomputes background geometry: it scales the WHOLE
    // rendered chassis by one uniform transform on an INNER wrapper, so the
    // sprite stays pixel-identical internally and only the drawn size changes.
    // Leaflet overwrites the OUTER div's transform when it positions the marker
    // after setIcon, so the scale must live on the inner wrapper — the outer
    // box is sized to the scaled iconSize/anchor (the Leaflet-positioned frame).
    // An invalid declared size must leave the chassis untouched (no-op).
    // Deleting the applyDeclaredIconScale call (or its guard) turns both halves
    // of this test red.
    const scaled = buildMarkerIcon({
      author: makeAuthorIcon(),
      glyph: "star",
      iconSize: 50,
    }) as any;
    // The fixture author's base is [36,46] / [18,46], so the scale factor is
    // measured from the ACTUAL path's geometry (a hard-coded BASE_WIDTH would
    // mis-scale this sprite path — the defect this test pins).
    const baseW = 36;
    const baseH = 46;
    const scale = 50 / baseW;
    const scaledDiv = scaled.createIcon() as HTMLElement;
    // The outer box is the Leaflet-positioned frame: sized to the scaled
    // iconSize/anchor (width/height inline, margin by the anchor).
    expect(scaledDiv.style.width).toBe("50px");
    expect(scaledDiv.style.height).toBe("64px");
    // The scale lives on the inner wrapper, anchored at the pin tip.
    const inner = scaledDiv.firstElementChild as HTMLElement;
    expect(inner).toBeTruthy();
    // Dedicated vocabulary class (P3 item 5): CSS/tests find the scale
    // wrapper by class, not by structural outer-to-inner lookup.
    expect(inner.classList.contains("foliplus-marker-scale-wrapper")).toBe(true);
    // jsdom normalises the origin to "0px 0px" (a browser reads it the same).
    expect(inner.style.transformOrigin).toBe("0px 0px");
    // jsdom normalises the transform to 5 decimal places; parse the factor
    // and compare approximately (a browser computes the exact ratio).
    const m = /scale\(([-\d.]+)\)/.exec(inner.style.transform);
    expect(m, inner.style.transform).toBeTruthy();
    expect(Number(m![1])).toBeCloseTo(scale, 5);
    expect(inner.style.width).toBe(`${baseW}px`);
    expect(inner.style.height).toBe(`${baseH}px`);

    for (const bad of [0, -5, Number.NaN]) {
      const untouched = buildMarkerIcon({
        author: makeAuthorIcon(),
        glyph: "star",
        iconSize: bad,
      }) as any;
      const div = untouched.createIcon() as HTMLElement;
      // No inner scale wrapper, no scale — the chassis renders author-identical
      // (the glyph <i> is the author's own child, never a scaled wrapper).
      const wrapper = Array.from(div.children).find(
        el => el instanceof HTMLElement && /^scale\(/.test(el.style.transform),
      );
      expect(wrapper, String(bad)).toBeUndefined();
    }
  });
  it("paints the applied glyph under the panel prefix when no author family wins (render path)", () => {
    // The control knob (coerced) reaches the build: the applied glyph renders
    // under the coerced panel family, never the hardcoded fa-solid.
    const author = makeAuthorIcon();
    const derived = buildMarkerIcon({
      author,
      glyph: "star",
      prefix: "fa-regular",
    }) as any;
    const inner = derived.createIcon().querySelector("i") as HTMLElement;
    expect(inner.className).toContain("fa-regular");
    expect(inner.className).toContain("fa-star");
    expect(inner.className).not.toContain("fa-solid");
  });

  it("renders the author family verbatim when the author declares a non-table prefix (render path)", () => {
    // An author who writes prefix="fas" (a real family outside GLYPH_PREFIXES)
    // must be painted as fas — the author intent is not coerced away.
    const author = makeAuthorIcon();
    const derived = buildMarkerIcon({ author, glyph: "star", prefix: "fas" }) as any;
    const inner = derived.createIcon().querySelector("i") as HTMLElement;
    expect(inner.className).toContain("fas");
    expect(inner.className).toContain("fa-star");
    expect(inner.className).not.toContain("fa-solid");
  });
});
it("paints a user color and opacity on the default-icon divIcon branch", () => {
  const author = makeDefaultIconAuthor();
  const derived = buildMarkerIcon({
    author,
    glyph: "star",
    color: "#ff0000",
    opacity: 50,
  }) as any;
  expect(derived).toBeInstanceOf((window.L as any).DivIcon);
  // The style string carries the composed rgba paint.
  expect(derived.options.html).toContain("color:rgba(255, 0, 0, 0.5)");
});
it("paints a default-icon author white when the user sets no color", () => {
  const author = makeDefaultIconAuthor();
  const derived = buildMarkerIcon({ author, glyph: "map-pin" }) as any;
  expect(derived).toBeInstanceOf((window.L as any).DivIcon);
  // No user color, no opacity — the default-icon branch paints the glyph
  // white (the same default the derive path uses), never an empty style.
  expect(derived.options.html).toContain("color:#fff");
});

it("paints a user color at the user's opacity", () => {
  const author = makeAuthorIcon({ iconColor: "" });
  const derived = buildMarkerIcon({
    author,
    glyph: "star",
    color: "#ff0000",
    opacity: 50,
  }) as any;
  expect(derived.createIcon().querySelector("i")?.style.color).toBe(
    "rgba(255, 0, 0, 0.5)",
  );
});
it("paints a user color opaque by default", () => {
  const author = makeAuthorIcon({ iconColor: "" });
  const derived = buildMarkerIcon({ author, glyph: "star", color: "#12abef" }) as any;
  // jsdom normalizes the inline style color to rgb().
  expect(derived.createIcon().querySelector("i")?.style.color).toBe(
    "rgb(18, 171, 239)",
  );
});
it("keeps the author's translucent alpha when only the color is re-derived", () => {
  // The author's inner <i> paints rgba(0, 255, 0, 0.4) inline; re-deriving
  // the glyph (no user color/opacity) must carry that alpha, not reset to 1.
  const author = makeAuthorIcon({ iconColor: "" });
  author.createIcon = vi.fn(() => {
    const div = document.createElement("div");
    div.className = "awesome-marker";
    div.innerHTML =
      '<i class="fa fa-map-marker" style="color: rgba(0, 255, 0, 0.4)"></i>';
    return div;
  });
  const derived = buildMarkerIcon({ author, glyph: "star" }) as any;
  expect(derived.createIcon().querySelector("i")?.style.color).toBe(
    "rgba(0, 255, 0, 0.4)",
  );
});
it("paints a user color at opacity 0 as fully transparent", () => {
  const author = makeAuthorIcon({ iconColor: "" });
  const derived = buildMarkerIcon({
    author,
    glyph: "star",
    color: "#0000ff",
    opacity: 0,
  }) as any;
  expect(derived.createIcon().querySelector("i")?.style.color).toBe(
    "rgba(0, 0, 255, 0)",
  );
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
    (window as any).__glyphProbePainted = true;
    expect(glyphAvailable("star")).toBe(true);
    // Flip to "none" for a fresh name: the stylesheet does not paint it.
    (window as any).__glyphProbePainted = false;
    expect(glyphAvailable("nonexistent")).toBe(false);
  });
  it("reports unavailable when there is no document (Leaflet-free DOM)", () => {
    // The no-document branch of glyphAvailable — a non-browser context has no
    // stylesheet to probe, so every name is unavailable. vi.stubGlobal
    // handles jsdom's getter-only document property.
    vi.stubGlobal("document", undefined);
    try {
      expect(glyphAvailable("no-doc-probe")).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it("caches a probe result so a second read never re-queries", () => {
    const spy = vi.mocked(window.getComputedStyle);
    (window as any).__glyphProbePainted = true;
    glyphAvailable("cached-star");
    const callsAfterFirst = spy.mock.calls.length;
    glyphAvailable("cached-star");
    expect(spy.mock.calls.length).toBe(callsAfterFirst);
  });
  it("keeps the 40-slot shortcut grid", () => {
    expect(PICKER_GLYPHS).toContain("star");
    expect(PICKER_GLYPHS.length).toBe(40);
  });
});

describe("icon replay handlers (setLeafIcon post-build dispatch)", () => {
  it("fires every registered handler after setLeafIcon and supports unregister", () => {
    const leaf = makeMarker();
    const seen: unknown[] = [];
    const handler = (l: unknown) => seen.push(l);
    registerIconReplay(handler);
    // applyIconToLeaves walks a group and calls setLeafIcon per marker.
    applyIconToLeaves(makeMarkerGroup(leaf), "star");
    expect(seen).toContain(leaf);
    unregisterIconReplay(handler);
    const before = seen.length;
    applyIconToLeaves(makeMarkerGroup(leaf), "star");
    expect(seen.length).toBe(before);
  });

  it("a rebuilt element loses the class unless a handler re-applies it (kill-test contract)", () => {
    // The contract the filter-hidden PR pins: after setLeafIcon swaps the
    // element, a registered handler must be able to re-apply the hidden
    // class, because Leaflet's rebuilt element starts classless.
    let iconEl: HTMLElement | null = null;
    const leaf: any = {
      options: {},
      getElement: () => iconEl,
      setIcon: vi.fn((next: unknown) => {
        leaf.options.icon = next;
        iconEl =
          typeof (next as { createIcon?: unknown })?.createIcon === "function"
            ? (next as { createIcon: () => HTMLElement }).createIcon()
            : document.createElement("div");
        return leaf;
      }),
    };
    const rebuilt: HTMLElement[] = [];
    const handler = (l: unknown) => {
      const el = (l as { getElement?: () => HTMLElement }).getElement?.();
      if (el) rebuilt.push(el);
    };
    registerIconReplay(handler);
    applyIconToLeaves(makeMarkerGroup(leaf), "star");
    unregisterIconReplay(handler);
    expect(rebuilt.length).toBe(1);
    // The rebuilt element is a fresh node (not the one setIcon started with)
    // and the handler saw it — so it can re-apply the class there.
    expect(rebuilt[0]).toBe(iconEl);
  });
});

// ── Non-glyph icon sources (task #1181 / P1 slice): a user URL and an
// authorized divIcon className. These render WHOLE icons (not a glyph swap
// inside the author's chassis), so applyIconToLeaves routes them through
// buildUrlIcon / buildDivIconClassIcon and the leaf's setIcon receives a
// different shape than the derive path produces.

describe("applyIconToLeaves — url source", () => {
  // buildUrlIcon does `new L.Icon(...)`, so the shared beforeEach's plain
  // object stub is not enough here — give the url tests a constructable class.
  beforeEach(() => {
    (window.L as any).Icon = class {
      options: any;
      constructor(opts: any) {
        this.options = { ...opts };
      }
    };
  });

  it("sets a native L.Icon whose iconUrl is the user URL with lazy/async", () => {
    const author = makeAuthorIcon();
    const leaf = makeMarker(author);
    applyIconToLeaves(makeMarkerGroup(leaf), "star", undefined, undefined, undefined, {
      kind: "url",
      value: "https://example.com/a.png",
    });
    const icon: any = leaf.options.icon;
    expect(icon).not.toBe(author);
    expect(icon.options.iconUrl).toBe("https://example.com/a.png");
    expect(icon.options.loading).toBe("lazy");
    expect(icon.options.decoding).toBe("async");
  });

  it("createIcon delegates to the author chassis when the L stub has no _createImg", () => {
    const author = makeAuthorIcon();
    const leaf = makeMarker(author);
    applyIconToLeaves(makeMarkerGroup(leaf), "star", undefined, undefined, undefined, {
      kind: "url",
      value: "https://example.com/b.png",
    });
    const icon: any = leaf.options.icon;
    // The jsdom L stub carries no _createImg, so createIcon falls through to
    // the author's own chassis build (a div here) — the URL icon is still a
    // real L.Icon carrying the URL; only the element factory differs.
    const el: HTMLElement = icon.createIcon();
    expect(el).not.toBeNull();
    expect(icon.options.iconUrl).toBe("https://example.com/b.png");
  });

  it("an onerror degrades honestly to the author icon (never a fabricated divIcon)", () => {
    // Give the L stub a _createImg so the error-handler branch is built.
    const author = makeAuthorIcon();
    const leaf = makeMarker(author);
    (window.L as any).Icon = class {
      options: any;
      constructor(opts: any) {
        this.options = opts;
      }
      _createImg() {
        return document.createElement("img");
      }
      _setIconStyles() {}
    };
    applyIconToLeaves(makeMarkerGroup(leaf), "star", undefined, undefined, undefined, {
      kind: "url",
      value: "https://example.com/broken.png",
    });
    // The author's own createIcon is the honest fallback; spy it BEFORE the
    // write so buildUrlIcon captures the spy (authorCreate = author.createIcon
    // at construction time), then assert onerror invoked it (and did NOT
    // build a fabricated divIcon).
    const authorCreateSpy = vi.fn(() => document.createElement("div"));
    author.createIcon = authorCreateSpy;
    applyIconToLeaves(makeMarkerGroup(leaf), "star", undefined, undefined, undefined, {
      kind: "url",
      value: "https://example.com/broken.png",
    });
    const icon: any = leaf.options.icon;
    const img: HTMLImageElement = icon.createIcon();
    expect(img.tagName).toBe("IMG");
    expect(img.src).toBe("https://example.com/broken.png");
    // Mount the img so the onerror fallback has a parentNode to swap into.
    const host = document.createElement("div");
    host.appendChild(img);
    img.onerror?.(new Event("error"));
    expect(authorCreateSpy).toHaveBeenCalled();
    expect(host.contains(img)).toBe(false);
  });
});

describe("applyIconToLeaves — url source fallback", () => {
  // line 235: when _createImg AND authorCreate are BOTH absent the create
  // falls to () => document.createElement("img"). Stub L.Icon without
  // _createImg and a bare author (no createIcon) to reach it.
  beforeEach(() => {
    (window.L as any).Icon = class {
      options: any;
      constructor(opts: any) {
        this.options = { ...opts };
      }
      _setIconStyles() {}
    };
    (window.L as any).Icon.Default = class {};
    (window.L as any).DivIcon = class {
      constructor(public options: any) {}
    };
    (window.L as any).divIcon = vi.fn((o: any) => new (window.L as any).DivIcon(o));
  });

  it("uses document.createElement as the img factory when no _createImg/authorCreate exist", () => {
    const leaf: any = {
      feature: { properties: {} },
      options: {},
      setIcon: vi.fn(),
      getElement: () => document.createElement("div"),
    };
    const layer = { options: {}, eachLayer: vi.fn((fn: (l: any) => void) => fn(leaf)) };
    applyIconToLeaves(layer, "star", undefined, undefined, undefined, {
      kind: "url",
      value: "https://example.com/fallback.png",
    });
    expect(leaf.setIcon).toHaveBeenCalled();
    const icon = leaf.setIcon.mock.calls[0][0];
    expect(icon.options.iconUrl).toBe("https://example.com/fallback.png");
  });

  it("createIcon returns a plain <img> from the document.createElement fallback", () => {
    // Covers markerIcon/build.ts:83 — the create arm when neither _createImg nor
    // authorCreate is a function. The derived icon replaced the leaf's icon
    // (setIcon was called with it); call its createIcon to hit the arm and
    // assert it yields an IMG element.
    const leaf: any = {
      feature: { properties: {} },
      options: {},
      setIcon: vi.fn(),
      getElement: () => document.createElement("div"),
    };
    const layer = { options: {}, eachLayer: vi.fn((fn: (l: any) => void) => fn(leaf)) };
    applyIconToLeaves(layer, "star", undefined, undefined, undefined, {
      kind: "url",
      value: "https://example.com/fallback2.png",
    });
    const icon = leaf.setIcon.mock.calls[0][0] as { createIcon: () => HTMLElement };
    const el = icon.createIcon();
    expect(el.tagName).toBe("IMG");
  });
});

describe("applyIconToLeaves — divicon-class source", () => {
  it("a whitelisted shape renders a divIcon carrying that className", () => {
    const leaf = makeMarker(makeAuthorIcon());
    applyIconToLeaves(makeMarkerGroup(leaf), "star", undefined, undefined, undefined, {
      kind: "divicon-class",
      value: "pin",
    });
    expect(window.L.divIcon).toHaveBeenCalled();
    const opts = (window.L.divIcon as any).mock.calls[0][0];
    expect(opts.className).toBe("foliplus-shape-pin");
    expect(typeof opts.html).toBe("string");
    expect(opts.html).toContain("foliplus-marker-glyph");
  });

  it("a non-whitelisted shape keeps the author icon (never an arbitrary class)", () => {
    const author = makeAuthorIcon();
    const leaf = makeMarker(author);
    applyIconToLeaves(makeMarkerGroup(leaf), "star", undefined, undefined, undefined, {
      kind: "divicon-class",
      value: "not-a-shape",
    });
    expect(window.L.divIcon).not.toHaveBeenCalled();
    expect(leaf.options.icon).toBe(author);
  });

  it("the color and opacity land in the glyph's inline paint", () => {
    const leaf = makeMarker(makeAuthorIcon());
    applyIconToLeaves(makeMarkerGroup(leaf), "star", "#ff0000", 50, undefined, {
      kind: "divicon-class",
      value: "square",
    });
    const opts = (window.L.divIcon as any).mock.calls[0][0];
    expect(opts.className).toBe("foliplus-shape-square");
    expect(opts.html).toContain("color:");
    // composeColorAlpha(#ff0000, 50) -> rgba with 0.5 alpha.
    expect(opts.html).toMatch(/rgba\(255,\s*0,\s*0,\s*0\.5\)/);
  });
});

describe("applyIconToLeaves — url onerror degradation edge arms", () => {
  // The onerror handler inside buildUrlIcon has three decision points that
  // codecov counts as branch partials unless each side is exercised:
  //   authorCreate ? ... : null          (L218)
  //   fresh && img.parentNode ? ...      (L221)
  //   typeof icon._setIconStyles === fn  (L228)
  // The main url describe covers authorCreate-present + fresh&&parentNode-true
  // + _setIconStyles-present. These tests cover the remaining sides.

  it("onerror with no authorCreate leaves the broken img in place", () => {
    // authorCreate null arm (L218 false) + fresh=null (L221 left-false):
    // nothing replaces the img; the browser shows its own broken-image state.
    (window.L as any).Icon = class {
      options: any;
      constructor(opts: any) {
        this.options = opts;
      }
      _createImg() {
        return document.createElement("img");
      }
      _setIconStyles() {}
    };
    const author: any = {}; // no createIcon -> authorCreate undefined
    const leaf = makeMarker(author);
    applyIconToLeaves(makeMarkerGroup(leaf), "star", undefined, undefined, undefined, {
      kind: "url",
      value: "https://example.com/broken2.png",
    });
    const icon: any = leaf.options.icon;
    const img: HTMLImageElement = icon.createIcon();
    const host = document.createElement("div");
    host.appendChild(img);
    img.onerror?.(new Event("error"));
    // No authorCreate to call; the img stays where it is.
    expect(host.contains(img)).toBe(true);
  });

  it("onerror with a detached img (no parentNode) leaves it detached", () => {
    // fresh-present but img.parentNode null arm (L221 right-false): the fresh
    // element is built but cannot be swapped in, so nothing changes.
    (window.L as any).Icon = class {
      options: any;
      constructor(opts: any) {
        this.options = opts;
      }
      _createImg() {
        return document.createElement("img");
      }
      _setIconStyles() {}
    };
    const author = makeAuthorIcon();
    const authorCreateSpy = vi.fn(() => document.createElement("div"));
    author.createIcon = authorCreateSpy;
    const leaf = makeMarker(author);
    applyIconToLeaves(makeMarkerGroup(leaf), "star", undefined, undefined, undefined, {
      kind: "url",
      value: "https://example.com/broken3.png",
    });
    const icon: any = leaf.options.icon;
    const img: HTMLImageElement = icon.createIcon();
    // Do NOT mount the img: parentNode stays null.
    img.onerror?.(new Event("error"));
    expect(authorCreateSpy).toHaveBeenCalled();
    expect(img.parentNode).toBeNull();
  });

  it("skips _setIconStyles when the L stub lacks it", () => {
    // L228 false arm: no _setIconStyles on the stub -> the call is skipped.
    (window.L as any).Icon = class {
      options: any;
      constructor(opts: any) {
        this.options = opts;
      }
      _createImg() {
        return document.createElement("img");
      }
      // no _setIconStyles
    };
    const author = makeAuthorIcon();
    const leaf = makeMarker(author);
    applyIconToLeaves(makeMarkerGroup(leaf), "star", undefined, undefined, undefined, {
      kind: "url",
      value: "https://example.com/plain.png",
    });
    const icon: any = leaf.options.icon;
    const img: HTMLImageElement = icon.createIcon();
    expect(img.tagName).toBe("IMG");
  });
});
