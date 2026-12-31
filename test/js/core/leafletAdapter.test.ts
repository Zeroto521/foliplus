import { asInvalidInput } from "#test/fixture.js";
import { readFileSync, readdirSync } from "fs";
import * as RealLeaflet from "leaflet";
import { join, resolve } from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as adapter from "#core/leafletAdapter.js";
import adapterSource from "#core/leafletAdapter?raw";

// `getRendererFor` builds an SVG renderer; the shared Leaflet mock carries no
// `svg` factory because no other module in this file needs one.
beforeEach(() => {
  window.L.svg = vi.fn(() => ({ addTo: vi.fn() }));
});

afterEach(() => {
  for (const el of paneContainers.splice(0)) el.remove();
});

// ── Static guard: the named private surface ─────────────────────
//
// Leaflet exposes no API for pane teardown, for a renderer's root element, or
// for a layer's DOM nodes — so those reaches cannot be eliminated, only
// confined. Confining them to one module is what makes a Leaflet upgrade a
// single-file problem, and this scan is what keeps them confined.
//
// WHAT THIS COVERS — exactly these twenty-three field names, and nothing else:
//   _panes, _paneRenderers              (pane registry: adapter-owned)
//   _container, _icon, _image, _initInteraction, _layers, _map, _path, _shadow
//                                       (leaf + renderer internals: adapter-owned)
//   _eventParents                       (leaf parent registry: adapter-owned)
//   _topClusterLevel                    (cluster level marker: adapter-owned)
//   _url                                (tile URL template: adapter-owned)
//   _radius, _mRadius                   (pixel-radius carrier: adapter-owned)
//   _attributions, _update              (attribution control: adapter-owned)
//   _closeButton                        (popup close button: adapter-owned)
//   _createImg, _setIconStyles          (marker icon build: adapter-owned)
//   _removeIcon, _removeShadow          (marker detach: adapter-owned)
// It is not a claim about "every private reach". Fields outside this set —
// `Marker._latlng`, anything a future Leaflet adds — are simply not watched.
// Widening the set is the way to widen the guard.
//
// Anchoring: four branches, each deliberately narrow rather than one wide
// pattern that would match loosely inside strings.
//
//   1. Dot-anchored — `layer._map`. These twenty-one names are generic enough
//      that a bare word would false-positive (`_update`, `_path`, `_map`).
//   2. Bare pane-registry names — `_panes`, `_paneRenderers`. Distinctive enough
//      to match without an anchor, which is what catches `map["_panes"]` and
//      `const { _panes } = map`.
//   3. String-keyed — `map["_map"]`, `Reflect.set(x, "_map", v)`,
//      `Object.getOwnPropertyDescriptor(m, "_layers")`. The quotes confine the
//      match to a key, and the required trailing `]` or `,` keeps out a string
//      that merely *contains* the name: `"type_color_map"` fails because the
//      quote is not immediately before `_map`, and
//      `getOwnPropertyDescriptor(api, "layers")` fails because there is no
//      leading underscore.
//   4. Bare token in a declaration destructuring — `const { _map } = layer`,
//      `const { _layers: ls } = m`. Anchored on a declaration keyword, not on
//      `{`: a bare `{ _name` also matches a *type* property
//      (`type X = L.Layer & { _map?: L.Map | null }`), which declares a field
//      instead of reaching one — six such sites live in this module alone and
//      would fail the scan.
//
// Still not caught, and worth knowing: a pattern element after another
// (`const { a, _map } = m`), a parameter destructure (`function f({ _map })`),
// a key held in a variable (`const k = "_map"; map[k]`), and a key used in any
// position other than the three examples above (`const k = "_map"` alone).
//
// `this.` is excluded by lookbehind, because the reach this module owns is one
// that goes *inward* at another object's private field. `this._map` in
// BaseControl.ts and ScaleControl/index.ts is Leaflet's own field on the
// L.Control subclass they *are* (set by Control.addTo) — their own state, not
// an inward reach. The `\b` is what makes the exclusion tight: bare
// `(?<!this)` would also exempt `_this._map`, where `_this` is `this` held
// under another name and the field is reached *through* it — an inward reach
// all the same. Only the dot-anchored branch carries the lookbehind, so a
// further hop (`this.foo._map`) is still caught.
//
// Comments are stripped before matching, so the prose above and in the sources
// may name the fields freely; that is where the why lives. String literals are
// deliberately NOT stripped: branch 3 reads them, so removing the literals
// would hide the `["_map"]` form it exists to catch. `"type_color_map"` and
// `${position}_container` still do not match — the anchors are what exclude
// them, not the stripping.
//
// The field list is reused by branches 1, 3 and 4, so the pattern is built
// rather than written as a literal. The quote class is a plain template
// literal, because a backtick cannot appear inside a raw one.
const FIELD_NAMES =
  "attributions|closeButton|container|createImg|eventParents|icon|image|initInteraction|layers|map|mRadius|path|radius|removeIcon|removeShadow|resetView|setIconStyles|shadow|topClusterLevel|update|url";
