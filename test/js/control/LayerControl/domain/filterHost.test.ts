// Unit tests for control/LayerControl/domain/filterHost — the one generic filter host.
//
// The controller's controller.filter.test.ts pins the wiring through the real
// manager; this file pins the part in isolation: explicit deps, no own state,
// one write funnel, injected class token, core-derived dimensions.
import { asLayer } from "#test/core/fixture.js";
import { asDouble } from "#test/fixture.js";
import { describe, expect, it, vi } from "vitest";
import { FILTER_KIND, FILTER_SOURCE, layerFilterFaceOf } from "#core/layer/index.js";
import { FilterCache } from "#control/LayerControl/domain/filterCache.js";
import { createFilterHost } from "#control/LayerControl/domain/filterHost.js";

const leaf = (properties: Record<string, unknown>): L.Layer =>
  asLayer({ feature: { properties }, options: {} });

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
  const api = {
    registerFilterHost: vi.fn((_registration: unknown) => vi.fn()),
    getFilterValue: vi.fn((_id: string, _source: unknown) => opts?.filter),
    dispatch: vi.fn(() => ({ ok: true, isChanged: true })),
  };
  const entry = { filter: undefined as unknown } as { filter?: unknown };
  // The row-store fixture answered revision 7 for every id; seed the same
  // revision so the probe-cache expectations keep their meaning.
  const cache = new FilterCache();
  for (let i = 0; i < 7; i++) cache.invalidate("a");
  const getUi = () =>
    opts?.withUI === false
      ? undefined
      : {
          bumpPanelVersion: vi.fn(),
        };
  const deps = asDouble<HostDeps>({
    layerRegistry: {
      get: () => entry,
    },
    layerApiOf: () => api,
    events: {} as HostDeps["events"],
    getUi,
    getLayer: () => featureLeaf,
    getFeatures: () => (opts?.noFeatures ? null : features),
    cache,
    hiddenIndex,
    leafClassCache: {} as HostDeps["leafClassCache"],
    probeCache: new Map<string, { revision: number; has: boolean }>(),
    frame: { flushNow: vi.fn() },
    filterClass: "injected-filter-class",
    probeK: 2,
    enumOptionLimit: 4,
  });
  return { deps, api, hiddenIndex, entry, features, featureLeaf };
};

