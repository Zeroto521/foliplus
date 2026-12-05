// core/layer/const — shared by LayerInfoRegistry / PaneManager.
// Pure values, no DOM / CONFIG dependency. Re-exported by LayerControl/const.
import type { LayerKind } from "./model/layer.js";
import { BORDER_WEIGHT } from "#platform/format.js";

/** Layer-stack z bases — the "layer z" family. Values are frozen; the
 *  three-family z policy table (layer / control / export) lives in
 *  css/common/token.css → Z-index. */
const Z_INDEX = { BASE: 600, TILE_BASE: 200, STEP: 10 };

const RECURSION = { PANE_DEPTH: 5, LAYER_DEPTH: 10 };

/** One dimension's provenance in a style snapshot — who owns the effective
 *  value right now. INTENT: a stored user override; AUTHOR: declared default
 *  still in force; DECLARED: Python CONFIG seeded a declared value; NONE: the
 *  gate rejects the layer for this dimension. One vocabulary; the
 *  StyleProvenance type and every consumer derive from it. */
const STYLE_PROVENANCE = {
  INTENT: "intent",
  AUTHOR: "author",
  DECLARED: "declared",
  NONE: "none",
} as const;

/** The `uiIntent` vocabulary — UI-only metadata a visibility write may carry.
 *  `REVEAL` asks the panel to show a row (unfold it, scroll it into view,
 *  briefly highlight) without touching stored visibility; `NONE` is the
 *  explicit "no UI work" value. The words cross the LayerAPI boundary, so they
 *  live in one table and `UIIntent` (query/type.ts) derives from it. */
const UI_INTENT = { REVEAL: "reveal", NONE: "none" } as const;

/** Upper bound on memoised child-pane discovery results. Entries are keyed by
 *  `L.stamp`, which Leaflet never reuses, so layer churn would otherwise
 *  accumulate them until teardown. Eviction is FIFO by first insertion, and
 *  evicting costs one extra `walkTree` walk — far under what the entry
 *  saves on its next hit. */
const CACHE = { PANE_DISCOVERY_ENTRIES: 4096 };

/** The class name a hidden canvas face carries — the visibility carrier for
 *  canvas-only surfaces (`capabilities.visibility === "pane"`). Shared here
 *  so `LayerFactory` (which writes it) and the executor's dispatcher (which
 *  reads it) both point at the same CSS token. */
const HIDDEN = "hidden";

/** Auto-generated per-layer fallback pane (hyphenated, stamp-keyed).
 *  Named component panes share the same hyphen convention — see
 *  LABEL_PANE_PREFIX, CANVAS_PANE_PREFIX, and COLOR_PANE_PREFIX. */
/** The base class every foliplus-owned pane carries. Stamped by
 *  PaneManager (ensurePane) so focus hiding, export walking and the
 *  pane discovery cache all select on one token. */
const LAYER_PANE_CLASS = "foliplus-layer-pane";

/** Auto-generated per-layer fallback pane (hyphenated, stamp-keyed).
 *  Named component panes share the same hyphen convention — see
 *  LABEL_PANE_PREFIX, CANVAS_PANE_PREFIX, and COLOR_PANE_PREFIX. */
const FALLBACK_PANE_PREFIX = "foliplus-pane-";

/** Pane name prefix for a layer's label labels (LayerControl
 *  LabelManager). One pane per labeled layer, so its labels sit at that
 *  layer's place in the stack; LayerController.enforceOrder z-orders each
 *  pane just above its layer. Also read by ExportControl's renderer, which
 *  walks each layer's label pane right after its content so the exported
 *  stack order matches the map's. Owned by core so both sides read one
 *  definition and the pane-prefix family cannot drift. */
const LABEL_PANE_PREFIX = "foliplus-label-";

/** Pane name prefix for `createCanvas` overlays (HeatmapControl).
 *  Hyphenated like `foliplus-label-*` — these are named, component-owned
 *  panes, not the auto-generated fallback family. The canvas mounts here so
 *  z-order, focus hide, and export walk the same pane model as every other
 *  layer. */
const CANVAS_PANE_PREFIX = "foliplus-canvas-";

/** Pane name prefix for a solid-color basemap. Same family as
 *  `CANVAS_PANE_PREFIX`: a named, component-owned pane that owns the layer's
 *  whole face. The pane element itself is the face (it carries the fill), so
 *  the prefix is what tells the ordering pass and the exporter that this pane
 *  is a single flat surface rather than a container for vector children. */
const COLOR_PANE_PREFIX = "foliplus-color-";

