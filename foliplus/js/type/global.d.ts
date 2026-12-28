// type/global.d — ambient declarations for globals unreachable by normal import.
/**
 * Ambient declarations for globals that cannot be reached by a normal import.
 *
 * Three origins:
 * - The per-control IIFE wrapper (`BaseControl._compile_component_template`)
 *   binds `map` and `CONFIG` as free variables.
 * - The shared runtime (`runtime/index.ts`) bootstraps `window.foliplus`.
 * - CDN scripts set their own globals — `L` (Leaflet), `turf`, `chroma`,
 *   `h3`, `gcoord`, `ss`, `GeoTIFF`, `pako`.
 *
 * `L` is declared as both a `const` (value) and a `namespace` (type),
 * so code can write `L.Control` in type positions and `L.control()`
 * in value positions — matching the real Leaflet global.
 *
 * Libraries whose used subset has no usable typings (turf v7, gcoord,
 * simple-statistics) are described inline; chroma, h3, geotiff and pako
 * are typed from their packages.
 */
import type * as ChromaJs from "chroma-js";
import type * as GeoJSON from "geojson";
import type * as Leaflet from "leaflet";
import type {
  OwnerDescriptor as CoreOwnerDescriptor,
  OwnerCapabilityNeeds as CoreOwnerNeeds,
  OwnerRegistration as CoreOwnerRegistration,
} from "#core/controlIdentity.js";
import type {
  ControlEventProducer as CoreControlEventProducer,
  EventBus as CoreEventBus,
  EventSubscriptionAPI as CoreEventSubscriptionAPI,
} from "#core/event/index.js";
import type { CustomProvider } from "#core/geocode/index.js";
import type {
  CanvasHandle as CoreCanvasHandle,
  LayerApi as CoreLayerApi,
  LayerDetail as CoreLayerDetail,
  LayersHandle as CoreLayersHandle,
} from "#core/layer/index.js";
import type {
  HintAPI as CoreHintAPI,
  HINT_DURATION,
  HintManager,
  ensureHint,
  registerHintIcon,
} from "#core/overlay/index.js";
import type { BaseControl } from "#foliplus/BaseControl.js";
import type { LocaleTables } from "#platform/locale.js";

// ── Inline CDN typings (no usable @types) ───────────────────────

/** Turf.js (CDN v7). Only the subset used by foliplus. */
type Turf = {
  distance: (a: GeoJSON.Feature, b: GeoJSON.Feature, opts?: object) => number;
  bearing: (a: GeoJSON.Feature, b: GeoJSON.Feature) => number;
  midpoint: (a: GeoJSON.Feature, b: GeoJSON.Feature) => GeoJSON.Feature;
  area: (polygon: GeoJSON.Feature) => number;
  point: (coords: number[]) => GeoJSON.Feature;
  polygon: (rings: number[][][]) => GeoJSON.Feature;
  circle: (
    coord: [number, number],
    radius: number,
    options: { steps?: number; units?: "kilometers" },
  ) => GeoJSON.Feature<GeoJSON.Polygon>;
};

/** gcoord (CDN). Only the subset used by foliplus. */
type Gcoord = {
  transform: (coords: number[], from: number, to: number) => number[];
  WGS84: number;
  GCJ02: number;
  BD09: number;
};

/** simple-statistics (CDN). */
type SimpleStats = {
  ckmeans: (data: number[], n: number) => number[][];
  quantileSorted: (sorted: number[], p: number) => number;
};

// ── Global declarations ────────────────────────────────────────

