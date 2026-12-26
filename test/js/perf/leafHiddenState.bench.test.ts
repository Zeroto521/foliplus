// test/js/perf/leafHiddenState.bench — 12k leaf hidden-state baseline (timing only).
import { asLayer } from "#test/core/fixture.js";
import { describe, expect, it } from "vitest";
import { HIDDEN_BIT, createLeafHiddenIndex } from "#core/layer/index.js";

const N = 12000;

describe("leaf hidden-state 12k baseline", () => {
  it("full index / other bits / one flip write counts", () => {
    const idx = createLeafHiddenIndex();
    const leaves = Array.from({ length: N }, () => {
      const el = document.createElement("path");
      return asLayer({ getElement: () => el });
    });
    const subjects = leaves.map(leaf => ({ leaf }));
    const elementsOf = (leaf: L.Layer) => [
      (leaf as { getElement(): HTMLElement }).getElement(),
    ];
    const cache = { elementsOf, invalidate: () => {}, forget: () => {}, size: () => N };
    // The applier's return value is the class-write count; no DOM spies needed.
    const t0 = performance.now();
    idx.replaceFilter("L", subjects, new Set(leaves));
    const writes = idx.project("L", subjects, "hidden", cache);
    const msInitial = performance.now() - t0;
    expect(writes).toBe(N);
    const t1 = performance.now();
    idx.setBit("L", leaves[0], HIDDEN_BIT.Fold, true);
    idx.setBit("L", leaves[1], HIDDEN_BIT.Visibility, true);
    const writesOther = idx.project("L", subjects, "hidden", cache);
    const msOther = performance.now() - t1;
    expect(writesOther).toBe(0);
    const t2 = performance.now();
    idx.setBit("L", leaves[2], HIDDEN_BIT.Filter, false);
    const writesOne = idx.project("L", subjects, "hidden", cache);
    const msOne = performance.now() - t2;
    expect(writesOne).toBe(1);
    console.log(
      JSON.stringify({
        N,
        writesAll: writes,
        writesOtherBits: writesOther,
        writesOneFlip: writesOne,
        msInitialProjection: Number(msInitial.toFixed(2)),
        msOtherBitsProjection: Number(msOther.toFixed(2)),
        msOneFlipProjection: Number(msOne.toFixed(2)),
      }),
    );
  }, 60000);
});
