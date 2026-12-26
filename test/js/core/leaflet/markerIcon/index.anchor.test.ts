// test/js/core/leaflet/markerIcon/index.anchor.test.ts
// markerIcon aspect: the horizontal 1 CSS px residual of a declared icon size.
//
// A declared icon size scales two different bases: the built-in divIcon derives
// its x anchor from half the width, while an awesome-markers sprite carries the
// author's explicit anchor. Both are floored (#2050), so either base differs
// from the exact scaled anchor by less than one CSS px, and only when the
// fractional part is >= 0.5. This matrix records the residual instead of an
// exact value snapshot, so any drift outside the 1 px band fails.
import {
  makeAuthorIcon,
  makeDefaultIconAuthor,
} from "#test/control/LayerControl/ui/fixture.js";
import {
  paintedIconOf,
  setupMarkerIconDom,
  teardownMarkerIconDom,
} from "./markerIcon.fixture.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildMarkerIcon } from "#core/leaflet/index.js";

beforeEach(setupMarkerIconDom);
afterEach(teardownMarkerIconDom);

/** The real awesome-markers geometry: a 35x45 sprite anchored at [17,42]. */
const SPRITE_BASE = { width: 35, height: 45, anchorX: 17, anchorY: 42 } as const;
/** The built-in divIcon geometry: a 25x41 box anchored at [12.5,41]. */
const BUILTIN_BASE = { width: 25, height: 41, anchorX: 12.5, anchorY: 41 } as const;

const spriteAuthor = () => {
  const author = makeAuthorIcon({ size: [SPRITE_BASE.width, SPRITE_BASE.height] });
  author.options.iconAnchor = [SPRITE_BASE.anchorX, SPRITE_BASE.anchorY];
  return author;
};

/** The final anchor: the sprite path installs the scaled options inside
 *  createIcon, so read them after the call (the divIcon path sets them up front). */
const anchorOf = (author: unknown, iconSize: number): [number, number] => {
  const icon = paintedIconOf(
    buildMarkerIcon({
      author,
      glyph: "star",
      iconSize,
    }),
  );
  icon.createIcon?.();
  return icon.options.iconAnchor!;
};

// The 1 px matrix (s = declaredSize / base.width):
//   d=16: exact 7.771 -> round 8, floor 7
//   d=20: exact 9.714 -> round 10, floor 9
//   d=32: exact 15.543 -> round 16, floor 15
const RESIDUAL_MATRIX = [16, 20, 32] as const;

describe("declared icon size anchor residual", () => {
  it("the sampled sizes really are in the 1 px band (round != floor)", () => {
    for (const declaredSize of RESIDUAL_MATRIX) {
      const exact = (SPRITE_BASE.anchorX * declaredSize) / SPRITE_BASE.width;
      expect(Math.round(exact) - Math.floor(exact), String(declaredSize)).toBe(1);
    }
  });

  it("sprite x anchor stays within the 1 px band of the exact value", () => {
    for (const declaredSize of RESIDUAL_MATRIX) {
      const exact = (SPRITE_BASE.anchorX * declaredSize) / SPRITE_BASE.width;
      const [x] = anchorOf(spriteAuthor(), declaredSize);
      // floor is the landed rule for both bases (#2050); the band check keeps
      // accepting round as the other legal answer inside the residual band.
      // Anything outside the band - a 2 px drift or a silent extra shift - fails.
      expect([Math.floor(exact), Math.round(exact)], String(declaredSize)).toContain(x);
      expect(Math.abs(x - exact)).toBeLessThanOrEqual(1);
    }
  });

  it("built-in divIcon keeps the floor rule on half the width", () => {
    // d=33: 12.5 * 33/25 = 16.5 -> floor 16. A round rule would answer 17 here,
    // so this is the reverse pin for the built-in branch (it never has the
    // sprite's explicit-anchor residual).
    expect(anchorOf(makeDefaultIconAuthor(), 33)[0]).toBe(16);
    for (const declaredSize of RESIDUAL_MATRIX) {
      expect(anchorOf(makeDefaultIconAuthor(), declaredSize)[0]).toBe(
        Math.floor((BUILTIN_BASE.anchorX * declaredSize) / BUILTIN_BASE.width),
      );
    }
  });

  it("vertical anchor is round on the sprite path (the residual is x-only)", () => {
    for (const declaredSize of RESIDUAL_MATRIX) {
      const exactVertical = (SPRITE_BASE.anchorY * declaredSize) / SPRITE_BASE.width;
      expect(anchorOf(spriteAuthor(), declaredSize)[1], String(declaredSize)).toBe(
        Math.round(exactVertical),
      );
    }
  });
});
