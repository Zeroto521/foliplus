// core/layer/runtime/capabilityProbe — leaf-level capability recognizers, one-walk carrier probing, and the surface capability resolution composed from them.
import * as CONST from "../const.js";
import type { LayerKind } from "../model/layer.js";
import { deriveLayerKind } from "./capabilityQuery.js";
import { isMigratableLeaf } from "./carrier.js";
import { safeRead } from "./safeRead.js";
import type { LayerCapabilities, LayerCarrierProbe, PaneSpec } from "./type.js";
import { isGroupNode, someLeaf, walkLeaf } from "./walkLeaf.js";
import { isPixelRadiusLeaf } from "#core/leafletAdapter.js";

/** Whether any leaf in the tree owns a *pixel* radius — the honest carrier
 *  check for the size axis. The single-leaf test is `isPixelRadiusLeaf`; this
 *  is only the tree aggregation on top of it, and the size write path
 *  (`size.ts`) uses the same recognizer, so a row that renders always has a
 *  leaf it can write. */

/** The GeoJSON geometry types that own a fill. `MultiLineString` and
 *  `MultiPoint` are deliberately absent: their `getLatLngs()` is nested
 *  exactly like a Polygon ring, so no amount of coordinate inspection can
 *  tell the two apart. Only a declaration decides. */
const AREAL_GEOMETRY_TYPES: ReadonlySet<string> = new Set(["Polygon", "MultiPolygon"]);

/** The reserved property a cross-realm or third-party Path sets to claim the
 *  fill axis. `instanceof L.Polygon` cannot see another window's class
 *  identity, and not every adapter ships a GeoJSON envelope, so the escape
 *  hatch is declared rather than inferred from coordinate nesting. */
const FILL_OPT_IN = "_foliplusAreal";

/** A third-party or cross-realm Path can be a class whose property getters
 *  throw, so a single read is its own boundary: a failing read is evidence of
 *  nothing, and the caller falls through to the signal that still answers.
 *  `undefined` is exactly what every caller needs - "nothing said". */
/** Read a geometry type out of one GeoJSON envelope.
 *
 *  Every level is its own boundary, not just the envelope's owner: a
 *  third-party layer can hand back a real `feature` object whose *own*
 *  `geometry` (or `geometry.type`) is a getter that throws, and a shallow
 *  guard stops one read short of that. `undefined` at any level means that
 *  level said nothing, so the caller moves on to its next signal. */
const envelopeGeometryType = (envelope: unknown): string | undefined => {
  if (envelope === null || typeof envelope !== "object") return undefined;
  const geometry = safeRead(() => (envelope as { geometry?: unknown }).geometry);
  if (geometry === null || typeof geometry !== "object") return undefined;
  const declared = safeRead(() => (geometry as { type?: unknown }).type);
  return typeof declared === "string" ? declared : undefined;
};

/** Read the geometry type a node exposes, if it exposes one — the GeoJSON
 *  envelope on `feature` first (cheapest), then a `toGeoJSON()` call. A
 *  throwing getter or call is not evidence of any geometry, so it is
 *  ignored. Both sources funnel through the one envelope parser, so the
 *  shallow-read hole cannot reopen on one of them only. */
const observedGeometryType = (node: {
  feature?: unknown;
  toGeoJSON?: unknown;
}): string | undefined => {
  const fromFeature = envelopeGeometryType(safeRead(() => node.feature));
  if (fromFeature !== undefined) return fromFeature;
  if (safeRead(() => typeof node.toGeoJSON === "function")) {
    const out = safeRead(() => (node.toGeoJSON as () => unknown)());
    return envelopeGeometryType(out);
  }
  return undefined;
};

/** Whether one node exposes a runtime `setStyle`. The guard is the
 *  recognizer's, not the walk's: a throwing getter answers nothing, so the axis
 *  reads "none" instead of the walk dying mid-tree.
 */
const hasSetStyle = (node: unknown): boolean =>
  safeRead(() => typeof (node as { setStyle?: unknown }).setStyle) === "function";

/** Whether any leaf in the tree exposes a runtime `setStyle` — the honest
 *  carrier check for the vector stroke axis (border). */

/** Whether one node exposes a runtime `setIcon` — the marker icon carrier.
 *  Same guard as `hasSetStyle`: a throwing getter answers nothing, so the
 *  axis reads "none" instead of the walk dying mid-tree. */
