// test/js/control/SearchControl/logic/layer.kill — RED-first death tests for
// LAYER-mode wiring: identity-only index, stale-signal rejection, stub gating,
// one empty-state hint, reveal payload, translated fallback and hard reset.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTimers } from "#platform/timer.js";
import { SEARCH_MODE, SOURCE } from "#control/SearchControl/const.js";
import {
  applyLayerPlan,
  buildLayerIndex,
  layerResultItems,
  planLayerRebuild,
  rankLayers,
  resetLayerMode,
  resumeLayerMode,
  suspendLayerMode,
  toggleLayer,
} from "#control/SearchControl/logic/layer.js";

const row = (id: any, name: any, order: any, extra: any = {}) => ({
  key: `layer:${id}`,
  id,
  kind: "layer",
  name,
  role: "overlay",
  parentKey: null,
  path: [],
  order,
  ...extra,
});

const makeCtrl = (rows: any[], opts: any = {}): any => {
  const dispatch = vi.fn(() => opts.dispatchOk !== false);
  const getLayer = vi.fn(id => {
    const found = rows.find(r => r.id === id);
    return found
      ? { id, name: found.name, role: "overlay", parentKey: null, path: [] }
      : null;
  });
  const api: any = {
    isLayerControl: opts.stub !== true,
    // isRealLayerControl checks for a getter, not the self-reported flag.
    view: () => ({ rows, version: 1 }),
    getLayer,
    intentVisible: () => false,
    dispatch,
    setVisible: vi.fn(() => true),
  };
  if (opts.stub === true) api.layers = [];
  else Object.defineProperty(api, "layers", { get: () => rows });
  const ctrl = {
    config: { name: "SearchControl" },
    T: vi.fn(key => `T:${key}`),
    inp: Object.assign(document.createElement("input"), {
      value: opts.query ?? "",
    }),
    mode: SEARCH_MODE.LAYER,
    layerSeq: opts.seq ?? 0,
    layerUnsubscribe: null,
    timers: createTimers(),
    announce: vi.fn(),
    hint: { set: vi.fn(), clear: vi.fn() },
    panelWrap: null,
    ctrl: document.createElement("div"),
  };
  map.foliplus = { ...(map.foliplus ?? {}), LayerAPI: api, hint: ctrl.hint };
  return { ctrl, api, dispatch, getLayer };
};

const apply = (ctrl: any) =>
  applyLayerPlan(ctrl, planLayerRebuild(ctrl, ctrl.layerSeq));

beforeEach(() => {
  delete (window.map as any).folplus?.LayerAPI;
});
afterEach(() => {
  document.body.innerHTML = "";
});