/** Augment Leaflet's Map with internal properties we use. */
declare module "leaflet" {
  interface Map {
    _layers: Record<string, L.Layer>;
    /**
     * Pane element registry. `createPane()` writes here and `getPane()` reads
     * it — pane removal must clear the entry so `createPane()` rebuilds instead
     * of reusing a detached element.
     */
    _panes: Record<string, HTMLElement>;
    /** Per-pane renderer registry. `getRenderer()` fills this lazily and
     *  re-adds any renderer it finds that is off the map, so a stale entry
     *  must be cleared whenever its pane is removed. */
    _paneRenderers: Record<string, L.Renderer>;
    isFullscreen?: boolean;
    /** Per-map foliplus API namespace, set piecemeal by the ensure* factories. */
    foliplus?: MapFoliplus;
  }
  interface Layer {
    _layers: Record<string, L.Layer>;
    /** Detached Leaflet internals used by setInteractive (core/layer/hitTarget). */
    _path?: SVGElement;
    _icon?: HTMLElement;
    _container?: HTMLElement;
    _initInteraction?: () => void;
  }
  interface LayerGroup {
    _layers: Record<string, L.Layer>;
  }
  interface TileLayer {
    // Leaflet keeps the tile URL template in _url (no public accessor).
    _url: string;
  }
  interface Popup {
    // The close button Leaflet builds when closeButton is enabled.
    _closeButton?: HTMLAnchorElement;
  }
  interface CRS {
    /** Geodesic destination (leaflet-geodesy plugin, CDN). */
    destination?: (
      latlng: L.LatLngExpression,
      distance: number,
      bearing: number,
    ) => L.LatLng;
  }
  namespace CRS {
    // Override the @types declaration so the geodesy-augmented Earth has destination().
    const Earth: CRS & {
      destination: (
        latlng: L.LatLngExpression,
        distance: number,
        bearing: number,
      ) => L.LatLng;
    };
  }
}

