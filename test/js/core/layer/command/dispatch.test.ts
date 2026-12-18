// test/js/core/layer/command/dispatch.test.ts — the typed command dispatch funnel and its zero-behavior contract.
import { describe, expect, it } from "vitest";
import {
  type ApplyPorts,
  type Command,
  type LayerRecord,
  type OrderDoc,
  dispatchCommand,
} from "#core/layer/index.js";
import type { OrderView } from "#core/layer/resolve/view.js";

const layers = [{ id: "a", role: "overlay", name: "a" }] as unknown as LayerRecord[];

const doc = (): OrderDoc =>
  ({
    nodes: {
      "layer:a": { kind: "layer", rank: "a0", parent: null },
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

const STEPS = [
  "assign",
  "version",
  "commit",
  "normalizeGroups",
  "persist",
  "rebuild",
  "publish",
];

describe("dispatchCommand", () => {
  it("runs the apply pipeline once with a typed command", () => {
    const current = doc();
    const next = doc();
    const { p, calls } = ports(current);
    const outcome = dispatchCommand(
      { type: "reapply", doc: next, opts: { persist: true } },
      p,
    );
    expect(outcome.ok).toBe(true);
    expect(calls).toEqual(STEPS);
  });

  it("rejects an unknown command type before any port runs", () => {
    const current = doc();
    const { p, calls } = ports(current);
    const legacy = {
      type: "legacy-not-in-vocabulary",
      doc: current,
      opts: { persist: true, force: true },
    } as unknown as Command;
    expect(dispatchCommand(legacy, p)).toEqual({
      ok: false,
      reason: "commandRejection.unknownType",
    });
    expect(calls).toEqual([]);
  });

  it("rejects a command carrying an invalid order doc", () => {
    const current = doc();
    const { p, calls } = ports(current);
    const invalid = {
      type: "reapply",
      doc: { nodes: "not-a-node-map" },
      opts: { persist: true },
    } as unknown as Command;
    expect(dispatchCommand(invalid, p)).toEqual({
      ok: false,
      reason: "commandRejection.invalidDoc",
    });
    expect(calls).toEqual([]);
  });

  it("rejects an invalid persist option", () => {
    const current = doc();
    const { p, calls } = ports(current);
    const invalid = {
      type: "reapply",
      doc: current,
      opts: { persist: "sometimes" },
    } as unknown as Command;
    expect(dispatchCommand(invalid, p)).toEqual({
      ok: false,
      reason: "commandRejection.invalidPersist",
    });
    expect(calls).toEqual([]);
  });

  it("reports a same-reference no-op as an ok outcome with no result", () => {
    const current = doc();
    const { p, calls } = ports(current);
    expect(
      dispatchCommand({ type: "reapply", doc: current, opts: { persist: true } }, p),
    ).toEqual({ ok: true, result: null });
    expect(calls).toEqual([]);
  });
});
