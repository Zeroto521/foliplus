// test/js/core/layer/query/debug — the read-only debug surface bound to its sources.
import { describe, expect, it } from "vitest";
import {
  COMMAND_TYPES,
  type LayerApplyRecord,
  type OrderDoc,
  createLayerDebug,
} from "#core/layer/index.js";

const emptyDoc = (): OrderDoc => ({ nodes: {} });

describe("layer debug surface", () => {
  it("exposes exactly the three documented keys", () => {
    const debug = createLayerDebug({
      doc: emptyDoc,
      lastApply: () => null,
      viewVersion: () => 0,
    });
    expect(Object.keys(debug)).toEqual(["doc", "lastApply", "viewVersion"]);
    expect(Object.isFrozen(debug)).toBe(true);
  });

  it("forwards every key to its source instead of copying a snapshot", () => {
    const doc = emptyDoc();
    const record: LayerApplyRecord = {
      command: COMMAND_TYPES.MOVE,
      effects: ["assign"],
      revision: 7,
      ms: 2,
    };
    let version = 7;
    const debug = createLayerDebug({
      doc: () => doc,
      lastApply: () => record,
      viewVersion: () => version,
    });
    // Identity, not deep equality: the surface never materialises a second doc.
    expect(debug.doc()).toBe(doc);
    expect(debug.lastApply()).toBe(record);
    expect(debug.viewVersion()).toBe(7);
    version = 8;
    expect(debug.viewVersion()).toBe(8);
  });

  it("reports null before any apply and refuses writes", () => {
    const debug = createLayerDebug({
      doc: emptyDoc,
      lastApply: () => null,
      viewVersion: () => 0,
    });
    expect(debug.lastApply()).toBeNull();
    expect(() => {
      (debug as unknown as { doc: () => OrderDoc }).doc = emptyDoc;
    }).toThrow(TypeError);
  });
});
