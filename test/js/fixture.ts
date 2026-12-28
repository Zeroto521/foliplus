// Shared test infrastructure: window.L extension, per-test reset, a LayerUI
// mock factory, a ControlEnv builder, and a CLI harness for scripts that
// keep their argv/help/error handling at module top level.
//
// Ten pieces, all exported:
//
// - `installWindowLExtensions()` — called once from `setup.ts`. Extends the
//   base `window.L` stub with the constructors/factories that individual test
//   files were patching locally (control/MeasureControl/mode/setup.ts,
//   control/MeasureControl/manager/index.test.ts, core/leafletAdapter.test.ts, ...). Uses
//   `Object.assign` so the `window.L` object identity stays stable —
//   production code that captured `L` at module-import time sees the same
//   reference the tests see.
// - `resetState()` — registered as a global `beforeEach`. Clears
//   `window.localStorage` and mock call history. Does NOT touch
//   `document.body`: a test file that mounts DOM in `beforeAll` would have
//   its container wiped before the first `it` runs. Tests that need a
//   scoped DOM root call `mountFixtureRoot()` and clean it up themselves.
// - `restoreNativeFetch(target?)` — capture the native `fetch` on first use
//   and reinstall it. `setup.ts` calls it per test file and after every test;
//   the capture is a worker-wide `Symbol.for` slot that is never deleted.
// - `makeLayerUIMock(extra?)` — mirror of the `LayerUI` field set (see
//   `foliplus/js/control/LayerControl/ui/index.ts` constructor + declared fields).
//   Adding a new field to LayerUI means adding it here too; the completeness
//   gate in `test/js/fixture.test.ts` fails loudly if the two drift apart.
// - `makeControlEnv(config?, translators?)` — the ControlEnv shape the factory
//   hands to logic layers (default config `window.CONFIG`).
// - `runCli(scriptPath, argv)` — imports a build script with `process.argv`
//   replaced, then restores argv. The CLI-entry branch
//   (`process.argv[1] === import.meta.url`) is only reachable this way; the
//   harness stays out of `test/js/script/` because the guard there requires
//   every test file to name a real module.
// - `loadGeoJSON(scope, name)` etc. — read from `test/data/<scope>/geojson/`.
// - `asInvalidInput<T>(value)` — one controlled assertion for negative tests
//   that hand a wrong-shaped value across a typed seam.
// - `asDouble<T>(shape)` — one controlled assertion for incomplete doubles;
//   production reads only the declared fields, so the real type stays in
//   position without `as unknown as`.
import { makeConfig as makeControlConfig } from "./configFixture.js";
import { latLngBounds } from "leaflet";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { vi } from "vitest";
import type { ControlEnv } from "#core/lifecycle/index.js";
import { createScopedTranslator, createTranslator } from "#platform/locale.js";
import { createLogger } from "#platform/log.js";
// Direct import, not the domain barrel: fixture.ts loads during vitest setup,
// before the `window.map` mock exists, and the barrel pulls in orchestration.ts
// whose const.ts reads `map.getContainer()` at module load. LayerIntentStore
// itself only imports the core/layer barrel, so it is safe to load early.
import { LayerIntentStore } from "#control/LayerControl/domain/layerIntentStore.js";
import type { FocusController } from "#control/LayerControl/ui/focus/index.js";
import type { LayerUI } from "#control/LayerControl/ui/index.js";
import type { ListPanel } from "#control/LayerControl/ui/listPanel/index.js";
import { readSurface } from "#control/LayerControl/ui/overlayPanel/openSurface.js";

type Overrides = Record<string, unknown>;

/** A deliberately invalid value crossing into a typed parameter (negative
 *  tests): callers state the target type, and production is expected to reject
 *  or ignore it. One controlled assertion; no `any`, no `as unknown as`, no
 *  `as never` — the only `as T` in the negative-input path. */
export const asInvalidInput = <T>(value: unknown): T => value as T;

