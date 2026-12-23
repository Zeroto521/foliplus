import { describe, expect, it } from "vitest";
import {
  declaredIconOf,
  declaredIconSizeOf,
} from "#control/LayerControl/ui/style/declaredFace.js";

/** A linked carrier carrying a foliplus declaration. Fresh object per test:
 *  the declared reader caches per layer object. */
const layerWith = (foliplus: unknown) => ({ options: { foliplus } }) as never;

describe("declaredFace projections", () => {
  it("projects the declared icon face", () => {
    const declared = declaredIconOf(
      layerWith({ icon: { glyph: "star", color: "#ff0000" } }),
      "L",
    );
    expect(declared?.glyph).toBe("star");
    expect(declared?.color).toBe("#ff0000");
  });

  it("projects the declared icon size", () => {
    expect(declaredIconSizeOf(layerWith({ icon_size: 36 }))).toBe(36);
  });

  it("reads undefined when nothing is declared", () => {
    expect(declaredIconOf(layerWith({}), "L")).toBeUndefined();
    expect(declaredIconSizeOf(layerWith({}))).toBeUndefined();
  });

  it("reads undefined for a carrier that is not linked yet", () => {
    expect(declaredIconOf(null, "L")).toBeUndefined();
    expect(declaredIconSizeOf(undefined)).toBeUndefined();
  });
});