declare global {
  /** Per-component config injected by the Jinja2 IIFE. Generated from
   *  the `foliplus._config_schema` package — see `foliplus/js/config-schema.ts`. */
  type ComponentConfig = import("#foliplus/config-schema.js").ComponentConfig;
  /** The fields every component CONFIG carries, shared by the generated
   *  per-control interfaces (which do NOT extend the flat ComponentConfig —
   *  that one has a [key: string]: unknown escape hatch). Use this as the
   *  bound when a generic must work with both. */
  type ConfigCommon = import("#foliplus/config-schema.js").ConfigCommon;

  /** Runtime helpers injected by the foliplus Python wrapper and written by
   * the shared runtime (`runtime/index.ts`) plus the generated
   * `_shared-registry.ts`. Members written by any of them must land here or
   * they silently type as `unknown`; the guard in
   * test/js/guard/map-api-mount-registry checks every registry seed.
   *
   * Hint instances deliberately do NOT appear on this interface: the per-map
   * `hint` API (set/clear/registerIcon) lives only on `map.foliplus` (see
   * {@link MapFoliplus}). The hint *module* factory `ensureHint` is what
   * reaches the per-map namespace. */
  interface Foliplus {
    isInitialized: boolean;
    /** Build version (`git describe`), set once by the shared runtime. */
    version: string;
    /** Runtime fingerprint string (not a schema object) built into this runtime. */
    runtimeFingerprint: string;
    /** Page-level diagnostic: the CONFIG contract fingerprint (a short SHA-256
     *  of the schema dump), written into this page's shared header by the
     *  Python package that rendered it. Not a CONF field — no component reads it;
     *  a page mixing two runtime builds can name the contract each was built
     *  against. */
    contractFingerprint?: string;
    /** Optional bootstrap-time diagnostic hook, same signature as the per-map
     *  `map.foliplus.onError`. The shared runtime executes in the page `<head>`
     *  before any map exists, so this global hook is the only one reachable
     *  there; a page mixing foliplus builds reports through it with event
     *  "runtime" or "component" when a component bundle differs. */
    onError?: (event: string, error: unknown) => void;
    /** Hint module: the module-level hint registry + `HintManager` factory the
     *  shared runtime publishes (`runtime/index.ts`). It owns `HINT_DURATION` —
     *  there is no top-level `window.foliplus.HINT_DURATION`. (The per-map
     *  `map.foliplus.hint` set/clear/registerIcon API is a different object.) */
    hintModule: {
      ensureHint: typeof ensureHint;
      HINT_DURATION: typeof HINT_DURATION;
      HintManager: typeof HintManager;
      registerHintIcon: typeof registerHintIcon;
    };
    /** Leaflet `BaseControl` base class shared by every component. */
    BaseControl: typeof BaseControl;
    reverseGeocode: (
      map: Leaflet.Map,
      lng: number | string,
      lat: number | string,
      code?: string,
      provider?: string | CustomProvider,
      providerConfig?: Record<string, unknown> | null,
    ) => Promise<string>;
    geocode: (
      map: Leaflet.Map,
      address: string,
      code?: string,
      provider?: string | CustomProvider,
      providerConfig?: Record<string, unknown> | null,
    ) => Promise<{ lng: number; lat: number; displayName: string } | null>;
    /** lng/lat are map CRS; displayName is the provider's raw display_name. */
    cacheSuggestion: (
      map: Leaflet.Map,
      address: string,
      lng: number,
      lat: number,
      displayName: string,
      provider?: string | CustomProvider,
      providerConfig?: Record<string, unknown> | null,
      code?: string,
    ) => void;
    localeTables: LocaleTables;
    /** Per-component locale tables injected once per map by BaseControl.py.
     *  Maps component name to a dict of language code → string table, so
     *  the browser can auto-detect language at runtime. */
    componentTables?: Record<string, Record<string, Record<string, string>>>;
    /** Shared core modules, exposed by the generated `_shared-registry.ts`. */
    core: Record<string, unknown>;
    /** Shared platform modules, exposed by the generated
     *  `_shared-registry.ts`. */
    platform: Record<string, unknown>;
    /** Shared ui modules (the ui package root), exposed by the generated
     *  `_shared-registry.ts`. */
    ui: Record<string, unknown>;
  }

  const L: typeof Leaflet;
  namespace L {
    type ControlOptions = Leaflet.ControlOptions;
    type Control = Leaflet.Control;
    type Map = Leaflet.Map;
    type Marker = Leaflet.Marker;
    type Popup = Leaflet.Popup;
    type Layer = Leaflet.Layer;
    type LayerGroup = Leaflet.LayerGroup;
    type Renderer = Leaflet.Renderer;
    type SVG = Leaflet.SVG;
    type LeafletEvent = Leaflet.LeafletEvent;
    type LeafletMouseEvent = Leaflet.LeafletMouseEvent;
    type LeafletEventHandlerFn = Leaflet.LeafletEventHandlerFn;
    type LatLngExpression = Leaflet.LatLngExpression;
    type LatLng = Leaflet.LatLng;
    type LatLngBounds = Leaflet.LatLngBounds;
    type CircleMarker = Leaflet.CircleMarker;
    type DivIcon = Leaflet.DivIcon;
    type Polyline = Leaflet.Polyline;
    type Polygon = Leaflet.Polygon;
    type Circle = Leaflet.Circle;
    type LayerOptions = Leaflet.LayerOptions;
    type Path = Leaflet.Path;
    type PathOptions = Leaflet.PathOptions;
    type GridLayer = Leaflet.GridLayer;
    type GridLayerOptions = Leaflet.GridLayerOptions;
    type ImageOverlay = Leaflet.ImageOverlay;
    type TileLayer = Leaflet.TileLayer;
    type TileLayerOptions = Leaflet.TileLayerOptions;
    type CRS = Leaflet.CRS;
  }

  /** A layer entry in the LayerControl ordered registry (read-only view). */
  type LayerInfo = CoreLayerDetail;

  /** A persisted MeasureControl measurement.
   * Unit conventions: | totalDistance / radius / segments[].distance => meters;
   * segments[].bearing => degrees (0-360, clockwise from north);
   * area => square meters; coordinates => longitude/latitude in degrees. */
  interface MeasureData {
    id?: string;
    type: string;
    lng?: number;
    lat?: number;
    address?: string | null;
    points?: Array<{ lng: number; lat: number }>;
    segments?: Array<{ lng: number; lat: number; distance: number; bearing: number }>;
    totalDistance?: number;
    area?: number;
    center?: { lng: number; lat: number };
    target?: { lng: number; lat: number };
    radius?: number;
    [key: string]: unknown;
  }

  /** Return type of `LayerApi.createCanvas`. */
  type CanvasHandle = CoreCanvasHandle;

  /** Return type of `LayerApi.createLayers`. */
  type LayersHandle = CoreLayersHandle;

  /** Per-map foliplus API namespace, attached as `map.foliplus`.
   *
   * All members are required, but each is seeded by exactly one factory
   * (ensureHint / ensureLayerApi / ensureEvents) which runs on first use —
   * code must therefore only
   * reach a member through the factory, never assume the namespace is
   * complete. {@link ensureMapFoliplus} owns the `layerApi: null` seed; it is
   * the single place that lies about the interface, and it is load-bearing:
   * the factories read their members off `map.foliplus!` unguarded, so
   * `MapFoliplus` must stay a complete object or those call sites become
   * TS2722. */
  interface MapFoliplus {
    /** LayerControl public API (always available; lightweight until LayerControl upgrades it). */
    layerApi: LayerApi;
    /** Per-map hint API (set/clear/registerIcon). */
    hint: CoreHintAPI;
    /** Public read-only event subscription façade (emit/publish are internal). */
    events: CoreEventSubscriptionAPI;
    /** Public owner registration for third-party event producers. The
     *  registry behind it stays internal: callers receive one typed
     *  capability and a release function, never an owner id or the registry. */
    registerOwner: (
      descriptor: CoreOwnerDescriptor,
      needs?: CoreOwnerNeeds,
    ) => CoreOwnerRegistration & {
      readonly events?: CoreControlEventProducer;
    };
    /** Optional per-map diagnostic hook: called with the event name and the
     *  error whenever a notification broadcast records a consumer failure,
     *  and when a scheduled style apply fails on a late frame — the event
     *  name is the sourcing event for a content-change replay, or
     *  "foliplus:style:apply" for a panel write. Lets a host observe a
     *  broken subscriber instead of grepping console. */
    onError?: (event: string, error: unknown) => void;
    /** Default geocode provider spec for this map, registered by provider-aware
     *  controls (e.g. SearchControl) so indirect geocoding follows it. */
    geocodeProvider?: string | CustomProvider;
  }

  /** LayerControl public API, exposed on `map.foliplus.layerApi`.
   * Defined in core/layer/query/type.ts — implemented by both LayerController (full)
   * and ensureLayerApi's lightweight default. */
  type LayerApi = CoreLayerApi;

  /** Per-map cross-component event bus (`map.foliplus.events`). */
  type EventBus = CoreEventBus;

  const map: Leaflet.Map;
  const foliplus: Foliplus;
  const CONFIG: ComponentConfig;
  /** Build-time constant: `git describe` inlined by esbuild define. */
  const __FOLIPLUS_VERSION__: string;
  /** Build-time constant: schema fingerprint (sha256 of the schema dump, 12 hex) inlined by esbuild define. */
  const __FOLIPLUS_SCHEMA__: string;

  const turf: Turf;
  const gcoord: Gcoord;
  const chroma: ChromaJs;
  const ss: SimpleStats;
  const h3: typeof import("h3-js");

  /** geotiff.js (CDN, ExportControl). Provides GeoTIFF.writeArrayBuffer. */
  const GeoTIFF: typeof import("geotiff");
  /** pako (CDN, ExportControl). Deflate/inflate for GeoTIFF compression. */
  const pako: typeof import("pako");

  interface Window {
    foliplus: Foliplus;
    CONFIG: ComponentConfig;
    L: typeof Leaflet;
    map: Leaflet.Map;
  }
}
