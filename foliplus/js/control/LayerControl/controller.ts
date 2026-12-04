import * as CONST from "./const.js";
import { ControlStatePersistence } from "./controlState.js";
import {
  readDeclaredFilter,
  readDeclaredIconColorOpacity,
  readDeclaredMarkerColorOpacity,
  readDeclaredOpacity,
} from "./declared/index.js";
import { LayerIntentStore, LayerOrchestration } from "./domain/index.js";
import { LabelManager } from "./label/index.js";
import { LayerPersistence } from "./persistence.js";
import { type ProjectionBatch, collectDeltas } from "./ui/apply.js";
import { type LayerUI } from "./ui/index.js";
import { INTENT, getIntent } from "./ui/intent.js";
import {
  type CursorRef,
  cursorRef,
  reconcileCursorByIdentity,
} from "./ui/listPanel/cursor.js";
import { clearDragState } from "./ui/listPanel/drag.js";
import { revealLayer } from "./ui/reveal.js";
import {
  EVENTS,
  type EventBus,
  ORIGIN_KIND,
  PROGRAMMATIC_VIA,
  SYSTEM_VIA,
  SettledOperation,
  ensureEvents,
  publish,
} from "#core/event/index.js";
import {
  COMMAND_TYPES,
  type Command,
  type CreateCanvasAPI,
  type CreateCanvasOpts,
  type CreateColorAPI,
  type CreateColorOpts,
  type CreateLayersAPI,
  type CreateLayersOpts,
  DIM,
  FILTER_KIND,
  FILTER_SOURCE,
  FOLDER_NAME_MAX,
  type FilterDimension,
  type FilterEnumDimension,
  type FilterRangeDimension,
  type FilterRecord,
  type FilterStore,
  type FolderView,
  GEOM_TYPE,
  HIDDEN,
  HIDDEN_BIT,
  type HiddenBit,
  type IconIntent,
  type LabelAwareLayer,
  type LayerAPI,
  type LayerCapabilities,
  type LayerDeclaration,
  LayerFactory,
  type LayerFilter,
  type LayerFilterFeatures,
  type LayerFilterModel,
  LayerInfoRegistry,
  type LayerKind,
  type LayerRole,
  type LayerStyleSnapshot,
  type LayerSurface,
  type LayerView,
  type LayerViewLayer,
  type LayerViewRow,
  type LayerVisibilityCommand,
  NODE_KEY_PREFIX,
  ORDER_KIND,
  type OrderDoc,
  type OrderView,
  PaneManager,
  RECURSION,
  ROLE,
  type RegisterLayerOpts,
  STYLE_PROVENANCE,
  type StyleMode,
  type StyleProvenance,
  SurfaceIndex,
  UI_INTENT,
  type ValueConfig,
  type VisibilityQuery,
  applyLeafClass,
  buildFilterFeatures,
  countFeatureGeometry,
  createHiddenFilterQuery,
  createLeafElementCache,
  createLeafHiddenIndex,
  defaultDoc,
  dispatchCommand,
  ensureFilterStore,
  ensureLayerAPI,
  filterLeafSet,
  filterStep,
  findLayer,
  folderDocKey,
  folderNameLength,
  folderNameTooLong,
  folderOf,
  forwardDispatch,
  invalidateFilterLeafSet,
  layerKeyOf,
  loadOrderDoc,
  mergeOrderDocs,
  normalizeFolderName,
  childrenOf as orderChildrenOf,
  createBranch as orderCreateBranch,
  deleteBranch as orderDeleteBranch,
  dropNode as orderDropNode,
  moveBranch as orderMoveBranch,
  moveInto as orderMoveInto,
  moveToIndex as orderMoveToIndex,
  pruneEmptyFolders as orderPruneEmptyFolders,
  renameBranch as orderRenameBranch,
  restore as orderRestore,
  stepNode as orderStepNode,
  suppress as orderSuppress,
  paintsAtZoom,
  presentDeclared,
  resolvePaintOpacity,
  resolveVisibility,
  revisionStore,
  saveOrderDoc,
  visibleDomOf,
  walkLeaf,
  zFor,
} from "#core/layer/index.js";
import { registerIconReplay, unregisterIconReplay } from "#core/leaflet/index.js";
import { hasAttachedPath, internalLayers, isGroupLike } from "#core/leafletAdapter.js";
import { mountMapApi } from "#core/mapApi.js";
import type { ConfigLayer, NumberStyle } from "#foliplus/config-schema.js";
import { type Debounced, debounce } from "#platform/debounce.js";
import { finalize } from "#platform/finalize.js";
import {
  type FrameBatch,
  type FrameScheduler,
  createFrameBatch,
} from "#platform/frameBatch.js";
import { createLogger } from "#platform/log.js";
import type { Logger } from "#platform/type.js";
import { finishSlidersIn } from "#ui/index.js";
import { authorGlyphName } from "#control/LayerControl/ui/style/icon.js";
import { authorIconColor } from "#control/LayerControl/ui/style/iconColor.js";
import { resolveChassisPaint } from "#control/LayerControl/ui/style/markerColor.js";
import { DIM_ORDER, getDimension } from "#control/LayerControl/ui/style/registry.js";

type LayerControllerEnv = {
  readonly T: (key: string) => string;
  readonly log: Logger;
  readonly config: ConfigLayer;
};

const NO_OP_ENV: LayerControllerEnv = {
  T: key => `LayerControl.${key}`,
  log: createLogger("LayerControl"),
  // Read at construction time, not module load: tests swap window.CONFIG per case.
  get config(): ConfigLayer {
    return window.CONFIG as ConfigLayer;
  },
};

// ==================== BringToFront Guard (monkey-patch) ====================
// Guard Leaflet's bringToFront against null parentNode during enforceOrder
// layer migration (enforceOrder briefly removes layers from the map, and a
// concurrent mousemove event may call bringToFront on a detached path element).
const origBringToFront = L.Path.prototype.bringToFront;
// Reference count: multiple LayerControl instances (multi-map pages) may patch
// the prototype; only the last unpatch restores the original implementation.
let bringToFrontPatchRefs = 0;

const installBringToFrontPatch = () => {
  bringToFrontPatchRefs++;
  if (bringToFrontPatchRefs > 1) return;
  L.Path.prototype.bringToFront = function () {
    if (hasAttachedPath(this)) origBringToFront.call(this);
    return this;
  };
};

const uninstallBringToFrontPatch = () => {
  if (bringToFrontPatchRefs <= 0) return;
  bringToFrontPatchRefs--;
  if (bringToFrontPatchRefs > 0) return;
  L.Path.prototype.bringToFront = origBringToFront;
};

// ==================== Core Manager: LayerController ====================
//
// LayerController is the orchestrator for the LayerControl component. Its
// boundary splits into three layers:
//
//   1. **LayerAPI public surface** — the methods other controls / third
//      parties call directly: `registerLayer`, `unregisterLayer`,
//      `createLayers`, `createCanvas`, `bringLayerToFront`, `touchLayer`,
//      `setVisible`, `getLayerType`, `getLayersByType`, `getFeatureCount`,
//      `refreshCount`, `findLayer`, `forEachLeaf`, `extractPoints`,
//      `computeZIndex`, `role`, and the `isLayerControl` flag. Anything
//      outside the component reads through these.
//   2. **Internal coordination** — the plumbing between LayerInfoRegistry,
//      PaneManager, LayerSurface, LayerFactory, LabelManager and
//      LayerPersistence. Methods here (`surfaceFor`, `enforceOrder`,
//      `resolveLayerPanes`, `saveOrder`, `refreshOrder`, `normalizeGroup`,
//      `onLayerAdd`, `debouncedEnforce`) are read by the sibling ui/*
//      modules and by LayerUI directly; they are not part of LayerAPI.
//   3. **UI delegation hub** — the handful of `ui.*` calls sprinkled
//      through the registration and ordering passes (insertLayerItem,
//      initLayerItem, invalidateFields, applyIntentState, syncToggleAll,
//      initTypesAndVisibility, renderInitialList). These are coordinator
//      calls, not public API: they exist so the controller can drive the
//      rendering side without owning DOM.
//
// Geometry-type probing has moved off this file — the
// surface now owns `geometryType()` (cached), and this class reads from it.
// The `layerInfo.type` field is a snapshot mirror of that surface result,
// not a second source of truth.
//
// LayerController boundary reference — which layer each method belongs to.
// Public =
// stable contract, change carefully. Internal = LayerUI sibling read
// surface (ui/* + LayerUI); refactorable, but coordinate with ui/*.
//   LayerAPI  layers, registerLayer, unregisterLayer, deleteLayer,
//             forgetSavedOrder, dropPersistedLayerState, bringLayerToFront,
//             setVisible, createLayers, createCanvas, extractPoints,
//             getLayerPanes, isLayerControl
//   Public    getLayerType, getLayersByType, getFeatureCount, touchLayer,
//   extra     computeZIndex, moveLayerUp, moveLayerDown
//   Internal  surfaceFor, surfaceForLayer, enforceOrder, debouncedEnforce,
//             hasUnresolvedLayers, onLayerAdd, loadSavedOrder, saveOrder,
//             replaySavedOrder (order domain on `this.order`),
//             syncAttribution, desiredAttribution, attachUI, destroy, canReorderBetween,
//             findLayer, refreshCount, forEachLeaf,
//             clearAllLayers
//   Private   installBringToFrontPatch, uninstallBringToFrontPatch

/** What one ordering pass observed. `skipped` is the re-entrant case: another
 *  pass was already in flight, so this call priced nothing and `failed` is
 *  empty by construction — not the same answer as "everything priced". */
interface EnforceOrderResult {
  readonly failed: readonly string[];
  readonly skipped: boolean;
}

/** One string that is equal exactly when two capability projections agree.
 *  This is the snapshot key the ordering pass diffs to find the surfaces whose
 *  projection moved: every field gates a UI control (the style panel rows, the
 *  menu's enablement), so a change to any of them is worth announcing. A
 *  compact concatenation instead of `JSON.stringify` — same equality, no
 *  intermediate array per surface per pass. */
const capabilityKey = (caps: LayerCapabilities): string =>
  `${caps.opacity}|${caps.fill}|${caps.stroke}|${caps.size}|${caps.icon}|${caps.zoomRange}|${caps.visibility}|${caps.label}|${caps.relocatable ? 1 : 0}|${caps.bounds ? 1 : 0}`;

/** The generic enum filter truncates a large discrete domain for the panel.
 *  The truncation is a display-layer policy only: the matching semantics never
 *  change, so a value beyond the shown list still matches the committed filter.
 *  The panel shows the shared hint so the user knows the list is partial. */
/** Computed key for the captured author name: the single-write guard scans
 *  literal `authorName:` properties, so the public narrow projection writes
 *  it through this key without adding a second write point. */
const AUTHOR_NAME_KEY = "authorName" as const;

const ENUM_OPTION_LIMIT = 50;

/** The generic filter presence probe scans at most this many geometry leaves.
 *  Column-shaped GeoJSON means the first K leaves represent the field shape
 *  with near-certainty, so an O(K) bounded scan answers
 *  "does this layer expose any filterable field" without a full walk. The
 *  probe is conservative by design: a layer whose first PROBE_K (64)
 *  leaves carry no property value reads false even when a later leaf has
 *  one — the menu hides the Filter entry until the author declares a
 *  filter explicitly (a column-shaped GeoJSON whose first 64 rows are
 *  property-empty must declare its filterable field). */
const PROBE_K = 64;

/** Why a folder create/rename was refused. `blank` is an empty or
 *  whitespace-only name, `duplicate` is a name already taken (same role or
 *  colliding with the name-keyed directory), `too-long` is a name over
 *  {@link FOLDER_NAME_MAX}, and `missing` is a rename whose old folder no
 *  longer exists — a stale reference, not a user-input mistake. */
type FolderRefusalReason = "blank" | "duplicate" | "too-long" | "missing";

/** The outcome of {@link LayerController.createFolder}: `ok: true` on success,
 *  otherwise `ok: false` with the {@link FolderRefusalReason} — never
 *  `"missing"`, since a create has no old folder to lose. */
type FolderCreateResult =
  | { ok: true; key: string }
  | { ok: false; reason: Exclude<FolderRefusalReason, "missing"> };

/** The outcome of {@link LayerController.renameFolder}: `ok: true` on success
 *  (including a normalisation-only no-op), otherwise `ok: false` with the
 *  {@link FolderRefusalReason} so the panel can say why. */
type FolderRenameResult = { ok: true } | { ok: false; reason: FolderRefusalReason };

/** Table-driven style-snapshot readers — the single source of truth for
 *  how one dimension's value maps onto a LayerStyleSnapshot key.
 *  Adding a new style dimension = add a DIM enum entry + a descriptor (in
 *  dimTable.ts) + ONE row here; the getStyle() body never changes.
 *
 *  Every reader publishes the EFFECTIVE value, never just the panel intent:
 *  fill / border / size / opacity resolve it inside their value() reader,
 *  and the icon dimensions fall back to the author's declared glyph / color
 *  / chassis here when no user intent is stored. A reader that only read
 *  intent left the snapshot without a value for a layer the user never
 *  touched, even though the map paints the author's declaration.
 *
 *  Each entry receives the layer UI, id, and registry entry (fill / border
 *  use layerInfo.fillAuthor to resolve perFeature); returning undefined
 *  means the dimension is absent from the snapshot. Icon partials are
 *  shallow-merged by getStyleSnapshot so icon / iconColor / markerColor can
 *  each contribute to the same `snapshot.icon` block. */
type SnapshotReader = (
  ui: LayerUI,
  id: string,
  layerInfo: LayerInfo | undefined,
) => Partial<LayerStyleSnapshot> | undefined;

// unreachable: guards short-circuit on layer shapes getStyle() rejects via null return.
/* v8 ignore start */
const SNAPSHOT_READERS: Readonly<Record<string, SnapshotReader>> = {
  [DIM.OPACITY]: (ui, id) => {
    const v = getDimension<number>(DIM.OPACITY)?.value(ui, id);
    return typeof v === "number" ? { opacity: v } : undefined;
  },
  [DIM.ZOOM_RANGE]: (ui, id) => {
    const v = getDimension<{ min: number; max: number }>(DIM.ZOOM_RANGE)?.value(ui, id);
    return v ? { zoomRange: v } : undefined;
  },
  [DIM.SIZE]: (ui, id) => {
    const v = getDimension<number>(DIM.SIZE)?.value(ui, id);
    return typeof v === "number" ? { size: { radius: v } } : undefined;
  },
  [DIM.FILL]: (ui, id, layerInfo) => {
    const v = getDimension<{
      color?: string;
      opacity?: number | null;
      mode?: StyleMode;
      value?: ValueConfig;
    }>(DIM.FILL)?.value(ui, id);
    if (!v) return undefined;
    const perFeature =
      (getDimension(DIM.FILL)?.gate(ui, id) ?? false) &&
      // Author per-feature paint wins: color is per-leaf, not single.
      Boolean(layerInfo?.fillAuthor?.perFeature);
    return {
      fill: {
        color: perFeature ? undefined : v.color,
        opacity: v.opacity,
        mode: v.mode,
        value: v.value,
        perFeature,
        note: undefined,
      },
    };
  },
  [DIM.BORDER]: (ui, id) => {
    const v = getDimension<{
      color?: string;
      weight?: number;
      mode?: StyleMode;
      value?: ValueConfig;
    }>(DIM.BORDER)?.value(ui, id);
    if (!v) return undefined;
    return {
      border: {
        color: v.color,
        weight: v.weight,
        mode: v.mode,
        value: v.value,
        // Border per-feature is the ORIGINAL mode (author's own stroke).
        perFeature: v.mode === "original",
        note: undefined,
      },
    };
  },
  [DIM.ICON]: (ui, id) => {
    const v = getDimension<IconIntent>(DIM.ICON)?.value(ui, id);
    if (v) return { icon: { glyph: v.value } };
    // No user intent: report the author's declared glyph — the icon the map
    // actually draws. A gate-rejected surface carries no marker icon, so it
    // stays absent rather than inventing one.
    if (!getDimension(DIM.ICON)?.gate(ui, id)) return undefined;
    const author = authorGlyphName(ui, id);
    return author ? { icon: { glyph: author.name } } : undefined;
  },
  [DIM.ICON_COLOR]: (ui, id) => {
    const v = getDimension<{ value?: string; opacity?: number }>(DIM.ICON_COLOR)?.value(
      ui,
      id,
    );
    if (v) return { icon: { color: v.value, colorOpacity: v.opacity } };
    if (!getDimension(DIM.ICON_COLOR)?.gate(ui, id)) return undefined;
    const authorColor = authorIconColor(ui, id);
    // The read-time default: the author-declared glyph alpha, else 100%.
    const layer = ui.c.findLayer(id);
    const declaredOpacity = layer
      ? (readDeclaredIconColorOpacity(layer, id).declared ?? 100)
      : 100;
    return authorColor
      ? { icon: { color: authorColor, colorOpacity: declaredOpacity } }
      : undefined;
  },
  [DIM.MARKER_COLOR]: (ui, id) => {
    const v = getDimension<{ value?: string; opacity?: number }>(
      DIM.MARKER_COLOR,
    )?.value(ui, id);
    if (v) return { icon: { markerColor: v.value, markerColorOpacity: v.opacity } };
    if (!getDimension(DIM.MARKER_COLOR)?.gate(ui, id)) return undefined;
    const layer = ui.c.findLayer(id);
    if (!layer) return undefined;
    // The chassis the map draws: author chassis / declared marker_color /
    // the awesome-markers default — the same resolver the row and apply use.
    // The opacity is the author-declared chassis alpha, else 100%.
    const declaredOpacity = readDeclaredMarkerColorOpacity(layer, id).declared ?? 100;
    return {
      icon: {
        markerColor: resolveChassisPaint(layer),
        markerColorOpacity: declaredOpacity,
      },
    };
  },
};

/** Assemble the value shape of a LayerStyleSnapshot by walking DIM_ORDER
 *  and consulting SNAPSHOT_READERS. Icon partials shallow-merge on the
 *  nested icon block. Provenance is filled in separately by getStyle().
 *  Label is NOT in DIM_ORDER (it is the content dimension of the Label
 *  role, not a paint dimension of the layer role) — the caller adds it. */
const getStyleSnapshot = (
  ui: LayerUI,
  id: string,
  layerInfo: LayerInfo | undefined,
): Partial<LayerStyleSnapshot> => {
  const out: Partial<LayerStyleSnapshot> = {};
  for (const key of DIM_ORDER) {
    const reader = SNAPSHOT_READERS[key];
    if (!reader) continue;
    const partial = reader(ui, id, layerInfo);
    if (!partial) continue;
    if ("icon" in partial && partial.icon) {
      out.icon = { ...(out.icon ?? {}), ...partial.icon };
    } else {
      Object.assign(out, partial);
    }
  }
  return out;
};

class LayerController implements LayerAPI {
  /** Diagnostic marker: set by LayerController (true).  The lightweight stub
   * sets this to false.  For the actual LayerControl check, prefer
   * isRealLayerControl — a capability assertion that cannot be bypassed
   * by flag tampering — but this flag is convenient for ad-hoc logging.
   */
  isLayerControl = true;
  map: L.Map;
  /** Per-map event bus — bound once in the constructor (ensure-style getters
   *  return the cached instance, so hold it like the logger does). */
  events: EventBus;
  /** Public view snapshot: rebuilt once per applyCommand from the same facade
   *  result as rows/z/folderView, never from a second resolver call. */
  private publicView: LayerView = Object.freeze({
    rows: Object.freeze([]),
    version: 0,
  });
  /** Only the nextViewVersion apply port increments this counter. */
  private viewVersion = 0;
  private layerRowById = new Map<string, LayerViewRow>();
  declare layerRegistry: LayerInfoRegistry;
  declare pendingRegistrations: LayerInfo[];
  declare uiContainer: HTMLElement | null;
  declare isEnforcing: boolean;
  declare isDestroyed: boolean;
  declare panes: PaneManager;
  /** The rendering face of each registered layer, keyed by layer id. Created on
   *  registration (and materialized before the layer joins the map) and dropped
   *  on unregistration — it is the replacement for the stamp-keyed fallback
   *  pane map and the per-layer `options.paneSet` "already moved" flag. The two
   *  directions (id and layer stamp) are one `SurfaceIndex`; production writes
   *  go through it so the reverse edge cannot drift. */
  declare surfaceIndex: SurfaceIndex;
  /** Reverse ownership for leaves the write-point index cannot answer:
   *  nested groups and third-party trees. The value is the surface the leaf
   *  was last attributed to; a positive hit skips the all-surface tree walk
   *  on repeated add/remove events. The attribution path overwrites it on a
   *  move and deletes it on removal, so a stale entry cannot outlive its
   *  membership. WeakMap keys follow the layer object, not an `L.stamp` row.
   */
  private readonly attributedOwner = new WeakMap<L.Layer, LayerSurface>();
  /** Capability projection snapshot, keyed by layer id: what each surface
   *  advertised at the end of the last ordering pass. The next pass diffs
   *  against it and announces the ids whose projection moved, so a UI that
   *  rendered a capability at open time (the style panel) can re-render the
   *  rows the live tree now supports. Seeded on first sight, never persisted.
   */
  private capabilitySnapshot = new Map<string, string>();

