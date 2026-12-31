// test/js/control/LayerControl/controller.paint — LayerApi.getPaint.
//
// getStyle is tested next door; this file pins the actual-paint read: the
// registry boundary (unknown id null, registered id with no carrier an empty
// paint), the drawn summary of a real tree, and the mounted facade.
import { initFixture } from "./ui/fixture.js";
import { beforeEach, describe, expect, it, vi } from "vitest";

describe("LayerApi.getPaint", () => {
  const wrap = (...leaves: unknown[]) => ({
    options: {},
    eachLayer: (cb: (l: unknown) => void) => leaves.forEach(cb),
  });
  const arealOf = (options: Record<string, unknown>) => ({
    options,
    setStyle: () => undefined,
    getRadius: () => 5,
  });
  const lineOf = (options: Record<string, unknown>) => ({
    options,
    setStyle: () => undefined,
  });

  beforeEach(() => {
    window.localStorage.clear();
    window.CONFIG = { ...window.CONFIG, name: "LayerControl", localeCode: "en" };
  });

  it("returns null for an unregistered id", () => {
    const { manager } = initFixture();
    expect(manager.getPaint("ghost")).toBeNull();
  });

  it("reads the drawn areal paint of a registered layer", () => {
    const layer = wrap(
      arealOf({ fillColor: "#22A06B", fillOpacity: 0.3, color: "#111111" }),
    );
    const { manager } = initFixture({
      data: [{ id: "areal1", name: "Areal", role: "overlay", layer }],
    });

    expect(manager.getPaint("areal1")).toEqual({
      kind: "areal",
      color: "#22a06b",
      border: "#111111",
      opacity: 0.3,
      isMulticolor: false,
      colors: ["#22a06b"],
    });
  });

  it("answers the empty paint for a registered carrier with no colour leaf", () => {
    const layer = wrap({ options: {} });
    const { manager } = initFixture({
      data: [{ id: "plain1", name: "Plain", role: "overlay", layer }],
    });

    expect(manager.getPaint("plain1")).toEqual({
      kind: "none",
      color: "",
      border: "",
      opacity: 1,
      isMulticolor: false,
      colors: [],
    });
  });

  it("answers the empty paint for a registered layer with no carrier", () => {
    const { manager } = initFixture({
      data: [{ id: "noc1", name: "No carrier", role: "overlay", layer: null }],
    });

    // Registered but carrier-less is the empty paint, not null: null is the
    // unknown-id boundary asserted above.
    expect(manager.getPaint("noc1")).toEqual({
      kind: "none",
      color: "",
      border: "",
      opacity: 1,
      isMulticolor: false,
      colors: [],
    });
  });

  it("reports the mixed / multicolor summary of a heterogeneous tree", () => {
    const layer = wrap(arealOf({ fillColor: "#440154" }), lineOf({ color: "#ff0000" }));
    const { manager } = initFixture({
      data: [{ id: "mix1", name: "Mix", role: "overlay", layer }],
    });

    const paint = manager.getPaint("mix1")!;
    expect(paint.kind).toBe("mixed");
    expect(paint.isMulticolor).toBe(true);
    expect(paint.colors).toEqual(["#440154", "#ff0000"]);
  });

  it("is mounted on the public facade and versioned", () => {
    const { map } = initFixture();
    const api = map.foliplus.layerApi;

    expect(api.capabilities.version).toBe(10);
    expect(api.getPaint("ghost")).toBeNull();
  });

  it("answers null after the layer is unregistered", () => {
    const layer = wrap(arealOf({ fillColor: "#22a06b" }));
    const { manager, map } = initFixture({
      data: [{ id: "gone1", name: "Gone", role: "overlay", layer }],
    });
    expect(manager.getPaint("gone1")?.color).toBe("#22a06b");

    map.foliplus.layerApi.unregisterLayer("gone1");

    expect(manager.getPaint("gone1")).toBeNull();
  });

  it("still answers the paint for a layer hidden by visibility", () => {
    const layer = wrap(arealOf({ fillColor: "#22a06b" }));
    const { manager, map } = initFixture({
      data: [{ id: "hid1", name: "Hid", role: "overlay", layer }],
    });
    manager.map.hasLayer.mockReturnValue(true);
    map.foliplus.layerApi.dispatch({
      kind: "visibility",
      id: "hid1",
      isVisible: false,
    });

    // Paint is a property of the carrier, not of its visibility: a hidden
    // layer keeps its colors (a legend must not go blank on a toggle).
    expect(manager.getPaint("hid1")?.color).toBe("#22a06b");
  });

  it("answers none for a delegated surface with no readable leaf paint", () => {
    const { manager } = initFixture();
    manager.map.hasLayer.mockReturnValue(true);
    manager.registerLayer({
      id: "hm1",
      name: "Heatmap",
      role: "overlay",
      layer: { options: {} },
      styleProvider: () => ({ borderColor: "#ff0000" }),
      styleApply: vi.fn(),
    });

    // The provider's paint lives on its own canvas, not on Leaflet options:
    // the read declines to fabricate it and answers the empty paint.
    expect(manager.getPaint("hm1")).toEqual({
      kind: "none",
      color: "",
      border: "",
      opacity: 1,
      isMulticolor: false,
      colors: [],
    });
  });
});
