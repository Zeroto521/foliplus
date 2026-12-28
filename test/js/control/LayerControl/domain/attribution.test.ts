// test/js/control/LayerControl/domain/attribution — the attribution part's surface ownership and capability diff over injected deps.
import { asLayer } from "#test/core/fixture.js";
import { asDouble } from "../../../fixture.js";
import { describe, expect, it, vi } from "vitest";
import {
  ORIGIN_KIND,
  PROGRAMMATIC_VIA,
  VIEW_CHANGE_HINT_KIND,
} from "#core/event/index.js";
import { type SettledOperation } from "#core/event/index.js";
import type {
  LayerCapabilities,
  LayerSurface,
  SurfaceIndex,
} from "#core/layer/index.js";
import { createAttributionPart } from "#control/LayerControl/domain/attribution.js";

type SurfaceStub = {
  id: string;
  layer: L.Layer | null;
  retired: boolean;
  markContentDirty: ReturnType<typeof vi.fn>;
  capabilities: LayerCapabilities;
};

const surface = (
  id: string,
  layer: L.Layer | null,
  over: Partial<SurfaceStub> = {},
): SurfaceStub => ({
  id,
  layer,
  retired: false,
  markContentDirty: vi.fn(),
  capabilities: {} as LayerCapabilities,
  ...over,
});

const makeHarness = (surfaces: SurfaceStub[] = []) => {
  const byStamp = new Map<number, SurfaceStub>();
  const owner = new WeakMap<L.Layer, LayerSurface>();
  let snapshot = new Map<string, string>();
  const childOwnerOf = vi.fn((_layer: L.Layer): number | undefined => undefined);
  const announceViewChange = vi.fn();
  const beginOperation = vi.fn(() => asDouble<SettledOperation>({}));
  const part = createAttributionPart({
    surfaceIndexOf: () =>
      asDouble<SurfaceIndex>({
        getByStamp: (stamp: number) =>
          byStamp.get(stamp) as unknown as LayerSurface | undefined,
        values: () => surfaces.values() as unknown as IterableIterator<LayerSurface>,
        entries: () =>
          surfaces
            .map(s => [s.id, s] as unknown as [string, LayerSurface])
            [Symbol.iterator](),
      }),
    childOwnerOf,
    attributedOwnerOf: () => owner,
    capabilitySnapshotOf: () => snapshot,
    setCapabilitySnapshot: next => {
      snapshot = next;
    },
    beginOperation,
    announceViewChange,
  });
  return {
    part,
    surfaces,
    byStamp,
    owner,
    snapshot: () => snapshot,
    childOwnerOf,
    announceViewChange,
    beginOperation,
  };
};

const caps = (opacity: boolean): LayerCapabilities =>
  ({
    opacity,
    fill: true,
    stroke: true,
    size: true,
    icon: true,
    zoomRange: true,
    visibility: true,
    label: true,
    relocatable: false,
    bounds: false,
  }) as unknown as LayerCapabilities;

