// test/js/control/LayerControl/domain/count - two count instances share the page-global revision store; an external bump must miss, never hit.
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { EventBus } from "#core/event/index.js";
import {
  type LayerInfoRegistry,
  ROLE,
  layerKeyOf,
  revisionStore,
} from "#core/layer/index.js";
import type { LayerInfo } from "#core/layer/model/layer.js";
import { createCounts } from "#control/LayerControl/domain/count.js";

const infoOf = (id: string, count: () => number): LayerInfo =>
  ({ id, role: ROLE.OVERLAY, featureCountProvider: count }) as unknown as LayerInfo;

const registryOf = (infos: Map<string, LayerInfo>): LayerInfoRegistry =>
  ({ get: (id: string) => infos.get(id) }) as unknown as LayerInfoRegistry;

const depsOf = (registry: LayerInfoRegistry) => ({
  eventsOf: () =>
    ({ publish: vi.fn(), on: vi.fn(() => () => {}) }) as unknown as EventBus,
  registryOf: () => registry,
  surfaceOf: () => undefined,
  layerOf: () => null,
  error: vi.fn(),
  isDestroyedOf: () => false,
  scheduleEnforce: vi.fn(),
});

describe("counts over the shared revision store", () => {
  beforeEach(() => revisionStore.clear());

  it("ignores another map's bump but recomputes on its own owner's bump", () => {
    let calls = 0;
    const infos = new Map([
      [
        "layer-a",
        infoOf("layer-a", () => {
          calls += 1;
          return 3;
        }),
      ],
    ]);
    const registry = registryOf(infos);
    const first = createCounts(depsOf(registry));
    const second = createCounts(depsOf(registry));

    // The cache is instance-owned even though the revision store is not.
    expect(first.countCache).not.toBe(second.countCache);
    expect(first.getFeatureCount("layer-a")).toBe(3);
    expect(second.getFeatureCount("layer-a")).toBe(3);
    expect(calls).toBe(2);

    // Another map's content change for the same layer scope must miss this
    // map's caches: revisions are keyed by the per-map owner.
    revisionStore.bump(layerKeyOf("layer-a"), {});
    expect(first.getFeatureCount("layer-a")).toBe(3);
    expect(second.getFeatureCount("layer-a")).toBe(3);
    expect(calls).toBe(2);

    // The owning map's own bump does invalidate both instances.
    revisionStore.bump(layerKeyOf("layer-a"), registry);
    expect(first.getFeatureCount("layer-a")).toBe(3);
    expect(second.getFeatureCount("layer-a")).toBe(3);
    expect(calls).toBe(4);
  });

  it("drops the cached count on invalidateType without a second content event", () => {
    let calls = 0;
    const infos = new Map([
      [
        "layer-a",
        infoOf("layer-a", () => {
          calls += 1;
          return 3;
        }),
      ],
    ]);
    const publish = vi.fn();
    const counts = createCounts({
      ...depsOf(registryOf(infos)),
      eventsOf: () => ({ publish, on: vi.fn(() => () => {}) }) as unknown as EventBus,
    });
    expect(counts.getFeatureCount("layer-a")).toBe(3);
    publish.mockClear();
    counts.invalidateType("layer-a");
    // A geometry-type reset is a cache drop: the caller's content funnel owns
    // the one terminal event, so the factory's invalidate + notify pair bumps
    // once instead of twice.
    expect(publish).not.toHaveBeenCalled();
    expect(counts.getFeatureCount("layer-a")).toBe(3);
    expect(calls).toBe(2);
  });
});
