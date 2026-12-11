// core/layer/model/doc — the order-document semantics that replaced the retired
// folder-layout ordering helpers (the retired order-pass).
//
// The contract pinned here is the one the old folder-layout domain used to own:
// a folder branch is a FIRST-CLASS doc node with a role, so an empty folder keeps
// its role and stays in place after its last member is suppressed, and a member
// can be dragged back in. The doc node (not a branch-order helper) is the source.
import { describe, expect, it } from "vitest";
import {
  ORDER_KIND,
  createBranch,
  defaultDoc,
  folderDocKey,
  folderKeyByName,
  folderKeyOfRef,
  freeFolderDocKey,
  layerKeyOf,
  moveInto,
  parsePersistedFilter,
  rankFirst,
  renameBranch,
  restore,
  sanitizeOrderDoc,
  setFilterIntent,
  suppress,
} from "#core/layer/index.js";

const folderKey = folderDocKey("overlay", "roads");

describe("order doc: empty folder keeps role and stays after its last member", () => {
  it("a folder node owns a role and survives the last member's suppression", () => {
    let doc = defaultDoc([]);
    doc = createBranch(doc, "folder", folderKey, "Roads", "overlay");
    const layerKey = layerKeyOf("a");
    // A freshly registered layer node sits at the root level.
    doc = moveInto(doc, layerKey, folderKey, 0);
    // The layer node must exist before moveInto (the doc is sparse; the
    // adapter inserts declared layers up front). Insert it at the root.
    doc = {
      ...doc,
      nodes: {
        ...doc.nodes,
        [layerKey]: { kind: ORDER_KIND.LAYER, parent: null, rank: rankFirst() },
      },
    };
    doc = moveInto(doc, layerKey, folderKey, 0);
    expect(doc.nodes[layerKey]?.parent).toBe(folderKey);
    expect(doc.nodes[folderKey]?.role).toBe("overlay");

    // Suppress the last member (the user delete path).
    const after = suppress(doc, layerKey);
    // The folder node is still present, still owns its role.
    expect(after.nodes[folderKey]?.kind).toBe("folder");
    expect(after.nodes[folderKey]?.role).toBe("overlay");
    expect(after.nodes[layerKey]?.tombstone).toBe(true);

    // Restore + move back in: a re-registered layer can rejoin the folder.
    const restored = restore(after, layerKey);
    const rejoined = moveInto(restored, layerKey, folderKey, 0);
    expect(rejoined.nodes[layerKey]?.parent).toBe(folderKey);
    expect(rejoined.nodes[layerKey]?.tombstone).toBeUndefined();
    expect(rejoined.nodes[folderKey]?.role).toBe("overlay");
  });

  it("a folder branch is role-scoped: the same name in two roles is two folders", () => {
    let doc = defaultDoc([]);
    const overlayKey = folderDocKey("overlay", "roads");
    const baseKey = folderDocKey("base", "roads");
    doc = createBranch(doc, "folder", overlayKey, "Roads", "overlay");
    doc = createBranch(doc, "folder", baseKey, "Roads", "base");
    expect(doc.nodes[overlayKey]?.role).toBe("overlay");
    expect(doc.nodes[baseKey]?.role).toBe("base");
    expect(overlayKey).not.toBe(baseKey);
  });
});

describe("order doc: filter intents ride on the same document", () => {
  const ATOM = { kind: "atom", field: "v", op: "between", range: [1, 2] } as const;

  it("sanitize preserves valid filter intents and tombstones", () => {
    const doc = defaultDoc([]);
    doc.filters = setFilterIntent(doc.filters, "a", "generic", ATOM);
    doc.filters = setFilterIntent(doc.filters, "a", "heatmap:pts", null);
    const clean = sanitizeOrderDoc(
      JSON.parse(JSON.stringify(doc)),
      parsePersistedFilter,
    );
    expect(clean?.filters).toEqual(doc.filters);
  });

  it("sanitize rejects a node key with no descriptor prefix", () => {
    const raw = {
      nodes: { bare: { kind: ORDER_KIND.LAYER, parent: null, rank: rankFirst() } },
      filters: {},
    };
    expect(sanitizeOrderDoc(raw, parsePersistedFilter)).toBeNull();
  });

  it("sanitize drops an invalid filter entry without dropping the nodes", () => {
    const raw = {
      nodes: { "layer:a": { kind: ORDER_KIND.LAYER, parent: null, rank: rankFirst() } },
      filters: { a: { generic: { touched: false, value: ATOM } } },
    };
    const clean = sanitizeOrderDoc(raw, parsePersistedFilter);
    expect(clean?.nodes).toEqual(raw.nodes);
    expect(clean?.filters).toBeUndefined();
  });
});

