// test/js/control/LayerControl/ui/style/dimensionRegistration - the registration table
// guard: the registry is populated from one table, in panel order, once.
import { describe, expect, it } from "vitest";
import { DIM } from "#core/layer/index.js";
import { STYLE_DIM_TABLE } from "#control/LayerControl/ui/style/dimTable.js";
import { OPACITY_DIMENSION } from "#control/LayerControl/ui/style/opacity.js";
import {
  getDimension,
  listDimensions,
  registerDimension,
} from "#control/LayerControl/ui/style/registry.js";

describe("central descriptor table", () => {
  it("covers exactly the style table's keys", () => {
    // The record is total over StyleDimKey at compile time; this runtime pin
    // keeps the registered set visibly equal to the table so a table edit that
    // compiles still shows its coverage here.
    expect(
      listDimensions()
        .map(dim => dim.key)
        .sort(),
    ).toEqual(STYLE_DIM_TABLE.map(spec => spec.key).sort());
  });

  it("registers every style dimension once, in the #458 panel order", () => {
    // Literal order, not the table's: registration follows STYLE_DIM_TABLE,
    // so comparing against it would be a tautology. This list is the panel
    // contract; reordering the table must be a deliberate edit here too.
    expect(listDimensions().map(dim => dim.key)).toEqual([
      "icon",
      "iconColor",
      "markerColor",
      "fill",
      "size",
      "border",
      "opacity",
      "zoomRange",
      "label",
    ]);
  });

  it("registers the module constants themselves (no copies)", () => {
    // The dimension modules export the descriptors the registry holds; a
    // registering copy would make the module constant and the registry answer
    // different objects to the same question.
    expect(getDimension(DIM.OPACITY)).toBe(OPACITY_DIMENSION);
  });

  it("a second registration of the same key throws", () => {
    expect(() => registerDimension(OPACITY_DIMENSION)).toThrow(/already registered/);
    // The failed registration left the registry as it was.
    expect(getDimension(DIM.OPACITY)).toBe(OPACITY_DIMENSION);
  });
});
