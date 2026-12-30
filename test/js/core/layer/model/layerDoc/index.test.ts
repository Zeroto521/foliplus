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

/** One logical writer identity: the registry caches one handle per writer. */
const WRITER: object = {};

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
      layerDocDomainOf(map, domain, opaqueCodec(), WRITER).submitSync(() => domain);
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
      return layerDocDomainOf(seeded, "order", opaqueCodec(), WRITER).read();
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
    expect(layerDocDomainOf(map, "ui", codec, WRITER).read()).toBeUndefined();
    const corrupt = { getContainer: () => ({ id: "layerdoc-corrupt" }) };
    window.localStorage.setItem(layerDocKeyOf(corrupt), "not-json");
    expect(
      layerDocDomainOf(corrupt, "ui", opaqueCodec(), WRITER).read(),
    ).toBeUndefined();
    // A domain shape is its owner's to reject: the record layer keeps it raw.
    layerDocDomainOf(map, "ui", codec, WRITER).submitSync(() => ({
      isPanelOpen: "yes",
    }));
    expect(layerDocDomainOf(map, "ui", codec, WRITER).read()).toEqual({
      isPanelOpen: "yes",
    });
  });

  it("merges patches and copies untouched domains through", () => {
    layerDocDomainOf(map, "order", opaqueCodec(), WRITER).submitSync(() => "order");
    layerDocDomainOf(map, "ui", opaqueCodec(), WRITER).submitSync(() => "ui");
    expect(stored()).toEqual({ version: 2, order: "order", ui: "ui" });
  });

  it("coalesces queued patches into one debounced write at flush", () => {
    vi.useFakeTimers();
    const save = vi.spyOn(Storage, "saveRecord");
    const ui = layerDocDomainOf(map, "ui", opaqueCodec(), WRITER);
    ui.submitReplace(() => "first");
    ui.submitReplace(() => "second");
    expect(save).not.toHaveBeenCalled();
    vi.advanceTimersByTime(200);
    expect(save).toHaveBeenCalledTimes(1);
    expect(stored()).toEqual({ version: 2, ui: "second" });
  });

  it("flushLayerDoc writes immediately and is idempotent", () => {
    layerDocDomainOf(map, "order", opaqueCodec(), WRITER).submit(() => "order");
    flushLayerDoc(map);
    expect(stored()).toEqual({ version: 2, order: "order" });
    flushLayerDoc(map);
    expect(stored()).toEqual({ version: 2, order: "order" });
  });

  it("mints one owner handle per writer and domain codec identity", () => {
    const codec = opaqueCodec();
    const first = layerDocDomainOf(map, "ui", codec, WRITER);
    expect(layerDocDomainOf(map, "ui", codec, WRITER)).toBe(first);
    // Another logical writer gets its own owner capability for the same slice.
    expect(layerDocDomainOf(map, "ui", codec, {})).not.toBe(first);
    expect(() => layerDocDomainOf(map, "ui", opaqueCodec(), WRITER)).toThrow(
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
      layerDocDomainOf(map, "order", opaqueCodec(), WRITER).submitSync(() => "order");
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
    layerDocDomainOf(map, "ui", first, WRITER);
    layerDocDomainDispose(map, "ui", first, WRITER);
    layerDocDomainOf(map, "ui", opaqueCodec(), WRITER).submitSync(() => ({
      isPanelOpen: true,
    }));
    expect(stored()).toEqual({ version: 2, ui: { isPanelOpen: true } });
  });

  it("keeps an unregistered domain raw while a typed owner writes", () => {
    layerDocDomainOf(map, "ui", opaqueCodec(), WRITER).submitSync(() => "ui");
    layerDocDomainOf(map, "order", opaqueCodec(), WRITER).submitSync(() => "order");
    expect(stored()).toEqual({ version: 2, ui: "ui", order: "order" });
  });

  it("releases only the calling writer's handle and owned paths", () => {
    const codec = opaqueCodec();
    const firstTag = {};
    const secondTag = {};
    const first = layerDocDomainOf(map, "intent", codec, firstTag);
    const second = layerDocDomainOf(map, "intent", codec, secondTag);
    first.patch([["first"]], () => ({ first: 1 }));
    second.patch([["second"]], () => ({ second: 2 }));
    flushLayerDoc(map);
    expect(stored()).toEqual({ version: 2, intent: { first: 1, second: 2 } });

    layerDocDomainDispose(map, "intent", codec, firstTag);
    // The released handle is inert: it writes nothing and releases nothing the
    // other writer owns.
    first.patch([["late"]], () => ({ first: 1, second: 2, late: 3 }));
    flushLayerDoc(map);
    expect(stored()).toEqual({ version: 2, intent: { first: 1, second: 2 } });

    // The surviving writer keeps its path and can now reclaim the released one.
    second.patch([["second"], ["first"]], () => ({ first: 4, second: 5 }));
    flushLayerDoc(map);
    expect(stored()).toEqual({ version: 2, intent: { first: 4, second: 5 } });
  });

  it("keeps the domain message when another writer brings a conflicting codec", () => {
    const first = opaqueCodec();
    layerDocDomainOf(map, "ui", first, WRITER);
    // The kernel refuses a second parser for the loaded slice; this module
    // translates that refusal into its own domain-specific message.
    expect(() => layerDocDomainOf(map, "ui", opaqueCodec(), {})).toThrow(
      /^\[LayerDoc\] layer_doc domain "ui" is already registered by another codec/,
    );
  });

  it("ignores a release for an unknown map or a codec the domain never bound", () => {
    const codec = opaqueCodec();
    const handle = layerDocDomainOf(map, "ui", codec, WRITER);
    layerDocDomainDispose(
      { getContainer: () => ({ id: "never" }) },
      "ui",
      codec,
      WRITER,
    );
    layerDocDomainDispose(map, "ui", opaqueCodec(), WRITER);
    // Neither call released the real entry: the cached handle is still there.
    expect(layerDocDomainOf(map, "ui", codec, WRITER)).toBe(handle);
  });

  it("ignores a repeated release", () => {
    const codec = opaqueCodec();
    const first = layerDocDomainOf(map, "ui", codec, WRITER);
    layerDocDomainDispose(map, "ui", codec, WRITER);
    // The writer entry is gone; a second release must be a no-op, not a
    // teardown throw. A fresh registration proves the entry was recreated.
    layerDocDomainDispose(map, "ui", codec, WRITER);
    expect(layerDocDomainOf(map, "ui", codec, WRITER)).not.toBe(first);
  });

  // record.ts:131 (`throw error`) is the only uncovered line left: the kernel
  // can only refuse a domain it never accepted, and a codec that reaches this
  // catch with the same identity as the registration was already accepted by
  // it, so the branch is a defensive fallback rather than a reachable path.
});
