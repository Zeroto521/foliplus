// test/js/core/leaflet/markerIcon/index.chassis.test.ts
// markerIcon/chassis aspect: the sprite face geometry copied onto the chassis span.
import { makeAuthorIcon } from "#test/control/LayerControl/ui/fixture.js";
import {
  makeMarker,
  makeMarkerGroup,
  paintedIconOf,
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
  vi.spyOn(window, "getComputedStyle").mockImplementation(() => {
    const style = document.createElement("div").style;
    style.backgroundImage = sprite.url;
    style.backgroundPosition = sprite.position;
    style.backgroundSize = sprite.size;
    // The glyph probe reads ::before content through the same stub; answer
    // with the painted codepoint the DOM setup stubed, so availability
    // matches the render path these cases exercise.
    style.setProperty("content", '"\\f00a"');
    return style;
  });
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
      const derived = paintedIconOf(
        buildMarkerIcon({
          author: makeAuthorIcon({ bg: "none" }),
          glyph: "circle",
          markerColor: "#f69730",
          markerColorOpacity: 50,
        }),
      );
      const span = derived.createIcon!().querySelector(
        ".foliplus-marker-chassis",
      ) as HTMLElement;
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
      const derived = paintedIconOf(
        buildMarkerIcon({
          author: makeAuthorIcon({ bg: "none" }),
          glyph: "circle",
          markerColor: "#ff9900",
        }),
      );
      const span = derived.createIcon!().querySelector(
        ".foliplus-marker-chassis",
      ) as HTMLElement;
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
      const marker = makeMarker(makeAuthorIcon({ bg: "none" }));
      marker._icon = paintedIconOf(marker.options.icon).createIcon!();
      marker.setIcon = vi.fn((next: unknown) => {
        marker.options.icon = next;
        marker._icon = paintedIconOf(next).createIcon!();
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

describe("chassis sprite cache", () => {
  const spriteStyle = {
    backgroundImage: 'url("sprite.png")',
    backgroundPosition: "-108px 0px",
    backgroundSize: "720px 46px",
  } as CSSStyleDeclaration;
  const missStyle = {
    backgroundImage: "none",
    backgroundPosition: "",
    backgroundSize: "",
  } as CSSStyleDeclaration;

  /** Run `run` with the computed style answering `style`; returns how many
   *  awesome-markers probe reads it made. */
  const withStyle = <T>(
    style: CSSStyleDeclaration,
    run: () => T,
  ): { result: T; probes: number } => {
    const spy = vi.mocked(window.getComputedStyle);
    const original = spy.getMockImplementation()!;
    let probes = 0;
    spy.mockImplementation((el: Element) => {
      if ((el as HTMLElement).className?.includes("awesome-marker-icon-")) probes += 1;
      return style;
    });
    try {
      return { result: run(), probes };
    } finally {
      spy.mockImplementation(original);
    }
  };

  /** The chassis span of one built icon, or null when the sprite read missed. */
  const chassisOf = (color: string): HTMLElement | null =>
    paintedIconOf(
      buildMarkerIcon({
        author: makeAuthorIcon({ bg: "none" }),
        glyph: "circle",
        markerColor: color,
        markerColorOpacity: 50,
      }),
    ).createIcon!().querySelector(".foliplus-marker-chassis");

  it("does not cache a stylesheet miss", () => {
    // purple: a preset no earlier test in this file reads.
    expect(withStyle(missStyle, () => chassisOf("#d252b9")).result).toBeNull();
    const retried = withStyle(spriteStyle, () => chassisOf("#d252b9"));
    expect(retried.result).not.toBeNull();
    expect(retried.result!.style.backgroundImage).toContain("url(");
  });

  it("keeps a found sprite cached", () => {
    // green: another fresh preset; two builds must probe once.
    expect(withStyle(spriteStyle, () => chassisOf("#72b026")).probes).toBe(1);
    expect(withStyle(spriteStyle, () => chassisOf("#72b026")).probes).toBe(0);
  });

  it("does not cache a throwing stylesheet read", () => {
    const spy = vi.mocked(window.getComputedStyle);
    const original = spy.getMockImplementation()!;
    try {
      spy.mockImplementation(() => {
        throw new Error("computed style unavailable");
      });
      // A broken CSS environment is a miss, not a verdict...
      expect(chassisOf("#ff91ea")).toBeNull();
      // ...so the next call with a working stylesheet still succeeds.
      spy.mockImplementation(() => spriteStyle);
      expect(chassisOf("#ff91ea")).not.toBeNull();
    } finally {
      spy.mockImplementation(original);
    }
  });
});
