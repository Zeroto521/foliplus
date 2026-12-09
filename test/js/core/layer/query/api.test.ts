// test/js/core/layer/query/api — facade delegation and no-bypass pins.
import { describe, expect, it, vi } from "vitest";
import { type Command, forwardDispatch, layerQueryOf } from "#core/layer/index.js";

const source = {
  view: () => ({ rows: [], version: 7 }),
  getLayer: () => ({ id: "a" }),
  intentVisible: () => false,
  extractPoints: () => [],
  getLayerPanes: () => ["overlayPane"],
  getLayersByType: () => [],
} as never;

describe("layerQueryOf", () => {
  it("delegates the read slots it owns", () => {
    const q = layerQueryOf(source);
    expect(q.view().version).toBe(7);
    expect(q.getLayer("a")).toEqual({ id: "a" });
    expect(q.intentVisible("a")).toBe(false);
    expect(q.getLayerPanes({} as never)).toEqual(["overlayPane"]);
  });

  it("keeps the lightweight stub's fallbacks for absent slots", () => {
    const q = layerQueryOf({} as never);
    expect(q.view()).toEqual({ rows: [], version: 0 });
    expect(q.getLayer("x")).toBeNull();
    expect(q.intentVisible("x")).toBe(true);
    expect(q.extractPoints("x")).toEqual([]);
    expect(q.getLayerPanes({} as never)).toEqual([]);
    expect(q.getLayersByType("x")).toEqual([]);
    expect(q.getFeatureCount("x")).toBeUndefined();
    expect(q.getStyle("x")).toBeNull();
    expect(() => q.forEachPoint("x", () => {})).not.toThrow();
  });
});

describe("forwardDispatch", () => {
  it("forwards the command verbatim and returns the funnel outcome", () => {
    const outcome = { ok: true, result: null } as const;
    const funnel = { applyCommand: vi.fn(() => outcome) };
    const cmd = {
      type: "reapply",
      doc: { nodes: {} },
      opts: { persist: false },
    } as Command;
    expect(forwardDispatch(cmd, funnel)).toEqual(outcome);
    expect(funnel.applyCommand).toHaveBeenCalledExactlyOnceWith(cmd);
  });
});
