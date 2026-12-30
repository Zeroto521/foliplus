// test/js/core/leaflet/markerIcon/markerIcon.apply.test.ts
// markerIcon/index.ts aspect: apply.
import {
  makeAuthorIcon,
  makeDefaultIconAuthor,
} from "#test/control/LayerControl/ui/fixture.js";
import {
  TestDivIcon,
  glyphProbeWindow,
  leafletOf,
  makeMarker,
  makeMarkerGroup,
  setupMarkerIconDom,
  teardownMarkerIconDom,
} from "./markerIcon.fixture.js";
import type * as L from "leaflet";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  applyIconColorToLeaves,
  applyIconToLeaves,
  applyMarkerColorToLeaves,
} from "#core/leaflet/index.js";

beforeEach(setupMarkerIconDom);
afterEach(teardownMarkerIconDom);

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

  it("falls back to the default glyph for an invalid name on a divIcon-class source", () => {
    // The one divIcon-class path: resolveGlyph rejects a non-syntax name, so
    // the shared default must paint instead of a broken class.
    const m = makeMarker(makeAuthorIcon());
    applyIconToLeaves(
      makeMarkerGroup(m),
      "not a glyph!",
      undefined,
      undefined,
      undefined,
      { kind: "divicon-class", value: "square" },
    );
    const icon = m.options.icon as { options: { html: string } };
    expect(icon.options.html).toContain("fa-circle");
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
    const div = (mA.options.icon as { createIcon: () => HTMLElement }).createIcon();
    const inner = div.querySelector("i") as HTMLElement;
    expect(inner.style.color).toBe("rgb(0, 255, 0)");
    expect(inner.className).toContain("fa-star");
  });
  it("applyIconColorToLeaves falls back to the circle glyph when none is given", () => {
    const author = makeAuthorIcon({ iconColor: "" });
    const m = makeMarker(author);
    applyIconColorToLeaves(makeMarkerGroup(m), "#00ff00", null);
    expect(m.setIcon).toHaveBeenCalledTimes(1);
    const div = (m.options.icon as { createIcon: () => HTMLElement }).createIcon();
    const inner = div.querySelector("i") as HTMLElement;
    expect(inner.className).toContain("fa-circle");
  });
});

