// test/js/control/LayerControl/domain/visibility — the visibility part's branches over injected deps.
import { between, makeFeatures } from "../controller.fixture.js";
import { describe, expect, it, vi } from "vitest";
import * as CONST from "#control/LayerControl/const.js";
import { createVisibilityPart } from "#control/LayerControl/domain/visibility.js";

const layerInfo = { id: "l1", role: "overlay", opacity: 1 };

type VisibilityDeps = Parameters<typeof createVisibilityPart>[0];

const makePart = (overrides: Partial<VisibilityDeps> = {}) => {
  const ui = {
    intentVisible: vi.fn(() => true),
    applyVisibility: vi.fn(() => true),
    intentStore: { get: () => undefined },
    c: { filterCache: { getRevision: () => 0 } },
    focusController: { focusingLayerId: null },
    // The panel face createVisibilityPart reads beyond the two spies above
    // (intent fold/opacities); inert defaults keep the branches under test.
    listPanel: {},
    overlayPanel: {},
    config: {},
    T: (key: string) => key,
    _: (key: string) => key,
    log: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
  };
  const registry: {
    has: (id: string) => boolean;
    get: (id: string) => typeof layerInfo | undefined;
  } = { has: () => true, get: () => layerInfo };
  const map = { hasLayer: () => true, getPane: () => null, getZoom: () => 10 };
  const layer = { getContainer: () => null, __parent: null, options: {} };
  const deps: VisibilityDeps = {
    uiOf: () => ui as never,
    registryOf: () => registry as never,
    mapOf: () => map as never,
    resolveLayer: () => layer as never,
    ensureFilterFeatures: () => null,
    layerApiOf: () => ({ getFilterValue: () => undefined }) as never,
    warn: vi.fn(),
    ...overrides,
  };
  return { part: createVisibilityPart(deps), ui, registry, map, layer, deps };
};

describe("domain/visibility part", () => {
  it("answers intent reads from the registry and the panel", () => {
    const { part, ui, registry } = makePart();
    expect(part.intentVisible("l1")).toBe(true);
    ui.intentVisible.mockReturnValue(false);
    expect(part.intentVisible("l1")).toBe(false);
    registry.has = () => false;
    expect(part.intentVisible("ghost")).toBe(true);
    expect(part.intentVisible("l1")).toBe(true);
  });

  it("refuses a visibility write without a registry entry or a panel", () => {
    const { part, ui, registry } = makePart();
    expect(part.setVisibleCore("l1", true)).toBe(true);
    expect(ui.applyVisibility).toHaveBeenCalledWith("l1", true);
    registry.has = () => false;
    expect(part.setVisibleCore("l1", true)).toBe(false);
    registry.has = () => true;
    const detached = makePart({
      uiOf: () => null,
      registryOf: () => registry as never,
    });
    expect(detached.part.setVisibleCore("l1", true)).toBe(false);
    expect(detached.deps.warn).toHaveBeenCalledWith(
      "setVisible called before the panel is attached; no-op",
    );
  });

  it("returns null for an unknown id, a detached panel or a lost registry entry", () => {
    const { part, registry } = makePart();
    expect(part.visibilityQueryOf("l1")).not.toBeNull();
    registry.has = () => false;
    expect(part.visibilityQueryOf("ghost")).toBeNull();
    registry.has = () => true;
    const detached = makePart({ uiOf: () => null });
    expect(detached.part.visibilityQueryOf("l1")).toBeNull();
    registry.get = () => undefined;
    expect(part.visibilityQueryOf("l1")).toBeNull();
  });

  it("reads the container face and the filter factor, not a folded DOM class", () => {
    const face = document.createElement("div");
    const folded = document.createElement("div");
    folded.classList.add(CONST.CLASSES.FOLDED);
    const layer = {
      getContainer: () => face,
      __parent: { getContainer: () => folded },
      options: {},
    };
    const { part } = makePart({
      resolveLayer: () => layer,
      ensureFilterFeatures: () => makeFeatures(),
      layerApiOf: () => ({ getFilterValue: () => between("value", [1, 4]) }) as never,
    });
    const query = part.visibilityQueryOf("l1");
    expect(query).not.toBeNull();
    expect(query!.factors.container).toBe(true);
    expect(query!.factors.filter).toBe(true);
    // Runtime proof for the removed readback: FOLDED is painted on panel rows,
    // not on layer containers, so even an injected class on the container chain
    // must not flip the ancestor factor (the fold owner is the fold store).
    expect(query!.factors.ancestor).toBe(true);
  });

  it("keeps the filter factor true when a layer has features but no filter", () => {
    const { part } = makePart({
      ensureFilterFeatures: () => makeFeatures(),
      layerApiOf: () => ({ getFilterValue: () => undefined }) as never,
    });
    expect(part.visibilityQueryOf("l1")!.factors.filter).toBe(true);
  });

  it("prices a container-less layer from its auto pane and tolerates a missing face", () => {
    const pane = document.createElement("div");
    const map: {
      hasLayer: () => boolean;
      getPane: () => HTMLElement | null;
      getZoom: () => number;
    } = { hasLayer: () => true, getPane: () => pane, getZoom: () => 10 };
    const first = makePart({ mapOf: () => map });
    expect(first.part.visibilityQueryOf("l1")!.factors.container).toBe(true);
    map.getPane = () => null;
    const second = makePart({ mapOf: () => map });
    expect(second.part.visibilityQueryOf("l1")!.factors.container).toBe(true);
    map.hasLayer = () => false;
    const third = makePart({ mapOf: () => map });
    expect(third.part.visibilityQueryOf("l1")!.factors.container).toBe(false);
  });

  it("projects the public verdict from the same query", () => {
    const { part } = makePart();
    expect(part.visibilityOf("l1")).toEqual({ visible: true, reason: null });
    const { part: detached } = makePart({ uiOf: () => null });
    expect(detached.visibilityOf("l1")).toBeNull();
  });
});
