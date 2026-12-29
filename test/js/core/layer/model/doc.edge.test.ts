// test/js/core/layer/model/doc.edge.test.ts — drive the document model's
// defensive branches so the order-system rework keeps whole patch coverage.
import { asInvalidInput } from "#test/core/fixture.js";
import { describe, expect, it } from "vitest";
import {
  type LayerRole,
  ORDER_KIND,
  type OrderDoc,
  folderBareOf,
  isOrderDoc,
  orderDepth,
  resolveView,
  sanitizeOrderDoc,
} from "#core/layer/index.js";

const doc = (nodes: OrderDoc["nodes"]): OrderDoc => ({ nodes });

describe("doc edges", () => {
  it("folderBareOf returns a malformed folder key unchanged", () => {
    expect(folderBareOf("folder:overlay")).toBe("folder:overlay");
  });

  it("isOrderDoc rejects a node with a non-string parent", () => {
    const d = doc({
      "layer:a": {
        kind: ORDER_KIND.LAYER,
        parent: asInvalidInput<string | null>(5),
        rank: "a0",
      },
    });
    expect(isOrderDoc(d)).toBe(false);
  });

  it("isOrderDoc rejects an empty rank", () => {
    const d = doc({
      "layer:a": { kind: ORDER_KIND.LAYER, parent: null, rank: "" },
    });
    expect(isOrderDoc(d)).toBe(false);
  });

  it("isOrderDoc rejects a non-string name", () => {
    const d = doc({
      "folder:overlay:f": {
        kind: ORDER_KIND.FOLDER,
        parent: null,
        rank: "a0",
        name: asInvalidInput<string>(5),
        role: "overlay",
      },
    });
    expect(isOrderDoc(d)).toBe(false);
  });

  it("isOrderDoc rejects a non-true hidden marker", () => {
    const d = doc({
      "layer:a": {
        kind: ORDER_KIND.LAYER,
        parent: null,
        rank: "a0",
        tombstone: asInvalidInput<true>(false),
      },
    });
    expect(isOrderDoc(d)).toBe(false);
  });

  it("isOrderDoc rejects a tombstone on a folder or a group node", () => {
    // The tombstone is a layer's delete marker: containers are removed, never
    // tombstoned (suppress/restore ignore branch kinds).
    const folder = doc({
      "folder:overlay:f": {
        kind: ORDER_KIND.FOLDER,
        parent: null,
        rank: "a0",
        name: "F",
        role: "overlay",
        tombstone: true,
      },
    });
    expect(isOrderDoc(folder)).toBe(false);
    const group = doc({
      "group:overlay:g": {
        kind: ORDER_KIND.GROUP,
        parent: null,
        rank: "a0",
        tombstone: true,
      },
    });
    expect(isOrderDoc(group)).toBe(false);
    // A layer may carry it.
    const layer = doc({
      "layer:a": { kind: ORDER_KIND.LAYER, parent: null, rank: "a0", tombstone: true },
    });
    expect(isOrderDoc(layer)).toBe(true);
  });

  it("isOrderDoc rejects a folder with an invalid role", () => {
    const d = doc({
      "folder:overlay:f": {
        kind: ORDER_KIND.FOLDER,
        parent: null,
        rank: "a0",
        name: "F",
        role: asInvalidInput<LayerRole>("bogus"),
      },
    });
    expect(isOrderDoc(d)).toBe(false);
  });

  it("orderDepth returns 0 for an unknown key", () => {
    const d = doc({
      "layer:a": { kind: ORDER_KIND.LAYER, parent: null, rank: "a0" },
    });
    expect(orderDepth(d, "layer:nope")).toBe(0);
  });

  it("isOrderDoc rejects a non-object", () => {
    expect(isOrderDoc("x")).toBe(false);
  });

  it("isOrderDoc rejects an empty node key", () => {
    const d = doc({ "": { kind: ORDER_KIND.LAYER, parent: null, rank: "a0" } });
    expect(isOrderDoc(d)).toBe(false);
  });

  it("sanitizeOrderDoc returns null for a structurally invalid doc", () => {
    expect(sanitizeOrderDoc({ nodes: { "layer:a": { kind: "bogus" } } })).toBeNull();
  });

  it("sanitizeOrderDoc strips an unknown node key so it is never written back", () => {
    // A saved record may carry a key no current reader owns (a future shape, a
    // corrupt write). The sanitizer must not hand it back, or the next persist
    // would write the foreign key.
    const d = doc({
      "layer:a": {
        kind: ORDER_KIND.LAYER,
        parent: null,
        rank: "a0",
        unexpected: "keep-me-out",
      },
      "folder:overlay:f": {
        kind: ORDER_KIND.FOLDER,
        parent: null,
        rank: "a1",
        name: "F",
        role: "overlay",
      },
      // The foreign key is a real malformed-record possibility, not a type the
      // model owns: cast the fixture through unknown, exactly as a load of a
      // legacy record would arrive.
    } as unknown as OrderDoc["nodes"]);
    const out = sanitizeOrderDoc(d);
    expect(out).not.toBeNull();
    const node = out!.nodes["layer:a"] as unknown as Record<string, unknown>;
    expect(node.kind).toBe(ORDER_KIND.LAYER);
    expect(Object.hasOwn(node, "unexpected")).toBe(false);
    // A legal folder node keeps exactly its known fields.
    expect(Object.keys(out!.nodes["folder:overlay:f"]).sort()).toEqual([
      "kind",
      "name",
      "parent",
      "rank",
      "role",
    ]);
  });

  it("sanitizeOrderDoc promotes an over-deep leaf to the nearest legal container", () => {
    // f(d1) → g(d2) → h(d3) → x(d4): x is past the cap, so it is promoted to the
    // nearest legal container (g, depth MAX-1=2); h stays at depth 3.
    const d = doc({
      "layer:a": { kind: ORDER_KIND.LAYER, parent: null, rank: "a0" },
      "folder:overlay:f": {
        kind: ORDER_KIND.FOLDER,
        parent: null,
        rank: "a1",
        name: "F",
        role: "overlay",
      },
      "folder:overlay:g": {
        kind: ORDER_KIND.FOLDER,
        parent: "folder:overlay:f",
        rank: "a0",
        name: "G",
        role: "overlay",
      },
      "folder:overlay:h": {
        kind: ORDER_KIND.FOLDER,
        parent: "folder:overlay:g",
        rank: "a0",
        name: "H",
        role: "overlay",
      },
      "layer:x": {
        kind: ORDER_KIND.LAYER,
        parent: "folder:overlay:h",
        rank: "a0",
      },
    });
    const out = sanitizeOrderDoc(d);
    expect(out).not.toBeNull();
    // The over-deep leaf is preserved and reparented to the nearest legal container.
    const leaf = out!.nodes["layer:x"];
    expect(leaf).toBeDefined();
    expect(leaf!.kind).toBe(ORDER_KIND.LAYER);
    expect(leaf!.parent).toBe("folder:overlay:g");
    // The depth-3 container survives as an empty folder; the root structure stands.
    expect(out!.nodes["folder:overlay:h"]).toMatchObject({
      kind: ORDER_KIND.FOLDER,
      parent: "folder:overlay:g",
    });
    expect(out!.nodes["folder:overlay:f"]).toBeDefined();
    expect(out!.nodes["layer:a"]).toBeDefined();
    // No node remains deeper than the cap.
    for (const k of Object.keys(out!.nodes)) {
      expect(orderDepth(out!, k)).toBeLessThanOrEqual(3);
    }
  });

  it("sanitizeOrderDoc is idempotent on a legal depth-2 document", () => {
    const d = doc({
      "layer:a": { kind: ORDER_KIND.LAYER, parent: null, rank: "a0" },
      "folder:overlay:f": {
        kind: ORDER_KIND.FOLDER,
        parent: null,
        rank: "a1",
        name: "F",
        role: "overlay",
      },
      "layer:x": {
        kind: ORDER_KIND.LAYER,
        parent: "folder:overlay:f",
        rank: "a0",
      },
    });
    expect(sanitizeOrderDoc(d)).toEqual(d);
  });

  it("resolveView rows after the clamp never exceed depth 3", () => {
    const d = doc({
      "layer:a": { kind: ORDER_KIND.LAYER, parent: null, rank: "a0" },
      "folder:overlay:f": {
        kind: ORDER_KIND.FOLDER,
        parent: null,
        rank: "a1",
        name: "F",
        role: "overlay",
      },
      "layer:x": {
        kind: ORDER_KIND.LAYER,
        parent: "folder:overlay:f",
        rank: "a0",
      },
    });
    const view = resolveView(d, () => true);
    const maxDepth = Math.max(...view.rows.map(r => r.depth));
    expect(maxDepth).toBeLessThanOrEqual(3);
  });

  it("folderBareOf ignores keys that are not folder doc keys", () => {
    expect(folderBareOf("layer:a")).toBe("layer:a");
    expect(folderBareOf("folder:unknown:roads")).toBe("folder:unknown:roads");
  });

  it("isOrderDoc rejects a document whose nodes are not an object", () => {
    expect(isOrderDoc({ nodes: null })).toBe(false);
  });

  it("rankAfterLast uses the highest sibling rank when insertion order differs", () => {
    const d = doc({
      "layer:a": { kind: ORDER_KIND.LAYER, parent: null, rank: "a0" },
      "folder:overlay:f": {
        kind: ORDER_KIND.FOLDER,
        parent: null,
        rank: "a1",
        name: "F",
        role: "overlay",
      },
      "folder:overlay:g": {
        kind: ORDER_KIND.FOLDER,
        parent: "folder:overlay:f",
        rank: "a1",
        name: "G",
        role: "overlay",
      },
      "folder:overlay:h": {
        kind: ORDER_KIND.FOLDER,
        parent: "folder:overlay:g",
        rank: "a1",
        name: "H",
        role: "overlay",
      },
      "layer:x": { kind: ORDER_KIND.LAYER, parent: "folder:overlay:h", rank: "a0" },
    });
    const out = sanitizeOrderDoc(d)!;
    expect(out.nodes["layer:x"].parent).toBe("folder:overlay:g");
    expect(out.nodes["layer:x"].rank > "a1").toBe(true);
  });

  it("sanitizeOrderDoc re-ranks two promoted leaves under one legal parent", () => {
    const d = doc({
      "layer:a": { kind: ORDER_KIND.LAYER, parent: null, rank: "a0" },
      "folder:overlay:f": {
        kind: ORDER_KIND.FOLDER,
        parent: null,
        rank: "a1",
        name: "F",
        role: "overlay",
      },
      "folder:overlay:g": {
        kind: ORDER_KIND.FOLDER,
        parent: "folder:overlay:f",
        rank: "a0",
        name: "G",
        role: "overlay",
      },
      "folder:overlay:h": {
        kind: ORDER_KIND.FOLDER,
        parent: "folder:overlay:g",
        rank: "a0",
        name: "H",
        role: "overlay",
      },
      "layer:x": { kind: ORDER_KIND.LAYER, parent: "folder:overlay:h", rank: "a1" },
      "layer:y": { kind: ORDER_KIND.LAYER, parent: "folder:overlay:h", rank: "a0" },
    });
    const out = sanitizeOrderDoc(d)!;
    expect(out.nodes["layer:x"].parent).toBe("folder:overlay:g");
    expect(out.nodes["layer:y"].parent).toBe("folder:overlay:g");
    expect(out.nodes["layer:x"].rank < out.nodes["layer:y"].rank).toBe(true);
  });
});

