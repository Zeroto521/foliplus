// core/layer/runtime/type — transient stage-2 type landing spot.
// These contracts finally belong to runtime/{capability,presence,carrier,panes,surface} (stage 5/6);
// do not anchor new logic here — add it to the owning runtime module.
import type { PANE_ROLE } from "../const.js";
import type { LayerFilter, LayerFilterModel } from "../filter.js";
import type { LayerRole } from "../role.js";

/** One layer's projection: intent (persisted) and the derived policy state
 *  together, so a diff sees both in one comparison.
 *
 *  `intent.visible` is what the checkbox shows — the user's choice when they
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
  intent: { visible: boolean };
  effectiveShown: boolean;
  opacity: number | undefined;
}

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
 *  Derived from `KIND` (const.ts) so the runtime vocabulary and the type are
 *  one definition — changing a kind name updates both or neither.
 *
 *  Shape first, door later: `registerDimension` / third-party docs stay
 *  closed. */

/** Anything we may be asked to pin into a pane: a leaf, or a container that
 *  enumerates its children. Shared by PaneManager's tree pin and
 *  LayerSurface's `pinLateContent` delegate — the two walks must agree on what
 *  a "container" is (`eachLayer`, not `isGroupLike`), so one definition per
 *  vocabulary. */
interface PinnableNode extends L.Layer {
  eachLayer?: (fn: (layer: L.Layer) => void) => void;
}

/** What a surface's pane is for. `label` and `preview` have no producer
 *  yet — they arrive with the components that declare them (label pane,
 *  measure preview) — but they are spelled here so the union is the contract
 *  rather than a local invention.
 *
 *  Derived from `PANE_ROLE` (const.ts) so the runtime vocabulary and the type
 *  are one definition — changing a role name updates both or neither. */

/** What a surface's pane is for. `label` and `preview` have no producer
 *  yet — they arrive with the components that declare them (label pane,
 *  measure preview) — but they are spelled here so the union is the contract
 *  rather than a local invention.
 *
 *  Derived from `PANE_ROLE` (const.ts) so the runtime vocabulary and the type
 *  are one definition — changing a role name updates both or neither. */
type PaneRole = (typeof PANE_ROLE)[keyof typeof PANE_ROLE];

/** One pane a surface declares: what it is for, where it sits in the layer's
 *  own draw stack, and the pane it paints into.
 *
 *  `role` and `order` are a **frozen contract whose readers have not landed
 *  yet — read this before deleting either as unused**:
 *    - `order` is the draw offset z arithmetic reads. It replaced the flat
 *      `subPanes: string[]` whose position was re-derived at every z write
 *      (the removed `bumpPanes` + `CHILD_PANE_STEP` pair).
 *    - `role` is what the planned z convergence (`z = f(layerIndex, role)`)
 *      and the per-role renderer defaults will read, and it is where the
 *      `label` / `preview` panes get their name once the components that
 *      declare them exist.
 *
 *  Today `LayerFactory` derives both from the entry's index, so nothing
 *  branches on them yet. That is why they look write-only. */

/** One pane a surface declares: what it is for, where it sits in the layer's
 *  own draw stack, and the pane it paints into.
 *
 *  `role` and `order` are a **frozen contract whose readers have not landed
 *  yet — read this before deleting either as unused**:
 *    - `order` is the draw offset z arithmetic reads. It replaced the flat
 *      `subPanes: string[]` whose position was re-derived at every z write
 *      (the removed `bumpPanes` + `CHILD_PANE_STEP` pair).
 *    - `role` is what the planned z convergence (`z = f(layerIndex, role)`)
 *      and the per-role renderer defaults will read, and it is where the
 *      `label` / `preview` panes get their name once the components that
 *      declare them exist.
 *
 *  Today `LayerFactory` derives both from the entry's index, so nothing
 *  branches on them yet. That is why they look write-only. */
interface PaneSpec {
  role: PaneRole;
  /** Draw offset above the layer's base z. Unique within one surface, 0 for
   *  the base pane. This is the value z arithmetic reads. */
  order: number;
  name: string;
  /** Marks the leaves routed here as labels (`isLabel`), which
   *  `countFeatureGeometry` / `getGeometryType` exclude from
   *  feature-geometry counts. */
  isLabel?: boolean;
}