describe("order doc: folder identity is the key, the name is display", () => {
  it("resolves a display name to the branch that displays it, not to a key derived from it", () => {
    let doc = defaultDoc([]);
    doc = createBranch(
      doc,
      "folder",
      folderDocKey("overlay", "alpha"),
      "alpha",
      "overlay",
    );
    doc = renameBranch(doc, folderDocKey("overlay", "alpha"), "Gamma");
    expect(folderKeyByName(doc, "overlay", "Gamma")).toBe("folder:overlay:alpha");
    // The old spelling is no longer displayed, so it resolves to nothing.
    expect(folderKeyByName(doc, "overlay", "alpha")).toBeNull();
  });

  it("is total for same-name branches: canonical key first, then the smallest key, never merged", () => {
    let doc = defaultDoc([]);
    doc = createBranch(doc, "folder", "folder:overlay:zeta", "Gamma", "overlay");
    doc = createBranch(doc, "folder", "folder:overlay:alpha", "Gamma", "overlay");
    expect(folderKeyByName(doc, "overlay", "Gamma")).toBe("folder:overlay:alpha");
    doc = createBranch(
      doc,
      "folder",
      folderDocKey("overlay", "gamma"),
      "Gamma",
      "overlay",
    );
    expect(folderKeyByName(doc, "overlay", "Gamma")).toBe(
      folderDocKey("overlay", "gamma"),
    );
    expect(Object.keys(doc.nodes)).toHaveLength(3);
  });

  it("scopes by role and lets a stored key win over a name", () => {
    let doc = defaultDoc([]);
    doc = createBranch(
      doc,
      "folder",
      folderDocKey("overlay", "roads"),
      "Streets",
      "overlay",
    );
    doc = createBranch(doc, "folder", folderDocKey("base", "roads"), "roads", "base");
    // "roads" is still the stored key of the overlay branch, even though that
    // branch now displays "Streets".
    expect(folderKeyOfRef(doc, "overlay", "roads")).toBe("folder:overlay:roads");
    expect(folderKeyOfRef(doc, "overlay", "Streets")).toBe("folder:overlay:roads");
    // The base branch displays "roads", but the role scopes the answer.
    expect(folderKeyOfRef(doc, "base", "roads")).toBe("folder:base:roads");
    expect(folderKeyByName(doc, "base", "Streets")).toBeNull();
  });

  it("ignores a non-folder node, another role and another name", () => {
    let doc = defaultDoc([]);
    doc = createBranch(doc, "folder", "folder:overlay:roads", "Roads", "overlay");
    doc = {
      ...doc,
      nodes: {
        ...doc.nodes,
        "layer:a": { kind: ORDER_KIND.LAYER, parent: null, rank: "b0" },
      },
    };
    // The layer node is skipped, the folder still resolves.
    expect(folderKeyByName(doc, "overlay", "Roads")).toBe("folder:overlay:roads");
    // Role and name both scope the match.
    expect(folderKeyByName(doc, "base", "Roads")).toBeNull();
    expect(folderKeyByName(doc, "overlay", "Water")).toBeNull();
    // A folder-prefixed reference that is not in the doc resolves to null.
    expect(folderKeyOfRef(doc, "overlay", "folder:overlay:missing")).toBeNull();
    // A malformed branch without a name is still matched by the empty name.
    doc = {
      ...doc,
      nodes: {
        ...doc.nodes,
        "folder:overlay:nameless": {
          kind: ORDER_KIND.FOLDER,
          parent: null,
          rank: "c0",
          role: "overlay",
        },
      },
    };
    expect(folderKeyByName(doc, "overlay", "")).toBe("folder:overlay:nameless");
  });

  it("allocates a free key with a deterministic suffix", () => {
    let doc = defaultDoc([]);
    doc = createBranch(
      doc,
      "folder",
      folderDocKey("overlay", "roads"),
      "Streets",
      "overlay",
    );
    expect(freeFolderDocKey(doc, "overlay", "roads")).toBe("folder:overlay:roads#2");
    doc = createBranch(doc, "folder", "folder:overlay:roads#2", "other", "overlay");
    expect(freeFolderDocKey(doc, "overlay", "roads")).toBe("folder:overlay:roads#3");
  });
});
