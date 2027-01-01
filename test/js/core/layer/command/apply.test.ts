// test/js/core/layer/command/apply.test.ts — the order-apply pipeline and its five-step port sequence.
import { asDouble } from "#test/fixture.js";
import { describe, expect, it } from "vitest";
import {
  type ApplyPorts,
  type LayerRecord,
  type OrderDoc,
  type OrderView,
  applyOrder,
} from "#core/layer/index.js";

const layers = [
  { id: "a", role: "overlay", name: "a" },
  { id: "b", role: "overlay", name: "b" },
  { id: "c", role: "base", name: "c" },
] as LayerRecord[];

const doc = (): OrderDoc =>
  asDouble<OrderDoc>({
    nodes: {
      "layer:a": { kind: "layer", rank: "a0", hidden: false },
      "layer:b": { kind: "layer", rank: "a1", hidden: false },
      "layer:c": { kind: "layer", rank: "a2", hidden: false },
    },
  });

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

describe("applyOrder", () => {
  it("runs all steps in the documented order", () => {
    const current = doc();
    const next = doc();
    const { p, calls } = ports(current);
    const result = applyOrder(next, { persistMode: true }, p)!;
    expect(result.doc).toBe(next);
    expect(calls).toEqual([
      "assign",
      "version",
      "commit",
      "normalizeGroups",
      "persist",
      "rebuild",
      "publish",
    ]);
  });

  it("returns null and calls no port for a same-reference no-op", () => {
    const current = doc();
    const { p, calls } = ports(current);
    expect(applyOrder(current, { persistMode: true }, p)).toBeNull();
    expect(calls).toEqual([]);
  });

  it("force runs all steps even on the same reference", () => {
    const current = doc();
    const { p, calls } = ports(current);
    expect(applyOrder(current, { persistMode: true, force: true }, p)).not.toBeNull();
    expect(calls).toEqual([
      "assign",
      "version",
      "commit",
      "normalizeGroups",
      "persist",
      "rebuild",
      "publish",
    ]);
  });

  it("an equal but new document is not a no-op: the reference is the contract", () => {
    // No deep compare by design: a port returning a fresh object with equal
    // content re-runs every step, so the port contract is "same reference
    // while unchanged" and `force` is the only replay hook.
    const current = doc();
    const equalCopy = doc();
    const { p, calls } = ports(current);
    expect(applyOrder(equalCopy, { persistMode: true }, p)).not.toBeNull();
    expect(calls[0]).toBe("assign");
  });

  it("skips persist but still publishes when persist is false", () => {
    const current = doc();
    const { p, calls } = ports(current);
    applyOrder(doc(), { persistMode: false }, p);
    expect(calls).toEqual([
      "assign",
      "version",
      "commit",
      "normalizeGroups",
      "rebuild",
      "publish",
    ]);
  });

  it("commits the same view whose folder view is exposed", () => {
    const current = doc();
    const { p, committed } = ports(current);
    const result = applyOrder(doc(), { persistMode: false }, p)!;
    expect(committed!()).toBe(result.view);
    expect(committed!()!.folderView).toBe(result.view.folderView);
  });
});
