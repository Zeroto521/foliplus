import { makeConfig } from "#test/control/configFixture.js";
import { asLayer } from "#test/core/fixture.js";
import { asDouble } from "#test/fixture.js";
import { type LayerSeed, createController } from "../seed.fixture.js";
import { type Mock, afterEach, beforeEach, vi } from "vitest";
import { CORE_OWNER_AUTHORITY } from "#core/controlIdentity.js";
import { EVENTS, EVENT_POLICY_KIND, ensureEvents } from "#core/event/index.js";
import {
  type LayerFactory,
  type LayerRole,
  ROLE,
  folderDocKey,
  layerDocKeyOf,
  normalizeFolderName,
  rankBetween,
  rankStart,
} from "#core/layer/index.js";
import { type HintApi, ensureOverlayRegistry } from "#core/overlay/index.js";
import type { ComponentConfig, ConfigLayer } from "#foliplus/config-schema.js";
import type { FrameScheduler } from "#platform/frameBatch.js";
import { createLogger } from "#platform/log.js";
import * as CONST from "#control/LayerControl/const.js";
import type { LayerController } from "#control/LayerControl/controller.js";
import { ControlStatePersistence } from "#control/LayerControl/persistence/controlState.js";
import { LayerUI } from "#control/LayerControl/ui/index.js";

// LayerControl reads its required author fields directly from CONFIG; seed the
// generated LayerControl defaults over the shared SearchControl baseline.
beforeEach(() => {
  const w = window as { CONFIG?: Record<string, unknown> };
  w.CONFIG = { ...makeConfig("LayerControl"), ...w.CONFIG };
});

/** Translator env for LayerUI constructed in tests — mirrors the identity
 *  translators the old NO_OP_ENV default provided, so `ui.translate("key")` reads
 *  `LayerControl.key` and `ui._("key")` reads `key`. */
const SYNC_FILTER_FRAME: FrameScheduler = {
  schedule: flush => {
    flush();
    return 0;
  },
  cancel: () => {},
};

/** Fold opinions live in the layer_doc `ui` domain. */
export const seedControlFold = (
  foldedRoles: Record<string, boolean>,
  foldedFolders: Record<string, boolean> = {},
): void => {
  window.localStorage.setItem(
    ControlStatePersistence.storageKey,
    JSON.stringify({
      version: 2,
      ui: { foldedRoles, foldedFolders },
    }),
  );
  // A fresh map identity is a fresh mount: the next read loads the seed
  // instead of answering from the previous mount's kernel authority.
  window.map = { ...window.map };
};

export const TEST_ENV = {
  translate: (key: string) => `LayerControl.${key}`,
  _: (key: string) => key,
  log: createLogger("LayerControl"),
  // Read CONFIG at construction time: tests replace window.CONFIG per case.
  // The global baseline is a SearchControl payload, so LayerControl defaults
  // come from the generated fixture (same Python schema) before overrides.
  get config(): ConfigLayer {
    return { ...makeConfig("LayerControl"), ...CONFIG } as ConfigLayer;
  },
};

class GridLayer {
  options = {};
}

// Real Leaflet: TileLayer IS a GridLayer — the carrier probes (native setter
// detection, migratable-family check) key on that inheritance.
class TileLayer extends GridLayer {
  options = { attribution: "© OpenStreetMap" };
  setZIndex = vi.fn();
}

const makePane = () => {
  // Debounced manager callbacks can outlive a test that never destroyed its
  // manager; when the file tears jsdom down, a late timer hits a missing
  // document/HTMLElement. Return a style-only stub instead of throwing so the
  // leaked callback becomes a no-op rather than an unhandled error.
  try {
    const el = document.createElement("div");
    el.style.zIndex = "0";
    return el;
  } catch {
    return { style: { zIndex: "0" } } as HTMLElement;
  }
};

// Module-level stub classes, assigned to window.L by installLeafletGlobals.
// Defined ONCE so repeated installs keep the same class identity — a layer
// created between installs must still satisfy `instanceof L.Polygon`.
class Renderer {}

class Path {
  options = {};
}

class Polygon {
  options = {};
  // Areal duck-type: rings of coordinates (hasFillLeaf).
  getLatLngs = () => [
    [
      { lat: 0, lng: 0 },
      { lat: 1, lng: 0 },
      { lat: 0, lng: 1 },
    ],
  ];
}

class Polyline {
  options = {};
  // Line duck-type: flat coordinate array, not rings.
  getLatLngs = () => [
    { lat: 0, lng: 0 },
    { lat: 1, lng: 1 },
  ];
}

// Real Leaflet: Circle extends CircleMarker (not the reverse). Both carry a
// fill, so the areal probe must recognize them by `getRadius`, not by class.
class Circle {
  options = {};
  getRadius = () => 5;
}

class Marker {}

class CircleMarker {
  options = {};
  getRadius = () => 5;
  setStyle = vi.fn();
  addTo(_map: unknown) {
    return this;
  }
}

/** One id per stamped object, never reused. Real `L.stamp` is a process-wide
 *  counter, so the counter lives at module scope here too: a counter that
 *  restarts on every `installLeafletGlobals` call reissues ids an earlier
 *  install already gave out, two layers end up with the same `L.stamp`, and
 *  the fallback pane name `foliplus-pane-<stamp>` collides across surfaces.
 */
const stamp = (() => {
  let id = 0;
  return vi.fn(() => ++id);
})();