/** An incomplete stand-in for a production type: production reads only the
 *  fields the shape declares, so the double keeps the real type in position
 *  while retaining the shape the test authored. Generalizes the `asLayer`
 *  narrowing in core/fixture (which constrains the shape to a documented read
 *  face); `T & S` is a downcast, so one controlled assertion suffices and no
 *  `as unknown as` appears. With no shape (`S` left as `unknown`) it asserts
 *  a value forwarded through an untyped seam back to its production type. */
export const asDouble = <T extends object, S = unknown>(shape: S): T & S =>
  shape as T & S;

/** One genuine zero-area bounds every LeafletBase stub answers with;
 *  production reads only the four corner getters and isValid. */
const REAL_BOUNDS: L.LatLngBounds = latLngBounds([0, 0], [0, 0]);

const DATA_DIR = resolve(__dirname, "../data");

/** Build a ControlEnv for unit tests. `config` defaults to the live
 *  `window.CONFIG`; `translators` overrides the T/_ pair (identity for tests
 *  that assert on bare locale keys). */
export function makeControlEnv(
  config: ComponentConfig = window.CONFIG,
  translators?: { T: (k: string) => string; _: (k: string) => string },
): ControlEnv {
  return {
    config,
    T: translators?.T ?? createScopedTranslator(config),
    _: translators?._ ?? createTranslator(config),
    log: createLogger(config.name),
  };
}

/** A CONFIG factory for one control: the generated schema defaults for
 *  `controlName`, then the suite's own defaults, then the caller's overrides
 *  (last wins). Control fixtures keep only their data; the merge order lives
 *  here once. */
export const configFactoryFor =
  (controlName: string, defaults: Partial<ComponentConfig> = {}) =>
  (overrides: Partial<ComponentConfig> = {}): ComponentConfig =>
    makeControlConfig(controlName, { ...defaults, ...overrides });

// A base Layer-like class every L.<Shape> constructor inherits. Production
// code touches these methods on the returned instance (addTo, remove, on,
// off, setStyle, getElement, bringToFront, ...) — see the call sites in
// foliplus/js/control/LayerControl/controller.ts and core/layer/runtime/layerFactory.ts.
class LeafletBase {
  addTo = vi.fn(function (this: LeafletBase) {
    return this;
  });
  remove = vi.fn(function (this: LeafletBase) {
    return this;
  });
  on = vi.fn((_type: string, _fn?: (...args: unknown[]) => void) => this);
  off = vi.fn((_type?: string, _fn?: (...args: unknown[]) => void) => this);
  setStyle = vi.fn((_style?: unknown) => this);
  bringToFront = vi.fn(() => this);
  bringToBack = vi.fn(() => this);
  getBounds = vi.fn((): L.LatLngBounds => REAL_BOUNDS);
  getElement = vi.fn(() => document.createElement("div"));
  getLatLngs = vi.fn((): unknown[] => []);
}

// Marker mock: the shape that individual test files kept missing fields on
// (a prior incident was a local mock without `bindPopup`). Every caller gets
// a fresh instance with fresh `vi.fn()`s.
const markerMock = vi.fn(() => ({
  bindPopup: vi.fn(),
  bindTooltip: vi.fn(),
  openPopup: vi.fn(),
  openTooltip: vi.fn(),
  closePopup: vi.fn(),
  closeTooltip: vi.fn(),
  addTo: vi.fn(),
  remove: vi.fn(),
  on: vi.fn(),
  off: vi.fn(),
  setLatLng: vi.fn(),
  getLatLng: vi.fn(() => ({ lat: 0, lng: 0 })),
  setIcon: vi.fn(),
  getIcon: vi.fn(() => ({})),
  getElement: vi.fn(() => document.createElement("div")),
  setPopup: vi.fn(),
  getPopup: vi.fn(() => null),
  setZIndexOffset: vi.fn(),
  onAdd: vi.fn(),
  onRemove: vi.fn(),
}));

const divIconMock = vi.fn(() => ({}));

const layerGroupMock = vi.fn(() => ({
  addLayer: vi.fn(),
  removeLayer: vi.fn(),
  eachLayer: vi.fn(),
  getLayers: vi.fn(() => []),
  addTo: vi.fn(),
  remove: vi.fn(),
  on: vi.fn(),
  off: vi.fn(),
}));

