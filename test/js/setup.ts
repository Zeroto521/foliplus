// Vitest setup — runs before every test file's imports. Test files may rely
// on this per-file pass (carrier/Measure swap window.L without their own
// restore hook); do not cache or skip setup.
// Sets up global mocks needed by module-level code (e.g. `const foliplus = window.foliplus`).
// Use vi.fn() so tests can spy on calls even when module captures at import time.
import { makeConfig } from "./configFixture.js";
import { installWindowLExtensions, resetState, restoreNativeFetch } from "./fixture.js";
import { afterAll, afterEach, beforeEach, vi } from "vitest";

// Several suites replace `globalThis.fetch` without restoring it. Reinstall the
// native implementation on every setup pass (per test file) and in `afterEach`
// (per test) so neither a later file nor a later test inherits a mock. The
// `Symbol.for` capture is a worker-level singleton — never delete it.
restoreNativeFetch();

// Spec-compliant in-memory Web Storage fallback.
// Node.js (24.19+, and newer 24.x used by CI) exposes an experimental global
// `localStorage` getter. Without `--localstorage-file` it yields undefined (or
// throws), and vitest's populateGlobal then skips jsdom's real localStorage
// because the key already exists on the global. Provide a fallback whenever the
// environment lacks a working localStorage so storage tests run identically
// locally and in CI.
class MockStorage {
  private _store: Record<string, string>;

  constructor() {
    this._store = {};
  }
  get length() {
    return Object.keys(this._store).length;
  }
  clear() {
    this._store = {};
  }
  getItem(key: string): string | null {
    return key in this._store ? this._store[key] : null;
  }
  setItem(key: string, value: string): void {
    this._store[key] = String(value);
  }
  removeItem(key: string): void {
    delete this._store[key];
  }
  key(index: number): string | null {
    return Object.keys(this._store)[index] ?? null;
  }
}

let hasLocalStorage = true;
try {
  hasLocalStorage = Boolean(window.localStorage);
} catch {
  hasLocalStorage = false;
}
if (!hasLocalStorage) {
  Object.defineProperty(window, "localStorage", {
    value: new MockStorage(),
    configurable: true,
    writable: true,
  });
}

// jsdom has no PointerEvent constructor, but the ExportControl crop box drag
// uses pointer events (mouse events have no capture contract, so one dropped
// move mid-drag leaks the incremental delta). Subclass MouseEvent so the same
// dispatch path applies and tests can pass `pointerId` in init.
if (!globalThis.PointerEvent) {
  class StubPointerEvent extends MouseEvent {
    pointerId: number | null;
    constructor(type: string, init: PointerEventInit = {}) {
      super(type, init);
      this.pointerId = init.pointerId ?? 0;
    }
  }
  Object.defineProperty(globalThis, "PointerEvent", {
    value: StubPointerEvent,
    configurable: true,
  });
}

// vitest's URL.createObjectURL polyfill (makeCompatBlob) accesses blob._buffer,
// which plain `new Blob(["…"])` does not have — it throws TypeError in CI where
// jsdom lacks a native implementation. Replace it with a minimal stub so
// ExportControl tests that exercise showPreview / renderPaneSVG don't crash
// before their real assertions. Tests that spy on createObjectURL re-stub it
// themselves via vi.stubGlobal.
Object.defineProperty(URL, "createObjectURL", {
  value: vi.fn(() => "blob:mock"),
  configurable: true,
  writable: true,
});
Object.defineProperty(URL, "revokeObjectURL", {
  value: vi.fn(),
  configurable: true,
  writable: true,
});

// jsdom does not implement the Canvas 2D context; LayerFactory.createCanvas
// and createColor both call into it, so stub the methods they use.
HTMLCanvasElement.prototype.getContext = vi.fn(() => ({
  setTransform: vi.fn(),
  clearRect: vi.fn(),
  fillRect: vi.fn(),
  get fillStyle() {
    return "";
  },
  set fillStyle(_: unknown) {},
})) as unknown as typeof HTMLCanvasElement.prototype.getContext;

// Build-time macros are normally inlined by esbuild. Entry-level unit tests
// import the source directly, so provide deterministic defaults before imports;
// runtime tests may still override them with vi.stubGlobal.
vi.stubGlobal("__FOLIPLUS_VERSION__", "test-version");
vi.stubGlobal("__FOLIPLUS_SCHEMA__", "test-schema");

// Mock window.foliplus runtime (must be set before module imports that capture
// it). `hintModule` is the module-level hint registry shape the shared runtime
// publishes (`runtime/index.ts`): it OWNS `HINT_DURATION` — there is no
// top-level `window.foliplus.HINT_DURATION`. The per-map `map.foliplus.hint`
// (set/clear/registerIcon) is a different object with a different shape.
window.foliplus = {
  hintModule: {
    ensureHint: vi.fn(),
    HINT_DURATION: { SHORT: 1200, MEDIUM: 2500, LONG: 4000, PERSIST: 0 },
    HintManager: vi.fn(),
    registerHintIcon: vi.fn(),
  },
  geocode: vi.fn(),
  reverseGeocode: vi.fn(() => Promise.resolve("")),
  cacheSuggestion: vi.fn(),
};

