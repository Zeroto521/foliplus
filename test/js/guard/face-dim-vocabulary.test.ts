// test/js/guard/face-dim-vocabulary — the paint-face vocabulary (FACE, control)
// and the dimension vocabulary (DIM, core) name the same batch of layer style
// slots. They are deliberately two vocabularies (a face is what the style bag
// keys a paint on, a dimension is what the registry registers), but every face
// word must be a dimension word or a documented alias of one: otherwise a face
// and its dimension drift apart silently and a paint is scheduled under a key
// no dimension reads.
//
// The one alias is STROKE -> BORDER: Leaflet calls a border's paint the
// stroke, and the style bag keys that slice on "stroke". A second alias must be
// added here with its reason, not by widening a prefix match.
import { describe, expect, it } from "vitest";
import { DIM } from "#core/layer/index.js";
import { FACE } from "#control/LayerControl/ui/style/styleBag.js";

/** Face spelling -> the dimension it paints, for faces whose word differs. */
const ALIASES: Readonly<Record<string, string>> = {
  [FACE.STROKE]: DIM.BORDER,
};

const valuesOf = (table: Readonly<Record<string, string>>): string[] =>
  Object.values(table);

/** Faces that name no dimension and have no alias. */
const unmapped = (
  faces: readonly string[],
  dims: readonly string[],
  aliases: Readonly<Record<string, string>>,
): string[] =>
  faces.filter(face => !dims.includes(face) && aliases[face] === undefined);

/** Aliases whose target is not a dimension or is the face's own spelling
 *  (a redundant alias hides that the two words already agree). */
const danglingAliases = (
  dims: readonly string[],
  aliases: Readonly<Record<string, string>>,
): string[] =>
  Object.entries(aliases)
    .filter(([face, target]) => !dims.includes(target) || face === target)
    .map(([face]) => face);

describe("face and dimension vocabularies stay mapped", () => {
  it("every face names a dimension or a documented alias", () => {
    expect(unmapped(valuesOf(FACE), valuesOf(DIM), ALIASES)).toEqual([]);
  });

  it("every alias targets a real, differently-spelled dimension", () => {
    expect(danglingAliases(valuesOf(DIM), ALIASES)).toEqual([]);
  });

  it("turns RED on a drifted face word and on a dangling alias", () => {
    expect(unmapped([...valuesOf(FACE), "ghostFace"], valuesOf(DIM), ALIASES)).toEqual([
      "ghostFace",
    ]);
    expect(
      danglingAliases(valuesOf(DIM), { ...ALIASES, [FACE.FILL]: "ghostDim" }),
    ).toEqual([FACE.FILL]);
  });
});
