// core/layer/runtime/type — the runtime tier's own type face: capability
// tiers, projections, surface handles, registration opts and the layer
// mutations the runtime modules build. Model-side record shapes
// (pane/carrier/style patch) are imported from model/type.ts and never
// re-exported here; the tier barrel exports them from the model so a consumer
// never reads a model type through the runtime barrel.
import type { CAP_TIER } from "../const.js";
import type {
  AuthorZoomRange,
  FillAuthor,
  FilterStoreAdapter,
  LayerFilter,
  LayerFilterModel,
  LayerKind,
  LayerRecord,
  PaneSpec,
  StyleApply,
} from "../model/type.js";
import type { LayerRole } from "../role.js";

/** Capability-tier names — the value face of every `LayerCapabilities`
 *  and `LayerCarrierProbe` tier slot. Derived from `CAP_TIER` (const.ts) so
 *  the runtime vocabulary and the type are one definition — changing a tier
 *  name updates both or neither, same rule as `PaneRole`. */
type CapTier = (typeof CAP_TIER)[keyof typeof CAP_TIER];

/** The tier face of a slot that writes natively or not at all
 *  (`"native" | "none"`): fill / stroke / size / icon / iconColor /
 *  markerColor. Narrowed from `CapTier` rather than restated, so these slots
 *  keep their honest value set while staying one definition.
 *
 *  A fourth `CAP_TIER` value is deliberately admitted by this alias: `Exclude`
 *  removes only PANE, so the alias widens with the vocabulary instead of
 *  freezing a second hand-written list. Adding a tier is therefore a reviewed
 *  vocabulary change at `const.ts` plus the consumer slots that accept it — not
 *  a silent widening here. If a tier must stay out of these slots, narrow it
 *  explicitly in this alias in the same change. */
type NativeOrNoneTier = Exclude<CapTier, typeof CAP_TIER.PANE>;

/** The tier face of the label slot — a pane or nothing (`"pane" | "none"`).
 *  Narrowed from `CapTier`; see `NativeOrNoneTier` for why a new tier is
 *  intentionally admitted until an explicit exclusion is needed. */
type PaneOrNoneTier = Exclude<CapTier, typeof CAP_TIER.NATIVE>;

/** What a layer's surface can actually be asked to do, resolved by
 *  `LayerSurface` (which alone knows the panes it owns and the shape of its
 *  content). The object's identity is stable; its tree-backed slots are
 *  re-derived on every audit, because a capability is a projection of the
 *  current tree — not a fact frozen at registration.
 *
 *  Read-only on `LayerRecord` as a projection, never persisted: a caller-supplied
 *  `capabilities` in `RegisterLayerOptions` would let a third party claim support
 *  it does not have, and the honest-degradation contract (never silently
 *  degrade) depends on the answer being the surface's, not the caller's. */