describe("LAYER mode kill tests", () => {
  it("indexes layer identity only: folder rows and feature hits never match", () => {
    const { ctrl } = makeCtrl(
      [
        row("a", "Bridge", 1),
        {
          key: "folder:r:x",
          kind: "folder",
          name: "Bridge Folder",
          role: "overlay",
          parentKey: null,
          path: [],
          order: 0,
        },
      ],
      { query: "Bridge" },
    );
    apply(ctrl);
    expect(ctrl.currentItems.map((i: any) => i.id)).toEqual(["a"]);
    expect(ctrl.currentItems.every((i: any) => i.source === SOURCE.LAYER)).toBe(true);
    expect(map.foliplus.LayerAPI.dispatch).not.toHaveBeenCalled();
  });

  it("drops a stale view signal without reading or rendering", () => {
    const { ctrl, api } = makeCtrl([row("a", "Alpha", 0)], {
      seq: 5,
      query: "Alpha",
    });
    const viewSpy = vi.spyOn(api, "view");
    expect(planLayerRebuild(ctrl, 3)).toMatchObject({ kind: "stale" });
    expect(viewSpy).not.toHaveBeenCalled();
    expect(ctrl.layerSeq).toBe(5);
  });

  it("disables layer mode on the lightweight stub", () => {
    const { ctrl, dispatch } = makeCtrl([], { stub: true, query: "x" });
    expect(planLayerRebuild(ctrl, 0)).toMatchObject({ kind: "unavailable" });
    apply(ctrl);
    expect(ctrl.hint.set).toHaveBeenCalledWith(
      "SearchControl",
      "",
      "T:layer_need_control",
      expect.anything(),
    );
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("emits exactly one empty-state hint per no-result case", () => {
    const none = makeCtrl([], { query: "zzz" });
    apply(none.ctrl);
    expect(none.ctrl.hint.set).toHaveBeenCalledTimes(1);
    expect(none.ctrl.hint.set.mock.calls[0][2]).toBe("T:layer_no_match");
    const all = makeCtrl([], { query: "" });
    apply(all.ctrl);
    expect(all.ctrl.hint.set).toHaveBeenCalledTimes(1);
    expect(all.ctrl.hint.set.mock.calls[0][2]).toBe("T:layer_empty");
  });

  it("sends the reveal payload without toggling visibility", () => {
    const rows = [row("a", "Alpha", 0)];
    const { ctrl, dispatch } = makeCtrl(rows);
    const matches = rankLayers(buildLayerIndex({ rows, version: 1 } as any), "alpha");
    const [item] = layerResultItems(ctrl, matches);
    expect(item.onClick()).toBe(false);
    expect(dispatch).toHaveBeenCalledWith({
      kind: "visibility",
      id: "a",
      visible: false,
      uiIntent: "reveal",
      source: "search",
    });
  });

  it("translates the missing-API hint instead of leaking a raw key", () => {
    const { ctrl } = makeCtrl([]);
    expect(toggleLayer(ctrl, "a")).toBe(false);
    expect(ctrl.hint.set.mock.calls[0][2]).toBe("T:layer_need_control");
  });

  it("does not rebuild a closed panel until a fresh input resumes it", () => {
    const { ctrl } = makeCtrl([row("a", "Alpha", 0)], { query: "Alpha" });
    apply(ctrl);
    expect(ctrl.currentItems).toHaveLength(1);
    ctrl.timers.timeout("layer-search", () => {}, 100);
    suspendLayerMode(ctrl);
    expect(ctrl.timers.names()).toEqual([]);
    // A collapsed panel stays closed even when the view or a late debounce fires.
    expect(planLayerRebuild(ctrl, ctrl.layerSeq + 1)).toMatchObject({
      kind: "suspended",
    });
    apply(ctrl);
    expect(ctrl.currentItems).toHaveLength(1);
    resumeLayerMode(ctrl);
    expect(planLayerRebuild(ctrl, ctrl.layerSeq + 1).kind).toBe("results");
  });

  it("shows the more-layers hint only when matches exceed the cap", () => {
    const many = Array.from({ length: 12 }, (_, i) => row(`id${i}`, `Zeta${i}`, i));
    const { ctrl } = makeCtrl(many, { query: "nobody" });
    // 12 layers exist but none matches: the old index.length check hinted
    // "more layers" on an empty result set.
    expect(planLayerRebuild(ctrl, 0)).toMatchObject({ kind: "empty" });
    const few = makeCtrl(
      [row("one", "Unique", 0), row("two", "Other", 1), row("three", "Another", 2)],
      { query: "Unique" },
    );
    expect(planLayerRebuild(few.ctrl, 0)).toMatchObject({
      kind: "results",
      truncated: false,
    });
  });

  it("hard-resets subscription, timers and seq on mode exit", () => {
    const { ctrl } = makeCtrl([row("a", "Alpha", 0)]);
    const off = vi.fn();
    ctrl.layerUnsubscribe = off;
    ctrl.layerSeq = 7;
    ctrl.timers.timeout("layer-search", () => {}, 100);
    ctrl.timers.timeout("layer-reveal", () => {}, 1200);
    resetLayerMode(ctrl);
    expect(off).toHaveBeenCalledTimes(1);
    expect(ctrl.layerUnsubscribe).toBeNull();
    expect(ctrl.layerSeq).toBe(0);
    expect(ctrl.timers.names()).toEqual([]);
  });
});
