// test/js/core/layer/resolve/view.filters.test.ts — role-projection edge paths.
//
// Pins the partial branches in projectRows / projectBlocks / resolveOrderView /
// projectOrderKey that the aggregate scenario suite reaches only on one side:
// the empty-branch short-circuits, the empty-folder role carry-over, the
// parent-filter that separates a root layer from a folder member, and the
// blockRoles membership that drives the per-role row order.
import { describe, expect, it } from "vitest";
import {
  LAYER_KIND,
  ORDER_KIND,
  type OrderDoc,
  resolveOrderView,
} from "#core/layer/index.js";
import type { LayerInfo } from "#core/layer/model/layer.js";

const info = (id: string, role: "base" | "overlay"): LayerInfo =>
  ({
    id,
    name: id,
    authorName: id,
    layer: null,
    kind: LAYER_KIND.TILE,
    carrier: { layer: null },
    role,
    show: true,
    paneName: null,
    paneSpecs: [],
    iconSvg: null,
    type: null,
  }) as LayerInfo;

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
    const view = resolveOrderView(d, registry);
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
    const view = resolveOrderView(d, []);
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
    const view = resolveOrderView(d, []);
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
    const view = resolveOrderView(d, registry);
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