interface LayerCapabilities {
  /** Whether the layer's tree has a write carrier for fill: areal geometry
   *  (`L.Polygon` / `L.Circle` / `L.CircleMarker` — Circle extends
   *  CircleMarker in Leaflet 1.x; `hasFillLeaf` accepts Polygon and
   *  `instanceof L.Circle`) with a `setStyle` leaf.
   *    - "native" — an areal carrier exists; `setStyle({fillColor,
   *      fillOpacity})` writes through the tree. A solid-color basemap
   *      also declares "native": the pane's paint *is* the fill.
   *    - "none"   — no areal carrier. Line-only layers (Polyline, Circle
   *      without a fill), Marker, canvas, MarkerCluster, and native setter
   *      surfaces (ImageOverlay / GridLayer) all fall out.
   *
   *  Probe-derived and re-read on each audit — same contract as `stroke`. */
  fill: NativeOrNoneTier;
  /** Whether the layer's tree has a write carrier for stroke (border):
   *    - "native" — a `setStyle` leaf exists in the tree (a Path-family
   *      member: Polygon, Polyline, Circle, CircleMarker, Rectangle). The
   *      write walks `eachLayer` and calls `setStyle` per leaf.
   *    - "none"   — no `setStyle` leaf. Marker (Icon, divIcon) and every
   *      non-vector surface (canvas, color basemap, MarkerCluster, native
   *      ImageOverlay / GridLayer) have no vector stroke axis.
   *
   *  Probe-derived and re-read on each audit (`refreshCapabilities`).
   *  Deliberately NOT part of the face identity: a tree change updates the
   *  projection instead of rebuilding the surface, so a degraded capability
   *  can recover on a later audit. */
  stroke: NativeOrNoneTier;
  /** Whether the layer's tree has a write carrier for size — a fixed pixel
   *  radius:
   *    - "native" — a `getRadius` leaf with a numeric `_radius` exists
   *      (`L.CircleMarker`). The write walks `eachLayer` and calls `setRadius`
   *      per leaf.
   *    - "none"   — no pixel-radius leaf. `L.Circle` is excluded on purpose:
   *      its radius is in metres (`_mRadius`), so one shared px row could not
   *      write both without inventing a unit for one of them. Polyline,
   *      Marker, canvas, MarkerCluster, the color basemap and the native
   *      setter surfaces (ImageOverlay / GridLayer) also fall out.
   *
   *  Probe-derived and re-read on each audit — same contract as `stroke` /
   *  `fill`. */
  size: NativeOrNoneTier;
  /** Whether the layer's tree has a write carrier for marker icons:
   *    - "native" — any leaf owns a runtime `setIcon` (a Marker with its
   *      default icon). The write walks `eachLayer` and calls `setIcon` per
   *      leaf.
   *    - "none"   — no `setIcon` leaf. Vector paths, canvas, MarkerCluster
   *      (cluster bubbles live in the shared markerPane and never enter
   *      eachLayer), native setter surfaces (ImageOverlay / GridLayer) and
   *      the color basemap all fall out.
   *
   *  Probe-derived and re-read on each audit (`refreshCapabilities`) — same
   *  contract as `stroke` / `fill`. */
  icon: NativeOrNoneTier;
  /** Whether the layer's tree has a marker-color carrier (awesome-markers):
   *    - "native" — any leaf owns a runtime `setIcon` whose authored icon
   *      can paint a glyph (a div-based authored icon). The write walks
   *      `eachLayer` and re-derives the icon with the user's color.
   *    - "none"   — no awesome-markers carrier. A plain divIcon / iconUrl,
   *      vector paths, canvas, MarkerCluster and the color basemap fall out.
   *
   *  Probe-derived and re-read on each audit — same contract as `icon`. */
  iconColor: NativeOrNoneTier;
  /** Whether the layer's tree has a chassis-color carrier (awesome-markers
   *  sprite preset):
   *    - "native" — any leaf owns a runtime `setIcon` whose authored icon
   *      declares a `markerColor` option (an AwesomeMarkers). The write
   *      re-derives the icon's chassis class with the user's preset.
   *    - "none"   — no awesome-markers chassis. A bare divIcon / L.Icon.Default
   *      img / iconUrl marker, vector paths, canvas and MarkerCluster fall out.
   *
   *  Probe-derived and re-read on each audit — same contract as `icon`. */
  markerColor: NativeOrNoneTier;
  /** How the layer's opacity is written:
   *    - "native" — the layer owns its own setter (`ImageOverlay.setOpacity`,
   *      `TileLayer.options.opacity`). Immediate and correct; the UI reads/writes
   *      the layer's option, not a pane.
   *    - "pane"   — we own a pane (or canvas face) for this layer. Vector
   *      children take one CSS write on the pane; self-drawn canvases bake
   *      layerAlpha into their draws (R11, `#core/layer/paint/canvasAlpha.js`) so a large
   *      canvas does not force a GPU composite buffer. The tier still reports
   *      `"pane"` — a `"baked"`/`"redraw"` mechanism tier belongs to a separate
   *      capabilities concern.
   *    - "none"   — no honest carrier exists. MarkerCluster's cluster icons stay
   *      in the shared `markerPane` where `eachLayer` cannot reach them, so a
   *      pane write would fade the individual markers but not the cluster —
   *      half the layer. The UI then hides the opacity control rather than
   *      offering a knob that lies. */
  opacity: CapTier;
  /** Whether zoom-range visibility is honored:
   *    - "native" — the layer's own `options.minZoom`/`maxZoom` (GridLayer).
   *    - "pane"   — we hide the pane (or skip drawing it).
   *    - "none"   — no honest carrier. A future surface type will supply this
   *      basemap once it is promoted to a real surface; today that layer is not
   *      in the registry at all, so no placeholder is emitted. */
  zoomRange: CapTier;
  /** How the layer's visibility is written:
   *    - "native" — the layer is a real `L.Layer`; map membership
   *      (`map.addLayer` / `removeLayer`) is the carrier. MarkerCluster is an
   *      `L.Layer` too, so it routes here — the `kind: "cluster"` branch in
   *      `CLUSTER_CAPABILITIES` only takes over opacity / zoomRange
   *      / bounds, not visibility.
   *    - "pane"   — the surface paints into a canvas element we own (createCanvas
   *      for heatmap/measure, createColor for the solid-color basemap's face);
   *      the `HIDDEN` class on that element is the carrier. One CSS write, no
   *      callback.
   *    - "none"   — no honest carrier exists; the UI hides the checkbox rather
   *      than offering one that lies. Today no materialized surface reaches
   *      here; declared so a future shape that cannot carry visibility can say
   *      so without another union change. */
  visibility: CapTier;
  /** Whether the layer can host a label (label) pane:
   *    - "pane" — the registration edge declared a `role: "label"`
   *      PaneSpec (its features expose labelable `feature.properties`) and
   *      LayerSurface materializes that pane with the rest of the face, so
   *      the style panel's Label group is honest to render.
   *    - "none" — no labelable content (base tiles, canvas / color surfaces,
   *      shapes without properties): no pane, no row.
   *
   *  Declared, not probed in `detectCapabilities`: the probe lives at the
   *  declaration edge (`LayerController.surfaceFor`), so the capability and
   *  the pane itself are one fact and can never disagree — and a
   *  re-registration whose tree gained or lost labelable content re-probes
   *  there, changing the declared specs, which rebuilds the surface through
   *  `matches` — the declaration changed, not merely a capability. */
  label: PaneOrNoneTier;
  /** Whether the surface can be z-reordered by our own mechanism. Today every
   *  materialized surface can; the field is declared so a later carrier that
   *  cannot (a plugin that owns its own z) can say so without another shape
   *  change. */
  isRelocatable: boolean;
  /** Whether the surface exposes a geographic-bounds provider the UI can use
   *  to focus it. A static declaration, not a probe: `getBounds()` on a
   *  live layer may still throw or answer empty until the layer is attached,
   *  and a probe that runs before addLayer would have to swallow that. The
   *  UI reads this to disable focus for layers that never had a provider
   *  (MarkerCluster, third-party groups, canvas surfaces without a getBounds
   *  provider) instead of letting the user click and hit a
   *  silent no-op. `false` does not mean "the provider lies": it means
   *  "no honest carrier to ask". */
  hasBounds: boolean;
}

