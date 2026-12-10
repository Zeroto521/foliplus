// test/js/control/LayerControl/ui/lifecycle.entryOwner.test.ts — the entry refuses a second full LayerControl before constructing one.
import { describe, expect, it, vi } from "vitest";
import { claimLayerControlEntry } from "#control/LayerControl/ui/lifecycle.js";

const mapWith = (api: unknown) =>
  ({ foliplus: { LayerAPI: api, hint: { set: vi.fn() } } }) as unknown as L.Map;

describe("claimLayerControlEntry", () => {
  it("admits the entry when no LayerAPI is mounted", () => {
    const map = mapWith(undefined);
    expect(claimLayerControlEntry(map, "LayerControl", "only one")).toBe(true);
    expect(map.foliplus!.hint.set).not.toHaveBeenCalled();
  });

  it("admits the entry over the lightweight stub", () => {
    const map = mapWith({ isLayerControl: false });
    expect(claimLayerControlEntry(map, "LayerControl", "only one")).toBe(true);
    expect(map.foliplus!.hint.set).not.toHaveBeenCalled();
  });

  it("refuses a second full control and shows the hint", () => {
    const map = mapWith({ isLayerControl: true });
    expect(claimLayerControlEntry(map, "LayerControl", "only one")).toBe(false);
    expect(map.foliplus!.hint.set).toHaveBeenCalledWith("LayerControl", "", "only one");
  });

  it("never writes to or downgrades the mounted LayerAPI", () => {
    // R3-B/R4 death: a refused entry must keep the owner's object identity and
    // must not touch it, so a later teardown cannot replace it with the stub.
    const api = { isLayerControl: true, layers: [] as unknown[] };
    const writes: string[] = [];
    const recorded = new Proxy(api, {
      set(target, prop, value) {
        writes.push(String(prop));
        return Reflect.set(target, prop, value);
      },
      deleteProperty(target, prop) {
        writes.push(`delete ${String(prop)}`);
        return Reflect.deleteProperty(target, prop);
      },
    });
    const map = mapWith(recorded);
    expect(claimLayerControlEntry(map, "LayerControl", "only one")).toBe(false);
    expect(claimLayerControlEntry(map, "LayerControl", "only one")).toBe(false);
    expect(writes).toEqual([]);
    expect(map.foliplus!.LayerAPI).toBe(recorded);
    expect(recorded.isLayerControl).toBe(true);
  });
});
