// test/js/control/LayerControl/controller.paint — LayerAPI.getPaint.
//
// getStyle is tested next door; this file pins the actual-paint read: the
// registry boundary (unknown id null, registered id with no carrier an empty
// paint), the drawn summary of a real tree, and the mounted facade.
import { initFixture } from "./ui/fixture.js";
import { beforeEach, describe, expect, it } from "vitest";

describe("LayerAPI.getPaint", () => {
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
    window.CONFIG = { ...window.CONFIG, name: "LayerControl", locale_code: "en" };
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
      multicolor: false,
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
      multicolor: false,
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
    expect(paint.multicolor).toBe(true);
    expect(paint.colors).toEqual(["#440154", "#ff0000"]);
  });

  it("is mounted on the public facade and versioned", () => {
    const { map } = initFixture();
    const api = map.foliplus.LayerAPI;

    expect(api.capabilities.version).toBe(9);
    expect(api.getPaint("ghost")).toBeNull();
  });
});