/** Populate window.L with the stubs LayerController / PaneManager expect. */
const installLeafletGlobals = () => {
  window.L.TileLayer = TileLayer;
  window.L.GridLayer = GridLayer;
  window.L.Renderer = Renderer;
  window.L.layerGroup = vi.fn(() => ({
    addLayer: vi.fn(),
    removeLayer: vi.fn(),
    hasLayer: vi.fn(() => false),
    getLayers: vi.fn(() => []),
    clearLayers: vi.fn(),
    options: {},
  }));
  window.L.Path = Path;
  window.L.Polygon = Polygon;
  window.L.Polyline = Polyline;
  window.L.Circle = Circle;
  window.L.Marker = Marker;
  window.L.CircleMarker = CircleMarker;
  // This fixture's vector mocks replace the shared setup.ts family, so the
  // real Leaflet class hierarchy has to be restated here too — the carrier
  // probes key on `instanceof L.Path`, which is false for a flat Polygon.
  Object.setPrototypeOf(Polygon.prototype, Path.prototype);
  Object.setPrototypeOf(Polyline.prototype, Path.prototype);
  Object.setPrototypeOf(Circle.prototype, Path.prototype);
  window.L.stamp = stamp;
  window.L.svg = vi.fn(() => ({ addTo: vi.fn() }));
  window.L.polygon = vi.fn((rings: unknown, opts: unknown) => ({
    options: opts,
    _rings: rings,
  }));
  window.L.rectangle = vi.fn((_bounds: unknown, opts: { className?: string }) => ({
    _options: opts,
    getClassName: () => opts?.className ?? "",
    on: vi.fn(),
    eachLayer: vi.fn(),
  }));
  window.L.latLngBounds = vi.fn((a?: unknown, b?: unknown) => {
    const sw = { lat: Infinity, lng: Infinity };
    const ne = { lat: -Infinity, lng: -Infinity };
    const include = (x: unknown): void => {
      const item = x as {
        lat?: number;
        lng?: number;
        getSouthWest?: () => { lat: number; lng: number };
        getNorthEast?: () => { lat: number; lng: number };
      };
      if (
        typeof item.getSouthWest === "function" &&
        typeof item.getNorthEast === "function"
      ) {
        const s = item.getSouthWest();
        const n = item.getNorthEast();
        sw.lat = Math.min(sw.lat, s.lat);
        sw.lng = Math.min(sw.lng, s.lng);
        ne.lat = Math.max(ne.lat, n.lat);
        ne.lng = Math.max(ne.lng, n.lng);
      } else if (typeof item.lat === "number" && typeof item.lng === "number") {
        sw.lat = Math.min(sw.lat, item.lat);
        sw.lng = Math.min(sw.lng, item.lng);
        ne.lat = Math.max(ne.lat, item.lat);
        ne.lng = Math.max(ne.lng, item.lng);
      }
    };
    const acc = {
      isValid: () => sw.lat !== Infinity,
      extend: (x: unknown) => {
        include(x);
        return acc;
      },
      getSouthWest: () => sw,
      getNorthEast: () => ne,
    };
    if (Array.isArray(a)) for (const x of a) include(x);
    else if (a != null) {
      include(a);
      if (b != null) include(b);
    }
    return acc;
  }) as unknown as typeof L.latLngBounds;
};

// The registry installs document-level press/Escape listeners; a test map is
// never unloaded, so each fixture would leave its dispatcher behind and an
// earlier test's still-open surface would swallow the next test's Escape.
// Destroy the tracked registry after every test instead.
const createdRegistries: ReturnType<typeof ensureOverlayRegistry>[] = [];
afterEach(() => {
  for (const registry of createdRegistries.splice(0)) registry.destroy();
});

/** The `ui` fields that are *data*, not behavior: the DOM root, the three view
 *  subsystems, the stores and the `on*`/unsubscribe slots. The controller tests
 *  its truthiness (`this.ui?.listPanel ? cursorRef(this.ui) : null`) and reads
 *  members off it, so auto-stubbing these as functions would both flip that
 *  guard onto a code path whose collaborators are absent and hand back a mock
 *  where a `LayerListPanel` is expected. They stay absent unless a test
 *  overrides them — matching the panel that simply has not attached yet. */
const UI_DATA_PROPS = new Set([
  "c",
  "uiContainer",
  "controller",
  "events",
  "config",
  "translate",
  "_",
  "log",
  "intentStore",
  "currentColor",
  "colorSurface",
  "listPanel",
  "overlayPanel",
  "focusController",
  "geometryMarqueeCleanup",
  "onChange",
  "onClick",
  "onFocusIn",
  "onFocusOut",
  "onDragStart",
  "onDragOver",
  "onDragLeave",
  "onDragEnd",
  "onDrop",
  "onDblClick",
  "onMoreClick",
  "onMoreMapClick",
  "onZoomEnd",
  "unsubscribeCountChange",
  "unsubscribeControlAttached",
  "unsubscribeEscape",
  "unsubscribeLayerSignals",
]);

