// test/js/core/layer/model/layerDoc — the one record: domain merge and patch write.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  flushLayerDoc,
  layerDocKeyOf,
  queueLayerDoc,
  readLayerDoc,
  saveLayerDoc,
} from "#core/layer/index.js";
import * as Storage from "#platform/storage.js";

let map = { getContainer: () => ({ id: "layerdoc-probe" }) };

const stored = (): unknown =>
  JSON.parse(window.localStorage.getItem(layerDocKeyOf(map)) ?? "null");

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
    // Each case needs a fresh map: the kernel reads the record once and is the
    // authority afterwards, exactly like the control's one mount.
    let probe = 0;
    const readSeeded = (record: unknown) => {
      probe += 1;
      const seeded = { getContainer: () => ({ id: `layerdoc-version-${probe}` }) };
      window.localStorage.setItem(layerDocKeyOf(seeded), JSON.stringify(record));
      return readLayerDoc(seeded);
    };
    for (const version of [undefined, 0, 1, 99, "2"]) {
      expect(
        readSeeded({ version, order: { nodes: { a: 1 } } }),
        String(version),
      ).toBeNull();
    }
    expect(readSeeded({ version: 2, order: { nodes: { a: 1 } } })?.order).toEqual({
      nodes: { a: 1 },
    });
    // A probe row stamped by an older generation is not a record.
    expect(
      readSeeded({ version: 2, order: { nodes: {} }, ui: { version: 2 } })?.ui,
    ).toEqual({ version: 2 });
  });

  it("reads null for an absent or non-object root, and leaves domains raw", () => {
    expect(readLayerDoc(map)).toBeNull();
    const corrupt = { getContainer: () => ({ id: "layerdoc-corrupt" }) };
    window.localStorage.setItem(layerDocKeyOf(corrupt), "not-json");
    expect(readLayerDoc(corrupt)).toBeNull();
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