const QUOTES = `['"\`]`;

const PRIVATE_FIELD_RE = new RegExp(
  // The segments stay separate on purpose: `String.raw` keeps `\.` / `\b` as
  // regex escapes, while the quote branch needs a cooked `\\` to match one
  // backslash. One template cannot carry both readings.
  // eslint-disable-next-line prefer-template
  String.raw`(?<!\bthis)\._(?:${FIELD_NAMES})\b` +
    String.raw`|\b_(?:panes|paneRenderers)\b` +
    `|${QUOTES}_(?:${FIELD_NAMES})${QUOTES}(?=[\\],)])` +
    String.raw`|\b(?:const|let|var)\s*\{\s*_(?:${FIELD_NAMES})\b`,
  "g",
);

const COMMENT_RE = /\/\/[^\n]*|\/\*[\s\S]*?\*\//g;

const codeOnly = (src: string): string => src.replace(COMMENT_RE, " ");

// Counted exceptions to the charter, named by file and count so a *new* reach
// in that file still fails. Empty: no production module outside the adapter is
// allowed to reach one of the named private fields. Adding an entry here means
// deciding that a specific file must be permitted a bounded set of reaches, so
// the change is visible as a change to this constant rather than as a silently
// widened scan.
const OUT_OF_CHARTER: ReadonlyArray<{ f: string; n: number }> = [];

const ADAPTER = "foliplus/js/core/leafletAdapter.ts";

const REPO_ROOT = process.cwd();
const JS_ROOT = resolve(REPO_ROOT, "foliplus/js");

const walk = (dir: string): string[] => {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".d.ts")) {
      out.push(full);
    }
  }
  return out;
};

const rel = (p: string) => p.slice(REPO_ROOT.length + 1).replace(/\\/g, "/");
const code = (p: string) => codeOnly(readFileSync(p, "utf-8"));

const adapterPath = resolve(JS_ROOT, "core/leafletAdapter.ts");
const sources = walk(JS_ROOT);