const svgMock = vi.fn(() => ({
  addTo: vi.fn(),
  on: vi.fn(),
  off: vi.fn(),
  getContainer: vi.fn(() => document.createElement("div")),
  getSizingTransformer: vi.fn(() => vi.fn()),
  reset: vi.fn(),
}));

const boundsMock = vi.fn(() => ({
  getNorth: () => 0,
  getSouth: () => 0,
  getEast: () => 0,
  getWest: () => 0,
  isValid: () => true,
  contains: () => true,
  getCenter: () => ({ lat: 0, lng: 0 }),
}));

/**
 * Extend `window.L` in place. `setup.ts` calls this after populating the
 * base stub. Tests can still override individual fields at module level
 * (`window.L.circleMarker = vi.fn(...)`) — that pattern is unaffected.
 */
export function installWindowLExtensions(): void {
  const L: any = window.L;
  if (!L) return;

  Object.assign(L, {
    marker: markerMock,
    divIcon: divIconMock,
    icon: vi.fn(() => ({})),
    Popup: class extends LeafletBase {},
    Circle: class extends LeafletBase {
      getRadius = vi.fn((): number => 5);
    },
    Rectangle: class extends LeafletBase {},
    CircleMarker: class extends LeafletBase {
      getRadius = vi.fn((): number => 5);
    },
    GridLayer: class extends LeafletBase {},
    TileLayer: class extends LeafletBase {},
    // `L.LayerGroup` (the class) is deliberately NOT added —
    // layerFactory.ts:222 checks `L.LayerGroup?.prototype` and falls back
    // to the instance's own `addLayer` when it's undefined. Adding the class
    // would silently redirect `origAddLayer` to the prototype's `vi.fn()`,
    // bypassing the test's local `L.layerGroup` factory.
    layerGroup: layerGroupMock,
    gridLayer: vi.fn(() => ({
      addTo: vi.fn(),
      remove: vi.fn(),
      on: vi.fn(),
      off: vi.fn(),
    })),
    tileLayer: vi.fn(() => ({
      addTo: vi.fn(),
      remove: vi.fn(),
      on: vi.fn(),
      off: vi.fn(),
    })),
    polyline: vi.fn(() => ({
      addLatLng: vi.fn(),
      setLatLngs: vi.fn(),
      getElement: vi.fn(() => null),
      on: vi.fn(),
      off: vi.fn(),
      addTo: vi.fn(),
      remove: vi.fn(),
    })),
    polygon: vi.fn(() => ({
      setLatLngs: vi.fn(),
      getElement: vi.fn(() => null),
      on: vi.fn(),
      off: vi.fn(),
      addTo: vi.fn(),
      remove: vi.fn(),
    })),
    circle: vi.fn(() => ({
      setRadius: vi.fn(),
      getRadius: vi.fn(() => 1000),
      setLatLng: vi.fn(),
      getLatLng: vi.fn(() => ({ lat: 0, lng: 0 })),
      getElement: vi.fn(() => null),
      on: vi.fn(),
      off: vi.fn(),
      addTo: vi.fn(),
      remove: vi.fn(),
    })),
    circleMarker: vi.fn(() => ({
      bringToFront: vi.fn(),
      on: vi.fn(),
      off: vi.fn(),
      setLatLng: vi.fn(),
      getLatLng: vi.fn(() => ({ lat: 0, lng: 0 })),
      getElement: vi.fn(() => null),
      addTo: vi.fn(),
      remove: vi.fn(),
    })),
    svg: svgMock,
    stamp: vi.fn(),
    latLng: vi.fn((lat: number, lng: number) => ({ lat, lng })),
    latLngBounds: boundsMock,
    bounds: boundsMock,
    CRS: { EPSG3857: { code: "EPSG:3857" } },
    DomUtil: {
      getPosition: vi.fn(() => ({ x: 0, y: 0 })),
      create: vi.fn((tag: string) => document.createElement(tag)),
    },
    Util: {
      extend: <T extends object, U extends object>(target: T, source: U): T & U =>
        Object.assign({}, target, source),
    },
  });

  // MeasureControl edit.ts calls L.DomEvent.stopPropagation — add it to the
  // base DomEvent stub so tests don't have to override the whole object.
  if (L.DomEvent) {
    L.DomEvent.stopPropagation = vi.fn((event: any) => {
      if (event?.originalEvent) event.originalEvent._stopped = true;
    });
  }

  // `L.Path.prototype.bringToFront` is captured at module-import time by
  // LayerControl/controller.ts and monkey-patched in a test — provide the full
  // set of methods production code touches on paths.
  if (L.Path?.prototype) {
    Object.assign(L.Path.prototype, {
      bringToFront: vi.fn(),
      bringToBack: vi.fn(),
      addTo: vi.fn(),
      remove: vi.fn(),
      getBounds: vi.fn(() => ({
        getNorth: () => 0,
        getSouth: () => 0,
        getEast: () => 0,
        getWest: () => 0,
      })),
      getElement: vi.fn(() => document.createElement("div")),
      getLatLngs: vi.fn(() => []),
      setStyle: vi.fn(),
    });
  }
}

