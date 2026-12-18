// test/js/control/LayerControl/ui/style/fillValue.warn - the inference warning is
// deduped per layer object and field, so its state cannot outlive the layer.
import { initFixture, installLeafletGlobals } from "../fixture.js";
import { describe, expect, it, vi } from "vitest";
import { FILL_DIMENSION } from "#control/LayerControl/ui/style/fill.js";

/** A layer whose `field` column holds `values`, so the inference can be driven
 *  to one kind, a mix, or no usable value at all. */
const featureLayer = (field: string, values: unknown[]) => {
  const leaves = values.map(value => {
    const leaf = new L.Polygon() as L.Polygon & {
      options: Record<string, unknown>;
      feature: unknown;
      setStyle: unknown;
      on: unknown;
    };
    leaf.options = { fillColor: "#aabbcc", fillOpacity: 0.5, fill: true };
    leaf.feature = { properties: { [field]: value } };
    leaf.setStyle = vi.fn();
    leaf.on = vi.fn();
    return leaf;
  });
  return {
    options: {},
    eachLayer: (fn: (child: unknown) => void) => leaves.forEach(child => fn(child)),
    getBounds: () => ({
      isValid: () => true,
      getSouthWest: () => ({ lat: 0, lng: 0 }),
      getNorthEast: () => ({ lat: 1, lng: 1 }),
    }),
  };
};

const mixedLayer = (field: string) => featureLayer(field, [1, "a", 3]);

const emptyLayer = (field: string) => featureLayer(field, [null, undefined]);

const declareMixed = (
  layer: { options: Record<string, unknown> },
  field: string,
): void => {
  layer.options.foliplus = {
    fill: { field, method: "equal", classes: 3, scheme: "Reds" },
  };
};

const warnings = (spy: ReturnType<typeof vi.spyOn>): number =>
  spy.mock.calls.filter((call: unknown[]) =>
    call.map(String).join(" ").includes("dropping the declaration"),
  ).length;

describe("declared fill inference warning", () => {
  it("warns once for one layer and field, then once more for a new layer object", () => {
    installLeafletGlobals();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const first = mixedLayer("mix");
      declareMixed(first, "mix");
      const a = initFixture({
        data: [{ id: "overlay1", name: "Polygons", role: "overlay", layer: first }],
      });
      FILL_DIMENSION.value!(a.ui, "overlay1");
      FILL_DIMENSION.value!(a.ui, "overlay1");
      expect(warnings(warn)).toBe(1);

      // A re-registered layer is a new object: its dedupe state starts fresh,
      // exactly like the inference cache keyed by the same object. The old
      // id-keyed set would have stayed silent here forever.
      const second = mixedLayer("mix");
      declareMixed(second, "mix");
      const b = initFixture({
        data: [{ id: "overlay1", name: "Polygons", role: "overlay", layer: second }],
      });
      FILL_DIMENSION.value!(b.ui, "overlay1");
      expect(warnings(warn)).toBe(2);
    } finally {
      warn.mockRestore();
    }
  });

  it("keeps two layers and their fields independent", () => {
    installLeafletGlobals();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const first = mixedLayer("mix");
      const second = mixedLayer("other");
      declareMixed(first, "mix");
      declareMixed(second, "other");
      const { ui } = initFixture({
        data: [
          { id: "overlay1", name: "A", role: "overlay", layer: first },
          { id: "overlay2", name: "B", role: "overlay", layer: second },
        ],
      });
      FILL_DIMENSION.value!(ui, "overlay1");
      FILL_DIMENSION.value!(ui, "overlay2");
      // Re-reads stay deduped per layer and field.
      FILL_DIMENSION.value!(ui, "overlay1");
      FILL_DIMENSION.value!(ui, "overlay2");
      expect(warnings(warn)).toBe(2);
    } finally {
      warn.mockRestore();
    }
  });

  it("warns for a field with no usable value and dedupes it too", () => {
    installLeafletGlobals();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const layer = emptyLayer("blank");
      declareMixed(layer, "blank");
      const { ui } = initFixture({
        data: [{ id: "overlay1", name: "A", role: "overlay", layer }],
      });
      FILL_DIMENSION.value!(ui, "overlay1");
      FILL_DIMENSION.value!(ui, "overlay1");
      expect(warnings(warn)).toBe(1);
      const text = warn.mock.calls.map(call => call.map(String).join(" ")).join("\n");
      expect(text).toContain(
        'no usable value to infer the fill kind from field "blank"',
      );
    } finally {
      warn.mockRestore();
    }
  });
  it("keys the dedupe by declaration, so a content-change re-read warns again", () => {
    installLeafletGlobals();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const layer = mixedLayer("mix");
      declareMixed(layer, "mix");
      const { ui } = initFixture({
        data: [{ id: "overlay1", name: "A", role: "overlay", layer }],
      });
      FILL_DIMENSION.value!(ui, "overlay1");
      FILL_DIMENSION.value!(ui, "overlay1");
      expect(warnings(warn)).toBe(1);

      // A content change forgets the cached declaration (declared/key.ts), so
      // the next read parses a NEW declaration record. The warning repeats:
      // the dedupe key is that record, not the still-alive layer object.
      const contentChange = FILL_DIMENSION.contentChange;
      if (contentChange.kind !== "frame") {
        throw new Error("expected a frame content change");
      }
      contentChange.run(ui, "overlay1");
      FILL_DIMENSION.value!(ui, "overlay1");
      expect(warnings(warn)).toBe(2);
    } finally {
      warn.mockRestore();
    }
  });
});
