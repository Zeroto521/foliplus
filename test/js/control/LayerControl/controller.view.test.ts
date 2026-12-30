import { asDouble, asInvalidInput } from "#test/fixture.js";
import { initFixture } from "./ui/fixture.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { EVENTS, EVENT_POLICY, EVENT_POLICY_KIND } from "#core/event/index.js";
import {
  FILTER_SOURCE,
  type FilterSourceHost,
  type LayerCommand,
  ensureLayerApi,
} from "#core/layer/index.js";

const allStorage = (): string =>
  Array.from(
    { length: window.localStorage.length },
    (_, i) => window.localStorage.getItem(window.localStorage.key(i)!) ?? "",
  ).join("|");

const stubMap = (): any => ({
  foliplus: {},
  getContainer: () => ({ id: "stub-map" }),
  getPanes: () => ({ mapPane: document.createElement("div") }),
  getPane: () => document.createElement("div"),
  createPane: () => document.createElement("div"),
  hasLayer: () => false,
  addLayer: () => {},
  on: () => {},
  off: () => {},
});

const applyReal = (manager: any): void => {
  manager.applyCommand({
    type: "reapply",
    doc: { nodes: { ...manager.orderDoc.nodes } },
    opts: { persist: false, force: true },
  });
};

describe("LayerApi view contract", () => {
  beforeEach(() => window.localStorage.clear());

  it("lightweight stub exposes an empty view, null lookup and no dispatch", () => {
    const api = ensureLayerApi(stubMap());
    expect(api.view()).toEqual({ rows: [], version: 0 });
    expect(api.getLayer("missing")).toBeNull();
    expect(api.dispatch({ kind: "visibility", id: "missing" })).toEqual({
      ok: false,
      reason: "dispatch.notAttached",
    });
    expect(api.getExportFacts("missing")).toBeNull();
    expect(api.layerIds).toEqual([]);
    const release = api.registerFilterHost({
      layerId: "missing",
      source: "generic",
      contractVersion: 1,
      host: asDouble<FilterSourceHost>({}),
    });
    expect(typeof release).toBe("function");
    release();
    expect(api.setFilterDeclaration("missing", "generic", undefined)).toBeUndefined();
    expect(api.getFilterValue("missing", "generic")).toBeNull();
    expect(api.getFilterSlot("missing", "generic")).toBeNull();
    expect(api.getFilterModel("missing", "generic")).toBeNull();
    expect(api.dispatch({ kind: "filterReset", id: "missing" })).toEqual({
      ok: false,
      reason: "filter.unknownLayer",
    });
    expect(api.dispatch({ kind: "visibility", id: "missing", visible: true }).ok).toBe(
      false,
    );
  });

  it("real controller caches the projection and returns a narrow layer lookup", () => {
    const { manager } = initFixture({});
    const view = manager.view();
    expect(manager.view()).toBe(view);
    const row = view.rows.find(r => r.id !== undefined)!;
    const layer = manager.getLayer(row.id!)!;
    expect(layer).toMatchObject({ id: row.id, name: row.name, role: row.role });
    expect(layer).not.toHaveProperty("layer");
    expect(layer).not.toHaveProperty("styleProvider");
    expect(manager.getLayer("not-registered")).toBeNull();
  });

  it("real controller getFilterValue answers the three documented states", () => {
    const { manager } = initFixture({});
    // null: the layer id is not registered.
    expect(manager.getFilterValue("not-registered", FILTER_SOURCE.GENERIC)).toBeNull();
    const row = manager.view().rows.find(r => r.id !== undefined)!;
    // undefined: the layer is registered but the source carries no value.
    expect(manager.getFilterValue(row.id!, FILTER_SOURCE.GENERIC)).toBeUndefined();
    // a LayerFilter AST: a declared value is returned as the stored reference.
    const committed = { kind: "atom", field: "v", op: "eq", value: 1 } as const;
    manager.setFilterDeclaration(row.id!, FILTER_SOURCE.GENERIC, committed);
    expect(manager.getFilterValue(row.id!, FILTER_SOURCE.GENERIC)).toEqual(committed);
  });

  it("the lookup path is immutable at runtime, not only in its type", () => {
    const { manager } = initFixture({});
    const row = manager.view().rows.find(r => r.id !== undefined)!;
    const layer = manager.getLayer(row.id!)!;
    expect(Object.isFrozen(layer.path)).toBe(true);
    expect(() => (layer.path as string[]).push("polluted")).toThrow(TypeError);
    expect(manager.view().rows.find(r => r.id === row.id)!.path).not.toContain(
      "polluted",
    );
  });

  it("the row object itself is immutable at runtime, not only in its type", () => {
    const { manager } = initFixture({});
    const row = manager.view().rows.find(r => r.id !== undefined)!;
    expect(Object.isFrozen(row)).toBe(true);
    // A row is shared by the cached projection and the getLayer lookup: an
    // external cast must not be able to replace its path in place.
    expect(() => {
      (row as unknown as { path: string[] }).path = ["polluted"];
    }).toThrow(TypeError);
    expect(manager.view().rows.find(r => r.id === row.id)!.path).not.toContain(
      "polluted",
    );
    expect(manager.getLayer(row.id!)!.path).not.toContain("polluted");
  });

  it("freezes the shared view shell and the lookup answer", () => {
    const { manager } = initFixture({});
    const view = manager.view();
    expect(Object.isFrozen(view)).toBe(true);
    expect(() => {
      (view as unknown as { version: number }).version = 99;
    }).toThrow(TypeError);
    expect(manager.view().version).not.toBe(99);
    const row = view.rows.find(r => r.id !== undefined)!;
    const layer = manager.getLayer(row.id!)!;
    expect(Object.isFrozen(layer)).toBe(true);
    expect(() => {
      (layer as unknown as { name: string }).name = "polluted";
    }).toThrow(TypeError);
    expect(manager.getLayer(row.id!)!.name).toBe(row.name);
  });

  it("projects the label dimension into the narrow layer lookup", () => {
    const { manager } = initFixture({});
    const row = manager.view().rows.find(r => r.id !== undefined)!;
    const layer = manager.getLayer(row.id!)!;
    // The label dimension's one resolved value and owner ride the public
    // projection, so a consumer never re-runs the priority chain.
    expect(layer.label?.value).toMatchObject({ isShown: false, format: "auto" });
    expect(layer.label?.provenance).toBe("author");
  });

  it("dispatch reuses visibility write and never stores uiIntent", () => {
    const { manager } = initFixture({});
    const id = manager.view().rows.find(r => r.id !== undefined)!.id!;
    const before = manager.intentVisible(id);
    expect(
      manager.dispatch({
        kind: "visibility",
        id,
        visible: !before,
        uiIntent: "reveal",
      }),
    ).toEqual({ ok: true });
    expect(manager.intentVisible(id)).toBe(!before);
    expect(allStorage()).not.toContain("uiIntent");
    expect(allStorage()).not.toContain("reveal");
    expect(
      manager.dispatch(asInvalidInput<LayerCommand>({ kind: "unknown", id })),
    ).toEqual({
      ok: false,
      reason: "dispatch.unsupportedCommand",
    });
    expect(manager.dispatch({ kind: "visibility", id: "not-registered" })).toEqual({
      ok: false,
      reason: "dispatch.unknownId",
    });
  });

  it("registers LAYER_VIEW_CHANGED as a notification and has no void compatibility event", () => {
    expect(EVENTS.LAYER_VIEW_CHANGED).toBe("foliplus:layer:view-changed");
    expect(EVENT_POLICY[EVENTS.LAYER_VIEW_CHANGED]).toEqual({
      kind: EVENT_POLICY_KIND.NOTIFICATION,
    });
    // The pre-rename void channel and all eight panel projection channels
    // are deleted, not deprecated: no compat or internal twin remains.
    expect(EVENTS).not.toHaveProperty("LAYER_VIEW_CHANGE");
    for (const key of [
      "LAYER_ITEM_ADDED",
      "LAYER_ITEM_UPDATED",
      "LAYER_ITEM_REFRESHED",
      "LAYER_ITEM_REMOVED",
      "LAYER_ROLE_COUNT_CHANGED",
      "LAYER_LIST_REBUILD",
      "LAYER_CAPABILITY_CHANGED",
      "LAYER_NO_BASEMAP_CHANGED",
    ]) {
      expect(EVENTS).not.toHaveProperty(key);
    }
  });

  it("publishes the versioned channel once per real apply with a bounded matching version", () => {
    const { manager } = initFixture({});
    const seenVersioned = vi.fn();
    const offView = manager.events.on(EVENTS.LAYER_VIEW_CHANGED, seenVersioned);
    const before = manager.view().version;
    applyReal(manager);
    expect(seenVersioned).toHaveBeenCalledTimes(1);
    const payload = seenVersioned.mock.calls[0][0] as {
      version: number;
      changes: readonly { kind: string; key: string }[];
    };
    expect(payload.version).toBe(before + 1);
    expect(payload.version).toBe(manager.view().version);
    expect(payload.changes.length).toBeGreaterThan(0);
    expect(payload.changes.length).toBeLessThanOrEqual(16);
    manager.applyCommand({
      type: "reapply",
      doc: manager.orderDoc,
      opts: { persist: false },
    });
    expect(seenVersioned).toHaveBeenCalledTimes(1);
    expect(manager.view().version).toBe(before + 1);
    offView();
  });

  it("deduplicates a second publication at the same view version", () => {
    const { manager } = initFixture({});
    const seen = vi.fn();
    manager.events.on(EVENTS.LAYER_VIEW_CHANGED, seen);
    // The version dedupe lives in the core-owned channel; reach it directly so
    // a same-version pass cannot be mistaken for a no-op apply (which never
    // reaches the channel at all).
    const channel = manager as unknown as {
      viewChanges: {
        lastPublishedVersion: number;
        publish: (version: number, hints: readonly unknown[]) => void;
      };
    };
    const { viewChanges } = channel;
    // The fixture already published during init; reset the dedupe marker so
    // the first direct call is the publish and the second hits the same-version
    // early return.
    viewChanges.lastPublishedVersion = -1;
    const version = manager.view().version;
    viewChanges.publish(version, []);
    expect(seen).toHaveBeenCalledTimes(1);
    viewChanges.publish(version, []);
    expect(seen).toHaveBeenCalledTimes(1);
  });

  it("does not publish LAYER_VIEW_CHANGED when nobody listens", () => {
    const { manager } = initFixture({});
    // The in-tree UI is itself a view subscriber now; detach it to test the
    // no-listener fast path of the one publication seam.
    manager.ui?.unbindEvents();
    expect(manager.events.hasListeners(EVENTS.LAYER_VIEW_CHANGED)).toBe(false);
    const publishSpy = vi.spyOn(manager.events, "publish");
    try {
      const before = manager.view().version;
      applyReal(manager);
      expect(manager.view().version).toBe(before + 1);
      expect(publishSpy).not.toHaveBeenCalled();
    } finally {
      publishSpy.mockRestore();
    }
  });
});