describe("order doc structural contract", () => {
  it("rejects a key whose prefix disagrees with its kind", () => {
    const d = doc({
      "group:x": {
        kind: ORDER_KIND.FOLDER,
        parent: null,
        rank: "a0",
        name: "X",
        role: "overlay",
      },
    });
    expect(isOrderDoc(d)).toBe(false);
  });

  it("rejects a layer parented to a layer", () => {
    const d = doc({
      "layer:p": { kind: ORDER_KIND.LAYER, parent: null, rank: "a0" },
      "layer:layer:p::a": { kind: ORDER_KIND.LAYER, parent: "layer:p", rank: "a0" },
    });
    expect(isOrderDoc(d)).toBe(false);
  });

  it("keeps a legal depth-3 group subtree intact", () => {
    const d = doc({
      "group:g1": { kind: ORDER_KIND.GROUP, parent: null, rank: "a0" },
      "group:g2": { kind: ORDER_KIND.GROUP, parent: "group:g1", rank: "a0" },
      "layer:group:g2::a": { kind: ORDER_KIND.LAYER, parent: "group:g2", rank: "a0" },
    });
    expect(isOrderDoc(d)).toBe(true);
    expect(sanitizeOrderDoc(d)).toEqual(d);
  });

  it("rejects a parent inherited from Object.prototype and falls back to default", () => {
    for (const parent of ["constructor", "__proto__", "toString"]) {
      const d = doc({
        "layer:a": {
          kind: ORDER_KIND.LAYER,
          parent,
          rank: "a0",
        },
      });
      // A record inherits Object.prototype members and none of them is a node.
      // The membership test used to read through the prototype chain and then
      // index the kind descriptor with undefined, throwing instead of answering.
      expect(isOrderDoc(d), parent).toBe(false);
      expect(sanitizeOrderDoc(d), parent).toBeNull();
    }
  });

  it("keeps a legal folder parent through the same own-key check", () => {
    const d = doc({
      "folder:overlay:f": {
        kind: ORDER_KIND.FOLDER,
        parent: null,
        rank: "a0",
        name: "F",
        role: "overlay",
      },
      "layer:a": { kind: ORDER_KIND.LAYER, parent: "folder:overlay:f", rank: "a0" },
    });
    expect(isOrderDoc(d)).toBe(true);
    expect(sanitizeOrderDoc(d)).toEqual(d);
  });
});