/** A pane name must survive its journey into the DOM — Leaflet's `createPane`
 *  sets the name as an element id and a CSS class. Anything outside this
 *  pattern would be a third-party injection surface (a `<script>` in a
 *  class list, an `id` clash on a page that shares the doc, a `../` traversal
 *  in a compound selector). Only `[a-zA-Z0-9_-]` survives all three sinks
 *  (alphanumerics + hyphen + underscore; the last two are legal in both an
 *  HTML id and a CSS class).
 *
 *  Fallback panes (`FALLBACK_PANE_PREFIX` + `L.stamp`) and canvas panes
 *  (`CANVAS_PANE_PREFIX` + `opts.id`) are composed inside this project and
 *  land here too — the ids in `createCanvas`/`createLayers` must already
 *  satisfy this shape, and they do today because a numeric-or-alphanumeric id
 *  is what foliplus callers use. */
const PANE_NAME_PATTERN = /^[a-zA-Z0-9_-]+$/;

/** Geometry type names (used by layer traversal / type detection). */
const GEOM_TYPE = {
  POINT: "point",
  LINE: "line",
  POLYGON: "polygon",
  EMPTY: "empty",
  UNKNOWN: "unknown",
  CUSTOM: "custom",
};

/** Layer role names — the vocabulary behind `LayerInfo.role` ("base" |
 *  "overlay"). Owned by core so z / registry / factory compare against one
 *  definition; consumers import it from the `core/layer` barrel.
 *
 *  Named ROLE because it says what the layer *is*. The UI section IS the role
 *  (no separate section middle-layer), so the panel reads the role directly. */
const ROLE = { OVERLAY: "overlay", BASE: "base" } as const;

/** Layer kind names — the `LayerKind` vocabulary ("tile" | "vector" | "canvas"
 *  | "solid" | "cluster" | "custom"). Owned by core so the factory, registry,
 *  and surface probe stamp and compare against one definition; `LayerKind` in
 *  type.ts derives from it, so the vocabulary cannot drift. */
const LAYER_KIND = {
  TILE: "tile",
  VECTOR: "vector",
  CANVAS: "canvas",
  SOLID: "solid",
  CLUSTER: "cluster",
  CUSTOM: "custom",
} as const;

/** Layer kinds that own no feature tree — no addressable geometry and no
 *  `feature.properties`. A tile basemap paints through a renderer, a solid
 *  face is one flat fill, and a self-drawn canvas is imagery; none of the
 *  three exposes individual features. Defined here so a kind gate elsewhere
 *  reads one triple instead of restating it (HeatmapControl's point scan,
 *  LabelManager's label repaint). */
const NO_FEATURE_TREE_KINDS = new Set<LayerKind>([
  LAYER_KIND.TILE,
  LAYER_KIND.SOLID,
  LAYER_KIND.CANVAS,
]);

/** Dimension-key names — the shared word face of `LayerDimension.key`,
 *  `DIM_ORDER`, and the capability slots ("opacity" | "fill" | "size" |
 *  "border" | "zoomRange" | "label"). Owned by core so the style
 *  registry and the capability contract read one definition; `LayerDimKey`
 *  in type.ts derives from it, so the vocabulary cannot drift. */
const DIM = {
  OPACITY: "opacity",
  FILL: "fill",
  SIZE: "size",
  ICON: "icon",
  ICON_COLOR: "iconColor",
  MARKER_COLOR: "markerColor",
  BORDER: "border",
  ZOOM_RANGE: "zoomRange",
  LABEL: "label",
} as const;

/** Shared bounds for a layer's fixed pixel radius (CircleMarker only). One
 *  home so the number field, the persistence parser and the write path cannot
 *  drift apart. Moved here from LayerControl/const so the dimension registry
 *  can parse the stored value without importing the control layer. */
const SIZE = {
  MIN: 1,
  MAX: 64,
  STEP: 1,
  /** The value an empty entry lands on. Matches the CircleMarker radius an
   *  author gets without specifying one (folium 0.20.0 and Leaflet both
   *  default to 10), so a cleared field returns to where a freshly drawn,
   *  un-declared marker sits. Only reachable through the invalid-input branch
   *  and the no-leaf fallback — never a bound. */
  DEFAULT: 10,
} as const;

/** Capability-tier names — how a surface honestly carries a write
 *  ("native" | "pane" | "none"). The `LayerCapabilities` slots' value face:
 *  `detectCapabilities` stamps these, the style gates and the executor
 *  compare against them. `CapTier` in `runtime/type.ts` derives from it, so
 *  the vocabulary cannot drift. Slot *names* stay plain property identifiers. */
const CAP_TIER = {
  NATIVE: "native",
  PANE: "pane",
  NONE: "none",
} as const;