/** Build a stand-in for the panel UI for a test that only exercises the
 *  controller, not the DOM.
 *
 *  The controller's teardown paths (`invalidateDerived`, `announceRetirement`,
 *  `destroy`) call across the `ui` seam unguarded, and which methods they reach
 *  depends on what the registry and the panel state look like at that moment —
 *  so a hand-written stub can never be complete, and the one it misses throws
 *  from the middle of the act under test. A Proxy answers every method
 *  request with a memoised `vi.fn()` instead: the first read creates and keeps
 *  it, so a test that reads `ui.invalidateFields` and asserts on it still sees
 *  the same mock the act called, while a method no test asked about costs
 *  nothing and cannot throw.
 *
 *  Explicit overrides win: pass the collaborators the act actually reads
 *  (`intentStore`, a seeded `applyIntentState`) and they are
 *  served as-is; only the gaps are auto-stubbed. Data fields stay absent — see
 *  `UI_DATA_PROPS` — so a truthiness guard in the controller answers "there is
 *  no panel here" instead of "the panel is a function". */
export const makeDerivedUI = (overrides: Record<string, unknown> = {}): LayerUI => {
  const target: Record<string, unknown> = { ...overrides };
  return asDouble<LayerUI>(
    new Proxy(target, {
      get(t, prop: string) {
        if (prop in t) return t[prop];
        if (UI_DATA_PROPS.has(prop)) return undefined;
        const fn = vi.fn();
        t[prop] = fn;
        return fn;
      },
    }),
  );
};

/** Convert a persisted layout-mirror document into the ordered tree that
 *  now drives the panel. The layout-mirror block order (folder keys and
 *  `layer:<id>` root-layer entries) becomes the role's node sequence; folder
 *  children are left empty for the controller boot to fill from each layer's
 *  declared folder. Only the UI fixture needs this — production persists the
 *  tree directly, and a legacy record is dropped and rebuilt as the default. */
const orderFromLayout = (doc: Record<string, unknown>): Record<string, unknown> => {
  const folders = Array.isArray(doc.folders)
    ? (doc.folders as Array<{ key: string }>)
    : [];
  const folderKeys = new Set(folders.map(f => f.key));
  const order = (doc.order ?? {}) as Record<string, unknown[]>;
  const blocks: Record<string, unknown> = {};
  for (const f of folders) blocks[f.key] = { kind: "folder", key: f.key, name: f.key };
  const roles: Record<
    string,
    Array<{
      kind: string;
      key?: string;
      id?: string;
      name?: string;
      children?: unknown[];
    }>
  > = {
    overlay: [],
    base: [],
  };
  for (const [role, entries] of Object.entries(order)) {
    if (!roles[role]) roles[role] = [];
    for (const entry of entries) {
      const entryKey = String(entry);
      if (entryKey.startsWith("layer:")) {
        roles[role].push({ kind: "layer", id: entryKey.slice("layer:".length) });
      } else if (folderKeys.has(entryKey)) {
        if (!blocks[entryKey]) {
          blocks[entryKey] = { kind: "folder", key: entryKey, name: entryKey };
        }
        roles[role].push({ kind: "folder", key: entryKey, children: [] });
      } else {
        roles[role].push({ kind: "layer", id: entryKey });
      }
    }
  }
  // A declared folder the order never listed lands at the role tail (the
  // anchor rule) — overlay by default, since the layout-mirror order may only
  // name one.
  for (const f of folders) {
    if (!Object.values(roles).some(roleNodes => roleNodes.some(n => n.key === f.key))) {
      roles.overlay.push({ kind: "folder", key: f.key, children: [] });
    }
  }
  return { blocks, roles };
};

/** Translate an OLD order seed into the NEW layer_doc `order` domain {nodes}.
 *  Accepts the array-model {blocks,roles} tree (from seedOrderTree/seedLayout)
 *  or a flat order array (from seed.order). Ranks are built sequentially so the
 *  row order equals the seed order. A flat array is projected as overlay rows. */
const orderDocFromSeed = (seed: unknown): Record<string, unknown> | null => {
  const nodes: Record<string, unknown> = {};
  let prev: string | null = null;
  const nextRank = (): string => {
    const r = prev === null ? rankStart() : rankBetween(prev, null);
    prev = r;
    return r;
  };
  if (
    seed &&
    typeof seed === "object" &&
    !Array.isArray(seed) &&
    "roles" in (seed as Record<string, unknown>)
  ) {
    const roles = ((seed as Record<string, unknown>).roles ?? {}) as Record<
      string,
      Array<{
        kind: string;
        key?: string;
        id?: string;
        children?: Array<{ kind: string; id?: string }>;
      }>
    >;
    const blocks = ((seed as Record<string, unknown>).blocks ?? {}) as Record<
      string,
      { kind: string; name?: string }
    >;
    for (const [role, roleNodes] of Object.entries(roles)) {
      if (!Array.isArray(roleNodes)) continue;
      for (const node of roleNodes) {
        if (!node) continue;
        if (node.kind === "layer" && node.id !== undefined) {
          nodes[`layer:${node.id}`] = {
            kind: "layer",
            parent: null,
            rank: nextRank(),
            assignment: "declared",
          };
        } else if (node.key !== undefined) {
          const name = blocks[node.key]?.name ?? node.key;
          // The OLD tree keys folders by bare name; the NEW doc namespaces them
          // \"folder:<role>:<key>\" (role-scoped so the same name can exist in
          // both roles). Prefix here so a seed tree does not materialise a
          // second bare-key folder node beside the namespaced one.
          const rawKey = String(node.key);
          const nodeKey = rawKey.startsWith("layer:")
            ? rawKey
            : rawKey.startsWith("folder:")
              ? rawKey
              : `folder:${role}:${rawKey}`;
          nodes[nodeKey] = {
            kind: node.kind === "folder" ? "folder" : "group",
            parent: null,
            rank: nextRank(),
            name,
            ...(node.kind === "folder" ? { role } : {}),
          };
          const children = node.children ?? [];
          let cprev: string | null = null;
          for (const child of children) {
            if (child?.kind === "layer" && child.id !== undefined) {
              const cr: string =
                cprev === null ? rankStart() : rankBetween(cprev, null);
              nodes[`layer:${child.id}`] = {
                kind: "layer",
                parent: nodeKey,
                rank: cr,
                assignment: "intent",
              };
              cprev = cr;
            }
          }
        }
      }
    }
    return { nodes };
  }
  if (Array.isArray(seed)) {
    for (const entry of seed) {
      const key = String(entry).startsWith("layer:")
        ? String(entry)
        : `layer:${String(entry)}`;
      nodes[key] = {
        kind: "layer",
        parent: null,
        rank: nextRank(),
        assignment: "declared",
      };
    }
    return { nodes };
  }
  return null;
};

