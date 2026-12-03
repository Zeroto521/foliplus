// test/js/core/layer/command/command.test.ts — the typed command dispatch funnel and its zero-behavior contract.
import { describe, expect, it } from "vitest";
import {
  type ApplyPorts,
  type Command,
  type LayerInfo,
  type OrderDoc,
  type OrderView,
  dispatchCommand,
} from "#core/layer/index.js";

const layers = [{ id: "a", role: "overlay", name: "a" }] as unknown as LayerInfo[];

const doc = (): OrderDoc =>
  ({
    nodes: {
      "layer:a": { kind: "layer", rank: "a0", hidden: false },
    },
  }) as unknown as OrderDoc;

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
    rebuild: () => calls.push("rebuild"),
    publish: () => calls.push("publish"),
  };
  return { p, calls, committed: () => committed };
};

const STEPS = ["assign", "commit", "normalizeGroups", "persist", "rebuild", "publish"];

describe("dispatchCommand", () => {
  it("runs the apply pipeline once with a typed command", () => {
    const current = doc();
    const next = doc();
    const { p, calls } = ports(current);
    dispatchCommand({ type: "reapply", doc: next, opts: { persist: true } }, p);
    expect(calls).toEqual(STEPS);
  });

  it("force replays even when the command carries the current doc", () => {
    const current = doc();
    const { p, calls } = ports(current);
    dispatchCommand(
      { type: "reset", doc: current, opts: { persist: true, force: true } },
      p,
    );
    expect(calls).toEqual(STEPS);
  });

  it("keeps validation observational so legacy stub callers stay green", () => {
    const current = doc();
    const { p, calls } = ports(current);
    const legacy = {
      type: "legacy-not-in-vocabulary",
      doc: current,
      opts: { persist: true, force: true },
    } as unknown as Command;
    expect(() => dispatchCommand(legacy, p)).not.toThrow();
    expect(calls).toEqual(STEPS);
  });
});