describe("leafletAdapter is the only module touching the named Leaflet privates", () => {
  it("scans a non-trivial production tree", () => {
    expect(sources.length).toBeGreaterThanOrEqual(80);
  });

  it("confines every named reach to the adapter or to a counted exception", () => {
    // The exception list is currently empty — that is the state the guard
    // asserts on, so a new allowance shows up as an edit to the array and to
    // this assertion together, not as a quietly widened scan.
    expect(OUT_OF_CHARTER).toHaveLength(0);
    const allowances = new Map(
      OUT_OF_CHARTER.map(({ f, n }) => [`foliplus/js/${f}`, n]),
    );
    const problems: string[] = [];
    for (const file of sources) {
      const name = rel(file);
      if (name === ADAPTER) continue;
      const found = (code(file).match(PRIVATE_FIELD_RE) || []).length;
      const allowed = allowances.get(name) ?? 0;
      if (found > allowed) {
        problems.push(
          `${name}: ${found}${allowed ? ` > ${allowed}` : " (no allowance)"}`,
        );
      }
    }
    expect(problems).toEqual([]);
  });

  it("every counted exception is still exactly as large as recorded", () => {
    // An allowance that outlives its reach would quietly cover the next one.
    for (const { f, n } of OUT_OF_CHARTER) {
      expect(code(resolve(JS_ROOT, f)).match(PRIVATE_FIELD_RE) || [], f).toHaveLength(
        n,
      );
    }
  });

  it("the adapter really holds all of them, so the scan cannot pass vacuously", () => {
    // A match is either `._icon` (dot-anchored), `_panes` (bare alternative),
    // or `"_map"` (string-keyed from primeControlMap's Reflect.set); each is
    // stripped to the field name so the set says which fields are touched.
    const found = (code(adapterPath).match(PRIVATE_FIELD_RE) || []).map(m =>
      m.replace(/^\W+|\W+$/g, ""),
    );
    // Sorted by code unit, which is why _paneRenderers precedes _panes and
    // _update precedes _url (the deciding character is p, then r). `_shadow`
    // is the marker-shadow reach the carrier fix added (layerShadow) — it
    // used to be comment-only here, which is exactly how the shadow escaped
    // every pane write for so long.
    expect([...new Set(found)].sort()).toEqual([
      "_attributions",
      "_closeButton",
      "_container",
      "_createImg",
      "_eventParents",
      "_icon",
      "_image",
      "_initInteraction",
      "_layers",
      "_mRadius",
      "_map",
      "_paneRenderers",
      "_panes",
      "_path",
      "_radius",
      "_removeIcon",
      "_removeShadow",
      "_setIconStyles",
      "_shadow",
      "_topClusterLevel",
      "_update",
      "_url",
    ]);
  });

  it("matches the pane registry through both anchors, and no false friend", () => {
    const matched = (src: string) => src.match(PRIVATE_FIELD_RE) ?? [];
    // Branch 2: distinctive enough to match bare, which is what catches a
    // string key or a destructuring of them.
    expect(matched("map._panes")).toEqual(["_panes"]);
    expect(matched("map._paneRenderers")).toEqual(["_paneRenderers"]);
    expect(matched('map["_panes"]')).toEqual(["_panes"]);
    expect(matched("const { _panes } = map")).toEqual(["_panes"]);
    expect(matched("_this._panes")).toEqual(["_panes"]);
    // False friends the anchors keep out.
    expect(matched('"type_color_map"')).toEqual([]);
    expect(matched("type_color_map")).toEqual([]);
    expect(matched("${position}_container")).toEqual([]);
  });

  it("catches a string-keyed reach, and not a name that merely looks like one", () => {
    const matched = (src: string) => src.match(PRIVATE_FIELD_RE) ?? [];
    expect(matched('map["_map"]')).toEqual(['"_map"']);
    expect(matched("map['_layers']")).toEqual(["'_layers'"]);
    // The shape the adapter uses to prime a control's map — branch 3 exists to
    // catch it, which is why it lives in the adapter rather than a component.
    expect(matched('Reflect.set(scaleCtrl, "_map", value)')).toEqual(['"_map"']);
    expect(matched('Object.getOwnPropertyDescriptor(m, "_layers")')).toEqual([
      '"_layers"',
    ]);
    // Branch 3 has no `this.` lookbehind: a further hop is still an inward
    // reach, regardless of how the key is quoted.
    expect(matched('this.foo["_map"]')).toEqual(['"_map"']);
    expect(matched("this.foo[`_map`]")).toEqual(["`_map`"]);
    // False friends. Both occur in the production tree.
    expect(matched('Object.getOwnPropertyDescriptor(api, "layers")')).toEqual([]);
    expect(matched('translate("map")')).toEqual([]);
    expect(matched('"type_color_map"')).toEqual([]);
    expect(matched('"${position}_container"')).toEqual([]);
    // Residual gap: a key held in a variable, or in a value position.
    expect(matched('const k = "_map"; map[k]')).toEqual([]);
  });

  it("catches a bare token in a destructuring, not a type declaration of one", () => {
    const matched = (src: string) => src.match(PRIVATE_FIELD_RE) ?? [];
    expect(matched("const { _map } = layer")).toEqual(["const { _map"]);
    expect(matched("const { _layers: ls } = m")).toEqual(["const { _layers"]);
    expect(matched("let { _icon } = node")).toEqual(["let { _icon"]);
    // A type member declares the same name and is not a reach. This is why the
    // branch is anchored on a declaration keyword rather than on `{` — the
    // adapter alone holds six of them.
    expect(matched("type X = L.Layer & { _map?: L.Map | null }")).toEqual([]);
    expect(
      matched("type translate = {\n  _layers?: Record<string, L.Layer>;\n}"),
    ).toEqual([]);
    // Residual gaps, documented above: another element first, or a parameter.
    expect(matched("const { a, _map } = m")).toEqual([]);
    expect(matched("function f({ _map }) {}")).toEqual([]);
  });

  it("excludes only `this._map`, because that is Leaflet's own field", () => {
    const matched = (src: string) => src.match(PRIVATE_FIELD_RE) ?? [];
    expect(matched("this._map")).toEqual([]);
    expect(matched("ensureEvents(this._map)")).toEqual([]);
    // A further hop is still an inward reach.
    expect(matched("this.foo._map")).toEqual(["._map"]);
    expect(matched("layer._map")).toEqual(["._map"]);
    // So is `this` held under another name: same private field, reached through
    // the alias. `\b` is what keeps the exclusion to the identifier alone.
    expect(matched("_this._map")).toEqual(["._map"]);
    expect(matched("const _this = this; _this._map")).toEqual(["._map"]);
    expect(matched("window._this._map")).toEqual(["._map"]);
  });
});

