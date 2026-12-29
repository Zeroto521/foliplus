// test/js/control/LayerControl/controller.standalone — the per-map
// FilterRuntime keeps standalone filter state across a later LayerController.
import { asInvalidInput } from "../../fixture.js";
import { initFixture } from "./ui/fixture.js";
import { describe, expect, it, vi } from "vitest";
import {
  FILTER_SOURCE,
  type LayerApi,
  type LayerFilter,
  type LayerIntentDoc,
  ensureLayerApi,
  flushLayerDoc,
  layerDocKeyOf,
  layerIntentDomainOf,
} from "#core/layer/index.js";
import type { MapLike } from "#platform/type.js";

/** The seed's logical writer identity: it runs before the controller's owners
 *  exist, so its whole-domain write is legal while it is the only owner. */
const SEED_WRITER: object = {};

const storedIntent = (map: unknown): Record<string, any> | undefined =>
  (
    JSON.parse(
      window.localStorage.getItem(layerDocKeyOf(asInvalidInput<MapLike>(map))) ??
        "null",
    ) as {
      intent?: Record<string, any>;
    } | null
  )?.intent;

const RANGE: LayerFilter = {
  kind: "atom",
  field: "score",
  op: "between",
  range: [10, 50],
};
const USER_RANGE: LayerFilter = {
  kind: "atom",
  field: "score",
  op: "between",
  range: [20, 30],
};
const NEXT_RANGE: LayerFilter = {
  kind: "atom",
  field: "score",
  op: "between",
  range: [1, 3],
};

describe("LayerApi filter runtime across standalone and LayerController", () => {
  it("hands earlier standalone declarations and writes to LayerController and keeps later writes alive after teardown", () => {
    const applied: unknown[] = [];
    const host = {
      normalize: (filter: LayerFilter) => filter,
      apply: (filter: LayerFilter) => applied.push(filter),
      invalidate: vi.fn(),
      publish: vi.fn(),
      dimensions: () => [
        {
          kind: "range" as const,
          field: "score",
          range: [0, 10] as [number, number],
          step: 1,
        },
      ],
    };
    let standalone!: LayerApi;
    const { manager, map } = initFixture({
      beforeController: m => {
        // LayerPersistence reads/writes the IIFE-bound map; in this fixture the
        // map is local, so point the ambient binding at it for this scenario.
        (window as unknown as { map: unknown }).map = m;
        standalone = ensureLayerApi(m);
        expect(standalone.isLayerControlMounted).toBe(false);
        standalone.registerFilterHost({
          layerId: "overlay1",
          source: "points",
          contractVersion: 1,
          host,
        });
        standalone.setFilterDeclaration("overlay1", "points", RANGE);
        expect(
          standalone.dispatch({
            kind: "filter",
            id: "overlay1",
            source: "points",
            value: USER_RANGE,
          }),
        ).toEqual({ ok: true, changed: true });
        expect(standalone.getFilterValue("overlay1", "points")).toEqual(USER_RANGE);
      },
    });

    // The controller reuses the same runtime and its bound LayerDoc adapter.
    expect(standalone.isLayerControlMounted).toBe(true);
    expect(manager.getFilterValue("overlay1", "points")).toEqual(USER_RANGE);
    expect(manager.getFilterSlot("overlay1", "points")?.declared).toEqual(RANGE);
    expect(manager.getFilterSlot("overlay1", "points")?.intentOwned).toBe(true);
    expect(manager.getFilterModel("overlay1", "points")?.filter).toEqual(USER_RANGE);
    flushLayerDoc(map);
    expect(storedIntent(map)?.layers?.overlay1?.filter?.["dynamic:points"]).toEqual({
      value: USER_RANGE,
      owned: true,
    });

    // Later operations on the controller land in the host and the cached stub
    // reads the same runtime (no stale API object).
    expect(
      manager.dispatch({
        kind: "filter",
        id: "overlay1",
        source: "points",
        value: NEXT_RANGE,
      }),
    ).toEqual({ ok: true, changed: true });
    expect(standalone.getFilterValue("overlay1", "points")).toEqual(NEXT_RANGE);
    expect(applied[applied.length - 1]).toEqual(NEXT_RANGE);
    expect(
      manager.dispatch({
        kind: "filterReset",
        id: "overlay1",
        source: "points",
      }),
    ).toEqual({ ok: true });
    expect(standalone.getFilterValue("overlay1", "points")).toEqual(RANGE);
    expect(standalone.getFilterSlot("overlay1", "points")?.intentOwned).toBe(false);

    manager.destroy();
    // Controller teardown releases only its adapter: the standalone runtime
    // still answers with the last state through the in-memory fallback.
    expect(standalone.getFilterValue("overlay1", "points")).toEqual(RANGE);
    expect(standalone.getFilterModel("overlay1", "points")?.filter).toEqual(RANGE);
  });

  it("keeps generic controller hosts working on the same runtime as standalone slots", () => {
    const { manager } = initFixture();
    expect(
      manager.getFilterValue(manager.layerIds[0], FILTER_SOURCE.GENERIC),
    ).toBeUndefined();
    expect(
      manager.getFilterSlot(manager.layerIds[0], FILTER_SOURCE.GENERIC),
    ).not.toBeNull();
  });

  it("clears a persisted generic filter on delete even when the layer had no generic host, so a re-add cannot resurrect it", () => {
    const { manager, map } = initFixture({
      beforeController: m => {
        (window as unknown as { map: unknown }).map = m;
        layerIntentDomainOf(m, SEED_WRITER).submitSync(
          () =>
            ({
              renamedNames: {},
              layers: {
                base1: {
                  overrides: [],
                  filter: { generic: { value: RANGE, owned: true } },
                },
              },
            }) as LayerIntentDoc,
        );
      },
    });
    // base1 is a base layer: no generic host is registered for it.
    expect(manager.getFilterSlot("base1", FILTER_SOURCE.GENERIC)?.intentOwned).toBe(
      true,
    );
    expect(manager.getFilterValue("base1", FILTER_SOURCE.GENERIC)).toEqual(RANGE);

    expect(manager.deleteLayer("base1")).toBe(true);
    // Three-state contract: after delete the layer id is not registered, so
    // the read answers `null` (not `undefined`, which means registered-but-
    // no-filter).
    expect(manager.getFilterValue("base1", FILTER_SOURCE.GENERIC)).toBeNull();
    expect(manager.getFilterSlot("base1", FILTER_SOURCE.GENERIC)).toBeNull();

    manager.registerLayer({ id: "base1", name: "Again", role: "overlay" });
    expect(manager.getFilterValue("base1", FILTER_SOURCE.GENERIC)).toBeUndefined();
    expect(manager.getFilterSlot("base1", FILTER_SOURCE.GENERIC)?.intentOwned).toBe(
      false,
    );
    flushLayerDoc(map);
    expect(storedIntent(map)?.layers?.base1?.filter).toBeUndefined();
  });
});
