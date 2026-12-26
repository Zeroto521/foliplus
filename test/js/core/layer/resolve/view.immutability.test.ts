// test/js/core/layer/resolve/view.immutability.test.ts - the resolved View is
// readonly by type and frozen where it is immutable; the panel-refresh slot
// stays the one writable field.
import { describe, expect, it } from "vitest";
import {
  type LayerDeclaration,
  type LayerRecord,
  ORDER_KIND,
  type OrderView,
  defaultDoc,
  resolveOrderView,
  withAggregates,
} from "#core/layer/index.js";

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
    for (const entry of view.entries.overlay) {
      expect(Object.isFrozen(entry)).toBe(true);
      // LayerRecord stays registry-owned: freezing the projection never deep-freezes it.
      if (entry.kind === ORDER_KIND.LAYER) {
        expect(Object.isFrozen(entry.layer)).toBe(false);
      }
    }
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
    withAggregates(view, () => true);
    expect(view.aggregates).not.toBe(before);
    expect(view.aggregates.get("overlay")?.total).toBe(2);
    expect(view.aggregates.get("base")?.total).toBe(1);
  });

  it("V5: a fresh doc with a different insertion order resolves in its own order", () => {
    // The declIndex cache keys on doc identity: a NEW doc object (the only
    // shape production ever hands the resolver - commands always build one)
    // must not inherit the previous doc's declaration index. Same ranks,
    // opposite insertion order, opposite tie-break outcome.
    const registry = [info("a", "overlay"), info("b", "overlay")];
    const forward = resolveOrderView(
      defaultDoc([decl("a", "overlay"), decl("b", "overlay")]),
      registry,
    );
    const reversed = resolveOrderView(
      defaultDoc([decl("b", "overlay"), decl("a", "overlay")]),
      registry,
    );
    expect(forward.z).toEqual(["a", "b"]);
    expect(reversed.z).toEqual(["b", "a"]);
  });

  it("V6: aggregates is the only shell slot a refresh may replace", () => {
    const view = fixture();
    const rowsRef = view.rows;
    const entriesRef = view.entries;
    const zRef = view.z;
    withAggregates(view, () => false);
    expect(view.rows).toBe(rowsRef);
    expect(view.entries).toBe(entriesRef);
    expect(view.z).toBe(zRef);
    expect(view.aggregates.get("overlay")?.total).toBe(2);
  });
});
