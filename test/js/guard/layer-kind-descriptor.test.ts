// test/js/guard/layer-kind-descriptor — the layer-kind facts table is the one
// source of the no-feature-tree exclusion set.
//
// Tree guard, not a script module: registered under GUARD_TREE_SUBJECTS.
// LAYER_KIND_DESCRIPTOR owns each kind's hasFeatureTree fact; NO_FEATURE_TREE_KINDS
// must derive from it, so a hand-written exclusion list cannot drift from the
// descriptor (a new kind would have to be added in two places, or the two
// would silently disagree about which kinds expose individual features).
import { describe, expect, it } from "vitest";
import {
  LAYER_KIND,
  LAYER_KIND_DESCRIPTOR,
  NO_FEATURE_TREE_KINDS,
} from "#core/layer/index.js";

const derivedFrom = (
  descriptor: Record<string, { hasFeatureTree: boolean }>,
): string[] =>
  Object.values(LAYER_KIND)
    .filter(kind => !descriptor[kind].hasFeatureTree)
    .sort();

describe("layer-kind descriptor", () => {
  it("covers every LAYER_KIND member and nothing else", () => {
    expect(Object.keys(LAYER_KIND_DESCRIPTOR).sort()).toEqual(
      Object.values(LAYER_KIND).sort(),
    );
  });

  it("derives NO_FEATURE_TREE_KINDS from the hasFeatureTree=false facts", () => {
    expect([...NO_FEATURE_TREE_KINDS].sort()).toEqual(
      derivedFrom(LAYER_KIND_DESCRIPTOR),
    );
  });

  it("teeth: a hand-written exclusion set that disagrees with the descriptor is RED", () => {
    // A stale written list missing one kind would not equal the descriptor
    // derivation; the guard's derivation check catches it.
    const stale = [LAYER_KIND.TILE, LAYER_KIND.SOLID].sort();
    expect(stale).not.toEqual(derivedFrom(LAYER_KIND_DESCRIPTOR));
  });

  it("teeth: flipping a kind's fact moves it out of the derived set", () => {
    // If TILE were declared to own a feature tree, the derived set drops it —
    // so a written list frozen on {tile,solid,canvas} would go RED.
    const flipped = {
      ...LAYER_KIND_DESCRIPTOR,
      [LAYER_KIND.TILE]: { hasFeatureTree: true },
    };
    expect(derivedFrom(flipped)).not.toContain(LAYER_KIND.TILE);
    expect(derivedFrom(flipped)).toContain(LAYER_KIND.SOLID);
  });
});
