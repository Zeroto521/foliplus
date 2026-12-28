// core/layer/model/layer — layer identity, authoring and carrier contracts,
// plus the kind exclusion set that reads them.
// Transient home; no logic. Final ownership follows the runtime split.
import { type DIM, LAYER_KIND } from "../const.js";
import type { LayerRole } from "../role.js";
import type { LayerFilter, LayerFilterModel } from "./filterAst.js";
import type { LayerCarrier, PaneSpec, StyleApply } from "./type.js";
import type Leaflet from "leaflet";

/** What a registered layer *is* — the target discriminator, not how it paints.
 *
 *  Discrimination source for `tile | vector` is the same capability-family
 *  probe family as `detectCapabilities` (GridLayer/TileLayer vs Path/Marker),
 *  never a new duck type. `cluster` is declared (`kind: "cluster"`); an
 *  undeclared MarkerCluster may still *derive* that kind, but capability
 *  dispatch always goes through this discriminant. `solid` is the color
 *  basemap (surface `content.kind === "color"`); `canvas` is createCanvas;
 *  `custom` is a third-party carrier (`carrier.custom`).
 *
 *  Derived from `LAYER_KIND` (const.ts) so the runtime vocabulary and the type are
 *  one definition — changing a kind name updates both or neither.
 *
 *  Shape first, door later: `registerDimension` / third-party docs stay
 *  closed. */
type LayerKind = (typeof LAYER_KIND)[keyof typeof LAYER_KIND];

/** Layer kinds that own no feature tree — no addressable geometry and no
 *  `feature.properties`. A tile basemap paints through a renderer, a solid
 *  face is one flat fill, and a self-drawn canvas is imagery; none of the
 *  three exposes individual features. One triple so a kind gate elsewhere does
 *  not restate it (HeatmapControl's point scan, LabelManager's label repaint).
 *  It lives next to `LayerKind` (its element type) rather than in const.ts, so
 *  the vocabulary does not import back from its own type home. */
const NO_FEATURE_TREE_KINDS: ReadonlySet<LayerKind> = new Set<LayerKind>([
  LAYER_KIND.TILE,
  LAYER_KIND.SOLID,
  LAYER_KIND.CANVAS,
]);

/** Dimension-key names — the shared word face of `LayerDimension.key`,
 *  `DIM_ORDER`, and the capability slots. Derived from `DIM` (const.ts) so the
 *  runtime vocabulary and the type are one definition — same rule as
 *  `LayerKind`/`LAYER_KIND`. */
type LayerDimKey = (typeof DIM)[keyof typeof DIM];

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
interface FillAuthorScale {
  /** A continuous ``LinearColormap``, or a classified ``StepColormap``. */
  kind: "continuous" | "stepped";
  /** The column the caption names. A paired scale always carries it (a scale
   *  is only shipped when its caption is a property of the layer); the
   *  optional shape keeps a hand-built record safe, and the panel then draws
   *  the strip without naming a field. */
  column?: string;
  vmin?: number;
  vmax?: number;
  /** Stepped scales only: how many classes the author drew. */
  levels?: number;
  /** The classification method the panel can *prove* from the shipped
   *  breaks (see ``_fill_author.provable_equal_interval``): ``"equal"``
   *  when a stepped scale's class edges are equally spaced, ``null`` or
   *  absent otherwise. Never a guess — geopandas.explore does not retain the
   *  ``scheme`` argument it passed to mapclassify, so quantiles/jenks/heads
   *  cannot be inferred from the breaks alone and read as a dash. This is a
   *  *consistency* proof, not a claim about the author's scheme: a uniform
   *  distribution under quantiles, or hand-set equal-width breaks, would also
   *  produce equal gaps, so the record states "provably equal-interval
   *  spacing" rather than naming the scheme argument. A continuous scale
   *  carries ``null`` here; the panel's "Equal Interval" for it is the
   *  honest statement that a LinearColormap is an interval ramp, not a claim
   *  about the author's scheme. */
  method?: "equal" | null;
}