// Mock L (Leaflet)
window.L = {
  DomEvent: {
    disableClickPropagation: vi.fn(),
    disableScrollPropagation: vi.fn(),
  },
  Control: class {},
  latLng: (lat: number, lng: number) => ({ lat, lng }),
  point: (x: number, y: number) => ({ x, y }),
  marker: vi.fn(() => ({
    bindPopup: vi.fn(),
    openPopup: vi.fn(),
    addTo: vi.fn(),
    getPopup: () => null,
    on: vi.fn(),
  })),
  divIcon: vi.fn(() => ({})),
  Path: class {},
  // Areal / line duck-types for hasFillLeaf (carrier features, not instanceof):
  // Polygon/Rectangle expose ring coords; Circle/CircleMarker expose getRadius;
  // Polyline exposes a flat coord list (not rings).
  Polygon: class {
    getLatLngs = () => [
      [
        { lat: 0, lng: 0 },
        { lat: 1, lng: 0 },
        { lat: 0, lng: 1 },
      ],
    ];
  },
  Polyline: class {
    getLatLngs = () => [
      { lat: 0, lng: 0 },
      { lat: 1, lng: 1 },
    ];
  },
  Circle: class {
    getRadius = () => 5;
  },
  CircleMarker: class {
    getRadius = () => 5;
    setStyle = vi.fn();
  },
};

// L.Path.prototype.bringToFront is captured at module import time by
// LayerControl.controller.js — set it up before test imports.
window.L.Path.prototype.bringToFront = vi.fn();

// Leaflet's real class hierarchy has Polygon/Polyline/Circle extending Path.
// The mock family above declares them flat, which breaks instanceof-based
// carrier probes (hasMigratableLeaf) for every test using the shared stub.
Object.setPrototypeOf(window.L.Polygon.prototype, window.L.Path.prototype);
Object.setPrototypeOf(window.L.Polyline.prototype, window.L.Path.prototype);
Object.setPrototypeOf(window.L.Circle.prototype, window.L.Path.prototype);

// Extend the base L stub with every constructor/factory production code
// touches. Uses Object.assign so window.L identity stays stable (setup and
// production code both see the same reference). See fixture.ts.
installWindowLExtensions();

// Mock Jinja IIFE free variables — defaults from schema + test overrides
window.CONFIG = makeConfig("SearchControl", {
  zoom: 16,
  mode: "coord",
});
window.map = {
  foliplus: {
    hint: { set: vi.fn(), clear: vi.fn(), registerIcon: vi.fn() },
  },
  flyTo: vi.fn(),
  addLayer: vi.fn(),
  getCenter: () => ({ lng: 119.3, lat: 26.08 }),
  getContainer: () => {
    const el = document.createElement("div");
    el.id = "test-map";
    document.body.appendChild(el);
    return el;
  },
  eachLayer: vi.fn(),
  on: vi.fn(),
  off: vi.fn(),
  removeLayer: vi.fn(),
};

// Mock turf (needed by MeasureControl: turf.circle, turf.distance, etc.
// export.ts implements WKT inline (no turf.wkt dependency).
globalThis.turf = {
  point: (coords: number[]) => ({
    type: "Feature",
    properties: {},
    geometry: { type: "Point", coordinates: coords },
  }),
  distance: () => 100,
  bearing: () => 45,
  midpoint: () => ({ geometry: { coordinates: [0, 0] } }),
  area: () => 1000,
  polygon: () => ({ type: "Feature", geometry: { type: "Polygon" } }),
  circle: () => ({
    type: "Feature",
    properties: {},
    geometry: {
      type: "Polygon",
      coordinates: [
        [
          [0, 0],
          [1, 0],
          [2, 0],
          [2, 1],
          [1, 2],
          [0, 2],
          [-1, 1],
          [-1, 0],
          [0, 0],
        ],
      ],
    },
  }),
};

// Global per-test isolation: clear localStorage and mock call history.
// Deliberately does not touch document.body — a test file that mounts DOM
// in `beforeAll` would have its container wiped before the first `it` runs.
// See `mountFixtureRoot()` in fixture.ts for a scoped alternative.
// jsdom has no foliplus CSS; expose the dot tokens so `nodeRadius()` can read
// its single source the same way a browser would.
document.documentElement.style.setProperty("--foliplus-dot-size", "12.5px");
document.documentElement.style.setProperty("--foliplus-dot-stroke", "2.5px");