/** The ui-fixture map stub's face: the Leaflet methods the suites drive
 *  through `vi.mocked`, the privates production code reads, and the
 *  `foliplus.hint` mount the style suites reach. Built with this explicit
 *  type below (no assertion); the rest of the Leaflet surface is
 *  deliberately absent and no test may reach it. */
export interface UiTestMap extends L.Map {
  _container: HTMLElement;
  _layers: Record<string, unknown>;
  attributionControl: { _attributions: Record<string, unknown>; _update: unknown };
  getContainer: () => HTMLElement & { id: string };
  hasLayer: Mock<(layer: unknown) => boolean>;
  addLayer: Mock<(layer: unknown) => unknown>;
  removeLayer: Mock<(layer: unknown) => unknown>;
  getPane: Mock<(name?: string) => HTMLElement | null>;
  createPane: Mock<(name?: string) => HTMLElement>;
  /** Seeded with only `hint` at construction; ensureEvents mounts the rest
   *  (registerOwner/events) before any consumer reads them. */
  foliplus: {
    hint: HintApi;
    registerOwner?: MapFoliplus["registerOwner"];
    events?: MapFoliplus["events"];
    layerApi?: LayerApi;
    onError?: (event: string, error: unknown) => void;
  };
}

const initFixture = (
  options: {
    initialZoom?: number;
    maxZoom?: number;
    data?: LayerSeed[];
    /** The rendered CONFIG data rows — the normalized declaration facts a
     *  manager reads at construction (label today). */
    configData?: ComponentConfig["data"];
    /** The persisted record, written before the manager is constructed. */
    seed?: Record<string, unknown>;
    /** The persisted layout-mirror document, written under its own storage
     *  key before the manager is constructed. */
    seedLayout?: Record<string, unknown>;
    /** The persisted order-tree document, written under its own storage
     *  key before the manager is constructed. */
    seedOrderTree?: Record<string, unknown>;
    /** Runs once the UI shell exists but before attachUI — the point where a
     *  subscriber can catch the attach sweep's notify. */
    beforeAttach?: (manager: LayerController, ui: LayerUI) => void;
    /** Runs after attachUI but before the attach timer fires — the point
     *  where a test can rewire the map so the init pass announces. */
    afterAttach?: (manager: LayerController, ui: LayerUI) => void;
    /** Replace the sync test frame scheduler with a controllable one. */
    filterScheduler?: FrameScheduler;
    /** Runs after the map is assembled and before LayerController binds its
     *  adapter: lets a test mount a standalone control/stub runtime first. */
    beforeController?: (map: UiTestMap) => void;
  } = {},
): { manager: LayerController; ui: LayerUI; map: UiTestMap } => {
  window.CONFIG.name = "LayerControl";
  window.CONFIG.localeCode = "en";
  window.CONFIG.data = options.configData ?? [];
  const container = document.createElement("div");
  document.body.appendChild(container);
  if (options.seed) {
    window.localStorage.setItem(
      CONST.STORAGE.KEY,
      JSON.stringify({ version: 2, intent: options.seed }),
    );
    // A fresh map identity is a fresh mount: the controller below reads the
    // seed instead of a previous mount's kernel authority.
    window.map = { ...window.map };
  }
  // The OLD order seeds ({blocks,roles} tree, layout mirror, or flat order)
  // translate into the NEW layer_doc order domain so tests seed the same
  // registry order the controller now derives from the doc.
  if (
    options.seedOrderTree ||
    options.seedLayout ||
    Array.isArray(options.seed?.order)
  ) {
    const docSeed: {
      nodes: Record<
        string,
        {
          rank?: string;
          parent?: string | null;
          kind?: string;
          role?: string;
          name?: string;
        }
      >;
    } | null = options.seedOrderTree
      ? (orderDocFromSeed(options.seedOrderTree) as {
          nodes: Record<
            string,
            {
              rank?: string;
              parent?: string | null;
              kind?: string;
              role?: string;
              name?: string;
            }
          >;
        } | null)
      : options.seedLayout
        ? (orderDocFromSeed(orderFromLayout(options.seedLayout)) as {
            nodes: Record<
              string,
              {
                rank?: string;
                parent?: string | null;
                kind?: string;
                role?: string;
                name?: string;
              }
            >;
          } | null)
        : (orderDocFromSeed(options.seed?.order) as {
            nodes: Record<
              string,
              {
                rank?: string;
                parent?: string | null;
                kind?: string;
                role?: string;
                name?: string;
              }
            >;
          } | null);
    // A flat seed order names layers the layout may not hold yet (a late
    // registration's future slot). Seed those as root nodes so a late layer
    // registers into its saved position instead of prepending.
    if (docSeed && options.seedLayout && Array.isArray(options.seed?.order)) {
      const flat = orderDocFromSeed(options.seed?.order);
      if (flat) {
        let lastRank: string | null = null;
        for (const k of Object.keys(docSeed.nodes)) {
          const n = docSeed.nodes[k];
          if (
            n &&
            typeof n.rank === "string" &&
            (lastRank === null || n.rank > lastRank)
          ) {
            lastRank = n.rank;
          }
        }
        for (const [k, n] of Object.entries(flat.nodes ?? {})) {
          if (docSeed.nodes[k] === undefined) {
            docSeed.nodes[k] = {
              ...n,
              rank: lastRank === null ? rankStart() : rankBetween(lastRank, null),
            };
            lastRank = docSeed.nodes[k].rank ?? lastRank;
          }
        }
      }
    }
    // A data layer's declared folder must win over a flat-order root slot:
    // the controller trusts the doc at boot, so the doc must place the layer
    // in its declared folder (create the folder node when the seed did not).
    if (docSeed && Array.isArray(options.data)) {
      const nodes = docSeed.nodes ?? {};
      for (const layerInfo of options.data) {
        const folder = layerInfo.folder;
        if (!folder || typeof folder !== "string") continue;
        const role: LayerRole = layerInfo.role === ROLE.BASE ? ROLE.BASE : ROLE.OVERLAY;
        const fKey = folderDocKey(role, normalizeFolderName(folder));
        const lKey = `layer:${layerInfo.id}`;
        if (nodes[lKey] === undefined) continue;
        if (nodes[fKey] === undefined) {
          let lastRank: string | null = null;
          for (const k of Object.keys(nodes)) {
            const n = nodes[k];
            if (
              n &&
              typeof n.rank === "string" &&
              (lastRank === null || n.rank > lastRank)
            ) {
              lastRank = n.rank;
            }
          }
          nodes[fKey] = {
            kind: "folder",
            parent: null,
            role,
            name: folder,
            rank: lastRank === null ? rankStart() : rankBetween(lastRank, null),
          };
        }
        nodes[lKey] = { ...nodes[lKey], parent: fKey };
      }
    }
    if (docSeed) {
      window.localStorage.setItem(
        layerDocKeyOf({ getContainer: () => container }),
        JSON.stringify({ version: 2, order: docSeed }),
      );
    }
  }

  installLeafletGlobals();

  const sw = { lat: 30, lng: 100 };
  const ne = { lat: 40, lng: 110 };
  const bounds = {
    isValid: vi.fn(() => true),
    getSouthWest: () => sw,
    getNorthEast: () => ne,
  };

  const polygonLayer = {
    options: {},
    eachLayer: vi.fn(),
    getBounds: vi.fn(() => bounds),
  };
  // The carrier contract promises pane coverage only to migratable families;
  // this stand-in for a polygon layer declares the Path identity so the
  // executor treats it as pane-capable.
  Object.setPrototypeOf(polygonLayer, new window.L.Path());

  const map: UiTestMap = {
    on: vi.fn(),
    off: vi.fn(),
    eachLayer: vi.fn(),
    invalidateSize: vi.fn(),
    hasLayer: vi.fn(() => true),
    addLayer: vi.fn(),
    removeLayer: vi.fn(),
    fitBounds: vi.fn(),
    flyTo: vi.fn(),
    closePopup: vi.fn(),
    getZoom: vi.fn(() => options.initialZoom ?? 5),
    getMaxZoom: vi.fn(() => options.maxZoom ?? 18),
    getMinZoom: vi.fn(() => 0),
    options: { maxZoom: options.maxZoom ?? 18 },
    getBounds: vi.fn(() => {
      const view = {
        pad: vi.fn(() => view),
        getSouthWest: () => ({ lat: 20, lng: 90 }),
        getNorthWest: () => ({ lat: 50, lng: 90 }),
        getNorthEast: () => ({ lat: 50, lng: 120 }),
        getSouthEast: () => ({ lat: 20, lng: 120 }),
      };
      return view;
    }),
    getContainer: vi.fn(() => container),
    getPanes: vi.fn(() => ({ mapPane: document.createElement("div") })),
    getPane: vi.fn(() => {
      const p = makePane();
      p.style.zIndex = "0";
      return p;
    }),
    createPane: vi.fn(() => {
      const p = makePane();
      p.classList.add("foliplus-layer-pane");
      return p;
    }),
    _container: container,
    _layers: {},
    attributionControl: { _attributions: {}, _update: vi.fn() },
    foliplus: {
      hint: { set: vi.fn(), clear: vi.fn(), registerIcon: vi.fn() },
    },
  };

  createdRegistries.push(ensureOverlayRegistry(map));

  // One class world for the fixture: installLeafletGlobals swaps in the
  // richer L mocks (fixture GridLayer/TileLayer/Marker...), and the carrier
  // probes key on `instanceof` — probing against the bare setup.ts classes
  // while the layers carry the fixture classes answers "unknown family".
  installLeafletGlobals();

  options.beforeController?.(map);

  ensureEvents(map);
  const owner = map.foliplus.registerOwner!(
    {
      namespace: "foliplus.layer",
      displayName: "LayerControl",
      provider: "LayerControl",
      [CORE_OWNER_AUTHORITY]: true,
    },
    { events: true },
  );
  owner.events!.own(EVENTS.CONTROL_OVERLAY_CLEAR, {
    kind: EVENT_POLICY_KIND.NOTIFICATION,
  });
  const manager = createController(
    map,
    options.data ?? [
      { id: "overlay1", name: "Polygons", role: "overlay", layer: polygonLayer },
      {
        id: "base1",
        name: "OSM",
        role: "base",
        layer: new TileLayer(),
        paneName: "tilePane",
      },
    ],
    {
      translate: TEST_ENV.translate,
      log: TEST_ENV.log,
      get config(): ConfigLayer {
        return TEST_ENV.config;
      },
    },
    options.filterScheduler ?? SYNC_FILTER_FRAME,
  );
  manager.enforceOrder();
  manager.ui = new LayerUI(manager, { ...TEST_ENV, eventProducer: owner.events });
  const ui = manager.ui!;
  options.beforeAttach?.(manager, ui);

  vi.useFakeTimers();
  manager.attachUI(container);
  options.afterAttach?.(manager, ui);
  vi.advanceTimersByTime(350);
  vi.useRealTimers();

  return { manager, ui, map };
};