// ── The adapter itself ─────────────────────────────────────────
//
// `_map` is `protected` on Leaflet's Layer. A public declaration stops Marker
// from being assignable to Layer, which every `map.eachLayer` consumer in the
// tree depends on — so that probe narrows to the one field it reads. `_url`
// is declared on TileLayer, but the probes take the whole layer tree: callers
// hand over whatever a registry holds and deliberately do not narrow with
// `instanceof`. That is the whole type-system cost of this module, and it is
// held here.
describe("source pins", () => {
  it("narrows to a private field, never through `unknown`", () => {
    expect(adapterSource).not.toMatch(/\bas\s+(unknown|any)\b/);
    expect(adapterSource.match(/as [A-Z]\w+/g)).toEqual([
      "as LayerWithMap",
      "as LayerWithUrl",
      "as RadiusInternals",
    ]);
  });

  it("imports nothing, so it can hold no state and form no cycle", () => {
    expect(adapterSource).not.toMatch(/^\s*import\b/m);
  });

  it("exports the private reaches and the relocation primitives, never a bare public hop", () => {
    // A forwarder over Leaflet's public API would add a call without removing a
    // private reach. `destroyPane` and `getRendererFor` are here because both
    // have to agree with `_paneRenderers`. `setPaneZ` and the like stay out: a
    // plain DOM write is exactly the hop this charter refuses.
    expect(Object.keys(adapter).sort()).toEqual([
      "applyIconStyles",
      "attributionEntries",
      "destroyPane",
      "eventParentsOf",
      "getRendererContainer",
      "getRendererFor",
      "hasAttachedPath",
      "hasTopClusterLevel",
      "iconImageFactory",
      "imageOverlayElementOf",
      "internalLayers",
      "isGroupLike",
      "isPixelRadiusLeaf",
      "layerElements",
      "layerIcon",
      "layerMap",
      "layerShadow",
      "layerUrl",
      "mountedIconElement",
      "primeControlMap",
      "refreshAttributions",
      "reinitInteraction",
      "removeMarkerIcons",
      "scaleUpdateFn",
      "setPopupCloseTitle",
    ]);
  });
});

/** A genuine map carrying the two pane registries the adapter reads. The
 *  registries are the adapter's own read surface, mounted on the instance by
 *  name; pane creation goes through the real createPane. */
const paneContainers: HTMLElement[] = [];
const makeMap = (panes: Record<string, HTMLElement> = {}): RealLeaflet.Map => {
  const el = document.createElement("div");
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
  paneContainers.push(el);
  const map = RealLeaflet.map(el, {
    zoomAnimation: false,
    fadeAnimation: false,
    markerZoomAnimation: false,
  }).setView([0, 0], 2);
  for (const [name, pane] of Object.entries(panes)) {
    map.createPane(name);
    const created = map.getPane(name)!;
    created.replaceWith(pane);
  }
  Object.defineProperties(map, {
    _panes: { value: panes, configurable: true, writable: true },
    _paneRenderers: { value: {}, configurable: true, writable: true },
  });
  return map;
};
const paneRenderersOf = (map: RealLeaflet.Map): Record<string, unknown> =>
  (map as { _paneRenderers: Record<string, unknown> })._paneRenderers;
const panesOf = (map: RealLeaflet.Map): Record<string, HTMLElement> =>
  (map as { _panes: Record<string, HTMLElement> })._panes;