const hasSetIcon = (node: unknown): boolean =>
  safeRead(() => typeof (node as { setIcon?: unknown }).setIcon) === "function";

/** A per-icon cache for the glyph-color probe: createIcon can be expensive
 *  (it builds a DOM node), so a completed probe is cached for the icon
 *  instance. A probe that failed mid-read is not an answer and is not cached
 *  - the next query retries it. Keyed by the icon object, not the leaf,
 *  because every marker leaf owns its own icon instance and the probe result
 *  is a property of the icon type, not of the leaf. */
const glyphCapableIcon = new WeakMap<object, boolean>();

/** Whether one icon instance can carry a glyph node — the honest carrier
 *  check for the glyph-color axis. "Can carry a glyph" means the authored
 *  icon's `createIcon()` output is a DOM Element that is not an
 *  `HTMLImageElement` — i.e. a div-type icon (awesome-markers / a plain
 *  DivIcon we can paint), not an `<img>`-based `Icon.Default` /
 *  `iconUrl`. A div-type icon can hold an inner `<i>` glyph node even if
 *  the author drew none (our derive inserts one), so the probe answers
 *  "native" for a bare divIcon too. Same throwing-getter guard as
 *  `hasSetIcon` — a hostile getter answers nothing rather than walking
 *  mid-flight. */
const canPaintGlyphOnIcon = (icon: unknown): boolean => {
  if (typeof icon !== "object" || icon === null) return false;
  const cached = glyphCapableIcon.get(icon);
  if (cached !== undefined) return cached;
  const result = safeRead(() => {
    const createIcon = (icon as { createIcon?: unknown }).createIcon;
    if (typeof createIcon !== "function") return false;
    const output = (createIcon as () => unknown).call(icon);
    return (
      typeof output === "object" &&
      output !== null &&
      output instanceof Element &&
      !(output instanceof HTMLImageElement)
    );
  });
  // `undefined` is the guard's "the read itself failed" (a throwing getter or
  // createIcon call), not an answer. Caching it as false would permanently
  // judge a transient failure incapable; retry on the next query instead.
  if (result === undefined) return false;
  glyphCapableIcon.set(icon, result);
  return result;
};

/** Whether the leaf is a glyph-color carrier: a runtime `setIcon` whose
 *  authored icon can paint a glyph (div-based, not `<img>`-based). Same
 *  throwing-getter guard as `hasSetIcon` — a hostile getter answers
 *  nothing rather than walking mid-flight. */
const hasIconColorLeaf = (node: unknown): boolean =>
  safeRead(
    () =>
      typeof (node as { setIcon?: unknown }).setIcon === "function" &&
      canPaintGlyphOnIcon((node as { options?: { icon?: unknown } }).options?.icon),
  ) === true;

/** Whether the leaf is a chassis-color carrier: a runtime `setIcon` whose
 *  authored icon is an AwesomeMarkers (it declares a `markerColor` option —
 *  the sprite background preset). A bare divIcon, an `L.Icon.Default`
 *  (`<img>`) and a plain `iconUrl` marker all answer "none": their chassis
 *  is not the awesome-markers sprite, so changing the preset would not paint
 *  anything. Same throwing-getter guard as `hasSetIcon` — a hostile getter
 *  answers nothing rather than walking mid-flight. */
const hasMarkerColorLeaf = (node: unknown): boolean =>
  safeRead(
    () =>
      typeof (node as { setIcon?: unknown }).setIcon === "function" &&
      (() => {
        const icon = (
          node as { options?: { icon?: { options?: Record<string, unknown> } } }
        )?.options?.icon?.options;
        // folium camelizes every option key at render (folium/template.py); the snake spelling is accepted for hand-built Leaflet icons and as a guard if folium ever stops camelizing. Accept both spellings.
        return typeof (icon?.markerColor ?? icon?.marker_color) === "string";
      })(),
  ) === true;

/** Whether any leaf is a Leaflet Marker — the probe that decides whether a
 *  surface needs a marker-shadow pane. Guarded the same way as the native
 *  setter checks in `LayerSurface`: a stripped Leaflet mock (no `Marker`)
 *  must read as "no marker", not throw on `instanceof undefined`. */
