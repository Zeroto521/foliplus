import { asInvalidInput } from "#test/fixture.js";
import { canvasContextDouble } from "#test/hostDouble.fixture.js";
import * as RealLeaflet from "leaflet";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ensureEvents } from "#core/event/index.js";
import apiSource from "#core/layer/api?raw";
import {
  FILTER_HOST_CONTRACT_VERSION,
  FILTER_SOURCE,
  LAYER_API_CAPABILITIES,
  type LayerApi,
  ensureLayerApi,
  hasLayerControl,
  layerControlOf,
  layerDocKeyOf,
  layerFilterFaceOf,
  registerLayerControl,
  requireLayerApi,
  unregisterLayerControl,
} from "#core/layer/index.js";
import typeSource from "#core/layer/query/type?raw";

// v6: the public surface is the clean contract (no optional member, no top-level
// version, no runtime-object read). The stub must implement the same complete set
// as the controller, so the no-op expectations below are the v6 slots.

const mockShowHint = vi.fn();

/** Genuine Leaflet maps for the owner-table cases: registerLayerControl and
 *  friends take a full L.Map, so the cases run on a real instance (whose
 *  container id scopes the filter binding) instead of a cast stand-in. */
const apiContainers: HTMLElement[] = [];
const makeGenuineMap = (id = "api-probe"): RealLeaflet.Map => {
  const el = document.createElement("div");
  el.id = id;
  Object.defineProperties(el, {
    clientWidth: { value: 800, configurable: true },
    clientHeight: { value: 600, configurable: true },
  });
  el.getBoundingClientRect = () =>
    ({
      width: 800,
      height: 600,
      x: 0,
      y: 0,
      top: 0,
      left: 0,
      right: 800,
      bottom: 600,
      toJSON: () => ({}),
    }) as DOMRect;
  document.body.appendChild(el);
  apiContainers.push(el);
  return RealLeaflet.map(el, {
    zoomAnimation: false,
    fadeAnimation: false,
    markerZoomAnimation: false,
  }).setView([0, 0], 2);
};
afterEach(() => {
  for (const el of apiContainers.splice(0)) el.remove();
});

describe("source pins", () => {
  it("layer/api.ts: no double assertions left", () => {
    expect(apiSource.match(/as unknown as/g)).toBeNull();
  });
});

