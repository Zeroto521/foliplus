// test/js/core/layer/resolve/view.immutability.test.ts - the resolved View is
// readonly by type and frozen where it is immutable; the panel-refresh slot
// stays the one writable field.
import { describe, expect, it } from "vitest";
import {
  type LayerDeclaration,
  type LayerInfo,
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

const info = (id: string, role: "base" | "overlay"): LayerInfo =>
  ({ id, role, opacity: 1 }) as LayerInfo;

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
    // @ts-expect-error one row field is readonly
    row.depth = 0;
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
    for (const branch of view.resolved.branches) {
      expect(Object.isFrozen(branch.children)).toBe(true);
    }
  });

  it("V3: writing a frozen array throws and leaves it unchanged", () => {
    const view = fixture();
    const length = view.z.length;
    expect(() => (view.z as string[]).push("x")).toThrow(TypeError);
    expect(view.z).toHaveLength(length);
  });

  it("V4: the one writable slot still refreshes on panelVersion", () => {
    const view = fixture();
    const before = view.aggregates;
    withAggregates(view, () => true);
    expect(view.aggregates).not.toBe(before);
    expect(view.aggregates.get("overlay")?.total).toBe(2);
    expect(view.aggregates.get("base")?.total).toBe(1);
  });
});
