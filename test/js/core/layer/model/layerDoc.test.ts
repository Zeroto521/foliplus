// test/js/core/layer/model/layerDoc — the one record: domain merge, patch write, legacy cleanup.
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  flushLayerDoc,
  layerDocKeyOf,
  queueLayerDoc,
  readLayerDoc,
  saveLayerDoc,
} from "#core/layer/index.js";
import * as Storage from "#platform/storage.js";
import { scopedStorageKey } from "#platform/storage.js";

let map = { getContainer: () => ({ id: "layerdoc-probe" }) };

const stored = (): unknown =>
  JSON.parse(window.localStorage.getItem(layerDocKeyOf(map)) ?? "null");

const legacyKey = (suffix: string): string => scopedStorageKey(map, suffix);

const UI_RECORD = {
  foldedRoles: { overlay: true },
  foldedFolders: {},
  panelOpen: false,
};

describe("layerDoc", () => {
  beforeEach(() => {
    map = { getContainer: () => ({ id: "layerdoc-probe" }) };
    window.localStorage.clear();
    vi.useRealTimers();
  });

  afterEach(() => {
    window.localStorage.clear();
    vi.useRealTimers();
  });

  it("writes one record with a shape marker and three domain slots", () => {
    expect(
      saveLayerDoc(map, {
        order: { nodes: {} },
        intent: { renamedNames: {}, layers: {} },
        ui: UI_RECORD,
      }),
    ).toBe(true);
    expect(stored()).toEqual({
      version: 2,
      order: { nodes: {} },
      intent: { renamedNames: {}, layers: {} },
      ui: UI_RECORD,
    });
  });

  it("discards a record whose version is not the current shape marker", () => {
    // One shape gate: missing or unknown versions never reach a domain parser.
    for (const version of [undefined, 0, 1, 99, "2"]) {
      window.localStorage.setItem(
        layerDocKeyOf(map),
        JSON.stringify({ version, order: { nodes: { a: 1 } } }),
      );
      expect(readLayerDoc(map), String(version)).toBeNull();
    }
    window.localStorage.setItem(
      layerDocKeyOf(map),
      JSON.stringify({ version: 2, order: { nodes: { a: 1 } } }),
    );
    expect(readLayerDoc(map)?.order).toEqual({ nodes: { a: 1 } });
    // A probe row stamped by an older generation is not a record.
    window.localStorage.setItem(
      layerDocKeyOf(map),
      JSON.stringify({ version: 2, order: { nodes: {} }, ui: { version: 2 } }),
    );
    expect(readLayerDoc(map)?.ui).toEqual({ version: 2 });
  });

  it("reads null for an absent or non-object root, and leaves domains raw", () => {
    expect(readLayerDoc(map)).toBeNull();
    window.localStorage.setItem(layerDocKeyOf(map), "not-json");
    expect(readLayerDoc(map)).toBeNull();
    // A domain shape is its owner's to reject: the record layer keeps it raw.
    saveLayerDoc(map, { ui: { panelOpen: "yes" } });
    expect(readLayerDoc(map)?.ui).toEqual({ panelOpen: "yes" });
  });

  it("merges a patch and copies untouched domains through", () => {
    saveLayerDoc(map, { order: { nodes: { a: 1 } }, intent: { layers: {} } });
    saveLayerDoc(map, { ui: UI_RECORD });
    expect(stored()).toEqual({
      version: 2,
      order: { nodes: { a: 1 } },
      intent: { layers: {} },
      ui: UI_RECORD,
    });
  });

  it("removes the legacy keys after the first successful write", () => {
    window.localStorage.setItem(
      legacyKey("layer_order"),
      JSON.stringify({ nodes: {} }),
    );
    window.localStorage.setItem(legacyKey("layer_state"), "{}");
    window.localStorage.setItem(legacyKey("control_state"), "{}");
    window.localStorage.setItem(legacyKey("filter_store"), "{}");
    window.localStorage.setItem(legacyKey("layer_layout"), "{}");
    window.localStorage.setItem(legacyKey("fold_state"), "{}");
    // The pre-map-scope Measure record has no map id.
    window.localStorage.setItem("foliplus_measurement", "{}");
    // A key still in use must survive the cleanup: the loop only knows the
    // retired suffixes, never the current per-control records.
    window.localStorage.setItem(legacyKey("heatmap"), "keep");
    saveLayerDoc(map, { intent: { layers: {} } });
    expect(window.localStorage.getItem(legacyKey("layer_order"))).toBeNull();
    expect(window.localStorage.getItem(legacyKey("layer_state"))).toBeNull();
    expect(window.localStorage.getItem(legacyKey("control_state"))).toBeNull();
    expect(window.localStorage.getItem(legacyKey("filter_store"))).toBeNull();
    expect(window.localStorage.getItem(legacyKey("layer_layout"))).toBeNull();
    expect(window.localStorage.getItem(legacyKey("fold_state"))).toBeNull();
    expect(window.localStorage.getItem("foliplus_measurement")).toBeNull();
    expect(window.localStorage.getItem(legacyKey("heatmap"))).toEqual("keep");
  });

  it("retires the legacy keys once, not on every later write", () => {
    // The cleanup is a one-shot migration. A sibling tab that still writes an
    // old key must not lose it to a save the current tab made later.
    saveLayerDoc(map, { intent: { layers: {} } });
    window.localStorage.setItem(legacyKey("layer_state"), "{}");
    saveLayerDoc(map, { intent: { layers: {} } });
    expect(window.localStorage.getItem(legacyKey("layer_state"))).toEqual("{}");
  });

  it("no domain file spells a pre-aggregation key as a literal", () => {
    // layerDoc.ts owns the legacy suffixes (it deletes them). A domain owner
    // that spells one would be a second reader/cleanup path.
    const domainFiles = [
      "foliplus/js/core/layer/model/persist.ts",
      "foliplus/js/control/LayerControl/persistence/index.ts",
      "foliplus/js/control/LayerControl/controlState.ts",
    ];
    const legacyLiteral =
      /["'`](layer_order|layer_state|control_state|layer_layout|fold_state|filter_store)["'`]/;
    for (const rel of domainFiles) {
      const text = readFileSync(`${process.cwd()}/${rel}`, "utf8");
      expect(text, rel).not.toMatch(legacyLiteral);
    }
  });

  it("never reads a legacy key as the record", () => {
    window.localStorage.setItem(
      legacyKey("layer_order"),
      JSON.stringify({ nodes: { "layer:a": { kind: "layer" } } }),
    );
    expect(readLayerDoc(map)).toBeNull();
  });

  it("coalesces queued patches into one debounced write at flush", () => {
    vi.useFakeTimers();
    const save = vi.spyOn(Storage, "saveRecord");
    const first = { foldedRoles: {}, foldedFolders: {}, panelOpen: true };
    const second = { ...first, panelOpen: false };
    queueLayerDoc(map, { ui: () => first });
    queueLayerDoc(map, { ui: () => second });
    expect(save).not.toHaveBeenCalled();
    vi.advanceTimersByTime(200);
    expect(save).toHaveBeenCalledTimes(1);
    expect(stored()).toEqual({ version: 2, ui: second });
  });

  it("flushLayerDoc writes immediately and is idempotent", () => {
    queueLayerDoc(map, { order: { nodes: { a: 1 } } });
    flushLayerDoc(map);
    expect(stored()).toEqual({ version: 2, order: { nodes: { a: 1 } } });
    flushLayerDoc(map);
    expect(stored()).toEqual({ version: 2, order: { nodes: { a: 1 } } });
  });
});