  declare factory: LayerFactory;
  declare ui: LayerUI | null;
  declare debouncedEnforce: Debounced;
  persistence: LayerPersistence;
  controlState: ControlStatePersistence;
  /** The derived folder layout (folder identity, branch order and member
   *  assignment), projected from the order doc by projectFolderViewOf. The doc is
   *  the single source; this mirror is re-derived on every applyCommand and is
   *  never persisted. Reads go through `folderView` / `folderOf`. */
  private folderViewValue!: FolderView;
  /** The single order source: the order document. The layout mirror and
   *  the registry array are DERIVED from it (projectFolderViewOf + resolveOrderView),
   *  so nothing can diverge from the doc by construction. Persisted as the
   *  bare record (no version); an unknown record is dropped and rebuilt as
   *  the default. */
  orderDoc!: OrderDoc;
  /** CONF.data declaration order (the default layout source). */
  private declarations: LayerDeclaration[] = [];
  /** The last derived OrderView (rows/entries/z). Set by every applyCommand + the boot;
   *  the panel reads this — the UI and the registry share ONE projection. */
  private lastView!: OrderView;
  declare label: LabelManager;
  declare domain: LayerOrchestration;
  /** Per-layer intent store — domain-owned, exposed on
   *  LayerUI as a read-only getter. Read via `this.intentStore` internally
   *  (register gate, deleteLayer) and via `ui.intentStore` externally. */
  declare intentStore: LayerIntentStore;
  /** The generic data-layer filter's committed filter per layer id. This
   *  controller is the filter's single owner for ordinary data layers; the
   *  LayerControl panel reads/writes through the injected filterProvider /
   *  filterSetter, and LAYER_FILTER_CHANGE is published after the state here
   *  is settled. Absent = no filter. Heatmap/Measure own their own filters. */
  /** The shared per-map filter store (single persistence / ownership home for
   *  every filter surface on the map). The generic surface writes through it;
   *  filter-unify design removes the map. */
  private readonly filterStore: FilterStore;
  /** Generic filter hosts already registered on the store, per layer id. */
  /** The generic filter's hidden-leaf set per layer id, kept so the label
   *  walk can skip hidden leaves without recomputing the filter, and so the
   *  class pass can diff old vs new. Set (not WeakSet) is iterable, hence a
   *  strong reference: 12k leaves ≈ 12k × ~16B ≈ 192KB while the layer is
   *  registered. Every retirement funnel (unregisterLayer, deleteLayer, the
   *  component-owned clear, and retireEntry itself) deletes this entry, so
   *  the set never outlives its layer's registry entry. */
  private readonly hiddenIndex = createLeafHiddenIndex();
  /** The sole read face of the hidden mask; all Filter-bit reads go here. */
  readonly hiddenFilterQuery = createHiddenFilterQuery(this.hiddenIndex);
  /** Leaf → element cache for class diffs. `visibleDomOf` runs on the first
   *  write for a leaf, on the matching layer add/remove event, and on an icon
   *  rebuild that swaps the element; cached arrays hold elements already
   *  owned by the leaves, so this adds no leaf retention. Group add/remove
   *  clears the whole cache; a single leaf only forgets itself. */
  private readonly leafClassCache = createLeafElementCache();
  /** Tier1 presence-probe cache: layerId -> {revision, has}. A menu row
   *  render must not re-scan the layer, so the probe answer is cached per
   *  (layerId, dataRevision) — a stale row (unbumped) is a cache hit. */
  private readonly filterProbe = new Map<string, { revision: number; has: boolean }>();
  /** Tier2 filterFeatures build revision: layerId -> dataRevision at build.
   *  The cached row is valid only while this equals the store's current
   *  dataRevision; a mismatch means the feature set changed and the row
   *  must be rebuilt. */
  private readonly filterFeaturesRev = new Map<string, number>();
  /** Filter writes are coalesced to one store commit per frame. */
  private readonly filterFrame: FrameBatch<string, LayerFilter | undefined>;
  /** Count cache for the row's feature-count column: layerId -> {count,
   *  dataVersion}. `dataVersion` is the layer's content version at the time
   *  the count was computed; a mismatch means the content changed and the
   *  next read recomputes. Invalidation is single-source: content changes
   *  (feature add/remove/clear, provider data change) bump the version via
   *  `bumpCountVersion`; style changes do not, so a style-only repaint reads
   *  the cached count without re-walking the layer tree. */
  private readonly countCache = new Map<
    string,
    { count: number | null | undefined; dataVersion: number }
  >();
  /** Per-layer content version for the count cache. Bumped only by content
   *  changes (see `bumpCountVersion`), never by style changes. */
  /** Unsubscribe for the count-cache invalidation listener; null until the
   *  constructor wires it. Cleaned on destroy. */
  private countChangeOff: (() => void) | null = null;
  /** The icon-replay handler registered on the shared markerIcon module. A
   *  marker icon rebuild swaps the element but not the leaf; this re-applies
   *  the filter hidden class so the DOM class and the leaf-keyed hidden set
   *  stay in agreement. Registered idempotently, unregistered on destroy. */
  private readonly onIconReplay: (leaf: L.Layer) => void = (leaf: L.Layer): void => {
    const id = this.layerIdOfLeaf(leaf);
    if (id === null) return;
    if (!this.hiddenFilterQuery.hasBit(id, leaf)) return;
    this.hiddenIndex.noteElementReplay(id, leaf);
    // The icon rebuild swapped the leaf's element: read the fresh DOM once
    // and write the class directly. No temporary Sets on this hot path.
    this.leafClassCache.forget(leaf);
    applyLeafClass(visibleDomOf(leaf), true, CONST.CLASSES.FILTER_HIDDEN);
  };

  declare onLayerAdd: (event: L.LeafletEvent) => void;
  declare onLayerRemove: (event: L.LeafletEvent) => void;
  declare getLayerPanes: (layer: L.Layer) => string[];
  private readonly T: (key: string) => string;
  private readonly log: Logger;
  /** Component config from the control env — injected into domain managers.
   *  Held here because init() runs from the constructor and cannot see its
   *  env parameter directly. */
  private readonly configRef: ConfigLayer;

  constructor(
    mapInstance: L.Map,
    data: LayerInfo[],
    env: LayerControllerEnv = NO_OP_ENV,
    filterFrame?: FrameScheduler,
  ) {
    this.map = mapInstance;
    this.T = env.T;
    this.log = env.log;
    this.configRef = env.config;
    this.events = ensureEvents(this.map);
    this.filterStore = ensureFilterStore(this.map, {
      read: () => this.orderDoc?.filters,
      write: (filters, layerId) => this.writeFilterDoc(filters, layerId),
    });
    this.filterFrame = createFrameBatch(
      (id, filter) => this.setLayerFilter(id, filter),
      filterFrame,
    );
    this.persistence = new LayerPersistence();
    this.controlState = new ControlStatePersistence();
    // Delegates to `init` so storage recovery, factory assembly, application
    // tail, and LayerAPI mounting live in a separate phase (mirrors
    // MeasureManager). Constructor return completes with init done; external
    // callers never see an intermediate state.
    registerIconReplay(this.onIconReplay);
    this.init(data);
  }

  /** Second phase: storage recovery, registry/factory/domain assembly,
   *  application tail (loadSavedOrder / normalizeGroups / enforceOrder /
   *  BEFORE_EXPORT listener), and LayerAPI mounting. Called synchronously
   *  from the constructor so the external API is never observed in an
   *  intermediate state — the phase split is semantic (deps wiring vs state
   *  assembly), not temporal.
   *
   *  @param data - Initial layer seed. The registry is built from this list
   *   (minus removed ids) here rather than being captured on the constructor
   *   as a field, so the init phase reads it directly. */
  init(data: LayerInfo[]) {
    this.declarations = data.map(l => ({ id: l.id, role: l.role, folder: l.folder }));
    // The single order source is read FIRST (before the registry build) so a
    // user-deleted layer (doc node hidden:true) is excluded from the registry
    // at construction — the old `saved.removed` set is superseded by the doc.
    this.orderDoc = this.readOrderDoc();
    // A deleted id must leave the panel *and* the map: folium emits `addTo(map)`
    // for every layer at page load, so gating the registry alone would drop the
    // row while the map kept painting it across a reload. One pass does both.
    this.layerRegistry = new LayerInfoRegistry(
      data.filter(layerInfo => {
        if (!this.orderDoc.nodes[layerKeyOf(layerInfo.id)]?.hidden) return true;
        // Late-binding fallback (folium script-stream order) — same single
        // point as `findLayer` / ExportControl's `resolveLayer`.
        const layer = this.resolveLayer(layerInfo);
        if (layer && this.map.hasLayer(layer)) this.map.removeLayer(layer);
        return false;
      }),
      this.map,
    );

    // The derived folder layout is projected from the order doc on boot and
    // re-derived on every applyCommand (see applyCommand); no seed or per-map manager
    // is needed. The default doc already materialises every declared folder.
    this.pendingRegistrations = [];
    this.uiContainer = null;

    // Bind method context: every layer-scoped method a component or the
    // factory may call detached. Collapse the repeated .bind(this) lines
    // into one loop (same effect); getLayerPanes = resolveLayerPanes.bind
    // below is a renamed binding, not part of this list.
    const boundMethods = [
      "registerLayer",
      "unregisterLayer",
      "bringLayerToFront",
      "touchLayer",
      "setVisible",
      "getLayerType",
      "getLayersByType",
      "findLayer",
      "forEachLeaf",
      "extractPoints",
    ] as const;
    for (const name of boundMethods) {
      const method = this[name];
      Object.assign(this, { [name]: method.bind(this) });
    }
    this.isEnforcing = false;
    this.isDestroyed = false;

    this.panes = new PaneManager(this.map);
    this.surfaceIndex = new SurfaceIndex();
    this.intentStore = new LayerIntentStore();

    // Hidden-state index is instance-owned; the compatibility Set view is
    // derived, never a second mutable truth.

    // Seed each layer's author-declared filter as its initial committed filter.
    // The per-layer `foliplus={"filter": ...}` declaration is normalised in
    // Python into CONF data[].filter (carried on the layer record); a layer
    // with no declared filter keeps no committed filter. A re-init / persisted
    // committed filter is never overwritten — the declared default is only the
    // starting state, user intent wins. `setLayerFilter` is the single
    // write-through (committed slot + hidden class + event); at this point the
    // runtime store has no feature snapshot, so the class pass is a no-op until
    // the feature-build slice lands.
    for (const layerInfo of this.layerRegistry.items) {
      const declared = readDeclaredFilter(layerInfo);
      if (
        declared !== undefined &&
        !this.filterStore.isOwned(layerInfo.id, FILTER_SOURCE.GENERIC) &&
        this.filterStore.getFilter(layerInfo.id, FILTER_SOURCE.GENERIC) === undefined
      ) {
        // The Python declaration is a construction-time constant, not a user
        // write: capture it on the store's declaration channel (in-memory,
        // never persisted, never marks the slot owned) so a reload keeps the
        // user's own committed value when they took the slot. The registry
        // slot (`layerInfo.filter`) and the hidden-class pass stay exactly as
        // the original write-through did — the only change is where the
        // declaration is recorded.
        this.ensureGenericHost(layerInfo.id);
        this.filterStore.setDeclaration(layerInfo.id, FILTER_SOURCE.GENERIC, declared);
        // `layerInfo` IS the registry entry being iterated (the loop walks
        // registry.items and `get(id)` returns the same object), so the
        // registry slot is updated directly — a defensive `get`/null-check here
        // would be a dead branch (no id on `items` can miss the id map).
        layerInfo.filter = declared;
        this.applyFilterClass(layerInfo.id, declared);
        publish(
          this.events,
          EVENTS.LAYER_FILTER_CHANGE,
          { id: layerInfo.id },
          { kind: ORIGIN_KIND.PROGRAMMATIC, via: PROGRAMMATIC_VIA.INIT },
        );
      }
    }

    // The constructor seed registers through LayerInfoRegistry directly (not
    // registerLayer), so the generic filter capability must be injected here
    // too — otherwise constructor-registered ordinary layers show no Filter
    // entry in the ⋮ menu while runtime-registered ones do. One gate serves
    // both paths.
    for (const layerInfo of this.layerRegistry.items) {
      this.injectGenericFilterCapability(layerInfo, layerInfo.id);
    }

    this.factory = new LayerFactory({
      map: this.map,
      panes: this.panes,
      registerLayer: this.registerLayer,
      unregisterLayer: this.unregisterLayer,
      bringLayerToFront: this.bringLayerToFront,
      registry: () => this.layerRegistry,
      invalidateType: id => this.invalidateType(id),
      // A canvas or color surface mounts its pane inside register() and needs
      // its slot's z at birth — no provisional bottom step the ordering pass
      // rewrites later. Index and size are stable by the time registerLayer
      // has inserted, so the lookup is exact.
      slotOf: id => {
        const layerInfo = this.layerRegistry.get(id);
        if (!layerInfo) return null;
        // A transient entry is priced above the whole ladder, not inside it:
        // its ordinal in the transient ledger is its position, and it never
        // occupies a ladder index.
        if (layerInfo.transient) {
          return {
            index: -1,
            count: this.layers.length,
            role: layerInfo.role,
            transient: true,
            transientIndex: this.layerRegistry.indexOfTransient(layerInfo),
            transientCount: this.layerRegistry.transientSize,
          };
        }
        return {
          index: this.layerRegistry.indexOf(layerInfo),
          count: this.layers.length,
          role: layerInfo.role,
        };
      },
      // Runtime content changes (createLayers add/remove/clear) refresh the
      // count column live. No-op until a UI row subscribes.
      onDataChange: id => this.refreshCount(id),
    });

    this.ui = null;

    this.debouncedEnforce = debounce(() => {
      if (this.isDestroyed || !this.map?.getContainer()) return;
      this.enforceOrder();
    }, CONST.ENFORCE_ORDER_DEBOUNCE_MS);

    // The derived-state barrier: every registry mutation that changes row
    // structure (register / unregister / delete) calls invalidateDerived()
    // synchronously, so the role-count notification is delivered through the
    // settled operation before the announce (the pinned emitSettled contract).
    // Attach and reorder deliberately do NOT go through here (attach is a
    // one-time full scan, reorder only moves rows without changing any count).

    this.onLayerAdd = event => {
      // Only a container can change its descendant leaves' elements; a
      // single joining layer only replaces its own.
      if (isGroupLike(event.layer)) this.leafClassCache.invalidate();
      else this.leafClassCache.forget(event.layer);
      if (
        this.isDestroyed ||
        event.layer === this.map ||
        event.layer instanceof L.Renderer
      ) {
        return;
      }

      // A layer's content can arrive at any time — a third party mutates a
      // registered group's tree, or folium's own script lands the leaves of a
      // registered container. Attribute the arrival to its owning surface when
      // an O(1) signal can answer; otherwise every live surface is marked dirty
      // (O(surfaces) marks) and the coalesced pass re-audits each tree once.
      // Scanning each registered tree for the owner here is what this replaced:
      // it paid O(total nodes) per event, and again on every re-add. The mark is
      // synchronous because the probe path calls `enforceOrder` directly, and a
      // debounce-only trigger would miss it.
      const claimed = this.markOwningSurfaceDirty(event.layer);
      if ((claimed || this.hasUnresolvedLayers()) && !this.isEnforcing) {
        this.debouncedEnforce();
      }
      // Late binding: folium emits a layer's JS global after this control's own
      // script, so the registry entry still reads `layer: null` when the real
      // object joins the map. That arrival is a map-membership change no
      // registry write emitted, so it gets its own LAYER_CHANGE here — without
      // it a consumer that only reads the bus (label repaints its labels)
      // would see a registered layer appear and never learn about it. Only
      // entries that had not resolved yet qualify, which also keeps a
      // registration-driven add to one emit: registerLayer's own `map.addLayer`
      // resolves through `opts.layer`, so its entry already carries the layer
      // by the time this handler runs.
      //
      // Emitting alone is not enough: the registry entry would keep reading
      // `layer: null` forever, and every downstream field derived from that
      // snapshot (`carrier.layer`, the pending `kind` for a tile basemap)
      // would stay stale — consumers that read the entry directly (the fill
      // swatch, maxZoom scanning) never see the resolved layer. Rebuild the
      // entry through the same edge as every other registration so `layer`,
      // `kind`, and `carrier` re-derive from the real object, and write it
      // back through `upsert` (in place: no reorder, no re-registration of
      // the caller's fields). `registeredAt` comes back through `existingLi`
      // so the first-registration timestamp is preserved.
      const stamp = L.stamp(event.layer);
      for (const layerInfo of this.layers) {
        if (layerInfo.layer) continue;
        const resolved = findLayer(this.map, layerInfo.id);
        if (resolved && L.stamp(resolved) === stamp) {
          const rebuilt = this.layerRegistry.createLayerInfo(
            { id: layerInfo.id, layer: resolved },
            layerInfo,
          );
          this.layerRegistry.upsert(rebuilt);
          const operation = this.beginOperation();
          this.emitLayerChange(layerInfo.id, rebuilt.kind, operation);
          operation.throwIfFailed();
          break;
        }
      }
      // Replay the generic filter's hidden class onto a re-attached layer: a
      // re-add recreates the leaves' DOM elements, dropping the class a filter
      // wrote. No replay fast path: a filter is read from the store per
      // layeradd. A dedicated active-filter counter would have to stay in
      // sync with the store - exactly the mirror state this unification
      // removes. layeradd is not a hot path.
      for (const layerInfo of this.layers) {
        const resolved = findLayer(this.map, layerInfo.id);
        if (resolved && L.stamp(resolved) === stamp) {
          this.replayStoredState(layerInfo.id);
          break;
        }
      }
    };
    this.map.on("layeradd", this.onLayerAdd);
    // Content removals are the counterpart that makes a capability degrade
    // recoverable: a foreign leaf leaving a registered tree must re-audit the
    // surface. `includeSelf: false` keeps a layer's own hide/show (map
    // membership) out of content attribution — its tree did not change.
    this.onLayerRemove = event => {
      // A container removal can retire descendant elements; a single leaf
      // only needs its own cached element dropped.
      if (isGroupLike(event.layer)) this.leafClassCache.invalidate();
      else this.leafClassCache.forget(event.layer);
      if (
        this.isDestroyed ||
        event.layer === this.map ||
        event.layer instanceof L.Renderer
      ) {
        return;
      }
      const claimed = this.markOwningSurfaceDirty(event.layer, {
        includeSelf: false,
      });
      if (claimed && !this.isEnforcing) this.debouncedEnforce();
    };
    this.map.on("layerremove", this.onLayerRemove);
    // The label manager plans each layer's labels on that layer's own
    // label pane — which is a declared `role: "label"` PaneSpec of the
    // layer's surface (see `withLabelSpec`), created and z-priced with
    // the rest of the face. The manager only mounts canvases into it; there
    // is no pane hook and no stored-intent replay to wire — the pane exists
    // before any intent can, so the executor's registration-pass write
    // already landed on it.
    this.label = new LabelManager({
      map: this.map,
      layerFind: this.findLayer,
      config: this.configRef,
    });
    this.label.setHiddenCheck((id, leaf) => this.hiddenFilterQuery.hasBit(id, leaf));
    this.domain = new LayerOrchestration({
      map: this.map,
      layerRegistry: this.layerRegistry,
      panes: this.panes,
      factory: this.factory,
      persistence: this.persistence,
      label: this.label,
      surfaceIndex: this.surfaceIndex,
      getIntentStore: () => this.intentStore,
    });
    this.getLayerPanes = layer => this.domain.resolveLayerPanes(layer);

    // Application tail — persisted order replay, role normalization, first
    // enforce, and the export-listener wiring. Runs after the assembly phase
    // above so `this.order` / `this.layerRegistry` / `this.factory` / `this.domain`
    // are all populated when these run.
    this.loadSavedOrder();
    // The tree is the source: derive the layout mirror + the registry (z axis)
    // from it. `applyTree` preserves the existing normalizeGroups->enforceOrder
    // order, so the first z pass reads the tree-derived state, not the seed.
    this.applyCommand({
      type: COMMAND_TYPES.REAPPLY,
      doc: this.orderDoc,
      opts: { persist: false, force: true },
    });
    this.enforceOrder();
    // Before any export, flush pending debounced enforceOrder so the exported
    // image matches the panel's layer order. A layer the pass could not price
    // means the capture may have an incomplete stack — warn, but let the
    // export continue.
    this.events.on(
      EVENTS.BEFORE_EXPORT,
      () => {
        this.filterFrame.flushNow();
        const { failed } = this.enforceOrder();
        if (failed.length) {
          this.log.warn(
            `enforceOrder failed for ${failed.length} layer(s) before export: ${failed.join(", ")}`,
          );
        }
      },
      "internal",
    );
    // Legacy count events are notification-only: they enter the same funnel
    // as every other content change, so the bump still lives in one place.
    // The rename batch retires LAYER_ITEM_COUNT_CHANGE entirely.
    this.countChangeOff = this.events.on(
      EVENTS.LAYER_ITEM_COUNT_CHANGE,
      ({ id }: { id: string }) => this.dataChanged(id),
      "internal",
    );
    // Ensure the lightweight LayerAPI exists (consumers always have a valid
    // LayerAPI even without LayerControl), then upgrade to the full version.
    // LayerController itself implements LayerAPI, so it becomes the map's API.
    ensureLayerAPI(this.map);
    mountMapApi(this.map, "LayerAPI", this);
  }

