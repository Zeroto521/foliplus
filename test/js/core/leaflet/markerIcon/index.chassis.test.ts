// test/js/core/leaflet/markerIcon/index.chassis.test.ts
// markerIcon/chassis aspect: the sprite face geometry copied onto the chassis span.
import { makeAuthorIcon } from "#test/control/LayerControl/ui/fixture.js";
import {
  makeMarker,
  makeMarkerGroup,
  setupMarkerIconDom,
  teardownMarkerIconDom,
} from "./markerIcon.fixture.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyMarkerColorToLeaves, buildMarkerIcon } from "#core/leaflet/index.js";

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

  it("re-paints a mounted span with the sprite size", () => {
    // The in-place repaint clears the old face and re-derives the new one: the
    // size must be re-applied with the rest of the face geometry, or a preset
    // span would keep painting an @2x sheet at its intrinsic size.
    const restore = withSprite({
      url: 'url("sprite.png")',
      position: "-108px 0px",
      size: "720px 46px",
    });
    try {
      const marker: any = makeMarker(makeAuthorIcon({ bg: "none" }));
      marker._icon = marker.options.icon.createIcon();
      marker.setIcon = vi.fn((next: unknown) => {
        marker.options.icon = next;
        marker._icon = (next as { createIcon: () => HTMLElement }).createIcon();
        return marker;
      });
      applyMarkerColorToLeaves(makeMarkerGroup(marker), "#ff9900", "circle");
      const span = (marker._icon as HTMLElement).querySelector(
        ".foliplus-marker-chassis",
      ) as HTMLElement;
      expect(span).toBeTruthy();
      const setIconCalls = marker.setIcon.mock.calls.length;
      applyMarkerColorToLeaves(
        makeMarkerGroup(marker),
        "#38aadd",
        "circle",
        undefined,
        50,
      );
      expect(marker.setIcon).toHaveBeenCalledTimes(setIconCalls);
      expect(
        (marker._icon as HTMLElement).querySelector(".foliplus-marker-chassis"),
      ).toBe(span);
      expect(span.style.backgroundSize).toBe("720px 46px");
      // The mask face is re-derived by the same in-place write.
      applyMarkerColorToLeaves(
        makeMarkerGroup(marker),
        "#ff9900",
        "circle",
        undefined,
        50,
      );
      expect(span.style.maskSize).toBe("720px 46px");
    } finally {
      restore();
    }
  });
});
