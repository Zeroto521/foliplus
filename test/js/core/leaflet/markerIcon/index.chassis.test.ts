// test/js/core/leaflet/markerIcon/index.chassis.test.ts
// markerIcon/chassis aspect: the sprite face geometry copied onto the chassis span.
import { makeAuthorIcon } from "#test/control/LayerControl/ui/fixture.js";
import { setupMarkerIconDom, teardownMarkerIconDom } from "./markerIcon.fixture.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildMarkerIcon } from "#core/leaflet/index.js";

beforeEach(setupMarkerIconDom);
afterEach(teardownMarkerIconDom);

/** Answer every computed-style read with one chassis sprite, the way the
 *  awesome-markers stylesheet answers the offscreen probe. */
const withSprite = (sprite: { url: string; position: string; size: string }) => {
  const real = window.getComputedStyle;
  vi.spyOn(window, "getComputedStyle").mockImplementation(
    () =>
      ({
        backgroundImage: sprite.url,
        backgroundPosition: sprite.position,
        backgroundSize: sprite.size,
      }) as unknown as CSSStyleDeclaration,
  );
  return () => real;
};

describe("chassis span face geometry", () => {
  it("copies background-size onto a preset span", () => {
    // A HiDPI stylesheet swaps in an @2x sheet and pins background-size to the
    // 1x box. The span is not `.awesome-marker`, so it inherits none of that
    // media-query paint: without the size it paints the @2x sheet at its
    // intrinsic (double) size.
    const restore = withSprite({
      url: 'url("sprite.png")',
      position: "-108px 0px",
      size: "720px 46px",
    });
    try {
      const derived = buildMarkerIcon({
        author: makeAuthorIcon({ bg: "none" }),
        glyph: "circle",
        markerColor: "#f69730",
        markerColorOpacity: 50,
      }) as any;
      const span = derived
        .createIcon()
        .querySelector(".foliplus-marker-chassis") as HTMLElement;
      expect(span).not.toBeNull();
      expect(span.style.backgroundImage).toContain("url(");
      expect(span.style.backgroundSize).toBe("720px 46px");
    } finally {
      restore();
    }
  });

  it("copies mask-size onto a custom span", () => {
    const restore = withSprite({
      url: 'url("sprite.png")',
      position: "-108px 0px",
      size: "720px 46px",
    });
    try {
      const derived = buildMarkerIcon({
        author: makeAuthorIcon({ bg: "none" }),
        glyph: "circle",
        markerColor: "#ff9900",
      }) as any;
      const span = derived
        .createIcon()
        .querySelector(".foliplus-marker-chassis") as HTMLElement;
      expect(span).not.toBeNull();
      expect(span.style.maskImage).toContain("url(");
      expect(span.style.maskSize).toBe("720px 46px");
    } finally {
      restore();
    }
  });
});