  /** Mark every live surface whose tree owns `layer`.
   *
   *  Three O(1) signals answer first: the registered layer itself (stamp
   *  index), `createLayers`' write-point index, and a previously attributed
   *  owner that the *current* ownership still confirms. A direct-membership
   *  scan (O(surfaces) stamp tests) then catches a leaf that moved into
   *  another surface root. Only when none of that answers — a third-party
   *  tree, a nested group, a leaf that changed owner without its `layerremove`
   *  — is every live surface marked dirty. Never scan every registered tree
   *  for the owner: O(surfaces) marks per event and one tree walk per dirty
   *  surface in the pass that follows, instead of O(total nodes) per event and
   *  again on every re-add. A nested group has no parent pointer in Leaflet
   *  and no index row (the write point only records the direct child of the
   *  registered group), so it takes the mark-all fallback.
   *
   *  Retired surfaces are skipped: teardown can still emit the events that
   *  would otherwise walk a layer whose leases are gone.
   *
   *  @param includeSelf - true for `layeradd` (the registered layer itself is a
   *    content arrival), false for `layerremove` (the layer leaving the map is
   *    a membership change, not a tree change).
   *  @returns whether at least one live surface was marked. */
  private markOwningSurfaceDirty(
    layer: L.Layer,
    opts: { includeSelf?: boolean } = {},
  ): boolean {
    const includeSelf = opts.includeSelf !== false;
    let claimed = false;
    // 1. The registered layer itself — one stamp lookup.
    const direct = this.surfaceIndex.getByStamp(L.stamp(layer));
    if (includeSelf && direct && !direct.retired) {
      direct.markContentDirty();
      claimed = true;
    }
    // 2. The `createLayers` write-point index (child -> registered group).
    //    It is maintained by the factory's add / remove / clear overrides,
    //    the same way Leaflet maintains its own `_layers`, so it is
    //    membership data, not a heuristic: the leaves it records live in a
    //    sub-group the factory owns, which `hasLayer` on the surface root
    //    cannot confirm.
    const parentStamp = this.panes.childOwnerOf(layer);
    const indexed =
      parentStamp !== undefined ? this.surfaceIndex.getByStamp(parentStamp) : undefined;
    if (indexed && indexed !== direct && !indexed.retired) {
      indexed.markContentDirty();
      this.attributedOwner.set(layer, indexed);
      claimed = true;
    }
    if (claimed) return true;
    // 3. Remembered attribution, trusted only after re-confirming that the
    //    surface still owns the layer. A leaf can change owner with no
    //    `layerremove` to re-attribute it (a group removed from the map does
    //    not propagate child removals; a third-party group can re-parent
    //    directly), so a blind hit marked the old owner and left the new one
    //    reporting a stale capability.
    const remembered = this.attributedOwner.get(layer);
    if (remembered) {
      const isOwnRoot = remembered.layer === layer;
      if (remembered.retired || (!includeSelf && isOwnRoot)) {
        this.attributedOwner.delete(layer);
      } else if (this.confirmsOwnership(remembered, layer)) {
        remembered.markContentDirty();
        return true;
      } else {
        // Stale: never steer the mark from it, but the old owner is still a
        // candidate for "the content I held changed" — if the leaf really
        // moved, the old tree lost a child; if it never was there the extra
        // mark only costs one re-audit. The direct scan below then finds the
        // surface that holds the leaf now.
        remembered.markContentDirty();
        this.attributedOwner.delete(layer);
      }
    }
    // 4. Direct membership: O(surfaces) `hasLayer` lookups, which Leaflet
    //    answers with a stamp test — the cheap scan stays, the tree walk it
    //    used to fall back to does not.
    for (const surface of this.surfaceIndex.values()) {
      // Retired surfaces never stay in `surfaces`: `unregisterEntry` destroys
      // the face and deletes it from the map in the same synchronous step, and

      if (!includeSelf && surface.layer === layer) continue;
      if (!this.confirmsOwnership(surface, layer)) continue;
      surface.markContentDirty();
      this.attributedOwner.set(layer, surface);
      claimed = true;
    }
    if (claimed) return true;
    // A registered layer's own hide/show is map membership, not content: the
    // `includeSelf: false` contract exists so a visibility toggle does not
    // pay a full sweep. Its parent-tree case (a registered layer nested inside
    // another registered tree) is already answered by the direct scan above;
    // nothing the tree walk used to find is left here.
    if (!includeSelf && direct) return false;
    // 5. No evidence at all (a third-party tree, a nested group): mark every
    //    live surface that actually carries a tree and let the pass re-audit
    //    each once. This is the O(surfaces)-marks counterpart of the removed
    //    per-surface tree scan. Declaration-derived surfaces (canvas / color,
    //    `layer === null`) have no tree whose change could move a capability.
    for (const surface of this.surfaceIndex.values()) {
      if (surface.retired || !surface.layer) continue;
      if (!includeSelf && surface.layer === layer) continue;
      surface.markContentDirty();
      claimed = true;
    }
    return claimed;
  }

  /** Whether `surface` provably still owns `layer`, in O(1).
   *
   *  Two facts are cheap enough to re-check on every attributed event: the
   *  layer IS the surface's own root (identity), and the surface root holds it
   *  as a DIRECT child (`hasLayer` is a stamp lookup in Leaflet, not a tree
   *  walk). A nested leaf cannot be confirmed in O(1); the caller falls back
   *  to the all-surface mark, which is the conservative answer — a stale
   *  attribution is what leaves the real owner reporting a capability the tree
   *  no longer supports, the failure this confirmation exists to prevent. */
  private confirmsOwnership(surface: LayerSurface, layer: L.Layer): boolean {
    if (surface.layer === layer) return true;
    const host = surface.layer as L.LayerGroup | null;
    if (!host || typeof host.hasLayer !== "function") return false;
    try {
      return host.hasLayer(layer);
    } catch {
      // A hostile third-party role: "cannot confirm" is the answer.
      return false;
    }
  }

  /** The id → surface direction as a read-only view — the controller's legacy
   *  `surfaces` field, kept for the tests and the capability reads that walk
   *  it. Every write goes through `surfaceIndex` (register / delete / clear),
   *  so the layer-stamp reverse edge is updated in the same step; mutating
   *  this view directly would desynchronise the pair. */
  get surfaces(): ReadonlyMap<string, LayerSurface> {
    return this.surfaceIndex.byId;
  }

  /** Ordered layers (read-only view; always reflects the registry). */
  get layers(): readonly LayerInfo[] {
    return this.layerRegistry.layers;
  }
  /** The folder layout read view (read-only; derived from the order doc). */
  get folderView(): FolderView {
    return this.folderViewValue;
  }
  /** Read the persisted doc: the saved record merged over the default built
   *  from CONF.data declaration order when it exists, else the default. An
   *  unknown/incomplete shape is DROPPED (loadOrderDoc returns null) and the
   *  default is used — no version, no migrate, no error. */
  private readOrderDoc(): OrderDoc {
    const saved = loadOrderDoc(this.map);
    const defaults = defaultDoc(this.declarations);
    return saved ? mergeOrderDocs(saved, defaults) : defaults;
  }

  /** Persist the doc as a bare record (raw JSON, no version). */
  private persistOrderDoc(): void {
    saveOrderDoc(this.map, this.orderDoc);
  }

  /** The single filter-write funnel. The filter store hands back a whole new
   *  FilterRecord; the order doc is the only persisted intent home, so the
   *  write goes through applyCommand (the same funnel as reorder/rename) and the
   *  layer's content revision moves once. No filter module calls storage. */
  private writeFilterDoc(filters: FilterRecord | undefined, layerId: string): void {
    const next: OrderDoc = { ...this.orderDoc, filters };
    this.applyCommand({
      type: COMMAND_TYPES.FILTER_WRITE,
      doc: next,
      opts: { persist: true },
    });
    this.dataChanged(layerId);
  }

  /** The single resolve: rows/entries/z from one resolveView call (design note: rows, entries and z come from one single resolveView call
   *  single-source). The UI + the registry read from it; the layout mirror is
   *  only for the legacy folder-metadata reads. */
  /** The panel's view of the order: the LAST derived projection (rows/entries/z).
   *  Never recomputed here — applyCommand owns the projection, so a reader cannot
   *  see a stale row next to a fresh z. */
  orderView(): OrderView {
    return this.lastView;
  }

  /** Dispatch one validated command. applyOrder, the intent stamp and the
   *  single order-doc write live in command/command.ts; this method only wires
   *  the controller's ports, so control-side callers cannot bypass validation
   *  or add a second apply funnel. */
  /** Public only as query/api.ts's forwardDispatch target: the one write
   *  funnel stays here, no caller gains a second apply path. */
  applyCommand(cmd: Command): void {
    const apply = (next: Command): void => {
      dispatchCommand(next, {
        current: this.orderDoc,
        layers: this.layerRegistry.layers,
        assign: doc => {
          this.orderDoc = doc;
        },
        commit: view => {
          this.lastView = view;
          this.folderViewValue = view.folderView;
          // The doc apply is the single order/layout write funnel: any successful
          // apply changes the entries the role aggregates fold over, so bump once
          // here instead of asking every caller to remember it.
          this.ui?.bumpPanelVersion();
        },
        normalizeGroups: z => this.layerRegistry.normalizeGroups(z),
        persist: () => this.persistOrderDoc(),
        nextViewVersion: () => ++this.viewVersion,
        hasViewChangedListeners: () =>
          this.events.hasListeners(EVENTS.LAYER_VIEW_CHANGED),
        rebuild: version => this.rebuildPublicView(version),
        publish: (version, hints) => {
          publish(this.events, EVENTS.LAYER_VIEW_CHANGE, {
            kind: ORIGIN_KIND.PROGRAMMATIC,
            via: PROGRAMMATIC_VIA.SELF,
          });
          if (this.events.hasListeners(EVENTS.LAYER_VIEW_CHANGED)) {
            publish(
              this.events,
              EVENTS.LAYER_VIEW_CHANGED,
              { version, changes: hints },
              { kind: ORIGIN_KIND.PROGRAMMATIC, via: PROGRAMMATIC_VIA.SELF },
            );
          }
        },
      });
    };
    forwardDispatch(cmd, { applyCommand: apply });
  }

  /** Build the one public projection from the facade result already stored in
   *  `lastView`. No resolve call, no DOM, no second row order: `order` is the
   *  facade's own index and `path` walks the doc parent chain through names
   *  taken from that same result. */
  private rebuildPublicView(version: number): void {
    const roles: readonly LayerRole[] = [ROLE.OVERLAY, ROLE.BASE];
    const nameByKey = new Map<string, string>();
    for (const role of roles) {
      for (const row of this.lastView.rows[role]) {
        const id = row.key.startsWith(NODE_KEY_PREFIX.LAYER)
          ? row.key.slice(NODE_KEY_PREFIX.LAYER.length)
          : undefined;
        const info = id === undefined ? undefined : this.layerRegistry.get(id);
        nameByKey.set(row.key, info?.name ?? row.name ?? "");
      }
    }
    const rows: LayerViewRow[] = [];
    const byId = new Map<string, LayerViewRow>();
    let order = 0;
    for (const role of roles) {
      for (const row of this.lastView.rows[role]) {
        const id = row.key.startsWith(NODE_KEY_PREFIX.LAYER)
          ? row.key.slice(NODE_KEY_PREFIX.LAYER.length)
          : undefined;
        const info = id === undefined ? undefined : this.layerRegistry.get(id);
        const parentKey = this.orderDoc.nodes[row.key]?.parent ?? null;
        const path: string[] = [];
        const seen = new Set<string>([row.key]);
        let cursor = parentKey;
        while (cursor !== null && !seen.has(cursor)) {
          seen.add(cursor);
          const name = nameByKey.get(cursor);
          if (name !== undefined) path.unshift(name);
          cursor = this.orderDoc.nodes[cursor]?.parent ?? null;
        }
        const projected: LayerViewRow = {
          key: row.key,
          ...(id === undefined ? {} : { id }),
          kind: row.kind,
          name: nameByKey.get(row.key) ?? "",
          role,
          parentKey,
          path,
          order: order++,
          ...(info === undefined ? {} : { authorName: info.authorName }),
        };
        rows.push(projected);
        if (id !== undefined) byId.set(id, projected);
      }
    }
    this.layerRowById = byId;
    this.publicView = { rows: Object.freeze(rows), version };
  }

  /** The public read-only view snapshot. Same object until the next applyCommand. */
  view(): LayerView {
    return this.publicView;
  }

  /** Narrow lookup by id; null when the id is not registered. */
  getLayer(id: string): LayerViewLayer | null {
    const info = this.queryEntry(id);
    if (!info) return null;
    const row = this.layerRowById.get(id);
    return {
      id: info.id,
      kind: info.kind,
      name: info.name,
      role: info.role,
      [AUTHOR_NAME_KEY]: info.authorName,
      parentKey: row?.parentKey ?? null,
      path: row?.path ?? [],
    };
  }

  /** The single public visibility write. `visible` omitted toggles the stored
   *  intent. A REVEAL `uiIntent` only drives panel UI (expand / scroll /
   *  brief highlight); it is never persisted or published, and core still
   *  validates the id before any UI work happens. */
  dispatch(command: LayerVisibilityCommand): boolean {
    if (command.kind !== "visibility") return false;
    // Reveal is a panel gesture on a member row; a transient paint has no row.
    if (command.uiIntent === UI_INTENT.REVEAL && this.queryEntry(command.id)) {
      if (this.ui) revealLayer(this.ui, command.id);
    }
    const visible = command.visible ?? !this.intentVisible(command.id);
    return this.setVisibleCore(command.id, visible);
  }

  /** The public UI-only reveal: keep the stored visibility exactly as it is. */
  reveal(id: string): boolean {
    return this.dispatch({
      kind: "visibility",
      id,
      visible: this.intentVisible(id),
      uiIntent: UI_INTENT.REVEAL,
    });
  }

  /** Apply a folder-structure move (reorderFolder / moveLayerToFolder /
   *  moveLayerToRootAt): the doc is the write, the derived state follows,
   *  and the z pricing pass runs last (mirrors commitReorder's local-commit
   *  rule). */
  private commitFolderMove(next: OrderDoc, persist = true): void {
    this.applyCommand({
      type: COMMAND_TYPES.FOLDER_MOVE,
      doc: next,
      opts: { persist },
    });
    this.enforceOrder();
    if (this.ui) this.ui.rebuildAfterLayoutChange();
  }

  /** The display name of the folder a layer currently belongs to (from the
   *  layout's member assignment), or null when the layer is at role root. */
  folderNameOf(layerId: string): string | null {
    const layerInfo = this.layerRegistry.get(layerId);
    if (!layerInfo) return null;
    const folder = folderOf(this.folderViewValue, layerInfo);
    if (!folder) return null;
    const key = normalizeFolderName(folder);
    return this.folderViewValue.folders.find(f => f.key === key)?.name ?? folder;
  }

  /** The stable key of the folder a layer belongs to, or null at root. Every
   *  move takes a key, never a display name: after a rename the two diverge and
   *  a name-keyed move would materialise a second folder under the new name. */
  folderKeyOf(layerId: string): string | null {
    const layerInfo = this.layerRegistry.get(layerId);
    if (!layerInfo) return null;
    const folder = folderOf(this.folderViewValue, layerInfo);
    return folder ? normalizeFolderName(folder) : null;
  }

  // LayerAPI contract: createLayers / createCanvas delegate to the factory.
  createLayers(opts: CreateLayersOpts): CreateLayersAPI {
    return this.factory.createLayers(opts);
  }

  createCanvas(opts: CreateCanvasOpts): CreateCanvasAPI {
    return this.factory.createCanvas(opts);
  }

  createColor(opts: CreateColorOpts): CreateColorAPI {
    return this.factory.createColor(opts);
  }

  /** True while any registered layer that *declares a Leaflet carrier* is
   *  still unresolved (`layer === null`).
   *
   *  Explicit no-carrier entries — `kind` canvas / solid / custom — are not
   *  "unresolved": they never had a layer to find. Narrowing this predicate
   *  stops those rows from keeping the folium-script-phase enforceOrder loop
   *  alive forever.
   *
   *  During the initial folium script phase any layeradd may make a registered
   *  layer resolvable, so unrelated adds must keep triggering enforceOrder. */
  private hasUnresolvedLayers(): boolean {
    return this.domain.hasUnresolvedLayers();
  }

  // Order-domain forward: re-apply the persisted order document so the
  // registry follows the persisted ranks.
  loadSavedOrder() {
    // The doc is the single order source (read at boot in readOrderDoc); the
    // old savedOrder string[] protocol is gone. Re-apply the doc so the
    // registry follows the persisted ranks (a no-op on an already-synced doc).
    this.applyCommand({
      type: COMMAND_TYPES.REAPPLY,
      doc: this.orderDoc,
      opts: { persist: false, force: true },
    });
  }

  saveOrder() {
    // The doc is the single order source. The registry is a derived cache, so
    // a raw registry reorder never writes back into the doc; every real order
    // change goes through applyCommand with its own command. This hook remains as
    // a commit step for callers that expect a save boundary (it re-applies the
    // current doc without changing ranks and without a fresh write).
    this.applyCommand({
      type: COMMAND_TYPES.REAPPLY,
      doc: this.orderDoc,
      opts: { persist: false, force: true },
    });
  }

  replaySavedOrder() {
    // The tree is the single order source: re-derive the registry from the
    // doc (force so an unchanged doc still re-applies the ranks a prior
    // user reorder may have drifted from).
    this.applyCommand({
      type: COMMAND_TYPES.REAPPLY,
      doc: this.orderDoc,
      opts: { persist: false, force: true },
    });
  }

  /** The single replay entry for every stored dimension of one layer.
   *  Both registration paths — construction-seeded (A) and layeradd /
   *  registerLayer (B) — route through here, so a new dimension has exactly
   *  one replay site and neither path can drift (replay convergence). Fixed order:
   *  projection (visible/opacity/zoomRange) → name → order → style dims →
   *  filter, because filter's hidden class depends on the DOM the style pass
   *  paints and order depends on the registry entry existing. Idempotent:
   *  the attach sequence and a repeat layeradd may run this more than once.
   *  The projection batch is returned (not published) so the caller can
   *  settle its own rows/counts before announcing — same contract as
   *  applyIntentState. */
  replayStoredState(id: string): ProjectionBatch {
    const moved = this.ui?.applyIntentState(id) ?? [];
    this.replayFilter(id);
    return moved;
  }

  /** Replay every registered layer's stored state — the A-path (attach) sweep.
   *  Construction-seeded layers never pass through registerLayer or layeradd,
   *  so the initial registry is routed through this once. Keeps the full-sweep
   *  semantics of applyIntentState() (projection-all, name over the intent store,
   *  full order replay, declared fill/border replay) and adds the per-layer
   *  filter replay that would otherwise only reach seed layers via a separate
   *  pass. Returns the combined projection batch for the caller's notify. */
  replayStoredStateAll(): ProjectionBatch {
    // this.ui is always set before the attach sweep runs (lifecycle.ts calls
    // replayStoredStateAll after ui exists); the ?? [] is a defensive read.
    // unreachable: the null side of this.ui?.applyIntentState() cannot run.
    /* v8 ignore next */
    const moved = this.ui?.applyIntentState() ?? [];
    for (const layerInfo of this.layerRegistry.items) {
      this.replayFilter(layerInfo.id);
    }
    return moved;
  }

  // ==================== Public API Methods ====================

  /** Get the geometry type of a registered layer.
   *  @param {string} id - Layer ID set when calling registerLayer().
   *  @returns {string|null} "point" | "line" | "polygon" | "base" | null
   *
   *  Snapshot contract: `layerInfo.type` is a snapshot of the surface's
   *  probe result and this method is its single writer. The controller never
   *  calls `getGeometryType` directly — that probe lives on the surface. */
  getLayerType(id: string): string | null {
    const layerInfo = this.layerRegistry.get(id);
    if (!layerInfo) return null;
    if (layerInfo.role === ROLE.BASE) {
      layerInfo.type = ROLE.BASE;
      return ROLE.BASE;
    }
    if (layerInfo.iconSvg) {
      layerInfo.type = GEOM_TYPE.CUSTOM;
      return GEOM_TYPE.CUSTOM;
    }
    const surface = this.surfaceIndex.get(id);
    if (!surface) return layerInfo.type;
    const gtype = surface.geometryType();
    layerInfo.type = gtype;
    return gtype;
  }

  /** Drop a registered layer's cached geometry type. Both the surface's
   *  internal cache and the controller's snapshot are cleared; the next
   *  `getLayerType` re-probes through the surface. Unknown ids are no-ops. */
  invalidateType(id: string): void {
    const surface = this.surfaceIndex.get(id);
    const layerInfo = this.layerRegistry.get(id);
    // Content structure changed (feature add/remove/clear): the count cache
    // must recompute on the next read. invalidateType is the factory's
    // content-change path, so this is the single source of count invalidation
    // for structural changes.
    this.dataChanged(id);
    surface?.invalidate();
    if (layerInfo) layerInfo.type = null;
    // A destroyed manager must not schedule, whatever the id: check this
    // before the unknown-id no-op so a late caller in the teardown window is
    // stopped even for an id that still resolves, and so the guard is the one
    // reachable short-circuit after `destroy()` has emptied the tables.
    // The debounced pass coalesces calls.
    if (this.isDestroyed) return;
    // Unknown id: nothing was marked and nothing can recover, so there is no
    // reason to queue an ordering pass that would only reprice.
    if (!surface && !layerInfo) return;
    this.debouncedEnforce();
  }