/** The panel the fixture attached. `uiContainer` is nullable in the product —
 *  a subscriber can retire the control inside any notify — so a test that
 *  reaches into the panel says so explicitly and fails loudly when the control
 *  is gone, rather than silently reading a null. */
const attachedPanel = (ui: LayerUI): HTMLElement => {
  const container = ui.uiContainer;
  if (!container) throw new Error("fixture: the panel is not attached");
  return container;
};

const findItem = (ui: LayerUI, id: string): HTMLElement =>
  attachedPanel(ui).querySelector(`[${CONST.DATA.LAYER_ID}="${id}"]`) as HTMLElement;

/** Resolve the overlay group's toggle-all row and its chevron, plus a live
 *  read of its child rows. */
const attachWithGroup = (ui: LayerUI) => {
  const row = attachedPanel(ui).querySelector(
    `.${CONST.CLASSES.TOGGLE_ALL}[data-role="${ROLE.OVERLAY}"]`,
  ) as HTMLElement;
  const children = () =>
    Array.from(
      attachedPanel(ui).querySelectorAll<HTMLElement>(
        `${CONST.SEL.LAYER_ITEM}[data-layer-type="${ROLE.OVERLAY}"]`,
      ),
    );

  return {
    ui,
    row,
    foldBtn: row.querySelector(`.${CONST.CLASSES.FOLD_BTN}`) as HTMLElement,
    children,
  };
};

