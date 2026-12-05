// test/js/core/layer/model/layerDoc — the one record: domain merge, patch write, legacy cleanup.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearLayerDocDomain,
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
  version: 2,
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
      version: 1,
      order: { nodes: {} },
      intent: { renamedNames: {}, layers: {} },
      ui: UI_RECORD,
    });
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
      version: 1,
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
    saveLayerDoc(map, { intent: { layers: {} } });
    expect(window.localStorage.getItem(legacyKey("layer_order"))).toBeNull();
    expect(window.localStorage.getItem(legacyKey("layer_state"))).toBeNull();
    expect(window.localStorage.getItem(legacyKey("control_state"))).toBeNull();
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
    expect(stored()).toEqual({ version: 1, ui: second });
  });

  it("flushLayerDoc writes immediately and is idempotent", () => {
    queueLayerDoc(map, { order: { nodes: { a: 1 } } });
    flushLayerDoc(map);
    expect(stored()).toEqual({ version: 1, order: { nodes: { a: 1 } } });
    flushLayerDoc(map);
    expect(stored()).toEqual({ version: 1, order: { nodes: { a: 1 } } });
  });

  it("clearLayerDocDomain drops only the requested domain", () => {
    saveLayerDoc(map, { order: { nodes: {} }, ui: UI_RECORD });
    expect(clearLayerDocDomain(map, "order")).toBe(true);
    expect(stored()).toEqual({ version: 1, ui: UI_RECORD });
  });

  it("clearLayerDocDomain removes the record when the last domain goes", () => {
    saveLayerDoc(map, { order: { nodes: {} } });
    expect(clearLayerDocDomain(map, "order")).toBe(true);
    expect(window.localStorage.getItem(layerDocKeyOf(map))).toBeNull();
    expect(clearLayerDocDomain(map, "order")).toBe(false);
  });
});
