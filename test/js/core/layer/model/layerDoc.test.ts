// test/js/core/layer/model/layerDoc — the one record: domain merge and patch write.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  flushLayerDoc,
  layerDocDomainOf,
  layerDocKeyOf,
  queueLayerDoc,
  readLayerDoc,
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

/** A codec whose payload is already parsed JSON, for the facade's identity
 *  contract tests (the real domain codecs live with their owners). */
const opaqueCodec = () => ({
  parse: (value: unknown): unknown => value,
  serialize: (value: unknown): unknown => value,
});

/** Raw domain write: queue the patch and drive it to disk immediately. */
const write = (patch: Parameters<typeof queueLayerDoc>[1]): void => {
  queueLayerDoc(map, patch);
  flushLayerDoc(map);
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
    write({
      order: { nodes: {} },
      intent: { renamedNames: {}, layers: {} },
      ui: UI_RECORD,
    });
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
    write({ ui: { panelOpen: "yes" } });
    expect(readLayerDoc(map)?.ui).toEqual({ panelOpen: "yes" });
  });

  it("merges a patch and copies untouched domains through", () => {
    write({ order: { nodes: { a: 1 } }, intent: { layers: {} } });
    write({ ui: UI_RECORD });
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

  it("mints one owner handle per domain and codec identity", () => {
    const codec = opaqueCodec();
    const first = layerDocDomainOf(map, "ui", codec);
    expect(layerDocDomainOf(map, "ui", codec)).toBe(first);
    expect(() => layerDocDomainOf(map, "ui", opaqueCodec())).toThrow(/another codec/);
  });

  it("refuses a raw write once a domain has a typed owner", () => {
    layerDocDomainOf(map, "intent", opaqueCodec());
    expect(() => queueLayerDoc(map, { intent: {} })).toThrow(/another codec/);
  });

  it("keeps an unregistered domain raw while a typed owner writes", () => {
    write({ ui: UI_RECORD });
    layerDocDomainOf(map, "order", opaqueCodec()).submitSync(() => ({ nodes: {} }));
    expect(readLayerDoc(map)?.ui).toEqual(UI_RECORD);
    expect(stored()).toEqual({
      version: 2,
      ui: UI_RECORD,
      order: { nodes: {} },
    });
  });
});