/** The full-tree migratable audit outcomes. The table is the only source of
 *  the strings: the union indexes it and every construction / compare uses its
 *  members. */
const MIGRATABLE_STATE = {
  OK: "ok",
  MIXED: "mixed",
  EMPTY: "empty",
} as const;

type MigratableState = (typeof MIGRATABLE_STATE)[keyof typeof MIGRATABLE_STATE];

/** Every carrier question one visit to the tree answers, so a caller that wants
 *  them all pays one walk instead of one per question.
 *
 *  `LayerSurface.matches` used to ask for `stroke`, `fill`, `size` and the
 *  migratable audit as four separate walks, and `enforceOrder` calls `matches`
 *  once per registered layer — a single row move re-traversed every leaf on the
 *  map four times. The recognizers are independent, so collecting their answers
 *  in one visit is the same answer the four walks gave, at the cost of the most
 *  expensive one alone. Each answer is computed exactly as its one-question
 *  probe computes it: same recognizer, same guarded read, same throw behavior.
 *  The three booleans stop consulting their recognizer once answered; the audit
 *  needs the full visit either way, which is the floor the four walks shared. */
interface LayerCarrierProbe {
  /** Any leaf owns a runtime `setStyle` — the stroke carrier. */
  stroke: NativeOrNoneTier;
  /** Any leaf is an areal fill carrier — see `isArealStyleLeaf`. */
  fill: NativeOrNoneTier;
  /** Any leaf owns a pixel radius — the size carrier. */
  size: NativeOrNoneTier;
  /** Any leaf owns a runtime `setIcon` — the marker icon carrier. */
  icon: NativeOrNoneTier;
  /** Any leaf is an awesome-markers carrier (setIcon + div-based authored icon). */
  iconColor: NativeOrNoneTier;
  /** Any leaf is a chassis-color carrier: a runtime setIcon whose authored
   *  icon is a div-based AwesomeMarkers (declares a markerColor option). A
   *  bare divIcon / L.Icon.Default img answers "none" — the chassis is the
   *  sprite background, not a paintable glyph face. */
  markerColor: NativeOrNoneTier;
  /** The full-tree migratable audit: "mixed" is the degrade signal. */
  migratable: MigratableState;
}