/** One node is a Leaflet Marker — a carrier/DOM capability boundary, NOT the
 *  geometry-family predicate: only L.Marker owns an icon + shadow pane
 *  (CircleMarker/Circle have none), and the read must stay safe on a stripped
 *  Leaflet mock or a throwing getter. Geometry classification uses the shared
 *  predicates in `core/layer/geometry.ts`. */
const isMarkerLeaf = (node: unknown): boolean =>
  typeof L.Marker !== "undefined" && safeRead(() => node instanceof L.Marker) === true;

/** Whether any leaf is a Leaflet Marker — the probe that decides whether a
 *  surface needs a marker-shadow pane. The single-leaf test is `isMarkerLeaf`. */
const hasMarkerLeaf = (node: unknown): boolean => someLeaf(node, isMarkerLeaf);

/** Whether one leaf is a stroke-shaped style leaf: a leaf that owns a runtime
 *  `setStyle`, is not a container, and is not claimed by the areal fill rule.
 *  The line-face counterpart of `isArealStyleLeaf`, used by the paint read:
 *  a Polyline / MultiPolyline / GeoJSON line leaf is a stroke, and so is a
 *  third-party Path with a `setStyle` that no geometry-family predicate
 *  recognizes. Geometry-family classification stays in `../geometry.js` -
 *  this asks what the leaf can paint, not what geometry it is. */
const isLineStyleLeaf = (node: unknown): boolean =>
  hasSetStyle(node) && !isGroupNode(node) && !isArealStyleLeaf(node);

/** Whether any leaf is an areal fill carrier — see `isArealStyleLeaf`. */

const probeLayerCarrier = (node: unknown): LayerCarrierProbe => {
  const hits = new Set<ProbeBackedSlot>();
  let known = 0;
  let unknown = 0;
  walkLeaf(node, leaf => {
    for (const slot of PROBE_SLOTS) {
      if (!hits.has(slot) && LEAF_CAPABILITY_PROBES[slot](leaf)) hits.add(slot);
    }
    if (isMigratableLeaf(leaf)) known += 1;
    else unknown += 1;
  });
  return {
    ...probeTiers(hits),
    migratable: unknown > 0 ? "mixed" : known > 0 ? "ok" : "empty",
  };
};

/** A leaf that owns `setStyle` and an areal geometry — a fill/write-capability
 *  boundary, not the geometry-family classification (a Polygon is both, a
 *  CircleMarker is fillable without being a path).
 *
 *  The answer comes from a declaration, never from coordinate nesting: a
 *  Polygon ring and a MultiPolyline share the same `getLatLngs()` shape, so
 *  guessing from it paints line geometry as if it were an area. In order:
 *   1. `getRadius` — Circle / CircleMarker, where the radius IS the geometry;
 *   2. `FILL_OPT_IN` — a cross-realm or third-party Path declaring itself;
 *   3. `instanceof L.Polygon` — Rectangle extends it, so it covers both;
 *   4. a GeoJSON-declared `Polygon` or `MultiPolygon`.
 *  Without one of those a leaf is not fillable, which is how a bare Polyline,
 *  a MultiPolyline / MultiLineString, a Marker, a GridLayer and an
 *  ImageOverlay all fall out — their write axis is not a fill. */
const isArealStyleLeaf = (node: unknown): boolean => {
  if (node === null || node === undefined || typeof node !== "object") return false;
  const n = node as {
    setStyle?: unknown;
    getRadius?: unknown;
    feature?: unknown;
    toGeoJSON?: unknown;
    [key: string]: unknown;
  };
  // Each read is its own boundary: a getter that throws answers nothing, so
  // the probe falls through to the next signal instead of aborting the walk.
  if (safeRead(() => typeof n.setStyle) !== "function") return false;
  // 1. Circle / CircleMarker: the radius is the geometry.
  if (safeRead(() => typeof n.getRadius) === "function") return true;
  // 2. Declared fillable — the cross-realm / custom-path escape hatch.
  if (safeRead(() => n[FILL_OPT_IN]) === true) return true;
  // 3. Leaflet-native Polygon (Rectangle extends it). `instanceof` sees only
  //    this realm's identity, which is why step 2 exists.
  if (safeRead(() => typeof L.Polygon !== "undefined" && n instanceof L.Polygon)) {
    return true;
  }
  // 4. GeoJSON-observed geometry type.
  return AREAL_GEOMETRY_TYPES.has(observedGeometryType(n) ?? "");
};