  /**
   * Get all registered layers of a given geometry type.
   */
  getLayersByType(
    type: string,
  ): Array<{ id: string; name: string; layer: L.Layer | null }> {
    return this.layers
      .filter(l => this.getLayerType(l.id) === type)
      .map(l => ({ id: l.id, name: l.name, layer: this.findLayer(l) }));
  }

  /** Return the number of geometric features in a registered layer.
   *  Third-party provider wins (Canvas layers need this). Fallback uses walkLeaf.
   *  `null` when the id is not registered; `undefined` when the layer exists
   *  but cannot be meaningfully counted (Canvas without provider, base tile
   *  layers, or unknown non-container layers).
   *  @param {string} id - Layer id.
   *  @returns {number|null|undefined} Feature count, `null` = id not found,
   *   `undefined` = id exists but has no countable features. */
  getFeatureCount(id: string): number | null | undefined {
    const layerInfo = this.queryEntry(id);
    if (!layerInfo) return null;
    if (layerInfo.role === ROLE.BASE) return undefined;
    // Count cache: one walk per (layer, content version). A style-only
    // repaint calls getFeatureCount again with the same dataVersion, so the
    // cached count is returned without re-walking the layer tree. The cache
    // is keyed by layerId and validated against the layer's content version
    // (`countDataVersion`), which only content changes bump.
    const dataVersion = revisionStore.get(`${NODE_KEY_PREFIX.LAYER}${id}`);
    const cached = this.countCache.get(id);
    if (cached?.dataVersion === dataVersion) return cached.count;
    const count = this.computeFeatureCount(id, layerInfo);
    // Cache only a real number. An undefined/null count means the layer had
    // no meaningful count at this moment (content not loaded, no provider,
    // not a group) — caching it would make a premature read sticky and the
    // row would keep "no count" after the content arrives without a version
    // bump. Those reads stay uncached and recompute on each call.
    if (typeof count === "number") this.countCache.set(id, { count, dataVersion });
    return count;
  }

  /** Compute a layer's feature count without the cache. Third-party provider
   *  wins (Canvas layers need this); the fallback walks the layer tree. */
  private computeFeatureCount(
    id: string,
    layerInfo: LayerInfo,
  ): number | null | undefined {
    // 1. Third-party provider (Canvas layers must supply this).
    const provider = layerInfo.featureCountProvider;
    if (typeof provider === "function") {
      try {
        const v = provider();
        if (typeof v === "number") return v;
      } catch (err) {
        // Provider threw (e.g. canvas in a failing state). Log so the failure
        // is visible rather than silently returning a stale 0-count. For
        // Canvas/unknown layers the walkLeaf fallback is a no-op anyway
        // (returns undefined), so this is a defensive fallback, not a real path.
        this.log.error(`featureCountProvider threw for "${id}":`, err);
      }
    }
    // 2. Fallback via walkLeaf — only valid for feature containers.
    const layer = this.findLayer(layerInfo);
    if (!layer) return undefined;
    if (isGroupLike(layer)) return countFeatureGeometry(layer);
    // 3. Canvas or unknown non-container → no meaningful count.
    return undefined;
  }

  /** Bump a layer's content version so the count cache recomputes on the
   *  next read. Single source of count invalidation: content changes call
   *  this, style changes never do. */
  dataChanged(id: string): void {
    revisionStore.bump(`${NODE_KEY_PREFIX.LAYER}${id}`);
    publish(
      this.events,
      EVENTS.LAYER_ITEM_CONTENT_CHANGE,
      { id },
      { kind: ORIGIN_KIND.PROGRAMMATIC, via: PROGRAMMATIC_VIA.REFRESH },
    );
  }

  /** Drop a layer's count-cache state on unregister. Without this the two
   *  count maps grow unboundedly in a long session that adds and removes
   *  layers. Single point of cache removal: unregisterLayer calls this and
   *  nothing else deletes the entries. */
  private forgetCount(id: string): void {
    this.countCache.delete(id);
    revisionStore.delete(`${NODE_KEY_PREFIX.LAYER}${id}`);
  }

  /** Notify subscribers that a layer's feature count may have changed.
   *  Public API for third-party providers (e.g. Canvas layers whose data
   *  updates independently of LayerController) to trigger an incremental
   *  panel refresh without a full re-render.  Publishes
   *  EVENTS.LAYER_ITEM_COUNT_CHANGE; LayerControl subscribes to it and
   *  refreshes the single affected row via onLayerItemCountChange.
   *  Base layers are suppressed (their counts are null anyway). Unknown ids
   *  are emitted defensively so the bus contract stays uniform; the
   *  subscriber simply finds no row to update and becomes a no-op.
   *
   *  Emit-only: geometry-type invalidation is the content-change path's job
   *  (LayerFactory invalidates on add/remove/clear). A caller that mutates
   *  geometry without going through the factory must invalidateType itself
   *  before emitting; the factory path stays single-invalidation.
   *  @param {string} id - Layer id. */
  refreshCount(id: string) {
    if (this.layerRegistry.get(id)?.role === ROLE.BASE) return;
    // Provider-driven data change: the count cache must recompute on the
    // next read. Same single-source rule as invalidateType — content change
    // only, never a style change.
    // Publish only the legacy notification; the one subscriber is the sole
    // route into dataChanged, so a refreshCount is exactly one bump / one
    // content event. PR2 retires the legacy event and calls the funnel directly.
    // Settled: one consumer throwing must not keep the other count listeners
    // (the row repaint, the fill ramp) from seeing the final geometry.
    publish(
      this.events,
      EVENTS.LAYER_ITEM_COUNT_CHANGE,
      { id },
      { kind: ORIGIN_KIND.PROGRAMMATIC, via: PROGRAMMATIC_VIA.REFRESH },
    );
  }

  /** Re-derive every DOM-structure dimension of the panel from the registry.
   *
   *  The derived state (role tri-state / role count, folder row counts, tree
   *  connectors) is written once at attach or at render time and then left
   *  alone, while the registry can mutate at runtime (a late registration, a
   *  delete). This is the single invalidation point that re-reads the
   *  registry for every such dimension. It is deliberately full-panel (the
   *  cost is the same order as the derive phase of rebuildList, and it skips
   *  the DOM rebuild) — a per-role or per-row optimization is a later step.
   *
   *  The order matters: counts and connectors read the same folder layout, and
   *  LAYER_ROLE_COUNT_CHANGED is published once per affected role after the
   *  DOM is already consistent, so a subscriber that listens for it (the
   *  toggle-all repaint) always reads current numbers.
   */
  invalidateDerived(operation: SettledOperation, roles: Iterable<string> = []): void {
    if (this.isDestroyed || !this.map?.getContainer()) return;
    const ui = this.ui;
    if (!ui) return;
    // 1. Role headers: tri-state checkbox + count column + folder rows.
    ui.syncToggleAll(ROLE.OVERLAY);
    ui.syncToggleAll(ROLE.BASE);
    // 2. Every layer row's count column (a layer count may have shifted).
    ui.refreshAllCounts();
    // 3. The tree connectors: a member may have become / stopped being the
    //    last of its branch.
    ui.refreshTreeConnectors();
    // 4. One notification per role the caller touched, deduplicated. The roles
    //    come from the caller, not from the registry: the retiring layer is
    //    already gone from it, so re-deriving the set here would announce a
    //    role whose count did not move and stay silent about the one that just
    //    did (dropping the last base layer would notify overlay). A subscriber
    //    that re-places a menu or repaints a row reads the consistent DOM.
    for (const role of new Set(roles)) {
      operation.emit(
        EVENTS.LAYER_ROLE_COUNT_CHANGED,
        { role },
        { kind: ORIGIN_KIND.SYSTEM, via: SYSTEM_VIA.TEARDOWN },
      );
    }
  }

  findLayer(idOrInfo: string | LayerInfo): L.Layer | null {
    return this.domain.findLayer(idOrInfo);
  }

  forEachLeaf(id: string, fn: (layer: L.Layer) => void) {
    const layer = this.findLayer(id);
    if (layer) walkLeaf(layer, fn);
  }

  /**
   * Read-only traversal of a registered layer's point markers — the lazy twin
   * of {@link extractPoints}: same filter (label-aware leaves skipped, markers
   * and circle markers carrying a feature only, de-duplicated by Leaflet
   * stamp), but no per-point `{lat, lng, marker}` allocation and no
   * `getLatLng` call. Callers that only need the marker (field scans, snapshot
   * probes) use this; `extractPoints` stays for callers that need coordinates.
   * @param {string} id - Layer ID.
   * @param {(marker: L.Marker | L.CircleMarker) => void} fn - Per-marker callback.
   */
  forEachPoint(id: string, fn: (marker: L.Marker | L.CircleMarker) => void): void {
    // Transient paints are outside the public point surface: their markers
    // belong to the owner's preview, not to field scans.
    if (!this.queryEntry(id)) return;
    const seen = new Set();
    this.forEachLeaf(id, (l: L.Layer) => {
      if ((l as LabelAwareLayer).isLabel) return;
      if (!(l instanceof L.Marker || l instanceof L.CircleMarker)) return;
      if (!l.feature) return;
      const stamp = L.stamp(l);
      if (seen.has(stamp)) return;
      seen.add(stamp);
      fn(l);
    });
  }

  /**
   * Extract all point markers from a registered layer by id.
   * @param {string} id - Layer ID.
   */
  extractPoints(
    id: string,
  ): Array<{ lat: number; lng: number; marker: L.Marker | L.CircleMarker }> {
    const pts: Array<{ lat: number; lng: number; marker: L.Marker | L.CircleMarker }> =
      [];
    this.forEachPoint(id, marker => {
      const ll = marker.getLatLng();
      pts.push({ lat: ll.lat, lng: ll.lng, marker });
    });
    return pts;
  }

  /** Read one layer's current effective style through the dimension
   *  registry — the single source of truth the style panel already
   *  publishes. Aggregates every dimension's `value()` reader; never a
   *  second walk, never a copy of the colour-reading logic.
   *
   *  Boundary:
   *  - Unregistered id → `null` (mirrors setVisible / getFeatureCount
   *    for an unknown id).
   *  - No-capability dimension → absent field + provenance "none"
   *    (the surface cannot carry it, so the value is not reported).
   *  - Delegated layer (Heatmap/Measure declare styleProvider) → the
   *    provider's values are merged in under the same fill / border /
   *    label keys so a host reads one shape regardless of owner.
   *
   *  Before attach (`this.ui` null) the panel has not been wired, so
   *  this returns null — callers that need a snapshot before the panel
   *  is ready should wait for the control's attach.
   *
   *  @public Host-visible LayerAPI read surface (registered on LayerAPI). */
  getStyle(id: string): LayerStyleSnapshot | null {
    if (!this.ui) return null;
    const layerInfo = this.queryEntry(id);
    if (!layerInfo) return null;
    const ui = this.ui;
    // unreachable: prov() keys come from DIM_ORDER; getDimension always finds a match.
    /* v8 ignore start */
    const prov = (key: string): StyleProvenance => {
      const dim = getDimension(key);
      if (!dim) return STYLE_PROVENANCE.NONE;
      if (!dim.gate(ui, id)) return STYLE_PROVENANCE.NONE;
      const src = dim.valueSource?.(ui, id);
      if (src === STYLE_PROVENANCE.INTENT) return STYLE_PROVENANCE.INTENT;
      if (src === STYLE_PROVENANCE.AUTHOR) return STYLE_PROVENANCE.AUTHOR;
      return STYLE_PROVENANCE.DECLARED;
    };
    const snapshot: LayerStyleSnapshot = {
      id,
      ...getStyleSnapshot(ui, id, layerInfo),
      provenance: {},
    };
    // Provenance: walk DIM_ORDER via the same prov() helper. The label
    // content dimension is not in DIM_ORDER — handled below.
    for (const key of DIM_ORDER) {
      snapshot.provenance[key as keyof LayerStyleSnapshot["provenance"]] = prov(key);
    }
    // Label — content dimension, not in DIM_ORDER: the Label role's own
    // paint channel (labelManager), not a layer-role paint dimension, so
    // the registry walk above never reaches it. Provenance still filled
    // via the DIM.LABEL descriptor's valueSource.
    snapshot.provenance.label = prov(DIM.LABEL);
    {
      const label = this.label.getConfig(id);
      if (label) {
        snapshot.label = {
          show: label.show,
          field: label.field,
          color: label.color,
          size: label.size,
          format: label.format,
          collide: label.collide,
        };
      }
    }
    // Delegated style provider (Heatmap/Measure): merge their values under
    // the same keys so a host reads one shape regardless of who owns the
    // paint. The provider wins on its own keys; registry values stay.
    const provider = layerInfo.styleProvider;
    if (typeof provider === "function") {
      try {
        const values = provider() as Record<string, unknown>;
        // Table-driven provider merge (replay convergence on the read side):
        // each entry maps one provider key to its snapshot path and a type
        // guard. A provider adding a key updates this table, not a new if.
        const PROVIDER_KEYS: ReadonlyArray<{
          key: string;
          target: "label" | "border";
          field: string;
          is: (v: unknown) => boolean;
        }> = [
          {
            key: "labelColor",
            target: "label",
            field: "color",
            is: (v): v is string => typeof v === "string",
          },
          {
            key: "labelShow",
            target: "label",
            field: "show",
            is: (v): v is boolean => typeof v === "boolean",
          },
          {
            key: "labelSize",
            target: "label",
            field: "size",
            is: (v): v is number => typeof v === "number",
          },
          {
            key: "labelFormat",
            target: "label",
            field: "format",
            // NumberStyle whitelist (P3-3): the declared format is one of four
            // tokens, not an arbitrary string — a stray value would silently
            // break the label renderer if it slipped through.
            is: (v): v is NumberStyle =>
              v === "auto" || v === "int" || v === "comma" || v === "percent",
          },
          {
            key: "labelCollide",
            target: "label",
            field: "collide",
            is: (v): v is boolean => typeof v === "boolean",
          },
          {
            key: "borderColor",
            target: "border",
            field: "color",
            is: (v): v is string => typeof v === "string",
          },
          {
            key: "borderWeight",
            target: "border",
            field: "weight",
            is: (v): v is number => typeof v === "number",
          },
        ];
        for (const spec of PROVIDER_KEYS) {
          const v = values[spec.key];
          if (!spec.is(v)) continue;
          const cur = snapshot[spec.target] ?? {};
          snapshot[spec.target] = { ...cur, [spec.field]: v } as typeof cur;
        }
      } catch (err) {
        // Provider threw (canvas layer in a bad state) — return the
        // registry values we already have; the delegated panel shows the
        // same fallback.
        this.log.warn(`styleProvider threw for "${id}":`, err);
      }
    }
    return snapshot;
  }

  /* v8 ignore stop */
  /** Broadcast a layer's registry / map-membership change with the id and kind
   *  stamped from the registry entry — LayerController's single emit site, so
   *  every subscriber can filter on the payload instead of re-walking the
   *  registry. Covers register / unregister / reorder / visibility toggle /
   *  late re-attachment: those are all "the map now shows a different set of
   *  layers", which is what the label manager repaints on.
   *
   *  Always routed through the caller's operation: this event has the same
   *  settled fan-out whichever lifecycle entry produced it, so a consumer
   *  cannot truncate the rest of a register/unregister/reorder by throwing. */
  private emitLayerChange(
    id: string,
    kind: LayerKind,
    operation: SettledOperation,
  ): void {
    operation.emitSuperseding(
      EVENTS.LAYER_CHANGE,
      id,
      { id, kind },
      { kind: ORIGIN_KIND.SYSTEM, via: SYSTEM_VIA.TEARDOWN },
    );
  }

  /** Start one settled fan-out for a lifecycle operation. Queue every event the
   *  operation owes, keep local mutations outside the queue, and raise the
   *  first consumer failure once the whole operation has been attempted. */
  private beginOperation(): SettledOperation {
    return new SettledOperation(this.events);
  }

  /** Stop a registration that has already recorded a consumer failure.
   *
   *  The row insert/update event is the registration's first fan-out; once a
   *  consumer has thrown there, the transaction is heading for the factory's
   *  rollback, and no later event may announce it. Without this gate the
   *  projection CHANGE (absorbed from `applyIntentState`) and the registration
   *  CHANGE still went out after the failing notify, so every consumer that
   *  re-reads the registry saw the layer appear and then vanish — the ghost
   *  announcement the rollback exists to prevent. Raising here lets the
   *  factory's catch drop the committed entry and unmount the face. */
  private stopOnFailure(operation: SettledOperation): void {
    // One boolean read on the healthy path; `throwIfFailed` only when doomed.
    if (operation.hasFailure()) operation.throwIfFailed();
  }