describe("createFilterHost — explicit deps, one funnel", () => {
  it("registers one generic host whose callbacks use core-derived tables", () => {
    const { deps, api } = makeDeps();
    const host = createFilterHost(deps);
    host.ensureHost("a");
    expect(api.registerFilterHost).toHaveBeenCalledTimes(1);
    const registration = api.registerFilterHost.mock.calls[0][0] as {
      layerId: string;
      source: string;
      contractVersion: number;
      host: {
        dimensions(): unknown[];
      };
    };
    expect(registration.layerId).toBe("a");
    expect(registration.source).toBe(FILTER_SOURCE.GENERIC);
    expect(registration.contractVersion).toBe(1);
    const callbacks = registration.host as {
      dimensions(): unknown[];
    };
    const dims = callbacks.dimensions();
    expect(dims).toEqual([
      { kind: FILTER_KIND.RANGE, field: "score", range: [1, 5], step: 1 },
      {
        kind: FILTER_KIND.ENUM,
        field: "kind",
        options: [{ value: "park", label: "park" }],
        isMulti: true,
        isTruncated: false,
      },
    ]);
  });

  it("disposeHost frees one layer's slot so a re-add registers again", () => {
    const { deps, api } = makeDeps();
    const host = createFilterHost(deps);
    host.ensureHost("a");
    const firstDisposer = api.registerFilterHost.mock.results[0]?.value as ReturnType<
      typeof vi.fn
    >;
    host.disposeHost("a");
    expect(firstDisposer).toHaveBeenCalledTimes(1);
    host.disposeHost("a");
    expect(firstDisposer).toHaveBeenCalledTimes(1);
    host.ensureHost("a");
    expect(api.registerFilterHost).toHaveBeenCalledTimes(2);
  });

  it("re-registers after the store disposes of the layer's host on a whole-layer reset", () => {
    // The store owns whether a host is registered. A whole-layer reset (the
    // path clearPersisted("all") and a bare FILTER_RESET take) disposes of it, so
    // a local "already registered" flag must not short-circuit the next
    // ensureHost. Drive the real per-map filter face through the public barrel.
    const map = asDouble<L.Map>({ foliplus: {} });
    const face = layerFilterFaceOf(map);
    const base = makeDeps();
    const register = vi.fn(
      (registration: Parameters<typeof face.registerFilterHost>[0]): (() => void) =>
        face.registerFilterHost(registration),
    );
    const api = {
      ...base.api,
      registerFilterHost: register,
      getFilterValue: (id: string, source: string) => face.getFilter(id, source),
    };
    const deps = asDouble<HostDeps>({ ...base.deps, layerApiOf: () => api });
    const host = createFilterHost(deps);
    host.ensureHost("a");
    expect(face.getFilterModel("a", FILTER_SOURCE.GENERIC)).not.toBeNull();
    const firstHost = register.mock.calls[0]![0].host;

    // Whole-layer reset: disposes of every host registration of the layer.
    face.resetLayer("a");
    expect(face.getFilterModel("a", FILTER_SOURCE.GENERIC)).toBeNull();

    host.ensureHost("a");
    expect(face.getFilterModel("a", FILTER_SOURCE.GENERIC)).not.toBeNull();
    expect(register).toHaveBeenCalledTimes(2);
    // Same host object: the store compares identity on re-registration.
    expect(register.mock.calls[1]![0].host).toBe(firstHost);
    expect(
      face.getFilterModel("a", FILTER_SOURCE.GENERIC)?.dimensions.length,
    ).toBeGreaterThan(0);

    host.disposeHost("a");
    expect(face.getFilterModel("a", FILTER_SOURCE.GENERIC)).toBeNull();
  });

  it("counts from the shared snapshot, decrementing hidden leaves", () => {
    const { deps, api } = makeDeps({
      filter: { kind: FILTER_KIND.ENUM, field: "kind", values: ["lake"] },
    });
    const host = createFilterHost(deps);
    expect(host.counts("a")).toEqual({ kept: 0, total: 1 });
    expect(api.getFilterValue).toHaveBeenCalledWith("a", FILTER_SOURCE.GENERIC);
  });

  it("commits through the public dispatch slot only — reset deletes intent", () => {
    const { deps, api, entry } = makeDeps();
    const host = createFilterHost(deps);
    host.commit("a", undefined);
    expect(api.dispatch).toHaveBeenCalledWith({
      kind: "filterReset",
      id: "a",
      source: FILTER_SOURCE.GENERIC,
    });
    // The host owns no registry mirror: the row is never written.
    expect(entry.filter).toBeUndefined();
  });

  it("bumps the panel only when a reset succeeds or a write really changed", () => {
    const { deps, api } = makeDeps();
    const bump = vi.fn();
    (deps as { getUi: () => { bumpPanelVersion: () => void } }).getUi = () => ({
      bumpPanelVersion: bump,
    });
    const host = createFilterHost(deps);
    const filter = { kind: FILTER_KIND.ENUM, field: "kind", values: ["park"] };

    api.dispatch.mockReturnValueOnce({ ok: false, isChanged: false });
    host.commit("a", undefined);
    expect(bump).not.toHaveBeenCalled();

    api.dispatch.mockReturnValueOnce({ ok: false, isChanged: false });
    host.commit("a", filter);
    expect(bump).not.toHaveBeenCalled();

    api.dispatch.mockReturnValueOnce({ ok: true, isChanged: false });
    host.commit("a", filter);
    expect(bump).not.toHaveBeenCalled();

    api.dispatch.mockReturnValueOnce({ ok: true, isChanged: true });
    host.commit("a", filter);
    expect(bump).toHaveBeenCalledTimes(1);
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
    const group = asLayer({
      options: {},
      eachLayer: vi.fn((fn: (l: L.Layer) => void) => fn(child)),
    });
    const base = makeDeps({ noFeatures: true });
    const deps = {
      ...base.deps,
      getLayer: () => group,
    };
    const host = createFilterHost(deps);
    expect(host.hasFields("a")).toBe(true);
    expect(host.hasFields("a")).toBe(true);
    expect(group.eachLayer).toHaveBeenCalledTimes(1);
    deps.probeCache.clear(); // a revision bump is the controller's cache owner
    expect(host.hasFields("a")).toBe(true);
    expect(group.eachLayer).toHaveBeenCalledTimes(2);
  });
});

