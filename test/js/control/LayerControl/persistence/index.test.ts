// test/js/control/LayerControl/persistence/index.test.ts - the intent record's per-segment tolerance and live-wins merge.
import { initFixture } from "../ui/fixture.js";
import { describe, expect, it } from "vitest";
import {
  type LayerFilter,
  flushLayerDoc,
  readLayerDoc,
  saveLayerDoc,
} from "#core/layer/index.js";

const STORED: LayerFilter = {
  kind: "atom",
  field: "score",
  op: "between",
  range: [10, 50],
};
const LIVE: LayerFilter = {
  kind: "atom",
  field: "score",
  op: "between",
  range: [20, 80],
};

const storedLayer = (map: any): any =>
  (readLayerDoc(map as never)?.intent as any)?.layers?.base1;

/** Seed the one map record before the controller reads it. */
const seed =
  (state: unknown) =>
  (m: any): void => {
    (window as unknown as { map: unknown }).map = m;
    saveLayerDoc(m, {
      intent: { renamedNames: {}, layers: { base1: state } },
    } as never);
  };

describe("LayerPersistence record parsing and merging", () => {
  it("drops a non-string renamed name but keeps the valid ones", () => {
    // A corrupt section is tolerated per entry, not by failing the whole load.
    const { manager } = initFixture({
      beforeController: (m: any) => {
        (window as unknown as { map: unknown }).map = m;
        saveLayerDoc(m, {
          intent: { renamedNames: { good: "Good", bad: 42 }, layers: {} },
        } as never);
      },
    });
    expect(manager.persistence.load().renamedNames).toEqual({ good: "Good" });
  });

  it("keeps a live layer's filter instead of the stored one", () => {
    // The live projection already carries a filter slot: the generic merge
    // must not overwrite it with the older stored value.
    const { manager, map } = initFixture({
      beforeController: seed({
        overrides: [],
        filter: { generic: { value: STORED, owned: true } },
      }),
    });
    manager.persistence.schedule({
      layers: () => ({
        base1: { overrides: [], filter: { generic: { value: LIVE, owned: true } } },
      }),
    });
    manager.persistence.flushAll();
    flushLayerDoc(map);
    expect(storedLayer(map).filter.generic.value).toEqual(LIVE);
  });
});