/** A stub for the two probes whose parameter is Leaflet's own type. Their field
 *  is `protected`, so the shape cannot be written as an object literal — the
 *  stub is built instead, and the probe only ever reads the field it names. */
const leafStub = (fields: object) => Object.assign(Object.create(null), fields);

describe("iconImageFactory / applyIconStyles", () => {
  it("returns the icon's private factory bound to the icon", () => {
    const img = document.createElement("img");
    const icon = leafStub({
      _createImg(this: unknown) {
        return this === icon ? img : document.createElement("img");
      },
    });
    const factory = adapter.iconImageFactory(icon);
    expect(factory).not.toBeNull();
    expect(factory!()).toBe(img);
  });

  it("answers null for a missing or non-function hook, without throwing", () => {
    expect(adapter.iconImageFactory(leafStub({}))).toBeNull();
    expect(adapter.iconImageFactory(leafStub({ _createImg: 42 }))).toBeNull();
    expect(adapter.iconImageFactory(leafStub({ _createImg: "x" }))).toBeNull();
  });

  it("applyIconStyles calls the hook bound to the icon, and no-ops when absent", () => {
    const img = document.createElement("img");
    const seen: Array<[unknown, HTMLElement, string]> = [];
    const icon = leafStub({
      _setIconStyles(this: unknown, el: HTMLElement, name: string) {
        seen.push([this, el, name]);
      },
    });
    adapter.applyIconStyles(icon, img, "icon");
    expect(seen).toEqual([[icon, img, "icon"]]);
    adapter.applyIconStyles(leafStub({}), img, "icon");
    adapter.applyIconStyles(leafStub({ _setIconStyles: 7 }), img, "icon");
    expect(seen).toHaveLength(1);
  });
});

describe("destroyPane", () => {
  it("detaches the element and clears both registries", () => {
    const pane = document.createElement("div");
    document.body.appendChild(pane);
    const map = makeMap({ heat: pane });
    paneRenderersOf(map).heat = { id: "r" };
    adapter.destroyPane(map, "heat");
    expect(pane.parentNode).toBeNull();
    expect(panesOf(map).heat).toBeUndefined();
    // getRenderer() re-adds a renderer it finds off the map, so a stale entry
    // would resurrect the dead renderer into the removed pane.
    expect(paneRenderersOf(map).heat).toBeUndefined();
  });

  it("unbinds a live renderer before dropping its record", () => {
    // `map.removeLayer` is what unbinds the renderer's map listeners
    // (zoom / moveend / viewreset) and detaches its SVG root — leaving it
    // registered grows that listener set on every add/remove cycle.
    const map = makeMap();
    const renderer = RealLeaflet.layerGroup().addTo(map);
    paneRenderersOf(map).heat = renderer;
    const removeSpy = vi.spyOn(map, "removeLayer");
    adapter.destroyPane(map, "heat");
    expect(removeSpy).toHaveBeenCalledWith(renderer);
    expect(paneRenderersOf(map).heat).toBeUndefined();
  });

  it("leaves a sibling pane registered and attached", () => {
    const heat = document.createElement("div");
    const other = document.createElement("div");
    document.body.append(heat, other);
    const map = makeMap({ heat, other });
    adapter.destroyPane(map, "heat");
    expect(panesOf(map).heat).toBeUndefined();
    expect(panesOf(map).other).toBe(other);
    // A genuine pane lives inside the map container (createPane parented
    // it there); destroying a sibling must leave it attached and reachable.
    expect(other.parentNode).not.toBeNull();
    expect(map.getPane("other")).toBe(other);
  });

  it("tolerates a map whose registries are absent", () => {
    const map = makeMap();
    Object.defineProperty(map, "_panes", { value: undefined, configurable: true });
    Object.defineProperty(map, "_paneRenderers", {
      value: undefined,
      configurable: true,
    });
    // A genuine getPane reads the (now absent) _panes registry itself, so
    // neutralize it: this case exercises the adapter's own absent-registry
    // guards, not Leaflet's pane lookup.
    Object.defineProperty(map, "getPane", {
      value: () => undefined,
      configurable: true,
    });
    expect(() => adapter.destroyPane(map, "never-created")).not.toThrow();
  });
});