/**
 * Per-test isolation. Registered as a global `beforeEach` from `setup.ts`.
 * Clears localStorage and mock call history. Deliberately does not touch
 * `document.body` — clearing it here would wipe containers mounted in a
 * test file's `beforeAll` before the first `it` of that file runs.
 *
 * `globalThis.fetch` is owned by `setup.ts` (per file and per test), not by
 * this function, so a caller resetting state here still gets the same fetch
 * that setup installed.
 */
export function resetState(): void {
  window.localStorage.clear();
  // Each test is a fresh page mount for the per-map persistence kernel: a new
  // map identity gives the next test a new kernel, so no in-memory authority
  // or owner capability crosses the boundary. The prototype is kept so a
  // suite's own map class (installed in beforeAll) still answers its methods
  // through the global.
  window.map = Object.assign(
    Object.create(Object.getPrototypeOf(window.map)),
    window.map,
  );
  vi.clearAllMocks();
}

const NATIVE_FETCH = Symbol.for("foliplus.test.nativeFetch");

/**
 * Reinstall the native `fetch` captured on the first call.
 *
 * `setup.ts` calls this at module scope (per test file) and in `afterEach`,
 * so neither the next file nor the next test inherits a leftover mock. The
 * presence check matters: when the environment has no native `fetch`, the
 * first call stores `undefined` and later calls must restore that `undefined`
 * rather than capture a mock as "native".
 *
 * The `Symbol.for` slot lives on the target for the whole worker and is never
 * deleted — that is what lets the original implementation survive module
 * re-evaluation.
 */
export function restoreNativeFetch(
  target: { fetch: typeof fetch | undefined } & Partial<
    Record<typeof NATIVE_FETCH, typeof fetch | undefined>
  > = globalThis,
): void {
  if (!(NATIVE_FETCH in target)) target[NATIVE_FETCH] = target.fetch;
  target.fetch = target[NATIVE_FETCH];
}

/**
 * Optional scoped DOM root for tests that mount their own elements. Call it
 * in a `beforeAll` and clean up in an `afterAll` (or just leave it —
 * `document.body` is per-file in jsdom). Not auto-cleaned by
 * `resetState()` for the reason above.
 */
export function mountFixtureRoot(): HTMLElement {
  const existing = document.getElementById("fixture-root");
  if (existing) return existing;
  const div = document.createElement("div");
  div.id = "fixture-root";
  document.body.appendChild(div);
  return div;
}

/**
 * LayerUI-shaped fixture. Every field from `LayerUI`'s constructor
 * (foliplus/js/control/LayerControl/ui/index.ts:208-252) plus declared fields
 * (the `declare on*` handlers and `activeMenu` / `activeAttrsPanel`).
 * `extra` overrides defaults — pass `as unknown as Partial<LayerUI>` when
 * the override has a different shape (real Sets, real Maps, real DOM nodes).
 */
/** The mock's own readable face: the completeness gate in fixture.test.ts
 *  reads these fields directly off the returned object, so the factory
 *  hands them back under this name instead of a cast at the call site. */