const allFolded = (rows: HTMLElement[]) =>
  rows.length > 0 &&
  rows.every(el => el.classList.contains(CONST.CLASSES.GROUP_FOLDED));

const pressKey = (el: HTMLElement, key: string) => {
  el.focus();
  el.dispatchEvent(
    new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key }),
  );
};

const overlayFoldBtn = (root: ParentNode) =>
  root
    .querySelector(`.${CONST.CLASSES.TOGGLE_ALL}[data-role="${ROLE.OVERLAY}"]`)!
    .querySelector(`.${CONST.CLASSES.FOLD_BTN}`) as HTMLElement;

// ── layer stubs and membership tracking shared across the event-contract
// tests (they moved here from the old notifyContract file so each per-script
// test suite can reach the same fixtures without copying). ──

/** A polygon-shaped layer stub — enough for the surface to resolve. The
 *  Path identity is what makes the carrier probe treat it as pane-capable. */
const polygonLayer = () => {
  const layer = {
    options: {},
    eachLayer: vi.fn(),
    getBounds: vi.fn(() => ({
      isValid: vi.fn(() => true),
      getSouthWest: () => ({ lat: 30, lng: 100 }),
      getNorthEast: () => ({ lat: 40, lng: 110 }),
    })),
  };
  Object.setPrototypeOf(layer, new window.L.Path());
  return asLayer(layer);
};

/** A polygon-shaped layer whose bounds the test supplies — the flyTo branch
 *  needs a single-point area, the rectangle branch a real extent. */
const polygonLayerWith = (
  southWest: [number, number],
  northEast: [number, number],
): L.Layer => {
  const center = {
    lat: (southWest[0] + northEast[0]) / 2,
    lng: (southWest[1] + northEast[1]) / 2,
  };
  const layer = {
    options: {},
    eachLayer: vi.fn(),
    getBounds: vi.fn(() => ({
      isValid: vi.fn(() => true),
      getSouthWest: () => ({ lat: southWest[0], lng: southWest[1] }),
      getNorthEast: () => ({ lat: northEast[0], lng: northEast[1] }),
      getCenter: () => center,
    })),
  };
  Object.setPrototypeOf(layer, new window.L.Path());
  return asLayer(layer);
};

/** A polygon-shaped layer stub that reports no usable bounds — the focus
 *  entry has to bail instead of drawing a rectangle. */
const polygonLayerWithoutBounds = (): L.Layer => {
  const layer = {
    options: {},
    eachLayer: vi.fn(),
    getBounds: vi.fn(() => ({ isValid: vi.fn(() => false) })),
  };
  Object.setPrototypeOf(layer, new window.L.Path());
  return asLayer(layer);
};

