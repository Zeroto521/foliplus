// test/js/core/leaflet/tileSnap.transform.test.ts — own-transform aspect of
// the device-grid tile snap: scaled tiles keep their transform and are placed
// by their visible (clipped) box around any transform-origin; transforms that
// are not an axis-aligned translation/scale are left at native geometry.
import {
  makeMap,
  makeTile,
  resetSnapTest,
  screenRect,
  setRatio,
  stubSnapFrame,
} from "./tileSnap.fixture.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ensureTileSnap } from "#core/leaflet/index.js";

beforeEach(stubSnapFrame);
afterEach(resetSnapTest);

describe("ensureTileSnap: own transforms", () => {
  it("snaps an own-scaled tile's visible box at the default transform-origin", () => {
    setRatio(2.2);
    // Own transform scale 2 (a custom tile), ancestors unscaled. The default
    // transform-origin 50% 50% puts the native visible left edge at x - 128,
    // and a width change moves the box around the origin: the snap must place
    // the visible box on the grid, not just the layout box.
    const { map, elements, settle } = makeMap([makeTile(10, 20, { own: 2 })]);

    ensureTileSnap(map);
    settle();

    const rect = screenRect(elements[0]);
    const targetLeft = Math.round((10 - 128) * 2.2) / 2.2;
    expect(rect.left).toBeCloseTo(targetLeft, 3);
    // Visual width stays the native box scaled by the own transform once.
    expect(rect.width).toBeCloseTo(512, 0);
    expect(rect.width).toBeLessThan(600);
    // Both visible edges are device pixels.
    for (const v of [rect.left, rect.right]) {
      expect(Math.abs(v * 2.2 - Math.round(v * 2.2))).toBeLessThan(1e-3);
    }
  });

  it("snaps an own-scaled tile's visible box at origin 0 0", () => {
    setRatio(2.2);
    const { map, elements, settle } = makeMap([
      makeTile(10, 20, { own: 2, origin: "0 0" }),
    ]);
    ensureTileSnap(map);
    settle();

    const rect = screenRect(elements[0]);
    // Origin 0 0 keeps the visual left edge at the layout position x.
    expect(rect.left).toBeCloseTo(Math.round(10 * 2.2) / 2.2, 3);
    expect(rect.right).toBeCloseTo(Math.round((10 + 512) * 2.2) / 2.2, 3);
    expect(rect.width).toBeCloseTo(512, 0);
  });

  it("snaps an own-scaled tile at a custom percentage origin", () => {
    setRatio(2.2);
    const { map, elements, settle } = makeMap([
      makeTile(10, 20, { own: 2, origin: "25% 75%" }),
    ]);
    ensureTileSnap(map);
    settle();

    const rect = screenRect(elements[0]);
    // Origin (64, 192): the visual left edge is x + 64 * (1 - 2) = x - 64.
    expect(rect.left).toBeCloseTo(Math.round((10 - 64) * 2.2) / 2.2, 3);
    expect(rect.right).toBeCloseTo(Math.round((10 - 64 + 512) * 2.2) / 2.2, 3);
  });

  it("snaps an own-scaled tile at a px origin and with keyword origins", () => {
    setRatio(2.2);
    // A px origin does not move with the box's width, unlike a percentage one;
    // the pass-3 re-read places the visible edge for both forms.
    const { map, elements, settle } = makeMap([
      makeTile(10, 20, { own: 2, origin: "10px 20px" }),
      makeTile(300, 20, { own: 0.5, origin: "left top" }),
    ]);
    ensureTileSnap(map);
    settle();

    const pxOrigin = screenRect(elements[0]);
    // Origin (10, 20): the visual left edge is x + 10 * (1 - 2) = x - 10.
    expect(pxOrigin.left).toBeCloseTo(Math.round((10 - 10) * 2.2) / 2.2, 3);
    expect(pxOrigin.right).toBeCloseTo(Math.round((0 + 512) * 2.2) / 2.2, 3);
    const keyword = screenRect(elements[1]);
    expect(keyword.left).toBeCloseTo(Math.round(300 * 2.2) / 2.2, 3);
    expect(keyword.right).toBeCloseTo(Math.round((300 + 128) * 2.2) / 2.2, 3);
  });

  it("snaps an own-scaled tile with a single-value origin (y defaults to 50%)", () => {
    setRatio(2.2);
    const { map, elements, settle } = makeMap([
      makeTile(10, 20, { own: 2, origin: "10px" }),
    ]);
    ensureTileSnap(map);
    settle();

    const rect = screenRect(elements[0]);
    // x origin 10px, y origin 50% (128px): the visual left edge is x - 10.
    expect(rect.left).toBeCloseTo(Math.round(0 * 2.2) / 2.2, 3);
    expect(rect.right).toBeCloseTo(Math.round(512 * 2.2) / 2.2, 3);
  });

  it("snaps an own-scaled tile through a matrix3d transform", () => {
    setRatio(2.2);
    const { map, elements, settle } = makeMap([makeTile(0, 0)]);
    // matrix3d scale 2 about the default origin, translated to (10, 20).
    elements[0].style.transform =
      "matrix3d(2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 1, 0, 10, 20, 0, 1)";
    ensureTileSnap(map);
    settle();

    const rect = screenRect(elements[0]);
    // Visual left = 10 + 128 * (1 - 2) = -118, snapped to the device grid.
    expect(rect.left).toBeCloseTo(Math.round(-118 * 2.2) / 2.2, 3);
    expect(rect.right).toBeCloseTo(Math.round((-118 + 512) * 2.2) / 2.2, 3);
  });

  it("rewrites a pure-translation matrix transform as translate3d", () => {
    setRatio(2.2);
    const { map, elements, settle } = makeMap([makeTile(0, 0)]);
    // A tile positioned by a pure-translation matrix (as a browser normalizes
    // translate3d): the snap may rewrite it as translate3d.
    elements[0].style.transform = "matrix(1, 0, 0, 1, 10, 20)";
    ensureTileSnap(map);
    settle();

    expect(elements[0].style.transform).toMatch(/^translate3d\(/);
    const rect = screenRect(elements[0]);
    expect(rect.left).toBeCloseTo(Math.round(10 * 2.2) / 2.2, 3);
    expect(rect.right).toBeCloseTo(Math.round((10 + 256) * 2.2) / 2.2, 3);
  });

  it("treats a tile without a computed transform as positioned by its layout box", () => {
    setRatio(2.2);
    const { map, elements, settle } = makeMap([makeTile(0, 0)]);
    // No transform: the tile sits at its layout position (0, 0) and the snap
    // adds the translation it would have written for a translate3d tile.
    elements[0].style.transform = "none";
    ensureTileSnap(map);
    settle();

    const rect = screenRect(elements[0]);
    expect(elements[0].style.transform).toMatch(/^translate3d\(/);
    expect(rect.left).toBeCloseTo(0, 3);
    expect(rect.right).toBeCloseTo(Math.round(256 * 2.2) / 2.2, 3);
  });

  it("snaps an own-scaled tile at scale 0.5 without opening a gap", () => {
    setRatio(2.2);
    const { map, elements, settle } = makeMap([
      makeTile(10.3, 20.7, { own: 0.5 }),
      makeTile(10.3 + 128, 20.7, { own: 0.5 }),
    ]);
    ensureTileSnap(map);
    settle();

    const a = screenRect(elements[0]);
    const b = screenRect(elements[1]);
    expect(a.width).toBeCloseTo(128, 0);
    expect(b.width).toBeCloseTo(128, 0);
    // Adjacent own-scaled tiles share the snapped device-pixel edge.
    expect(b.left - a.right).toBeCloseTo(0, 3);
    for (const v of [a.left, a.right, b.right]) {
      expect(Math.abs(v * 2.2 - Math.round(v * 2.2))).toBeLessThan(1e-3);
    }
  });

  it("snaps an own-scaled tile's visible box at an integer effective scale", () => {
    setRatio(2);
    // Own scale 1.5 x ratio 2 = effective scale 3 (integer), but the 33% 33%
    // origin puts the native visible edges between device pixels. The integer
    // effective scale must not skip the grow/clip path for own-scaled tiles.
    const { map, elements, settle } = makeMap([
      makeTile(10.3, 20.7, { own: 1.5, origin: "33% 33%" }),
      makeTile(10.3 + 384, 20.7, { own: 1.5, origin: "33% 33%" }),
    ]);
    ensureTileSnap(map);
    settle();

    const a = screenRect(elements[0]);
    const b = screenRect(elements[1]);
    for (const v of [a.left, a.top, a.right, a.bottom, b.left, b.right]) {
      expect(Math.abs(v * 2 - Math.round(v * 2))).toBeLessThan(1e-3);
    }
    expect(a.left).toBeCloseTo(Math.round(-31.94 * 2) / 2, 3);
    expect(a.right).toBeCloseTo(Math.round(352.06 * 2) / 2, 3);
    expect(a.width).toBeCloseTo(384, 0);
    expect(b.left - a.right).toBeCloseTo(0, 3);
  });

  it("reads every resized tile's grown box before writing any margin", () => {
    setRatio(2.2);
    const { map, elements, settle } = makeMap([
      makeTile(10, 20, { own: 2 }),
      makeTile(10, 20, { own: 2 }),
    ]);
    const first = elements[0];
    let observedDuringSecondRead: string | null = null;
    let reads = 0;
    Object.defineProperty(elements[1], "getBoundingClientRect", {
      configurable: true,
      value: () => {
        reads += 1;
        // Pass 1 reads each tile once; pass 3 reads each resized tile again.
        // At that second read no margin may have been written yet.
        if (reads === 2) observedDuringSecondRead = first.style.marginLeft;
        return screenRect(elements[1]);
      },
    });
    ensureTileSnap(map);
    settle();

    expect(observedDuringSecondRead).toBe("");
    expect(first.style.marginLeft).not.toBe("");
    expect(elements[1].style.marginLeft).not.toBe("");
  });

  it("leaves a zero-scale matrix3d tile transform at native geometry", () => {
    setRatio(2.2);
    const { map, elements, settle } = makeMap([makeTile(10, 20)]);
    elements[0].style.transform =
      "matrix3d(0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 10, 20, 0, 1)";
    ensureTileSnap(map);
    settle();

    // A zero-scale transform is neither a translation nor a positive scale:
    // it is not rewritten and gets no margins or clip.
    expect(elements[0].style.transform).toBe(
      "matrix3d(0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 10, 20, 0, 1)",
    );
    expect(elements[0].style.marginLeft).toBe("");
    expect(elements[0].style.marginTop).toBe("");
    expect(elements[0].style.clipPath).toBe("");
  });

  it("leaves a zero-scale matrix tile transform at native geometry", () => {
    setRatio(2.2);
    const { map, elements, settle } = makeMap([makeTile(10, 20)]);
    elements[0].style.transform = "matrix(0, 0, 0, 0, 10, 20)";
    ensureTileSnap(map);
    settle();

    expect(elements[0].style.transform).toBe("matrix(0, 0, 0, 0, 10, 20)");
    expect(elements[0].style.marginLeft).toBe("");
    expect(elements[0].style.marginTop).toBe("");
    expect(elements[0].style.clipPath).toBe("");
  });

  it("does not rewrite a rotation into a translation", () => {
    setRatio(2.2);
    const { map, elements, settle } = makeMap([makeTile(10, 20)]);
    ensureTileSnap(map);
    settle();
    expect(elements[0].style.transform).toMatch(/^translate3d\(/);

    // A 45 degree rotation is a non-pure-translate matrix: its rotation must
    // survive the snap (the old isPureTranslate check only looked at scale and
    // rewrote it to translate3d, dropping the rotation).
    elements[0].style.transform =
      "matrix(0.70710678, 0.70710678, -0.70710678, 0.70710678, 10, 20)";
    // jsdom normalizes the numbers when the inline style is set.
    const rotated = elements[0].style.transform;
    settle();

    expect(elements[0].style.transform).toBe(rotated);
    expect(elements[0].style.marginLeft).toBe("");
    expect(elements[0].style.marginTop).toBe("");
    expect(elements[0].style.clipPath).toBe("");
  });

  it("leaves a skew transform and a perspective transform at native geometry", () => {
    setRatio(2.2);
    const skew = "matrix(1, 0, 0.5, 1, 10, 20)";
    const perspective =
      "matrix3d(1, 0, 0, 0.001, 0, 1, 0, 0, 0, 0, 1, 0, 10, 20, 0, 1)";
    const { map, elements, settle } = makeMap([makeTile(10, 20), makeTile(10, 20)]);
    elements[0].style.transform = skew;
    elements[1].style.transform = perspective;
    ensureTileSnap(map);
    settle();

    expect(elements[0].style.transform).toBe(skew);
    expect(elements[1].style.transform).toBe(perspective);
    for (const el of elements) {
      expect(el.style.marginLeft).toBe("");
      expect(el.style.marginTop).toBe("");
      expect(el.style.clipPath).toBe("");
    }
  });

  it("leaves an unrecognized transform string at native geometry", () => {
    setRatio(2.2);
    const { map, elements, settle } = makeMap([makeTile(10, 20)]);
    ensureTileSnap(map);
    settle();

    // A transform string the parser cannot read (jsdom keeps the raw function)
    // is left untouched instead of being rewritten.
    elements[0].style.transform = "rotate(45deg)";
    settle();

    expect(elements[0].style.transform).toBe("rotate(45deg)");
    expect(elements[0].style.marginLeft).toBe("");
    expect(elements[0].style.marginTop).toBe("");
    expect(elements[0].style.clipPath).toBe("");
  });

  it("leaves malformed matrix and translate3d transforms at native geometry", () => {
    setRatio(2.2);
    const { map, elements, settle } = makeMap([makeTile(10, 20), makeTile(10, 20)]);
    // jsdom rejects malformed inline transform values, so feed them through
    // the computed style the parser reads: a matrix() with five components and
    // a translate3d() with a non-numeric component must be rejected, not
    // rewritten or resized.
    const malformed = ["matrix(1, 0, 0, 1, 10)", "translate3d(10px, auto, 0)"];
    const real = window.getComputedStyle;
    vi.spyOn(window, "getComputedStyle").mockImplementation((el: Element) => {
      const base = real.call(window, el);
      const index = elements.indexOf(el as HTMLDivElement);
      if (index === -1) return base;
      return {
        transform: malformed[index],
        transformOrigin: base.transformOrigin,
      } as CSSStyleDeclaration;
    });
    ensureTileSnap(map);
    settle();

    for (const el of elements) {
      expect(el.style.transform).toMatch(/^translate3d\(/);
      expect(el.style.marginLeft).toBe("");
      expect(el.style.marginTop).toBe("");
      expect(el.style.clipPath).toBe("");
      expect(el.style.width).toBe("256px");
    }
  });

  it("leaves rotateX and rotateY matrix3d transforms at native geometry", () => {
    setRatio(2.2);
    // Computed matrices of rotateX(45deg) and rotateY(45deg): the perspective
    // row is zero, but the z row/column is not the identity, so these are 3D
    // transforms, not diagonal 2D scales. The old parser read m[0], m[1], m[4],
    // m[5] and resized/clipped them; they must stay untouched.
    const rotateX =
      "matrix3d(1, 0, 0, 0, 0, 0.70710678, 0.70710678, 0, 0, -0.70710678, 0.70710678, 0, 10, 20, 0, 1)";
    const rotateY =
      "matrix3d(0.70710678, 0, -0.70710678, 0, 0, 1, 0, 0, 0.70710678, 0, 0.70710678, 0, 10, 20, 0, 1)";
    const { map, elements, settle } = makeMap([makeTile(10, 20), makeTile(10, 20)]);
    elements[0].style.transform = rotateX;
    elements[1].style.transform = rotateY;
    // jsdom normalizes the numbers when the inline style is set.
    const storedX = elements[0].style.transform;
    const storedY = elements[1].style.transform;
    ensureTileSnap(map);
    settle();

    expect(elements[0].style.transform).toBe(storedX);
    expect(elements[1].style.transform).toBe(storedY);
    for (const el of elements) {
      expect(el.style.marginLeft).toBe("");
      expect(el.style.marginTop).toBe("");
      expect(el.style.clipPath).toBe("");
      expect(el.style.width).toBe("256px");
    }
  });

  it("keeps a rotation appended to a snapped tile's transform", () => {
    setRatio(2.2);
    const { map, elements, settle } = makeMap([makeTile(10.3, 20.7)]);
    ensureTileSnap(map);
    settle();
    expect(elements[0].style.transform).toMatch(/^translate3d\(/);

    // An external rotation appended to the snap's own translation keeps the
    // translation unchanged. Comparing only the translation would restore the
    // stale native transform and drop the rotation; the whole inline string
    // is compared instead, so the rotation is adopted as the native transform
    // and left alone (it is not a 2D scale).
    elements[0].style.transform += " rotate(45deg)";
    const rotated = elements[0].style.transform;
    settle();

    expect(elements[0].style.transform).toBe(rotated);
    expect(elements[0].style.marginLeft).toBe("");
    expect(elements[0].style.marginTop).toBe("");
    expect(elements[0].style.clipPath).toBe("");
    expect(elements[0].style.width).toBe("256px");
  });
});