describe("getRendererFor", () => {
  it("adopts the renderer Leaflet already registered for the pane", () => {
    const existing = { id: "r" };
    const map = makeMap();
    paneRenderersOf(map).p = existing;
    expect(adapter.getRendererFor(map, "p")).toBe(existing);
    expect(window.L.svg).not.toHaveBeenCalled();
  });

  it("builds one and registers it under the pane name", () => {
    const map = makeMap();
    const built = adapter.getRendererFor(map, "p");
    expect(window.L.svg).toHaveBeenCalledWith({ pane: "p" });
    expect(paneRenderersOf(map).p).toBe(built);
    expect(built?.addTo).toBeDefined();
  });

  it("degrades to null when the renderer cannot be built", () => {
    const map = makeMap();
    window.L.svg = vi.fn(() => {
      throw new Error("no svg");
    });
    expect(adapter.getRendererFor(map, "p")).toBeNull();
  });
});

describe("internalLayers", () => {
  it("reads the child registry of a map or a group", () => {
    const a = {};
    expect(adapter.internalLayers({ _layers: { a } })).toEqual({ a });
    // An empty registry is still a registry: callers branch on its presence.
    expect(adapter.internalLayers({ _layers: {} })).toEqual({});
  });

  it("is undefined for a node without one", () => {
    // The node itself is guaranteed by the caller; the field is what is probed.
    expect(adapter.internalLayers({})).toBeUndefined();
    expect(adapter.internalLayers({ _layers: undefined })).toBeUndefined();
  });
});

describe("isGroupLike", () => {
  it("accepts Leaflet's own eachLayer", () => {
    expect(adapter.isGroupLike({ eachLayer: () => {} })).toBe(true);
  });

  it("accepts the child registry a non-Leaflet wrapper carries", () => {
    expect(adapter.isGroupLike({ _layers: {} })).toBe(true);
  });

  it("rejects a leaf that carries neither", () => {
    expect(adapter.isGroupLike(new RealLeaflet.Layer({}))).toBe(false);
    expect(adapter.isGroupLike({})).toBe(false);
  });
});

describe("isPixelRadiusLeaf", () => {
  const cm = () => ({ _radius: 8, getRadius: () => 8, setRadius: () => {} });

  it("accepts a CircleMarker-shaped leaf", () => {
    expect(adapter.isPixelRadiusLeaf(cm())).toBe(true);
  });

  it("rejects a metre-radius circle before it is attached", () => {
    // `_mRadius` is the discriminator: Circle inherits `getRadius` from
    // CircleMarker, so the reader alone cannot tell them apart.
    expect(
      adapter.isPixelRadiusLeaf({
        _mRadius: 500,
        getRadius: () => 500,
        setRadius: () => {},
      }),
    ).toBe(false);
  });

  it("still rejects a metre-radius circle after `_project` wrote a pixel radius", () => {
    // `_project` derives `_radius` from the metre radius on attach, which is
    // exactly when the layer enters the list — the discriminator must hold
    // either way, not only off the map.
    expect(
      adapter.isPixelRadiusLeaf({
        _mRadius: 500,
        _radius: 20,
        getRadius: () => 500,
        setRadius: () => {},
      }),
    ).toBe(false);
  });

  it("requires a real writer and a numeric `_radius`", () => {
    expect(adapter.isPixelRadiusLeaf({ _radius: 8, getRadius: () => 8 })).toBe(false);
    expect(
      adapter.isPixelRadiusLeaf({
        _radius: "8",
        getRadius: () => 8,
        setRadius: () => {},
      }),
    ).toBe(false);
    expect(adapter.isPixelRadiusLeaf({ getRadius: () => 8, setRadius: () => {} })).toBe(
      false,
    );
    expect(adapter.isPixelRadiusLeaf({})).toBe(false);
  });
});

describe("getRendererContainer", () => {
  it("reads the renderer's root element", () => {
    const container = document.createElement("div");
    expect(adapter.getRendererContainer({ _container: container })).toBe(container);
  });

  it("is null for a null renderer or one with no container", () => {
    expect(adapter.getRendererContainer(null)).toBeNull();
    expect(adapter.getRendererContainer({})).toBeNull();
  });
});