  /** Inject the generic filter capability for an ordinary data layer. The
   *  caller-explicit capability (Heatmap/Measure register their own
   *  filterProvider/filterSetter) always wins — registerLayer semantics is
   *  caller-explicit wins. Canvas layers (own rendering/count model) and base
   *  layers are excluded. The closures reference `this` (and the runtime store
   *  through `this.ui`), never a captured ui instance, so an injection before
   *  attach still resolves. Both the bulk seed (constructor data) and the
   *  runtime registerLayer path must reach this one gate, or the ⋮ menu
   *  (isFilterCapable) and the filter panel disagree about a row that
   *  constructor-registered layers can filter.
   *
   *  @param target - The registration target being prepared (raw opts on the
   *    registerLayer path, a LayerInfo on the bulk-seed path). Both carry the
   *    same capability fields, so one duck-typed gate serves both.
   *  @param id - Layer id, captured by the closures.
   */
  private injectGenericFilterCapability(
    target: {
      filterProvider?: (() => LayerFilterModel | null) | null;
      filterSetter?: ((filter: LayerFilter | undefined) => void) | null;
      canvas?: HTMLCanvasElement | null;
      styleSetters?: Record<string, (value: unknown) => void> | null;
      role?: LayerRole;
    },
    id: string,
  ): void {
    if (
      !target.filterProvider &&
      !target.filterSetter &&
      !target.canvas &&
      !target.styleSetters &&
      target.role !== ROLE.BASE
    ) {
      target.filterProvider = () => this.genericFilterModel(id);
      target.filterSetter = (filter: LayerFilter | undefined) =>
        this.queueLayerFilter(id, filter);
      // Eager host registration: the menu must be able to probe presence
      // without opening the panel, so the host exists before first render.
      // The registration itself is a pure map write — no leaf walk, no
      // field scan (lead constraint: eager = zero traversal).
      this.ensureGenericHost(id);
    }
  }
  registerLayer(opts: RegisterLayerOpts): HTMLElement | null {
    if (!opts?.id) throw new Error(this.log.msg(this.T("id_required")));

    // A deleted layer is refused, not erased: the id has left the registry for
    // good, so accepting it again would silently undo the user's delete. Null
    // (not an exception) keeps the caller's rebuild loop alive — throwing here
    // would take down whatever was registering. Interim behavior: the
    // reason is logged rather than returned, until registerLayer grows a
    // RegisterResult union that names "removed".
    // A user-deleted layer is a hidden doc node (the reversible tombstone), not
    // a refused id: re-registering the same id RESTORES the node (un-hides it)
    // below, so the layer returns to its slot rather than being refused.

    // A layer's role is fixed for the id's whole lifetime — it picks the
    // z ladder, the attribution and basemap semantics, and which panel
    // role owns the row. Re-registering with a different role would be a
    // role change, which no code path models: the in-place upsert would
    // strand the row in the old role with a stale role boundary
    // (firstBaseIdx) and a partition invariant broken. Refuse before any
    // mutation — unregister first if the role really must change.
    const existingRole = this.layerRegistry.get(opts.id);
    if (existingRole && opts.role !== undefined && opts.role !== existingRole.role) {
      throw new Error(
        this.log.msg(
          `registerLayer: "${opts.id}" is registered as ${existingRole.role}; re-registering with role "${opts.role}" is a role change. Unregister the layer first, or register it under a new id.`,
        ),
      );
    }

    // A transient layer is a paint above the ladder, not a member: it has no
    // doc node, no panel row, no intent and nothing to persist. Handing it to
    // the member path below would lie to every one of those surfaces, so it is
    // routed out here — after the role gate (the role still fixes its ladder
    // family) and before any capability, doc or UI work.
    const existing = this.layerRegistry.get(opts.id);
    if (opts.transient === true || existing?.transient === true) {
      return this.registerTransientLayer(opts);
    }

    // Inject the generic filter capability for ordinary data layers. The
    // caller-explicit capability (Heatmap/Measure) wins; see the helper.
    this.injectGenericFilterCapability(opts, opts.id);
    // A (re-)registration can carry a different feature set than the one the
    // filter caches were built from: invalidate so the next probe/model
    // rebuilds. Cheap (no walk), and a first registration is a no-op bump
    // against the initial revision 0. Optional-chained: a pre-attach
    // registration (no ui yet) has no cache to invalidate.
    this.ui?.runtimeStore?.bumpDataRevision?.(opts.id);
    const revisionedFeatures = this.ui?.runtimeStore?.getFilterFeatures(opts.id);
    if (revisionedFeatures) invalidateFilterLeafSet(revisionedFeatures.features);

    const { layerInfo, hidden, mutation } = this.domain.registerEntry(
      opts,
      Boolean(this.ui),
    );
    // A layer registered after init can still declare a folder. Reconcile the
    // doc so the row joins that folder (or the role root): the insert is
    // idempotent — a re-registration already in the doc is a no-op, and a
    // late layer's declared folder is materialised on first insert. The
    // derived mirror + registry follow via applyCommand.
    let nextDoc = presentDeclared(
      this.orderDoc,
      layerInfo.id,
      layerInfo.role,
      layerInfo.folder ?? null,
      { base: opts.baseInsert ?? "top" },
    );
    // A re-registration of a user-deleted layer restores the hidden tombstone:
    // the node stays in the tree with hidden:true, and re-registering the same
    // id un-hides it so the layer returns to its original slot.
    // presentDeclared is idempotent (a node already present returns
    // unchanged), so the restore is the explicit step.
    const regKey = layerKeyOf(layerInfo.id);
    if (nextDoc.nodes[regKey]?.hidden) {
      nextDoc = orderRestore(nextDoc, regKey);
    }
    // Re-derive the registry order whenever a layer becomes present: the doc
    // may already hold its slot (a re-registration), and the view z changes
    // with presence. persist only on a real doc mutation; force re-applies
    // the (unchanged) doc so the registry follows the new presence.
    this.applyCommand({
      type: COMMAND_TYPES.DECLARE,
      doc: nextDoc,
      opts: { persist: nextDoc !== this.orderDoc, force: true },
    });
    // The commit token reaches the factory inside `registerEntry`, at the
    // registry write point — the only place that knows the entry exists before
    // `materialize()`/pane work can throw. Nothing to forward from here.

    // If the layer was previously hidden by the user, keep it off the map on
    // re-entry so it isn't silently re-added by runtime re-registration. A
    // canvas-only hidden layer (no Leaflet layer, HIDDEN class carrier) is
    // handled by `applyIntentState` further below, which re-projects the hidden
    // intent and writes the carrier through the executor's single write path.
    if (!hidden && opts.layer && !this.map.hasLayer(opts.layer)) {
      this.map.addLayer(opts.layer);
    }

    const container = this.uiContainer;
    if (!container) {
      this.pendingRegistrations.push(layerInfo);
      this.debouncedEnforce();
      return null;
    }

    const operation = this.beginOperation();
    if (this.ui) {
      if (mutation.kind === "insert") {
        // New row: the row is inserted by the LAYER_ITEM_ADDED listener; the
        // stored-state projection is left to the single applyIntentState below,
        // so the registration entry holds the delta and can announce it after
        // the row, the count and the order are all settled.
        operation.emit(
          EVENTS.LAYER_ITEM_ADDED,
          { id: opts.id },
          { kind: ORIGIN_KIND.PROGRAMMATIC, via: PROGRAMMATIC_VIA.INIT },
        );
      } else {
        // Re-registration is how the API says "this layer's content changed",
        // so the row's cached field list and resolved field are both stale.
        operation.emit(
          EVENTS.LAYER_ITEM_UPDATED,
          { id: opts.id },
          { kind: ORIGIN_KIND.PROGRAMMATIC, via: PROGRAMMATIC_VIA.REFRESH },
        );
      }
      // The row insert/update above is this registration's first fan-out: a
      // throw there dooms it, so stop before projecting state or announcing a
      // layer that is about to be rolled back.
      this.stopOnFailure(operation);
      // A stored dimension must be replayed on first registration too. Heatmap
      // and Measure register after LayerControl has attached, so this is the only
      // pass that reaches a late-arriving layer's own visibility, opacity, name
      // and order. On a re-registration it also re-applies opacity onto the fresh
      // layer/canvas object (no-op when the user never changed it).
      // The single replay entry (replay convergence): stored projection + name + order
      // + style dims + filter, in fixed order. Replaces the old two-site
      // applyIntentState(id)+replayFilter(id) pair so a new dimension cannot
      // be added to only one path.
      const moved = this.replayStoredState(opts.id);
      // Incremental: refresh only the new/updated row's cells instead of
      // re-scanning every row (initTypesAndVisibility is a full pass used on
      // attach/fold). Fires after applyIntentState so the row reflects the fresh
      // map state.
      operation.emit(
        EVENTS.LAYER_ITEM_REFRESHED,
        { id: opts.id },
        { kind: ORIGIN_KIND.PROGRAMMATIC, via: PROGRAMMATIC_VIA.REFRESH },
      );
      // The registration changed row structure: the derived state (role
      // count / tri-state / tree connectors) is invalidated through the
      // barrier, which publishes the role-count notification itself after
      // the DOM is consistent. The direct emit is gone — a barrier call and
      // a bare emit would double-notify and the emit would read stale
      // aggregates.
      this.invalidateDerived(operation, [layerInfo.role]);
      // Defer z-order enforcement so batch registration coalesces into one pass.
      this.debouncedEnforce();
      // REFRESHED / GROUP_COUNT consumers can also throw: those failures are
      // recorded in the same operation, and the projection batch below would
      // broadcast a CHANGE for a registration that is already rolling back.
      this.stopOnFailure(operation);
      // The round goes out last — after the row insert, the count sync and the
      // order replay — so a subscriber that re-enters reads the settled panel:
      // full role count, correct row state. The batch carries the entry it ran
      // against, so a retire inside that notify cannot announce for a
      // replacement holding the same id.
      collectDeltas(this.ui, moved, operation);
      // A projection CHANGE consumer can throw too. The registration CHANGE
      // below is the last broadcast that claims "this layer now exists", so a
      // known failure must stop it here rather than after the fact.
      this.stopOnFailure(operation);

      // A subscriber can retire the entry inside that notify: a destroy takes
      // the container and the registry with it, and an unregister leaves the id
      // mapped to a different instance. Either way this registration is over —
      // the registration CHANGE would announce for an entry that no longer
      // exists, and the row lookup below would deref a null container.
      if (this.isRetired(opts.id, layerInfo)) {
        operation.throwIfFailed();
        return null;
      }
    }
    // Registration never writes the saved order: the slot this layer just took
    // is where attach timing put it, not a user order. Only an explicit
    // user reorder (drag, moveLayerUp/Down, bringLayerToFront) snapshots the
    // live order. A layer the user *did* arrange still replays here through
    // insertOverlayAt / applyIntentState above.
    this.emitLayerChange(opts.id, layerInfo.kind, operation);
    // The registration CHANGE can retire this registration the same way the
    // projection notify above can: a destroy takes the container and the
    // registry with it, an unregister or a re-registration with the same id
    // leaves the id mapped to a different instance. The retirement is re-checked
    // after that notify rather than cached before it — a cached node would be
    // handed back after the entry that produced it is gone, and a re-lookup
    // would return another instance's row for the same id.
    if (this.isRetired(opts.id, layerInfo)) {
      operation.throwIfFailed();
      return null;
    }
    // The row lookup uses the container captured before any notify. A teardown
    // in the notify above empties that node's content (`destroy` clears
    // innerHTML), so the lookup returns null the same way a re-read would —
    // without needing a branch that can never be taken.
    operation.throwIfFailed();
    return container.querySelector(`[${CONST.DATA.LAYER_ID}="${CSS.escape(opts.id)}"]`);
  }

  /** Register a transient layer: a paint above the ladder, not a member.
   *
   *  Everything a member registration owes the panel and the persisted order
   *  is skipped — no row, no doc slot, no intent, no event, no storage write,
   *  no filter capability. What remains is the ledger insert (domain), the map
   *  join and the tail pricing, so the paint and Leaflet's native panes land
   *  on the same ladder the members use. The transient's owner holds the
   *  handle; a registration returns no row. */
  private registerTransientLayer(opts: RegisterLayerOpts): null {
    // The domain materializes the face before the map join (Leaflet reads
    // options.pane in map.addLayer and ignores it afterwards). A transient has
    // no hidden intent, so it always joins the map.
    this.domain.registerEntry(opts, false);
    if (opts.layer && !this.map.hasLayer(opts.layer)) this.map.addLayer(opts.layer);
    // Price synchronously: this is a live paint, and the debounced pass would
    // leave it at its birth default for a frame (and move the native panes
    // only later).
    this.enforceOrder();
    return null;
  }

  /** The ordinary-ladder entry behind an id; null for an unknown id or a
   *  transient paint. Every public read that answers "a registered member" —
   *  getLayer, getStyle, getFeatureCount, forEachPoint, setVisibleCore — goes
   *  through here, so a transient entry cannot leak into the public surface it
   *  is deliberately outside of. Internal plumbing (findLayer, retireEntry,
   *  pricing) still resolves transient ids. */
  private queryEntry(id: string): LayerInfo | null {
    const info = this.layerRegistry.get(id);
    return info && !info.transient ? info : null;
  }

  /** Whether the entry a notify was announcing for is gone: the control was
   *  destroyed, the layer was unregistered, or the id now maps to a
   *  replacement. Every entry that keeps working after its own notify asks
   *  this one question, in one place. */
  private isRetired(id: string, entry: LayerInfo): boolean {
    return this.isDestroyed || this.layerRegistry.get(id) !== entry;
  }

  /** The one reorder commit path — registry move, z repricing, persistence,
   *  the panel-order signal and the announcement, in that order, inside one
   *  settled operation. moveLayerUp / moveLayerDown / bringLayerToFront and
   *  the drag drop all funnel through here: each entry resolves the user's
   *  intent into a registry mutation and a no-op verdict, and this method
   *  owns every contract the entrances must share — the event pair, the
   *  identity retirement gate and the exception policy.
   *
   *  `mutate` runs before the operation opens, exactly as the entrances did
   *  on their own: the registry move is a local commit, not a side effect a
   *  subscriber can veto, and a throwing consumer must not find the saved
   *  order disagreeing with the live one. */
  private commitReorder(id: string, item: LayerInfo, mutate: () => void): boolean {
    mutate();
    // Both commit steps are owed writes, not alternatives: the pricing pass
    // and the saved snapshot must each run even when the other throws — a
    // persisted record lagging the in-memory order tree is exactly what the
    // local-commit rule above forbids. `finalize` is the run-all list; its
    // reporter records the second failure only, because the first is the one
    // the caller gets.
    let failureCount = 0;
    const commit = finalize(
      [
        ["price-order", () => this.enforceOrder()],
        ["save-order", () => this.saveOrder()],
      ],
      failure => {
        failureCount += 1;
        if (failureCount > 1) {
          this.log.warn(
            `reorder commit step "${failure.name}" failed after an earlier error`,
            failure.error,
          );
        }
      },
    );
    if (commit.failures.length > 0) {
      const operation = this.beginOperation();
      if (this.uiContainer && this.ui) {
        operation.emit(EVENTS.LAYER_LIST_REBUILD, {
          kind: ORIGIN_KIND.SYSTEM,
          via: SYSTEM_VIA.TEARDOWN,
        });
      }
      try {
        operation.throwIfFailed();
      } catch (syncError) {
        // The commit failure is the one the caller asked about; a panel
        // subscriber failing on top of it is recorded, not substituted.
        this.log.warn("reorder panel sync failed after a commit error", syncError);
      }
      throw commit.failures[0].error;
    }
    const operation = this.beginOperation();
    if (this.uiContainer && this.ui) {
      operation.emit(EVENTS.LAYER_LIST_REBUILD, {
        kind: ORIGIN_KIND.SYSTEM,
        via: SYSTEM_VIA.TEARDOWN,
      });
    }
    // The panel sync above is this operation's own side effect, so it lands
    // before the notify: a subscriber reading the row order out of the panel
    // during the CHANGE sees the order tree that was just made. That same
    // fan-out is where a subscriber can retire what the move announces for —
    // destroying the control or unregistering the layer — so the entry is
    // re-read rather than reused: a swap under the same id would otherwise
    // be announced on top of the order tree it just rendered. A controller
    // with no panel never synced anything and announces as usual.
    if (this.isRetired(id, item)) {
      operation.throwIfFailed();
      return true;
    }
    this.emitLayerChange(id, item.kind, operation);
    operation.throwIfFailed();
    return true;
  }

  /**
   * Bring a registered layer to the front (top of z-order).
   * @param {string} id - Layer ID previously passed to registerLayer().
   */
  bringLayerToFront(id: string) {
    const item = this.layerRegistry.get(id);
    if (!item) return;
    const idx = this.layerRegistry.indexOf(item);
    if (idx <= 0) return;
    if (item?.role === ROLE.BASE) return;
    // The doc is the single source: root index 0 is the top of the overlay
    // section (overlay rows precede base rows in the root ladder).
    const next = orderMoveToIndex(this.orderDoc, layerKeyOf(id), null, 0);
    if (next === this.orderDoc) return;
    this.commitReorder(id, item, () =>
      this.applyCommand({
        type: COMMAND_TYPES.MOVE,
        doc: next,
        opts: { persist: true },
      }),
    );
  }

  /**
   * Land a dragged layer at another layer's slot — the drag-drop counterpart
   * of the move APIs, funneled through the same commit path so a drag
   * publishes the same panel-order signal and layer CHANGE a keyboard or API
   * move does. Both ids are resolved at commit time, not when the gesture
   * started: the dragged layer keeps its identity, and the registry is
   * re-read here so an intervening reorder moves what the user actually
   * grabbed.
   * @param {string} id - The dragged layer's ID.
   * @param {string} targetId - The layer whose slot the drop names.
   * @returns {boolean} true if the layer moved, false when either id is
   *   gone, the slots coincide, or the role boundary refuses the move —
   *   always without side effects on false.
   */
  reorderLayer(id: string, targetId: string): boolean {
    const item = this.layerRegistry.get(id);
    const target = this.layerRegistry.get(targetId);
    if (!item || !target) return false;
    const from = this.layerRegistry.indexOf(item);
    const to = this.layerRegistry.indexOf(target);
    // Same slot is a self-drop; any other pairing crosses the role gate,
    // which also owns the bounds check, below.
    if (from === to) return false;
    if (!this.canReorderBetween(from, to)) return false;
    // The doc is the single order source: resolve the target slot on the
    // doc's own parent/rank structure (no re-sync — the registry is a pure
    // derived cache of the doc, so it can never be the writer).
    const targetKey = layerKeyOf(targetId);
    const targetNode = this.orderDoc.nodes[targetKey];
    if (!targetNode) return false;
    const parentKey = targetNode.parent;
    const siblings = orderChildrenOf(this.orderDoc, parentKey);
    const posIndex = siblings.indexOf(targetKey);
    if (posIndex < 0) return false;
    // `moveToIndex` excludes the moved key when computing the sibling list, so
    // the target's ORIGINAL slot index is the correct insertion point for a
    // drop onto the target in both directions (a forward move shifts the
    // target up by one after the detach, and the post-exclusion array has one
    // fewer element — the original index lands the moved node exactly there).
    const index = posIndex;
    const next = orderMoveToIndex(this.orderDoc, layerKeyOf(id), parentKey, index);
    if (next === this.orderDoc) return false;
    return this.commitReorder(id, item, () =>
      this.applyCommand({
        type: COMMAND_TYPES.MOVE,
        doc: next,
        opts: { persist: true },
      }),
    );
  }

  /** Stamp `updatedAt` to now — call after a runtime mutation that does not
   *  re-register (heatmap field change, measure add/edit/remove). */
  touchLayer(id: string): boolean {
    return this.layerRegistry.touch(id);
  }

  /**
   * Set a layer's visibility from outside the panel — the same transition the
   * checkbox performs, including the persisted hidden set, so the choice
   * survives a reload the way a user toggle does.
   *
   * Base layers behave like overlays here: folium paints them as direct map
   * children (`Layer.render` emits `addTo(map)`, with no per-base group
   * wrapper), so hiding one removes it from the map. Neither this path nor the
   * checkbox applies the "only one base at a time" rule — that is decided by
   * the map's base-layer control, not by LayerControl.
   *
   * @param {string} id - Layer ID previously passed to registerLayer().
   * @param {boolean} visible - Show the layer, or hide it.
   * @returns {boolean} true if the layer was found and its visibility was set.
   */
  setVisible(id: string, visible: boolean): boolean {
    return this.dispatch({ kind: "visibility", id, visible, uiIntent: UI_INTENT.NONE });
  }

  private setVisibleCore(id: string, visible: boolean): boolean {
    // Resolve the id up front so an unknown layer — or a transient paint,
    // which has no intent row and no persisted visibility — is reported the
    // same whether or not a panel is attached. A caller must not be told a
    // hide succeeded for an id the panel cannot show.
    if (!this.queryEntry(id)) return false;
    if (!this.ui) {
      // No panel means no row to sync and no hidden-set funnel to write. The
      // hidden set lives on LayerUI, so a success here would be a state change
      // the panel can never show — and `destroy()` clears the registry too, so
      // there is no later attach to replay it. Refuse instead of no-op-ing, or
      // the caller cannot tell a no-panel call from a real hide.
      this.log.warn("setVisible called before the panel is attached; no-op");
      return false;
    }
    return this.ui.applyVisibility(id, visible);
  }

  /**
   * The user's stored visibility choice for a layer id: the persisted intent
   * when the user has set it, else the author's declared default.
   *
   * The panel checkbox reads this; the map reflects the projection's
   * `effectiveShown` (intent ∧ policy), which a policy may suppress below
   * what the intent allows. Callers that want "is it drawn right now" ask
   * the map directly — `map.hasLayer`, `LayerAPI.getLayersByType`, etc.
   *
   * Returns `true` for an unknown id or a pre-attach call — the author's
   * declared default stands until someone records a choice — so a caller
   * that only wants the boolean doesn't have to branch on null.
   */
  intentVisible(id: string): boolean {
    if (!this.layerRegistry.has(id)) return true;
    if (!this.ui) return true;
    return this.ui.intentVisible(id);
  }

  /** Single-source answer to "is this layer visible right now?": the AND of
   *  the six independent factors, each gathered from its own single source,
   *  with the first false one named as the reason. Null for an unregistered id.
   *
   *  The six factors and their single sources:
   *
   *  - declared - the intent fact (user choice, else the author default), from
   *    `intentVisible(id)`. This is the panel checkbox's fact, NOT membership.
   *  - container - the effective container face: on the map AND not carrying
   *    the HIDDEN class (the canvas-only carrier). This is the rendered truth.
   *  - zoom - inside the layer's own min/max zoom, from `paintsAtZoom`.
   *  - opacity - the resolved paint opacity is > 0, from `resolvePaintOpacity`.
   *  - filter - not hidden by the layer's current feature filter, from the
   *    shared `filterLeafSet` cache (never a second walk).
   *  - ancestor - every ancestor group in the chain is expanded (not carrying
   *    the FOLDED class), walked via the parent chain.
   *
   *  `visible` is true only when all six hold; `reason` names the first false
   *  factor in the fixed order declared > container > zoom > opacity > filter >
   *  ancestor (see core/layer/visibility.ts). A feature-level filter hides
   *  individual leaves, so a partially filtered layer is still `visible` here -
   *  the factor is "can any leaf show", not "are all leaves showing".
   *
   *  @internal - LayerControl-private; not on the public LayerAPI.
   */
  visibilityQueryOf(id: string): VisibilityQuery | null {
    if (!this.layerRegistry.has(id)) return null;
    if (!this.ui) return null;
    const layerInfo = this.layerRegistry.get(id);
    if (!layerInfo) return null;
    const layer = this.resolveLayer(layerInfo);

    // declared: the intent fact (user choice or author default).
    const declared = this.intentVisible(id);

    // container: on the map AND not carrying the HIDDEN class. The face may be
    // the layer itself or (canvas-only) its auto pane; read both.
    let container = false;
    if (layer && typeof this.map.hasLayer === "function") {
      const onMap = this.map.hasLayer(layer);
      let face: HTMLElement | null = null;
      const el =
        (layer as { getContainer?: () => HTMLElement | null }).getContainer?.() ?? null;
      if (el) {
        face = el;
      } else {
        const pane = this.map.getPane(`leaflet-${id}`);
        face = pane ?? null;
      }
      const hidden = face ? face.classList.contains(HIDDEN) : false;
      container = onMap && !hidden;
    }

    // filter: "can any leaf show" - a layer with every leaf hidden by its
    // current filter is not visible. Reuses the shared cached features.
    let filterOk = true;
    const features = this.ensureFilterFeatures(id);
    if (features && features.features.length > 0) {
      const filter = this.filterStore.getFilter(id, FILTER_SOURCE.GENERIC);
      if (filter) {
        const hidden = filterLeafSet(features.features, filter, {
          revision: this.ui!.runtimeStore.getDataRevision(id),
        });
        const anyVisible = features.features.some(f => !hidden.has(f.leaf));
        filterOk = anyVisible;
      }
    }

    // ancestor: every ancestor group expanded (not carrying FOLDED). A group
    // row's own visibility gate - folded parent hides the child regardless of
    // its own factors.
    let ancestor = true;
    if (layer) {
      let node: unknown = layer;
      const seen = new Set<unknown>();
      while (node && !seen.has(node)) {
        seen.add(node);
        const el =
          (node as { getContainer?: () => HTMLElement | null }).getContainer?.() ??
          null;
        if (el?.classList.contains(CONST.CLASSES.FOLDED)) {
          ancestor = false;
          break;
        }
        const parent = (node as { __parent?: unknown }).__parent;
        node = parent;
      }
    }

    // zoom: inside the layer's own minZoom/maxZoom (tile-layer gate; vector
    // layers pass by construction). Reuses the shared paintsAtZoom probe.
    const zoom = paintsAtZoom(this.map, layer ?? null);

    // opacity: the resolved opacity is > 0 (a fully transparent layer paints
    // nothing even though it is on the map). The precedence is the shared
    // resolvePaintOpacity rule the style projection and orchestration use:
    // focus, then the user's intent, then the author's foliplus declaration,
    // then the registry default. Skipping the declared hop here made this
    // factor disagree with getStyle() for a declared-but-unmirrored opacity.
    const opacity = resolvePaintOpacity({
      focused: this.ui.focusController.focusingLayerId === id,
      intent: getIntent(this.ui, id, INTENT.OPACITY),
      declared: () => readDeclaredOpacity(layer, id).declared,
      authorDefault: layerInfo.opacity,
    });
    const opacityOk = opacity > 0;

    return resolveVisibility({
      declared,
      container,
      zoom,
      opacity: opacityOk,
      filter: filterOk,
      ancestor,
    });
  }