/** LayerAPI shape capabilities - what the PUBLIC API CONTRACT offers, not what
 *  a layer can do (LayerCapabilities answers "what can this layer write";
 *  this answers "what does this API offer"). Third parties feature-detect
 *  against these bits instead of sniffing the mounted implementation.
 *
 *  v1 advertises only bits the code can mechanically guarantee: the
 *  command/event/dimension whitelists derive in S2, and register.transient
 *  flips to true only in the slice that implements transient registration.
 *  The table is frozen at every level, shared BY REFERENCE between the stub
 *  and LayerController (never a same-value copy), and must not be mutated at
 *  runtime - a per-map variant would be a new field, not a rewrite here. */
const LAYER_API_CAPABILITIES = Object.freeze({
  /** Structural version: +1 only on an incompatible API shape change. It is
   *  NOT the library version (window.foliplus.version) and not a snapshot
   *  counter. */
  version: 1,
  /** Registration capabilities: false = that entry point is not implemented
   *  yet, so a third party must feature-detect. */
  register: Object.freeze({
    transient: false,
    layerType: false,
    rowAction: false,
  }),
  /** Plugin-private state namespace: null = unsupported (until S3). */
  extensions: null,
  /** filter sub-contract (the filterStore host) is available. */
  filter: Object.freeze({ hosts: true }),
} as const);

/** Pane-role names — the `PaneSpec.role` vocabulary
 *  ("base" | "sub" | "shadow" | "label" | "preview"). Owned by core so z
 *  arithmetic, `PaneManager`'s spec gate, and `LayerControl`'s label /
 *  focus rules read one definition; `PaneRole` in type.ts derives from it,
 *  so the vocabulary cannot drift.
 *
 *  `shadow` never appears in a declared `PaneSpec`: it is the role of the
 *  per-layer marker-shadow pane a `LayerSurface` synthesizes (see
 *  `addShadowPane` there). Keeping it in this vocabulary is what lets z
 *  arithmetic and the focus rules price or exclude it without a name-pattern
 *  check. */
const PANE_ROLE = {
  BASE: "base",
  SUB: "sub",
  SHADOW: "shadow",
  LABEL: "label",
  PREVIEW: "preview",
} as const;

/** The roles a caller may put in a declared `PaneSpec`: `PANE_ROLE` minus
 *  `shadow`. The shadow pane is internal — the per-layer marker-shadow pane a
 *  `LayerSurface` synthesizes — so accepting it in a declaration would price
 *  and move shadows the declaring layer does not own. */
const DECLARED_PANE_ROLES: readonly string[] = [
  PANE_ROLE.BASE,
  PANE_ROLE.SUB,
  PANE_ROLE.LABEL,
  PANE_ROLE.PREVIEW,
];

/** Fixed owners for the panes that belong to no surface. Every `ensurePane`
 *  booking must name an owner, so a pane owned by nobody still names somebody
 *  — and the name has to be stable, or the re-book that follows reads it as a
 *  collision. The `@` prefix is outside the id space a layer id can take. */
const PANE_OWNER = {
  /** LayerControl's focus spotlight pane (the inverse mask and the rectangle).
   *  Created once, outlives every focus, and is never a layer's carrier. */
  FOCUS: "@focus",
} as const;

/** Surface-content kind names — the discriminator vocabulary of
 *  `SurfaceContentOpts` and `SurfaceContentHandle`
 *  ("layers" | "canvas" | "color" | "custom"). Owned by core so
 *  `LayerFactory`'s branch split and stamps read one definition. The
 *  discriminated-union type positions stay literal (they are the type-level
 *  discriminators themselves). */
const CONTENT_KIND = {
  LAYERS: "layers",
  CANVAS: "canvas",
  COLOR: "color",
  CUSTOM: "custom",
} as const;

export {
  LABEL_PANE_PREFIX,
  LAYER_API_CAPABILITIES,
  LAYER_PANE_CLASS,
  CACHE,
  CANVAS_PANE_PREFIX,
  CAP_TIER,
  COLOR_PANE_PREFIX,
  CONTENT_KIND,
  DECLARED_PANE_ROLES,
  DIM,
  FALLBACK_PANE_PREFIX,
  GEOM_TYPE,
  HIDDEN,
  LAYER_KIND,
  NO_FEATURE_TREE_KINDS,
  PANE_NAME_PATTERN,
  PANE_OWNER,
  PANE_ROLE,
  BORDER_WEIGHT,
  RECURSION,
  ROLE,
  SIZE,
  STYLE_PROVENANCE,
  UI_INTENT,
  Z_INDEX,
};
