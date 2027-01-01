// test/js/core/layer/resolve/aggregate.test.ts — role counts from resolved entries.
import { asDouble } from "#test/fixture.js";
import { describe, expect, it } from "vitest";
import {
  type LayerRecord,
  ORDER_KIND,
  type OrderView,
  buildRoleAggregates,
  refreshAggregates,
} from "#core/layer/index.js";
import { BUDGETS } from "#script/budget.mjs";

const info = (id: string): LayerRecord =>
  ({ id, opacity: 1, role: "overlay" }) as LayerRecord;

const view = asDouble<OrderView>({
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
});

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
    const grouped = asDouble<OrderView>({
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
    });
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
    } as OrderView;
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
    } as OrderView;
    const tables = buildRoleAggregates(both, () => true);
    expect(tables.get("overlay")).toBeUndefined();
    expect(tables.get("base")?.total).toBe(1);
    expect(tables.get("base")?.on).toBe(1);
  });

  it("gives a role with no entries an empty table on demand", () => {
    const empty = { entries: { overlay: [], base: [] } };
    const table = buildRoleAggregates(empty, () => true).get("base");
    expect(table?.total ?? 0).toBe(0);
    expect(table?.on ?? 0).toBe(0);
    expect(table?.folders.size ?? 0).toBe(0);
  });
});

describe("refreshAggregates", () => {
  it("refreshes the View's tables in place when the predicate changes", () => {
    const v = { ...view, aggregates: new Map() } as OrderView;
    expect(refreshAggregates(v, () => true)).toBe(v);
    expect(v.aggregates.get("overlay")!.total).toBe(3);
    expect(v.aggregates.get("overlay")!.on).toBe(3);

    expect(refreshAggregates(v, id => id !== "y")).toBe(v);
    expect(v.aggregates.get("overlay")!.on).toBe(2);
    expect(v.aggregates.get("overlay")!.folders.get("roads")).toEqual({
      total: 2,
      on: 1,
    });
  });

  /** Wall-clock budget for the 10k-entry role table. Measured 3.8 ms
   *  isolated; regression budget - an accidental per-row re-scan (O(n^2))
   *  would blow it by orders of magnitude. Update when the fixture size or the
   *  aggregate algorithm changes. */
  const AGGREGATE_10K_BUDGET_MS = BUDGETS.perf.aggregate10kMs;

  it("keeps the 10k-entry role table inside the resolve budget", () => {
    const entries = Array.from({ length: 10_000 }, (_, i) => ({
      kind: ORDER_KIND.LAYER,
      layer: info(`l${i}`),
    }));
    const big = { entries: { overlay: entries, base: [] } };
    const started = performance.now();
    const tables = buildRoleAggregates(big, () => true);
    const elapsed = performance.now() - started;
    console.info("aggregate 10k elapsed ms:", elapsed.toFixed(1));
    expect(tables.get("overlay")!.total).toBe(10_000);
    expect(elapsed).toBeLessThan(AGGREGATE_10K_BUDGET_MS);
  });
});
