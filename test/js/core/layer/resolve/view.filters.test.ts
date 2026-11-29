// test/js/core/layer/resolve/view.filters.test.ts — role-projection edge paths.
//
// Pins the partial branches in projectRows / projectBlocks / resolveOrderView /
// projectOrderKey that the aggregate scenario suite reaches only on one side:
// the empty-branch short-circuits, the empty-folder role carry-over, the
// parent-filter that separates a root layer from a folder member, and the
// blockRoles membership that drives the per-role row order.
import { describe, expect, it } from "vitest";
import {
  type LayerInfo,
  ORDER_KIND,
  type OrderDoc,
  projectBlocks,
  projectRows,
  resolveOrderView,
  resolveView,
} from "#core/layer/index.js";

const info = (id: string, role: "base" | "overlay"): LayerInfo =>
  ({
    id,
    name: id,
    authorName: id,
    layer: null,
    kind: "tile",
    carrier: { layer: null },
    role,
    show: true,
    paneName: null,
    paneSpecs: [],
    iconSvg: null,
    type: null,
  }) as LayerInfo;

const present = (doc: OrderDoc) => (key: string) => key in doc.nodes;

const folder = (
  key: string,
  name: string,
  rank: string,
  role: "base" | "overlay",
): OrderDoc["nodes"][string] => ({
  kind: ORDER_KIND.FOLDER,
  parent: null,
  rank,
  name,
  role,
});

const layer = (parent: string | null, rank: string): OrderDoc["nodes"][string] => ({
  kind: ORDER_KIND.LAYER,
  parent,
  rank,
});

describe("projectRows role filter", () => {
  it("keeps a branch whose children include one row of the role", () => {
    const d: OrderDoc = {
      nodes: {
        "folder:overlay:f": folder("folder:overlay:f", "F", "a0", "overlay"),
        "layer:x": layer("folder:overlay:f", "a0"),
        "layer:y": layer("folder:overlay:f", "a1"),
      },
    };
    const roleOf = (id: string) => (id === "x" || id === "y" ? "overlay" : null);
    const rows = projectRows(resolveView(d, present(d)), roleOf, "overlay");
    // Both leaves and the branch header land in the role's row list.
    expect(rows.map(r => r.key)).toEqual(["folder:overlay:f", "layer:x", "layer:y"]);
  });

  it("drops a branch whose children are all the other role", () => {
    const d: OrderDoc = {
      nodes: {
        "folder:overlay:f": folder("folder:overlay:f", "F", "a0", "overlay"),
        "layer:x": layer("folder:overlay:f", "a0"),
      },
    };
    const roleOf = (id: string) => (id === "x" ? "overlay" : null);
    // Base rows: the folder has no base members, so the header does not appear.
    const rows = projectRows(resolveView(d, present(d)), roleOf, "base");
    expect(rows).toEqual([]);
  });

  it("drops a leaf whose role differs from the requested one", () => {
    const d: OrderDoc = {
      nodes: {
        "layer:a": layer(null, "a0"),
        "layer:b": layer(null, "a1"),
      },
    };
    const roleOf = (id: string) =>
      id === "a" ? "overlay" : id === "b" ? "base" : null;
    const overlays = projectRows(resolveView(d, present(d)), roleOf, "overlay");
    expect(overlays.map(r => r.key)).toEqual(["layer:a"]);
    const bases = projectRows(resolveView(d, present(d)), roleOf, "base");
    expect(bases.map(r => r.key)).toEqual(["layer:b"]);
  });
});

describe("projectBlocks empty-branch short-circuits", () => {
  it("skips a branch whose members are all the other role", () => {
    // The members.length === 0 short-circuit: a folder whose live members are
    // all the other role does not appear in the requested role's blocks.
    const d: OrderDoc = {
      nodes: {
        "folder:overlay:f": folder("folder:overlay:f", "F", "a0", "overlay"),
        "layer:x": layer("folder:overlay:f", "a0"),
      },
    };
    const registry = [info("x", "overlay")];
    const blocks = projectBlocks(resolveView(d, present(d)), registry, "base");
    expect(blocks).toEqual([]);
  });

  it("emits one block per live member alongside the folder block", () => {
    // A folder block carries its live members; each member is ALSO emitted as
    // its own layer block (the panel reads both shapes).
    const d: OrderDoc = {
      nodes: {
        "folder:overlay:f": folder("folder:overlay:f", "F", "a0", "overlay"),
        "layer:x": layer("folder:overlay:f", "a0"),
        "layer:y": layer("folder:overlay:f", "a1"),
      },
    };
    const registry = [info("x", "overlay"), info("y", "overlay")];
    const blocks = projectBlocks(resolveView(d, present(d)), registry, "overlay");
    const folderBlock = blocks.find(b => "members" in b);
    expect(folderBlock).toBeDefined();
    expect(
      folderBlock && "members" in folderBlock ? folderBlock.members.map(m => m.id) : [],
    ).toEqual(["x", "y"]);
    // Two layer blocks, one per live member.
    const layerBlocks = blocks.filter(b => b.kind === ORDER_KIND.LAYER);
    expect(layerBlocks.map(b => b.layer.id)).toEqual(["x", "y"]);
  });

  it("emits a block per root layer when there are no folders", () => {
    const d: OrderDoc = {
      nodes: {
        "layer:a": layer(null, "a0"),
        "layer:b": layer(null, "a1"),
      },
    };
    const registry = [info("a", "overlay"), info("b", "overlay")];
    const blocks = projectBlocks(resolveView(d, present(d)), registry, "overlay");
    expect(blocks.map(b => (b.kind === ORDER_KIND.LAYER ? b.layer.id : b.key))).toEqual(
      ["a", "b"],
    );
  });

  it("skips a root layer whose role differs from the requested one", () => {
    const d: OrderDoc = {
      nodes: {
        "layer:a": layer(null, "a0"),
        "layer:b": layer(null, "a1"),
      },
    };
    const registry = [info("a", "overlay"), info("b", "base")];
    const overlays = projectBlocks(resolveView(d, present(d)), registry, "overlay");
    expect(
      overlays.map(b => (b.kind === ORDER_KIND.LAYER ? b.layer.id : b.key)),
    ).toEqual(["a"]);
  });
});