/** Options for registerLayer / createLayerInfo. */
interface RegisterLayerOptions {
  id: string;
  name?: string | null;
  layer?: L.Layer | null;
  /** Declared layer kind. When absent, `deriveLayerKind` probes the same
   *  capability-family as `detectCapabilities` (GridLayer/TileLayer vs
   *  Path/Marker; MarkerCluster may derive `"cluster"`). Declare `"cluster"`
   *  / `"custom"` rather than relying on derivation. */
  kind?: LayerKind;
  /** Third-party carrier payload for `kind: "custom"`. Shape only — the
   *  public registerDimension door stays closed. */
  custom?: unknown;
  /** Declared layer role. Absent registers an overlay. */
  role?: LayerRole;
  /** Author's declarative per-feature fill, computed once by Python at render
   *  time from the GeoJson features' `__folium_color` property (geopandas
   *  explore output). Absent for every other layer. */
  fillAuthor?: FillAuthor | null;
  /** Author's declared initial visibility — mirrors CONFIG `data[].isShown`.
   *  Absent means the author did not specify; readers default it to `true`
   *  (folium's own default), so the registry does not have to invent a
   *  value the caller never gave. */
  isShown?: boolean;
  /** Author's declared zoom range — mirrors CONFIG `data[].zoomRange`, which
   *  Python normalizes from the `foliplus={"zoom_range": {...}}` declaration.
   *  Absent means the author did not declare one. */
  zoomRange?: AuthorZoomRange | null;
  /** Author's declared folder (CONFIG `data[].folder`, normalized by Python's
   *  `normalize_folder`: NFC + trim + internal-whitespace fold; the JS side
   *  adds the casefold when grouping). Absent/null means a root layer. This
   *  field carries the author's display spelling — the grouping identity is
   *  `normalizeFolderName(folder)`. */
  folder?: string | null;
  /** Author's declared filter (CONFIG `data[].filter`, normalized by Python's
   *  `normalize_layer_filter` to the shared filter AST). It is carried on the
   *  registry row as the read-only `declaredFilter` and seeds the filter
   *  store's declaration channel; the committed value lives in filterStore.
   *  Absent means the author did not declare one. */
  filter?: LayerFilter | null;
  /** New base layer insertion: "top" (default, tile basemaps) or "bottom"
   *  (solid-color basemap — lowest z, tiles cover it). */
  baseInsert?: "top" | "bottom";
  paneName?: string | null;
  /**
   * The panes this layer paints into, in draw order. Absent means the layer
   * has a single flat pane (its `paneName`), or none at all for a GridLayer.
   *
   * The draw position is the spec's `order`, written down once by the factory
   * rather than re-derived from the index at every z write (the removed
   * `bumpPanes` + `CHILD_PANE_STEP` pair).
   *
   * Was `labelPane?: string | null` — that name was MeasureControl-specific
   * and couldn't express a second, third, or fourth pane. Measuring a circle
   * now puts nodes in a pane between paths and labels.
   */
  paneSpecs?: PaneSpec[];
  iconSvg?: string | null;
  /** Layer opacity in [0, 1]. Defaults to 1 (fully opaque). */
  opacity?: number;
  /** Called after LayerControl commits a layer-opacity write to this layer.
   *  Self-drawn canvases that bake alpha (R11 — heatmap / color face) use it
   *  to re-render under the new layerAlpha. Optional: CSS-opacity carriers
   *  (vector panes, tile layers) need no redraw hook. */
  onOpacity?: ((opacity: number) => void) | null;
  /** R11 bake policy for self-drawn canvases (see `#core/layer/paint/canvasAlpha.js`).
   *  The slider path must not regress: a full redraw of a ≥5k layer on every
   *  commit is jank, while a CSS style write is O(1).
   *    - "commit"  — bake layerAlpha and redraw on the slider commit itself.
   *      Use when the redraw is cheap (color face: one fillRect; label
   *      labels: a few hundred glyphs).
   *    - "redraw"  — slider commit keeps CSS `opacity` (cheap live feedback);
   *      the *next* pan/zoom redraw bakes layerAlpha into the draws and drops
   *      the CSS so the two never compound. Default; heatmap uses this.
   *  Drawers must always read layerAlpha via the shared helper so both paths
   *  of the dual path render the same pixels. */
  opacityBake?: "commit" | "redraw";
  canvas?: HTMLCanvasElement | null;
  /** The fill a solid-color basemap paints into its own pane. The pane element
   *  is the face, so the value — not an element — is what travels here. */
  color?: string | null;
  /** Third-party feature count provider (Canvas layers require this; FeatureGroup
   *  layers use the built-in fallback via walkLeaf). Null means 'don't render'. */
  featureCountProvider?: (() => number) | null;
  /** INTERNAL delegation hook — the style drawer's read of a component-owned
   *  layer's paint (HeatmapControl / MeasureControl). NOT a read API: hosts
   *  must call `LayerApi.getStyle(id)`, the one public read surface, which
   *  merges this provider into the snapshot. Pulled on demand, never cached
   *  (same contract as featureCountProvider); null for a layer whose paint
   *  the registry owns itself (GeoJson / vector layers). */
  styleProvider?: (() => Record<string, unknown>) | null;
  /** The one delegated-style write hook (see {@link StyleApply}). Replaces the
   *  old per-key setter map: the drawer calls the style contract and
   *  this hook lands the validated patch on the component. */
  styleApply?: StyleApply | null;
  /** Python CONFIG defaults for the delegated style fields. The drawer's Reset
   *  button hands the defaults to styleApply in one patch — never the
   *  localStorage-persisted value. Absent means the layer offers no Reset. */
  styleDefaultsProvider?: (() => Record<string, unknown>) | null;
  /** Filter capability — see {@link LayerFilterModel}. Declared only by the
   *  component that owns the row's data (HeatmapControl today); the filter
   *  panel reads through the provider and writes through the setter, so the
   *  owner's internal state is never touched from outside. Null (the
   *  default) means the row is not filterable. */
  filterProvider?: (() => LayerFilterModel | null) | null;
  filterSetter?: ((filter: LayerFilter | undefined) => void) | null;
  /** Optional geographic-bounds provider. Canvas layers have no Leaflet layer
   *  to derive bounds from, so they supply this for layer focus to work. */
  getBounds?: (() => L.LatLngBounds | null) | null;
  /** Data provenance shown in the layer attributes panel (a URL or filename). */
  source?: string | null;
  /** Last-update timestamp; epoch ms or any value `new Date()` can parse. */
  updatedAt?: string | number | null;
  /** Third-party label/value pairs appended to the attributes panel. */
  meta?: Record<string, string | number> | null;
  /** Dynamic meta provider — pulled on demand by the attributes panel (same
   *  pull-on-demand contract as featureCountProvider). Same-key entries in
   *  the returned object override the static `meta` (dynamic wins, static is
   *  fallback). */
  metaProvider?: (() => Record<string, string | number>) | null;
  /** @internal One-shot commit sink installed by LayerFactory on its own
   *  registration options. The registration's registry write point reports the
   *  exact `LayerRecord` it committed through it, before any post-commit step
   *  (materialize, pane wiring, notification fan-out) can fail, so the
   *  factory's rollback can drop that entry by identity rather than by bare
   *  id. Not part of the public registration contract. */
  onCommitted?: ((entry: LayerRecord) => void) | null;
}