describe("layerIcon / layerElements", () => {
  it("layerElements collects whichever node the layer type populated", () => {
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    const icon = document.createElement("img");
    expect(adapter.layerElements({ _path: path })).toEqual([path]);
    expect(adapter.layerElements({ _icon: icon })).toEqual([icon]);
    expect(adapter.layerElements({})).toEqual([]);
  });

  it("layerIcon is the icon alone, since the caller skips it in the manual pass", () => {
    const icon = document.createElement("img");
    expect(adapter.layerIcon({ _icon: icon })).toBe(icon);
    expect(adapter.layerIcon({})).toBeNull();
  });
});

describe("imageOverlayElementOf", () => {
  const saved = window.L.ImageOverlay;

  beforeEach(() => {
    window.L.ImageOverlay = RealLeaflet.ImageOverlay;
  });

  afterEach(() => {
    window.L.ImageOverlay = saved;
  });

  it("returns the ImageOverlay's painted <img>", () => {
    const img = document.createElement("img");
    const overlay = new RealLeaflet.ImageOverlay("http://x/img.png", [
      [0, 0],
      [1, 1],
    ]);
    Object.defineProperty(overlay, "_image", { value: img, configurable: true });
    expect(adapter.imageOverlayElementOf(overlay)).toBe(img);
  });

  it("is null for a node that is not an ImageOverlay, without throwing", () => {
    expect(adapter.imageOverlayElementOf(new RealLeaflet.Layer({}))).toBeNull();
    expect(adapter.imageOverlayElementOf(new RealLeaflet.Marker([0, 0]))).toBeNull();
  });

  it("is null when Leaflet has no ImageOverlay constructor (stripped mock)", () => {
    const desc = Object.getOwnPropertyDescriptor(window.L, "ImageOverlay");
    Object.defineProperty(window.L, "ImageOverlay", {
      value: undefined,
      configurable: true,
    });
    try {
      expect(adapter.imageOverlayElementOf(new RealLeaflet.Layer({}))).toBeNull();
    } finally {
      if (desc) Object.defineProperty(window.L, "ImageOverlay", desc);
    }
  });
});

describe("eventParentsOf", () => {
  it("returns the layer's Leaflet parent registry", () => {
    const parent = new RealLeaflet.LayerGroup();
    const leaf = new RealLeaflet.Marker([0, 0]);
    Object.defineProperty(leaf, "_eventParents", {
      value: { 7: parent },
      configurable: true,
    });
    const record = adapter.eventParentsOf(leaf);
    expect(record).toEqual({ 7: parent });
  });

  it("is null for a layer that carries no parent registry, without throwing", () => {
    expect(adapter.eventParentsOf(new RealLeaflet.Layer({}))).toBeNull();
  });

  it("is null when the registry is absent and passes an empty one through", () => {
    const leaf = new RealLeaflet.Marker([0, 0]);
    Object.defineProperty(leaf, "_eventParents", {
      value: {},
      configurable: true,
    });
    // An empty record is a real (if useless) registry — the same pass-through
    // the other adapter reads do (`_url`, `_map`). Callers treat both empty and
    // absent as "no parents"; geometry's walk yields nothing either way.
    expect(adapter.eventParentsOf(leaf)).toEqual({});
  });
});

describe("hasTopClusterLevel", () => {
  it("is true for a layer carrying the cluster level marker", () => {
    const layer = new RealLeaflet.LayerGroup();
    Object.defineProperty(layer, "_topClusterLevel", {
      value: { getChildCount: () => 1 },
      configurable: true,
    });
    expect(adapter.hasTopClusterLevel(layer)).toBe(true);
  });

  it("is false for an ordinary layer and for an absent marker", () => {
    expect(adapter.hasTopClusterLevel(new RealLeaflet.LayerGroup())).toBe(false);
    expect(adapter.hasTopClusterLevel(new RealLeaflet.Layer({}))).toBe(false);
  });
});

describe("hasAttachedPath", () => {
  it("is true only while the path element is in the document", () => {
    const el = document.createElementNS("http://www.w3.org/2000/svg", "path");
    expect(adapter.hasAttachedPath({ _path: el })).toBe(false);
    document.body.appendChild(el);
    expect(adapter.hasAttachedPath({ _path: el })).toBe(true);
    expect(adapter.hasAttachedPath({})).toBe(false);
  });
});

