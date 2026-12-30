// test/js/core/layer/resolve/view.immutability.test.ts - the resolved View is
// readonly by type and frozen where it is immutable; the panel-refresh slot
// stays the one writable field.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  type LayerDeclaration,
  type LayerRecord,
  ORDER_KIND,
  type OrderView,
  childrenOf,
  defaultDoc,
  refreshAggregates,
  resolveOrderView,
} from "#core/layer/index.js";

/** The one freeze point lives in the resolve adapter. */
const VIEW_PATH = "foliplus/js/core/layer/resolve/view.ts";

const decl = (
  id: string,
  role: "base" | "overlay",
  folder?: string | null,
): LayerDeclaration => ({ id, role, folder: folder ?? null });

const info = (id: string, role: "base" | "overlay"): LayerRecord =>
  ({ id, role, opacity: 1 }) as LayerRecord;

const fixture = (): OrderView =>
  resolveOrderView(
    defaultDoc([
      decl("a", "overlay"),
      decl("b", "overlay", "Roads"),
      decl("c", "base"),
    ]),
    [info("a", "overlay"), info("b", "overlay"), info("c", "base")],
  );

/** Every frozen half of one resolve, asserted against one View. The shell and
 *  the aggregates table are the two intentional exceptions and stay unfrozen. */
const expectFrozenProjection = (view: OrderView): void => {
  expect(Object.isFrozen(view.z)).toBe(true);
  for (const role of ["overlay", "base"] as const) {
    expect(Object.isFrozen(view.rows[role])).toBe(true);
    expect(Object.isFrozen(view.entries[role])).toBe(true);
    for (const row of view.rows[role]) expect(Object.isFrozen(row)).toBe(true);
    for (const entry of view.entries[role]) {
      expect(Object.isFrozen(entry)).toBe(true);
      if (entry.kind === ORDER_KIND.LAYER) {
        // LayerRecord stays registry-owned: freezing the projection never
        // deep-freezes it.
        expect(Object.isFrozen(entry.layer)).toBe(false);
      } else {
        // A branch entry's member list is this projection's (frozen); its
        // LayerRecord elements still belong to the registry (unfrozen).
        expect(Object.isFrozen(entry.members)).toBe(true);
        for (const member of entry.members) expect(Object.isFrozen(member)).toBe(false);
      }
    }
  }
  expect(Object.isFrozen(view.resolved)).toBe(true);
  expect(Object.isFrozen(view.resolved.rows)).toBe(true);
  expect(Object.isFrozen(view.resolved.leaves)).toBe(true);
  expect(Object.isFrozen(view.resolved.branches)).toBe(true);
  for (const row of view.resolved.rows) expect(Object.isFrozen(row)).toBe(true);
  for (const branch of view.resolved.branches) {
    expect(Object.isFrozen(branch)).toBe(true);
    expect(Object.isFrozen(branch.children)).toBe(true);
  }
  // The folder mirror is owned by this resolve: every level is frozen.
  expect(Object.isFrozen(view.folderView)).toBe(true);
  expect(Object.isFrozen(view.folderView.folders)).toBe(true);
  for (const folder of view.folderView.folders) {
    expect(Object.isFrozen(folder)).toBe(true);
  }
  expect(Object.isFrozen(view.folderView.order)).toBe(true);
  for (const ordered of Object.values(view.folderView.order)) {
    expect(Object.isFrozen(ordered)).toBe(true);
  }
  expect(Object.isFrozen(view.folderView.members)).toBe(true);
  for (const member of Object.values(view.folderView.members)) {
    expect(Object.isFrozen(member)).toBe(true);
  }
  expect(Object.isFrozen(view.present)).toBe(true);
  // The other half is writable on purpose (#2121): the refresh replaces the
  // aggregates Map and the shell, so freezing them would break the contract.
  expect(Object.isFrozen(view)).toBe(false);
  expect(Object.isFrozen(view.aggregates)).toBe(false);
};

