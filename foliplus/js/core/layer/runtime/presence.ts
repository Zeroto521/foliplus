// core/layer/runtime/presence — registration / mutation type contracts.
// Transient type home; runtime presence implementation settles here with the runtime contracts.
import type { LayerFilter, LayerFilterModel } from "../filter.js";
import type { AuthorZoomRange, FillAuthor, LayerKind } from "../model/layer.js";
import type { LayerRole } from "../role.js";
import type { PaneSpec } from "./type.js";

/** Options for registerLayer / createLayerInfo. */
interface RegisterLayerOpts {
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
  /** Author's declared initial visibility — mirrors CONFIG `data[].show`.
   *  Absent means the author did not specify; readers default it to `true`
   *  (folium's own default), so the registry does not have to invent a
   *  value the caller never gave. */
  show?: boolean;
  /** Author's declared zoom range — mirrors CONFIG `data[].zoom_range`, which
   *  Python normalises from the `foliplus={"zoom_range": {...}}` declaration.
   *  Absent means the author did not declare one. */
  zoomRange?: AuthorZoomRange | null;
  /** Author's declared folder (CONFIG `data[].folder`, normalised by Python's
   *  `normalise_folder`: NFC + trim + internal-whitespace fold; the JS side
   *  adds the casefold when grouping). Absent/null means a root layer. This
   *  field carries the author's display spelling — the grouping identity is
   *  `normalizeFolderName(folder)`. */
  folder?: string | null;
  /** Author's declared filter (CONFIG `data[].filter`, normalised by Python's
   *  `normalise_layer_filter` to the shared filter AST). This is the declared
   *  default that becomes the layer's initial committed filter; the controller
   *  keeps the `filter` slot in sync with the write-through. Absent means the
   *  author did not declare one. */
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
  /** R11 bake policy for self-drawn canvases (see `#core/layer/canvasAlpha.js`).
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
   *  must call `LayerAPI.getStyle(id)`, the one public read surface, which
   *  merges this provider into the snapshot. Pulled on demand, never cached
   *  (same contract as featureCountProvider); null for a layer whose paint
   *  the registry owns itself (GeoJson / vector layers). */
  styleProvider?: (() => Record<string, unknown>) | null;
  /** Canonical style setters. Both the component's own panel and the layer
   *  drawer call these — the component owns the only copy of the value. */
  styleSetters?: Record<string, (value: unknown) => void> | null;
  /** Python CONFIG defaults for the delegated style fields. The drawer's Reset
   *  button calls each styleSetter with the matching default — never the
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
   *  exact `LayerInfo` it committed through it, before any post-commit step
   *  (materialize, pane wiring, notification fan-out) can fail, so the
   *  factory's rollback can drop that entry by identity rather than by bare
   *  id. Not part of the public registration contract. */
  onCommitted?: ((entry: LayerInfo) => void) | null;
}

/** The color scale geopandas mounted on the map for an explore layer.
 *
 *  Claimed only through the author's own caption: the caption must name a
 *  numeric property of the layer and the sampled feature colors must confirm
 *  the scale. The caption is the declaration and the colors are the veto, so a
 *  plain ``legend=False`` layer that merely shares a property name with a
 *  foreign scale is not given it. Two columns with equivalent colors (an affine
 *  pair such as area / area_ha) cannot be told apart by any color check: the
 *  first caption in render order keeps the scale, and the second layer ships
 *  its colors without a field. */

/** What a registration actually did to the registry — the content-vs-placement
 *  split consumers (controller events, UI rows, the future folder tree) key
 *  on. Without folders, placement is the registry index and the kinds are
 *  insert / content-replace; a retirement announces through the settled
 *  operation instead, so no remove kind exists yet. */
type LayerMutation =
  | { kind: "insert"; entry: LayerInfo; index: number }
  | { kind: "replace-content"; previous: LayerInfo; entry: LayerInfo; index: number };

export type { RegisterLayerOpts, LayerMutation };