/** One capability tier: a carrier answer, never a boolean. */
type CapabilityTier = (typeof CONST.CAP_TIER)[keyof typeof CONST.CAP_TIER];

/** The surface facts a declared-only tier reads. Structural on purpose: the
 *  surface owns its full options type, and the profile names only the fields
 *  its rows read. */
type SurfaceReads = {
  readonly layer: L.Layer | null;
  readonly canvas?: boolean;
  readonly paneSpecs?: readonly { readonly role: string }[];
};

/** One capability slot's row: the leaf recognizer (null = declared only, the
 *  walk never answers it), the cluster kind's honest tier, and - for a slot no
 *  recognizer can answer - the surface read that decides it. */
type CapabilityProfileRow = {
  readonly probe: ((leaf: L.Layer) => boolean) | null;
  readonly cluster: CapabilityTier;
  readonly surface?: (opts: SurfaceReads) => CapabilityTier;
};

/** The tier slots the profile must cover. */
type CapabilitySlot = Exclude<keyof LayerCapabilities, "relocatable" | "bounds">;

/** The size probe is the adapter's recognizer behind a local wrapper: the
 *  table is built at module init, and a test that mocks the adapter module
 *  must not make that init read a binding the mock does not define. */
const hasPixelRadius = (leaf: L.Layer): boolean => isPixelRadiusLeaf(leaf);

/** Every carrier capability in one table: the probe-backed slots and the
 *  declared-only ones side by side, so "no recognizer" is a decision instead
 *  of a gap, and the cluster profile is a column rather than a second table.
 *  This is the PER-LAYER carrier profile (what one layer can do). It is not
 *  the API shape: LAYER_API_CAPABILITIES (query/public.ts, surfaced through
 *  api.ts) describes the global LayerAPI surface and is not a second
 *  capability fact about a layer. */
const CAPABILITY_PROFILE = {
  fill: { probe: isArealStyleLeaf, cluster: CONST.CAP_TIER.NONE },
  stroke: { probe: hasSetStyle, cluster: CONST.CAP_TIER.NONE },
  size: { probe: hasPixelRadius, cluster: CONST.CAP_TIER.NONE },
  icon: { probe: hasSetIcon, cluster: CONST.CAP_TIER.NONE },
  iconColor: { probe: hasIconColorLeaf, cluster: CONST.CAP_TIER.NONE },
  markerColor: { probe: hasMarkerColorLeaf, cluster: CONST.CAP_TIER.NONE },
  opacity: { probe: null, cluster: CONST.CAP_TIER.NONE },
  zoomRange: {
    probe: null,
    cluster: CONST.CAP_TIER.NONE,
    surface: opts =>
      opts.layer instanceof L.GridLayer ? CONST.CAP_TIER.NATIVE : CONST.CAP_TIER.NONE,
  },
  visibility: {
    probe: null,
    cluster: CONST.CAP_TIER.NATIVE,
    surface: opts =>
      opts.layer
        ? CONST.CAP_TIER.NATIVE
        : opts.canvas
          ? CONST.CAP_TIER.PANE
          : CONST.CAP_TIER.NONE,
  },
  label: {
    probe: null,
    cluster: CONST.CAP_TIER.NONE,
    surface: opts =>
      opts.paneSpecs?.some(spec => spec.role === CONST.PANE_ROLE.LABEL)
        ? CONST.CAP_TIER.PANE
        : CONST.CAP_TIER.NONE,
  },
} as const satisfies Record<CapabilitySlot, CapabilityProfileRow>;

/** A slot the walk answers: its row has a recognizer. Derived, so the union and
 *  the table cannot disagree. */
type ProbeBackedSlot = {
  [K in CapabilitySlot]: (typeof CAPABILITY_PROFILE)[K]["probe"] extends null
    ? never
    : K;
}[CapabilitySlot];

/** The probe-backed slots, derived from the same rows the union reads. */
const PROBE_SLOTS = (Object.keys(CAPABILITY_PROFILE) as CapabilitySlot[]).filter(
  (slot): slot is ProbeBackedSlot => CAPABILITY_PROFILE[slot].probe !== null,
);