/** One physical pane a surface paints into: the `leaflet-pane` div, the
 *  renderer it holds (null for canvas and renderer-less panes), the role the
 *  surface gives it, and its offset above the layer's base z. */

/** One physical pane a surface paints into: the `leaflet-pane` div, the
 *  renderer it holds (null for canvas and renderer-less panes), the role the
 *  surface gives it, and its offset above the layer's base z. */
interface PaneHandle {
  readonly role: PaneRole;
  readonly order: number;
  readonly name: string;
  /** The pane element — the single target of every face-level write
   *  (z-index today; opacity / display / filter in later steps). */
  readonly element: HTMLElement;
  /** The SVG renderer Path content in this pane must be pinned to, or null. */
  renderer: L.SVG | null;
}

/** The rendering face of one registered layer: which panes carry its content,
 *  and (later) the derived state those panes are written from.
 *
 *  Replaces the stamp-keyed fallback-pane map and the per-layer `options.paneSet`
 *  dirty flag the layer manager used to keep — both are now surface-side
 *  bookkeeping (`materialized`, `contentDirty`). See core/layer/LayerSurface.ts
 *  for the two invariants (materialize-before-add, fixed pane set). */

/** The rendering face of one registered layer: which panes carry its content,
 *  and (later) the derived state those panes are written from.
 *
 *  Replaces the stamp-keyed fallback-pane map and the per-layer `options.paneSet`
 *  dirty flag the layer manager used to keep — both are now surface-side
 *  bookkeeping (`materialized`, `contentDirty`). See core/layer/LayerSurface.ts
 *  for the two invariants (materialize-before-add, fixed pane set). */
interface LayerSurface {
  readonly id: string;
  readonly layer: L.Layer | null;
  /** The panes this layer paints into, base first. Fixed once materialized. */
  readonly panes: readonly PaneHandle[];
  materialized: boolean;
  /** Release the panes this surface created. Not called by
   *  `LayerController.destroy()`: that drops the registry without taking the
   *  registered layers off the map, so their panes are still painting. */
  destroy: () => void;
  /** The geometry type this surface's layer resolves to, cached per surface.
   *  Base and iconSvg layers short-circuit in the manager, so this is only
   *  consulted for ordinary data layers. `invalidate()` drops the cache; the
   *  next call re-probes. */
  geometryType: () => string | null;
  /** Drop the cached geometry type and carrier probe, and mark the surface
   *  content-dirty. Called by the manager whenever the layer's content can
   *  change (createLayers add/remove/clear, runtime layeradd) so the next
   *  read re-probes and the next `materialize()` re-pins and re-derives
   *  capabilities — the hook that lets a degrade recover. */
  invalidate: () => void;
  /** Write the layer's position-based base z onto every pane it paints into,
   *  adding each pane's own draw offset.
   *  @returns false when the surface paints through no pane of its own — a
   *    `GridLayer` carries its z on the layer itself. */
  setZ: (z: number) => boolean;
  /** Lift every pane to an absolute base z, keeping each pane's draw offset so
   *  the layer's internal order survives the lift. `restoreZ` puts the stack
   *  back.
   *  @returns false when the surface paints through no pane of its own, or is
   *    already lifted. */
  setZOverride: (z: number) => boolean;
  /** Undo the last `setZOverride`.
   *  @returns false when nothing was overridden. */
  restoreZ: () => boolean;
}

/** One entry in `CreateLayersOpts.panes`. The caller names the pane and its
 *  label semantics; the role and draw order come from the entry's position in
 *  the list — the first is the base, everything after it is a `sub`. */

/** One entry in `CreateLayersOpts.panes`. The caller names the pane and its
 *  label semantics; the role and draw order come from the entry's position in
 *  the list — the first is the base, everything after it is a `sub`. */
interface CreateLayersPane {
  name: string;
  /** Marks the leaves routed here as labels. See `PaneSpec.isLabel`. */
  isLabel?: boolean;
}

/** Options for `LayerAPI.createLayers`. */

