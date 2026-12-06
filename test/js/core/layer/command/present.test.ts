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
  declaredRoleOf,
  defaultDoc,
  isOrderDoc,
  loadOrderDoc,
  markIntentPlacement,
  mergeOrderDocs,
  presentDeclared,
  reconcileOf,
  renameBranch,
  saveOrderDoc,
} from "#core/layer/index.js";

const mapWithOrder = (doc: OrderDoc) => {
  const map = { getContainer: () => ({ id: "assignment-test" }) };
  saveOrderDoc(map, doc);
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

  // Kill test, two arms: the reconcile has exactly one placement criterion
  // (assignment). Re-adding the old structural parent guard fails arm 1;
  // dropping the intent check fails arm 2.
  it("arm 1: a declared node inside a folder follows a changed declaration", () => {
    const doc = defaultDoc([{ id: "a", role: "overlay", folder: "alpha" }]);
    expect(doc.nodes["layer:a"]?.assignment).toBe("declared");
    expect(doc.nodes["layer:a"]?.parent).toBe("folder:overlay:alpha");
    const next = presentDeclared(doc, "a", "overlay", "beta");
    expect(next.nodes["layer:a"]?.parent).toBe("folder:overlay:beta");
    expect(next.nodes["layer:a"]?.assignment).toBe("declared");
  });

  it("arm 2: an intent node inside a folder stays put when the declaration changes", () => {
    const seeded = defaultDoc([{ id: "a", role: "overlay", folder: "alpha" }]);
    const doc: OrderDoc = {
      nodes: {
        ...seeded.nodes,
        "layer:a": { ...seeded.nodes["layer:a"]!, assignment: "intent" },
      },
    };
    expect(presentDeclared(doc, "a", "overlay", "beta")).toBe(doc);
    const legacy: OrderDoc = {
      nodes: {
        ...seeded.nodes,
        "layer:a": {
          kind: ORDER_KIND.LAYER,
          parent: "folder:overlay:alpha",
          rank: "a1",
        },
      },
    };
    expect(assignmentOf(legacy.nodes["layer:a"]!)).toBe("intent");
    expect(presentDeclared(legacy, "a", "overlay", "beta")).toBe(legacy);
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
    expect(
      presentDeclared(doc, "a", "base", "Other", { registryRole: "overlay" }),
    ).toBe(doc);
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

  it("declaredRoleOf reads a folder key, a fallback folder node, and node role", () => {
    const baseFolder: OrderNode = {
      kind: ORDER_KIND.FOLDER,
      parent: null,
      rank: "a2",
      name: "roads",
      role: "base",
    };
    const doc: OrderDoc = {
      nodes: {
        "folder:overlay:reports": folder("a0"),
        // Non-standard key: fallback builds folder:<role>:<name> and reads it.
        custom: {
          kind: ORDER_KIND.FOLDER,
          parent: null,
          rank: "a1",
          name: "roads",
          role: "base",
        },
        "folder:base:roads": baseFolder,
        // Fallback folder missing: node's own role is returned.
        ghost: {
          kind: ORDER_KIND.FOLDER,
          parent: null,
          rank: "a3",
          name: "ghost",
          role: "overlay",
        },
        "layer:unknown": { kind: ORDER_KIND.LAYER, parent: null, rank: "a4" },
      },
    };
    expect(declaredRoleOf(doc, "folder:overlay:reports", null)).toBe("overlay");
    expect(declaredRoleOf(doc, "custom", null)).toBe("base");
    expect(declaredRoleOf(doc, "ghost", null)).toBe("overlay");
    expect(declaredRoleOf(doc, "layer:unknown", null)).toBeNull();
    expect(declaredRoleOf(doc, "layer:unknown", "overlay")).toBe("overlay");
    expect(declaredRoleOf(doc, "missing", "overlay")).toBeNull();
  });

  it("reconcileOf covers missing, hidden, role-changed, no-op and present states", () => {
    const empty: OrderDoc = { nodes: {} };
    expect(reconcileOf(empty, "new", "overlay", "Reports", null)).toEqual({
      state: "present",
      folderKey: "folder:overlay:reports",
    });
    expect(reconcileOf(empty, "new", "overlay", null, null)).toEqual({
      state: "present",
      folderKey: null,
    });
    const hidden: OrderDoc = {
      nodes: {
        "layer:a": {
          kind: ORDER_KIND.LAYER,
          parent: null,
          rank: "a0",
          hidden: true,
        },
      },
    };
    expect(reconcileOf(hidden, "a", "overlay", "Reports", "overlay").state).toBe(
      "hidden",
    );
    const intent: OrderDoc = {
      nodes: {
        "layer:a": {
          kind: ORDER_KIND.LAYER,
          parent: null,
          rank: "a0",
          assignment: "intent",
        },
      },
    };
    expect(reconcileOf(intent, "a", "overlay", "Reports", "overlay").state).toBe(
      "no-op",
    );
    const matched = defaultDoc([{ id: "a", role: "overlay", folder: "reports" }]);
    expect(reconcileOf(matched, "a", "overlay", "Reports", "overlay").state).toBe(
      "no-op",
    );
    const root = defaultDoc([{ id: "a", role: "overlay", folder: null }]);
    expect(reconcileOf(root, "a", "overlay", "Reports", "overlay").state).toBe(
      "present",
    );
  });

  it("presentDeclared materialises a missing folder for a present node", () => {
    const doc = defaultDoc([{ id: "a", role: "overlay", folder: null }]);
    const withFolder: OrderDoc = {
      nodes: { ...doc.nodes, "folder:overlay:reports": folder("z9") },
    };
    const next = presentDeclared(withFolder, "a", "overlay", "Reports");
    expect(next.nodes["layer:a"]?.parent).toBe("folder:overlay:reports");
    expect(next.nodes["layer:a"]?.assignment).toBe("declared");
  });

  it("presentDeclared appends a new root node after siblings and at the head", () => {
    const one = defaultDoc([{ id: "a", role: "overlay", folder: null }]);
    const two = presentDeclared(one, "b", "overlay", null);
    expect(two.nodes["layer:b"]?.parent).toBeNull();
    expect(two.nodes["layer:b"]?.rank > two.nodes["layer:a"]!.rank).toBe(true);
    expect(two.nodes["layer:b"]?.assignment).toBe("declared");
    const fresh = presentDeclared({ nodes: {} }, "only", "overlay", null);
    expect(fresh.nodes["layer:only"]?.rank).toBe("a0");
  });

  it("presentDeclared appends a new member after folder members and at the head", () => {
    const doc = defaultDoc([{ id: "a", role: "overlay", folder: "reports" }]);
    const next = presentDeclared(doc, "b", "overlay", "Reports");
    expect(next.nodes["layer:b"]?.parent).toBe("folder:overlay:reports");
    expect(next.nodes["layer:b"]?.rank > next.nodes["layer:a"]!.rank).toBe(true);
    const fresh = presentDeclared({ nodes: {} }, "a", "overlay", "Reports");
    expect(fresh.nodes["layer:a"]?.rank).toBe("a0");
    expect(fresh.nodes["folder:overlay:reports"]?.role).toBe("overlay");
  });

  it("presentDeclared honours base top/bottom for root and member insertion", () => {
    const doc = defaultDoc([
      { id: "a", role: "overlay", folder: null },
      { id: "b", role: "overlay", folder: "reports" },
      { id: "c", role: "overlay", folder: "reports" },
    ]);
    const topRoot = presentDeclared(doc, "newRoot", "overlay", null, {
      base: "top",
    });
    expect(topRoot.nodes["layer:newRoot"]!.rank < doc.nodes["layer:a"]!.rank).toBe(
      true,
    );
    const bottomRoot = presentDeclared(doc, "newRoot", "overlay", null, {
      base: "bottom",
    });
    expect(bottomRoot.nodes["layer:newRoot"]!.rank > doc.nodes["layer:b"]!.rank).toBe(
      true,
    );
    const topMember = presentDeclared(doc, "newMember", "overlay", "Reports", {
      base: "top",
    });
    expect(topMember.nodes["layer:newMember"]!.rank < doc.nodes["layer:b"]!.rank).toBe(
      true,
    );
    const bottomMember = presentDeclared(doc, "newMember", "overlay", "Reports", {
      base: "bottom",
    });
    expect(
      bottomMember.nodes["layer:newMember"]!.rank > doc.nodes["layer:c"]!.rank,
    ).toBe(true);
  });

  it("presentDeclared materialises a folder for a saved-slot node", () => {
    // The exact late-registration case: an existing node at root receives a
    // declared folder; the folder is created and the node re-parented here.
    const doc: OrderDoc = {
      nodes: {
        "layer:late": {
          kind: ORDER_KIND.LAYER,
          parent: null,
          rank: "a0",
          assignment: "declared",
        },
      },
    };
    const next = presentDeclared(doc, "late", "overlay", "Reports", {
      base: "top",
    });
    expect(next.nodes["layer:late"].parent).toBe("folder:overlay:reports");
    expect(next.nodes["folder:overlay:reports"]!.rank < "a0").toBe(true);
  });

  it("pins folder materialisation for late top and bottom inserts", () => {
    // Explicit behaviour contract: a bottom insert materialises the folder at
    // the root tail (rank after the first root); a top insert puts it at the
    // head (rank before the first root). The top case is an intentional change
    // from the old forwarding wrapper, which always used the tail.
    const root: OrderDoc = {
      nodes: {
        "layer:a": {
          kind: ORDER_KIND.LAYER,
          parent: null,
          rank: "a0",
          assignment: "declared",
        },
      },
    };
    const bottom = presentDeclared(root, "b", "overlay", "Reports", {
      base: "bottom",
    });
    expect(bottom.nodes["folder:overlay:reports"]!.rank > "a0").toBe(true);
    const top = presentDeclared(root, "b", "overlay", "Reports", {
      base: "top",
    });
    expect(top.nodes["folder:overlay:reports"]!.rank < "a0").toBe(true);
    expect(bottom.nodes["layer:b"].parent).toBe("folder:overlay:reports");
    expect(top.nodes["layer:b"].parent).toBe("folder:overlay:reports");
  });

  it("leaves defaultDoc folder ranks on the declaration index path", () => {
    // defaultDoc is untouched by presentDeclared: folders still get rankAfter
    // the preceding root, independent of any base argument.
    const doc = defaultDoc([
      { id: "first", role: "overlay", folder: null },
      { id: "member", role: "overlay", folder: "reports" },
    ]);
    expect(
      doc.nodes["folder:overlay:reports"]!.rank > doc.nodes["layer:first"]!.rank,
    ).toBe(true);
  });

  it("presentDeclared follows a changed declaration, and force still moves intent", () => {
    // Assignment is the one placement criterion: a declared member follows
    // the current declaration (the old structural parent guard froze it), while
    // an intent member is only moved by the reset path (force).
    const doc = defaultDoc([{ id: "a", role: "overlay", folder: "reports" }]);
    const declaredNext = presentDeclared(doc, "a", "overlay", "Other", {
      registryRole: "overlay",
      base: "top",
    });
    expect(declaredNext).not.toBe(doc);
    expect(declaredNext.nodes["layer:a"]!.parent).toBe("folder:overlay:other");
    expect(declaredNext.nodes["layer:a"]!.assignment).toBe("declared");

    const intentDoc: OrderDoc = {
      nodes: {
        ...doc.nodes,
        "layer:a": { ...doc.nodes["layer:a"]!, assignment: "intent" },
      },
    };
    expect(
      presentDeclared(intentDoc, "a", "overlay", "Other", {
        registryRole: "overlay",
        base: "top",
      }),
    ).toBe(intentDoc);
    const forced = presentDeclared(intentDoc, "a", "overlay", "Other", {
      registryRole: "overlay",
      base: "top",
      force: true,
    });
    expect(forced.nodes["layer:a"]!.parent).toBe("folder:overlay:other");
    expect(forced.nodes["layer:a"]!.assignment).toBe("declared");
  });

  it("presentDeclared reuses an existing folder for a saved-slot node", () => {
    // The ??= keeps an already-materialised folder (and its rank/members)
    // instead of creating a second one for the late layer.
    const doc: OrderDoc = {
      nodes: {
        "folder:overlay:reports": folder("a0"),
        "layer:late": {
          kind: ORDER_KIND.LAYER,
          parent: null,
          rank: "a1",
          assignment: "declared",
        },
      },
    };
    const next = presentDeclared(doc, "late", "overlay", "Reports", {
      base: "bottom",
    });
    expect(next.nodes["folder:overlay:reports"]).toBe(
      doc.nodes["folder:overlay:reports"],
    );
    expect(next.nodes["layer:late"].parent).toBe("folder:overlay:reports");
  });

  it("markIntentPlacement stamps rank-only moves and leaves untouched docs alone", () => {
    const current = defaultDoc([
      { id: "a", role: "overlay", folder: null },
      { id: "b", role: "overlay", folder: null },
    ]);
    const next: OrderDoc = {
      nodes: {
        ...current.nodes,
        "layer:a": { ...current.nodes["layer:a"]!, rank: "a5" },
        "layer:new": {
          kind: ORDER_KIND.LAYER,
          parent: null,
          rank: "a6",
          assignment: "declared",
        },
      },
    };
    const stamped = markIntentPlacement(next, current);
    expect(stamped.nodes["layer:a"]?.assignment).toBe("intent");
    expect(stamped.nodes["layer:new"]?.assignment).toBe("declared");
    expect(markIntentPlacement(current, current)).toBe(current);
  });

  it("declaredRoleOf falls back through a role-less folder node and no-name", () => {
    // The non-folder-key arm builds folder:<role>:<name> from the node's own
    // role/name; when the looked-up folder exists but has no role, its null
    // role is returned; when it is missing, the node's role is returned.
    const doc: OrderDoc = {
      nodes: {
        odd: {
          kind: ORDER_KIND.FOLDER,
          parent: null,
          rank: "a0",
          name: "x",
        } as OrderNode,
        "folder:overlay:x": {
          kind: ORDER_KIND.FOLDER,
          parent: null,
          rank: "a1",
          name: "x",
        } as OrderNode,
        bare: {
          kind: ORDER_KIND.FOLDER,
          parent: null,
          rank: "a2",
        } as OrderNode,
      },
    };
    expect(declaredRoleOf(doc, "odd", "overlay")).toBeNull();
    expect(declaredRoleOf(doc, "bare", "base")).toBeNull();
  });

  it("reconcileOf treats an empty folder string as a root placement", () => {
    const doc: OrderDoc = {
      nodes: {
        "layer:a": { kind: ORDER_KIND.LAYER, parent: null, rank: "a0" },
      },
    };
    expect(reconcileOf(doc, "missing", "overlay", "", null)).toEqual({
      state: "present",
      folderKey: null,
    });
  });

  it("declaredRoleOf handles a non-folder node at the fallback key and a role-less folder", () => {
    const doc: OrderDoc = {
      nodes: {
        // Fallback key resolves to a LAYER node, not a folder branch.
        wrongKind: {
          kind: ORDER_KIND.FOLDER,
          parent: null,
          rank: "a0",
          name: "dup",
          role: "overlay",
        },
        "folder:overlay:dup": { kind: ORDER_KIND.LAYER, parent: null, rank: "a1" },
        // Fallback key resolves to a folder branch that carries no role.
        roleless: {
          kind: ORDER_KIND.FOLDER,
          parent: null,
          rank: "a2",
          name: "none",
          role: "base",
        },
        "folder:base:none": {
          kind: ORDER_KIND.FOLDER,
          parent: null,
          rank: "a3",
          name: "none",
        } as OrderNode,
      },
    };
    // folder?.kind !== FOLDER -> node's own role.
    expect(declaredRoleOf(doc, "wrongKind", null)).toBe("overlay");
    // folder.kind === FOLDER but folder.role is null -> null.
    expect(declaredRoleOf(doc, "roleless", null)).toBeNull();
  });

  it("presentDeclared materialises a folder at the role tail when roots exist", () => {
    const doc = defaultDoc([
      { id: "a", role: "overlay", folder: null },
      { id: "b", role: "overlay", folder: null },
    ]);
    const next = presentDeclared(doc, "c", "overlay", "Reports");
    const folderRank = next.nodes["folder:overlay:reports"]!.rank;
    const rootRanks = ["layer:a", "layer:b"].map(k => next.nodes[k]!.rank);
    expect(folderRank > rootRanks[rootRanks.length - 1]).toBe(true);
  });

  it("uses null registryRole and bottom base when options are omitted", () => {
    const doc = defaultDoc([{ id: "a", role: "overlay", folder: null }]);
    expect(presentDeclared(doc, "late", "overlay", null)).toEqual(
      presentDeclared(doc, "late", "overlay", null, {
        registryRole: null,
        base: "bottom",
      }),
    );
  });
});

describe("presentDeclared folder identity", () => {
  const folderKeys = (doc: OrderDoc): string[] =>
    Object.keys(doc.nodes).filter(k => doc.nodes[k].kind === ORDER_KIND.FOLDER);

  it("joins the renamed folder a declaration names instead of materialising a second one", () => {
    let doc = defaultDoc([{ id: "a", role: "overlay", folder: "reports" }]);
    doc = renameBranch(doc, "folder:overlay:reports", "Findings");
    const next = presentDeclared(doc, "new", "overlay", "Findings");
    expect(folderKeys(next)).toEqual(["folder:overlay:reports"]);
    expect(next.nodes["layer:new"]?.parent).toBe("folder:overlay:reports");
  });

  it("keeps the author's original spelling addressable after a rename", () => {
    let doc = defaultDoc([{ id: "a", role: "overlay", folder: "reports" }]);
    doc = renameBranch(doc, "folder:overlay:reports", "Findings");
    const next = presentDeclared(doc, "new", "overlay", "reports");
    expect(folderKeys(next)).toEqual(["folder:overlay:reports"]);
    expect(next.nodes["layer:new"]?.parent).toBe("folder:overlay:reports");
  });

  it("places every same-name declaration and never merges the two folders", () => {
    let doc = defaultDoc([{ id: "a", role: "overlay", folder: "Reports" }]);
    // A second folder displays the same name (the doc allows it: the key is
    // the identity). The resolver is total and picks the canonical key.
    doc = {
      ...doc,
      nodes: {
        ...doc.nodes,
        "folder:overlay:reports#2": {
          kind: ORDER_KIND.FOLDER,
          parent: null,
          rank: "zz",
          name: "Reports",
          role: "overlay",
        },
      },
    };
    const one = presentDeclared(doc, "x", "overlay", "Reports");
    const two = presentDeclared(one, "y", "overlay", "Reports");
    expect(two.nodes["layer:x"]?.parent).toBe("folder:overlay:reports");
    expect(two.nodes["layer:y"]?.parent).toBe("folder:overlay:reports");
    expect(folderKeys(two)).toEqual([
      "folder:overlay:reports",
      "folder:overlay:reports#2",
    ]);
  });
});