const LEAF_CAPABILITY_PROBES = Object.fromEntries(
  PROBE_SLOTS.map(slot => [slot, CAPABILITY_PROFILE[slot].probe]),
) as Record<ProbeBackedSlot, (leaf: L.Layer) => boolean>;

/** The tier half of the probe answer, one row per table entry: the projection
 *  cannot list a slot the walk never fills. */
const probeTiers = (
  hits: ReadonlySet<ProbeBackedSlot>,
): Record<ProbeBackedSlot, LayerCarrierProbe[ProbeBackedSlot]> =>
  Object.fromEntries(
    PROBE_SLOTS.map(slot => [slot, hits.has(slot) ? "native" : "none"]),
  ) as Record<ProbeBackedSlot, LayerCarrierProbe[ProbeBackedSlot]>;

/** Honest capability profile for `kind: "cluster"`. Named so the UI and the
 *  regression suite share one answer: cluster icons live in the shared
 *  `markerPane` (opacity/zoomRange/bounds have no honest carrier), but the
 *  group itself is an `L.Layer` so visibility is still map membership. */

/** The cluster column of the profile, projected: every row already carries its
 *  tier, so this cannot list a slot the profile lacks (or miss one). */
const CLUSTER_CAPABILITIES = {
  ...(Object.fromEntries(
    (Object.keys(CAPABILITY_PROFILE) as CapabilitySlot[]).map(slot => [
      slot,
      CAPABILITY_PROFILE[slot].cluster,
    ]),
  ) as Record<CapabilitySlot, LayerCapabilities[CapabilitySlot]>),
  relocatable: false,
  bounds: false,
} as LayerCapabilities;

/** A slot whose tier is the surface read: its row carries one. Derived, so the
 *  projection below cannot name a slot the profile does not answer. */
type SurfaceBackedSlot = {
  [K in CapabilitySlot]: (typeof CAPABILITY_PROFILE)[K] extends {
    surface: (opts: SurfaceReads) => CapabilityTier;
  }
    ? K
    : never;
}[CapabilitySlot];

/** The declared tier of one surface-decided slot: the profile owns the read,
 *  the surface only names the slot. */
const surfaceTierOf = <K extends SurfaceBackedSlot>(
  slot: K,
  opts: SurfaceReads,
): LayerCapabilities[K] => {
  const row: CapabilityProfileRow = CAPABILITY_PROFILE[slot];
  // SurfaceBackedSlot is derived from the rows that carry the read; the row's
  // tier type is the slot's declared type by the profile's `satisfies`.
  return row.surface!(opts) as LayerCapabilities[K];
};

/** Whether the layer paints through a setter of its own (not a pane of ours).
 *
 *  `GridLayer` and `ImageOverlay` both fall into this bucket, for different
 *  reasons. `GridLayer` (and its `TileLayer` subclass) carries
 *  `options.opacity` + `minZoom`/`maxZoom` and reads them at `addLayer`.
 *  `ImageOverlay`'s `<img>` is relocated into the layer's own pane by
 *  `PaneManager.pinLateContent`, and its z placement plus the pane-scoped
 *  focus rules depend on that. Its opacity is still written through the
 *  layer's own `setOpacity`: that is the honest carrier for a single image —
 *  a capability answer, not a "the pane write cannot reach it" fallback. */
const usesNativeSetter = (layer: L.Layer): boolean =>
  (typeof L.GridLayer !== "undefined" && layer instanceof L.GridLayer) ||
  (typeof L.ImageOverlay !== "undefined" && layer instanceof L.ImageOverlay);

/** Whether a layer carries its own `getBounds()`. Presence of the method, not
 *  its answer: the answer depends on what the layer currently holds, while
 *  `capabilities.bounds` is a static declaration made at register time. */
const hasBoundsProvider = (layer: L.Layer | null | undefined): boolean =>
  layer != null &&
  typeof (layer as L.Layer & { getBounds?: () => L.LatLngBounds }).getBounds ===
    "function";

/** Whether the layer or any leaf under it carries `getBounds()`. A container's
 *  own extent is not required when its members have one: the focus path already
 *  unions the leaves (ui/focus/overlay.ts computeLayerBounds), so the capability
 *  must answer the same question or the menu disables a focus that would work. */