describe("markOwningSurfaceDirty", () => {
  it("marks the registered layer's own surface", () => {
    const layer = {} as L.Layer;
    const own = surface("own", layer);
    const h = makeHarness([own]);
    h.byStamp.set(L.stamp(layer), own);
    expect(h.part.markOwningSurfaceDirty(layer)).toBe(true);
    expect(own.markContentDirty).toHaveBeenCalledTimes(1);
  });

  it("treats a remove event as membership, not content", () => {
    const layer = {} as L.Layer;
    const own = surface("own", layer);
    const h = makeHarness([own]);
    h.byStamp.set(L.stamp(layer), own);
    expect(h.part.markOwningSurfaceDirty(layer, { includeSelf: false })).toBe(false);
    expect(own.markContentDirty).not.toHaveBeenCalled();
  });

  it("attributes a leaf through the child-owner stamp index", () => {
    const layer = {} as L.Layer;
    const parent = surface("parent", null);
    const h = makeHarness([parent]);
    h.byStamp.set(7, parent);
    h.childOwnerOf.mockReturnValue(7);
    expect(h.part.markOwningSurfaceDirty(layer)).toBe(true);
    expect(parent.markContentDirty).toHaveBeenCalledTimes(1);
    expect(h.owner.get(layer)).toBe(parent as unknown as LayerSurface);
  });

  it("trusts a remembered owner only after re-confirming ownership", () => {
    const layer = {} as L.Layer;
    const remembered = surface("remembered", layer);
    const h = makeHarness([remembered]);
    h.owner.set(layer, remembered as unknown as LayerSurface);
    expect(h.part.markOwningSurfaceDirty(layer)).toBe(true);
    expect(remembered.markContentDirty).toHaveBeenCalledTimes(1);
  });

  it("drops a stale remembered owner and keeps scanning for the live one", () => {
    const layer = {} as L.Layer;
    const other = {} as L.Layer;
    const stale = surface("stale", other);
    const live = surface("live", layer);
    const h = makeHarness([stale, live]);
    h.owner.set(layer, stale as unknown as LayerSurface);
    expect(h.part.markOwningSurfaceDirty(layer)).toBe(true);
    expect(stale.markContentDirty).toHaveBeenCalledTimes(1);
    expect(h.owner.get(layer)).toBe(live as unknown as LayerSurface);
  });

  it("never steers a mark from a retired remembered owner", () => {
    const layer = {} as L.Layer;
    const retired = surface("retired", layer, { retired: true });
    // A retired surface is already gone from the index; only the remembered
    // WeakMap entry can still name it.
    const h = makeHarness([]);
    h.owner.set(layer, retired as unknown as LayerSurface);
    expect(h.part.markOwningSurfaceDirty(layer)).toBe(false);
    expect(h.owner.has(layer)).toBe(false);
    expect(retired.markContentDirty).not.toHaveBeenCalled();
  });

  it("answers a hostile hasLayer with not-confirmed", () => {
    const layer = {} as L.Layer;
    const own = surface("own", layer);
    const hostile = surface(
      "hostile",
      asLayer({
        hasLayer: () => {
          throw new Error("hostile host");
        },
      }),
    );
    const h = makeHarness([own, hostile]);
    h.byStamp.set(L.stamp(layer), own);
    expect(h.part.markOwningSurfaceDirty(layer, { includeSelf: false })).toBe(false);
    expect(hostile.markContentDirty).not.toHaveBeenCalled();
  });
});

describe("notifyCapabilityChanges", () => {
  it("seeds the snapshot on first sight without announcing", () => {
    const h = makeHarness([surface("a", null, { capabilities: caps(true) })]);
    h.part.notifyCapabilityChanges();
    expect(h.announceViewChange).not.toHaveBeenCalled();
    expect(h.snapshot().has("a")).toBe(true);
  });

  it("announces only the surfaces whose projection moved", () => {
    const a = surface("a", null, { capabilities: caps(true) });
    const b = surface("b", null, { capabilities: caps(true) });
    const h = makeHarness([a, b]);
    h.part.notifyCapabilityChanges();
    a.capabilities = caps(false);
    h.part.notifyCapabilityChanges();
    expect(h.announceViewChange).toHaveBeenCalledTimes(1);
    const [hints, operation, origin] = h.announceViewChange.mock.calls[0];
    expect(hints).toEqual([{ kind: VIEW_CHANGE_HINT_KIND.VIEW, key: "a" }]);
    expect(operation).toBe(h.beginOperation.mock.results[0].value);
    expect(origin).toEqual({
      kind: ORIGIN_KIND.PROGRAMMATIC,
      via: PROGRAMMATIC_VIA.SELF,
    });
  });

  it("does not announce an id that disappeared", () => {
    const h = makeHarness([surface("a", null, { capabilities: caps(true) })]);
    h.part.notifyCapabilityChanges();
    h.surfaces.length = 0;
    h.part.notifyCapabilityChanges();
    expect(h.announceViewChange).not.toHaveBeenCalled();
  });
});
