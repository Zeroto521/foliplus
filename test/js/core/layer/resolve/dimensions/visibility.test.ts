// test/js/core/layer/resolve/dimensions/visibility.test.ts — visibility seam parity.
import { describe, expect, it } from "vitest";
import {
  type VisibilityFactors,
  resolveVisibility,
  visibilityOf,
} from "#core/layer/index.js";

const factors = (over: Partial<VisibilityFactors> = {}): VisibilityFactors => ({
  declared: true,
  container: true,
  zoom: true,
  opacity: true,
  filter: true,
  ancestor: true,
  ...over,
});

describe("visibilityOf seam", () => {
  it("matches the owner for every first-false factor and all-true", () => {
    for (const over of [
      {},
      { declared: false },
      { container: false },
      { zoom: false },
      { opacity: false },
      { filter: false },
      { ancestor: false },
    ]) {
      const input = factors(over);
      expect(visibilityOf(input)).toEqual(resolveVisibility(input));
    }
  });
});