describe("resolveOrderView role partitions", () => {
  it("separates a root layer from a folder member with the same role", () => {
    // The parent filter (parent !== null) is what keeps a folder member from
    // also appearing as a root entry — without it a drop after the folder
    // resolves to the member row instead of the tail.
    const d: OrderDoc = {
      nodes: {
        "layer:a": layer(null, "a0"),
        "folder:overlay:f": folder("folder:overlay:f", "F", "a1", "overlay"),
        "layer:x": layer("folder:overlay:f", "a0"),
      },
    };
    const registry = [info("a", "overlay"), info("x", "overlay")];
    const view = resolveOrderView(d, present(d), registry);
    // The root layer a appears once in rows.overlay; the member x appears only
    // inside the folder entry's members, not as a separate row.
    expect(view.rows.overlay.map(r => r.key)).toEqual(["layer:a", "folder:overlay:f"]);
    const folderEntry = view.entries.overlay.find(e => e.kind === ORDER_KIND.FOLDER);
    expect(
      folderEntry && folderEntry.kind === ORDER_KIND.FOLDER
        ? folderEntry.members.map(m => m.id)
        : [],
    ).toEqual(["x"]);
    // No root-level layer entry for x (it is a folder member).
    expect(
      view.entries.overlay.filter(
        e => e.kind === ORDER_KIND.LAYER && e.layer.id === "x",
      ),
    ).toEqual([]);
  });

  it("assigns an empty folder to its creation role, not to every role", () => {
    const d: OrderDoc = {
      nodes: {
        "folder:overlay:empty": folder(
          "folder:overlay:empty",
          "Empty",
          "a0",
          "overlay",
        ),
      },
    };
    const view = resolveOrderView(d, present(d), []);
    expect(view.rows.overlay.map(r => r.key)).toEqual(["folder:overlay:empty"]);
    expect(view.rows.base).toEqual([]);
    expect(view.entries.overlay.length).toBe(1);
    expect(view.entries.base).toEqual([]);
  });

  it("skips a present leaf whose role the registry no longer lists", () => {
    // The roleOf null-guard on line 191: a leaf that is in the doc but absent
    // from the registry is neither an overlay nor a base row.
    const d: OrderDoc = {
      nodes: { "layer:a": layer(null, "a0") },
    };
    const view = resolveOrderView(d, present(d), []);
    expect(view.rows.overlay).toEqual([]);
    expect(view.rows.base).toEqual([]);
    expect(view.entries.overlay).toEqual([]);
    expect(view.entries.base).toEqual([]);
  });

  it("groups a branch's members by role when both roles are present", () => {
    // A group (container layer) can carry members of both roles; the branch
    // header appears once per role. The observable contract the panel reads is
    // the rows partition (one row per role for the same branch key) and the z
    // ladder (overlays before base).
    const d: OrderDoc = {
      nodes: {
        "group:container": {
          kind: ORDER_KIND.GROUP,
          parent: null,
          rank: "a0",
          name: "G",
        },
        "layer:x": layer("group:container", "a0"),
        "layer:y": layer("group:container", "a1"),
      },
    };
    const registry = [info("x", "overlay"), info("y", "base")];
    const view = resolveOrderView(d, present(d), registry);
    expect(view.rows.overlay.map(r => r.key)).toEqual(["group:container"]);
    expect(view.rows.base.map(r => r.key)).toEqual(["group:container"]);
    expect(
      view.entries.overlay.map(e => ("members" in e ? e.key : e.layer.id)),
    ).toEqual(["group:container"]);
    expect(view.entries.base.map(e => ("members" in e ? e.key : e.layer.id))).toEqual([
      "group:container",
    ]);
    expect(view.z).toEqual(["x", "y"]);
  });
});