beforeEach(resetState);
afterEach(() => restoreNativeFetch());

// ── Real-timer hygiene at file teardown ──────────────────────────────────
// A test can start deferred work it never awaits: a debounced controller pass,
// the focus auto-dismiss timeout, a hint hide timer. When such a callback fires
// after the file's last hook, it runs during the environment teardown — and any
// console output it produces is batched into a microtask and sent over the
// worker's console RPC (`onUserConsoleLog`), which is exactly the channel the
// worker closes while tearing the environment down. That rejected call
// surfaces as an unhandled `EnvironmentTeardownError: Closing rpc while
// "onUserConsoleLog" was pending` and turns a fully green run red.
//
// Track the handles armed while real timers are active and cancel whatever is
// still armed once the file's last hook has run. Timers armed while fake timers
// are installed never reach these sets: sinon swaps the globals, so the
// wrappers below only ever wrap the real implementations.
const armedTimers = {
  timeouts: new Set<ReturnType<typeof setTimeout>>(),
  intervals: new Set<ReturnType<typeof setInterval>>(),
  immediates: new Set<ReturnType<typeof setImmediate>>(),
};

// The DOM and Node typings describe these functions with different overload
// shapes; the wrappers keep the runtime call shape and only record the handle
// the native call returned. `setImmediate` is absent in some environments, so
// its pair is captured as possibly undefined instead of assumed.
const nativeTimers = {
  setTimeout: globalThis.setTimeout as (...args: any[]) => any,
  clearTimeout: globalThis.clearTimeout as (...args: any[]) => void,
  setInterval: globalThis.setInterval as (...args: any[]) => any,
  clearInterval: globalThis.clearInterval as (...args: any[]) => void,
  setImmediate: globalThis.setImmediate as ((...args: any[]) => any) | undefined,
  clearImmediate: globalThis.clearImmediate as ((...args: any[]) => void) | undefined,
};

// How many handles this file armed and has not cancelled yet. Read-only test
// surface: a probe can assert the sweep drained everything without printing to
// the console, which is the channel that races teardown in the first place.
declare global {
  var __foliplusTeardownTimers: () => {
    timeouts: number;
    intervals: number;
    immediates: number;
  };
}
globalThis.__foliplusTeardownTimers = () => ({
  timeouts: armedTimers.timeouts.size,
  intervals: armedTimers.intervals.size,
  immediates: armedTimers.immediates.size,
});

globalThis.setTimeout = ((handler: any, timeout?: number, ...args: any[]) => {
  const handle = nativeTimers.setTimeout(handler, timeout, ...args);
  armedTimers.timeouts.add(handle);
  return handle;
}) as typeof globalThis.setTimeout;

globalThis.clearTimeout = ((handle: any) => {
  armedTimers.timeouts.delete(handle);
  nativeTimers.clearTimeout(handle);
}) as typeof globalThis.clearTimeout;

globalThis.setInterval = ((handler: any, timeout?: number, ...args: any[]) => {
  const handle = nativeTimers.setInterval(handler, timeout, ...args);
  armedTimers.intervals.add(handle);
  return handle;
}) as typeof globalThis.setInterval;

globalThis.clearInterval = ((handle: any) => {
  armedTimers.intervals.delete(handle);
  nativeTimers.clearInterval(handle);
}) as typeof globalThis.clearInterval;

if (nativeTimers.setImmediate && nativeTimers.clearImmediate) {
  const setImmediate = nativeTimers.setImmediate;
  const clearImmediate = nativeTimers.clearImmediate;
  globalThis.setImmediate = ((handler: any, ...args: any[]) => {
    const handle = setImmediate(handler, ...args);
    armedTimers.immediates.add(handle);
    return handle;
  }) as typeof globalThis.setImmediate;

  globalThis.clearImmediate = ((handle: any) => {
    armedTimers.immediates.delete(handle);
    clearImmediate(handle);
  }) as typeof globalThis.clearImmediate;
}

// Runs last among the file's `afterAll` hooks: a hook registered before the test
// file's own hooks runs after them, so the sweep sees every handle the file armed.
// Two couplings worth knowing before editing this: the ordering assumes vitest's
// default `sequence.hooks: "stack"` (same-type hooks run in reverse registration
// order), and an earlier `afterAll` that throws may skip this sweep — tolerable,
// because that run is already failing on its own error.
afterAll(() => {
  for (const handle of armedTimers.timeouts) nativeTimers.clearTimeout(handle);
  for (const handle of armedTimers.intervals) nativeTimers.clearInterval(handle);
  if (nativeTimers.clearImmediate) {
    for (const handle of armedTimers.immediates) nativeTimers.clearImmediate(handle);
  }
  armedTimers.timeouts.clear();
  armedTimers.intervals.clear();
  armedTimers.immediates.clear();
});
