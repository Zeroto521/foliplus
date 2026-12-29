import { layerWith } from "#test/control/LayerControl/declared/fixture.js";
import { describe, expect, it } from "vitest";
import {
  declaredIconOf,
  declaredIconSizeOf,
} from "#control/LayerControl/ui/style/declaredFace.js";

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
    expect(declaredIconSizeOf(layerWith({ icon_size: 36 }), "L")).toBe(36);
  });

  it("reads undefined when nothing is declared", () => {
    expect(declaredIconOf(layerWith({}), "L")).toBeUndefined();
    expect(declaredIconSizeOf(layerWith({}), "L")).toBeUndefined();
  });

  it("reads undefined for a carrier that is not linked yet", () => {
    expect(declaredIconOf(null, "L")).toBeUndefined();
    expect(declaredIconSizeOf(undefined, "L")).toBeUndefined();
  });
});
