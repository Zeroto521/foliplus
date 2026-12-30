// test/js/core/layer/model/layerDoc/order — saved order documents load through the repair funnel.
import { beforeEach, describe, expect, it } from "vitest";
import {
  type OrderDoc,
  PLACEMENT_SOURCE,
  assignmentOf,
  flushLayerDoc,
  folderKeyByName,
  layerDocDomainOf,
  layerDocKeyOf,
  loadOrderDoc,
  saveOrderDoc,
} from "#core/layer/index.js";
import { saveRecord } from "#platform/storage.js";

/** A domain payload that is already parsed JSON, for the cross-domain write in
 *  the drop test (the real ui codec belongs to LayerControl). */
const OPAQUE_CODEC = {
  parse: (value: unknown): unknown => value,
  serialize: (value: unknown): unknown => value,
};

/** One logical writer identity for the cross-domain write below. */
const WRITER: object = {};

// A fresh map identity per test: the persistence kernel reads a record once
// per mount, so a test that seeds storage must look like a new page.
const newMap = () => ({ getContainer: () => ({ id: "persist-probe" }) });
let map = newMap();
const savedNode = (assignment?: string) => ({
  nodes: {
    "layer:a": {
      kind: "layer",
      parent: null,
      rank: "a0",
      ...(assignment === undefined ? {} : { assignment }),
    },
  },
});

describe("loadOrderDoc", () => {
  beforeEach(() => {
    window.localStorage.clear();
    map = newMap();
  });

  it("repairs an illegal saved assignment instead of discarding the layout", () => {
    saveRecord(
      layerDocKeyOf(map),
      { version: 2, order: savedNode("userCustom") },
      "LayerControl",
    );
    const doc = loadOrderDoc(map);
    expect(doc).not.toBeNull();
    expect(doc!.nodes["layer:a"].rank).toBe("a0");
    expect(doc!.nodes["layer:a"].assignment).toBeUndefined();
    expect(assignmentOf(doc!.nodes["layer:a"])).toBe(PLACEMENT_SOURCE.INTENT);
  });

  it("repairs a removed author assignment to intent, never dual-reads it", () => {
    saveRecord(
      layerDocKeyOf(map),
      { version: 2, order: savedNode("author") },
      "LayerControl",
    );
    const doc = loadOrderDoc(map);
    expect(doc).not.toBeNull();
    expect(doc!.nodes["layer:a"].rank).toBe("a0");
    // Deterministic repair: the removed word is dropped and reads as the
    // legacy intent default, exactly like any other unrecognized value.
    expect(doc!.nodes["layer:a"].assignment).toBeUndefined();
    expect(assignmentOf(doc!.nodes["layer:a"])).toBe(PLACEMENT_SOURCE.INTENT);
    // Not a dual read: the removed word is no longer a vocabulary member.
    expect(Object.values(PLACEMENT_SOURCE)).not.toContain("author");
  });

  it("keeps a legal saved assignment intact", () => {
    saveRecord(
      layerDocKeyOf(map),
      { version: 2, order: savedNode("declared") },
      "LayerControl",
    );
    const doc = loadOrderDoc(map);
    expect(doc!.nodes["layer:a"].assignment).toBe("declared");
  });

  it("still drops a structurally invalid document", () => {
    saveRecord(
      layerDocKeyOf(map),
      {
        version: 2,
        order: { nodes: { "layer:a": { kind: "folder", parent: null, rank: "a0" } } },
      },
      "LayerControl",
    );
    expect(loadOrderDoc(map)).toBeNull();
  });

  it("drops an unreadable order slice from the next written envelope", () => {
    // The order codec refused the stored slice: the domain is missing from now
    // on, so a later write of another domain must not resurrect the bad raw
    // value (the drop is the documented policy, not a silent merge).
    saveRecord(
      layerDocKeyOf(map),
      { version: 2, order: { nodes: "nope" }, ui: { isPanelOpen: true } },
      "LayerControl",
    );
    expect(loadOrderDoc(map)).toBeNull();
    layerDocDomainOf(map, "ui", OPAQUE_CODEC, WRITER).submitSync(() => ({
      isPanelOpen: false,
    }));
    flushLayerDoc(map);
    const stored = JSON.parse(
      window.localStorage.getItem(layerDocKeyOf(map)) ?? "null",
    ) as Record<string, unknown>;
    expect(stored.order).toBeUndefined();
    expect(stored.ui).toEqual({ isPanelOpen: false });
  });

  it("round-trips a renamed folder and its suffixed sibling", () => {
    const doc: OrderDoc = {
      nodes: {
        "folder:overlay:alpha": {
          kind: "folder",
          parent: null,
          rank: "a0",
          name: "Gamma",
          role: "overlay",
        },
        "folder:overlay:alpha#2": {
          kind: "folder",
          parent: null,
          rank: "a1",
          name: "Alpha",
          role: "overlay",
        },
        "layer:x": {
          kind: "layer",
          parent: "folder:overlay:alpha#2",
          rank: "a2",
        },
      },
    };
    expect(saveOrderDoc(map, doc)).toBe(true);
    const loaded = loadOrderDoc(map);
    expect(loaded).toEqual(doc);
    // The key survives the round trip as the identity, and the name lookup
    // still finds each branch (the #N suffix is an ordinary key character).
    expect(folderKeyByName(loaded!, "overlay", "Gamma")).toBe("folder:overlay:alpha");
    expect(folderKeyByName(loaded!, "overlay", "Alpha")).toBe("folder:overlay:alpha#2");
  });
});
