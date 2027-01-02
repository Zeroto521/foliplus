// Unit tests for HeatmapControl/state — the state mixin methods.
import { asDouble, asInvalidInput } from "#test/fixture.js";
import {
  fsGet,
  fsOwned,
  fsRestore,
  makeConfig,
  makeManager,
  stubFeatures,
  stubPointLayers,
} from "../fixture.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { layerDocKeyOf } from "#core/layer/index.js";
import { CLASS_COUNT, METHOD } from "#core/value/index.js";
import type { ConfigHeatmap } from "#foliplus/config-schema.js";
import { BORDER_WEIGHT } from "#ui/index.js";
import * as CONST from "#control/HeatmapControl/const.js";
import type { HeatmapManager } from "#control/HeatmapControl/manager/index.js";

afterEach(() => {
  delete globalThis.h3;
  delete globalThis.chroma;
});

describe("HeatmapManager — source meta for the attrs panel", () => {
  const metaOf = (m: HeatmapManager) =>
    window.map.foliplus.layerApi.createCanvas.mock.calls.find(
      ([opts]: [{ id?: string }]) => opts.id === m.layerId,
    )![0].meta as Record<string, string | number>;

  it("passes a shared meta object to createCanvas", () => {
    const m = makeManager();
    const meta = metaOf(m);
    expect(meta).toBe(m.sourceMeta);
    expect(meta).toEqual({});
  });

  it("writes source layer name and aggregation field on sync", () => {
    const m = makeManager();
    m.pointLayers = [{ id: "pts", name: "Stores", extent: [], count: 2 }];
    m.selectedLayerId = "pts";
    m.agg = "sum";
    m.field = "sales";

    m.syncSourceMeta();

    expect(m.sourceMeta["HeatmapControl.meta_source_layer"]).toBe("Stores");
    expect(m.sourceMeta["HeatmapControl.meta_agg_field"]).toBe("sales");
    // Only the two user-facing rows are published: the internal source id
    // is not panel content, and a raw meta entry would render as one.
    expect(Object.keys(m.sourceMeta).sort()).toEqual([
      "HeatmapControl.meta_agg_field",
      "HeatmapControl.meta_source_layer",
    ]);
    expect(window.map.foliplus.layerApi.markLayerUpdated).toHaveBeenCalledWith(
      m.layerId,
    );
  });

  it("omits the field row under count aggregation", () => {
    const m = makeManager();
    m.pointLayers = [{ id: "pts", name: "Stores", extent: [], count: 1 }];
    m.selectedLayerId = "pts";
    m.agg = "count";
    m.field = "sales";

    m.syncSourceMeta();

    expect(m.sourceMeta["HeatmapControl.meta_source_layer"]).toBe("Stores");
    expect(m.sourceMeta["HeatmapControl.meta_agg_field"]).toBe("");
  });

  it("omits the aggregation field when the stored field is empty", () => {
    const m = makeManager();
    m.pointLayers = [{ id: "pts", name: "Stores", extent: [], count: 1 }];
    m.selectedLayerId = "pts";
    m.agg = "avg";
    m.field = "";

    m.syncSourceMeta();

    expect(m.sourceMeta["HeatmapControl.meta_agg_field"]).toBe("");
  });

  it("clears both rows when no layer is selected", () => {
    const m = makeManager();
    m.sourceMeta["HeatmapControl.meta_source_layer"] = "Stores";
    m.sourceMeta["HeatmapControl.meta_agg_field"] = "sales";
    m.selectedLayerId = null;

    m.syncSourceMeta();

    expect(m.sourceMeta["HeatmapControl.meta_source_layer"]).toBe("");
    expect(m.sourceMeta["HeatmapControl.meta_agg_field"]).toBe("");
  });

  it("publishes the stored field verbatim (no legacy prefix rewrite)", () => {
    const m = makeManager();
    m.pointLayers = [{ id: "pts", name: "Stores", extent: [], count: 1 }];
    m.selectedLayerId = "pts";
    m.agg = "max";
    m.field = "properties.value";

    m.syncSourceMeta();

    // The compat prefix stripper is gone: the manager publishes what it stores.
    expect(m.sourceMeta["HeatmapControl.meta_agg_field"]).toBe("properties.value");
  });

  it("clears the name when the selected id is no longer in pointLayers", () => {
    const m = makeManager();
    m.pointLayers = [{ id: "other", name: "Other", extent: [], count: 1 }];
    m.selectedLayerId = "gone";
    m.sourceMeta["HeatmapControl.meta_source_layer"] = "Stores";

    m.syncSourceMeta();

    expect(m.sourceMeta["HeatmapControl.meta_source_layer"]).toBe("");
  });

  it("does not stamp Updated when the published values are unchanged", () => {
    const m = makeManager();
    m.pointLayers = [{ id: "pts", name: "Stores", extent: [], count: 1 }];
    m.selectedLayerId = "pts";
    m.agg = "count";

    m.syncSourceMeta();
    const markLayerUpdated = window.map.foliplus.layerApi.markLayerUpdated;
    expect(markLayerUpdated).toHaveBeenCalledTimes(1);

    m.syncSourceMeta();
    expect(markLayerUpdated).toHaveBeenCalledTimes(1);
  });
});

