// test/js/core/layer/command/command.test.ts — command validation and the single dispatch entry.
import { describe, expect, it } from "vitest";
import { dispatchCommand } from "#core/layer/command/command.js";
import type { ApplyPorts, LayerInfo, OrderDoc } from "#core/layer/index.js";

const layers = [] as unknown as LayerInfo[];

const doc = (): OrderDoc =>
  ({ nodes: { "layer:a": { kind: "layer", rank: "a0" } } }) as unknown as OrderDoc;

const ports = () => {
  const calls: string[] = [];
  const p: ApplyPorts = {
    current: doc(),
    layers,
    assign: () => calls.push("assign"),
    commit: () => calls.push("commit"),
    normalizeGroups: () => calls.push("normalizeGroups"),
    persist: () => calls.push("persist"),
    rebuild: () => calls.push("rebuild"),
    publish: () => calls.push("publish"),
  };
  return { p, calls };
};

describe("dispatchCommand", () => {
  it("routes a typed command through the apply funnel", () => {
    const { p, calls } = ports();
    dispatchCommand({ type: "reapply", doc: doc(), opts: { persist: true } }, p);
    expect(calls).toEqual([
      "assign",
      "commit",
      "normalizeGroups",
      "persist",
      "rebuild",
      "publish",
    ]);
  });

  it("force keeps the same apply sequence on a same-reference doc", () => {
    const current = doc();
    const { p, calls } = ports();
    p.current = current;
    dispatchCommand(
      { type: "reset", doc: current, opts: { persist: false, force: true } },
      p,
    );
    expect(calls).toEqual([
      "assign",
      "commit",
      "normalizeGroups",
      "rebuild",
      "publish",
    ]);
  });
});
