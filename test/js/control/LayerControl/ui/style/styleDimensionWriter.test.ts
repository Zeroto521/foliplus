// test/js/control/LayerControl/ui/style/styleDimensionWriter - one named entry to a dimension's slots.
//
// `getDimension` is total for unknown keys and both slots are optional, so the
// helper is the one place that turns either miss into an error naming the key
// and the operation. This file registers its own synthetic descriptors (the
// registry is module-scoped and the real dimension table is not imported here),
// so the forwarding and the two failure paths are exact.
import { describe, expect, it, vi } from "vitest";
import { DIM, type LayerRecord } from "#core/layer/index.js";
import type { LayerDimension } from "#control/LayerControl/type.js";
import type { VisibilityCommit } from "#control/LayerControl/ui/apply.js";
import type { LayerUI } from "#control/LayerControl/ui/index.js";
import { registerDimension } from "#control/LayerControl/ui/style/dimensionRegistry.js";
import {
  resetDimension,
  writeDimension,
} from "#control/LayerControl/ui/style/styleDimensionWriter.js";

/** Only forwarded to the descriptor; the spies below ignore it. */
const ui = {} as LayerUI;

const descriptor = (
  key: LayerDimension["key"],
  slots: Partial<Pick<LayerDimension, "write" | "reset">> = {},
): LayerDimension => ({
  key,
  gate: () => true,
  value: () => undefined,
  row: () => document.createElement("div"),
  contentChange: { kind: "none" },
  ...slots,
});

const write = vi.fn();
const reset = vi.fn((): VisibilityCommit => ({
  id: "layer-1",
  kind: "vector",
  entry: { id: "layer-1", kind: "vector" } as unknown as LayerRecord,
  hasWrittenVisible: true,
  hasIntentMoved: false,
  isIntentVisible: true,
}));

/** The keys the six style files write through the helper: fill / border /
 *  opacity / zoom range (fill.ts, fillOpacity.ts and fillValue.ts share FILL). */
const WRITTEN_KEYS = [DIM.BORDER, DIM.FILL, DIM.OPACITY, DIM.ZOOM_RANGE] as const;

for (const key of WRITTEN_KEYS) registerDimension(descriptor(key, { write, reset }));
// Two slots-only descriptors for the missing-operation paths.
registerDimension(descriptor(DIM.SIZE, { write }));
registerDimension(descriptor(DIM.LABEL, { reset }));

describe("writeDimension", () => {
  it("forwards the write for every key the style panel uses", () => {
    for (const key of WRITTEN_KEYS) {
      const value = { probe: key };
      writeDimension(key, ui, "layer-1", value);
      expect(write).toHaveBeenCalledWith(ui, "layer-1", value);
    }
  });

  it("names an unregistered key", () => {
    expect(() => writeDimension("ghost", ui, "layer-1", {})).toThrow(
      /^\[[^\]]+\] style dimension "ghost" is not registered/,
    );
  });

  it("names a descriptor without a write slot", () => {
    expect(() => writeDimension(DIM.LABEL, ui, "layer-1", {})).toThrow(
      new RegExp(`^\\[[^\\]]+\\] style dimension "${DIM.LABEL}" has no write`),
    );
  });
});

describe("resetDimension", () => {
  it("returns the projection commit for every key the style panel uses", () => {
    for (const key of WRITTEN_KEYS) {
      expect(resetDimension(key, ui, "layer-1")).toEqual(reset());
      expect(reset).toHaveBeenCalledWith(ui, "layer-1");
    }
  });

  it("names an unregistered key", () => {
    expect(() => resetDimension("ghost", ui, "layer-1")).toThrow(
      /^\[[^\]]+\] style dimension "ghost" is not registered/,
    );
  });

  it("names a descriptor without a reset slot", () => {
    expect(() => resetDimension(DIM.SIZE, ui, "layer-1")).toThrow(
      new RegExp(`^\\[[^\\]]+\\] style dimension "${DIM.SIZE}" has no reset`),
    );
  });
});