describe("resolved View immutability", () => {
  it("V1: the types reject writes to the immutable fields", () => {
    const view = fixture();
    // @ts-expect-error the projection arrays are readonly fields
    view.z = [];
    const row = view.rows.overlay[0];
    // The element is frozen at runtime too, so the type-level control asserts
    // both the rejected write and its TypeError.
    expect(() => {
      // @ts-expect-error one row field is readonly
      row.depth = 0;
    }).toThrow(TypeError);
    // @ts-expect-error the resolved engine view is a readonly field
    view.resolved = view.resolved;
  });

  it("V2: the immutable sub-structures are frozen", () => {
    const view = fixture();
    expect(Object.isFrozen(view.z)).toBe(true);
    expect(Object.isFrozen(view.rows.overlay)).toBe(true);
    expect(Object.isFrozen(view.entries.overlay)).toBe(true);
    expect(Object.isFrozen(view.resolved)).toBe(true);
    expect(Object.isFrozen(view.resolved.rows)).toBe(true);
    expect(Object.isFrozen(view.resolved.leaves)).toBe(true);
    expect(Object.isFrozen(view.resolved.branches)).toBe(true);
    // Element objects are frozen too: the arrays being frozen does not stop
    // a reader from rewriting a row in place. LayerRecord members are NOT frozen
    // (they belong to the registry, not to this projection).
    for (const row of view.resolved.rows) expect(Object.isFrozen(row)).toBe(true);
    for (const branch of view.resolved.branches) {
      expect(Object.isFrozen(branch)).toBe(true);
      expect(Object.isFrozen(branch.children)).toBe(true);
    }
    // The other half is writable on purpose (#2121): the refresh replaces the
    // aggregates Map and the shell, so freezing them would break the contract.
    expect(Object.isFrozen(view)).toBe(false);
    expect(Object.isFrozen(view.aggregates)).toBe(false);
    for (const row of view.rows.overlay) expect(Object.isFrozen(row)).toBe(true);
    let branchEntries = 0;
    for (const entry of view.entries.overlay) {
      expect(Object.isFrozen(entry)).toBe(true);
      // LayerRecord stays registry-owned: freezing the projection never deep-freezes it.
      if (entry.kind === ORDER_KIND.LAYER) {
        expect(Object.isFrozen(entry.layer)).toBe(false);
      } else {
        branchEntries += 1;
        // A branch entry's member list is this projection's, so the array is
        // frozen; its LayerRecord elements still belong to the registry and
        // stay unfrozen (P3-2165-B1-DECISION).
        expect(Object.isFrozen(entry.members)).toBe(true);
        for (const member of entry.members) {
          expect(Object.isFrozen(member)).toBe(false);
        }
      }
    }
    // The fixture carries one folder ("Roads"), so the branch arm above must
    // actually run rather than pass vacuously.
    expect(branchEntries).toBeGreaterThan(0);
  });

  it("V3: writing a frozen array throws and leaves it unchanged", () => {
    const view = fixture();
    const length = view.z.length;
    expect(() => (view.z as string[]).push("x")).toThrow(TypeError);
    expect(view.z).toHaveLength(length);
    const row = view.resolved.rows[0] as { depth: number };
    const depth = row.depth;
    expect(() => {
      row.depth = depth + 1;
    }).toThrow(TypeError);
    expect(row.depth).toBe(depth);
  });

  it("V4: the one writable slot still refreshes on panelVersion", () => {
    const view = fixture();
    const before = view.aggregates;
    refreshAggregates(view, () => true);
    expect(view.aggregates).not.toBe(before);
    expect(view.aggregates.get("overlay")?.total).toBe(2);
    expect(view.aggregates.get("base")?.total).toBe(1);
  });

  it("V5: the declaration tie-break follows each doc's own insertion order", () => {
    // The declIndex cache keys on doc identity. With EQUAL ranks the
    // declaration index is the only tie-break before the id fallback, so
    // an insertion order that disagrees with name order discriminates a
    // per-doc index from a constant one: a name-sorted (or cross-doc
    // shared) index would order b before a in `reversed` and fail here,
    // while the real per-doc index follows insertion. (A defaultDoc
    // end-to-end resolve cannot discriminate this: its scan order plus
    // the stable sort mask a broken index - which is why this drives
    // childrenOf, the exact seam byRank's fallback serves.)
    const node = (_id: string) => ({
      kind: ORDER_KIND.LAYER,
      parent: null,
      rank: "a0",
    });
    const forward = { nodes: { "layer:a": node("a"), "layer:b": node("b") } };
    const reversed = { nodes: { "layer:b": node("b"), "layer:a": node("a") } };
    expect(childrenOf(forward, null)).toEqual(["layer:a", "layer:b"]);
    expect(childrenOf(reversed, null)).toEqual(["layer:b", "layer:a"]);
  });

  it("V6: aggregates is the only shell slot a refresh may replace", () => {
    const view = fixture();
    const rowsRef = view.rows;
    const entriesRef = view.entries;
    const zRef = view.z;
    refreshAggregates(view, () => false);
    expect(view.rows).toBe(rowsRef);
    expect(view.entries).toBe(entriesRef);
    expect(view.z).toBe(zRef);
    expect(view.aggregates.get("overlay")?.total).toBe(2);
  });

  it("V7: freezeResolved is the one freeze point, called once from parse", () => {
    const src = readFileSync(resolve(process.cwd(), VIEW_PATH), "utf8");
    // One definition, one call site, and the call hands the frozen view back.
    expect(src.match(/const freezeResolved\s*=/g)).toHaveLength(1);
    expect(src.match(/freezeResolved\(/g)).toHaveLength(1);
    expect(src).toMatch(/return freezeResolved\(view\)/);
    // The one writable-slot exception is stated next to the freeze, so a new
    // writable shell slot cannot be added silently.
    expect(src).toMatch(/one writable slot|one shell exception/i);
  });

  it("V8: the freeze property holds for every generated shape", () => {
    // Edge and mixed compositions: empty, a single root of each role, one
    // folder, two folders with a shared role, and a root+base+folder mix. The
    // freeze set must not depend on any one shape, so every generated View is
    // checked against the same full-frozen predicate.
    const shapes: readonly (readonly LayerDeclaration[])[] = [
      [],
      [decl("a", "overlay")],
      [decl("a", "base")],
      [decl("a", "overlay"), decl("b", "overlay", "Roads")],
      [decl("a", "overlay", "Roads"), decl("b", "overlay", "Roads"), decl("c", "base")],
      [
        decl("a", "overlay", "F1"),
        decl("b", "overlay", "F1"),
        decl("c", "overlay", "F2"),
        decl("d", "base", "G1"),
        decl("e", "overlay"),
        decl("f", "base"),
      ],
    ];
    for (const decls of shapes) {
      const registry = decls.map(d => info(d.id, d.role));
      expectFrozenProjection(resolveOrderView(defaultDoc(decls), registry));
    }
  });
});