describe("resetState — CONTRACT fields", () => {
  it("clears the points cache so a re-selected source rebuilds from live data", () => {
    // Clear resets the snapshot pair but used to leave cache.points behind:
    // re-selecting the same source then hit the points cache and returned
    // early, leaving the snapshot null and the filter row dead. The points
    // cache is part of the same derived state and must drop with it.
    const m = makeManager();
    stubPointLayers([{ id: "layer1", name: "P", extent: [] }]);
    stubFeatures([{ lat: 1, lng: 2, properties: { value: 1 } }]);
    m.scanMapLayers();
    m.selectedLayerId = "layer1";
    m.agg = CONST.AGG.COUNT;
    m.field = "";
    expect(m.getSelectedPoints()).toHaveLength(1);
    expect(m.cache.points).not.toBeNull();
    expect(m.cache.snapshot).not.toBeNull();

    m.resetState(makeConfig({ agg: CONST.AGG.COUNT }));

    expect(m.cache.points).toBeNull();
    expect(m.cache.snapshot).toBeNull();

    // The source data moved while the selection was cleared; re-selecting the
    // same source must walk the live layer, not answer from the pre-Clear cache.
    stubFeatures([{ lat: 3, lng: 4, properties: { value: 1 } }]);
    m.selectedLayerId = "layer1";
    const pts = m.getSelectedPoints();
    expect(pts).toHaveLength(1);
    expect(pts[0]).toMatchObject({ lat: 3, lng: 4 });
    expect(m.cache.snapshot).not.toBeNull();
  });

  it("reads the declared config fields directly (no library default)", () => {
    const m = makeManager();
    m.agg = CONST.AGG.SUM;
    m.method = "quantile";
    m.scheme = "Greens";
    m.numClasses = 9;
    // CONFIG.agg/numClasses/method/colorScheme are CONTRACT fields: the
    // Python layer writes them, so resetState copies them verbatim. An
    // undefined value passes through (the page is broken, not defaulted).
    m.resetState(
      asDouble<ConfigHeatmap>({
        agg: "sum",
        numClasses: 5,
        method: "equal",
        colorScheme: "Blues",
      }),
    );
    expect(m.agg).toBe("sum");
    expect(m.numClasses).toBe(5);
    expect(m.method).toBe("equal");
    expect(m.scheme).toBe("Blues");
  });
});