describe("applyMarkerColorToLeaves", () => {
  it("keeps the author icon for a default chassis with a non-renderable glyph", () => {
    // buildMarkerIcon's isDefaultIcon branch: an L.Icon.Default author with a
    // non-renderable glyph (isGlyphAvailable false) must return the author icon
    // unchanged — the honest degradation, never a substituted symbol.
    glyphProbeWindow(window).__glyphProbePainted = false;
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
    const div = (m.options.icon as { createIcon: () => HTMLElement }).createIcon();
    expect(div.className).toContain("awesome-marker");
  });

  it("derives the chassis through a null author options object (?? null arm)", () => {
    // The author declares no options object at all — Object.assign inherits
    // from Object.create(null) so the markerColor write still lands.
    const author = {
      createIcon: vi.fn(() => {
        const div = document.createElement("div");
        div.className = "bare-icon";
        return div;
      }),
    };
    const m = makeMarker(author);
    applyMarkerColorToLeaves(makeMarkerGroup(m), "#d63e2a", null);
    expect(m.setIcon).toHaveBeenCalledTimes(1);
    const div = (m.options.icon as { createIcon: () => HTMLElement }).createIcon();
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
  // Marker._initIcon. A pure color/opacity write must paint that element's
  // inner nodes directly and NOT call setIcon.
  const makeMountedMarker = (icon: unknown) => {
    const m = makeMarker(icon) as ReturnType<typeof makeMarker> & {
      _icon: HTMLElement;
    };
    m._icon = (m.options.icon as { createIcon: () => HTMLElement }).createIcon();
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
    // Now a pure color write: glyph "star" is already mounted under fa-solid.
    applyIconColorToLeaves(
      makeMarkerGroup(m),
      "#00ff00",
      "star",
      undefined,
      "fa-solid",
    );
    const innerAfter = el.querySelector("i") as HTMLElement;
    // Same element reference (no rebuild), no setIcon, color applied.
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
    // face is swapped for a mask + flat color, no rebuild.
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

  it("rebuild count follows the plan's span decision", () => {
    // One table for the paint-decision contract: an in-place repaint (the span
    // survives) must add ZERO rebuilds, and only a span-dropping write may
    // rebuild. A plan that over-rebuilds turns the 0 rows red.
    const cases: [string, number, number][] = [
      ["#38aadd", 50, 0],
      ["#ff9900", 50, 0],
      ["#38aadd", 100, 1],
    ];
    for (const [hex, alpha, rebuilds] of cases) {
      const author = makeAuthorIcon({ iconColor: "blue" });
      const m = makeMountedMarker(author);
      // Mount a chassis span first (custom hex at alpha 50).
      applyMarkerColorToLeaves(makeMarkerGroup(m), "#ff9900", "star", undefined, 50);
      const before = m.setIcon.mock.calls.length;
      applyMarkerColorToLeaves(makeMarkerGroup(m), hex, "star", undefined, alpha);
      expect(m.setIcon.mock.calls.length - before, `${hex}@${alpha}`).toBe(rebuilds);
    }
  });

  it("applyMarkerColorToLeaves falls back to setIcon when no chassis span is mounted", () => {
    const author = makeAuthorIcon({ iconColor: "blue" });
    const m = makeMountedMarker(author);
    // A preset at alpha 100 to sprite class only, NO span.
    applyMarkerColorToLeaves(makeMarkerGroup(m), "#38aadd", "star");
    const setIconCalls = m.setIcon.mock.calls.length;
    // A chassis color change with no span mounted must rebuild.
    applyMarkerColorToLeaves(makeMarkerGroup(m), "#d63e2a", "star");
    expect(m.setIcon).toHaveBeenCalledTimes(setIconCalls + 1);
  });

  it("applyMarkerColorToLeaves carries the glyph family into the plan and the rebuild", () => {
    const author = makeAuthorIcon({ iconColor: "blue" });
    const m = makeMountedMarker(author);
    // Mount a chassis span under the control's regular family.
    applyMarkerColorToLeaves(
      makeMarkerGroup(m),
      "#ff9900",
      "star",
      undefined,
      50,
      "fa-regular",
    );
    const el = m._icon as HTMLElement;
    const inner = el.querySelector("i") as HTMLElement;
    expect(inner.classList.contains("fa-regular")).toBe(true);
    expect(inner.classList.contains("fa-solid")).toBe(false);
    const setIconCalls = m.setIcon.mock.calls.length;
    // The same family on the next chassis write matches the mounted glyph:
    // an in-place repaint, not a rebuild that could reset the family.
    applyMarkerColorToLeaves(
      makeMarkerGroup(m),
      "#38aadd",
      "star",
      undefined,
      50,
      "fa-regular",
    );
    expect(m.setIcon).toHaveBeenCalledTimes(setIconCalls);
    expect(
      (el.querySelector("i") as HTMLElement).classList.contains("fa-regular"),
    ).toBe(true);
  });

  it("applyMarkerColorToLeaves keeps the solid family by default", () => {
    const author = makeAuthorIcon({ iconColor: "blue" });
    const m = makeMountedMarker(author);
    applyMarkerColorToLeaves(makeMarkerGroup(m), "#ff9900", "star", undefined, 50);
    const inner = (m._icon as HTMLElement).querySelector("i") as HTMLElement;
    expect(inner.classList.contains("fa-solid")).toBe(true);
    expect(inner.classList.contains("fa-regular")).toBe(false);
  });

  it("applyIconColorToLeaves matches a mounted fa- token (no fa- prefix on the glyph name)", () => {
    const author = makeAuthorIcon({ iconColor: "blue" });
    const m = makeMountedMarker(author);
    applyIconToLeaves(makeMarkerGroup(m), "star");
    const el = m._icon as HTMLElement;
    const innerBefore = el.querySelector("i") as HTMLElement;
    expect(innerBefore.className).toContain("fa-star");
    // A color write under the panel default prefix matches the mounted fa-star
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
    // A color write that names no glyph falls back to circle and rebuilds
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

  it("rebuilds when the mounted glyph only shares a prefix with the requested one", () => {
    const author = makeAuthorIcon({ iconColor: "blue" });
    const m = makeMountedMarker(author);
    applyIconToLeaves(makeMarkerGroup(m), "circle-info");
    const setIconCalls = m.setIcon.mock.calls.length;
    // fa-circle is a strict prefix of the mounted fa-circle-info. Only an
    // exact class-token match may paint in place; a substring match would keep
    // the info glyph while the user asked for the plain circle.
    applyIconColorToLeaves(
      makeMarkerGroup(m),
      "#00ff00",
      "circle",
      undefined,
      "fa-solid",
    );
    expect(m.setIcon).toHaveBeenCalledTimes(setIconCalls + 1);
  });

  it("rebuilds when a chassis write also changes the glyph or the declared icon size", () => {
    // The in-place chassis path may not drop the rest of the same plan: a
    // changed glyph or a declared whole-icon size must rebuild instead of
    // keeping the stale mounted glyph / scale.
    const glyphAuthor = makeAuthorIcon({ iconColor: "blue" });
    const glyphMarker = makeMountedMarker(glyphAuthor);
    applyMarkerColorToLeaves(
      makeMarkerGroup(glyphMarker),
      "#ff9900",
      "star",
      undefined,
      50,
    );
    const afterMount = glyphMarker.setIcon.mock.calls.length;
    applyMarkerColorToLeaves(
      makeMarkerGroup(glyphMarker),
      "#ff9900",
      "heart",
      undefined,
      50,
    );
    expect(glyphMarker.setIcon).toHaveBeenCalledTimes(afterMount + 1);

    const sizeAuthor = makeAuthorIcon({ iconColor: "blue" });
    const sizeMarker = makeMountedMarker(sizeAuthor);
    applyMarkerColorToLeaves(
      makeMarkerGroup(sizeMarker),
      "#ff9900",
      "star",
      undefined,
      50,
    );
    const beforeSize = sizeMarker.setIcon.mock.calls.length;
    // Same paint, new declared size: the mounted span cannot show the scale.
    applyMarkerColorToLeaves(
      makeMarkerGroup(sizeMarker),
      "#ff9900",
      "star",
      undefined,
      50,
      undefined,
      48,
    );
    expect(sizeMarker.setIcon).toHaveBeenCalledTimes(beforeSize + 1);
  });

  it("re-paints a mounted span to a mask without leaving the sprite repeat behind", () => {
    const author = makeAuthorIcon({ iconColor: "blue" });
    const m = makeMountedMarker(author);
    // A preset at alpha 50 mounts a span painting the sprite as a background.
    applyMarkerColorToLeaves(makeMarkerGroup(m), "#38aadd", "star", undefined, 50);
    const span = (m._icon as HTMLElement).querySelector(
      ".foliplus-marker-chassis",
    ) as HTMLElement;
    expect(span).toBeTruthy();
    expect(span.style.backgroundRepeat).toBe("no-repeat");
    applyMarkerColorToLeaves(makeMarkerGroup(m), "#ff9900", "star", undefined, 50);
    // The mask face must not tile: the build path always sets no-repeat.
    expect(span.style.maskRepeat).toBe("no-repeat");
    expect(span.style.backgroundRepeat).toBe("");
  });
});

describe("applyIconToLeaves — url source", () => {
  // buildUrlIcon does `new L.Icon(...)`, so the shared beforeEach's plain
  // object stub is not enough here — give the url tests a constructable class.
  beforeEach(() => {
    leafletOf(window).Icon = class {
      options: Record<string, unknown> = {};
      constructor(opts?: Record<string, unknown>) {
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
    const icon = leaf.options.icon as {
      options: Record<string, unknown>;
      createIcon: () => HTMLElement & HTMLImageElement;
    };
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
    const icon = leaf.options.icon as {
      options: Record<string, unknown>;
      createIcon: () => HTMLElement & HTMLImageElement;
    };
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
    leafletOf(window).Icon = class {
      options: Record<string, unknown> = {};
      constructor(opts?: Record<string, unknown>) {
        this.options = opts ?? {};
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
    const icon = leaf.options.icon as {
      options: Record<string, unknown>;
      createIcon: () => HTMLElement & HTMLImageElement;
    };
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
    leafletOf(window).Icon = class {
      options: Record<string, unknown> = {};
      constructor(opts?: Record<string, unknown>) {
        this.options = { ...opts };
      }
      _setIconStyles() {}
    };
    leafletOf(window).Icon.Default = class {};
    leafletOf(window).DivIcon = TestDivIcon;
    leafletOf(window).divIcon = vi.fn((o?: L.DivIconOptions) => new TestDivIcon(o));
  });

  it("uses document.createElement as the img factory when no _createImg/authorCreate exist", () => {
    const leaf = {
      feature: { properties: {} },
      options: {} as Record<string, unknown>,
      setIcon: vi.fn(),
      getElement: () => document.createElement("div"),
    };
    const layer = {
      options: {},
      eachLayer: vi.fn((fn: (l: unknown) => void) => fn(leaf)),
    };
    applyIconToLeaves(layer, "star", undefined, undefined, undefined, {
      kind: "url",
      value: "https://example.com/fallback.png",
    });
    expect(leaf.setIcon).toHaveBeenCalled();
    const icon = leaf.setIcon.mock.calls[0][0] as {
      options: Record<string, unknown>;
    };
    expect(icon.options.iconUrl).toBe("https://example.com/fallback.png");
  });

  it("createIcon returns a plain <img> from the document.createElement fallback", () => {
    // Covers markerIcon/build.ts:83 — the create arm when neither _createImg nor
    // authorCreate is a function. The derived icon replaced the leaf's icon
    // (setIcon was called with it); call its createIcon to hit the arm and
    // assert it yields an IMG element.
    const leaf = {
      feature: { properties: {} },
      options: {} as Record<string, unknown>,
      setIcon: vi.fn(),
      getElement: () => document.createElement("div"),
    };
    const layer = {
      options: {},
      eachLayer: vi.fn((fn: (l: unknown) => void) => fn(leaf)),
    };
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
    const opts = vi.mocked(leafletOf(window).divIcon).mock.calls[0][0]!;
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
    const opts = vi.mocked(leafletOf(window).divIcon).mock.calls[0][0]!;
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
    leafletOf(window).Icon = class {
      options: Record<string, unknown> = {};
      constructor(opts?: Record<string, unknown>) {
        this.options = opts ?? {};
      }
      _createImg() {
        return document.createElement("img");
      }
      _setIconStyles() {}
    };
    const author = {}; // no createIcon -> authorCreate undefined
    const leaf = makeMarker(author);
    applyIconToLeaves(makeMarkerGroup(leaf), "star", undefined, undefined, undefined, {
      kind: "url",
      value: "https://example.com/broken2.png",
    });
    const icon = leaf.options.icon as {
      options: Record<string, unknown>;
      createIcon: () => HTMLElement & HTMLImageElement;
    };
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
    leafletOf(window).Icon = class {
      options: Record<string, unknown> = {};
      constructor(opts?: Record<string, unknown>) {
        this.options = opts ?? {};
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
    const icon = leaf.options.icon as {
      options: Record<string, unknown>;
      createIcon: () => HTMLElement & HTMLImageElement;
    };
    const img: HTMLImageElement = icon.createIcon();
    // Do NOT mount the img: parentNode stays null.
    img.onerror?.(new Event("error"));
    expect(authorCreateSpy).toHaveBeenCalled();
    expect(img.parentNode).toBeNull();
  });

  it("skips _setIconStyles when the L stub lacks it", () => {
    // L228 false arm: no _setIconStyles on the stub -> the call is skipped.
    leafletOf(window).Icon = class {
      options: Record<string, unknown> = {};
      constructor(opts?: Record<string, unknown>) {
        this.options = opts ?? {};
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
    const icon = leaf.options.icon as {
      options: Record<string, unknown>;
      createIcon: () => HTMLElement & HTMLImageElement;
    };
    const img: HTMLImageElement = icon.createIcon();
    expect(img.tagName).toBe("IMG");
  });
});
