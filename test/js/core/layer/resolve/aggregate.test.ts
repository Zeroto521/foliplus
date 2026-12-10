// test/js/core/layer/resolve/aggregate.test.ts — role counts from resolved entries.
import { describe, expect, it } from "vitest";
import {
  type LayerInfo,
  ORDER_KIND,
  type OrderView,
  buildRoleAggregates,
} from "#core/layer/index.js";

const info = (id: string): LayerInfo =>
  ({ id, opacity: 1, role: "overlay" }) as LayerInfo;

const view = {
  entries: {
    overlay: [
      { kind: ORDER_KIND.LAYER, layer: info("a") },
      {
        kind: ORDER_KIND.FOLDER,
        key: "folder:overlay:roads",
        name: "Roads",
        depth: 1,
        members: [info("x"), info("y")],
      },
    ],
    base: [],
  },
} as unknown as OrderView;

describe("buildRoleAggregates", () => {
  it("counts role members and folder members from the resolved entries", () => {
    const tables = buildRoleAggregates(view, id => id !== "y");
    const overlay = tables.get("overlay")!;
    expect(overlay.total).toBe(3);
    expect(overlay.on).toBe(2);
    expect(overlay.folders.get("roads")).toEqual({ total: 2, on: 1 });
    expect(tables.get("base")).toBeUndefined();
  });

  it("a group has no folder identity: its members count in their own role", () => {
    const grouped = {
      entries: {
        overlay: [
          {
            kind: ORDER_KIND.GROUP,
            key: "group:container",
            name: "Container",
            depth: 1,
            members: [{ ...info("g"), role: "base" }],
          },
        ],
        base: [],
      },
    } as unknown as OrderView;
    const tables = buildRoleAggregates(grouped, () => true);
    expect(tables.get("overlay")).toBeUndefined();
    expect(tables.get("base")?.total).toBe(1);
    expect(tables.get("base")?.folders.size).toBe(0);
  });

  it("a missing role bucket contributes no entries", () => {
    const half = {
      entries: {
        overlay: [{ kind: ORDER_KIND.LAYER, layer: info("a") }],
      },
    } as unknown as OrderView;
    const tables = buildRoleAggregates(half, () => true);
    expect(tables.get("overlay")?.total).toBe(1);
    expect(tables.get("base")).toBeUndefined();
  });

  it("a group row repeated in both role buckets counts its member once", () => {
    const member = { ...info("g"), role: "base" };
    const group = {
      kind: ORDER_KIND.GROUP,
      key: "group:container",
      name: "Container",
      depth: 1,
      members: [member],
    };
    const both = {
      entries: { overlay: [group], base: [group] },
    } as unknown as OrderView;
    const tables = buildRoleAggregates(both, () => true);
    expect(tables.get("overlay")).toBeUndefined();
    expect(tables.get("base")?.total).toBe(1);
    expect(tables.get("base")?.on).toBe(1);
  });

  it("gives a role with no entries an empty table on demand", () => {
    const empty = { entries: { overlay: [], base: [] } } as unknown as OrderView;
    const table = buildRoleAggregates(empty, () => true).get("base");
    expect(table?.total ?? 0).toBe(0);
    expect(table?.on ?? 0).toBe(0);
    expect(table?.folders.size ?? 0).toBe(0);
  });
});
