// test/js/core/layer/command/apply.properties - the apply pipeline's invariants across every option shape.
//
// apply.test pins the happy path and the same-reference gate once. These are the
// properties that must hold for every option combination: the no-op gate runs
// before any port, a result and its effects agree, persist follows the option
// (and the auto change rule), force only bypasses the gate, and re-applying a
// result is a no-op. Each assertion carries its own teeth case, so a property
// that silently stops being exercised fails here.
import { describe, expect, it } from "vitest";
import {
  type ApplyPorts,
  type LayerRecord,
  type OrderDoc,
  applyOrder,
} from "#core/layer/index.js";
import type { OrderView } from "#core/layer/resolve/view.js";

const layers = [
  { id: "a", role: "overlay", name: "a" },
  { id: "b", role: "overlay", name: "b" },
] as unknown as LayerRecord[];

const doc = (): OrderDoc =>
  ({
    nodes: {
      "layer:a": { kind: "layer", rank: "a0", parent: null },
      "layer:b": { kind: "layer", rank: "a1", parent: null },
    },
  }) as unknown as OrderDoc;

const STEPS = [
  "assign",
  "version",
  "commit",
  "normalizeGroups",
  "persist",
  "rebuild",
  "publish",
] as const;

const ports = (current: OrderDoc) => {
  const calls: string[] = [];
  let committed: OrderView | null = null;
  const p: ApplyPorts = {
    current,
    layers,
    assign: () => calls.push("assign"),
    commit: view => {
      calls.push("commit");
      committed = view;
    },
    normalizeGroups: () => calls.push("normalizeGroups"),
    persist: () => calls.push("persist"),
    nextViewVersion: () => {
      calls.push("version");
      return 1;
    },
    hasViewChangedListeners: () => false,
    rebuild: () => calls.push("rebuild"),
    publish: () => calls.push("publish"),
  };
  return { p, calls, committed: () => committed };
};

describe("applyOrder properties", () => {
  it("P1: the no-op gate runs before every port (teeth: a changed doc runs them all)", () => {
    const current = doc();
    const noop = ports(current);
    expect(applyOrder(current, { persist: true }, noop.p)).toBeNull();
    expect(noop.calls).toEqual([]);
    // Teeth: the same port set records the full sequence once the doc changes,
    // so the empty array above is the gate, not a port that never records.
    const changed = ports(current);
    expect(applyOrder(doc(), { persist: true }, changed.p)).not.toBeNull();
    expect(changed.calls).toEqual([...STEPS]);
  });

  it("P2: a result and its effects agree - null iff no port ran", () => {
    for (const opts of [
      { persist: true },
      { persist: false },
      { persist: "auto" },
      { persist: true, force: true },
    ] as const) {
      const current = doc();
      const { p, calls } = ports(current);
      const result = applyOrder(current, opts, p);
      expect(result === null, JSON.stringify(opts)).toBe(calls.length === 0);
    }
  });

  it("P3: persist follows the option, and auto persists only a changed doc", () => {
    const on = ports(doc());
    applyOrder(doc(), { persist: true }, on.p);
    expect(on.calls).toContain("persist");

    const off = ports(doc());
    applyOrder(doc(), { persist: false }, off.p);
    expect(off.calls).not.toContain("persist");

    const autoChanged = ports(doc());
    applyOrder(doc(), { persist: "auto" }, autoChanged.p);
    expect(autoChanged.calls).toContain("persist");

    // force bypasses the gate but not the auto rule: the doc did not change.
    const autoForced = ports(doc());
    const same = autoForced.p.current;
    applyOrder(same, { persist: "auto", force: true }, autoForced.p);
    expect(autoForced.calls).not.toContain("persist");
    expect(autoForced.calls).toContain("publish");
  });

  it("P4: force runs the full sequence and skips no step", () => {
    const current = doc();
    const { p, calls } = ports(current);
    applyOrder(current, { persist: true, force: true }, p);
    expect(calls).toEqual([...STEPS]);
  });

  it("P5: applying the result again is a no-op", () => {
    const first = ports(doc());
    const result = applyOrder(doc(), { persist: true }, first.p)!;
    expect(result).not.toBeNull();
    const again = ports(result.doc);
    expect(applyOrder(result.doc, { persist: true }, again.p)).toBeNull();
    expect(again.calls).toEqual([]);
  });
});
