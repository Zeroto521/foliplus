// test/js/core/layer/resolve/aggregate.test.ts — role counts from resolved entries.
import { describe, expect, it } from "vitest";
import { type LayerInfo, ORDER_KIND, type OrderView } from "#core/layer/index.js";
import { buildRoleAggregates } from "#core/layer/resolve/aggregate.js";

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

  it("gives a role with no entries an empty table on demand", () => {
    const empty = { entries: { overlay: [], base: [] } } as unknown as OrderView;
    const table = buildRoleAggregates(empty, () => true).get("base");
    expect(table?.total ?? 0).toBe(0);
    expect(table?.on ?? 0).toBe(0);
    expect(table?.folders.size ?? 0).toBe(0);
  });
});