  /**
   * Unregister and remove a layer from the map and panel.
   *
   * Generic teardown only — it never touches persisted user state. A layer
   * unregistering itself may simply be temporarily empty: HeatmapControl
   * unregisters its canvas when the data goes empty, and nothing about that
   * says the user's stored opacity, zoom range, or hidden state is wanted
   * back at the author default. Erasing stored state is an explicit user
   * action, and it has its own entry point: {@link deleteLayer}.
   *
   * @param {string} id - The layer ID previously passed to registerLayer().
   * @returns {boolean} true if layer was found and removed, false otherwise.
   */
  unregisterLayer(id: string): boolean {
    const transient = this.layerRegistry.get(id)?.transient === true;
    const retired = this.retireEntry(id);
    if (!retired) return false;

    // A transient layer has no doc node, no row, no intent and no persisted
    // value: its teardown is the registry/pane bookkeeping retireEntry already
    // did plus re-pricing the tail it left. No applyCommand, no persistence
    // flush, no retirement announcement — it was never announced as a member.
    if (transient) {
      this.enforceOrder();
      if (retired.error) throw retired.error;
      return true;
    }

    // The layer left the registry: its filter caches are stale and must
    // not answer for a re-registered layer with different data.
    this.filterProbe.delete(id);
    this.filterFeaturesRev.delete(id);
    invalidateFilterLeafSet(this.ui?.runtimeStore?.getFilterFeatures(id)?.features);
    this.hiddenIndex.delete(id);
    this.leafClassCache.invalidate();
    // The count cache must not answer for a re-registered layer either, and
    // a long session of add/remove must not grow the two count maps forever.
    this.forgetCount(id);

    const operation = this.beginOperation();
    // Presence changed (registry dropped the id) but the doc node stays as a
    // tombstone: re-derive the projection so the folder mirror/rows drop the
    // retired member. The doc is unchanged, so persist:false + force:true.
    this.applyCommand({
      type: COMMAND_TYPES.REAPPLY,
      doc: this.orderDoc,
      opts: { persist: false, force: true },
    });
    // Flush before any fan-out: the registry is already updated, and a
    // throwing consumer must not leave the persisted order listing the id.
    this.persistence.flushAll();
    this.announceRetirement(retired.layerInfo, operation);
    // A map-teardown error captured by retireEntry surfaces only after the
    // local ledger (persistence, events) has converged.
    if (retired.error) throw retired.error;
    operation.throwIfFailed();
    return true;
  }

  /** The panel row currently carrying this id, or null. */
  private findRow(id: string): Element | null {
    return (
      this.uiContainer?.querySelector(`[${CONST.DATA.LAYER_ID}="${CSS.escape(id)}"]`) ??
      null
    );
  }

  /** Remove one retired layer's panel row: finalise an in-flight slider edit,
   *  drop the row, and take the role header with it when the role empties.
   *  Split out of `retireEntry` so the teardown lists it as one named step —
   *  inline, this segment was the one a try/catch could silently skip.
   *
   *  Takes the row element, not the id: the registry entry is already gone when
   *  the steps run, so a listener inside `clear-layer-tree` can register the
   *  same id again and mount a second row. Re-querying by id here would delete
   *  the replacement's row; the element captured before the steps is the one
   *  this retirement owns. */
  private retireRow(target: Element | null, layerInfo: LayerInfo): void {
    if (!target) return;
    // Finalise an in-flight user edit before its panel leaves the DOM: the
    // drag value is the user's, not teardown state.
    finishSlidersIn(target);
    target.remove();
    const container = this.uiContainer;
    if (!container) return;
    // Check if the role is now empty and remove the toggle-all row if so.
    const role = layerInfo.role;
    const anchorSel =
      role === ROLE.BASE
        ? `${CONST.SEL.LEAF_ITEM}[${CONST.DATA.LAYER_TYPE}="${ROLE.BASE}"]:not([${CONST.DATA.LAYER_ID}="${CONST.SOLID_BASEMAP_ID}"])`
        : `${CONST.SEL.LEAF_ITEM}:not([${CONST.DATA.LAYER_TYPE}="${ROLE.BASE}"])`;
    // Keep the header while the role still owns a folder key: the
    // empty-folder cleanup button must stay reachable after the last layer
    // goes (hard constraint 1 / builder-4 ④). Only FOLDER keys count — a
    // root-layer entry (`layer:<id>`) in the order mirror is not a folder.
    const roleKeys = (this.folderViewValue.order[role] ?? []).filter(
      key => !key.startsWith(NODE_KEY_PREFIX.LAYER),
    );
    if (!container.querySelector(anchorSel) && roleKeys.length === 0) {
      container
        .querySelector(`.${CONST.CLASSES.TOGGLE_ALL}[${CONST.DATA.ROLE}="${role}"]`)
        ?.remove();
    }
  }

  /** Local retirement as one guaranteed-finalization pass: every throwable
   *  step runs isolated through `finalize` — a map-removal listener, a
   *  `clearLayers` `remove` event, a panel read that throws — and all local
   *  ledgers (drag, map membership, DOM row, cursor, label) converge
   *  before the first failure is handed back. The caller owes persistence and
   *  the retirement events; it rethrows after ITS commits have landed. */
  private retireEntry(id: string): { layerInfo: LayerInfo; error?: unknown } | null {
    const { layerInfo, layer } = this.domain.unregisterEntry(id);
    if (!layerInfo) return null;

    // The row is resolved first and by element: the registry entry is already
    // gone, so a `remove` handler inside `clear-layer-tree` can register this
    // id again and mount a fresh row — a later id lookup would delete the
    // replacement's row and leave the dead one behind.
    let row: Element | null = null;
    // Cursor identity is captured before the rows move, and re-homed after:
    // the removal shifts every later row's index, and the ledger must follow
    // the row it described, not the position. Removing the active row itself
    // clears the cursor and hands the tab stop to the first visible row —
    // the roving contract never lapses.
    let cursor: CursorRef = null;
    const failed = finalize(
      [
        // The hidden Set is a strong reference keyed by id: it must die with
        // the registry entry even on a retireEntry bypass.
        [
          "forget-hidden-set",
          () => {
            this.hiddenIndex.delete(id);
            this.leafClassCache.invalidate();
          },
        ],
        // A drag started with the retiring entry has no future: the source row
        // is about to leave the panel, and a native dragend off a detached
        // source cannot be relied on to bubble back. It is a throwable DOM
        // step like every other one, so it runs inside the pass — a failure
        // here must not skip the row, map or cursor convergence below. The
        // identity check re-reads the entry the registry just returned, so a
        // listener that re-registered the id mid-teardown cannot confuse it.
        [
          "cancel-drag",
          () => {
            const ui = this.ui;
            if (ui?.listPanel?.dragEntry === layerInfo) clearDragState(ui);
          },
        ],
        ["snapshot-row", () => (row = this.findRow(id))],
        [
          "snapshot-cursor",
          () => (cursor = this.ui?.listPanel ? cursorRef(this.ui) : null),
        ],
        [
          "detach-from-map",
          () => {
            if (layer && this.map.hasLayer(layer)) this.map.removeLayer(layer);
          },
        ],
        // A separate step, not part of the detach: `clearLayers()` fires Leaflet
        // `remove` events synchronously, so user code can throw here. Bundled,
        // it would be the one segment inside a step that still short-circuits.
        ["clear-layer-tree", () => layer && this.clearAllLayers(layer)],
        ["retire-row", () => this.retireRow(row, layerInfo)],
        [
          "reconcile-cursor",
          () => {
            if (this.ui?.listPanel) reconcileCursorByIdentity(this.ui, cursor);
          },
        ],
        // Nothing here writes persisted state. The rename and the per-layer
        // intent both survive this teardown, so a component that unregisters an
        // empty layer and registers it again comes back with the name and the
        // settings the user chose. Tear down the label RENDERING state; the
        // label config stays — it is part of that surviving intent (a flush after
        // this point must not erase `layers[id].label` from storage).
        ["unload-label", () => this.label.unloadLayer(id)],
      ],
      // Every failure is reported, not just the one handed to the caller: a
      // second failing step used to be invisible once the first was returned.
      failure => this.log.warn(`retire step "${failure.name}" threw`, failure.error),
    );
    return { layerInfo, error: failed.failures[0]?.error };
  }

  /** Queue the signals one retirement owes, in their established order.
   *  LAYER_CHANGE lands first for consumers that drop the layer off their own
   *  list; LAYER_REMOVED is the teardown signal itself. A user delete routes
   *  through deleteLayer, which owns the same retirement plus the permanent
   *  prune; component-owned clears emit LAYER_DELETED instead.
   *
   *  Every remaining event is gated on the operation's entry identity. A
   *  subscriber can re-register the same id inside an earlier event (most
   *  naturally inside this CHANGE), and can even unregister that replacement
   *  again before the fan-out ends — existence alone cannot tell the old
   *  operation that its retirement was consumed. So `replaced` is marked by
   *  any ITEM_ADDED / ITEM_UPDATED for this id *and* by a live different
   *  entry between events; once marked, no remaining retirement event fires —
   *  `LAYER_REMOVED` in particular promises "this entry left the registry"
   *  and must not be repeated for an id that was re-registered in between.
   *  Returns whether the full retirement was announced (used to gate the
   *  caller's post-announcement housekeeping). */
  private announceRetirement(
    layerInfo: LayerInfo,
    operation: SettledOperation,
  ): boolean {
    const id = layerInfo.id;
    let replaced = false;
    const mark = (payload: { id: string }): void => {
      if (payload.id === id) replaced = true;
    };
    const offAdded = this.events.on(EVENTS.LAYER_ITEM_ADDED, mark, "internal");
    const offUpdated = this.events.on(EVENTS.LAYER_ITEM_UPDATED, mark, "internal");
    try {
      const gate = (): boolean => {
        const current = this.layerRegistry.get(id);
        if (current !== undefined && current !== layerInfo) replaced = true;
        return !replaced && this.layerRegistry.get(id) === undefined;
      };
      // No gate before the first event: retireEntry just removed the entry and
      // nothing has had a chance to re-register it yet. Every subsequent event
      // is gated.
      operation.emit(
        EVENTS.LAYER_ITEM_REMOVED,
        { id },
        { kind: ORIGIN_KIND.SYSTEM, via: SYSTEM_VIA.TEARDOWN },
      );
      if (!gate()) return false;
      // The row was just removed: rescan the role's count so the toggle-all
      // checkbox reflects the removal in the same frame. The barrier owns the
      // notification now (see invalidateDerived); a bare emit here would read
      // aggregates before the removal had settled into the registry.
      this.invalidateDerived(operation, [layerInfo.role]);
      if (!gate()) return false;
      this.emitLayerChange(id, layerInfo.kind, operation);
      if (!gate()) return false;
      operation.emit(
        EVENTS.LAYER_REMOVED,
        { id },
        { kind: ORIGIN_KIND.SYSTEM, via: SYSTEM_VIA.TEARDOWN },
      );
      return true;
    } finally {
      offAdded();
      offUpdated();
    }
  }

  /**
   * Delete a layer: two semantics, dispatched by layer ownership.
   *
   * Component-owned layers (Measure, Heatmap) clear their data — no id is
   * retired, so the component can re-register after redraw. The event bus
   * carries the notification; the component owns the wipe.
   *
   * User-added layers are deleted for good: the order-doc node is marked
   * hidden (orderSuppress), so the registry refuses the id again, and the
   * per-layer stores that key by layer id — the rename, the label config,
   * the intent row — are pruned. Only a user who pointed at a row and chose
   * "delete" knows the layer is gone for good; per-dimension resets drop one
   * provenance marker instead, which is the same guarantee at the dimension
   * level. Deletion is one level deeper still — nothing about generic
   * teardown can say the id is retired.
   *
   * @param {string} id - The layer ID previously passed to registerLayer().
   * @returns {boolean} true if the layer existed, false otherwise.
   */
  /** Freeze a role's entry order when a folder is about to lose its
   *  LAST member. Called from the delete path with the
   *  PRE-removal registry snapshot, so the emptied folder's own branch is part
   *  of the materialised order. Returns true when a freeze was written to
   *  the folder layout (the caller persists it). */

  deleteLayer(id: string): boolean {
    const layerInfo = this.layerRegistry.get(id);
    if (!layerInfo) return false;

    // A transient layer is not a member: there is no stored order, intent or
    // name to delete, so a user delete degrades to a plain unregister. The
    // owner still holds the paint and may re-register the same id.
    if (layerInfo.transient) return this.unregisterLayer(id);

    // Component-owned layers clear their data instead of being retired —
    // MeasureControl and HeatmapControl still own a live handle and need the
    // id to stay registerable for the next draw.
    if (layerInfo.styleSetters) {
      const operation = this.beginOperation();
      // The component's LAYER_DELETED handler wipes its own canvas and its own
      // saved config, and LayerControl prunes what it owns below. Both halves
      // of a clear must erase, or the next draw inherits the half nobody
      // pruned. The operation collects the handler failures, so the cleanup
      // still runs even when an earlier consumer throws.
      operation.emit(
        EVENTS.LAYER_DELETED,
        { id },
        { kind: ORIGIN_KIND.SYSTEM, via: SYSTEM_VIA.TEARDOWN },
      );
      const { intentDropped } = this.domain.deleteEntry(id);
      // A clear drops the previous draw's leaves; keep no strong hidden set.
      this.hiddenIndex.delete(id);
      this.leafClassCache.invalidate();
      // The cleared id stays registerable; drop its doc slot (the doc is the
      // order source) so a re-add lands by baseInsert rather than a stale rank.
      const orderDropped = this.dropOrderSlot(id);
      if (this.ui && (orderDropped || intentDropped)) this.ui.saveState();
      this.persistence.flushAll();
      operation.throwIfFailed();
      return true;
    }

    // The color basemap is also component-owned: clearing it unregisters the
    // surface and resets the fill state so the map returns to the grid empty
    // state. The id stays registerable so the color can be re-picked.
    if (id === CONST.SOLID_BASEMAP_ID) {
      const retired = this.retireEntry(id);
      if (!retired) return false;
      const operation = this.beginOperation();
      this.persistence.flushAll();
      const announced = this.announceRetirement(retired.layerInfo, operation);
      if (this.ui && announced) {
        this.ui.resetSolidBasemap();
        // The base role header's derived state (count / tri-state) is stale
        // now; the barrier re-derives it and publishes the role-count
        // notification itself.
        this.invalidateDerived(operation, [retired.layerInfo.role]);
        operation.emit(EVENTS.LAYER_NO_BASEMAP_CHANGED, {
          kind: ORIGIN_KIND.SYSTEM,
          via: SYSTEM_VIA.TEARDOWN,
        });
      }
      this.persistence.flushAll();
      if (retired.error) throw retired.error;
      operation.throwIfFailed();
      return true;
    }

    // The tree is the single order source: the emptied folder's branch survives
    // the drop by construction (dropLeaf removes only the leaf), so no freeze
    // is owed — the branch stays put for the clean button.
    const retired = this.retireEntry(id);
    if (!retired) return false;

    // The user delete marks the doc node hidden (the reversible tombstone) —
    // the ONLY path that hides a layer node; unregister keeps it as a
    // tombstone so a re-register restores the same slot. The emptied folder's
    // branch survives by construction (no branch is removed here), so the folder
    // stays put for the clean button. The hidden marker IS the deleted id
    // record (no separate removedIds set / removed persistence).
    const key = layerKeyOf(id);
    const nextDoc = orderSuppress(this.orderDoc, key);
    const orderDropped = nextDoc !== this.orderDoc;
    if (nextDoc !== this.orderDoc) {
      this.applyCommand({
        type: COMMAND_TYPES.SUPPRESS,
        doc: nextDoc,
        opts: { persist: true },
      });
    }

    // User delete commits every persistent effect before the public fan-out:
    // once the registry entry is gone a retry cannot re-run the prune, so a
    // throwing consumer must never leave the delete half-applied. The events
    // are queued afterwards and all of them are attempted.
    // retireEntry keeps the label config (a teardown is not a delete); this is
    // the delete, so forget it here — `configEntries` must stop answering for
    // a removed id.
    this.label.destroyLayer(id);

    // Drop every persisted value for this id (stored order + per-layer intent
    // + name rider) through the domain. `saveState` / `saveNamesState` are
    // called only when something actually dropped, so a delete of an untuned
    // layer no longer rewrites the whole `layers` map.
    const { intentDropped, nameCleared } = this.domain.deleteEntry(id, {
      clearName: true,
    });

    if (this.ui) {
      if (orderDropped || intentDropped) this.ui.saveState();
      if (nameCleared) this.ui.saveNamesState();
    }
    this.persistence.flushAll();

    // Drop the layer's generic filter record: a departed layer must not
    // leave a persisted filter that a later re-add of the same id would
    // resurrect. filterStore.drop clears the value AND the declaration
    // without applying or publishing (the layer's DOM is already gone).
    this.filterStore.drop(id, FILTER_SOURCE.GENERIC);
    // Drop the controller-side filter caches with the layer: a departed id
    // must not leave a probe/features-revision entry behind, or a later
    // re-add of the same id would hit the stale cached answer (P2 leak:
    // 50k layers churned through add/drop would grow these maps).
    this.filterProbe.delete(id);
    this.filterFeaturesRev.delete(id);
    this.hiddenIndex.delete(id);
    this.leafClassCache.invalidate();
    // A deleted layer's count cache is gone with it; a re-add of the same id
    // must recompute, and a long session of add/delete must not grow the
    // two count maps forever.
    this.forgetCount(id);

    const operation = this.beginOperation();
    const announced = this.announceRetirement(retired.layerInfo, operation);
    if (this.ui && announced) {
      // The deletion changed the role's row structure: the barrier re-derives
      // the derived state and publishes the role-count notification itself.
      this.invalidateDerived(operation, [retired.layerInfo.role]);
      operation.emit(EVENTS.LAYER_NO_BASEMAP_CHANGED, {
        kind: ORIGIN_KIND.SYSTEM,
        via: SYSTEM_VIA.TEARDOWN,
      });
    }
    if (retired.error) throw retired.error;
    operation.throwIfFailed();
    return true;
  }
  /** Explicitly create one (possibly empty) folder branch in one role.
   *
   *  This is the user-facing counterpart of the empty-folder freeze for the
   *  CREATE direction: a folder with no live member is materialised into the
   *  folder layout so the branch survives at the role tail.
   *
   *  Returns `{ ok: false, reason }` (and writes nothing) when the name is
   *  blank after normalisation (`reason: "blank"`), when it exceeds the
   *  readable cap (`"too-long"`), or when a folder with the same normalised
   *  name already exists in this role (`"duplicate"`). A different role may
   *  freely reuse the same name — base and overlay folders are distinct.
   *
   * @param role - The UI role the folder belongs to.
   * @param name - The folder's display name (normalised for the key).
   * @param opts - Optional control over persistence.
   * @returns `{ ok: true }` when the folder was created, otherwise
   *   `{ ok: false, reason }` with the {@link FolderRefusalReason}.
   */
  createFolder(
    role: LayerRole,
    name: string,
    opts?: { persist?: boolean },
  ): FolderCreateResult {
    const key = normalizeFolderName(name);
    if (key === "") return { ok: false, reason: "blank" };
    // The same cap the author's declaration is held to: a name the panel
    // could create would be unreadable on its own row.
    if (folderNameTooLong(name)) {
      this.log.warn(
        `createFolder refused a ${folderNameLength(name)} code point folder name; expected at most ${FOLDER_NAME_MAX} - ignored`,
      );
      return { ok: false, reason: "too-long" };
    }
    // Duplicate: a same-name folder branch anywhere in the doc, or a layer
    // already showing in that folder. The folder directory is name-keyed and
    // global (the doc has no role on a folder node — a folder's role is the
    // role of its members, so an empty folder carries no role until a member
    // joins it).
    // The doc key is role-scoped, so the same name can exist in both roles;
    // a duplicate is same-role only.
    const folderKey = folderDocKey(role, key);
    const duplicate =
      this.orderDoc.nodes[folderKey] !== undefined ||
      this.layerRegistry.layers.some(
        l => l.role === role && folderOf(this.folderViewValue, l) === key,
      );
    if (duplicate) return { ok: false, reason: "duplicate" };
    // Materialise the empty folder at the root tail through the doc (the
    // single order source).
    const next = orderCreateBranch(
      this.orderDoc,
      ORDER_KIND.FOLDER,
      folderKey,
      name,
      role,
    );
    this.applyCommand({
      type: COMMAND_TYPES.CREATE_FOLDER,
      doc: next,
      opts: { persist: opts?.persist !== false },
    });
    if (this.ui) this.ui.rebuildAfterLayoutChange();
    // The key travels back: the caller opens the inline rename on the row it
    // just created, and re-deriving the key from the name would be a second
    // normalisation of the same string.
    return { ok: true, key };
  }

