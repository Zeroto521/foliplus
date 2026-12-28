// control/LayerControl/domain/styleQuery.provenance — provenance single-source regression
//
// Pins the P3-2593-P3-2 convergence: snapshot provenance is derived ONLY by
// each descriptor's valueSource (installed by defineDimension). A second
// derivation in the query (the deleted prov() helper) could drift from it;
// these cases fix the observable mapping the helper used to produce:
// gate reject -> "none", user-set key -> "intent", otherwise "author", and
// a dimension without a valueSource (label content dimension) -> "declared"
// (its own gate still decides none-vs-report below).
import { asDouble, asInvalidInput } from "../../../fixture.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  type LabelConfig,
  type LayerRecord,
  type LayerRegistry,
} from "#core/layer/index.js";
import { createStyleQuery } from "#control/LayerControl/domain/styleQuery.js";
import type { LabelManager } from "#control/LayerControl/label/index.js";
import type { LayerUI } from "#control/LayerControl/ui/index.js";
import { DIM_ORDER } from "#control/LayerControl/ui/style/registry.js";

vi.mock("#control/LayerControl/ui/style/registry.js", () => ({
  DIM_ORDER: ["opacity", "fill"],
  getDimension: (key: string) => mockDimensions.get(key),
}));

const mockDimensions = new Map<string, unknown>();

const makeQuery = (ui: unknown, layerInfo: unknown) =>
  createStyleQuery({
    uiOf: () => asInvalidInput<LayerUI | null>(ui),
    registryOf: () =>
      asDouble<LayerRegistry>({
        get: () => asInvalidInput<LayerRecord | undefined>(layerInfo),
      }),
    labelOf: () =>
      asDouble<LabelManager>({
        resolveConfig: () => ({
          value: asDouble<LabelConfig>({}),
          provenance: "author",
        }),
      }),
    warn: () => undefined,
  });

afterEach(() => {
  mockDimensions.clear();
  vi.clearAllMocks();
});

describe("styleQuery provenance (single source)", () => {
  it("reads intent/author/none straight from each valueSource", () => {
    const ui = { tag: "ui" };
    mockDimensions.set("opacity", {
      gate: () => true,
      valueSource: () => "intent",
      snapshot: () => ({}),
    });
    mockDimensions.set("fill", {
      gate: () => true,
      valueSource: () => "author",
      snapshot: () => ({}),
    });
    const snap = makeQuery(ui, { id: "l1" }).snapshot("l1");
    expect(snap?.provenance.opacity).toBe("intent");
    expect(snap?.provenance.fill).toBe("author");
  });

  it("falls back to declared when a dimension has no valueSource", () => {
    mockDimensions.set("opacity", {
      gate: () => true,
      snapshot: () => ({}),
    });
    mockDimensions.set("fill", {
      gate: () => false,
      valueSource: () => "none",
      snapshot: () => ({}),
    });
    const snap = makeQuery({}, { id: "l1" }).snapshot("l1");
    expect(snap?.provenance.opacity).toBe("declared");
    expect(snap?.provenance.fill).toBe("none");
  });

  it("walks DIM_ORDER for provenance keys", () => {
    for (const key of DIM_ORDER) {
      mockDimensions.set(key, { gate: () => true, snapshot: () => ({}) });
    }
    const snap = makeQuery({}, { id: "l1" }).snapshot("l1");
    expect(Object.keys(snap?.provenance ?? {})).toContain("opacity");
    expect(Object.keys(snap?.provenance ?? {})).toContain("fill");
  });
});
