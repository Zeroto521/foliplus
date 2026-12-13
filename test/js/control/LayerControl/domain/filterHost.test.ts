// Unit tests for control/LayerControl/domain/filterHost — the one generic filter host.
//
// The controller's controller.filter.test.ts pins the wiring through the real
// manager; this file pins the part in isolation: explicit deps, no own state,
// one write funnel, injected class token, core-derived dimensions.
import { describe, expect, it, vi } from "vitest";
import { FILTER_KIND, FILTER_SOURCE } from "#core/layer/index.js";
import { createFilterHost } from "#control/LayerControl/domain/filterHost.js";

const leaf = (properties: Record<string, unknown>): L.Layer =>
  ({ feature: { properties }, options: {} }) as unknown as L.Layer;

type HostDeps = Parameters<typeof createFilterHost>[0];

const makeDeps = (opts?: {
  noFeatures?: boolean;
  filter?: unknown;
  withUI?: boolean;
}) => {
  const featureLeaf = leaf({ kind: "park", score: 3 });
  const features = {
    features: [{ leaf: featureLeaf, fields: { kind: "park", score: 3 } }],
    total: 1,
    numericFields: ["score"],
    ranges: { score: [1, 5] },
    enumFields: ["kind"],
    enumValues: { kind: ["park"] },
  } as const;
  const hiddenIndex = {
    clearFilter: vi.fn(),
    project: vi.fn(),
    replaceFilter: vi.fn(),
  };
  const store = {
    registerHost: vi.fn(),
    getFilter: vi.fn((_id: string, _source: unknown) => opts?.filter),
    setFilter: vi.fn(),
    reset: vi.fn(),
  };
  const entry = { filter: undefined as unknown } as { filter?: unknown };
  const getUI = () =>
    opts?.withUI === false
      ? undefined
      : ({
          runtimeStore: {
            getDataRevision: () => 7,
            getFilterFeatures: () => (opts?.noFeatures ? undefined : features),
          },
          bumpPanelVersion: vi.fn(),
        } as unknown as HostDeps["getUI"] extends () => infer R ? R : never);
  const deps = {
    layerRegistry: {
      get: () => entry,
    },
    filterStore: store,
    events: {} as HostDeps["events"],
    getUI,
    getLayer: () => featureLeaf,
    getFeatures: () =>
      opts?.noFeatures
        ? null
        : (features as unknown as ReturnType<HostDeps["getFeatures"]>),
    getRevision: () => 7,
    hiddenIndex,
    leafClassCache: {} as HostDeps["leafClassCache"],
    probeCache: new Map<string, { revision: number; has: boolean }>(),
    frame: { flushNow: vi.fn() },
    filterClass: "injected-filter-class",
    probeK: 2,
    enumOptionLimit: 4,
  } as unknown as HostDeps;
  return { deps, store, hiddenIndex, entry, features, featureLeaf };
};

describe("createFilterHost — explicit deps, one funnel", () => {
  it("registers one generic host whose callbacks use core-derived tables", () => {
    const { deps, store } = makeDeps();
    const host = createFilterHost(deps);
    host.ensureHost("a");
    expect(store.registerHost).toHaveBeenCalledTimes(1);
    expect(store.registerHost.mock.calls[0][0]).toBe("a");
    expect(store.registerHost.mock.calls[0][1]).toBe(FILTER_SOURCE.GENERIC);
    const callbacks = store.registerHost.mock.calls[0][2] as {
      dimensions(): unknown[];
    };
    const dims = callbacks.dimensions();
    expect(dims).toEqual([
      { kind: FILTER_KIND.RANGE, field: "score", range: [1, 5], step: 1 },
      {
        kind: FILTER_KIND.ENUM,
        field: "kind",
        options: [{ value: "park", label: "park" }],
        multi: true,
        truncated: false,
      },
    ]);
  });

  it("counts from the shared snapshot, decrementing hidden leaves", () => {
    const { deps, store } = makeDeps({
      filter: { kind: FILTER_KIND.ENUM, field: "kind", values: ["lake"] },
    });
    const host = createFilterHost(deps);
    expect(host.counts("a")).toEqual({ kept: 0, total: 1 });
    expect(store.getFilter).toHaveBeenCalledWith("a", FILTER_SOURCE.GENERIC);
  });

  it("commits through the store only — reset deletes intent", () => {
    const { deps, store, entry } = makeDeps();
    const host = createFilterHost(deps);
    host.commit("a", undefined);
    expect(store.reset).toHaveBeenCalledWith("a", FILTER_SOURCE.GENERIC);
    expect(store.setFilter).not.toHaveBeenCalled();
    // The host owns no registry mirror: the row is never written.
    expect(entry.filter).toBeUndefined();
  });

  it("projects with the injected class token, and clears before attach", () => {
    const { deps, hiddenIndex } = makeDeps({ withUI: false });
    const host = createFilterHost(deps);
    host.applyClass("a", undefined);
    expect(hiddenIndex.clearFilter).toHaveBeenCalledWith("a");
    expect(hiddenIndex.project).toHaveBeenCalledWith(
      "a",
      [],
      "injected-filter-class",
      deps.leafClassCache,
    );
    const attached = makeDeps();
    const host2 = createFilterHost(attached.deps);
    host2.applyClass("a", undefined, true);
    expect(attached.hiddenIndex.replaceFilter).toHaveBeenCalledWith(
      "a",
      attached.features.features,
      expect.any(Set),
    );
    expect(attached.hiddenIndex.project.mock.calls[0][4]).toBe(true);
  });

  it("replay flushes the frame first and skips an unfiltered layer", () => {
    const { deps, hiddenIndex } = makeDeps();
    const host = createFilterHost(deps);
    host.replay("a");
    expect(deps.frame.flushNow).toHaveBeenCalledTimes(1);
    expect(hiddenIndex.project).not.toHaveBeenCalled();
  });

  it("probe caches per revision without re-walking the leaf container", () => {
    const child = leaf({ score: 1 });
    const group = {
      options: {},
      eachLayer: vi.fn((fn: (l: L.Layer) => void) => fn(child)),
    } as unknown as L.Layer;
    const base = makeDeps({ noFeatures: true });
    const deps = {
      ...base.deps,
      getLayer: () => group,
      getUI: () =>
        ({
          runtimeStore: {
            getDataRevision: () => 7,
            getFilterFeatures: () => undefined,
          },
        }) as unknown as HostDeps["getUI"] extends () => infer R ? R : never,
    } as unknown as HostDeps;
    const host = createFilterHost(deps);
    expect(host.hasFields("a")).toBe(true);
    expect(host.hasFields("a")).toBe(true);
    expect(group.eachLayer).toHaveBeenCalledTimes(1);
    deps.probeCache.clear(); // a revision bump is the controller's cache owner
    expect(host.hasFields("a")).toBe(true);
    expect(group.eachLayer).toHaveBeenCalledTimes(2);
  });
});