describe("HeatmapManager — versioned persisted config", () => {
  const KEY = CONST.STORAGE.KEY;

  /** The kernel reads the record once when the manager mounts, so a test that
   *  exercises the read path seeds storage first and then builds the manager. */
  const managerReading = (stored?: string) => {
    if (stored === undefined) window.localStorage.removeItem(KEY);
    else window.localStorage.setItem(KEY, stored);
    return makeManager();
  };

  describe("saveConfig — writes the version stamp", () => {
    it("includes version alongside every other persisted field", () => {
      const m = makeManager();
      m.selectedLayerId = "layer_abc";
      m.agg = CONST.AGG.SUM;
      m.method = METHOD.QUANTILE;
      m.scheme = "Blues";
      m.numClasses = 4;
      m.borderWeight = 2;
      m.borderColor = "#ff0000";
      m.isLabelShown = true;
      m.labelFormat = "comma";
      m.field = "price";

      m.saveConfig();

      const stored = JSON.parse(window.localStorage.getItem(KEY)!);
      expect(stored.version).toBe(CONST.RECORD_VERSION);
      expect(stored.data.layerId).toBe("layer_abc");
      expect(stored.data.agg).toBe("sum");
      expect(stored.data.numClasses).toBe(4);
    });

    it("saves null layerId when no layer selected", () => {
      const m = makeManager();
      m.selectedLayerId = null;
      m.saveConfig();
      const stored = JSON.parse(window.localStorage.getItem(KEY)!);
      expect(stored.data.layerId).toBeNull();
    });
  });

  describe("clearSavedConfig", () => {
    it("removes the storage key", () => {
      const m = makeManager();
      window.localStorage.setItem(KEY, JSON.stringify({ agg: "sum" }));
      expect(window.localStorage.getItem(KEY)).not.toBeNull();
      m.clearSavedConfig();
      expect(window.localStorage.getItem(KEY)).toBeNull();
    });

    it("does not throw when key does not exist", () => {
      const m = makeManager();
      expect(() => m.clearSavedConfig()).not.toThrow();
    });

    it("swallows removeItem errors and logs a warning", () => {
      const warn = vi.fn();
      vi.spyOn(console, "warn").mockImplementation(warn);
      const m = makeManager();
      // MockStorage exposes removeItem on its prototype; spy there so the
      // manager's `window.localStorage.removeItem(...)` call is intercepted.
      const proto = Object.getPrototypeOf(window.localStorage);
      const removeItem = vi.spyOn(proto, "removeItem").mockImplementation(() => {
        throw new Error("quota");
      });
      try {
        expect(() => m.clearSavedConfig()).not.toThrow();
        expect(removeItem).toHaveBeenCalledWith(KEY);
        expect(warn).toHaveBeenCalledWith(
          expect.stringContaining("failed to remove data"),
          expect.any(Error),
        );
      } finally {
        removeItem.mockRestore();
        vi.restoreAllMocks();
      }
    });
  });

  describe("loadSavedConfig — current envelope version only", () => {
    it("returns null when nothing is stored", () => {
      expect(managerReading().loadSavedConfig()).toBeNull();
    });

    it("returns the current-envelope record's payload", () => {
      const config = {
        version: CONST.RECORD_VERSION,
        layerId: "x",
        agg: "sum",
        method: "jenks",
      };
      const m = managerReading(
        JSON.stringify({ version: CONST.RECORD_VERSION, data: config }),
      );
      expect(m.loadSavedConfig()).toEqual(config);
    });

    it("discards a pre-envelope flat record instead of applying it", () => {
      const legacy = { layerId: "x", agg: "sum", method: "jenks", scheme: "Reds" };
      const m = managerReading(JSON.stringify(legacy));
      expect(m.loadSavedConfig()).toBeNull();
    });

    it("discards an older/unknown-version envelope instead of applying it", () => {
      const m = managerReading(
        JSON.stringify({ version: 999, data: { layerId: "x", agg: "sum" } }),
      );
      expect(m.loadSavedConfig()).toBeNull();
    });

    it("returns null for corrupted JSON", () => {
      const m = managerReading("not-json");
      expect(m.loadSavedConfig()).toBeNull();
    });
  });

  describe("saved records are validated at the boundary", () => {
    // loadRecord is a static assertion, not a check: a record from an older
    // build, a hand-edited one, or one from a future version holds whatever
    // it likes. A bad field must keep the default instead of reaching the
    // classifier (which used to re-mean an unknown method as equal) or chroma
    // (whose throw used to abort the panel on load).
    const store = (record: unknown) =>
      window.localStorage.setItem(
        KEY,
        JSON.stringify({ version: CONST.RECORD_VERSION, data: record }),
      );
    /** Seed one payload and read it through a freshly mounted manager: the
     *  kernel parses at registration, so a second payload needs a new mount. */
    const loadAfter = (record: unknown) => {
      store(record);
      return makeManager().loadSavedConfig();
    };

    it("drops a method the classifier does not implement", () => {
      store({ method: "bogus", agg: "sum", scheme: "Reds" });
      const m = makeManager();
      const before = m.method;
      const loaded = m.loadSavedConfig()!;
      expect(loaded.method).toBeUndefined();
      // The neighbouring fields are unaffected by one bad one.
      expect(loaded.agg).toBe("sum");
      expect(loaded.scheme).toBe("Reds");
      m.applySavedConfig(loaded);
      expect(m.method).toBe(before);
    });

    it("rejects a padded or differently-cased method", () => {
      // A method is a protocol token, so padding and case are meaningful.
      expect(loadAfter({ method: " equal " })!.method).toBeUndefined();
      expect(loadAfter({ method: "EQUAL" })!.method).toBeUndefined();
      expect(loadAfter({ method: "equal" })!.method).toBe("equal");
    });

    it("drops an unknown aggregation and a non-integer class count", () => {
      const loaded = loadAfter({ agg: "median", numClasses: 3.5, scheme: "Reds" })!;
      expect(loaded.agg).toBeUndefined();
      expect(loaded.numClasses).toBeUndefined();
      expect(loaded.scheme).toBe("Reds");
    });

    it("clamps an out-of-range class count and keeps a null layerId", () => {
      const loaded = loadAfter({ numClasses: 99, layerId: null })!;
      expect(loaded.numClasses).toBe(CLASS_COUNT.MAX);
      // null means "the user cleared the selection", so it is preserved
      // rather than treated as an absent field.
      expect(loaded.layerId).toBeNull();
    });

    it("drops a payload version stamp that is not a positive integer", () => {
      // The payload may carry its own stamp; present-but-invalid is not a
      // version at all.
      const zero = loadAfter({ version: 0, agg: "sum" })!;
      expect(zero.version).toBeUndefined();
      expect(zero.agg).toBe("sum");
      expect(loadAfter({ version: 1.5 })!.version).toBeUndefined();
      expect(loadAfter({ version: "3" })!.version).toBeUndefined();
    });

    it("clamps a border weight the way the live setter does", () => {
      // The panel offers BORDER_WEIGHT, so a record must not enter the
      // manager through a wider gate than the UI itself provides.
      expect(loadAfter({ borderWeight: -4 })!.borderWeight).toBe(BORDER_WEIGHT.MIN);
      expect(loadAfter({ borderWeight: 99 })!.borderWeight).toBe(BORDER_WEIGHT.MAX);
    });

    it("drops a label format outside the NumberStyle union", () => {
      store({ labelFormat: "currency" });
      expect(makeManager().loadSavedConfig()!.labelFormat).toBeUndefined();
    });

    it("ignores a non-object record and leaves the one-shot guard alone", () => {
      store([1, 2, 3]);
      const m = makeManager();
      expect(m.loadSavedConfig()).toBeNull();
      m.applySavedConfig(
        asInvalidInput<Parameters<typeof m.applySavedConfig>[0]>([1, 2, 3]),
      );
      expect(m.state.hasScanned).toBe(false);
    });
  });

  describe("applySavedConfig parses whatever a caller hands it", () => {
    it("applies every field when the payload has no version stamp", () => {
      const m = makeManager();
      m.applySavedConfig({
        layerId: "layer_xyz",
        agg: "max",
        method: "equal",
        scheme: "Greens",
        numClasses: 5,
        borderWeight: 3,
        borderColor: "#00ff00",
        isLabelShown: true,
        labelFormat: "percent",
        field: "properties.qty",
      } as Parameters<typeof m.applySavedConfig>[0]);
      expect(m.selectedLayerId).toBe("layer_xyz");
      expect(m.agg).toBe("max");
      expect(m.method).toBe("equal");
      expect(m.scheme).toBe("Greens");
      expect(m.numClasses).toBe(5);
      expect(m.borderWeight).toBe(3);
      expect(m.borderColor).toBe("#00ff00");
      expect(m.isLabelShown).toBe(true);
      expect(m.labelFormat).toBe("percent");
      // No prefix rewrite: the caller's stored field is applied verbatim.
      expect(m.field).toBe("properties.qty");
    });

    it("clamps numClasses to valid range", () => {
      const m = makeManager();
      m.applySavedConfig({ numClasses: 99 });
      expect(m.numClasses).toBe(CLASS_COUNT.MAX);

      m.applySavedConfig({ numClasses: 0 });
      expect(m.numClasses).toBe(CLASS_COUNT.MIN);
    });

    it("applies only present fields, keeps defaults for missing", () => {
      const m = makeManager();
      m.agg = "custom_agg";
      m.applySavedConfig({ agg: "sum" });
      expect(m.agg).toBe("sum");
      expect(m.method).toBe("jenks");
      expect(m.scheme).toBe("Reds");
    });

    it("sets selectedLayerId to null when layerId is missing", () => {
      const m = makeManager();
      m.selectedLayerId = "old_layer";
      m.applySavedConfig({});
      expect(m.selectedLayerId).toBeNull();
    });

    it("leaves a record without a field unresolved until the first scan resolves it", () => {
      // An old record may carry `field: ""` (the retired auto sentinel). The
      // parser drops empty strings, so applying it leaves the manager's
      // default in place; the first updateFieldSelector resolves and persists
      // the first numeric field (covered in ui.test.ts).
      window.localStorage.setItem(
        KEY,
        JSON.stringify({ version: CONST.RECORD_VERSION, data: { field: "" } }),
      );
      const m = makeManager();
      expect(m.loadSavedConfig()).toEqual({});
      m.applySavedConfig(m.loadSavedConfig()!);
      expect(m.field).toBe("");
    });

    it("stores an explicit field pick as the real name", () => {
      const m = makeManager();
      m.field = "price";
      m.saveConfig();
      const stored = JSON.parse(window.localStorage.getItem(KEY)!);
      expect(stored.data.field).toBe("price");
      const m2 = makeManager();
      m2.applySavedConfig(m.loadSavedConfig()!);
      expect(m2.field).toBe("price");
    });

    it("ignores undefined borderWeight, keeps current value", () => {
      const m = makeManager();
      m.borderWeight = 2.5;
      m.applySavedConfig({});
      expect(m.borderWeight).toBe(2.5);
    });
  });

  describe("flush — teardown safety", () => {
    it("writes the pending config on flush, and is idempotent", () => {
      const m = makeManager();
      m.selectedLayerId = "layer_x";
      m.agg = CONST.AGG.AVG;
      m.scheme = "Greens";
      m.numClasses = 5;
      m.saveConfig(); // schedule a write — flush below lands it

      m.flush();

      const stored = JSON.parse(window.localStorage.getItem(KEY)!);
      expect(stored.data.layerId).toBe("layer_x");
      expect(stored.data.agg).toBe("avg");
      expect(stored.data.scheme).toBe("Greens");
      expect(stored.data.numClasses).toBe(5);
      expect(stored.version).toBe(CONST.RECORD_VERSION);

      // A second flush must not double-write or drop fields — the timer is
      // already cleared by the first flush, so the second call is a no-op.
      const before = window.localStorage.getItem(KEY);
      m.flush();
      expect(window.localStorage.getItem(KEY)).toBe(before);
    });

    it("flush is a no-op when nothing has been scheduled", () => {
      // Conditional-flush semantic: a teardown that has nothing pending must
      // not rewrite the record. Storage stays untouched.
      const m = makeManager();
      m.selectedLayerId = "layer_x";
      m.flush();
      expect(window.localStorage.getItem(KEY)).toBeNull();
    });
  });

  describe("round-trip", () => {
    it("save → load → apply preserves every field (version travels with the record)", () => {
      const m1 = makeManager();
      m1.selectedLayerId = "r1";
      m1.agg = "avg";
      m1.method = "heads";
      m1.scheme = "Viridis";
      m1.numClasses = 3;
      m1.borderWeight = 0.5;
      m1.borderColor = "#111111";
      m1.isLabelShown = true;
      m1.field = "value";
      fsRestore(m1, m1.layerId, "r1", {
        kind: "atom",
        field: "value",
        op: "between",
        range: [1, 2],
      });
      m1.saveConfig();

      const stored = JSON.parse(window.localStorage.getItem(KEY)!);
      expect(stored.version).toBe(CONST.RECORD_VERSION);
      // The filter half lives under the shared store key, not the old key:
      // the old component key keeps only style fields now.
      expect(stored.filters).toBeUndefined();
      const storeRecord = JSON.parse(
        window.localStorage.getItem(layerDocKeyOf(m1.map))!,
      );
      expect(storeRecord.intent?.layers[m1.layerId].filter["dynamic:r1"]).toEqual({
        value: { kind: "atom", field: "value", op: "between", range: [1, 2] },
        owned: true,
      });

      const m2 = makeManager();
      const loaded = m2.loadSavedConfig();
      expect(loaded).toEqual(stored.data);
      m2.applySavedConfig(loaded!);
      expect(m2.selectedLayerId).toBe("r1");
      expect(m2.agg).toBe("avg");
      expect(m2.method).toBe("heads");
      expect(m2.scheme).toBe("Viridis");
      expect(m2.numClasses).toBe(3);
      expect(m2.borderWeight).toBe(0.5);
      expect(m2.borderColor).toBe("#111111");
      expect(m2.isLabelShown).toBe(true);
      expect(m2.field).toBe("value");
      // The ownership flag and the per-source filter travel together: the
      // reloaded manager must not let the declaration overwrite either.
      expect(fsOwned(m2, m2.layerId, m2.selectedLayerId!)).toBe(true);
      expect(fsGet(m2, "r1")).toEqual({
        kind: "atom",
        field: "value",
        op: "between",
        range: [1, 2],
      });
    });

    it("preserves falsy values (false / 0) through save → load → apply", () => {
      const m1 = makeManager();
      m1.isLabelShown = false;
      m1.borderWeight = 0;
      m1.saveConfig();

      const m2 = makeManager();
      const loaded = m2.loadSavedConfig();
      expect(loaded).not.toBeNull();
      m2.applySavedConfig(loaded!);

      expect(m2.isLabelShown).toBe(false);
      expect(m2.borderWeight).toBe(0);
    });
  });
});