/** A polygon-shaped layer whose options and `setStyle` the test supplies — the
 *  style-row tests need to read back what a replay wrote. */
const polygonLayerWithStyle = (
  options: Record<string, unknown>,
  setStyle: ReturnType<typeof vi.fn>,
): L.Layer =>
  ({
    options,
    setStyle,
    getLatLngs: () => [
      [
        { lat: 30, lng: 100 },
        { lat: 40, lng: 100 },
        { lat: 40, lng: 110 },
      ],
    ],
  }) as L.Layer;

/** Track real map membership, keyed by the layer the projection diffs against.
 *  A `hasLayer` that always answers the same way turns every add and every
 *  remove into a diff miss. */
const trackMembership = (map: L.Map): Map<L.Layer, boolean> => {
  const onMap = new Map<L.Layer, boolean>();
  map.hasLayer = vi.fn((l: L.Layer) => onMap.get(l) ?? false);
  map.addLayer = vi.fn((l: L.Layer) => {
    onMap.set(l, true);
  });
  map.removeLayer = vi.fn((l: L.Layer) => {
    onMap.set(l, false);
  });
  return onMap;
};

/** One overlay in a fixture whose map membership is tracked, so the
 *  projection's diff against the map is real instead of a constant. The layer
 *  starts on the map, the way attach leaves it. */
const oneOverlay = (makeLayer: () => L.Layer = polygonLayer) => {
  const layer = makeLayer();
  const fixture = initFixture({
    data: [{ id: "overlay1", name: "Polygons", role: "overlay", layer }],
  });
  const onMap = trackMembership(fixture.map);
  onMap.set(layer, true);
  return { ...fixture, layer, onMap };
};

/** Build an awesome-markers author icon fixture. This is the single
 *  source for the author icon in the icon / iconColor / markerColor /
 *  markerIcon suites — the four files used to each carry a private copy
 *  that drifted apart (markerColor gained the `_setIconStyles` re-paint,
 *  icon kept a `withShadow` knob, iconColor had no shadow at all).
 *
 *  The union of knobs is accepted so every caller keeps working:
 *  className / bg / size (icon.ts, markerIcon/apply.ts), markerColor
 *  (icon.ts, markerColor.ts), iconColor / innerColor (iconColor.ts,
 *  markerColor.ts, markerIcon/apply.ts), withShadow (icon.ts, markerIcon/apply.ts).
 *  Extra `face` fields are harmless — no caller asserts on
 *  `author.options.iconColor` / `author.options.markerColor` directly
 *  (all four files assert only on the derived `.icon` reference), so the
 *  union always carries every face the probes could read. */
export const makeAuthorIcon = (
  opts: {
    className?: string;
    bg?: string;
    bgPosition?: string;
    size?: [number, number];
    markerColor?: string;
    iconColor?: string;
    innerColor?: string;
    withShadow?: boolean;
  } = {},
) => {
  const config = {
    className: opts.className ?? "awesome-marker",
    bg: opts.bg ?? "url(icon.png)",
    bgPosition: opts.bgPosition ?? "-24px 0",
    size: opts.size ?? ([36, 46] as [number, number]),
    markerColor: opts.markerColor ?? "blue",
    iconColor: opts.iconColor ?? "blue",
    innerColor: opts.innerColor,
    withShadow: opts.withShadow ?? true,
  };
  const author: FakeAuthorIcon = {
    options: {
      markerColor: config.markerColor,
      iconColor: config.iconColor,
      className: config.className,
      iconSize: config.size,
      iconAnchor: [config.size[0] / 2, config.size[1]],
      popupAnchor: [0, -config.size[1]],
    },
    createIcon: vi.fn(function (this: FakeAuthorIcon) {
      const div = document.createElement("div");
      div.className = config.className;
      div.style.backgroundImage = config.bg;
      div.style.backgroundPosition = config.bgPosition;
      div.style.width = `${config.size[0]}px`;
      div.style.height = `${config.size[1]}px`;
      div.innerHTML = config.innerColor
        ? `<i class="fa fa-map-marker" style="color:${config.innerColor}"></i>`
        : '<i class="fa fa-map-marker"></i>';
      // The real awesome-markers createIcon paints the preset sprite class
      // from the CURRENT options.markerColor (the derived icon overrides
      // options before calling this, so a chassis edit re-paints the class).
      this._setIconStyles?.(div, `icon-${this.options.markerColor}`);
      return div;
    }),
    _setIconStyles: vi.fn(function (
      this: FakeAuthorIcon,
      div: HTMLElement,
      name: string,
    ) {
      // Real L.Icon._setIconStyles appends options.className — the author
      // sprite class must survive the derived chassis swap.
      div.className =
        `awesome-marker-${name} ${this.options.className ?? config.className}`.trim();
      // The real awesome-markers _setIconStyles also sizes the box and offsets
      // it by the anchor (inline width/height + margin) — the derived icon
      // scales iconSize/iconAnchor before createIcon, so the fixture must
      // honour that, or a scaled build would stay at the natural box and the
      // outer Leaflet-positioned frame would not reflect the declared size.
      const size = this.options.iconSize as [number, number] | undefined;
      const anchor = this.options.iconAnchor as [number, number] | undefined;
      if (size) {
        div.style.width = `${size[0]}px`;
        div.style.height = `${size[1]}px`;
      }
      if (anchor) {
        div.style.marginLeft = `${-anchor[0]}px`;
        div.style.marginTop = `${-anchor[1]}px`;
      }
    }),
    createShadow: config.withShadow
      ? vi.fn(() => {
          const sh = document.createElement("div");
          sh.className = "awesome-marker-shadow";
          return sh;
        })
      : undefined,
  };
  return author;
};

