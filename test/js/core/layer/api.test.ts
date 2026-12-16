import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import apiSource from "#core/layer/api?raw";
import {
  LAYER_API_CAPABILITIES,
  ensureLayerAPI,
  hasLayerControl,
  layerControlOf,
  registerLayerControl,
  requireLayerAPI,
  unregisterLayerControl,
} from "#core/layer/index.js";
import typeSource from "#core/layer/query/type?raw";

// The pin this file used to carry — "one `as unknown as`, in the layers field" —
// is gone, and its own note asked for exactly that: "If a cheaper route
// appears, take it and delete the pin." The cheaper route was already there:
// `LayerAPI.layers` is declared `readonly LayerInfo[]`, and a bare
// `Object.freeze([])` is a `readonly never[]`, which assigns without help.

const mockShowHint = vi.fn();

describe("source pins", () => {
  it("layer/api.ts: no double assertions left", () => {
    expect(apiSource.match(/as unknown as/g)).toBeNull();
  });
});

describe("ensureLayerAPI", () => {
  let map: any;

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
    HTMLCanvasElement.prototype.getContext = vi.fn(() => ({
      setTransform: vi.fn(),
      clearRect: vi.fn(),
    })) as any;
    map = {
      foliplus: null as any,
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

  it("creates lightweight LayerAPI when missing", () => {
    const api = ensureLayerAPI(map);
    expect(api).toBeDefined();
    expect(typeof api.createLayers).toBe("function");
    expect(typeof api.createCanvas).toBe("function");
    expect(api.layers).toEqual([]);
    expect(api.panelMounted).toBe(false);
    // Both implementations answer from the owner table through a getter.
    expect(Object.getOwnPropertyDescriptor(api, "panelMounted")?.get).toBeTypeOf(
      "function",
    );
    expect(api.extractPoints("x")).toEqual([]);
    expect(api.getLayerPanes("x")).toEqual([]);
    // The stub is a value, never an owner.
    expect(hasLayerControl(map)).toBe(false);
  });
  it("returns existing LayerAPI when already present", () => {
    const existing = { layers: [{ id: "a" }] } as any;
    map.foliplus = { LayerAPI: existing };
    const api = ensureLayerAPI(map);
    expect(api).toBe(existing);
  });

  it("force=true replaces an existing LayerAPI with a fresh lightweight stub", () => {
    const existing = { layers: [{ id: "a" }] } as any;
    map.foliplus = { LayerAPI: existing };
    const api = ensureLayerAPI(map, true);
    expect(api).not.toBe(existing);
    // Nothing registered the existing object as an owner, so the downgrade
    // still happens and the stub itself never claims the map.
    expect(layerControlOf(map)).toBeUndefined();
  });

  it("force=true repeated calls stay idempotent after the first replacement", () => {
    const existing = { layers: [{ id: "a" }] } as any;
    map.foliplus = { LayerAPI: existing };
    const first = ensureLayerAPI(map, true);
    const second = ensureLayerAPI(map, true);
    expect(second).toBe(first);
    expect(map.foliplus.LayerAPI).toBe(first);
  });

  it("is idempotent — repeated calls return the same instance", () => {
    const api1 = ensureLayerAPI(map);
    const api2 = ensureLayerAPI(map);
    expect(api2).toBe(api1);
  });

  it("createLayers returns a valid CreateLayersAPI", () => {
    const api = ensureLayerAPI(map);
    const layers = api.createLayers({ id: "test", name: "Test" });
    expect(layers.mainLayer).toBeDefined();
    expect(typeof layers.addLayer).toBe("function");
  });

  it("lightweight setBorder is a no-op with a false result", () => {
    const api = ensureLayerAPI(map);
    expect(api.setBorder?.("ghost", { color: "#ffffff" })).toBe(false);
  });

  it("createCanvas returns a valid CreateCanvasAPI", () => {
    const api = ensureLayerAPI(map);
    const canvas = api.createCanvas({ id: "test", name: "Canvas" });
    expect(canvas.canvas).toBeInstanceOf(HTMLCanvasElement);
    expect(typeof canvas.register).toBe("function");
    expect(typeof canvas.unregister).toBe("function");
    expect(typeof canvas.destroy).toBe("function");
  });

  it("lightweight createLayers registers layers into the map via the factory", () => {
    const addLayer = vi.fn();
    const hasLayer = vi.fn(() => false);
    const fresh = {
      foliplus: null as any,
      getContainer: vi.fn(() => ({ clientWidth: 800, clientHeight: 600 })),
      getPanes: vi.fn(() => ({ mapPane: document.createElement("div") })),
      getPane: vi.fn(() => document.createElement("div")),
      createPane: vi.fn(() => document.createElement("div")),
      hasLayer,
      addLayer,
      on: vi.fn(),
      off: vi.fn(),
    };
    const api = ensureLayerAPI(fresh);
    const layers = api.createLayers({ id: "g", name: "Group", panes: [{ name: "g" }] });
    const layer = { options: {} } as any;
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
      foliplus: null as any,
      getContainer: vi.fn(() => ({ clientWidth: 800, clientHeight: 600 })),
      getPanes: vi.fn(() => ({ mapPane: document.createElement("div") })),
      getPane: vi.fn(() => document.createElement("div")),
      createPane: vi.fn(() => document.createElement("div")),
      hasLayer,
      addLayer,
      on: vi.fn(),
      off: vi.fn(),
    };
    const api = ensureLayerAPI(fresh);
    const layers = api.createLayers({
      id: "g2",
      name: "Group2",
      panes: [{ name: "g2" }],
    });
    const layer = { options: { pane: "g2" } } as any;
    layers.addLayer(layer);
    expect(addLayer).not.toHaveBeenCalled();
  });

  it("lightweight createLayers returns a handle whose bringToFront is a no-op", () => {
    // The lightweight LayerAPI wraps the factory's createLayers and passes a
    // no-op bringLayerToFront callback. Calling bringToFront() on the returned
    // handle must not throw — there is no registry to reorder in the stub.
    const api = ensureLayerAPI(map);
    const layers = api.createLayers({ id: "lt", name: "Lightweight" });
    expect(() => layers.bringToFront()).not.toThrow();
    expect(layers.bringToFront()).toBeUndefined();
  });

  it("lightweight createLayers handle unregister calls the no-op unregisterLayer", () => {
    // The factory's unregisterLayer callback is called when unregister() runs —
    // the lightweight API passes () => true so the callback returns a value even
    // though there is no registry to actually remove from.
    const api = ensureLayerAPI(map);
    const layers = api.createLayers({
      id: "lg",
      name: "Group",
      panes: [{ name: "g" }],
    });
    const layer = { options: { pane: "g" } } as any;
    layers.addLayer(layer);
    expect(layers.registered()).toBe(true);
    layers.unregister();
    expect(layers.registered()).toBe(false);
  });

  it("no-op methods behave as specified", () => {
    const api = ensureLayerAPI(map);
    expect(api.unregisterLayer("x")).toBe(false);
    // deleteLayer erases stored state, so the stub cannot claim to do it —
    // false, not undefined, like the other registry-backed no-ops.
    expect(api.deleteLayer("x")).toBe(false);
    // Same contract: forgetSavedOrder filters savedOrder, so the stub — which
    // has no savedOrder — returns false to signal "nothing was forgotten".
    expect(api.forgetSavedOrder!("x")).toBe(false);
    // And dropPersistedLayerState, which erases stored state, cannot claim to
    // have erased anything on a stub that has no store.
    expect(api.dropPersistedLayerState!("x")).toBe(false);
    // Calling bringLayerToFront on the lightweight stub must not throw — it's
    // a no-op because there's no registry to reorder.
    expect(api.bringLayerToFront("x")).toBeUndefined();
    // false, not undefined: the stub is a real method, so callers can tell a
    // no-LayerControl call apart from an unknown id on a live one.
    expect(api.setVisible("x", false)).toBe(false);
    // reveal is UI-only; the lightweight stub has no panel to reveal into.
    expect(api.reveal("x")).toBe(false);
    expect(api.extractPoints("x")).toEqual([]);
    // touchLayer returns false on the stub — no registry to mark as touched.
    expect(api.touchLayer!("x")).toBe(false);
  });

  it("forEachPoint on the lightweight stub visits no points", () => {
    // The stub has no registry, so forEachPoint must be a true empty walk: it
    // invokes the callback zero times and returns undefined, rather than
    // inventing a layer or throwing for an unknown id.
    const api = ensureLayerAPI(map);
    const seen: unknown[] = [];
    expect(api.forEachPoint).toBeTypeOf("function");
    expect(api.forEachPoint!("unknown", point => seen.push(point))).toBeUndefined();
    expect(seen).toEqual([]);
  });

  it("does not expose moveLayerUp / moveLayerDown — only LayerController reorders", () => {
    // These are declared optional on LayerAPI precisely so the lightweight stub
    // stays registry-free. A real no-op here would be a false contract: the
    // stub has no registry to reorder, so the methods are omitted rather than
    // returning a permanent `false`.
    const api = ensureLayerAPI(map);
    expect(api.moveLayerUp).toBeUndefined();
    expect(api.moveLayerDown).toBeUndefined();
  });

  it("does not expose intentVisible — no intent store", () => {
    // The lightweight stub carries no intent storage, so the slot is omitted
    // rather than stubbed with a lie. A consumer reads `undefined` and falls
    // back to `true` (visible).
    const api = ensureLayerAPI(map);
    expect(api.intentVisible).toBeUndefined();
  });

  it("does not expose getFeatureCount — no registry, so a caller sees no count, never a false 0", () => {
    // The lightweight stub has no registry to count from, so the slot is
    // omitted rather than filled with a stand-in. A `() => 0` would report a
    // registered layer with zero features, which a host renders as a count.
    // `undefined` is the only honest answer — the caller shows no count at all.
    const api = ensureLayerAPI(map);
    expect(api.getFeatureCount).toBeUndefined();
  });

  it("layers is a frozen empty array", () => {
    const api = ensureLayerAPI(map);
    expect(Object.isFrozen(api.layers)).toBe(true);
    expect(Array.isArray(api.layers)).toBe(true);
  });

  it("exposes the shared capability table by reference, never a copy", () => {
    // Feature detection must not depend on which implementation is mounted: a
    // same-value copy lets the two drift, so identity is the contract.
    const api = ensureLayerAPI(map);
    expect(api.capabilities).toBe(LAYER_API_CAPABILITIES);
    expect(Object.isFrozen(api.capabilities)).toBe(true);
    expect(Object.isFrozen(api.capabilities.register)).toBe(true);
    expect(Object.isFrozen(api.capabilities.filter)).toBe(true);
    expect(api.capabilities.version).toBe(5);
  });

  it("answers visibilityOf with null — no registry, no verdict", () => {
    // A verdict needs the six factors; the stub has no registry, so it reports
    // "unregistered" (null) instead of fabricating a visible layer.
    const api = ensureLayerAPI(map);
    expect(api.visibilityOf("x")).toBeNull();
    expect(api.visibilityOf("")).toBeNull();
  });
});