const hasBoundsLeaf = (layer: L.Layer | null | undefined): boolean =>
  hasBoundsProvider(layer) || someLeaf(layer, hasBoundsProvider);

/** Options a surface is resolved from — the register-time declaration only. */
interface SurfaceFaceOpts {
  id: string;
  layer: L.Layer | null;
  /** Declared kind — the registry's authority (`LayerRegistry.kindFor` is
   * the single place a registered layer's kind is derived), which
   * `LayerController.surfaceFor` forwards down here. When a direct caller
   * declares nothing, `kindOf` probes the layer family. */
  kind?: LayerKind;
  /** Third-party carrier payload (`kind: "custom"`). The registry forwards
   * `carrier.custom`; without it a caller that only supplies a payload would
   * be probed into whatever its `layer` happens to look like. */
  custom?: unknown;
  /** The pane the caller declared for this layer, if any. */
  paneName?: string | null;
  /** The panes this layer paints into, in draw order. */
  paneSpecs?: readonly PaneSpec[];
  /** True for a `createCanvas` surface: its pane carries a canvas, not SVG. */
  canvas?: boolean;
  /** The fill of a solid-color basemap. Its presence decides the surface's
   *  shape, not its value — see `SurfaceDeclaration.color`. */
  color?: string | null;
  /** Bounds provider the caller declared (canvas surfaces). Drives the
   *  `capabilities.bounds` answer — a canvas without a provider has no
   *  honest carrier for focus, so the UI disables the action rather than
   *  letting a click land as a silent no-op. */
  getBounds?: (() => L.LatLngBounds | null) | null;
}

/** Resolve a face's kind: the declaration wins, otherwise probe the layer
 *  family — the same precedence as the registry's `kindFor`, so the two
 *  resolve points cannot disagree when both are handed the same facts.
 *
 *  The registry is the authority for a registered layer: it always hands its
 *  own `LayerInfo.kind` down, and the probe below then only ever serves a
 *  direct `LayerSurface` caller that declared nothing. Reading the declaration
 *  is what keeps an explicitly typed layer honest — a caller that declares
 *  `kind: "custom"` or `kind: "vector"` on a layer whose tree looks like
 *  something else used to be re-derived away from its own declaration here. */
const kindOf = (opts: SurfaceFaceOpts): LayerKind => opts.kind ?? deriveLayerKind(opts);

/** Resolve a surface's capabilities from what it actually owns.
 *
 *  Every situation where content could land outside our panes is either given
 *  a carrier or honestly downgraded to "none" here — that is the precondition
 *  for deleting the per-feature walk: no case is left with a write that is
 *  neither owned nor declared impossible.
 *
 *    - MarkerCluster → "none" for both. The cluster icons stay in the shared
 *      `markerPane`, `eachLayer` cannot reach them.
 *    - GridLayer / ImageOverlay → "native". `ImageOverlay`
 *      `setOpacity` immediate-and-correct; `GridLayer` options immediate at
 *      addLayer (zoomRange honest only for GridLayer, not ImageOverlay).
 *    - Everything else registered with a content surface → "pane" (declared
 *      or synthesized). Includes createCanvas whose canvas sits in its own
 *      dedicated pane.
 *
 *  The only "none" left is a layer that has no content we can route: the
 *  constructor synthesizes no pane and none is declared — e.g. a third-party
 *  plugin that builds its own canvas in Leaflet's `overlayPane`. Its content
 *  is not ours to write.
 *
 *  `bounds` answers a different question — "can we ask this surface for a
 *  geographic extent to focus on?" — and its rules are different:
 *
 *    - MarkerCluster's group bounds are unreliable (Leaflet's own docs warn
 *      that they're a bounding box of the leaves' bounds, but individual
 *      cluster markers may sit outside), so we treat them as having no
 *      honest carrier and let the UI disable focus.
 *    - GridLayer / ImageOverlay carry their own `getBounds` — `native`.
 *    - A Layer with a `getBounds()` method (most Leaflet vector layers,
 *      groups with leaves that expose bounds) gets `true`.
 *    - A canvas surface gets `true` only if the caller provided a
 *      `getBounds` provider; a bare canvas has no idea what it covers.
 *
 *  `treeDerived` is the audit contract: true only for the pane-carrier
 *  branches, whose style axes and opacity tier are projections of the live
 *  tree rather than of the declaration. */