/** A Leaflet default-icon author: an L.Icon.Default instance (the branch
 *  keys on `instanceof L.Icon.Default` first, then on createIcon -> <img>).
 *  Its createIcon returns a real <img> like Leaflet's _createImg, so the
 *  second clause also fires — the dedicated divIcon branch must take it
 *  over. */
export const makeDefaultIconAuthor = (): any => {
  const proto = window.L.Icon.Default.prototype;
  const author = Object.create(proto);
  author.options = { iconSize: [25, 41], iconAnchor: [12, 41] };
  author.createIcon = vi.fn(() => document.createElement("img"));
  return author;
};

/** A plain divIcon author: NO markerColor face. The capability probe must
 *  answer "none" so the marker-color row never renders for this carrier. */
export const makePlainDivIconAuthor = () => ({
  options: { className: "plain-div-icon" },
  createIcon: vi.fn(() => {
    const div = document.createElement("div");
    div.className = "plain-div-icon";
    return div;
  }),
  _setIconStyles: vi.fn((div: HTMLElement) => {
    div.className = "plain-div-icon";
  }),
});

/** An <img>-based author (Icon.Default / iconUrl): the marker-color
 *  capability probe must answer "none" — an <img> has no awesome-markers
 *  sprite chassis. */
export const makeImgAuthor = () => ({
  options: { className: "leaflet-marker-icon" },
  createIcon: vi.fn(() => {
    const img = document.createElement("img");
    img.className = "leaflet-marker-icon";
    return img;
  }),
  _setIconStyles: vi.fn((div: HTMLElement) => {
    div.className = "leaflet-marker-icon";
  }),
});

/** Receiver shape the fake author icon's own methods run against: the
 *  Leaflet icon `this` the fixture emulates (options + the style hook). */
interface FakeAuthorIcon {
  options: {
    markerColor?: string;
    iconColor?: string;
    className?: string;
    icon?: unknown;
    iconSize?: unknown;
    iconAnchor?: unknown;
    popupAnchor?: unknown;
    prefix?: unknown;
  };
  createIcon: {
    (this: FakeAuthorIcon): HTMLElement;
    mock: { calls: unknown[][] };
  };
  createShadow?: {
    (this: FakeAuthorIcon): HTMLElement;
    mock: { calls: unknown[][] };
  };
  _setIconStyles?: (div: HTMLElement, name: string) => void;
}

/** The one typed read of the factory deps' slotOf closure. The closure
 *  answers null for an id the registry does not hold and forwards to
 *  domain.slotOf otherwise; no public face exposes the unknown-id arm
 *  (its only production call site is the factory's enqueue guard), so the
 *  null contract is pinned here by own-field lookup on the factory deps. */
type SlotOfFn = NonNullable<ConstructorParameters<typeof LayerFactory>[0]["slotOf"]>;

export const slotOfId = (
  manager: LayerController,
  id: string,
): ReturnType<SlotOfFn> => {
  const factoryDesc = Object.getOwnPropertyDescriptor(manager, "factory");
  const factory: unknown =
    factoryDesc && "value" in factoryDesc ? factoryDesc.value : undefined;
  const depsDesc =
    factory !== null && typeof factory === "object"
      ? Object.getOwnPropertyDescriptor(factory, "deps")
      : undefined;
  const deps: unknown = depsDesc && "value" in depsDesc ? depsDesc.value : undefined;
  const slotOf: SlotOfFn | undefined =
    deps !== null && typeof deps === "object" ? Reflect.get(deps, "slotOf") : undefined;
  if (typeof slotOf !== "function") {
    throw new Error("slotOfId: factory deps expose no slotOf");
  }
  // Call through `deps` so the receiver matches the Reflect.apply shape this
  // helper replaced: today's production slotOf is a this-free arrow closure,
  // but a method-shaped slotOf would read its deps receiver.
  return typeof deps === "object" && deps !== null ? slotOf.call(deps, id) : slotOf(id);
};

/** The one typed read of the controller's private filter host. The host's
 *  replay/counts/applyClass/disposeHosts faces have no public LayerApi
 *  equivalent (their public trigger is registration itself), so suites that
 *  pin the host contract read it here — by own-field lookup, not by a type
 *  assertion at every call site. */
export const filterHostOf = (
  manager: LayerController,
): ReturnType<
  typeof import("#control/LayerControl/domain/filterHost.js").createFilterHost
> => {
  const desc = Object.getOwnPropertyDescriptor(manager, "filterHost");
  if (!desc || !("value" in desc)) {
    throw new Error("filterHostOf: controller has no own filterHost field");
  }
  return desc.value;
};

export {
  allFolded,
  attachWithGroup,
  attachedPanel,
  findItem,
  initFixture,
  installLeafletGlobals,
  makePane,
  oneOverlay,
  overlayFoldBtn,
  polygonLayer,
  polygonLayerWith,
  polygonLayerWithoutBounds,
  polygonLayerWithStyle,
  pressKey,
  trackMembership,
  GridLayer,
  TileLayer,
};