/** Options for `LayerAPI.createLayers`. */
interface CreateLayersOpts {
  id: string;
  name?: string;
  /**
   * The panes this layer's content may live in, in draw order.
   *
   * The first entry's `name` is the layer's base pane and doubles as
   * `RegisterLayerOpts.paneName`. Each entry's draw offset is its position in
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
  /** See RegisterLayerOpts. */
  styleProvider?: (() => Record<string, unknown>) | null;
  /** See RegisterLayerOpts. */
  styleSetters?: Record<string, (value: unknown) => void> | null;
  /** See RegisterLayerOpts. */
  styleDefaultsProvider?: (() => Record<string, unknown>) | null;
  /** See RegisterLayerOpts. */
  filterProvider?: (() => LayerFilterModel | null) | null;
  filterSetter?: ((filter: LayerFilter | undefined) => void) | null;
  /** See RegisterLayerOpts. */
  metaProvider?: (() => Record<string, string | number>) | null;
  /** See {@link RegisterLayerOpts.folder}. */
  folder?: string | null;
}

/** Options for `LayerAPI.createCanvas`. */

/** Options for `LayerAPI.createCanvas`. */
interface CreateCanvasOpts {
  id: string;
  name?: string;
  className?: string;
  iconSvg?: string;
  /** Optional callback returning the number of features in this layer.
   *  When set, LayerControl's count column uses this instead of returning
   *  null (the default for Canvas layers). */
  featureCountProvider?: (() => number) | null;
  /** See RegisterLayerOpts. */
  styleProvider?: (() => Record<string, unknown>) | null;
  /** See RegisterLayerOpts. */
  styleSetters?: Record<string, (value: unknown) => void> | null;
  /** See RegisterLayerOpts. */
  styleDefaultsProvider?: (() => Record<string, unknown>) | null;
  /** See RegisterLayerOpts. */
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
  /** See {@link RegisterLayerOpts.onOpacity}. Called after a layer-opacity
   *  commit so a `"commit"`-branch drawer can re-render immediately. Heatmap
   *  omits this (it takes the default `"redraw"` branch and repaints on the
   *  next pan/zoom instead). */
  onOpacity?: ((opacity: number) => void) | null;
  /** See {@link RegisterLayerOpts.opacityBake}. Heatmap uses the default
   *  `"redraw"` (CSS live, bake on pan/zoom) so a ≥5k slider commit does
   *  not force a full hexagon redraw. */
  opacityBake?: "commit" | "redraw";
  /** See {@link RegisterLayerOpts.folder}. */
  folder?: string | null;
}

/** Return type of `LayerAPI.createCanvas`. */

/** Return type of `LayerAPI.createCanvas`. */
interface CreateCanvasAPI {
  /** The canvas that receives draws. Built at `createCanvas` time but mounted
   *  into its own pane only when `register()` runs, so until then the element
   *  has no parent. `ctx`, `resize` and `setVisible` are all safe before that
   *  — they act on the element, which is never null. `resize` re-runs on mount
   *  and resets the backing store when the container size has changed, so a
   *  draw made before register is not a reliable carrier: the owner re-draws
   *  from its own state at register, which is why HeatmapControl re-renders on
   *  attach. Unlike the color surface, nothing here repaints the owner's pixels. */
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D | null;
  resize: () => void;
  getSize: () => { width: number; height: number };
  updatePosition: () => void;
  register: () => void;
  unregister: () => void;
  registered: () => boolean;
  destroy: () => void;
  bringToFront: () => void;
  setVisible: (v: boolean) => void;
}

/** Options for creating a solid-color basemap surface. */

/** Options for creating a solid-color basemap surface. */
interface CreateColorOpts {
  id: string;
  name?: string;
  color: string;
  /** See {@link RegisterLayerOpts.onOpacity}. The color face bakes alpha into
   *  its single fillRect; the factory usually supplies this itself. */
  onOpacity?: ((opacity: number) => void) | null;
  /** See {@link RegisterLayerOpts.opacityBake}. Color defaults to `"commit"`. */
  opacityBake?: "commit" | "redraw";
}

/** Return type of the color-surface factory — the solid-color basemap's
 *  rendering face, owned by a dedicated pane so it participates in the
 *  layer z ladder like any other base-role member. */

/** Return type of the color-surface factory — the solid-color basemap's
 *  rendering face, owned by a dedicated pane so it participates in the
 *  layer z ladder like any other base-role member. */