describe("createFilterHost - hasFields probe", () => {
  const setLayer = (deps: HostDeps, layer: L.Layer | null): void => {
    (deps as { getLayer: unknown }).getLayer = () => layer;
  };

  it("sees feature properties on an ordinary leaf", () => {
    const { deps } = makeDeps({ noFeatures: true });
    expect(createFilterHost(deps).hasFields("a")).toBe(true);
  });

  it("skips a label leaf", () => {
    const { deps } = makeDeps({ noFeatures: true });
    setLayer(
      deps,
      asLayer({
        feature: { properties: { x: 1 } },
        isLabel: true,
      }),
    );
    expect(createFilterHost(deps).hasFields("a")).toBe(false);
  });

  it("walks into a group's children", () => {
    const { deps } = makeDeps({ noFeatures: true });
    const child = leaf({ x: 1 });
    setLayer(
      deps,
      asLayer({
        eachLayer: (cb: (k: L.Layer) => void) => cb(child),
      }),
    );
    expect(createFilterHost(deps).hasFields("a")).toBe(true);
  });

  it("stops at the probeK budget", () => {
    const { deps } = makeDeps({ noFeatures: true }); // probeK: 2
    const kids = [leaf({}), leaf({}), leaf({ x: 1 })];
    setLayer(
      deps,
      asLayer({
        eachLayer: (cb: (k: L.Layer) => void) => kids.forEach(cb),
      }),
    );
    expect(createFilterHost(deps).hasFields("a")).toBe(false);
  });

  it("trusts a cached row at its revision", () => {
    const { deps } = makeDeps({ noFeatures: true });
    deps.probeCache.set("a", { revision: 7, has: true });
    expect(createFilterHost(deps).hasFields("a")).toBe(true);
  });

  it("reads a group without eachLayer through internalLayers", () => {
    const { deps } = makeDeps({ noFeatures: true });
    setLayer(deps, asLayer({ _layers: { a: leaf({ x: 1 }) } }));
    expect(createFilterHost(deps).hasFields("a")).toBe(true);
  });

  it("treats a throwing eachLayer as no children", () => {
    const { deps } = makeDeps({ noFeatures: true });
    setLayer(
      deps,
      asLayer({
        eachLayer: () => {
          throw new Error("hostile");
        },
      }),
    );
    expect(createFilterHost(deps).hasFields("a")).toBe(false);
  });

  it("answers false for a group whose children carry no fields", () => {
    const { deps } = makeDeps({ noFeatures: true });
    setLayer(
      deps,
      asLayer({
        eachLayer: (cb: (k: L.Layer) => void) => cb(leaf({})),
      }),
    );
    expect(createFilterHost(deps).hasFields("a")).toBe(false);
  });

  it("caches a positive answer from the snapshot", () => {
    const { deps } = makeDeps();
    expect(createFilterHost(deps).hasFields("a")).toBe(true);
    expect(deps.probeCache.get("a")).toEqual({ revision: 7, has: true });
  });
});
