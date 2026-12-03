// core/layer/runtime/presence — registry-derived presence and per-layer runtime rows.
// One runtime module for the registry projection and its derived/transient state.
import type { LayerFilter, LayerFilterModel } from "../filter.js";
import type { LayerFilterFeatures } from "../filterFeature.js";
import { NODE_KEY_PREFIX } from "../model/kind.js";
import type {
  AuthorZoomRange,
  FillAuthor,
  LayerInfo,
  LayerKind,
} from "../model/layer.js";
import type { LayerSnapshot } from "../query/type.js";
import type { LayerRole } from "../role.js";
import type { PaneSpec, Projection } from "./type.js";
import type { LabelField } from "#core/label/index.js";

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

/** What a registration actually did to the registry — the content-vs-placement
 *  split consumers (controller events, UI rows, the future folder tree) key
 *  on. Without folders, placement is the registry index and the kinds are
 *  insert / content-replace; a retirement announces through the settled
 *  operation instead, so no remove kind exists yet. */
type LayerMutation =
  | { kind: "insert"; entry: LayerInfo; index: number }
  | { kind: "replace-content"; previous: LayerInfo; entry: LayerInfo; index: number };

/** A registry snapshot projected once: the id set, the id-to-info map and the
 *  present predicate all come from the same registry read. The resolve tier
 *  consumes this index; it never builds a second presence map of its own. */
interface PresenceIndex {
  ids: ReadonlySet<string>;
  byId: ReadonlyMap<string, LayerInfo>;
  present: (key: string) => boolean;
}

const layerIdOf = (key: string): string | null =>
  key.startsWith(NODE_KEY_PREFIX.LAYER)
    ? key.slice(NODE_KEY_PREFIX.LAYER.length)
    : null;

/** Derive the presence index from a registry snapshot. Two walks (ids, then
 *  id-to-info) are intentional: each is a one-purpose projection and callers that
 *  need only the predicate can use {@link presentOf}. */
const derivePresenceIndex = (registry: readonly LayerInfo[]): PresenceIndex => {
  const ids = new Set(registry.map(info => info.id));
  const byId = new Map(registry.map(info => [info.id, info]));
  return {
    ids,
    byId,
    present: (key: string) => {
      const id = layerIdOf(key);
      return id !== null && ids.has(id);
    },
  };
};

/** The present predicate alone, for engine-level callers that own no id map. */
const presentOf = (registry: readonly LayerInfo[]): ((key: string) => boolean) =>
  derivePresenceIndex(registry).present;

/** The executor's projection snapshot: the pure projection plus the carrier
 *  identity the last write landed on. Recording carrier is what closes
 *  value-only diff misses writes when a carrier element is replaced (a
 *  re-registered canvas, a lazily-created label pane), because the
 *  stored numeric opacity matches but the DOM in front of it is new.
 *  The token is opaque: a canvas element, a pane-names array, or an
 *  `options` object reference. */
interface AppliedProjection extends Projection {
  carrier: unknown;
}

/** One layer's runtime row. Absent axis = never derived (or invalidated):
 *  the collector re-derives on demand instead of rescanning. */
interface LayerRuntime {
  /** The projection the executor last wrote to the map, keyed by id (not by
   *  `layerInfo` identity) so a re-register of the same id keeps its
   *  projection across the swap. */
  applied?: AppliedProjection;
  /** Per-layer label-field cache (collectFields walks every feature). */
  fields?: LabelField[];
  /** Per-layer point snapshot — geometry + normalised numeric fields, built
   *  once on first read, invalidated at the same points as `fields`. */
  snapshot?: LayerSnapshot;
  /** Per-layer generic feature snapshot — every geometry leaf + its
   *  attribute bag, built once on first read for the generic data-layer
   *  filter (filterFeature.ts), invalidated at the same points as
   *  `fields` / `snapshot`. */
  filterFeatures?: LayerFilterFeatures;
  /** The author's declared default per layer id, seeded from CONFIG
   *  `data[].show` at attach time for initial layers, or to `true` for
   *  late-registered layers (folium's convention). Python carries the fact
   *  through `item.show`; JS no longer infers it from map membership. */
  authorVisible?: boolean;
  /** Generic filter field-cache revision. Bumped whenever the layer's
   *  feature set may have changed (the same points `fields`/`snapshot`
   *  invalidate), so the Tier1 presence probe and the Tier2
   *  filterFeatures row both know their cached answer is stale. */
  dataRevision?: number;
}

/** Row store for {@link LayerRuntime} — the derived/transient twin of
 *  `LayerIntentStore` (same row shape: Map by id, O(1), absent = untouched).
 *  One instance per map, created with the coordinator and dropped with it.
 *  It shares the presence module with the registry-derived index because both
 *  are runtime observations, not user intent. */
class LayerRuntimeStore {
  private rows = new Map<string, LayerRuntime>();

  private ensure(id: string): LayerRuntime {
    let row = this.rows.get(id);
    if (!row) {
      row = {};
      this.rows.set(id, row);
    }
    return row;
  }

