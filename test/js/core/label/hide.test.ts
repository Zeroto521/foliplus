import { describe, expect, it } from "vitest";
import { hides } from "#core/label/hide.js";
import { HIDE_OVERLAP } from "#core/label/index.js";

/** A label at (x, y) that is `w` wide and one line tall. */
const at = (x: number, y: number, priority: number, w = 40) => ({
  box: { x, y, w, h: 16 },
  priority,
  tag: `(${x},${y})`,
});

describe("hides", () => {
  it("is symmetric in its arguments", () => {
    const a = at(0, 0, 50).box;
    const b = at(10, 4, 50).box;
    expect(hides(a, b)).toBe(hides(b, a));
  });

  it("does not hide labels that are separated vertically", () => {
    expect(hides(at(0, 0, 50).box, at(0, 40, 50).box)).toBe(false);
  });

  it("does not hide a light horizontal graze", () => {
    const a = at(0, 0, 50).box;
    const b = at(40 - 40 * HIDE_OVERLAP * 0.5, 2, 50).box;
    expect(hides(a, b)).toBe(false);
  });

  it("hides when the overlap covers the threshold of the narrower box", () => {
    const a = at(0, 0, 50, 40).box;
    const b = at(40 - 40 * HIDE_OVERLAP, 2, 50, 40).box;
    expect(hides(a, b)).toBe(true);
  });

  it("judges against the narrower box", () => {
    const wide = at(0, 0, 50, 100).box;
    const narrow = at(100 - 20 * HIDE_OVERLAP, 2, 50, 20).box;
    expect(hides(wide, narrow)).toBe(true);
  });
});