export type LayerUIMock = Omit<LayerUI, "authorDefaults"> & {
  // Subsystem faces read by the completeness gate, picked from the real
  // classes so the mock cannot drift from what production exposes.
  listPanel: Pick<
    ListPanel,
    "foldedRoles" | "lastDragHintAt" | "dragEntry" | "activeIdx" | "listCursor"
  >;
  overlayPanel: { activeRenameId: unknown; stylePanelLayerId: unknown };
  focusController: Pick<
    FocusController,
    "focusRect" | "focusingLayerId" | "focusedPaneRestores"
  >;
  intentStore: LayerIntentStore;
  authorDefaults: Map<string, boolean>;
  getAuthorVisible: (id: string) => boolean | undefined;
  hasAuthorVisible: (id: string) => boolean;
  setAuthorVisible: (id: string, visible: boolean) => void;
  currentColor: string;
  manager: { foo: number };
  readonly m: { foo: number };
};

export function makeLayerUIMock(extra: Overrides = {}): LayerUIMock {
  const base: any = {
    // Constructor-initialized state
    manager: null,
    events: {
      on: vi.fn(() => vi.fn()),
      emit: vi.fn(),
      off: vi.fn(),
    },
    config: {} as LayerUI["config"],
    T: (key: string) => key,
    _: (key: string) => key,
    log: createLogger("LayerControl"),
    intentStore: new LayerIntentStore(),
    // Author-default overrides, mirroring the real LayerUI map: the registry
    // declaration (LayerInfo.show) stays the source, this only records what
    // the panel observed or overrode.
    authorDefaults: new Map<string, boolean>(),
    panelVersion: 0,
    currentColor: "#cccccc",
    // Declared handler fields
    onChange: null,
    onInput: null,
    onClick: null,
    onFocusIn: null,
    onFocusOut: null,
    onDragStart: null,
    onDragOver: null,
    onDragLeave: null,
    onDragEnd: null,
    onDrop: null,
    onKeyDown: null,
    // Lifecycle / dismiss handlers
    onMoreClick: null,
    onMoreMapClick: null,
    onZoomEnd: null,
    unsubscribeCountChange: null,
    unsubscribeControlAttached: null,
    unsubscribeEscape: null,
    focusController: {
      focusRect: null,
      focusingLayerId: null,
      onFocusMapMove: null,
      focusMask: null,
      focusRenderer: null,
      focusedPaneRestores: [],
    },
    listPanel: {
      foldedRoles: {},
      checkedCount: {},
      activeIdx: null,
      listCursor: null,
      dragEntry: null,
      lastDragHintAt: 0,
      lastDragOverItem: null,
      listCleanup: null,
    },
    overlayPanel: {
      // The single "what is open" state (overlayPanel/openSurface.ts) and the
      // active* / stylePanelLayerId projections are defined on this literal
      // below, exactly like the real OverlayPanel.
      attrsOverlayUnregister: null,
      filterOverlayUnregister: null,
      styleOverlayUnregister: null,
      attrsUnsubscribe: null,
      styleUnsubscribe: null,
      styleRefresh: null,
      styleZoomEndHandler: null,
      stylePanelEl: null,
    },
    ...extra,
  };
  // The version funnels the real class pins on LayerUI. `??=` keeps an
  // explicit `extra` override authoritative for tests that spy on them.
  base.bumpPanelVersion ??= vi.fn(() => {
    base.panelVersion += 1;
  });
  base.getAuthorVisible ??= (id: string) => base.authorDefaults.get(id);
  base.hasAuthorVisible ??= (id: string) => base.authorDefaults.has(id);
  base.setAuthorVisible ??= (id: string, visible: boolean) => {
    if (base.getAuthorVisible(id) === visible) return;
    base.authorDefaults.set(id, visible);
    base.bumpPanelVersion();
  };
  // `m` is a getter alias for `manager` on the real class.
  Object.defineProperty(base, "m", {
    get: () => base.manager,
    configurable: true,
  });
  // Flat compat fields delegate to the nested subsystem objects, matching the
  // compat getters on the real LayerUI class.
  const lp = base.listPanel;
  const op = base.overlayPanel;
  // `surface` is read-only here for the same reason it is on the real class:
  // tests drive it through openSurface/closeSurface, never by assignment.
  Object.defineProperty(op, "surface", {
    get: () => readSurface(op),
    configurable: true,
  });
  const compatField = <T extends object, K extends keyof T>(
    obj: T,
    key: K,
    alias?: string,
  ) =>
    [alias ?? (key as string), () => obj[key], (v: T[K]) => void (obj[key] = v)] as [
      string,
      () => unknown,
      (v: never) => void,
    ];
  const compatGetters = [
    compatField(lp, "foldedRoles"),
    compatField(lp, "checkedCount"),
    compatField(lp, "activeIdx"),
    compatField(lp, "listCursor"),
    compatField(lp, "dragEntry"),
    compatField(lp, "lastDragHintAt"),
    compatField(lp, "lastDragOverItem"),
    compatField(lp, "listCleanup", "interactionCleanup"),
    compatField(op, "attrsUnsubscribe"),
    compatField(op, "styleUnsubscribe"),
    compatField(op, "styleRefresh"),
    compatField(op, "styleZoomEndHandler"),
  ];
  // Read-only projections of `op.surface`, mirroring the real OverlayPanel
  // getters. Kept in one table so the mock cannot drift from the class.
  const surfaceOf = () => op.surface as { kind: string } & Record<string, any>;
  const derived: Array<[string, (open: any) => unknown]> = [
    ["activeMenu", open => (open?.kind === "menu" ? open : null)],
    ["activeAttrsPanel", open => (open?.kind === "attrs" ? open : null)],
    [
      "activeFilterPanel",
      open => (open?.kind === "filter" ? (open.state ?? null) : null),
    ],
    [
      "activeRenameId",
      open => (open?.kind === "rename" ? (open.layerId ?? null) : null),
    ],
    ["activeRenameRow", open => (open?.kind === "rename" ? (open.row ?? null) : null)],
    [
      "stylePanelLayerId",
      open => (open?.kind === "style" ? (open.layerId ?? null) : null),
    ],
  ];
  for (const [name, project] of derived) {
    Object.defineProperty(op, name, {
      get: () => project(surfaceOf()),
      configurable: true,
    });
  }
  for (const [name, getter, setter] of compatGetters) {
    Object.defineProperty(base, name, {
      get: getter,
      set: setter,
      configurable: true,
    });
  }
  return base;
}

