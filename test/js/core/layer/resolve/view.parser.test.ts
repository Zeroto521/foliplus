// test/js/core/layer/resolve/view.parser.test.ts — one parse of an immutable
// input: the parser keeps no memo (the same doc+registry always re-projects to
// an equal, fresh View), and the two derived projections it owns — the folder
// mirror and the presence predicate — are frozen so a reader cannot rewrite
// them; a different registry snapshot yields a different present set.
import { asDouble } from "#test/fixture.js";
import { describe, expect, it } from "vitest";
import {
  type LayerDeclaration,
  type LayerRecord,
  ORDER_KIND,
  type OrderDoc,
  defaultDoc,
  isOrderDoc,
  resolveOrderView,
} from "#core/layer/index.js";

const decl = (
  id: string,
  role: "base" | "overlay",
  folder?: string | null,
): LayerDeclaration => ({ id, role, folder: folder ?? null });

// LayerRecord carries registry-only fields (members etc.); the view adapter only
// reads id/role, so the test fixture states that with the same cast the other
// resolve tests use.
const info = (id: string, role: "base" | "overlay"): LayerRecord =>
  asDouble<LayerRecord>({ id, role, members: { overlay1: [] } });

const fixture = (): OrderDoc =>
  defaultDoc([decl("a", "overlay"), decl("b", "base"), decl("c", "overlay", "Roads")]);

const registry = (ids: readonly string[]): LayerRecord[] =>
  ids.map(id => info(id, id === "b" ? "base" : "overlay"));

describe("ViewParser", () => {
  it("P1: parses the same input twice to equal views and keeps no memo", () => {
    const doc = fixture();
    const reg = registry(["a", "b", "c"]);
    const first = resolveOrderView(doc, reg);
    const second = resolveOrderView(doc, reg);
    // Equal projections, distinct identities: a memo would hand back the same
    // View (and the same frozen arrays), a parser that re-projects returns fresh
    // ones. `present` is a closure, so it is compared by behavior, not identity.
    expect(second).not.toBe(first);
    expect(second.z).toEqual(first.z);
    expect(second.z).not.toBe(first.z);
    expect(second.rows).toEqual(first.rows);
    expect(second.rows.overlay).not.toBe(first.rows.overlay);
    expect(second.entries).toEqual(first.entries);
    expect(second.folderView).toEqual(first.folderView);
    expect(second.resolved).toEqual(first.resolved);
    for (const key of Object.keys(doc.nodes)) {
      expect(second.present(key)).toBe(first.present(key));
    }
  });

  it("P2: deep-freezes the folder mirror and the presence predicate", () => {
    const view = resolveOrderView(fixture(), registry(["a", "b", "c"]));
    expect(Object.isFrozen(view.folderView)).toBe(true);
    expect(Object.isFrozen(view.present)).toBe(true);

    // Non-vacuity: the fixture must exercise every nested container below, or
    // a loop over an empty array would pass without pinning anything.
    expect(view.folderView.folders.length).toBeGreaterThan(0);
    const roleOrders = Object.values(view.folderView.order).filter(
      (keys): keys is readonly string[] => keys !== undefined,
    );
    expect(roleOrders.length).toBeGreaterThan(0);
    expect(Object.keys(view.folderView.members).length).toBeGreaterThan(0);
    const branchMemberLists = Object.values(view.entries)
      .flat()
      .flatMap(entry => (entry.kind === ORDER_KIND.LAYER ? [] : [entry.members]));
    expect(branchMemberLists.length).toBeGreaterThan(0);

    // One assertion per frozen container: removing any single inner freeze
    // reddens exactly the matching line.
    expect(Object.isFrozen(view.folderView.folders)).toBe(true);
    for (const folder of view.folderView.folders) {
      expect(Object.isFrozen(folder)).toBe(true);
    }
    expect(Object.isFrozen(view.folderView.order)).toBe(true);
    for (const keys of roleOrders) expect(Object.isFrozen(keys)).toBe(true);
    expect(Object.isFrozen(view.folderView.members)).toBe(true);
    for (const member of Object.values(view.folderView.members)) {
      expect(Object.isFrozen(member)).toBe(true);
    }
    for (const members of branchMemberLists) {
      expect(Object.isFrozen(members)).toBe(true);
    }
  });

  it("P3: re-derives presence from each registry snapshot instead of caching one", () => {
    const doc = fixture();
    const full = resolveOrderView(doc, registry(["a", "b", "c"]));
    const trimmed = resolveOrderView(doc, registry(["a"]));
    const presentOf = (view: typeof full): string[] =>
      Object.keys(doc.nodes).filter(key => view.present(key));
    expect(presentOf(full)).toHaveLength(3);
    expect(presentOf(trimmed)).toEqual(["layer:a"]);
    // The z ladder is the present projection too: one layer left, one slot.
    expect(full.z).toHaveLength(3);
    expect(trimmed.z).toEqual(["a"]);
  });

  it("P4: skips a layer whose registry role is unknown instead of crashing", () => {
    // A registry snapshot is runtime input: a malformed role must be dropped by
    // the role lookup, not leak a bogus role segment into rows/z.
    const reg = [
      asDouble<LayerRecord>({ id: "a", role: undefined }),
      info("b", "base"),
      info("c", "overlay"),
    ];
    const view = resolveOrderView(fixture(), reg);
    expect(view.z).toEqual(["c", "b"]);
    expect(view.rows.base.map(row => row.key)).toEqual(["layer:b"]);
  });

  it("P5: drops an empty group branch instead of fabricating a role segment", () => {
    // A structurally valid doc can still name layers the registry no longer
    // holds; a group has no role of its own, so its empty branch must project
    // nothing (a role-less container row would land in no segment and crash the
    // role-keyed table).
    const doc = {
      nodes: {
        "group:g": {
          kind: ORDER_KIND.GROUP,
          parent: null,
          rank: "a0",
          name: "G",
        },
        "layer:x": { kind: ORDER_KIND.LAYER, parent: "group:g", rank: "a0" },
      },
    } as unknown as OrderDoc;
    expect(isOrderDoc(doc)).toBe(true);
    const view = resolveOrderView(doc, []);
    expect(view.rows.overlay).toEqual([]);
    expect(view.rows.base).toEqual([]);
    expect(view.entries.overlay).toEqual([]);
    expect(view.entries.base).toEqual([]);
    expect(view.z).toEqual([]);
  });
});
