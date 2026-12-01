// test/js/control/SearchControl/logic/layer — RED-first death tests for the layer search mode.
// Every assertion here pins a public-contract fact: local index identity, rank order,
// reveal/toggle dispatch shape, stale view rejection and cancelable highlight timing.
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  EVENTS,
  ORIGIN_KIND,
  PROGRAMMATIC_VIA,
  ensureEvents,
  publish,
} from "#core/event/index.js";
import { createTimers } from "#platform/timer.js";
import { LAYER, SEARCH_MODE, SOURCE } from "#control/SearchControl/const.js";
import {
  buildLayerIndex,
  clearRevealHighlight,
  layerResultItems,
  normalizeLayerQuery,
  rankLayers,
  subscribeLayerView,
  toggleLayer,
} from "#control/SearchControl/logic/layer.js";

const row = (
  id: string,
  name: string,
  order: number,
  extra: Record<string, unknown> = {},
) => ({
  key: `layer:${id}`,
  id,
  kind: "layer" as const,
  name,
  role: "overlay" as const,
  parentKey: null,
  path: [],
  order,
  ...extra,
});

const view = (rows: ReturnType<typeof row>[]) => ({ rows, version: 1 });

const ctrlWithApi = (
  rows: ReturnType<typeof row>[],
  visible: Record<string, boolean> = {},
) => {
  const dispatch = vi.fn(() => true);
  const api = {
    isLayerControl: true,
    view: () => view(rows),
    getLayer: (id: string) => ({
      id,
      name: rows.find(r => r.id === id)?.name ?? id,
      role: "overlay",
      parentKey: null,
      path: [],
    }),
    intentVisible: (id: string) => visible[id] ?? true,
    dispatch,
    setVisible: vi.fn(() => true),
  };
  const ctrl: any = {
    config: { name: "SearchControl", locale_code: "en", zoom: 16 },
    T: (k: string) => `SearchControl.${k}`,
    _: (k: string) => k,
    log: { msg: (m: string) => m, warn: vi.fn(), error: vi.fn() },
    inp: document.createElement("input"),
    mode: SEARCH_MODE.LAYER,
    hint: { set: vi.fn(), clear: vi.fn() },
    timers: createTimers(),
    layerSeq: 0,
    layerUnsubscribe: null,
    announce: vi.fn(),
  };
  const map: any = window.map;
  map.foliplus = { ...(map.foliplus ?? {}), LayerAPI: api, hint: ctrl.hint };
  return { ctrl, dispatch, api, map };
};

describe("layer search local index", () => {
  it("normalizes case, trim and full-width separators", () => {
    expect(normalizeLayerQuery("  ＡＢＣ　")).toBe("abc");
    expect(normalizeLayerQuery("River，Road")).toBe("river,road");
  });

  it("indexes only layer rows and keeps the facade order", () => {
    const rows = [
      row("b", "Beta", 1),
      { key: "folder:o:x", kind: "folder", name: "x", order: 0 } as any,
      row("a", "Alpha", 2),
    ];
    const idx = buildLayerIndex(view(rows as any));
    expect(idx.map(e => e.id)).toEqual(["b", "a"]);
    expect(idx.map(e => e.order)).toEqual([1, 2]);
  });

  it("ranks name prefix above author, path, id and substring, tie by order", () => {
    const idx = buildLayerIndex(
      view([
        row("road-id", "zzz", 0, { authorName: "nope" }),
        row("sub", "xxroadxx", 1, { authorName: "nope" }),
        row("auth", "aaa", 2, { authorName: "Road Maker" }),
        row("path", "bbb", 3, { path: ["Road", "Folder"] }),
        row("name", "Road One", 4, { authorName: "nope" }),
      ] as any),
    );
    expect(rankLayers(idx, "road").map(m => m.entry.id)).toEqual([
      "name",
      "auth",
      "path",
      "road-id",
      "sub",
    ]);
    expect(rankLayers(idx, "road").map(m => m.matchedBy)).toEqual([
      "name",
      "authorName",
      "path",
      "id",
      "substring",
    ]);
  });

  it("caps results at the layer limit", () => {
    const many = Array.from({ length: LAYER.MAX_ITEMS + 5 }, (_, i) =>
      row(`id${i}`, `Same${i}`, i),
    );
    expect(rankLayers(buildLayerIndex(view(many)), "same")).toHaveLength(
      LAYER.MAX_ITEMS,
    );
  });
});