  /** Move one folder branch within its role's entry order. The whole branch
   *  travels — the folder row and every member — because the panel renders
   *  branches in `layout.order[role]` order, so the order IS the branch order.
   *  A key or target the role does not list is a no-op, so a drag that outlived
   *  a rename or a delete cannot corrupt the order.
   *  @returns true when the order changed. */
  reorderFolder(
    role: LayerRole,
    key: string,
    targetKey: string,
    after: boolean,
  ): boolean {
    // The drag passes panel-facing keys (bare folder names); the doc is
    // role-namespaced. Resolve both sides to doc keys.
    const docKey =
      key.startsWith(NODE_KEY_PREFIX.LAYER) || key.startsWith(NODE_KEY_PREFIX.FOLDER)
        ? key
        : folderDocKey(role, key);
    const docTarget =
      targetKey.startsWith(NODE_KEY_PREFIX.LAYER) ||
      targetKey.startsWith(NODE_KEY_PREFIX.FOLDER)
        ? targetKey
        : folderDocKey(role, targetKey);
    const next = orderMoveBranch(this.orderDoc, docKey, docTarget, after);
    if (next === this.orderDoc) return false;
    this.commitFolderMove(next);
    return true;
  }

  /** Move a layer into a folder, or to its role's root when `folderKey` is
   *  "". The tree guide, the folder's count and the row's position all follow
   *  from the assignment, so this is the only write the drag needs.
   *
   *  @param layerId - The layer to move.
   *  @param folderKey - Destination folder key, or "" for the role's root.
   *  @returns true when the layout changed.
   */
  moveLayerToFolder(layerId: string, folderKey: string): boolean {
    const layerInfo = this.layerRegistry.get(layerId);
    if (!layerInfo) return false;
    // The folder must exist in the doc (a materialised branch, an empty branch,
    // or a seeded author folder). A key from another role is refused — the
    // directory is name-keyed and global, so materialising a same-named branch
    // here would read as a duplicate.
    const layerKey = layerKeyOf(layerId);
    if (folderKey !== "") {
      if (this.orderDoc.nodes[folderDocKey(layerInfo.role, folderKey)] === undefined) {
        return false;
      }
    }
    const next =
      folderKey === ""
        ? orderMoveToIndex(
            this.orderDoc,
            layerKey,
            null,
            orderChildrenOf(this.orderDoc, null).length,
          )
        : orderMoveInto(
            this.orderDoc,
            layerKey,
            folderDocKey(layerInfo.role, folderKey),
          );
    if (next === this.orderDoc) return false;
    this.commitFolderMove(next);
    return true;
  }

  /** Move a layer to its role's root at a branch position: before
   *  `beforeEntry` (a folder key or `layer:<id>`), or at the tail when null.
   *  This is what lets a layer land between two folder branches.
   *
   *  @param layerId - The layer to move.
   *  @param beforeEntry - Branch-order entry to insert before, or null.
   *  @returns true when the layout changed.
   */
  moveLayerToRootAt(layerId: string, beforeEntry: string | null): boolean {
    const layerInfo = this.layerRegistry.get(layerId);
    if (!layerInfo) return false;
    const entryKey =
      beforeEntry === null
        ? null
        : beforeEntry.startsWith(NODE_KEY_PREFIX.LAYER) ||
            beforeEntry.startsWith(NODE_KEY_PREFIX.FOLDER)
          ? beforeEntry
          : (() => {
              const roleKey = folderDocKey(layerInfo.role, beforeEntry);
              if (this.orderDoc.nodes[roleKey] !== undefined) return roleKey;
              const hit = Object.entries(this.orderDoc.nodes).find(
                ([, n]) =>
                  n.kind === ORDER_KIND.FOLDER &&
                  n.role === layerInfo.role &&
                  n.name === beforeEntry,
              );
              return hit ? hit[0] : beforeEntry;
            })();
    const siblings = orderChildrenOf(this.orderDoc, null).filter(
      s => s !== layerKeyOf(layerId),
    );
    const index =
      entryKey === null
        ? siblings.length
        : siblings.indexOf(entryKey) >= 0
          ? siblings.indexOf(entryKey)
          : siblings.length;
    const next = orderMoveToIndex(this.orderDoc, layerKeyOf(layerId), null, index);
    if (next === this.orderDoc) return false;
    this.commitFolderMove(next);
    return true;
  }

  /** Rename one folder branch in one role.
   *
   *  The rename changes the folder's identity key AND every live member's
   *  `folder` display spelling, but NEVER moves the branch: the old key is
   *  replaced by the new key at the same position in `layout.order`. A
   *  rename of a folder that is not listed (anchor-ordered, never
   *  frozen) leaves `layout.order` untouched — the branch stays unlisted and
   *  its members move with it because their `folder` spelling changed.
   *
   *  Returns `{ ok: false, reason }` (and writes nothing) when the old folder
   *  does not exist (`reason: "missing"`), when the new name is blank after
   *  normalisation (`"blank"`), when the new name exceeds the readable cap
   *  (`"too-long"`), or when a folder with the same normalised new name
   *  already exists (`"duplicate"`; other than the old folder itself — a
   *  normalisation-only rename is a no-op that returns `{ ok: true }` without
   *  writing).
   *
   * @param role - The UI role the folder belongs to.
   * @param key - The folder's stable key (its identity; the display name may
   *   have diverged from it after an earlier rename).
   * @param newName - The folder's new display name.
   * @param opts - Optional control over persistence.
   * @returns `{ ok: true }` when the folder was renamed (including a
   *   normalisation-only no-op), otherwise `{ ok: false, reason }` with the
   *   {@link FolderRefusalReason}.
   */
  renameFolder(
    role: LayerRole,
    key: string,
    newName: string,
    opts?: { persist?: boolean },
  ): FolderRenameResult {
    const oldKey = key;
    const newKey = normalizeFolderName(newName);
    if (newKey === "") return { ok: false, reason: "blank" };
    // Held to the same cap before the no-op check, so a name that is too
    // long cannot be retained by renaming it to itself.
    if (folderNameTooLong(newName)) {
      this.log.warn(
        `renameFolder refused a ${folderNameLength(newName)} code point folder name; expected at most ${FOLDER_NAME_MAX} - ignored`,
      );
      return { ok: false, reason: "too-long" };
    }
    // The doc keeps the folder's stable key (folder:<folded>); a rename
    // rekeys the node AND every member under it (the key IS the identity).
    // The folder must exist as a branch to rename.
    const oldDocKey = folderDocKey(role, oldKey);
    const newDocKey = folderDocKey(role, newKey);
    const inDoc = this.orderDoc.nodes[oldDocKey] !== undefined;
    if (!inDoc) return { ok: false, reason: "missing" };
    // The directory is name-keyed and global (one entry per key): a rename to a
    // key already claimed by a DIFFERENT folder is a duplicate. The folder's own
    // key is not a collision.
    const duplicate = newKey !== oldKey && this.orderDoc.nodes[newDocKey] !== undefined;
    if (duplicate) return { ok: false, reason: "duplicate" };
    // A rename updates only the display name: the folder key is stable under
    // rename (the row's identity and every member's parent reference hold).
    const next = orderRenameBranch(this.orderDoc, oldDocKey, newName.trim());
    this.applyCommand({
      type: COMMAND_TYPES.RENAME_FOLDER,
      doc: next,
      opts: { persist: opts?.persist !== false },
    });
    if (this.ui) this.ui.rebuildAfterLayoutChange();
    return { ok: true };
  }

  /** Explicitly delete one folder branch in one role.
   *
   *  This is the user-facing counterpart of {@link freezeEmptyFolder} (#911):
   *  freeze is the AUTOMATIC keep (a folder that would lose its last member
   *  is pinned so the branch survives); this method is the EXPLICIT delete the
   *  row menu and the header's clean button call. The two are mutually
   *  exclusive — an explicit delete never routes through the freeze, and the
   *  freeze never hands control here.
   *
   *  Every member of the folder (same role + same normalize(name)) is
   *  PROMOTED to root, never retired: the layer stays registered and visible,
   *  only its folder association drops. The folder's key is then removed from
   *  `layout.order`, and the materialised branch order is re-derived. The
   *  display name is not separately persisted, so no name cleanup is owed.
   *
   *  Returns false (and writes nothing) when the folder does not exist —
   *  no members in this role and no key in `layout.order`. An existing but
   *  empty folder (a key with no live member) deletes the key and returns
   *  true without touching any layer.
   *
   * @param role - The UI role the folder belongs to.
   * @param key - The folder's stable key (its identity; the display name may
   *   have diverged from it after a rename).
   * @param opts - Optional control over persistence.
   * @returns true when the folder existed and was removed, false otherwise.
   */
  deleteFolder(role: LayerRole, key: string, opts?: { persist?: boolean }): boolean {
    const docKey = folderDocKey(role, key);
    if (this.orderDoc.nodes[docKey] === undefined) return false;
    // The delete promotes every member to root (in the folder's slot) and
    // removes the branch; the registry re-derives the display order from the doc.
    const next = orderDeleteBranch(this.orderDoc, docKey);
    this.commitFolderMove(next, opts?.persist);
    return true;
  }

  /** Remove every EMPTY folder key from one role in
   *  one operation.
   *
   *  A folder whose last member was deleted leaves a stale key behind (the
   *  automatic freeze is the reason it survives at all). The clean button on
   *  the role header clears all of them in a single pass: one schedule,
   *  one flush, one repaint. Returns how many keys were removed (0 = nothing
   *  to clean, no write).
   *
   * @param role - The UI role whose empty folders are cleaned.
   * @returns The number of empty folder keys removed.
   */
  cleanEmptyFolders(role: LayerRole): number {
    const before = Object.keys(this.orderDoc.nodes).length;
    const next = orderPruneEmptyFolders(this.orderDoc, role);
    if (next === this.orderDoc) return 0;
    this.commitFolderMove(next);
    return before - Object.keys(next.nodes).length;
  }

  /**
   * Drop one id's order-doc node without retiring the layer (LayerAPI
   * contract). Component clear paths use it so a redraw lands at the top of
   * the stack; `deleteLayer` reuses the same prune after marking the node
   * hidden (orderSuppress) — the hidden marker is what refuses a re-register.
   *
   * @param id - The layer ID whose stored position is being dropped.
   * @returns true if the id had an order-doc node and it was removed, false
   *   otherwise (nothing to forget).
   */
  /** Drop one id's persisted order slot (the doc node). Returns true when a
   *  slot was actually removed. */
  private dropOrderSlot(id: string): boolean {
    const key = layerKeyOf(id);
    const next = orderDropNode(this.orderDoc, key);
    if (next === this.orderDoc) return false;
    this.applyCommand({
      type: COMMAND_TYPES.DROP_SLOT,
      doc: next,
      opts: { persist: true },
    });
    return true;
  }

  forgetSavedOrder(id: string): boolean {
    // The tree is the single order source: dropping the persisted slot means
    // dropping the node, so a re-register has no stored rank and lands by the
    // caller's baseInsert (prepend for the default "top"). A fresh page has
    // only the default doc, not a saved slot — return false (nothing to forget).
    return this.dropOrderSlot(id);
  }

  /**
   * Drop every persisted user value for one id — the intent row (visibility,
   * opacity, zoom range) with its provenance, plus the stored order slot —
   * without retiring the layer. The id stays registerable, and the registry
   * entry and label config are left alone.
   *
   * `deleteLayer` composes the same two prunes for the layers it does retire,
   * and the component-owned branch of `deleteLayer` calls this straight, so
   * the panel Clear button and the overflow Clear Data erase the same thing:
   * a component that clears its own data must not hand the next draw the
   * tuning the user arranged for the previous one.
   *
   * Deliberately no `flushAll` and no `label.destroyLayer` — the caller
   * owns persistence timing, and the id is stable across draws, so the
   * label config and any user rename still describe the same thing.
   *
   * @param id - The layer ID whose persisted state is being dropped.
   * @returns true if persisted state was dropped, false when nothing was
   *   stored for this id (nothing to erase is not an error).
   */
  dropPersistedLayerState(id: string): boolean {
    const orderDropped = this.dropOrderSlot(id);
    const intentDropped = this.ui ? this.ui.dropPersistedLayerState(id) : false;
    if (this.ui && (orderDropped || intentDropped)) {
      // The two funnels each bump exactly when they write: applyCommand for the
      // order slot, the UI row-drop funnel for the visibility intent. No
      // caller-side extra bump — a double bump would just force an extra
      // aggregate rebuild when both paths land in one operation.
      this.ui.saveState();
    }
    return orderDropped || intentDropped;
  }

  /** Recursively clear every child of a layer. Kept as a hand-written recursion
   *  (not `walkLeaf` + per-leaf teardown) because `LayerGroup.clearLayers()`
   *  is Leaflet's atomic teardown — it unregisters map targets, detaches event
   *  listeners, and fires `remove` events — while `walkLeaf` is a pure
   *  enumeration that has no teardown semantics. Delegating the fast path to
   *  `clearLayers()` and only recursing through `eachLayer` for exotic
   *  containers keeps the two semantics distinct. */
  clearAllLayers(layer: L.Layer | null) {
    if (!layer) return;
    if (
      "clearLayers" in layer &&
      typeof (layer as L.LayerGroup).clearLayers === "function"
    ) {
      (layer as L.LayerGroup).clearLayers();
    } else if (
      "eachLayer" in layer &&
      typeof (layer as L.LayerGroup).eachLayer === "function"
    ) {
      (layer as L.LayerGroup).eachLayer(c => this.clearAllLayers(c));
    }
  }

  /** Thin forwarder only — gathers the args and hands the z arithmetic to
   *  `core/layer/z.zFor`. There is no second z-semantics here: the z-space
   *  is defined in `z.ts`, not in this file. Since production code calls
   *  `zFor` directly, but this wrapper stays because LayerController is the
   *  LayerAPI entry point — removing it would break the contract. Tests and
   *  probes may still call it. Do not grow this into real logic. */
  computeZIndex(i: number, role: LayerRole): number {
    return zFor({ index: i, count: this.layers.length, role });
  }

  /** The surface for a registry entry, built on first use. Registration builds
   *  it explicitly (see registerLayer); this lazy path is for the entries that
   *  never go through `registerLayer` — folium adds its own layers, so the
   *  registry knows them only as unresolved ids and the ordering pass is where
   *  they first get a rendering face. */
  surfaceFor(layerInfo: LayerInfo): LayerSurface {
    return this.domain.surfaceFor(layerInfo);
  }

  /** Give every layer a surface and reprice its z.
   *
   *  Re-ordering only. The pass lives on the domain; the controller keeps the
   *  re-entry guard and the debounce cancellation around it.
   *
   *  The pass is also the only place capability projections are re-derived, so
   *  its tail diffs them and announces the ids that moved (see
   *  `notifyCapabilityChanges`) — a recovery must reach a panel that is
   *  already open, not wait for a reopen.
   *
   *  @returns `failed`: the ids that could not be priced, in registry order —
   *    empty on a clean pass. A throwing layer no longer aborts the rest of the
   *    stack; the ids let the caller tell "ordered" from "attempted".
   *    `skipped`: true when a pass was already in flight. The running pass owns
   *    the result, so this call priced nothing and the caller must not read a
   *    second, partial one.
   */
  enforceOrder(): EnforceOrderResult {
    if (this.isEnforcing) return { failed: [], skipped: true };
    this.debouncedEnforce?.cancel();
    this.isEnforcing = true;
    try {
      const failed = this.domain.enforceOrder();
      this.syncAttribution();
      this.notifyCapabilityChanges();
      return { failed, skipped: false };
    } finally {
      this.isEnforcing = false;
    }
  }

  /** Diff every surface's capability projection against what the previous
   *  pass recorded and announce the ids whose projection moved.
   *
   *  A capability is a projection of the live tree, but a UI that rendered it
   *  at open time (the style panel gates its opacity / fill / border / size
   *  rows on it) has no reason to re-read it. A recovery therefore has to be
   *  announced: the open panel re-renders itself from the fresh projection
   *  instead of waiting for the user to close and reopen it.
   *
   *  Cost: a handful of field reads per surface per pass; the event goes out
   *  only for ids whose projection actually moved. The first observation of an
   *  id seeds the snapshot silently — a new surface is not a change. The
   *  event is notification-policy (see EVENT_POLICY), so a broken subscriber
   *  cannot take an ordering pass down.
   */
  /** Build the filter panel's model for an ordinary data layer: one range
   *  dimension per numeric field, the committed filter, and the kept/total
   *  readout over the geometry-leaf count. Returns null when the layer has no
   *  filterable numeric field (the ⋮ Filter entry opens to an empty state).
   *  Reads the runtime store through `this.ui` — the provider is injected
   *  lazily so a registration before attach still resolves. */
  genericFilterModel(id: string): LayerFilterModel | null {
    // Single producer: the host owns dimensions/counts (Tier2, cached);
    // filterStore.filterModel routes the read through the host. The host
    // was registered eagerly (injectGenericFilterCapability) so this read
    // never falls back to a missing-host empty model.
    this.ensureGenericHost(id);
    const model = this.filterStore.filterModel(id, FILTER_SOURCE.GENERIC);
    // No dimension = no filterable field (empty state), not a null host.
    if (model.dimensions.length === 0) return null;
    // The host's dimensions/counts pass already built (and cached) the
    // filterFeatures row, so the field picker reads the same cached
    // snapshot — never a second walk.
    // Defensive read: the snapshot is normally a cache hit (dimensions >
    // 0 implies the host's dimensions() pass built it), but a missing host
    // or an unbuilt row falls back to the empty state rather than throwing
    // on a non-null assertion.
    const features = this.ui?.runtimeStore.getFilterFeatures(id);
    // dimensions.length > 0 (checked above) implies the host's dimensions()
    // pass already built the row; this arm covers a host whose cached row was
    // cleared between the two reads (a teardown racing the panel open).
    if (!features) return null;
    const fields = [
      ...features.numericFields.map(field => ({
        value: field,
        label: field,
        numeric: true,
      })),
      ...features.enumFields.map(field => ({
        value: field,
        label: field,
        numeric: false,
      })),
    ];
    return {
      ...model,
      fields,
      onField: () => this.queueLayerFilter(id, undefined),
    };
  }

  /** Register (or re-register) the generic filter host on the shared per-map
   *  store for one layer. The store owns normalize / compare / persist /
   *  apply / publish; the host supplies the carrier (the hidden-class write)
   *  and the publish callback. Registered on first write so a layer
   *  never touched by the filter still costs nothing; the store treats a
   *  repeated (layerId, source) registration as an idempotent overwrite. */
  private ensureGenericHost(id: string): void {
    this.filterStore.registerHost(id, FILTER_SOURCE.GENERIC, {
      normalize: (filter: LayerFilter) => filter,
      apply: (filter: LayerFilter) => this.applyFilterClass(id, filter),
      publish: () =>
        publish(
          this.events,
          EVENTS.LAYER_FILTER_CHANGE,
          { id },
          { kind: ORIGIN_KIND.PROGRAMMATIC, via: PROGRAMMATIC_VIA.SELF },
        ),
      // Tier1: cheap presence probe — O(K) bounded scan, first hit stops.
      hasFields: () => this.hasGenericFields(id),
      // Tier2: full model — built once on first call, cached until
      // dataRevision moves; the cache is shared with genericFilterModel.
      dimensions: () => this.genericDimensions(id),
      counts: () => this.genericCounts(id),
    });
  }

  /** Tier1 presence probe: does this layer expose at least one filterable
   *  field? Scans the first PROBE_K geometry leaves only (O(K), first hit
   *  stops), so a 50k layer costs the same as a 10-leaf one. Cached per
   *  (layerId, dataRevision): the menu renders this per row, so a stale row
   *  must not re-scan. A layer with no geometry leaf (or whose first
   *  PROBE_K leaves carry no property value) reads false — the conservative
   *  probe semantics. */
  private hasGenericFields(id: string): boolean {
    const layer = this.layerRegistry.get(id)?.layer;
    if (!layer) return false;
    const revision = this.ui!.runtimeStore.getDataRevision(id);
    const cached = this.filterProbe.get(id);
    if (cached?.revision === revision) return cached.has;
    // A cached filterFeatures row is an authoritative presence answer: it was
    // built by a full walk (Tier2) and is valid at this revision, so the
    // bounded probe never needs to re-scan what a full build already knows.
    const features = this.ui?.runtimeStore.getFilterFeatures(id);
    if (
      features &&
      (features.numericFields.length > 0 || features.enumFields.length > 0)
    ) {
      this.filterProbe.set(id, { revision, has: true });
      return true;
    }
    const has = this.scanGenericFields(layer);
    this.filterProbe.set(id, { revision, has });
    return has;
  }