describe("ensureLayerApi", () => {
  let map: {
    foliplus: { layerApi?: LayerApi } | null;
    getContainer: () => { clientWidth: number; clientHeight: number };
    getPanes: () => { mapPane: HTMLDivElement };
    getPane: () => HTMLDivElement;
    createPane: (name: string) => HTMLDivElement;
    hasLayer: () => boolean;
    addLayer: ReturnType<typeof vi.fn>;
    on: ReturnType<typeof vi.fn>;
    off: ReturnType<typeof vi.fn>;
  };

  beforeEach(() => {
    vi.stubGlobal("foliplus", {
      hint: { set: mockShowHint, clear: vi.fn(), registerIcon: vi.fn() },
    });
    vi.stubGlobal("L", {
      layerGroup: vi.fn(() => ({
        addLayer: vi.fn(),
        removeLayer: vi.fn(),
        hasLayer: vi.fn(() => false),
        getLayers: vi.fn(() => []),
        clearLayers: vi.fn(),
        eachLayer: vi.fn(),
        options: {},
      })),
      DomUtil: { getPosition: vi.fn(() => ({ x: 0, y: 0 })) },
      stamp: vi.fn(() => 1),
      svg: vi.fn(() => ({ addTo: vi.fn() })),
      Path: class {},
      Marker: class {},
    });
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(() =>
      canvasContextDouble(),
    );
    map = {
      foliplus: null,
      getContainer: vi.fn(() => ({ clientWidth: 800, clientHeight: 600 })),
      getPanes: vi.fn(() => ({ mapPane: document.createElement("div") })),
      getPane: vi.fn(() => document.createElement("div")),
      createPane: vi.fn(() => {
        const p = document.createElement("div");
        p.classList.add("foliplus-layer-pane");
        return p;
      }),
      hasLayer: vi.fn(() => false),
      addLayer: vi.fn(),
      on: vi.fn(),
      off: vi.fn(),
    };
  });

  it("creates lightweight LayerApi when missing", () => {
    const api = ensureLayerApi(map);
    expect(api).toBeDefined();
    expect(typeof api.createLayers).toBe("function");
    expect(typeof api.createCanvas).toBe("function");
    expect(api.layerIds).toEqual([]);
    expect(api.isLayerControlMounted).toBe(false);
    // Both implementations answer from the owner table through a getter.
    expect(
      Object.getOwnPropertyDescriptor(api, "isLayerControlMounted")?.get,
    ).toBeTypeOf("function");
    const walked: unknown[] = [];
    api.forEachFeature("x", feature => walked.push(feature));
    expect(walked).toEqual([]);
    expect(api.getLayerPanes("x")).toEqual([]);
    // The stub is a value, never an owner.
    expect(hasLayerControl(map)).toBe(false);
  });
  it("returns existing LayerApi when already present", () => {
    const existing = ensureLayerApi(makeGenuineMap());
    map.foliplus = { layerApi: existing };
    const api = ensureLayerApi(map);
    expect(api).toBe(existing);
  });

  it("force=true replaces an existing LayerApi with a fresh lightweight stub", () => {
    // negative: non-public foreign LayerApi attachment exercises force-replace defensive branch unreachable from public API
    const existing = asInvalidInput<LayerApi>({ layers: [{ id: "a" }] });
    map.foliplus = { layerApi: existing };
    const api = ensureLayerApi(map, true);
    expect(api).not.toBe(existing);
    // Nothing registered the existing object as an owner, so the downgrade
    // still happens and the stub itself never claims the map.
    expect(layerControlOf(map)).toBeUndefined();
  });

  it("force=true repeated calls stay idempotent after the first replacement", () => {
    const existing = ensureLayerApi(makeGenuineMap());
    map.foliplus = { layerApi: existing };
    const first = ensureLayerApi(map, true);
    const second = ensureLayerApi(map, true);
    expect(second).toBe(first);
    expect(map.foliplus?.layerApi).toBe(first);
  });

  it("is idempotent — repeated calls return the same instance", () => {
    const api1 = ensureLayerApi(map);
    const api2 = ensureLayerApi(map);
    expect(api2).toBe(api1);
  });

  it("createLayers returns a valid LayersHandle", () => {
    const api = ensureLayerApi(map);
    const layers = api.createLayers({ id: "test", name: "Test" });
    expect(layers.mainLayer).toBeDefined();
    expect(typeof layers.addLayer).toBe("function");
  });

  it("lightweight setStyle is a no-op with a false result", () => {
    const api = ensureLayerApi(map);
    expect(api.setStyle?.("ghost", { border: { color: "#ffffff" } })).toBe(false);
  });

  it("lightweight setStyle never announces a style change", () => {
    const api = ensureLayerApi(map);
    const publish = vi.spyOn(ensureEvents(map), "publish");
    expect(api.setStyle?.("ghost", { label: { isShown: true } })).toBe(false);
    expect(api.setStyle?.("ghost", { border: { color: "#ffffff" } })).toBe(false);
    // Standalone core has no style owner: a refused write commits nothing, so
    // the funnel is never reached and no event is fabricated.
    expect(publish).not.toHaveBeenCalled();
  });

  it("lightweight canFilter answers false with no host and no value", () => {
    // The stub owns no registry row, so neither the capability half nor the
    // bounded field probe has anything to read: with no registered host and no
    // committed or declared value there is no evidence of a filterable field.
    const api = ensureLayerApi(map);
    expect(api.canFilter("stub1")).toBe(false);
  });

  it("lightweight canFilter answers true for a committed generic value", () => {
    // The escape hatch the panel gate documents: a committed (here: declared)
    // generic value targets a field the author knows exists, so the runtime's
    // own state is the evidence the stub can honestly report.
    const api = ensureLayerApi(map);
    api.setFilterDeclaration("stub1", FILTER_SOURCE.GENERIC, {
      kind: "atom",
      field: "v",
      op: "eq",
      value: 1,
    });
    expect(api.getFilterValue("stub1", FILTER_SOURCE.GENERIC)).toBeDefined();
    expect(api.canFilter("stub1")).toBe(true);
  });

  it("lightweight getFilterValue answers the three documented states", () => {
    const api = ensureLayerApi(map);
    // null: the layer id has no runtime state (never registered).
    expect(api.getFilterValue("stub1", "dynamic")).toBeNull();
    // undefined: the layer is registered (a host answers the slot) but the
    // source carries no committed value.
    api.registerFilterHost({
      layerId: "stub1",
      source: "dynamic",
      contractVersion: FILTER_HOST_CONTRACT_VERSION,
      host: { normalize: filter => filter, apply: () => {}, invalidate: () => {} },
    });
    expect(api.getFilterValue("stub1", "dynamic")).toBeUndefined();
    // a LayerFilter AST: a declared value is returned as the stored reference.
    const committed = { kind: "atom", field: "v", op: "eq", value: 1 } as const;
    api.setFilterDeclaration("stub1", "dynamic", committed);
    expect(api.getFilterValue("stub1", "dynamic")).toEqual(committed);
  });

  it("lightweight canFilter answers true once a host answers a model", () => {
    // A dynamic (non-built-in) source is the only one a third party may host;
    // a host that answers a model is exactly what the panel would render.
    const api = ensureLayerApi(map);
    const dispose = api.registerFilterHost({
      layerId: "stub1",
      source: "dynamic",
      host: { normalize: filter => filter, apply: () => {}, invalidate: () => {} },
      contractVersion: FILTER_HOST_CONTRACT_VERSION,
    });
    expect(api.getFilterModel("stub1", "dynamic")).not.toBeNull();
    expect(api.canFilter("stub1")).toBe(true);
    // The disposer releases the only evidence, so the answer returns to false.
    dispose();
    expect(api.canFilter("stub1")).toBe(false);
  });

  it("createCanvas returns a valid CanvasHandle", () => {
    const api = ensureLayerApi(map);
    const canvas = api.createCanvas({ id: "test", name: "Canvas" });
    expect(canvas.canvas).toBeInstanceOf(HTMLCanvasElement);
    expect(typeof canvas.register).toBe("function");
    expect(typeof canvas.unregister).toBe("function");
    expect(typeof canvas.dispose).toBe("function");
  });

  it("lightweight createLayers registers layers into the map via the factory", () => {
    const addLayer = vi.fn();
    const hasLayer = vi.fn(() => false);
    const fresh = {
      foliplus: null,
      getContainer: vi.fn(() => ({ clientWidth: 800, clientHeight: 600 })),
      getPanes: vi.fn(() => ({ mapPane: document.createElement("div") })),
      getPane: vi.fn(() => document.createElement("div")),
      createPane: vi.fn(() => document.createElement("div")),
      hasLayer,
      addLayer,
      on: vi.fn(),
      off: vi.fn(),
    };
    const api = ensureLayerApi(fresh);
    const layers = api.createLayers({ id: "g", name: "Group", panes: [{ name: "g" }] });
    const layer = new RealLeaflet.LayerGroup();
    layers.addLayer(layer);
    // factory's registerLayer adds the mainLayer to the map
    expect(addLayer).toHaveBeenCalled();
  });

  it("does not add layer to map when it is already present", () => {
    // The registerLayer callback checks hasLayer before adding — when the
    // mainLayer is already on the map, addLayer is skipped. hasLayer returns
    // false on the first call (addLayer override) so register() fires, then
    // true on the second call (registerLayer) to cover the skip branch.
    const addLayer = vi.fn();
    const hasLayer = vi.fn().mockReturnValueOnce(false).mockReturnValue(true);
    const fresh = {
      foliplus: null,
      getContainer: vi.fn(() => ({ clientWidth: 800, clientHeight: 600 })),
      getPanes: vi.fn(() => ({ mapPane: document.createElement("div") })),
      getPane: vi.fn(() => document.createElement("div")),
      createPane: vi.fn(() => document.createElement("div")),
      hasLayer,
      addLayer,
      on: vi.fn(),
      off: vi.fn(),
    };
    const api = ensureLayerApi(fresh);
    const layers = api.createLayers({
      id: "g2",
      name: "Group2",
      panes: [{ name: "g2" }],
    });
    const layer = new RealLeaflet.LayerGroup([], { pane: "g2" });
    layers.addLayer(layer);
    expect(addLayer).not.toHaveBeenCalled();
  });

  it("lightweight createLayers returns a handle whose bringToFront is a no-op", () => {
    // The lightweight LayerApi wraps the factory's createLayers and passes a
    // no-op bringLayerToFront callback. Calling bringToFront() on the returned
    // handle must not throw — there is no registry to reorder in the stub.
    const api = ensureLayerApi(map);
    const layers = api.createLayers({ id: "lt", name: "Lightweight" });
    expect(() => layers.bringToFront()).not.toThrow();
    expect(layers.bringToFront()).toBeUndefined();
  });

  it("lightweight createLayers handle unregister calls the no-op unregisterLayer", () => {
    // The factory's unregisterLayer callback is called when unregister() runs —
    // the lightweight API passes () => true so the callback returns a value even
    // though there is no registry to actually remove from.
    const api = ensureLayerApi(map);
    const layers = api.createLayers({
      id: "lg",
      name: "Group",
      panes: [{ name: "g" }],
    });
    const layer = new RealLeaflet.LayerGroup([], { pane: "g" });
    layers.addLayer(layer);
    expect(layers.isRegistered).toBe(true);
    layers.unregister();
    expect(layers.isRegistered).toBe(false);
  });

  it("no-op methods behave as specified", () => {
    const api = ensureLayerApi(map);
    expect(api.unregisterLayer("x")).toBe(false);
    // deleteLayer erases stored state, so the stub cannot claim to do it —
    // false, not undefined, like the other registry-backed no-ops.
    expect(api.deleteLayer("x")).toBe(false);
    // clearPersisted erases stored state, so the stub cannot claim to have
    // erased anything: false for both scopes.
    expect(api.clearPersisted("x", "order")).toBe(false);
    expect(api.clearPersisted("x", "all")).toBe(false);
    // moveLayer is a no-op without a registry to reorder.
    expect(api.moveLayer("x", "up")).toBe(false);
    expect(api.moveLayer("x", "front")).toBe(false);
    // dispatch is the one write funnel; the stub has no panel to attach to,
    // so both command kinds are refused with the documented reason.
    expect(api.dispatch({ kind: "visibility", id: "x", isVisible: false })).toEqual({
      ok: false,
      reason: "dispatch.notAttached",
    });
    expect(api.dispatch({ kind: "uiIntent", id: "x", intent: "reveal" }).ok).toBe(
      false,
    );
    // markLayerUpdated returns false on the stub — no registry to mark as touched.
    expect(api.markLayerUpdated("x")).toBe(false);
    // getStyle has no registry to read a style from.
    expect(api.getStyle("x")).toBeNull();
    // getPaint has no registry to read a paint from either.
    expect(api.getPaint("x")).toBeNull();
  });

  it("forEachFeature on the lightweight stub visits no features", () => {
    // The stub has no registry, so forEachFeature must be a true empty walk: it
    // invokes the callback zero times and returns undefined, rather than
    // inventing a layer or throwing for an unknown id.
    const api = ensureLayerApi(map);
    const seen: unknown[] = [];
    expect(
      api.forEachFeature("unknown", feature => seen.push(feature)),
    ).toBeUndefined();
    expect(seen).toEqual([]);
  });

  it("answers getFeatureCount with null — no registry, so a caller sees no count, never a false 0", () => {
    // The lightweight stub has no registry to count from. A `() => 0` would
    // report a registered layer with zero features, which a host renders as a
    // count; null is the one honest no-value answer (the caller shows none).
    const api = ensureLayerApi(map);
    expect(api.getFeatureCount("x")).toBeNull();
  });

  it("layerIds is a frozen empty array", () => {
    const api = ensureLayerApi(map);
    expect(Object.isFrozen(api.layerIds)).toBe(true);
    expect(Array.isArray(api.layerIds)).toBe(true);
    expect(api.layerIds).toEqual([]);
  });

  it("exposes the shared capability table by reference, never a copy", () => {
    // Feature detection must not depend on which implementation is mounted: a
    // same-value copy lets the two drift, so identity is the contract.
    const api = ensureLayerApi(map);
    expect(api.capabilities).toBe(LAYER_API_CAPABILITIES);
    expect(Object.isFrozen(api.capabilities)).toBe(true);
    expect(Object.isFrozen(api.capabilities.register)).toBe(true);
    expect(api.capabilities.version).toBe(10);
    expect(api.capabilities.filter).toEqual({ hostContract: 1 });
  });

  it("answers getVisibility with null — no registry, no verdict", () => {
    // A verdict needs the factors; the stub has no registry, so it reports
    // "unregistered" (null) instead of fabricating a visible layer.
    const api = ensureLayerApi(map);
    expect(api.getVisibility("x")).toBeNull();
    expect(api.getVisibility("")).toBeNull();
  });
});