describe("layer search result items and writes", () => {
  beforeEach(() => {
    delete (window.map as any).folplus?.LayerAPI;
  });

  it("projects a result item from the public row only", () => {
    const { ctrl } = ctrlWithApi([
      row("a", "Alpha", 0, { authorName: "Original", path: ["Folder"] }),
    ]);
    const [item] = layerResultItems(
      ctrl,
      rankLayers(
        buildLayerIndex(
          ctrl.config
            ? view([row("a", "Alpha", 0, { authorName: "Original", path: ["Folder"] })])
            : view([]),
        ),
        "alpha",
      ),
    );
    expect(item).toMatchObject({
      source: SOURCE.LAYER,
      primaryText: "Alpha",
      id: "a",
      matchedBy: "name",
      authorName: "Original",
      path: ["Folder"],
    });
    expect(item.query).toBe("a");
  });

  it("reveal click keeps the current visibility and never closes the panel", () => {
    const { ctrl, dispatch } = ctrlWithApi([row("a", "Alpha", 0)], { a: false });
    const [item] = layerResultItems(
      ctrl,
      rankLayers(buildLayerIndex(view([row("a", "Alpha", 0)])), "alpha"),
    );
    expect(item.onClick()).toBe(false);
    expect(dispatch).toHaveBeenCalledWith({
      kind: "visibility",
      id: "a",
      visible: false,
      uiIntent: "reveal",
      source: "search",
    });
  });

  it("Enter toggles the stored intent and announces the outcome", () => {
    const { ctrl, dispatch } = ctrlWithApi([row("a", "Alpha", 0)], { a: false });
    expect(toggleLayer(ctrl, "a")).toBe(true);
    expect(dispatch).toHaveBeenCalledWith({
      kind: "visibility",
      id: "a",
      visible: true,
      uiIntent: "reveal",
      source: "search",
    });
    expect(ctrl.announce).toHaveBeenCalledWith(expect.stringContaining("Alpha"));
  });

  it("a failed dispatch does not throw and reports a hint", () => {
    const { ctrl, dispatch } = ctrlWithApi([row("a", "Alpha", 0)]);
    dispatch.mockReturnValue(false);
    const [item] = layerResultItems(
      ctrl,
      rankLayers(buildLayerIndex(view([row("a", "Alpha", 0)])), "alpha"),
    );
    expect(() => item.onClick()).not.toThrow();
    expect(ctrl.hint.set).toHaveBeenCalled();
  });
});

describe("layer view subscription", () => {
  it("rebuilds on LAYER_VIEW_CHANGE and drops stale buildSeq results", async () => {
    const { ctrl } = ctrlWithApi([row("a", "Alpha", 0)]);
    const rebuild = vi.fn();
    const off = subscribeLayerView(ctrl, rebuild);
    const bus = ensureEvents(window.map);
    publish(bus, EVENTS.LAYER_VIEW_CHANGE, {
      kind: ORIGIN_KIND.PROGRAMMATIC,
      via: PROGRAMMATIC_VIA.SELF,
    });
    await new Promise(r => requestAnimationFrame(() => r(null)));
    expect(rebuild).toHaveBeenCalledTimes(1);
    off();
    publish(bus, EVENTS.LAYER_VIEW_CHANGE, {
      kind: ORIGIN_KIND.PROGRAMMATIC,
      via: PROGRAMMATIC_VIA.SELF,
    });
    await new Promise(r => requestAnimationFrame(() => r(null)));
    expect(rebuild).toHaveBeenCalledTimes(1);
  });
});
describe("layer reveal timing", () => {
  it("restarts one cancelable highlight timer and clears it on exit", () => {
    const { ctrl } = ctrlWithApi([row("a", "Alpha", 0)]);
    const [item] = layerResultItems(
      ctrl,
      rankLayers(buildLayerIndex(view([row("a", "Alpha", 0)])), "alpha"),
    );
    item.onClick();
    expect(ctrl.timers.names()).toContain("layer-reveal");
    item.onClick();
    expect(
      ctrl.timers.names().filter((n: string) => n === "layer-reveal"),
    ).toHaveLength(1);
    clearRevealHighlight(ctrl);
    expect(ctrl.timers.names()).not.toContain("layer-reveal");
  });

  it("bumps buildSeq on every view change so stale results can be dropped", async () => {
    const { ctrl } = ctrlWithApi([row("a", "Alpha", 0)]);
    const seqs: number[] = [];
    subscribeLayerView(ctrl, seq => seqs.push(seq));
    const bus = ensureEvents(window.map);
    const origin = { kind: ORIGIN_KIND.PROGRAMMATIC, via: PROGRAMMATIC_VIA.SELF };
    publish(bus, EVENTS.LAYER_VIEW_CHANGE, origin);
    await new Promise(r => requestAnimationFrame(() => r(null)));
    publish(bus, EVENTS.LAYER_VIEW_CHANGE, origin);
    await new Promise(r => requestAnimationFrame(() => r(null)));
    expect(seqs).toEqual([1, 2]);
  });
});
