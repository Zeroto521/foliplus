// test/js/core/layer/model/layerDoc/index — the one record: typed domain owners and raw passthrough.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  flushLayerDoc,
  layerDocDomainDispose,
  layerDocDomainOf,
  layerDocKeyOf,
} from "#core/layer/index.js";
import * as Storage from "#platform/storage.js";

let map = { getContainer: () => ({ id: "layerdoc-probe" }) };

const stored = (): unknown =>
  JSON.parse(window.localStorage.getItem(layerDocKeyOf(map)) ?? "null");

/** A codec whose payload is already parsed JSON, for the facade's identity
 *  contract tests (the real domain codecs live with their owners). */
const opaqueCodec = () => ({
  parse: (value: unknown): unknown => value,
  serialize: (value: unknown): unknown => value,
});

describe("layerDoc", () => {
  beforeEach(() => {
    map = { getContainer: () => ({ id: "layerdoc-probe" }) };
    window.localStorage.clear();
    vi.useRealTimers();
  });

  afterEach(() => {
    window.localStorage.clear();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("writes one record with a shape marker and three domain slots", () => {
    for (const domain of ["order", "intent", "ui"] as const) {
      layerDocDomainOf(map, domain, opaqueCodec()).submitSync(() => domain);
    }
    expect(stored()).toEqual({
      version: 2,
      order: "order",
      intent: "intent",
      ui: "ui",
    });
  });

  it("discards a record whose version is not the current shape marker", () => {
    // One shape gate: missing or unknown versions never reach a domain parser.
    // Each case needs a fresh map: the kernel reads the record once and is the
    // authority afterwards, exactly like the control's one mount.
    let probe = 0;
    const readSeeded = (record: unknown): unknown => {
      probe += 1;
      const seeded = { getContainer: () => ({ id: `layerdoc-version-${probe}` }) };
      window.localStorage.setItem(layerDocKeyOf(seeded), JSON.stringify(record));
      return layerDocDomainOf(seeded, "order", opaqueCodec()).read();
    };
    for (const version of [undefined, 0, 1, 99, "2"]) {
      expect(
        readSeeded({ version, order: { nodes: { a: 1 } } }),
        String(version),
      ).toBeUndefined();
    }
    expect(readSeeded({ version: 2, order: { nodes: { a: 1 } } })).toEqual({
      nodes: { a: 1 },
    });
    // A probe row stamped by an older generation is not a record.
    expect(
      readSeeded({ version: 2, order: { nodes: {} }, ui: { version: 2 } }),
    ).toEqual({ nodes: {} });
  });

  it("reads undefined for an absent or non-object root, and leaves domains raw", () => {
    const codec = opaqueCodec();
    expect(layerDocDomainOf(map, "ui", codec).read()).toBeUndefined();
    const corrupt = { getContainer: () => ({ id: "layerdoc-corrupt" }) };
    window.localStorage.setItem(layerDocKeyOf(corrupt), "not-json");
    expect(layerDocDomainOf(corrupt, "ui", opaqueCodec()).read()).toBeUndefined();
    // A domain shape is its owner's to reject: the record layer keeps it raw.
    layerDocDomainOf(map, "ui", codec).submitSync(() => ({
      panelOpen: "yes",
    }));
    expect(layerDocDomainOf(map, "ui", codec).read()).toEqual({ panelOpen: "yes" });
  });

  it("merges patches and copies untouched domains through", () => {
    layerDocDomainOf(map, "order", opaqueCodec()).submitSync(() => "order");
    layerDocDomainOf(map, "ui", opaqueCodec()).submitSync(() => "ui");
    expect(stored()).toEqual({ version: 2, order: "order", ui: "ui" });
  });

  it("coalesces queued patches into one debounced write at flush", () => {
    vi.useFakeTimers();
    const save = vi.spyOn(Storage, "saveRecord");
    const ui = layerDocDomainOf(map, "ui", opaqueCodec());
    ui.submitReplace(() => "first");
    ui.submitReplace(() => "second");
    expect(save).not.toHaveBeenCalled();
    vi.advanceTimersByTime(200);
    expect(save).toHaveBeenCalledTimes(1);
    expect(stored()).toEqual({ version: 2, ui: "second" });
  });

  it("flushLayerDoc writes immediately and is idempotent", () => {
    layerDocDomainOf(map, "order", opaqueCodec()).submit(() => "order");
    flushLayerDoc(map);
    expect(stored()).toEqual({ version: 2, order: "order" });
    flushLayerDoc(map);
    expect(stored()).toEqual({ version: 2, order: "order" });
  });

  it("mints one owner handle per domain and codec identity", () => {
    const codec = opaqueCodec();
    const first = layerDocDomainOf(map, "ui", codec);
    expect(layerDocDomainOf(map, "ui", codec)).toBe(first);
    expect(() => layerDocDomainOf(map, "ui", opaqueCodec())).toThrow(
      /^\[LayerDoc\] layer_doc domain "ui" is already registered by another codec/,
    );
  });

  it("names itself LayerDoc in storage diagnostics, never a control name", () => {
    // `RecordSpec.name` is only the log prefix (never the key or payload). The
    // core record's identity is the document, not the control that mounts it.
    vi.useFakeTimers();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const proto = Object.getPrototypeOf(window.localStorage);
    const setItem = vi.spyOn(proto, "setItem").mockImplementation(() => {
      throw new Error("quota");
    });
    try {
      layerDocDomainOf(map, "order", opaqueCodec()).submitSync(() => "order");
      expect(warn).toHaveBeenCalledWith(
        expect.stringMatching(/^\[LayerDoc\] failed to save data/),
        expect.any(Error),
      );
      expect(warn).not.toHaveBeenCalledWith(
        expect.stringMatching(/\[LayerControl\]/),
        expect.anything(),
      );
    } finally {
      setItem.mockRestore();
      vi.clearAllTimers();
    }
  });

  it("releases a domain so a later owner can register its own codec", () => {
    const first = opaqueCodec();
    layerDocDomainOf(map, "ui", first);
    layerDocDomainDispose(map, "ui", first);
    layerDocDomainOf(map, "ui", opaqueCodec()).submitSync(() => ({
      panelOpen: true,
    }));
    expect(stored()).toEqual({ version: 2, ui: { panelOpen: true } });
  });

  it("keeps an unregistered domain raw while a typed owner writes", () => {
    layerDocDomainOf(map, "ui", opaqueCodec()).submitSync(() => "ui");
    layerDocDomainOf(map, "order", opaqueCodec()).submitSync(() => "order");
    expect(stored()).toEqual({ version: 2, ui: "ui", order: "order" });
  });
});