interface CreateColorAPI {
  /** The canvas element that carries the fill (inside the color pane). Built
   *  at `createColor` time and mounted into its pane when `register()` runs;
   *  `element` is never null, and `setColor` is safe before either — it repaints
   *  into the element and the face is re-painted on mount, so an early
   *  `setColor` survives until the pane appears. */
  element: HTMLCanvasElement;
  setColor: (color: string) => void;
  setVisible: (v: boolean) => void;
  register: () => void;
  unregister: () => void;
  registered: () => boolean;
  bringToFront: () => void;
  destroy: () => void;
}

/** Return type of `LayerAPI.createLayers`. */

/** Return type of `LayerAPI.createLayers`. */
interface CreateLayersAPI {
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
  register: () => void;
  unregister: () => void;
  registered: () => boolean;
  bringToFront: () => void;
}

/** Content options for `createSurface` — the discriminated-union branch. */

/** Content options for `createSurface` — the discriminated-union branch. */
type SurfaceContentOpts =
  | { kind: "layers"; panes?: CreateLayersPane[] }
  | {
      kind: "canvas";
      className?: string;
      getBounds?: (() => L.LatLngBounds | null) | null;
      source?: string | null;
      updatedAt?: string | number | null;
      meta?: Record<string, string | number> | null;
    }
  | {
      /** A solid-color basemap: no Leaflet layer and no canvas, just a flat
       *  fill written onto the pane the surface owns. Anything the CSS
       *  `background` shorthand accepts. */
      kind: "color";
      color: string;
    }
  | {
      /** Third-party carrier. Shape first, door later: no public
       *  registerDimension / third-party docs in this step. The factory does
       *  not synthesize panes; capability defaults are the honest `none`. */
      kind: "custom";
      custom: unknown;
      layer?: L.Layer | null;
    };

/** Options for `LayerFactory.createSurface`. */

/** Options for `LayerFactory.createSurface`. */
interface CreateSurfaceOpts {
  id: string;
  name?: string;
  iconSvg?: string;
  content: SurfaceContentOpts;
  featureCountProvider?: (() => number) | null;
  styleProvider?: (() => Record<string, unknown>) | null;
  styleSetters?: Record<string, (value: unknown) => void> | null;
  styleDefaultsProvider?: (() => Record<string, unknown>) | null;
  filterProvider?: (() => LayerFilterModel | null) | null;
  filterSetter?: ((filter: LayerFilter | undefined) => void) | null;
  metaProvider?: (() => Record<string, string | number>) | null;
  /** See {@link RegisterLayerOpts.onOpacity}. */
  onOpacity?: ((opacity: number) => void) | null;
  /** See {@link RegisterLayerOpts.opacityBake}. */
  opacityBake?: "commit" | "redraw";
  /** See {@link RegisterLayerOpts.folder}. */
  folder?: string | null;
}

/** Content handle returned by `createSurface` — the discriminated-union branch. */

/** Content handle returned by `createSurface` — the discriminated-union branch. */
type SurfaceContentHandle =
  | {
      kind: "layers";
      mainLayer: L.LayerGroup;
      addLayer: (layer: L.Layer, paneName?: string) => L.Layer;
      removeLayer: (...items: (L.Layer | null | undefined)[]) => void;
      clearLayers: () => void;
    }
  | {
      kind: "canvas";
      canvas: HTMLCanvasElement;
      ctx: CanvasRenderingContext2D | null;
      resize: () => void;
      getSize: () => { width: number; height: number };
      updatePosition: () => void;
      setVisible: (v: boolean) => void;
    }
  | {
      /** The canvas element that paints the fill, inside a dedicated
       *  pane. Full-size viewport canvas, same plumbing as createCanvas:
       *  the pane owns its z in the ladder, the canvas fills it. */
      element: HTMLCanvasElement;
      kind: "color";
      /** The fill currently written onto `element`. */
      color: string;
      setColor: (color: string) => void;
      /** Show or hide the color basemap. Visibility toggles the HIDDEN
       *  class on `element`; the pane itself stays in the DOM so its z
       *  in the ladder is preserved across toggles. */
      setVisible: (v: boolean) => void;
    }
  | {
      /** Third-party carrier handle. Opaque `custom` payload; no synthesized
       *  content API — the owner writes its own paint. */
      kind: "custom";
      custom: unknown;
      layer: L.Layer | null;
    };

