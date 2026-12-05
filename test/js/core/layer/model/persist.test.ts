// test/js/core/layer/model/persist — saved order documents load through the repair funnel.
import { beforeEach, describe, expect, it } from "vitest";
import { assignmentOf, loadOrderDoc, orderKeyOf } from "#core/layer/index.js";
import { saveRecord } from "#platform/storage.js";

const map = { getContainer: () => ({ id: "persist-probe" }) };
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
  beforeEach(() => window.localStorage.clear());

  it("repairs an illegal saved assignment instead of discarding the layout", () => {
    saveRecord(
      orderKeyOf(map),
      { version: 1, order: savedNode("userCustom") },
      "LayerControl",
    );
    const doc = loadOrderDoc(map);
    expect(doc).not.toBeNull();
    expect(doc!.nodes["layer:a"].rank).toBe("a0");
    expect(doc!.nodes["layer:a"].assignment).toBeUndefined();
    expect(assignmentOf(doc!.nodes["layer:a"])).toBe("intent");
  });

  it("keeps a legal saved assignment intact", () => {
    saveRecord(
      orderKeyOf(map),
      { version: 1, order: savedNode("declared") },
      "LayerControl",
    );
    const doc = loadOrderDoc(map);
    expect(doc!.nodes["layer:a"].assignment).toBe("declared");
  });

  it("still drops a structurally invalid document", () => {
    saveRecord(
      orderKeyOf(map),
      {
        version: 1,
        order: { nodes: { "layer:a": { kind: "folder", parent: null, rank: "a0" } } },
      },
      "LayerControl",
    );
    expect(loadOrderDoc(map)).toBeNull();
  });
});
