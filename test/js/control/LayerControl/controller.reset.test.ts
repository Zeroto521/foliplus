// test/js/control/LayerControl/controller.reset — a bare FILTER_RESET disposes of the generic host and the next model read re-registers it.
import { between } from "./controller.fixture.js";
import { initFixture, installLeafletGlobals } from "./ui/fixture.js";
import { describe, expect, it, vi } from "vitest";
import { FILTER_SOURCE } from "#core/layer/index.js";

describe("LayerControl FILTER_RESET host lifecycle", () => {
  it("a bare FILTER_RESET disposes of the generic host and the next model read re-registers it", () => {
    installLeafletGlobals();
    const leaf = new window.L.Polygon();
    leaf.feature = { properties: { value: 1 } };
    const layer = {
      options: {},
      eachLayer: vi.fn((fn: (l: unknown) => void) => fn(leaf)),
    };
    Object.setPrototypeOf(layer, new window.L.Path());
    const { manager: m } = initFixture({
      data: [{ id: "p1", name: "P", role: "overlay", layer }],
    });
    m.setLayerFilter("p1", between("value", [0, 2]));
    expect(m.dispatch({ kind: "filterReset", id: "p1" })).toEqual({ ok: true });
    // The whole-layer reset disposed of the generic host in the store; reading
    // the model must ensure (re-register) it instead of trusting a stale local
    // flag.
    expect(m.genericFilterModel("p1")).not.toBeNull();
    expect(m.getFilterSlot("p1", FILTER_SOURCE.GENERIC)).not.toBeNull();
    m.setLayerFilter("p1", between("value", [0, 2]));
    expect(m.getFilterValue("p1", FILTER_SOURCE.GENERIC)).toEqual(
      between("value", [0, 2]),
    );
  });
});
