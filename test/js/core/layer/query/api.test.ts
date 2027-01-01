// test/js/core/layer/query/api — facade delegation and no-bypass pins.
import { asDouble } from "#test/core/fixture.js";
import { describe, expect, it, vi } from "vitest";
import { type Command, forwardDispatch, layerQueryOf } from "#core/layer/index.js";

const source = {
  view: () => ({ rows: [], version: 7 }),
  getLayer: () => ({ id: "a" }),
  getLayerPanes: () => ["overlayPane"],
  getFilterValue: () => ({ kind: "atom" }),
  getFilterSlot: () => ({ source: "generic" }),
  getFilterModel: () => ({ dimensions: [], filter: undefined, kept: 1, total: 2 }),
};

describe("layerQueryOf", () => {
  it("delegates the read slots it owns", () => {
    const q = layerQueryOf(asDouble<Parameters<typeof layerQueryOf>[0]>(source));
    expect(q.view().version).toBe(7);
    expect(q.getLayer("a")).toEqual({ id: "a" });
    expect(q.getLayerPanes("a")).toEqual(["overlayPane"]);
    expect(q.getFilterValue("a", "generic")).toEqual({ kind: "atom" });
    expect(q.getFilterSlot("a", "generic")).toEqual({ source: "generic" });
    expect(q.getFilterModel("a", "generic")).toEqual({
      dimensions: [],
      filter: undefined,
      kept: 1,
      total: 2,
    });
  });

  it("keeps the lightweight stub's fallbacks for absent slots", () => {
    const q = layerQueryOf({});
    expect(q.view()).toEqual({ rows: [], version: 0 });
    expect(q.getLayer("x")).toBeNull();
    expect(q.getLayerPanes("x")).toEqual([]);
    expect(q.getFeatureCount("x")).toBeNull();
    expect(q.getStyle("x")).toBeNull();
    expect(q.getPaint("x")).toBeNull();
    expect(q.getFilterValue("x", "generic")).toBeUndefined();
    expect(q.getFilterSlot("x", "generic")).toBeNull();
    expect(q.getFilterModel("x", "generic")).toBeNull();
    const walked: unknown[] = [];
    q.forEachFeature("x", feature => walked.push(feature));
    expect(walked).toEqual([]);
  });
});

describe("forwardDispatch", () => {
  it("forwards the command verbatim and returns the funnel outcome", () => {
    const outcome = { ok: true, result: null } as const;
    const funnel = { applyCommand: vi.fn(() => outcome) };
    const cmd = {
      kind: "reapply",
      doc: { nodes: {} },
      options: { persistMode: false },
    } as Command;
    expect(forwardDispatch(cmd, funnel)).toEqual(outcome);
    expect(funnel.applyCommand).toHaveBeenCalledExactlyOnceWith(cmd);
  });
});
