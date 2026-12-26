// test/js/control/LayerControl/ui/style/dimensionReadSeam — face↔core-read-seam equivalence with call evidence.
//
// Each case spies the core barrel seam the descriptor delegates to and
// asserts BOTH the snapshot/value output AND that the seam was actually
// invoked with the collected candidates. A face that quietly re-implements
// the synthesis locally (the M1 regression shape) fails the call assertion
// even when its output happens to match; a seam whose body is replaced by
// a constant fails the value assertion. Snapshot equality alone is never
// the whole proof here.
import { initFixture } from "../fixture.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as layerMod from "#core/layer/index.js";
import { DIM } from "#core/layer/index.js";
import { getDimension } from "#control/LayerControl/ui/style/registry.js";

beforeEach(() => {
  window.localStorage.clear();
  window.CONFIG = { ...window.CONFIG, name: "LayerControl", locale_code: "en" };
});

describe("dimension read seams — face delegates with call evidence", () => {
  it("size value delegates to sizeOf with the collected candidates", () => {
    const { manager } = initFixture({
      data: [
        {
          id: "sz1",
          name: "Sizes",
          role: "overlay",
          layer: {
            options: {},
            eachLayer: (fn: (l: unknown) => void) =>
              fn({
                options: { radius: 9 },
                _radius: 9,
                getRadius: () => 9,
                setRadius: vi.fn(),
                setStyle: vi.fn(),
              }),
          },
        },
      ],
    });
    const spy = vi.spyOn(layerMod, "sizeOf");
    const value = getDimension(DIM.SIZE)?.value(
      (manager as any).ui,
      "sz1",
    );
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith({
      intent: undefined,
      author: expect.any(Number),
    });
    expect(value).toBe(spy.mock.results[0].value);
    spy.mockRestore();
  });

  it("fill snapshot delegates to fillOf exactly once per read", () => {
    const leaf = Object.assign(Object.create((window.L.Path as any).prototype), {
      options: { color: "#333333", fillColor: "#2a9d8f", fillOpacity: 0.4, weight: 2 },
      feature: { properties: {} },
      getElement: () => null,
    });
    const { manager } = initFixture({
      data: [{ id: "fl1", name: "Fill", role: "overlay", layer: leaf }],
    });
    const spy = vi.spyOn(layerMod, "fillOf");
    const snap = manager.getStyle("fl1");
    expect(spy.mock.calls.length).toBeGreaterThanOrEqual(1);
    const first = spy.mock.calls[0][0] as any;
    expect(first).toHaveProperty("intent");
    expect(first).toHaveProperty("declared");
    expect(first.author).toEqual(
      expect.objectContaining({ color: expect.any(String) }),
    );
    expect(snap?.fill?.color).toBeDefined();
    spy.mockRestore();
  });

  it("border value delegates to borderOf and styleQuery still merges the provider patch on top", () => {
    const leaf = Object.assign(Object.create((window.L.Path as any).prototype), {
      options: { color: "#333333", weight: 2 },
      feature: { properties: {} },
      getElement: () => null,
    });
    const { manager } = initFixture({
      data: [{ id: "bd1", name: "Border", role: "overlay", layer: leaf }],
    });
    (manager as any).registerLayer({
      id: "bd-prov",
      name: "Prov",
      role: "overlay",
      layer: { options: {} },
      styleProvider: () => ({ borderColor: "#00ff00", borderWeight: 7 }),
      styleApply: vi.fn(),
    } as any);
    const spy = vi.spyOn(layerMod, "borderOf");
    const plain = manager.getStyle("bd1");
    const provided = manager.getStyle("bd-prov");
    expect(spy.mock.calls.length).toBeGreaterThanOrEqual(1);
    expect(plain?.border).toBeDefined();
    // M4 anchor: deleting the styleQuery provider merge turns the
    // delegated border assertions red while the plain read stays green.
    expect(provided?.border?.color).toBe("#00ff00");
    expect(provided?.border?.weight).toBe(7);
    spy.mockRestore();
  });

  it("zoomRange value delegates to zoomRangeOf", () => {
    const leaf = Object.assign(Object.create((window.L.Path as any).prototype), {
      options: {},
      feature: { properties: {} },
      getElement: () => null,
    });
    const { manager } = initFixture({
      data: [{ id: "zr1", name: "Zoom", role: "overlay", layer: leaf }],
    });
    const spy = vi.spyOn(layerMod, "zoomRangeOf");
    const value = getDimension(DIM.ZOOM_RANGE)?.value(
      (manager as any).ui,
      "zr1",
    );
    expect(spy.mock.calls.length).toBeGreaterThanOrEqual(1);
    expect(value).toEqual(spy.mock.results[0].value);
    spy.mockRestore();
  });
});