describe("LayerAPI contract", () => {
  it("moveLayerUp / moveLayerDown are declared optional, matching the no-registry stub", () => {
    // LayerController implements the full LayerAPI (class `implements LayerAPI`),
    // so a regression here — e.g. making either method required — would break
    // the lightweight stub's `satisfies LayerAPI`. `tsc --noEmit` covers the
    // implements side; this pins the optionality that keeps the stub
    // registry-free instead of forcing two dead no-ops into it.
    const layerApiBody = typeSource.slice(typeSource.indexOf("interface LayerAPI"));
    expect(layerApiBody).toMatch(/moveLayerUp\?:\s*\(/);
    expect(layerApiBody).toMatch(/moveLayerDown\?:\s*\(/);
  });

  it("getFeatureCount is optional and returns the null/undefined contract", () => {
    // The return type must admit both no-value states so the contract
    // survives the type checker: null = id not registered, undefined = id
    // exists but has no countable features (a BASE role, a provider-less
    // Canvas, an unknown non-container). The stub omits the slot, so a
    // consumer additionally falls back to "no count" on `undefined`.
    const layerApiBody = typeSource.slice(typeSource.indexOf("interface LayerAPI"));
    expect(layerApiBody).toMatch(/getFeatureCount\?:\s*\(/);
    expect(layerApiBody).toMatch(
      /getFeatureCount\?:\s*\(id: string\) => number \| null \| undefined/,
    );
  });
});

describe("LayerAPI documentation pins", () => {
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

describe("requireLayerAPI", () => {
  const T = (s: string) => s;

  it("throws when LayerAPI is missing", () => {
    const map = {
      foliplus: {
        hint: { set: mockShowHint, clear: vi.fn(), registerIcon: vi.fn() },
      },
    } as any;
    expect(() => requireLayerAPI("Test", T, map)).toThrow("no_layercontrol");
    expect(mockShowHint).toHaveBeenCalled();
  });

  it("throws when LayerAPI is missing even without the hint API", () => {
    const map = { foliplus: {} } as any;
    expect(() => requireLayerAPI("Test", T, map)).toThrow("no_layercontrol");
  });

  it("accepts the registered LayerControl", () => {
    const api = {
      get layers() {
        return [];
      },
    } as any;
    const map = { foliplus: { LayerAPI: api } };
    registerLayerControl(map as any, api);
    expect(requireLayerAPI("Test", T, map as any)).toBe(api);
  });

  it("throws for ensureLayerAPI's lightweight stub (no registered owner)", () => {
    // Without the owner table, a lightweight stub installed by another
    // foliplus subsystem (hint/mode/interaction) would silently pass
    // requireLayerAPI, letting Export run without a real LayerControl.
    const api = { layers: [] } as any;
    const map = {
      foliplus: {
        hint: { set: mockShowHint, clear: vi.fn(), registerIcon: vi.fn() },
        LayerAPI: api,
      },
    } as any;
    expect(() => requireLayerAPI("Test", T, map)).toThrow("no_layercontrol");
    expect(mockShowHint).toHaveBeenCalled();
  });

  it("ignores a tampered layers read: the owner table is the verdict", () => {
    // A layers getter on the mounted object cannot fake an owner...
    const sniffed = {
      get layers() {
        return [];
      },
    } as any;
    const map = {
      foliplus: {
        hint: { set: mockShowHint, clear: vi.fn(), registerIcon: vi.fn() },
        LayerAPI: sniffed,
      },
    } as any;
    expect(() => requireLayerAPI("Test", T, map)).toThrow("no_layercontrol");
    // ...and a plain data property cannot hide a registered one.
    const owner = { layers: [] } as any;
    registerLayerControl(map, owner);
    expect(requireLayerAPI("Test", T, map)).toBe(owner);
  });
});

describe("LayerControl owner table", () => {
  const owner = (): { layers: never[] } => ({ layers: [] });

  it("registers one owner and answers it back", () => {
    const map = {} as L.Map;
    expect(hasLayerControl(map)).toBe(false);
    expect(registerLayerControl(map, owner() as any)).toBe(true);
    expect(hasLayerControl(map)).toBe(true);
    expect(layerControlOf(map)).toBeDefined();
  });

  it("keeps the first owner when a second control registers", () => {
    const map = {} as L.Map;
    const first = owner();
    expect(registerLayerControl(map, first as any)).toBe(true);
    expect(registerLayerControl(map, owner() as any)).toBe(false);
    expect(layerControlOf(map)).toBe(first);
  });

  it("re-registering the same owner is a no-op success", () => {
    const map = {} as L.Map;
    const first = owner();
    registerLayerControl(map, first as any);
    expect(registerLayerControl(map, first as any)).toBe(true);
    expect(layerControlOf(map)).toBe(first);
  });

  it("unregisters only its own owner", () => {
    const map = {} as L.Map;
    const first = owner();
    registerLayerControl(map, first as any);
    unregisterLayerControl(map, owner() as any);
    expect(layerControlOf(map)).toBe(first);
    unregisterLayerControl(map, first as any);
    expect(hasLayerControl(map)).toBe(false);
  });

  it("a map is claimable again after its owner leaves", () => {
    const map = {} as L.Map;
    const first = owner();
    const next = owner();
    registerLayerControl(map, first as any);
    unregisterLayerControl(map, first as any);
    expect(registerLayerControl(map, next as any)).toBe(true);
    expect(layerControlOf(map)).toBe(next);
  });
});