describe("reinitInteraction", () => {
  it("calls the hook with the layer as its receiver", () => {
    // Leaflet's _initInteraction reads the layer off `this`, so a detached call
    // would register the hit target on nothing.
    const seen: unknown[] = [];
    const marker = {
      _initInteraction() {
        seen.push(this);
      },
    };
    expect(adapter.reinitInteraction(marker)).toBe(true);
    expect(seen).toEqual([marker]);
  });

  it("reports false when the layer has no hook, without throwing", () => {
    expect(adapter.reinitInteraction({})).toBe(false);
  });
});

describe("layerMap / layerUrl", () => {
  it("layerMap returns the map a layer is attached to, null when detached", () => {
    const map = { id: "map" };
    expect(adapter.layerMap(leafStub({ _map: map }))).toBe(map);
    expect(adapter.layerMap(leafStub({}))).toBeNull();
  });

  it("layerUrl returns the tile URL template, null for a layer that has none", () => {
    // The probe takes the whole tree rather than narrowing with instanceof: a
    // registry holds whatever the map holds, and a non-tile entry answers null.
    expect(adapter.layerUrl(leafStub({ _url: "https://x/{z}/{y}/{x}.png" }))).toBe(
      "https://x/{z}/{y}/{x}.png",
    );
    expect(adapter.layerUrl(leafStub({}))).toBeNull();
    expect(adapter.layerUrl(leafStub({ options: {} }))).toBeNull();
  });
});

describe("attributionEntries / refreshAttributions", () => {
  it("hands over the control's own table by reference", () => {
    // Mutation must land in the control, so this is a live handover, not a copy.
    const table = { Leaflet: 1 };
    const ctrl = leafStub({ _attributions: table, _update: () => {} });
    const entries = adapter.attributionEntries(ctrl);
    expect(entries).toBe(table);
    entries["tile"] = 1;
    expect(ctrl._attributions).toEqual({ Leaflet: 1, tile: 1 });
  });

  it("refreshAttributions calls the control's own redraw", () => {
    const update = vi.fn();
    const ctrl = leafStub({ _attributions: {}, _update: update });
    adapter.refreshAttributions(ctrl);
    expect(update).toHaveBeenCalledTimes(1);
  });
});

describe("setPopupCloseTitle", () => {
  it("writes the title onto the popup's close button", () => {
    const btn = document.createElement("a");
    const popup = new RealLeaflet.Popup();
    Object.defineProperty(popup, "_closeButton", { value: btn, configurable: true });
    adapter.setPopupCloseTitle(popup, "Close");
    expect(btn.title).toBe("Close");
  });

  it("is a no-op when the popup is null", () => {
    expect(() => adapter.setPopupCloseTitle(null, "Close")).not.toThrow();
  });

  it("is a no-op when the popup has no close button", () => {
    expect(() =>
      adapter.setPopupCloseTitle(new RealLeaflet.Popup(), "Close"),
    ).not.toThrow();
  });
});

describe("primeControlMap", () => {
  class StubControl extends RealLeaflet.Control {
    override onAdd(): HTMLElement {
      return document.createElement("div");
    }
  }

  it("binds the map onto the control", () => {
    const map = makeMap();
    const ctrl = new StubControl();
    adapter.primeControlMap(ctrl, map);
    expect((ctrl as { _map?: unknown })._map).toBe(map);
  });

  it("overwrites an earlier binding, since the caller decides when to prime", () => {
    const map = makeMap();
    const ctrl = new StubControl();
    Object.defineProperty(ctrl, "_map", {
      value: makeMap(),
      configurable: true,
      writable: true,
    });
    adapter.primeControlMap(ctrl, map);
    expect((ctrl as { _map?: unknown })._map).toBe(map);
  });
});

describe("scaleUpdateFn", () => {
  it("returns the live _update function so the caller can unbind by identity", () => {
    const update = vi.fn();
    const ctrl = leafStub({ _update: update });
    expect(adapter.scaleUpdateFn(ctrl as { _update?: () => void })).toBe(update);
  });

  it("returns null when the instance has no _update at all", () => {
    expect(adapter.scaleUpdateFn({})).toBeNull();
  });

  it("returns null when _update is not callable, instead of handing a bad off handle", () => {
    expect(adapter.scaleUpdateFn({ _update: undefined })).toBeNull();
    // negative: a non-callable _update is outside the declared shape; the
    // guard must answer null rather than hand back a bad off handle.
    expect(
      adapter.scaleUpdateFn({ _update: asInvalidInput<() => void>(1) }),
    ).toBeNull();
  });
});