// ── GeoJSON fixtures (test/data) ──
// Every static geometry lives under `test/data/<scope>/geojson/<name>.geojson`
// (shared fixtures under `test/data/common/geojson/`). Tests read the file
// instead of inlining coordinates, so one geometry has exactly one home.

/** Load a whole GeoJSON document (Feature, FeatureCollection, or geometry). */
export function loadGeoJSON<T = GeoJSON.GeoJsonObject>(scope: string, name: string): T {
  const file = resolve(DATA_DIR, scope, "geojson", `${name}.geojson`);
  return JSON.parse(readFileSync(file, "utf-8")) as T;
}

/** Load one Feature from a FeatureCollection fixture. */
export function loadFeature(scope: string, name: string, index = 0): GeoJSON.Feature {
  return loadGeoJSON<GeoJSON.FeatureCollection>(scope, name).features[index]!;
}

/** Load one geometry from a FeatureCollection fixture. */
export function loadGeometry(scope: string, name: string, index = 0): GeoJSON.Geometry {
  return loadFeature(scope, name, index).geometry;
}

/**
 * Import a script with a replaced `process.argv`, then restore argv.
 *
 * @param scriptPath — bare specifier the test wants to import
 *   (e.g. `"#script/build/bundle-fuse.mjs"`).
 * @param argv — full argv; `argv[1]` is what the CLI-entry guard compares
 *   against the module URL.
 */
export async function runCli(scriptPath: string, argv: string[]) {
  const original = process.argv;
  try {
    Object.defineProperty(process, "argv", {
      value: argv,
      writable: true,
      configurable: true,
    });
    vi.resetModules();
    return await import(scriptPath);
  } finally {
    Object.defineProperty(process, "argv", {
      value: original,
      writable: true,
      configurable: true,
    });
  }
}
