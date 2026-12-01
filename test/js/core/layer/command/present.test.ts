// test/js/core/layer/command/assignment — placement provenance and the late-present reconcile contract.
//
// A node's parent/rank has one owner: the order document. The three-source
// vocabulary matches the repo's authority chain: author = folium registration
// order, declared = foliplus={...} read-time fact, intent = a panel action.
// A saved record written before provenance existed is read as intent, so a
// late declaration can never silently move a user's layout.
import { describe, expect, it } from "vitest";
import {
  ORDER_KIND,
  type OrderDoc,
  type OrderNode,
  assignmentOf,
  defaultDoc,
  isOrderDoc,
  loadOrderDoc,
  mergeOrderDocs,
  orderKeyOf,
  presentDeclared,
  reconcileOf,
} from "#core/layer/index.js";

const mapWithOrder = (doc: OrderDoc) => {
  const map = { getContainer: () => ({ id: "assignment-test" }) };
  window.localStorage.setItem(orderKeyOf(map), JSON.stringify(doc));
  return map;
};

const folder = (rank: string): OrderNode => ({
  kind: ORDER_KIND.FOLDER,
  parent: null,
  rank,
  name: "reports",
  role: "overlay",
});

describe("order node placement provenance", () => {
  it("reads a legacy node without assignment as intent placement", () => {
    const legacy: OrderNode = {
      kind: ORDER_KIND.LAYER,
      parent: null,
      rank: "a0",
    };
    expect(assignmentOf(legacy)).toBe("intent");
  });

  it("keeps an intent-placed root node at root when a folder declaration arrives late", () => {
    const doc: OrderDoc = {
      nodes: {
        "layer:late": {
          kind: ORDER_KIND.LAYER,
          parent: null,
          rank: "a0",
          assignment: "intent",
        },
        "folder:overlay:reports": folder("a1"),
      },
    };
    const next = presentDeclared(doc, "late", "overlay", "Reports");
    expect(next.nodes["layer:late"].parent).toBeNull();
    expect(next.nodes["layer:late"].assignment).toBe("intent");
    expect(next).toBe(doc);
  });

  it("materialises a declared folder for a new node and tags it declared", () => {
    const doc = defaultDoc([{ id: "other", role: "overlay", folder: null }]);
    const next = presentDeclared(doc, "new", "overlay", "Reports");
    expect(next.nodes["layer:new"]?.parent).toBe("folder:overlay:reports");
    expect(next.nodes["layer:new"]?.assignment).toBe("declared");
    expect(next.nodes["folder:overlay:reports"]?.kind).toBe(ORDER_KIND.FOLDER);
  });

  it("keeps a declared node's placement on a repeat present (no-op)", () => {
    const doc = defaultDoc([{ id: "a", role: "overlay", folder: "reports" }]);
    const next = presentDeclared(doc, "a", "overlay", "Reports");
    expect(next).toBe(doc);
  });

  it("reads a legacy persisted document node as intent at the read boundary", () => {
    // The conservative default belongs to the persistence boundary (load +
    // merge), not to a hand-built fixture node: a saved record written before
    // provenance existed must survive a late declaration untouched.
    const legacy = {
      nodes: { "layer:old": { kind: ORDER_KIND.LAYER, parent: null, rank: "a0" } },
    };
    const saved = loadOrderDoc(mapWithOrder(legacy));
    expect(saved).not.toBeNull();
    const merged = mergeOrderDocs(
      saved!,
      defaultDoc([{ id: "new", role: "overlay", folder: "reports" }]),
    );
    expect(assignmentOf(merged.nodes["layer:old"]!)).toBe("intent");
    expect(presentDeclared(merged, "old", "overlay", "Reports")).toBe(merged);
  });

  it("detects a role change from the registry role and refuses placement", () => {
    const doc = defaultDoc([{ id: "a", role: "overlay", folder: "reports" }]);
    expect(reconcileOf(doc, "a", "base", "other", "overlay").state).toBe(
      "role-changed",
    );
    expect(presentDeclared(doc, "a", "base", "Other", "overlay")).toBe(doc);
  });

  it("keeps hidden nodes and already-matched nodes as no-op states", () => {
    const doc = defaultDoc([{ id: "a", role: "overlay", folder: "reports" }]);
    const key = "layer:a";
    doc.nodes[key] = { ...doc.nodes[key]!, hidden: true };
    expect(reconcileOf(doc, "a", "overlay", "Reports", "overlay").state).toBe("hidden");
    const plain = defaultDoc([{ id: "a", role: "overlay", folder: "reports" }]);
    expect(reconcileOf(plain, "a", "overlay", "Reports", "overlay").state).toBe(
      "no-op",
    );
  });

  it("accepts the three-source assignment in a persisted doc and rejects unknown values", () => {
    const node = (assignment: unknown): Record<string, unknown> => ({
      nodes: {
        "layer:a": {
          kind: ORDER_KIND.LAYER,
          parent: null,
          rank: "a0",
          assignment,
        },
      },
    });
    for (const value of ["author", "declared", "intent"]) {
      expect(isOrderDoc(node(value))).toBe(true);
    }
    expect(isOrderDoc(node("restored"))).toBe(false);
    expect(isOrderDoc(node("user"))).toBe(false);
  });
});
