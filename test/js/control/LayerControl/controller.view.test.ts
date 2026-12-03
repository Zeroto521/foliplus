import { initFixture } from "./ui/fixture.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { EVENTS, EVENT_POLICY, EVENT_POLICY_KIND } from "#core/event/index.js";
import { ensureLayerAPI } from "#core/layer/index.js";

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

describe("LayerAPI view contract", () => {
  beforeEach(() => window.localStorage.clear());

  it("lightweight stub exposes an empty view, null lookup and no dispatch", () => {
    const api = ensureLayerAPI(stubMap());
    expect(api.view?.()).toEqual({ rows: [], version: 0 });
    expect(api.getLayer?.("missing")).toBeNull();
    expect(api.dispatch?.({ kind: "visibility", id: "missing" })).toBe(false);
    expect(api.setVisible("missing", true)).toBe(false);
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
    ).toBe(true);
    expect(manager.intentVisible(id)).toBe(!before);
    expect(allStorage()).not.toContain("uiIntent");
    expect(allStorage()).not.toContain("reveal");
    expect(manager.dispatch({ kind: "unknown" as never, id })).toBe(false);
    expect(manager.dispatch({ kind: "visibility", id: "not-registered" })).toBe(false);
  });

  it("publishes LAYER_VIEW_CHANGE once per real command dispatch and never on no-op", () => {
    expect(EVENTS.LAYER_VIEW_CHANGE).toBe("foliplus:layer:view-change");
    expect(EVENT_POLICY[EVENTS.LAYER_VIEW_CHANGE]).toEqual({
      kind: EVENT_POLICY_KIND.NOTIFICATION,
    });
    const { manager } = initFixture({});
    const seen = vi.fn();
    manager.events.on(EVENTS.LAYER_VIEW_CHANGE, seen);
    const internal = manager as any;
    const version = manager.view().version;
    internal.applyCommand({
      type: "reapply",
      doc: { nodes: { ...internal.orderDoc.nodes } },
      opts: { persist: false, force: true },
    });
    expect(seen).toHaveBeenCalledTimes(1);
    expect(manager.view().version).toBe(version + 1);
    internal.applyCommand({
      type: "reapply",
      doc: internal.orderDoc,
      opts: { persist: false },
    });
    expect(seen).toHaveBeenCalledTimes(1);
    expect(manager.view().version).toBe(version + 1);
  });
});