describe("HeatmapManager — persisted per-source filters", () => {
  const KEY = CONST.STORAGE.KEY;
  const atom = {
    kind: "atom" as const,
    field: "magnitude",
    op: "between" as const,
    range: [2, 4] as [number, number],
  };

  it("saves each source filter and restores the map on load/apply", () => {
    const m1 = makeManager();
    m1.selectedLayerId = "layer_a";
    fsRestore(m1, m1.layerId, "layer_a", atom);
    fsRestore(m1, m1.layerId, "layer_b", { ...atom, field: "weight" });
    m1.saveConfig();

    const stored = JSON.parse(window.localStorage.getItem(KEY)!);
    // The filter half lives under the shared store key.
    expect(stored.filters).toBeUndefined();
    const storeRecord = JSON.parse(window.localStorage.getItem(layerDocKeyOf(m1.map))!);
    expect(Object.keys(storeRecord.intent?.layers[m1.layerId].filter).sort()).toEqual([
      "dynamic:layer_a",
      "dynamic:layer_b",
    ]);

    const m2 = makeManager();
    m2.applySavedConfig(m2.loadSavedConfig()!);
    expect(fsGet(m2, "layer_a")).toEqual(atom);
    expect(fsGet(m2, "layer_b")).toEqual({
      ...atom,
      field: "weight",
    });
  });

  it("omits the filters field when no source is filtered", () => {
    const m = makeManager();
    m.saveConfig();
    const stored = JSON.parse(window.localStorage.getItem(KEY)!);
    expect(stored.filters).toBeUndefined();
  });
});