  /** Bounded presence scan over a layer's geometry leaves. A private
   *  recursion — not walkLeaf (no short-circuit) nor someLeaf (whose
   *  pred-true short-circuit would conflate "matched" with "visited": the
   *  probe must keep scanning up to PROBE_K leaves even after a non-matching
   *  leaf, and someLeaf stops at the first pred-true, which here would
   *  report a match at the first property-bearing leaf — correct only when
   *  that is also the first leaf). The bounded visit is the point: stop
   *  descending after PROBE_K leaves, so a 50k layer is never walked in
   *  full for a menu row render. Depth guard mirrors walkLeaf's
   *  RECURSION.LAYER_DEPTH. */
  private scanGenericFields(layer: L.Layer): boolean {
    let seen = 0;
    let has = false;
    const walk = (node: L.Layer, depth: number): boolean => {
      if (depth > RECURSION.LAYER_DEPTH) return false; // same cap as walkLeaf
      if (isGroupLike(node as Parameters<typeof isGroupLike>[0])) {
        // Enumerate children: eachLayer when present (Leaflet containers),
        // else the _layers registry (window globals / wrappers). Reaching
        // through the adapter keeps the walk inside the adapter's boundary.
        let kids: L.Layer[] = [];
        try {
          const tn = node as Parameters<typeof internalLayers>[0];
          if (typeof tn.eachLayer === "function") {
            tn.eachLayer(k => kids.push(k));
          } else {
            // isGroupLike(tn) guarantees internalLayers returns a non-null _layers record.
            const reg = internalLayers(tn)!;
            kids = Object.values(reg);
          }
        } catch {
          kids = [];
        }
        for (const kid of kids) {
          if (walk(kid, depth + 1)) return true;
          if (seen >= PROBE_K) return false;
        }
        return false;
      }
      seen++;
      if ((node as LabelAwareLayer).isLabel) return false;
      const props = (
        node as {
          feature?: { properties?: Record<string, unknown> };
        }
      ).feature?.properties;
      if (!props) return false;
      for (const raw of Object.values(props)) {
        if (
          (typeof raw === "number" && Number.isFinite(raw)) ||
          (typeof raw === "string" && raw.length > 0) ||
          typeof raw === "boolean"
        ) {
          has = true;
          return true;
        }
      }
      return false;
    };
    walk(layer, 0);
    return has;
  }

  /** The layer object for a registry entry, falling back to the map's own
   *  membership: a constructor-seeded layer's `layer` field stays unset until
   *  its late binding (folium script-stream order), so the map is the only
   *  reach until then. One resolution point — the attach-time removal pass
   *  and the filter snapshot builder share it, so a CONFIG layer can build
   *  its snapshot before its registry row resolves. */
  private resolveLayer(
    info: { id: string; layer?: L.Layer | null } | undefined,
  ): L.Layer | null {
    if (!info) return null;
    return info.layer ?? findLayer(this.map, info.id);
  }

  /** Tier2: build (or return the cached) filterFeatures for a layer,
   *  rebuilt when dataRevision moved. The cache is shared with
   *  genericFilterModel and the field picker, so a menu probe never walks
   *  the full tree and a model build reuses the same snapshot. */
  private ensureFilterFeatures(id: string): LayerFilterFeatures | null {
    const layer = this.resolveLayer(this.layerRegistry.get(id));
    const revision = this.ui!.runtimeStore.getDataRevision(id);
    const cached = this.ui!.runtimeStore.getFilterFeatures(id);
    // A cached row at this revision is authoritative (Tier2 already built it).
    if (cached && this.filterFeaturesRev.get(id) === revision) return cached;
    // No walkable layer: keep a pre-seeded row (external owner / test fixture
    // seeded the snapshot directly) rather than dropping it. Without this, a
    // layer whose geometry is not reachable at probe time loses its model.
    if (!layer) return cached ?? null;
    const features = buildFilterFeatures(layer);
    // An empty build means the layer exposed no walkable geometry leaf. A
    // pre-seeded row (external owner / test fixture seeded the snapshot
    // directly) is the source of truth and must not be replaced by an empty
    // snapshot — the same preservation as the no-layer guard above. A
    // genuinely field-less layer still stores its empty snapshot (no cached
    // row), so an active filter hides nothing on it.
    if (features.features.length === 0 && cached) return cached;
    this.ui!.runtimeStore.setFilterFeatures(id, features);
    this.filterFeaturesRev.set(id, revision);
    return features;
  }

  /** Tier2 dimensions for the host: the cached filterFeatures row projected
   *  into range/enum dimensions (same mapping genericFilterModel used to do
   *  inline). Reads the shared cache, never a second walk. */
  private genericDimensions(id: string): FilterDimension[] {
    const features = this.ensureFilterFeatures(id);
    if (!features) return [];
    const range: FilterRangeDimension[] = features.numericFields.map(field => ({
      kind: FILTER_KIND.RANGE,
      field,
      range: features.ranges[field],
      step: filterStep(features.ranges[field]),
    }));
    const enums: FilterEnumDimension[] = features.enumFields.map(field => {
      const all = features.enumValues[field] ?? [];
      const truncated = all.length > ENUM_OPTION_LIMIT;
      const options = (truncated ? all.slice(0, ENUM_OPTION_LIMIT) : all).map(
        value => ({ value, label: value }),
      );
      return { kind: FILTER_KIND.ENUM, field, options, multi: true, truncated };
    });
    return [...range, ...enums];
  }

  /** Tier2 kept/total for the host, read from the same cached snapshot. */
  private genericCounts(id: string): { kept: number; total: number } {
    const features = this.ensureFilterFeatures(id);
    if (!features) return { kept: 0, total: 0 };
    const filter = this.filterStore.getFilter(id, FILTER_SOURCE.GENERIC);
    const hidden = filterLeafSet(features.features, filter, {
      revision: this.ui!.runtimeStore.getDataRevision(id),
    });
    let kept = features.total;
    for (const feature of features.features) {
      if (hidden.has(feature.leaf)) kept--;
    }
    return { kept, total: features.total };
  }

  /** Public presence probe for the menu: does this layer expose at least
   *  one filterable field? Never opens the panel / never builds the full
   *  model — an O(K) bounded scan, first hit stops. The author-declaration
   *  escape hatch: a declared filter makes the row usable even when the
   *  probe reads false (the author knows a field exists beyond the probe's
   *  window). */
  hasFilterableFields(id: string): boolean {
    const li = this.layerRegistry.get(id);
    if (!li) return false;
    // Escape hatch: author declaration (or a user value) implies a
    // filterable field — a declared filter targets a field the author
    // knows exists, even when the probe's bounded window missed it.
    const declared = this.filterStore.getFilter(id, FILTER_SOURCE.GENERIC);
    if (declared !== undefined) return true;
    return this.hasGenericFields(id);
  }

  /** The generic filter's write-through: store the filter, compute the hidden
   *  set, toggle the hidden class on every geometry leaf's element (path /
   *  icon / shadow — one class write instead of a per-leaf style loop),
   *  and announce LAYER_FILTER_CHANGE. The label label walk reads the
   *  same hidden set via the label manager — never walkLeaf/walkFillLeaves
   *  (the ramp/legend domain must not follow the filter). */
  /** Queue a panel-originated write. Panel sliders can land many times in
   *  one frame; only the last value is committed. The public setLayerFilter
   *  path below stays synchronous so a caller can read the result on return. */
  private queueLayerFilter(id: string, filter: LayerFilter | undefined): void {
    this.filterFrame.add(id, filter);
  }

  setLayerFilter(id: string, filter: LayerFilter | undefined): void {
    this.filterFrame.flushNow();
    this.commitFilter(id, filter);
  }

  /** The committed half of setLayerFilter, called once per frame by the
   *  filter batch. filterStore remains the only write funnel. */
  private commitFilter(id: string, filter: LayerFilter | undefined): void {
    // Route the write through the shared per-map filter store (the generic
    // surface is the third host after Measure / Heatmap). The store normalizes,
    // compares, persists, applies through the registered host and publishes;
    // the store's host.apply is the single carrier; the mirror write belongs to
    // the setLayerFilter funnel, which calls this helper synchronously.
    this.ensureGenericHost(id);
    invalidateFilterLeafSet(this.ui?.runtimeStore?.getFilterFeatures(id)?.features);
    if (filter === undefined) {
      // Panel Reset deletes the user intent (it is NOT a tombstone): the
      // declaration/author default seeds again and the host repaints it.
      this.filterStore.reset(id, FILTER_SOURCE.GENERIC);
    } else {
      this.filterStore.setFilter(id, FILTER_SOURCE.GENERIC, filter);
    }
    // Keep the per-layer mirror slot in sync with the settled read side,
    // whether the write was a value or a reset. Batched writes land here
    // directly, so the mirror must be updated in the committed half too.
    const li = this.layerRegistry.get(id);
    if (li) li.filter = this.filterStore.getFilter(id, FILTER_SOURCE.GENERIC);
  }

  /** Compute the filter's hidden set and toggle the hidden class on every
   *  geometry leaf's element (path / icon / shadow — one class write
   *  instead of a per-leaf style loop). The label label walk reads the
   *  same hidden set via the label manager — never walkLeaf/walkFillLeaves
   *  (the ramp/legend domain must not follow the filter). No event is
   *  published: a caller that also announces the change publishes separately. */
  /** Toggle the filter hidden class on every visible element of one leaf. */
  /** Map a leaf back to the layer id that owns it, or null when the leaf is
   *  not owned by a registered layer. A marker-icon rebuild only carries the
   *  leaf, so the replay handler needs the reverse lookup to reach the
   *  layer-keyed hidden set. */
  private layerIdOfLeaf(leaf: L.Layer): string | null {
    for (const li of this.layerRegistry) {
      let found = false;
      walkLeaf(li.layer, child => {
        if (child === leaf) found = true;
      });
      if (found) return li.id;
    }
    return null;
  }

  /** Record one hidden fact for one leaf. The class projection never happens
   *  here: visibility/fold facts have no leaf DOM carrier and only Filter is
   *  projected, through the same applier on the filter path. */
  setHiddenFact(id: string, bit: HiddenBit, on: boolean): void {
    this.hiddenIndex.stateOf(id);
    if (bit === HIDDEN_BIT.Visibility) {
      // Visibility is per-layer: mark every leaf owned by this layer from the
      // registry. The fact is for read-side consumers (label/export); the
      // map membership + canvas container remain the visible projection.
      for (const leaf of this.leavesOf(id)) this.hiddenIndex.setBit(id, leaf, bit, on);
    }
  }
  /** Record a scope-wide fact (fold): the bit lives on every leaf of the
   *  affected role/folder so a later reader can answer one question per leaf.
   *  No DOM write, no panelVersion bump. */
  setScopeHiddenFact(bit: HiddenBit, _: string, on: boolean): void {
    if (bit !== HIDDEN_BIT.Fold) return;
    for (const id of this.layerRegistry.layers.map(l => l.id)) {
      for (const leaf of this.leavesOf(id)) this.hiddenIndex.setBit(id, leaf, bit, on);
    }
  }
  private leavesOf(id: string): L.Layer[] {
    const li = this.layerRegistry.get(id);
    if (!li) return [];
    const out: L.Layer[] = [];
    walkLeaf(li.layer, leaf => out.push(leaf));
    return out;
  }

  private applyFilterClass(
    id: string,
    filter: LayerFilter | undefined,
    forceAll = false,
  ): void {
    // The snapshot builder reads the runtime store, so it is attach-time
    // only. Before attach there is no snapshot and no builder: the
    // constructor's declared-filter replay is intentionally a no-op (the
    // feature-build slice has not run) — the class pass happens later, on
    // layeradd, once the layer's geometry is on the map.
    if (!this.ui) {
      this.clearHiddenClass(id);
      return;
    }
    const features = this.ensureFilterFeatures(id);
    if (!features) {
      this.clearHiddenClass(id);
      return;
    }
    const hidden = filterLeafSet(features.features, filter, {
      revision: this.ui!.runtimeStore.getDataRevision(id),
    });
    // One fact mask: replace only the Filter bit, preserving Fold/Visibility/
    // Marker facts on the same leaves. The predicate scan stays the only
    // per-frame walk; the projection below is still O(diff).
    this.hiddenIndex.replaceFilter(id, features.features, hidden);
    this.hiddenIndex.project(
      id,
      features.features,
      CONST.CLASSES.FILTER_HIDDEN,
      this.leafClassCache,
      forceAll,
    );
  }
  /** Clear a hidden set that has no live snapshot: diff against the previous
   *  set so its leaves lose the class too, instead of stranding stale DOM. */
  private clearHiddenClass(id: string): void {
    this.hiddenIndex.clearFilter(id);
    this.hiddenIndex.project(id, [], CONST.CLASSES.FILTER_HIDDEN, this.leafClassCache);
  }
  /** Re-apply a committed filter's hidden class after a layer's DOM elements
   *  were recreated (layeradd late-binding, LAYER_ITEM_REFRESHED). A layer that
   *  was never filtered is skipped; a cleared filter re-applies no-hidden. */
  private replayFilter(id: string): void {
    this.filterFrame.flushNow();
    const filter = this.filterStore.getFilter(id, FILTER_SOURCE.GENERIC);
    if (filter === undefined) return;
    this.applyFilterClass(id, filter, true);
  }
  private notifyCapabilityChanges(): void {
    const next = new Map<string, string>();
    const changed: string[] = [];
    for (const [id, surface] of this.surfaceIndex.entries()) {
      const key = capabilityKey(surface.capabilities);
      next.set(id, key);
      const previous = this.capabilitySnapshot.get(id);
      if (previous !== undefined && previous !== key) changed.push(id);
    }
    this.capabilitySnapshot = next;
    for (const id of changed) {
      publish(
        this.events,
        EVENTS.LAYER_CAPABILITY_CHANGED,
        { id },
        { kind: ORIGIN_KIND.PROGRAMMATIC, via: PROGRAMMATIC_VIA.SELF },
      );
    }
  }

  desiredAttribution(): string {
    return this.domain.desiredAttribution();
  }

  syncAttribution() {
    this.domain.syncAttribution();
  }

  attachUI(containerDiv: HTMLElement) {
    if (this.ui) this.ui.attachUI(containerDiv);
  }

  canReorderBetween(fromIdx: number, toIdx: number): boolean {
    return this.domain.canReorderBetween(fromIdx, toIdx);
  }

  /**
   * Move a registered layer one position up in z-order (toward index 0).
   * Respects role boundaries (overlay to base never crosses).
   * @param {string} id - Layer ID previously passed to registerLayer().
   * @returns {boolean} true if the layer was moved, false if already at top,
   *   at the base boundary, or unknown.
   */

  /** The role of a doc node: a layer's registry role, a folder's stored role
   *  (or its first member's role when empty), a group's first member's role. */
  private nodeRoleOf(key: string): string | null {
    const node = this.orderDoc.nodes[key];
    if (node === undefined) return null;
    if (node.kind === ORDER_KIND.LAYER) {
      return (
        this.layerRegistry.get(key.slice(NODE_KEY_PREFIX.LAYER.length))?.role ?? null
      );
    }
    const member = orderChildrenOf(this.orderDoc, key)[0];
    if (member !== undefined) {
      const mn = this.orderDoc.nodes[member];
      if (mn?.kind === ORDER_KIND.LAYER) {
        return (
          this.layerRegistry.get(member.slice(NODE_KEY_PREFIX.LAYER.length))?.role ??
          null
        );
      }
    }
    return node.kind === ORDER_KIND.FOLDER ? (node.role ?? null) : null;
  }

  /** Step any panel row (layer, folder, or group branch) one position within its
   *  own parent's sibling order — the node-level move. The registry z order
   *  follows through applyCommand. `up` moves the node before its previous
   *  sibling; `down` after its next sibling. A root node never crosses the
   *  overlay/base role boundary; a container member never leaves its folder. */
  private stepRow(rowKey: string, up: boolean): boolean {
    const node = this.orderDoc.nodes[rowKey];
    if (node === undefined) return false;
    const siblings = orderChildrenOf(this.orderDoc, node.parent);
    const index = siblings.indexOf(rowKey);
    if (index < 0) return false;
    const target = up ? index - 1 : index + 1;
    if (target < 0 || target >= siblings.length) return false;
    // Cross-role guard at the root: overlay and base never swap.
    if (node.parent === null) {
      const roleA = this.nodeRoleOf(rowKey);
      const roleB = this.nodeRoleOf(siblings[target]);
      if (roleA !== null && roleB !== null && roleA !== roleB) return false;
    }
    const next = orderStepNode(this.orderDoc, rowKey, up ? -1 : 1);
    if (next === this.orderDoc) return false;
    if (node.kind === ORDER_KIND.LAYER) {
      const id = rowKey.slice(NODE_KEY_PREFIX.LAYER.length);
      const item = this.layerRegistry.get(id);
      if (!item) return false;
      return this.commitReorder(id, item, () =>
        this.applyCommand({
          type: COMMAND_TYPES.MOVE,
          doc: next,
          opts: { persist: true },
        }),
      );
    }
    this.commitFolderMove(next);
    return true;
  }

  /**
   * Move a registered layer one position up in z-order (toward index 0).
   * Respects role boundaries (overlay to base never crosses).
   * @param {string} id - Layer ID previously passed to registerLayer().
   * @returns {boolean} true if the layer was moved, false if already at top,
   *   at the base boundary, or unknown.
   */
  /** Step any panel row (layer, folder, or group branch) by its order key. */
  moveRow(rowKey: string, up: boolean): boolean {
    return this.stepRow(rowKey, up);
  }

  moveLayerUp(id: string): boolean {
    return this.stepRow(layerKeyOf(id), true);
  }

  /**
   * Move a registered layer one position down in z-order (away from index 0).
   * Respects role boundaries (overlay to base never crosses).
   * @param {string} id - Layer ID previously passed to registerLayer().
   * @returns {boolean} true if the layer was moved, false if already at bottom
   *   of its role or unknown.
   */
  moveLayerDown(id: string): boolean {
    return this.stepRow(layerKeyOf(id), false);
  }

  destroy() {
    this.isDestroyed = true;
    finalize(
      [
        // Drop every style-apply frame this UI owns before the pieces it might
        // touch go away: the UI's ownership scope dies here, so no trailing
        // frame can outlive the control and no failure can be reported for a
        // dead UI. Scoped to this UI — another map's pending writes stand.
        ["release-style-applies", () => this.ui?.releaseStyleApplies()],
        [
          "detach-layeradd",
          // No guards: `onLayerAdd` is assigned unconditionally in `init`, and
          // the map is a constructor argument — a `this.map && this.onLayerAdd`
          // test could never be false.
          () => this.map.off("layeradd", this.onLayerAdd),
        ],
        ["detach-layerremove", () => this.map.off("layerremove", this.onLayerRemove)],
        ["cancel-enforce", () => this.debouncedEnforce?.cancel()],
        ["off-count-change", () => this.countChangeOff?.()],
        // Flush before destroy: the writes are debounced at 100ms, wide enough
        // for the control to be removed before the timer fires. unbindEvents
        // also flushes, but it only runs when a panel is attached.
        ["flush-filter-frame", () => this.filterFrame.flushNow()],
        ["dispose-filter-frame", () => this.filterFrame.dispose()],
        ["flush-persistence", () => this.persistence.flushAll()],
        ["flush-control-state", () => this.controlState.flushAll()],
        ["destroy-label", () => this.label.destroy()],
        ["unbind-ui", () => this.ui?.unbindEvents()],
        ["destroy-persistence", () => this.persistence.destroy()],
        ["destroy-control-state", () => this.controlState.destroy()],
        [
          "clear-container",
          () => {
            // dom-exempt: teardown clear of owned panel subtree
            if (this.uiContainer) this.uiContainer.innerHTML = "";
          },
        ],
        ["destroy-panes", () => this.panes.destroy()],
        // Last: the map must end with a valid LayerAPI even when every step
        // above failed, or consumers keep holding this destroyed manager.
        // `force` is required: without it the existing (destroyed) manager
        // would short-circuit the stub replacement and stay live on the map.
        ["install-stub-api", () => ensureLayerAPI(this.map, true)],
      ],
      failure => this.log.warn(`destroy step "${failure.name}" threw`, failure.error),
    );
    unregisterIconReplay(this.onIconReplay);
    // Plain field resets — they cannot throw, and deciding them by step success
    // would leave a destroyed manager holding a dead UI or a stale registry.
    // The DOM is left alone: LayerController.destroy() drops the registry
    // without removing the registered layers from the map, so they are still
    // live — deleting their panes would drop them off the map.
    this.ui = null;
    this.uiContainer = null;
    this.layerRegistry.clear();
    this.pendingRegistrations = [];
    this.surfaceIndex.clear();
    this.capabilitySnapshot.clear();
  }
}

export { LayerController, installBringToFrontPatch, uninstallBringToFrontPatch };