/** What Python computed for one layer's author fill (CONFIG data[].fill_author). */
interface FillAuthor {
  /** True when the layer paints at least two distinct colors. */
  perFeature: boolean;
  /** How many distinct colors the layer paints. Exact up to the 4,096-feature
   *  scan budget; above it a strided sample counts them, so a rare color can be
   *  missed and the record then reads as fewer colors (a one-color reading also
   *  turns `perFeature` off). Before a scale pairs, this is the honest count. */
  distinct: number;
  /** The strip the panel draws: a continuous scale sampled to 64 colors, a
   *  stepped scale's own blocks, or the layer's distinct colors when neither
   *  exists. The own-color mode keeps the values verbatim, so a `missing_kwds`
   *  CSS name such as `lightgrey` can sit among hex stops. */
  stops: string[];
  /** True when the layer paints more distinct colors than the strip samples,
   *  so `distinct` is a cap (the panel shows "64+"). */
  is_capped?: boolean;
  /** Absent when the author declared no scale for this layer, or when the
   *  scale's caption belonged to another layer (the panel then shows the strip
   *  without a field, and a stepped layer keeps its colors but not its levels
   *  or breaks — the deliberate cost of never guessing a column). */
  scale?: FillAuthorScale;
}

/** An author-declared zoom range — the normalized
 *  `foliplus={"zoom_range": {...}}` layer declaration, carried from CONFIG
 *  `data[].zoom_range`.
 *
 *  One shape on both sides of the bridge (Python emits `{min, max}`, every
 *  read site consumes `{min, max}`), so no site converts it and no site can
 *  silently swap endpoints the way a positional tuple invites. */
interface AuthorZoomRange {
  min: number;
  max: number;
}

