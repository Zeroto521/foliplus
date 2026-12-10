// test/js/control/HeatmapControl/scan/filter.reset.test.ts - reset scope: Clear
// resets the selected source only, a layer delete resets the layer.
import { RANGE, USER_RANGE, fsGet, makeManager } from "../fixture.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { HeatmapManager } from "#control/HeatmapControl/manager/index.js";

afterEach(() => {
  delete globalThis.h3;
  delete globalThis.chroma;
});

describe("Heatmap filter reset scope", () => {
  let m: HeatmapManager;

  beforeEach(() => {
    window.localStorage.clear();
    m = makeManager();
  });

  it("resetState clears only the selected source, keeping sibling intents and declarations", () => {
    m.selectedLayerId = "layer1";
    m.ensureFilterHost("layer1");
    m.ensureFilterHost("sibling");
    m.filterStore.setDeclaration(m.layerId, "layer1", RANGE);
    m.filterStore.setDeclaration(m.layerId, "sibling", RANGE);
    // restore writes value + ownership verbatim (no snapshot-based normalize).
    m.filterStore.restore(m.layerId, "layer1", USER_RANGE);
    m.filterStore.restore(m.layerId, "sibling", USER_RANGE);

    m.resetState({} as any);

    // The selected source returns to its declaration (the reset contract).
    expect(m.filterStore.isOwned(m.layerId, "layer1")).toBe(false);
    expect(fsGet(m, "layer1")).toEqual(RANGE);
    // A sibling source is a different surface's intent: untouched.
    expect(m.filterStore.isOwned(m.layerId, "sibling")).toBe(true);
    expect(fsGet(m, "sibling")).toEqual(USER_RANGE);
  });

  it("a layer-delete reset clears every source and its declaration", () => {
    m.selectedLayerId = "layer1";
    m.ensureFilterHost("layer1");
    m.ensureFilterHost("sibling");
    m.filterStore.setDeclaration(m.layerId, "layer1", RANGE);
    m.filterStore.setDeclaration(m.layerId, "sibling", RANGE);
    m.filterStore.restore(m.layerId, "layer1", USER_RANGE);
    m.filterStore.restore(m.layerId, "sibling", USER_RANGE);

    m.resetState({} as any, "layer");

    // A layer delete is the one path that drops every source and declaration.
    expect(m.filterStore.isOwned(m.layerId, "layer1")).toBe(false);
    expect(fsGet(m, "layer1")).toBeUndefined();
    expect(m.filterStore.isOwned(m.layerId, "sibling")).toBe(false);
    expect(fsGet(m, "sibling")).toBeUndefined();
  });
});