  /** The runtime row for a layer id, or undefined when nothing was ever
   *  derived for it. */
  get(id: string): LayerRuntime | undefined {
    return this.rows.get(id);
  }

  /** Every id that holds any runtime state. */
  ids(): string[] {
    return [...this.rows.keys()];
  }

  // ── applied (projection last-write) ────────────────────────────────

  getApplied(id: string): AppliedProjection | undefined {
    return this.rows.get(id)?.applied;
  }

  setApplied(id: string, applied: AppliedProjection): void {
    this.ensure(id).applied = applied;
  }

  deleteApplied(id: string): void {
    const row = this.rows.get(id);
    if (!row) return;
    delete row.applied;
    this.prune(id);
  }

  // ── fields (label-field cache) ─────────────────────────────────────

  getFields(id: string): LabelField[] | undefined {
    return this.rows.get(id)?.fields;
  }

  setFields(id: string, fields: LabelField[]): void {
    this.ensure(id).fields = fields;
  }

  deleteFields(id: string): void {
    const row = this.rows.get(id);
    if (!row) return;
    delete row.fields;
    this.prune(id);
  }

  // ── snapshot (point snapshot cache) ────────────────────────────────

  getSnapshot(id: string): LayerSnapshot | undefined {
    return this.rows.get(id)?.snapshot;
  }

  setSnapshot(id: string, snapshot: LayerSnapshot): void {
    this.ensure(id).snapshot = snapshot;
  }

  deleteSnapshot(id: string): void {
    const row = this.rows.get(id);
    if (!row) return;
    delete row.snapshot;
    this.prune(id);
  }

  // ── filterFeatures (generic feature snapshot cache) ────────────────

  getFilterFeatures(id: string): LayerFilterFeatures | undefined {
    return this.rows.get(id)?.filterFeatures;
  }

  setFilterFeatures(id: string, features: LayerFilterFeatures): void {
    this.ensure(id).filterFeatures = features;
  }

  deleteFilterFeatures(id: string): void {
    const row = this.rows.get(id);
    if (!row) return;
    delete row.filterFeatures;
    this.prune(id);
  }

  /** The layer's generic filter field-cache revision. Starts at 0 and
   *  moves by one on every bump, so a cache keyed on this value knows it
   *  is stale without re-reading the feature set. Absent row = 0 (never
   *  bumped) — the initial state, identical to an explicit 0. */
  getDataRevision(id: string): number {
    return this.rows.get(id)?.dataRevision ?? 0;
  }

  /** Mark the layer's generic filter field caches stale. Uses `ensure`
   *  so a bump on a layer with no runtime row still records the
   *  invalidation — a probe that reads the revision before any bump sees
   *  0, and one after sees 1, so the cache is never wrongly hit. */
  bumpDataRevision(id: string): void {
    const row = this.ensure(id);
    row.dataRevision = (row.dataRevision ?? 0) + 1;
  }

  // ── authorVisible (author-declared default snapshot) ───────────────

  /** The author-declared default, or undefined when this id was never
   *  seeded — callers supply the fallback themselves (`?? true`). Absent
   *  and a stored `false` are distinct states here, which is why the
   *  presence check below exists separately instead of being derived
   *  from this. */
  getAuthorVisible(id: string): boolean | undefined {
    return this.rows.get(id)?.authorVisible;
  }

  setAuthorVisible(id: string, visible: boolean): void {
    this.ensure(id).authorVisible = visible;
  }

  /** Whether a default was ever seeded for this id. True also for a
   *  stored `false` — {@link getAuthorVisible} cannot tell that from an id
   *  that was never seeded, both collapse to undefined. */
  hasAuthorVisible(id: string): boolean {
    return this.rows.get(id)?.authorVisible !== undefined;
  }

  deleteAuthorVisible(id: string): void {
    const row = this.rows.get(id);
    if (!row) return;
    delete row.authorVisible;
    this.prune(id);
  }

  // ── lifecycle ──────────────────────────────────────────────────────

  /** Drop a layer's whole runtime row — the delete-path hook, symmetric with
   *  `LayerIntentStore.dropRow`. Unregister deliberately keeps the row (a
   *  teardown is not a delete: a temporary component may re-register the same
   *  id and wants its projection / snapshot back), so only the delete path
   *  drops it. The intent side of that delete already runs via
   *  `dropPersistedLayerState`; the runtime-side wiring lands with the
   *  recycling work (contract point 4). */
  drop(id: string): void {
    this.rows.delete(id);
  }

  /** Wipe every row (coordinator destroy / tests). */
  clearAll(): void {
    this.rows.clear();
  }

  private prune(id: string): void {
    const row = this.rows.get(id);
    if (row && Object.keys(row).length === 0) this.rows.delete(id);
  }
}

export { LayerRuntimeStore, derivePresenceIndex, presentOf };
export type { AppliedProjection, LayerMutation, PresenceIndex, RegisterLayerOpts };