describe("LayerApi contract", () => {
  it("every LayerApi member is required, matching the v6 clean contract", () => {
    // No slot is optional any more: the stub and the controller implement the
    // same complete set, so a reintroduced `?` is a contract regression.
    const layerApiBody = typeSource.slice(typeSource.indexOf("interface LayerApi"));
    expect(layerApiBody).not.toMatch(/^\s+\w+\?:/m);
  });

  it("getFeatureCount keeps one no-value state", () => {
    // One no-value state: null covers both an unknown id and a registered but
    // uncountable layer; getLayer(id) tells them apart.
    const layerApiBody = typeSource.slice(typeSource.indexOf("interface LayerApi"));
    expect(layerApiBody).toMatch(
      /getFeatureCount:\s*\(layerId: string\) => number \| null/,
    );
    expect(layerApiBody).not.toMatch(/getFeatureCount[^\n]*undefined/);
  });
});

describe("LayerApi documentation pins", () => {
  const DOC = "doc/source/guide/layer-api.md";
  const docSource = readFileSync(resolve(DOC), "utf8");

  it("names the version slot the code actually publishes", () => {
    // The contract version lives on capabilities; a bare `api.version` slot
    // never existed, so the prose must not promise one. The word boundary also
    // catches the bare spelling without backticks.
    expect(docSource).not.toMatch(/\bapi\.version\b/);
    expect(docSource).toContain("`api.capabilities.version`");
    // The slot name is not the contract: the documented number must be the
    // table's value, or a version bump would leave the prose stale.
    const documented = docSource.match(
      /`api\.capabilities\.version` is the API contract version \(currently `(\d+)`\)/,
    );
    expect(documented).not.toBeNull();
    expect(Number(documented![1])).toBe(LAYER_API_CAPABILITIES.version);
  });

  it("advertises exactly the capability keys the frozen table holds", () => {
    // G1 pins the table's slot names, not this row's prose, so the row kept
    // advertising `extensions` after the key was deleted. Compare against the
    // runtime table so a capability change must update the row in the same
    // commit.
    const row = docSource
      .split(/\r?\n/)
      .find(line => /^\|\s*`capabilities`\s*\|/.test(line));
    expect(row).toBeDefined();
    const advertised = [...row!.matchAll(/`([^`]+)`/g)]
      .map(match => match[1])
      .filter(key => key !== "capabilities")
      .sort();
    expect(advertised).toEqual(Object.keys(LAYER_API_CAPABILITIES).sort());
  });
});

describe("requireLayerApi", () => {
  const translate = (s: string) => s;

  it("throws when LayerApi is missing", () => {
    const map = makeGenuineMap();
    ensureEvents(map);
    map.foliplus!.hint = { set: mockShowHint, clear: vi.fn(), registerIcon: vi.fn() };
    expect(() => requireLayerApi("Test", translate, map)).toThrow("no_layercontrol");
    expect(mockShowHint).toHaveBeenCalled();
  });

  it("throws when LayerApi is missing even without the hint API", () => {
    const map = makeGenuineMap();
    expect(() => requireLayerApi("Test", translate, map)).toThrow("no_layercontrol");
  });

  it("accepts the registered LayerControl", () => {
    const map = makeGenuineMap();
    const api = ensureLayerApi(map);
    ensureEvents(map);
    map.foliplus!.layerApi = api;
    registerLayerControl(map, api);
    expect(requireLayerApi("Test", translate, map)).toBe(api);
  });

  it("throws for ensureLayerApi's lightweight stub (no registered owner)", () => {
    // Without the owner table, a lightweight stub installed by another
    // foliplus subsystem (hint/mode/interaction) would silently pass
    // requireLayerApi, letting Export run without a real LayerControl.
    const map = makeGenuineMap();
    ensureLayerApi(map);
    map.foliplus!.hint = { set: mockShowHint, clear: vi.fn(), registerIcon: vi.fn() };
    expect(() => requireLayerApi("Test", translate, map)).toThrow("no_layercontrol");
    expect(mockShowHint).toHaveBeenCalled();
  });

  it("ignores a tampered layers read: the owner table is the verdict", () => {
    // A layers getter on the mounted object cannot fake an owner...
    const map = makeGenuineMap();
    const sniffed = ensureLayerApi(map);
    Object.defineProperty(sniffed, "layers", {
      get: () => [],
      configurable: true,
    });
    map.foliplus!.hint = { set: mockShowHint, clear: vi.fn(), registerIcon: vi.fn() };
    map.foliplus!.layerApi = sniffed;
    expect(() => requireLayerApi("Test", translate, map)).toThrow("no_layercontrol");
    // ...and a plain data property cannot hide a registered one.
    const owner = ensureLayerApi(map);
    registerLayerControl(map, owner);
    expect(requireLayerApi("Test", translate, map)).toBe(owner);
  });
});

describe("LayerControl owner table", () => {
  const owner = (): LayerApi => ensureLayerApi(makeGenuineMap());
  /** Registering an owner also binds the filter persistence, whose key is
   *  scoped by the map container id. */
  const fakeMap = (): RealLeaflet.Map => makeGenuineMap();

  it("registers one owner and answers it back", () => {
    const map = fakeMap();
    expect(hasLayerControl(map)).toBe(false);
    expect(registerLayerControl(map, owner())).toBe(true);
    expect(hasLayerControl(map)).toBe(true);
    expect(layerControlOf(map)).toBeDefined();
  });

  it("keeps the first owner when a second control registers", () => {
    const map = fakeMap();
    const first = owner();
    expect(registerLayerControl(map, first)).toBe(true);
    expect(registerLayerControl(map, owner())).toBe(false);
    expect(layerControlOf(map)).toBe(first);
  });

  it("re-registering the same owner is a no-op success", () => {
    const map = fakeMap();
    const first = owner();
    registerLayerControl(map, first);
    expect(registerLayerControl(map, first)).toBe(true);
    expect(layerControlOf(map)).toBe(first);
  });

  it("unregisters only its own owner", () => {
    const map = fakeMap();
    const first = owner();
    registerLayerControl(map, first);
    unregisterLayerControl(map, owner());
    expect(layerControlOf(map)).toBe(first);
    unregisterLayerControl(map, first);
    expect(hasLayerControl(map)).toBe(false);
  });

  it("a map is claimable again after its owner leaves", () => {
    const map = fakeMap();
    const first = owner();
    const next = owner();
    registerLayerControl(map, first);
    unregisterLayerControl(map, first);
    expect(registerLayerControl(map, next)).toBe(true);
    expect(layerControlOf(map)).toBe(next);
  });
});

describe("filter persistence binding", () => {
  type Atom = { kind: "atom"; field: string; op: "eq"; value: number };
  const ATOM: Atom = { kind: "atom", field: "v", op: "eq", value: 1 };

  it("binds the LayerDoc adapter on register and releases it on unregister", () => {
    window.localStorage.clear();
    const map = makeGenuineMap("filter-bind-probe");
    const owner = ensureLayerApi(map);
    const face = layerFilterFaceOf(map);
    face.setFilterDeclaration("L1", "p", ATOM);
    const write = (value: Atom) =>
      face.dispatchFilter({ kind: "filter", id: "L1", source: "p", value }, () => true);
    const key = layerDocKeyOf(map);
    write(ATOM);
    // Standalone: the in-memory seam never touches storage.
    expect(window.localStorage.getItem(key)).toBeNull();
    registerLayerControl(map, owner);
    write({ ...ATOM, value: 2 });
    expect(window.localStorage.getItem(key)).toContain("L1");
    unregisterLayerControl(map, owner);
    window.localStorage.clear();
    write({ ...ATOM, value: 3 });
    // Released: the runtime is back on its in-memory seam.
    expect(window.localStorage.getItem(key)).toBeNull();
  });

  it("unregisters a control that never bound a filter adapter", () => {
    const map = makeGenuineMap("no-filter-adapter");
    const owner = ensureLayerApi(map);
    registerLayerControl(map, owner);
    expect(hasLayerControl(map)).toBe(true);

    unregisterLayerControl(map, owner);

    expect(hasLayerControl(map)).toBe(false);
  });
});