/** A layer entry in the ordered registry (read-only view). */
interface LayerRecord {
  id: string;
  name: string;
  /** The author's declared name at first registration, captured once at the
   *  registry creation edge. Unlike `name` it is never overwritten by the
   *  rename projection or a provider re-registration: semantic queries use it
   *  to map a consumer's declaration back to this row. */
  authorName: string;
  layer: L.Layer | null;
  /** What this entry is (tile|vector|canvas|solid|cluster|custom). Derived
   *  once by `LayerRegistry.kindFor` at the registration edge — the single
   *  place a kind is derived; the surface forwards this value rather than
   *  re-deriving it. */
  kind: LayerKind;
  /** Typed projection of the paint carrier (layer / canvas / element / custom),
   *  built once by `carrierFor` alongside the flat `layer` / `canvas` / `color`
   *  fields and never rewritten. The flat fields are read-only snapshots of
   *  this projection, not a second source to keep in step. */
  carrier: LayerCarrier;
  /** Layer opacity in [0, 1]. Defaults to 1 (fully opaque). */
  opacity?: number;
  /** See {@link RegisterLayerOpts.onOpacity}. */
  onOpacity?: ((opacity: number) => void) | null;
  /** See {@link RegisterLayerOpts.opacityBake}. */
  opacityBake?: "commit" | "redraw";
  role: LayerRole;
  /** Author's declared initial visibility — carried from CONFIG `data[].is_shown`
   *  (Python's `item.show` on the folium Layer). Absent means the author did
   *  not declare one; the UI reads it through `?? true` (folium's own
   *  default) at the seed sites. This is the single source those seeds write
   *  into the UI's author-default overrides, replacing the old
   *  `snapshotAuthorVisible` inference from `map.hasLayer`. */
  is_shown?: boolean;
  paneName: string | null;
  /** The panes this layer paints into, in draw order. */
  paneSpecs: PaneSpec[];
  iconSvg: string | null;
  type: string | null;
  /** Canvas element registered via createCanvas (e.g. HeatmapControl).
   *  ExportControl renders these as standalone canvases with lifecycle hooks. */
  canvas?: HTMLCanvasElement | null;
  /** The fill a solid-color basemap paints into its own pane. */
  color?: string | null;
  isLabel?: boolean;
  /** Third-party feature count provider. Null means 'don't render count'. */
  featureCountProvider?: (() => number) | null;
  /** INTERNAL delegation hook (see RegisterLayerOpts.styleProvider) — never a
   *  public read API. Hosts read `LayerApi.getStyle(id)`; the snapshot merges
   *  this provider's values for component-owned layers. */
  styleProvider?: (() => Record<string, unknown>) | null;
  /** The component's single delegated-style write. See RegisterLayerOpts.styleApply. */
  styleApply?: StyleApply | null;
  /** Python CONFIG defaults for the delegated style fields. See RegisterLayerOpts. */
  styleDefaultsProvider?: (() => Record<string, unknown>) | null;
  /** See {@link RegisterLayerOpts.filterProvider}. */
  filterProvider?: (() => LayerFilterModel | null) | null;
  filterSetter?: ((filter: LayerFilter | undefined) => void) | null;
  /** The author's declared generic feature filter for this layer (null when
   *  none). Read-only declaration: the committed filter lives in filterStore,
   *  which falls back to this declaration when the user has no intent. */
  declaredFilter?: LayerFilter | null;
  /** Optional geographic-bounds provider (Canvas layers). See RegisterLayerOpts. */
  getBounds?: (() => L.LatLngBounds | null) | null;
  /** Static caller-supplied provenance / freshness for the attributes panel.
   *  These survive a provider re-registration (merged with `??`). */
  source?: string | null;
  updatedAt?: string | number | null;
  meta?: Record<string, string | number> | null;
  /** Dynamic meta provider — pull on demand, never cached. */
  metaProvider?: (() => Record<string, string | number>) | null;
  /** Author's declarative per-feature fill (explore layers only). */
  fillAuthor?: FillAuthor | null;
  /** Author's declared zoom range (CONFIG `data[].zoom_range`). Absent/null
   *  means the author declared nothing: the visibility policy stays
   *  unconstrained and the zoom-range row opens on the map's own range. A
   *  *policy* input (`inZoomRange`), never a carrier write — foliplus does not
   *  write `layer.options.minZoom/maxZoom` (see `ui/apply.ts`). */
  zoomRange?: AuthorZoomRange | null;
  /** Author's declared folder (CONFIG `data[].folder`). Absent/null means a
   *  root layer. Carries the author's display spelling; the grouping key is
   *  `normalizeFolderName(folder)` (role + casefold identity). */
  folder?: string | null;
  /** Epoch ms of the layer's first registration. Set by the registry itself —
   *  never by the provider — so a re-registration keeps the original value. */
  registeredAt?: number;
}

/** Leaflet layer with a custom `isLabel` flag (foliplus adds it).
 *
 *  Write contract for a third-party layer's `options` — the exact write set
 *  is `pane`, `renderer` (a Path only), and `shadowPane` (a Marker only) —
 *  nothing else:
 *    - All three are Leaflet's own, and the ones a correct draw position
 *      actually needs (Leaflet reads `pane` only at attach time and ignores a
 *      group's for its children, so both must be written to survive a
 *      re-attach; `shadowPane` is re-read at every `_initIcon`, so writing it
 *      keeps a later `setIcon` inside the layer's own shadow pane).
 *
 *  The base is the real `Leaflet.Layer`, not the ambient `L.Layer`: the test
 *  program (`test/js/globals.d.ts`) keeps `L.Layer` loose, which would strip
 *  every `Layer` member here and hide the sub-group handoff from `tsc`.
 */
interface LabelAwareLayer extends Leaflet.Layer {
  isLabel?: boolean;
}

export { NO_FEATURE_TREE_KINDS };
export type {
  LayerKind,
  LayerDimKey,
  FillAuthor,
  AuthorZoomRange,
  LayerRecord,
  LabelAwareLayer,
};