/** Return type of `LayerFactory.createSurface`. Discriminated union:
 *  the canvas variant carries a `destroy` (canvas panes must be cleaned up);
 *  the layers variant does not (Leaflet layers are removed by the registry). */

/** Return type of `LayerFactory.createSurface`. Discriminated union:
 *  the canvas variant carries a `destroy` (canvas panes must be cleaned up);
 *  the layers variant does not (Leaflet layers are removed by the registry). */
type SurfaceHandle =
  | {
      content: Extract<SurfaceContentHandle, { kind: "layers" }>;
      register: () => void;
      unregister: () => void;
      registered: () => boolean;
      bringToFront: () => void;
    }
  | {
      content: Extract<SurfaceContentHandle, { kind: "canvas" }>;
      register: () => void;
      unregister: () => void;
      registered: () => boolean;
      bringToFront: () => void;
      destroy: () => void;
    }
  | {
      content: Extract<SurfaceContentHandle, { kind: "color" }>;
      register: () => void;
      unregister: () => void;
      registered: () => boolean;
      bringToFront: () => void;
      destroy: () => void;
    }
  | {
      content: Extract<SurfaceContentHandle, { kind: "custom" }>;
      register: () => void;
      unregister: () => void;
      registered: () => boolean;
      bringToFront: () => void;
    };

/** LayerControl public API, exposed on `map.foliplus.LayerAPI`.
 *
 * Two implementations must satisfy this contract:
 *   - LayerController (full: registry + sorting + panel integration)
 *   - ensureLayerAPI's lightweight default (createLayers/createCanvas only;
 *     registry/query methods are no-ops returning empty results)
 *
 * **Read-only contract.** LayerAPI is the public surface other controls and
 * third-party code interact with. It exposes registry queries (layers,
 * intentVisible, getLayerPanes, getLayersByType, extractPoints), layer
 * mutation (registerLayer, unregisterLayer, deleteLayer, setVisible,
 * bringLayerToFront, moveLayerUp/Down), and content creation
 * (createLayers, createCanvas). It deliberately does not expose any UI
 * state — no panel visibility, no row positions, no toggle-all state, no
 * focus rectangles. Those live inside LayerUI and are reached via the
 * event bus, not through this interface.
 *
 * Any future read accessor added to this interface (visibility, role,
 * folder, …) must report the effective map state — registry membership,
 * pane membership, the map's own layer state — never the panel's stored
 * UI intent. getStyle sets the precedent: it reports what the map paints,
 * not what a panel happens to have stored.
 */

/** Everything `zFor` can be told about the pane it prices. */
interface ZArgs {
  /** The layer's position in the ordered registry: index 0 is the topmost. */
  index?: number;
  /** How many layers the registry holds — the step multiplier. */
  count?: number;
  /** Base-role layers (tile basemaps and the solid-color basemap) share the
   *  lower `TILE_BASE` ladder; overlay-role layers use `BASE`. Row order
   *  within a role = visual stack order, since both share one `STEP`. */
  role?: LayerRole;
  /** The pane's role in its layer's draw stack. Only `label` prices a
   *  relation of its own (one step above its layer); the rest use `order`. */
  paneRole?: PaneRole;
  /** The pane's draw offset within its layer (`PaneSpec.order`). */
  order?: number;
  /** An absolute base z instead of a slot — the focus lift. */
  base?: number;
}

/** One point leaf of a layer, with its normalised numeric fields.
 *
 *  A marker carries a value in three shapes today — `value` (folium's
 *  documented contract), `options.value` (the same contract via the
 *  Leaflet options bag), and a bare `feature.properties.<key>` (GeoJSON's
 *  standard container). `fields` collapses them to one flat record so
 *  downstream consumers (aggregation, filtering) never re-branch the
 *  three cases. When the same key appears in both an explicit contract
 *  and `feature.properties`, the explicit contract wins; the collision
 *  is not silent (see `buildLayerSnapshot`).
 */

export type {
  Projection,
  PinnableNode,
  PaneRole,
  PaneSpec,
  PaneHandle,
  LayerSurface,
  CreateLayersOpts,
  CreateCanvasOpts,
  CreateCanvasAPI,
  CreateColorOpts,
  CreateColorAPI,
  CreateLayersAPI,
  CreateSurfaceOpts,
  SurfaceContentHandle,
  SurfaceHandle,
  ZArgs,
};
