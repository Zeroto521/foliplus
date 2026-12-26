// test/js/guard/filter-store-single-source.test — G1/G3b: the generic filter
// has one source on the layer record and one shared store seam (see below).
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { globSync } from "tinyglobby";
import { describe, expect, it } from "vitest";

// Guard G1 / G3b of the filter-unify design (step 5).
//
// G1 - the LayerControl controller has a single source for the generic filter.
// Conditions live on the layer record (LayerDoc.layers[id].filter[source]); the
// shared per-map filter store is the only read/write seam over it, and the
// controller keeps no mirror map. Grep the source for the mirror and for the
// retired order-document record; a re-introduction trips the guard.
//
// G3b - a filter persistence goes through the shared filter store, never a
// direct storage call from a control. The controls that own filter surfaces
// (LayerControl generic, Measure, Heatmap) must not reach #platform/storage
// with a filter key. Heatmap own CONFIG persistence (CONST.STORAGE.KEY) is
// exempt - it is not filter data, it is the control own saved config.

const REPO_ROOT = resolve(".");
const read = (rel: string) => readFileSync(resolve(REPO_ROOT, rel), "utf8");

const CONTROLLER = "foliplus/js/control/LayerControl/controller.ts";
// The per-layer filter drop moved with deleteLayer into the presence retire part.
const PRESENCE_RETIRE = "foliplus/js/control/LayerControl/domain/presence/retire.ts";
const MEASURE_MGR = "foliplus/js/control/MeasureControl/manager/index.ts";
// The manager split distributes the filter surface across the facade and its
// method modules; check all of them, not just the facade that imports them.
const MEASURE_METHODS = [
  "foliplus/js/control/MeasureControl/manager/filter.ts",
  "foliplus/js/control/MeasureControl/manager/label.ts",
  "foliplus/js/control/MeasureControl/manager/handleEdit.ts",
];
const HEATMAP_MGR = "foliplus/js/control/HeatmapControl/manager/core.ts";
const HEATMAP_INIT = "foliplus/js/control/HeatmapControl/render/init.ts";
// The heatmap's own durable record (not filter data) lives with its codec.
const HEATMAP_PERSISTENCE = "foliplus/js/control/HeatmapControl/manager/persistence.ts";

describe("generic filter single-source guard (G1)", () => {
  it("the controller no longer keeps a layerFilters mirror map", () => {
    const src = read(CONTROLLER);
    const retire = read(PRESENCE_RETIRE);
    expect(src + retire).not.toMatch(/layerFilters\b/);
    // The public filter slot is the read source; the registry slot is the only alias.
    expect(src).toMatch(/this\.getFilterValue\(id, FILTER_SOURCE\.GENERIC\)/);
    // The clear is the delete path's, now owned by the presence retire part and
    // routed through the public whole-layer filterReset command (it clears every
    // source and declaration, not just the generic slot).
    expect(retire).toMatch(/kind: LAYER_COMMAND\.FILTER_RESET, id/);
  });

  it("uses FILTER_SOURCE symbols, never literal namespaces at call sites", () => {
    const src = read(CONTROLLER) + read(PRESENCE_RETIRE);
    expect(src).not.toMatch(
      /\.(?:getFilterValue|getFilterSlot|getFilterModel|setFilterDeclaration)\([^,]+,\s*["']/,
    );
  });

  it("reintroducing the mirror trips the guard (counterexample)", () => {
    const src = read(CONTROLLER) + read(PRESENCE_RETIRE);
    expect(src).not.toMatch(/layerFilters\s*=\s*new Map/);
  });

  it("has no production reference to the retired order-document filter record", () => {
    // Built by join so this guard itself does not match the repo-wide grep.
    const retired = ["OrderDoc", "filters"].join(".");
    const files = globSync({
      cwd: resolve(REPO_ROOT, "foliplus/js"),
      patterns: ["**/*.ts"],
      absolute: true,
    });
    expect(files.filter(file => readFileSync(file, "utf8").includes(retired))).toEqual(
      [],
    );
  });
});

describe("filter persistence only through the shared store (G3b)", () => {
  const filterFiles = [
    CONTROLLER,
    MEASURE_MGR,
    ...MEASURE_METHODS,
    HEATMAP_MGR,
    HEATMAP_INIT,
  ];

  it.each(filterFiles)("no direct storage write of a filter key in %s", file => {
    const src = read(file);
    const filterKeyCall = /(saveRecord|loadRecord|removeRecord)\s*\([^)]*filter/i;
    expect(src).not.toMatch(filterKeyCall);
  });

  it("Heatmap own config persistence stays allowed (exempt, not a filter key)", () => {
    // The component owns its codec over the generic kernel record; the
    // exemption follows the module that owns it.
    const src = read(HEATMAP_PERSISTENCE);
    expect(src).toMatch(/openSavedConfigRecord|HEATMAP_CODEC/);
  });
});