/** One layer's projection: intent (persisted) and the derived policy state
 *  together, so a diff sees both in one comparison.
 *
 *  `intent.isVisible` is what the checkbox shows — the user's choice when they
 *  made one, otherwise the author's declared default.
 *  `effectiveShown` is the composite `intent && policy` and is what the
 *  executor writes to map membership. Only `intent` may authorize display;
 *  `policy` (focus, zoom range) may only suppress it. That is the invariant
 *  that keeps a derived dimension from ever adding a layer back onto the
 *  map — the class of bug the quickstart regression records, and the structural root of the
 *  one-way gate that used to live in state.ts.
 */
interface Projection {
  id: string;
  intent: { isVisible: boolean };
  effectiveShown: boolean;
  opacity: number | undefined;
}

/** Anything we may be asked to pin into a pane: a leaf, or a container that
 *  enumerates its children. Shared by PaneManager's tree pin and
 *  LayerSurface's `pinLateContent` delegate — the two walks must agree on what
 *  a "container" is (`eachLayer`, not `isGroupLike`), so one definition per
 *  vocabulary. */
interface PinnableNode extends L.Layer {
  eachLayer?: (fn: (layer: L.Layer) => void) => void;
}

/** One entry in `CreateLayersOptions.panes`. The caller names the pane and its
 *  label semantics; the role and draw order come from the entry's position in
 *  the list — the first is the base, everything after it is a `sub`. */
