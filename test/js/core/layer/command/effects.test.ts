// test/js/core/layer/command/effects.test.ts — the ordered effect handler table.
import { describe, expect, it, vi } from "vitest";
import { runEffects } from "#core/layer/command/effects.js";
import type { ApplyPorts, LayerInfo, OrderDoc, OrderView } from "#core/layer/index.js";

const layers = [{ id: "a", role: "overlay", name: "a" }] as unknown as LayerInfo[];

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

describe("runEffects", () => {
  it("runs assign, resolve, commit, normalize, persist, rebuild, publish", () => {
    const { p, calls } = ports();
    const view = { rows: {}, z: ["z"] } as unknown as OrderView;
    const resolve = vi.fn(() => {
      calls.push("resolve");
      return view;
    });
    const got = runEffects({ next: doc(), opts: { persist: true }, ports: p, resolve });
    expect(got).toBe(view);
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(calls).toEqual([
      "assign",
      "resolve",
      "commit",
      "normalizeGroups",
      "persist",
      "rebuild",
      "publish",
    ]);
  });

  it("skips only persist when opts.persist is false", () => {
    const { p, calls } = ports();
    const view = { rows: {}, z: [] } as unknown as OrderView;
    runEffects({
      next: doc(),
      opts: { persist: false },
      ports: p,
      resolve: () => {
        calls.push("resolve");
        return view;
      },
    });
    expect(calls).toEqual([
      "assign",
      "resolve",
      "commit",
      "normalizeGroups",
      "rebuild",
      "publish",
    ]);
  });
});