interface CapabilityResolution {
  capabilities: LayerCapabilities;
  /** True when the style axes and the opacity carrier are projections of the
   *  live tree (the pane-carrier branches), so every audit re-derives them. */
  treeDerived: boolean;
}

/** Resolve the initial capability answer — and whether the tree re-derives
 *  it — from the declaration plus the one probe visit the caller already
 *  paid for. */
const detectCapabilities = (
  opts: SurfaceFaceOpts,
  carrier: LayerCarrierProbe,
): CapabilityResolution => {
  const layer = opts.layer;
  // The label pane is a declared carrier, read like `bounds` rather than
  // probed: the registration edge (`LayerController.surfaceFor`) appends the
  // `role: "label"` spec exactly when the layer's features expose
  // labelable `feature.properties`, and the constructor below materializes
  // that spec's pane in every branch — so the capability and the pane are
  // the same fact. Every branch reports it, early returns included: a
  // MarkerCluster whose children carry properties still has an honest
  // label pane (the probe decides the spec, not the branch shape).
  const label: LayerCapabilities["label"] = surfaceTierOf("label", opts);

  if (opts.color != null) {
    // A solid-color basemap owns one pane of its own, so a CSS write on that
    // pane is the only honest opacity carrier. It carries no geographic
    // extent, so the UI disables focus rather than offering a click that is a
    // silent no-op. `fill: "native"` — the pane's paint *is* the fill — and
    // `zoomRange: "pane"` so the row renders (the executor's `visible` op is
    // the carrier, same as every other surface). Stroke stays "none": there
    // is no vector stroke axis on a solid color.
    return {
      capabilities: {
        fill: CONST.CAP_TIER.NATIVE,
        stroke: CONST.CAP_TIER.NONE,
        size: CONST.CAP_TIER.NONE,
        icon: CONST.CAP_TIER.NONE,
        iconColor: CONST.CAP_TIER.NONE,
        markerColor: CONST.CAP_TIER.NONE,
        opacity: CONST.CAP_TIER.PANE,
        zoomRange: CONST.CAP_TIER.PANE,
        label,
        relocatable: true,
        bounds: false,
        visibility: CONST.CAP_TIER.PANE,
      },
      treeDerived: false,
    };
  }

  // Cluster is a first-class kind: capability dispatch goes through the
  // discriminant (`CLUSTER_CAPABILITIES`), not a duck-typed side path. An
  // undeclared MarkerCluster still resolves to `kind: "cluster"` through
  // `kindOf`, and a declared `kind: "cluster"` reaches this branch without
  // needing the plugin's group to still look like a MarkerCluster.
  if (kindOf(opts) === CONST.LAYER_KIND.CLUSTER) {
    return {
      capabilities: { ...CLUSTER_CAPABILITIES, label },
      treeDerived: false,
    };
  }

  if (layer && usesNativeSetter(layer)) {
    // ImageOverlay's zoomRange is declared in options but not runtime-effective
    // once attached: only GridLayer honors min/maxZoom live. Native setter
    // surfaces (GridLayer / ImageOverlay) own no `setStyle` leaf, so both
    // vector axes are "none".
    const zoomRange: LayerCapabilities["zoomRange"] = surfaceTierOf("zoomRange", opts);
    return {
      capabilities: {
        fill: CONST.CAP_TIER.NONE,
        stroke: CONST.CAP_TIER.NONE,
        size: CONST.CAP_TIER.NONE,
        icon: CONST.CAP_TIER.NONE,
        iconColor: CONST.CAP_TIER.NONE,
        markerColor: CONST.CAP_TIER.NONE,
        opacity: CONST.CAP_TIER.NATIVE,
        zoomRange,
        label,
        relocatable: true,
        bounds: hasBoundsLeaf(layer),
        visibility: CONST.CAP_TIER.NATIVE,
      },
      treeDerived: false,
    };
  }

  // The surface paints into panes we own — declared, sub, or synthesized — so
  // one style write per pane covers every child. `opts.canvas` covers the
  // createCanvas shape, whose canvas element sits inside its own dedicated
  // pane. Since R11 the canvas face bakes layerAlpha into its draws
  // (`#core/layer/paint/canvasAlpha.js`); the capability still reports `"pane"` because
  // that is the honest "we own this face" tier — the bake-vs-CSS mechanism
  // distinction belongs to a separate capabilities shape (`"baked"`/
  // `"redraw"`), not something this detector invents.
  const hasContentPanes =
    Boolean(opts.paneName) ||
    (opts.paneSpecs && opts.paneSpecs.length > 0) || // eslint-disable-line @typescript-eslint/prefer-nullish-coalescing -- left side can be false
    opts.canvas;

  // The pane carrier is real for this surface when the FULL tree audits
  // migratable — every visible leaf belongs to a family the migrator
  // relocates. An empty group is provisional (its leaves arrive later
  // and are re-audited on the next dirty cycle); the first unknown leaf — a
  // plugin with its own getElement, a canvas painter that never joins a
  // pane — flips the answer, because promising "pane" there would advertise
  // an opacity write the carrier never delivers. The probe above answered
  // this and the two vector axes plus size in one visit.
  const paneCarrier =
    Boolean(opts.canvas) || (layer != null && carrier.migratable !== "mixed");

  // Visibility carrier: "native" for any surface backed by a real L.Layer
  // (map membership), "pane" for canvas-only surfaces (heatmap / color face),
  // "none" only when neither exists — a layer with no map to add to and no
  // canvas to hide would have no honest toggle at all.
  const visibility: LayerCapabilities["visibility"] = surfaceTierOf("visibility", opts);

  // Only the pane-carrier branches project the style axes and the opacity
  // tier from the live tree. A canvas face owns its paint through the pane
  // (not through the tree), and the other early branches are declaration-
  // fixed; re-probing them on an audit would overwrite an honest answer with
  // a probe that does not apply.
  const treeDerived = !opts.canvas && layer != null;

  if (hasContentPanes) {
    return {
      capabilities: {
        fill: carrier.fill,
        stroke: carrier.stroke,
        size: carrier.size,
        icon: carrier.icon,
        iconColor: carrier.iconColor,
        markerColor: carrier.markerColor,
        opacity: paneCarrier ? CONST.CAP_TIER.PANE : CONST.CAP_TIER.NONE,
        zoomRange: CONST.CAP_TIER.PANE,
        label,
        relocatable: paneCarrier,
        bounds: Boolean(opts.getBounds) || hasBoundsLeaf(layer),
        visibility,
      },
      treeDerived,
    };
  }

  // A non-grid, non-native layer with no declared pane and no canvas: the
  // constructor would synthesize a fallback (any non-grid `layer` gets one).
  // That pane is addressable on its own.
  if (layer) {
    return {
      capabilities: {
        fill: carrier.fill,
        stroke: carrier.stroke,
        size: carrier.size,
        icon: carrier.icon,
        iconColor: carrier.iconColor,
        markerColor: carrier.markerColor,
        opacity: paneCarrier ? CONST.CAP_TIER.PANE : CONST.CAP_TIER.NONE,
        zoomRange: CONST.CAP_TIER.PANE,
        label,
        relocatable: paneCarrier,
        bounds: hasBoundsLeaf(layer),
        visibility,
      },
      treeDerived: true,
    };
  }

  // No layer at all and no canvas — nothing to write.
  return {
    capabilities: {
      fill: CONST.CAP_TIER.NONE,
      stroke: CONST.CAP_TIER.NONE,
      size: CONST.CAP_TIER.NONE,
      icon: CONST.CAP_TIER.NONE,
      iconColor: CONST.CAP_TIER.NONE,
      markerColor: CONST.CAP_TIER.NONE,
      opacity: CONST.CAP_TIER.NONE,
      zoomRange: CONST.CAP_TIER.NONE,
      label,
      relocatable: false,
      bounds: false,
      visibility,
    },
    treeDerived: false,
  };
};

export {
  CLUSTER_CAPABILITIES,
  detectCapabilities,
  hasMarkerLeaf,
  kindOf,
  isArealStyleLeaf,
  isLineStyleLeaf,
  isMarkerLeaf,
  probeLayerCarrier,
};
// `surfaceTierOf` and `CapabilityResolution` stay module-private: their one
// consumer is `detectCapabilities`, which now lives in this module, so an
// export would be a name no live reader resolves (the dead-export gate).
export type { SurfaceFaceOpts };