interface CreateLayersPane {
  name: string;
  /** Marks the leaves routed here as labels. See `PaneSpec.isLabel`. */
  isLabel?: boolean;
}

/** Options for `LayerApi.createLayers`. */
interface CreateLayersOptions {
  id: string;
  name?: string;
  /**
   * The panes this layer's content may live in, in draw order.
   *
   * The first entry's `name` is the layer's base pane and doubles as
   * `RegisterLayerOptions.paneName`. Each entry's draw offset is its position in
   * this list, written down once as `PaneSpec.order` and read back at every z
   * write — never re-derived from an array index.
   *
   * Was `{ graphPane?: string; labelPane?: string }` — the pair hard-coded
   * a two-pane shape (paths under labels) that couldn't express a node pane
   * between them, and it made core aware of measure-specific roles. An
   * ordered entry list lets the caller name any N panes in any order.
   *
   * When empty or absent, the layer is a single flat layer with no sub-panes.
   */
  panes?: CreateLayersPane[];
  iconSvg?: string;
  /** Optional callback returning the number of features in this layer.
   *  When set, LayerControl's count column uses this instead of the default
   *  countFeatureGeometry (which walks all leaf geometries). */
  featureCountProvider?: (() => number) | null;
  /** See RegisterLayerOptions. */
  styleProvider?: (() => Record<string, unknown>) | null;
  /** See RegisterLayerOptions. */
  styleApply?: StyleApply | null;
  /** See RegisterLayerOptions. */
  styleDefaultsProvider?: (() => Record<string, unknown>) | null;
  /** See RegisterLayerOptions. */
  filterProvider?: (() => LayerFilterModel | null) | null;
  filterSetter?: ((filter: LayerFilter | undefined) => void) | null;
  /** See RegisterLayerOptions. */
  metaProvider?: (() => Record<string, string | number>) | null;
  /** See {@link RegisterLayerOptions.folder}. */
  folder?: string | null;
}

/** Options for `LayerApi.createCanvas`. */
interface CreateCanvasOptions {
  id: string;
  name?: string;
  className?: string;
  iconSvg?: string;
  /** Optional callback returning the number of features in this layer.
   *  When set, LayerControl's count column uses this instead of returning
   *  null (the default for Canvas layers). */
  featureCountProvider?: (() => number) | null;
  /** See RegisterLayerOptions. */
  styleProvider?: (() => Record<string, unknown>) | null;
  /** See RegisterLayerOptions. */
  styleApply?: StyleApply | null;
  /** See RegisterLayerOptions. */
  styleDefaultsProvider?: (() => Record<string, unknown>) | null;
  /** See RegisterLayerOptions. */
  filterProvider?: (() => LayerFilterModel | null) | null;
  filterSetter?: ((filter: LayerFilter | undefined) => void) | null;
  /** Optional callback returning the canvas layer's geographic bounds, so
   *  LayerControl can focus it (Canvas layers have no Leaflet layer). */
  getBounds?: (() => L.LatLngBounds | null) | null;
  /** Data provenance shown in the layer attributes panel (a URL or filename). */
  source?: string | null;
  /** Last-update timestamp; epoch ms or any value `new Date()` can parse. */
  updatedAt?: string | number | null;
  /** Third-party label/value pairs appended to the attributes panel
   *  (e.g. HeatmapControl's source layer + aggregation field). */
  meta?: Record<string, string | number> | null;
  /** See {@link RegisterLayerOptions.onOpacity}. Called after a layer-opacity
   *  commit so a `"commit"`-branch drawer can re-render immediately. Heatmap
   *  omits this (it takes the default `"redraw"` branch and repaints on the
   *  next pan/zoom instead). */
  onOpacity?: ((opacity: number) => void) | null;
  /** See {@link RegisterLayerOptions.opacityBake}. Heatmap uses the default
   *  `"redraw"` (CSS live, bake on pan/zoom) so a ≥5k slider commit does
   *  not force a full hexagon redraw. */
  opacityBake?: "commit" | "redraw";
  /** See {@link RegisterLayerOptions.folder}. */
  folder?: string | null;
}

/** The registration half every factory handle shares: joining the registry,
 *  leaving it, reading whether this handle currently owns its id, lifting its
 *  pane, and releasing what the handle itself owns.
 *
 *  `isRegistered` is a property getter, not a method: it reads the handle's
 *  current state and takes no argument, so a plain field read is the honest
 *  call shape (same reason `LayerSurfaceContract` keeps state on fields).
 *  `dispose()` is the resource-release verb from the lifecycle table — it
 *  unregisters and then frees the pane/element the handle owns; calling it
 *  twice is a no-op because both halves are idempotent. */
interface SurfaceHandle {
  register: () => void;
  unregister: () => void;
  /** Whether this handle currently owns its id in the registry. */
  readonly isRegistered: boolean;
  bringToFront: () => void;
  dispose: () => void;
}

/** Return type of `LayerApi.createCanvas`. */
interface CanvasHandle extends SurfaceHandle {
  /** The canvas that receives draws. Built at `createCanvas` time but mounted
   *  into its own pane only when `register()` runs, so until then the canvas
   *  has no parent. `context`, `resize` and `setVisible` are all safe before that
   *  — they act on the canvas, which is never null. `resize` re-runs on mount
   *  and resets the backing store when the container size has changed, so a
   *  draw made before register is not a reliable carrier: the owner re-draws
   *  from its own state at register, which is why HeatmapControl re-renders on
   *  attach. Unlike the color surface, nothing here repaints the owner's pixels. */
  canvas: HTMLCanvasElement;
  context: CanvasRenderingContext2D | null;
  resize: () => void;
  getSize: () => { width: number; height: number };
  updatePosition: () => void;
  setVisible: (v: boolean) => void;
}

/** Options for creating a solid-color basemap surface. */
interface CreateColorOptions {
  id: string;
  name?: string;
  color: string;
  /** See {@link RegisterLayerOptions.onOpacity}. The color face bakes alpha into
   *  its single fillRect; the factory usually supplies this itself. */
  onOpacity?: ((opacity: number) => void) | null;
  /** See {@link RegisterLayerOptions.opacityBake}. Color defaults to `"commit"`. */
  opacityBake?: "commit" | "redraw";
}

/** Return type of the color-surface factory — the solid-color basemap's
 *  rendering face, owned by a dedicated pane so it participates in the
 *  layer z ladder like any other base-role member. */
interface ColorHandle extends SurfaceHandle {
  /** The canvas element that carries the fill (inside the color pane). Built
   *  at `createColor` time and mounted into its pane when `register()` runs;
   *  `canvas` is never null, and `setColor` is safe before either — it repaints
   *  into the canvas and the face is re-painted on mount, so an early
   *  `setColor` survives until the pane appears. */
  canvas: HTMLCanvasElement;
  setColor: (color: string) => void;
  setVisible: (v: boolean) => void;
}

/** Return type of `LayerApi.createLayers`. */
interface LayersHandle extends SurfaceHandle {
  mainLayer: L.LayerGroup;
  /**
   * Add a layer into this layer's tree, pinned to the given sub-pane.
   *
   * `paneName` must be one of the pane names passed via `createLayers`'s
   * `opts.panes` (component-defined — `MeasureControl/const.ts:PANES`
   * supplies the values, so callers never write pane-name string literals).
   * Passing a name not in that list routes to the base layerGroup and
   * silently ignores the pin; that is the same behavior as an empty
   * `opts.panes` — the layer goes in as-is.
   *
   * Was `(layer, isLabel?: boolean) => L.Layer`, which was a single boolean
   * dispatch between graph and label. `isNode` had to be added to that
   * dispatch for MeasureControl to keep nodes above paths — each new role
   * meant another boolean. `paneName` accepts a component-owned string and
   * scales to any number of roles without another parameter.
   */
  addLayer: (layer: L.Layer, paneName?: string) => L.Layer;
  removeLayer: (...items: (L.Layer | null | undefined)[]) => void;
  clearLayers: () => void;
}

/** Options a surface is resolved from — the register-time declaration only. */
interface SurfaceFaceOptions {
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
  hasCanvas?: boolean;
  /** The fill of a solid-color basemap. Its presence decides the surface's
   *  shape, not its value — see `SurfaceDeclaration.color`. */
  color?: string | null;
  /** Bounds provider the caller declared (canvas surfaces). Drives the
   *  `capabilities.hasBounds` answer — a canvas without a provider has no
   *  honest carrier for focus, so the UI disables the action rather than
   *  letting a click land as a silent no-op. */
  getBounds?: (() => L.LatLngBounds | null) | null;
}

/** The LayerDoc filter adapter: the persistence seam the per-map runtime binds
 *  while a real LayerControl is mounted, plus the release of the intent-domain
 *  ownership it holds. Standalone controls keep the in-memory seam and never
 *  reach storage. */
interface LayerDocFilterAdapter extends FilterStoreAdapter {
  /** Release this adapter's intent-domain ownership. */
  dispose(): void;
}

/** What a registration actually did to the registry — the content-vs-placement
 *  split consumers (controller events, UI rows, the future folder tree) key
 *  on. Without folders, placement is the registry index and the kinds are
 *  insert / content-replace; a retirement announces through the settled
 *  operation instead, so no remove kind exists yet. */
/** The two registration outcomes. The table is the only source of the
 *  strings: the union indexes it and every construction / compare below uses
 *  its members. */
const LAYER_MUTATION_KIND = {
  INSERT: "insert",
  REPLACE_CONTENT: "replace-content",
} as const;

type LayerMutation =
  | { kind: typeof LAYER_MUTATION_KIND.INSERT; entry: LayerRecord; index: number }
  | {
      kind: typeof LAYER_MUTATION_KIND.REPLACE_CONTENT;
      previous: LayerRecord;
      entry: LayerRecord;
      index: number;
    };

export { LAYER_MUTATION_KIND, MIGRATABLE_STATE };
export type {
  CapTier,
  LayerCapabilities,
  LayerCarrierProbe,
  RegisterLayerOptions,
  Projection,
  PinnableNode,
  CreateLayersOptions,
  CreateLayersPane,
  CreateCanvasOptions,
  SurfaceHandle,
  CanvasHandle,
  CreateColorOptions,
  ColorHandle,
  LayersHandle,
  SurfaceFaceOptions,
  LayerDocFilterAdapter,
  LayerMutation,
};
