// control/MeasureControl/manager/index — MeasureControl manager facade for persistence, mode switching and layer management.
import * as CONST from "../const.js";
import * as ExportClick from "../export/click.js";
import * as SVGs from "../icon.js";
import { registerActiveEscape, registerInteractions } from "../interaction.js";
import { MODE_MAP, type MeasureMode } from "../mode/index.js";
import { MeasureStore } from "../store.js";
import type { CollidableLabel } from "../type.js";
import * as Util from "../util.js";
import { FILTER_METHODS, commitFilter } from "./filter.js";
import { EDIT_METHODS, type EditHandle } from "./handleEdit.js";
import { LABEL_METHODS } from "./label.js";
import { EVENTS, type EventBus, ensureEvents } from "#core/event/index.js";
import {
  FILTER_HOST_CONTRACT_VERSION,
  FILTER_SOURCE,
  type FilterEnumDimension,
  type LayerApi,
  type LayerFilter,
  type LayerFilterModel,
  builtinFilterHostRegistration,
  ensureLayerApi,
} from "#core/layer/index.js";
import { hideDelIcons } from "#core/leaflet/index.js";
import {
  COMPONENTS,
  type ControlEnv,
  type ModeManager,
  ensureModes,
  generateId,
  guardBlocked,
  requireFoliplus,
} from "#core/lifecycle/index.js";
import { HINT_DURATION } from "#core/overlay/index.js";
import type { ConfigMeasure } from "#foliplus/config-schema.js";
import { finalize } from "#platform/finalize.js";
import { type FrameScheduler, createFrameBatch } from "#platform/frameBatch.js";
import { isString } from "#platform/string.js";
import { throttleRaf } from "#platform/throttle.js";
import { createTimers } from "#platform/timer.js";
import type { Logger, Timers } from "#platform/type.js";
import { KEY, PANEL_CLASS } from "#ui/index.js";

class MeasureManager {
  map: L.Map;
  /** Per-map mode manager / event bus — bound once in the constructor
   *  (ensure-style getters return the cached instance, so hold them like the
   *  logger instead of re-ensuring at each call site). */
  modes: ModeManager;
  events: EventBus;
  /** Component config — carried on the manager instead of a module-level
   *  free variable, so the UI functions are unit-testable with their own CONFIG. */
  config: ConfigMeasure;
  /** Scoped translator (prepending config.name) bound to `config`, created once
   *  by the manager. */
  translate: (key: string) => string;
  /** Plain translator (no prefix) — label keys that are compared by identity
   *  must get the bare key back. */
  _: (key: string) => string;
  /** Logger bound to `config.name`, created once by the manager. */
  log: Logger;
  /** The manager's timer owner: the circle finalize delay is named here, so a
   *  destroyed manager drops a completion that would otherwise land on a map it
   *  no longer owns. */
  timers: Timers = createTimers();
  /** The factory-built environment this manager was constructed with. Modules
   *  that need the full env (export serialization) read it here rather than
   *  duck-typing the manager as a ControlEnv. */
  readonly env: ControlEnv;
  interactionCleanup?: () => void;
  measureEscapeCleanup?: () => void;
  exportClickCleanup?: () => void;
  layers: LayersHandle;
  currentMode: string | null;
  modeInstance: MeasureMode | null;
  toolBtns: HTMLElement[];
  /** Per-measurement edit handles, keyed by measurement id (see EditHandle).
   *  registerFinalized / registerEditOverlayCloser / registerEditDragToggle all
   *  merge into the one handle for their id. */
  editHandles: Map<string, EditHandle> = new Map();
  /** Central store for measurement data + persistence + count emission. */
  readonly store: MeasureStore;
  /** The public LayerApi filter slot — one orchestration path
   *  (normalize → store → apply → publish) for every setFilter / reset call.
   *  The store is the single source of the committed filter and the
   *  ownership flag; the fields below are test-visible views over it. */
  layerApi: LayerApi;
  /** Idempotent disposer returned by LayerApi.registerFilterHost. */
  filterHostDisposer: (() => void) | null = null;
  /** One pending filter per source slot, flushed once per frame. */
  readonly filterFrame: ReturnType<
    typeof createFrameBatch<string, LayerFilter | undefined>
  >;
  /** The committed type filter (undefined = no filter). Kept apart from the
   *  measurements record so that record's shape stays unchanged. */
  get measureFilter(): LayerFilter | undefined {
    return this.normalizeMeasureFilter(
      this.layerApi.getFilterValue(this.layerId, FILTER_SOURCE.MEASURE) ?? undefined,
    );
  }
  /** Whether the user owns the filter slot (see the filter record's
   *  `filtersTouched` — the same ownership signal HeatmapControl uses). The
   *  Python declaration seeds only while this is false; the CLEAR mode's
   *  factory Reset deletes the record and clears it, so the declaration
   *  returns with the factory defaults. */
  get filtersTouched(): boolean {
    return (
      this.layerApi.getFilterSlot(this.layerId, FILTER_SOURCE.MEASURE)?.intentOwned ===
      true
    );
  }

  /** Rendered leaves of each measurement, keyed by measurement id. A filter
   *  hides/shows a whole measurement through these, never through a redraw. */
  readonly itemLeaves = new Map<string, L.Layer[]>();
  /** Whether each measurement's leaves are currently rendered. The layer API
   *  keeps leaves inside per-pane child groups, so the group's own hasLayer()
   *  cannot answer this for a single leaf — the manager tracks it instead. */
  readonly itemVisible = new Map<string, boolean>();
  /** Every rendered label chip, so collision detection plans all measurements
   *   together instead of one measurement at a time. */
  collidableLabels: CollidableLabel[] = [];
  /** Deferred re-plan; coalesces bursts of label updates into one pass. */
  readonly scheduleLabelPlan = throttleRaf(() => this.planLabels());
  /** Bound map-move/zoom/resize listener that invalidates label placements. */
  onLabelMapMove: (() => void) | null = null;
  /** Cursor-following coordinate readout, live for the manager's lifetime.
   *  null when `is_live_coords_shown` is off. */
  coordReadoutEl: HTMLElement | null = null;
  /** The readout is only created while a mode is active (setMode), so its
   *  map listeners are only ever live inside that window. */
  coordReadoutEvents: [string, L.LeafletEventHandlerFn][] = [];
  ctrl: HTMLElement | null;
  /** Whether the edit overlay is active: ✕ handles and node-drag enabled. */
  isEditMode: boolean;
  /** The layer id used to register this manager's measure layer. */
  layerId: string;
  /** Event bus unsubscribe for EVENTS.LAYER_RETIRED. */
  offLayerRetired!: () => void;
  /** Event bus unsubscribe for EVENTS.LAYER_DELETED. */
  offLayerDeleted!: () => void;
  /** Event bus unsubscribe for the EVENTS.MODE_CHANGED export-pause interrupt. */
  offModeChange!: () => void;
  onMapClick!: (event: L.LeafletMouseEvent) => void;
  onKeyDown!: (event: KeyboardEvent) => void;
  onUnload!: () => void;

  isLabelCollisionAvoided = true;
  isLabelShown = true;

  /** Explicit collaborators, assembled once in the constructor. The method
   *  tables take this manager as their first argument, so there is no
   *  prototype `Object.assign` and no `declare` restatement of signatures. */
  readonly parts: {
    filter: typeof FILTER_METHODS;
    label: typeof LABEL_METHODS;
    edit: typeof EDIT_METHODS;
  };

  filterDimension(): FilterEnumDimension {
    return this.parts.filter.filterDimension(this);
  }
  normalizeMeasureFilter(filter: LayerFilter | undefined): LayerFilter | undefined {
    return this.parts.filter.normalizeMeasureFilter(this, filter);
  }
  itemMatchesFilter(measurement: MeasureData): boolean {
    return this.parts.filter.itemMatchesFilter(this, measurement);
  }
  filterCounts(): { kept: number; total: number } {
    return this.parts.filter.filterCounts(this);
  }
  filterModel(): LayerFilterModel {
    return this.parts.filter.filterModel(this);
  }
  visibleMeasurements(): MeasureData[] {
    return this.parts.filter.visibleMeasurements(this);
  }
  setFilter(filter: LayerFilter): void {
    return this.parts.filter.setFilter(this, filter);
  }
  queueFilter(filter: LayerFilter | undefined): void {
    return this.parts.filter.queueFilter(this, filter);
  }
  flushFilterFrame(): void {
    return this.parts.filter.flushFilterFrame(this);
  }
  disposeFilterFrame(): void {
    return this.parts.filter.disposeFilterFrame(this);
  }
  registerItemLayers(
    id: string,
    leaves: ReadonlyArray<L.Layer | null | undefined>,
  ): void {
    return this.parts.filter.registerItemLayers(this, id, leaves);
  }
  addItemLeaves(id: string, leaves: ReadonlyArray<L.Layer | null | undefined>): void {
    return this.parts.filter.addItemLeaves(this, id, leaves);
  }
  removeItemLeaves(
    id: string,
    leaves: ReadonlyArray<L.Layer | null | undefined>,
  ): void {
    return this.parts.filter.removeItemLeaves(this, id, leaves);
  }
  refreshItemVisibility(id: string): void {
    return this.parts.filter.refreshItemVisibility(this, id);
  }
  forgetItemLayers(id: string): void {
    return this.parts.filter.forgetItemLayers(this, id);
  }
  setItemVisible(id: string, isVisible: boolean): void {
    return this.parts.filter.setItemVisible(this, id, isVisible);
  }
  applyFilterVisibility(): void {
    return this.parts.filter.applyFilterVisibility(this);
  }
  pruneItemLeaves(): void {
    return this.parts.filter.pruneItemLeaves(this);
  }
  declaredMeasureFilter(): LayerFilter | undefined {
    return this.parts.filter.declaredMeasureFilter(this);
  }
  warnDeclaredFilter(reason: string): void {
    return this.parts.filter.warnDeclaredFilter(this, reason);
  }
  clearFilter(): void {
    return this.parts.filter.clearFilter(this);
  }
  requestLabelPlan(): void {
    return this.parts.filter.requestLabelPlan(this);
  }
  setLabelsVisible(isVisible: boolean): void {
    return this.parts.label.setLabelsVisible(this, isVisible);
  }
  setLabelCollide(on: boolean): void {
    return this.parts.label.setLabelCollide(this, on);
  }
  registerLabel(marker: L.Marker, priority: number): () => void {
    return this.parts.label.registerLabel(this, marker, priority);
  }
  bindLabelMapEvents(): void {
    return this.parts.label.bindLabelMapEvents(this);
  }
  unbindLabelMapEvents(): void {
    return this.parts.label.unbindLabelMapEvents(this);
  }
  planLabels(): void {
    return this.parts.label.planLabels(this);
  }
  handleFor(id: string): EditHandle {
    return this.parts.edit.handleFor(this, id);
  }
  disposeAllHandles(): void {
    return this.parts.edit.disposeAllHandles(this);
  }
  registerEditOverlayCloser(close: () => void, id?: string): () => void {
    return this.parts.edit.registerEditOverlayCloser(this, close, id);
  }
  buildCoordReadout(): HTMLElement {
    return this.parts.edit.buildCoordReadout(this);
  }
  showCoordReadout(): void {
    return this.parts.edit.showCoordReadout(this);
  }
  hideCoordReadout(): void {
    return this.parts.edit.hideCoordReadout(this);
  }
  closeOtherEditOverlays(exceptId: string): void {
    return this.parts.edit.closeOtherEditOverlays(this, exceptId);
  }
  registerEditDragToggle(
    toggle: (isEnabled: boolean) => void,
    id?: string,
  ): () => void {
    return this.parts.edit.registerEditDragToggle(this, toggle, id);
  }
  registerFinalized(dispose: () => void, id?: string): () => void {
    return this.parts.edit.registerFinalized(this, dispose, id);
  }
  applyEditMode(on: boolean): void {
    return this.parts.edit.applyEditMode(this, on);
  }
  clearActiveMode(): void {
    return this.parts.edit.clearActiveMode(this);
  }
  clearTransientState(): void {
    return this.parts.edit.clearTransientState(this);
  }
  cleanMapEvents(): void {
    return this.parts.edit.cleanMapEvents(this);
  }
  bindLayerRetired(): void {
    return this.parts.edit.bindLayerRetired(this);
  }
  bindLayerDeleted(): void {
    return this.parts.edit.bindLayerDeleted(this);
  }

  onExportClick(event: Event): void {
    ExportClick.onExportClick(this, event);
  }

  bindExportClick(element: HTMLElement): void {
    this.exportClickCleanup = ExportClick.bindExportClick(this, element);
  }

  constructor(
    mapInstance: L.Map,
    env: ControlEnv,
    opts?: { id?: string; filterFrame?: FrameScheduler },
  ) {
    this.map = mapInstance;
    this.env = env;
    this.config = env.config as ConfigMeasure;
    this.translate = env.translate;
    this._ = env._;
    this.log = env.log;
    this.layerId = generateId(CONST.IDENTITY.idPrefix, opts?.id);
    this.isLabelCollisionAvoided = env.config.isLabelCollisionAvoided !== false;
    this.isLabelShown = env.config.isLabelShown !== false;
    this.store = new MeasureStore(this.map, env, () =>
      this.layerApi.notifyDataChanged(this.layerId),
    );
    // Assemble the three method tables once; the explicit methods above
    // delegate here so each behavior keeps one source module.
    this.parts = {
      filter: FILTER_METHODS,
      label: LABEL_METHODS,
      edit: EDIT_METHODS,
    };
    // The shared per-map store owns the committed filter, the ownership
    // flag, and the persistence. The Python declaration is normalized once
    // here (a Clear re-seeds from it without re-normalizing, so an unusable
    // declaration warns exactly once); the store serves it as the starting
    // condition until the user takes the slot.
    // Filter intents have one persisted home for every control: the shared
    // map filter store. LayerControl binds its layer-document adapter when it
    // owns the map; a standalone MeasureControl uses the store's in-memory
    // seam. Neither case writes the layer document from this control.
    this.filterFrame = createFrameBatch(
      (_, filter) => commitFilter(this, filter),
      opts?.filterFrame,
    );
    this.layerApi = this.map.foliplus?.layerApi ?? ensureLayerApi(this.map);
    const filterHost = {
      normalize: (filter: LayerFilter) => this.normalizeMeasureFilter(filter),
      apply: () => this.applyFilterVisibility(),
      dimensions: () => [this.filterDimension()],
      counts: () => this.filterCounts(),
      // No memoised leaf set: applyFilterVisibility writes item visibility
      // through, so there is nothing to drop before it.
      invalidate: () => void 0,
    };
    this.filterHostDisposer = this.layerApi.registerFilterHost(
      // This control is the first-party owner of the reserved measure slot.
      builtinFilterHostRegistration({
        layerId: this.layerId,
        source: FILTER_SOURCE.MEASURE,
        host: filterHost,
        contractVersion: FILTER_HOST_CONTRACT_VERSION,
      }),
    );
    this.layerApi.setFilterDeclaration(
      this.layerId,
      FILTER_SOURCE.MEASURE,
      this.declaredMeasureFilter(),
    );
    // The config defaults were read above — snapshot them before any runtime
    // toggle so Reset cannot drift.
    const defaultIsLabelShown = this.isLabelShown;
    const defaultIsLabelCollisionAvoided = this.isLabelCollisionAvoided;
    this.layers = requireFoliplus(this.map).layerApi.createLayers({
      id: this.layerId,
      name: this.translate("tool_toggle"),
      panes: [
        { name: CONST.PANES.GRAPH },
        { name: CONST.PANES.NODE },
        { name: CONST.PANES.LABEL, isLabel: true },
      ],
      iconSvg: SVGs.ICON_RULER,
      featureCountProvider: () => this.store.count(),
      // Filter capability: one enum dimension over the measurement types. The
      // panel re-reads the model after every write; kept/total count
      // measurement items, never rendered leaves.
      filterProvider: () => this.filterModel(),
      filterSetter: filter => this.queueFilter(filter),
      // The layer style drawer renders these two switches; the component owns
      // the values (single source — both UIs call the same setters).
      styleProvider: () => ({
        labelShow: this.isLabelShown,
        labelCollide: this.isLabelCollisionAvoided,
      }),
      styleApply: patch => {
        const label = patch.label ?? {};
        let isPainted = false;
        if (typeof label.isShown === "boolean") {
          this.setLabelsVisible(label.isShown);
          isPainted = true;
        }
        if (typeof label.isCollisionAvoided === "boolean") {
          this.setLabelCollide(label.isCollisionAvoided);
          isPainted = true;
        }
        // The announcement is the LayerApi funnel's; the component only
        // reports whether it repainted.
        return isPainted;
      },
      // Snapshot taken at construction — Reset restores these, never the
      // live runtime toggles.
      styleDefaultsProvider: () => ({
        labelShow: defaultIsLabelShown,
        labelCollide: defaultIsLabelCollisionAvoided,
      }),
      metaProvider: () => {
        const counts: Record<string, number> = {};
        for (const m of this.store.all()) {
          counts[m.type] = (counts[m.type] ?? 0) + 1;
        }
        return {
          [this.translate("tool_marker")]: counts[CONST.MEASURE_MODE.MARKER] ?? 0,
          [this.translate("tool_distance")]: counts[CONST.MEASURE_MODE.DISTANCE] ?? 0,
          [this.translate("tool_polygon")]: counts[CONST.MEASURE_MODE.POLYGON] ?? 0,
          [this.translate("tool_circle")]: counts[CONST.MEASURE_MODE.CIRCLE] ?? 0,
        };
      },
      // The author's folder declaration (CONFIG.folder) reaches the registry
      // so the controller seeds the layout from it on registration.
      folder: isString(this.config.folder) ? this.config.folder : null,
    });
    this.currentMode = null;
    this.modeInstance = null;
    this.modes = ensureModes(this.map);
    this.events = ensureEvents(this.map);
    // When ExportControl enters crop interaction or export, interrupt the
    // active measurement so map clicks are not captured while exporting.
    this.offModeChange = this.events.on(EVENTS.MODE_CHANGED, ({ component, mode }) => {
      if (component === COMPONENTS.ExportControl && mode !== null && this.currentMode) {
        this.clearActiveMode();
        this.map.foliplus?.hint.set(
          this.config.name,
          "",
          this.translate("export_paused"),
          {
            duration: HINT_DURATION.SHORT,
          },
        );
      }
    });
    this.toolBtns = [];
    this.ctrl = null;
    this.isEditMode = false;

    this.coordReadoutEl =
      this.config.isLiveCoordsShown !== false ? this.buildCoordReadout() : null;

    this.bindGlobalEvents();
    this.bindLayerRetired();
    this.bindLayerDeleted();
  }

  /** Restore persisted measurements. Called by the lazy `createManager`
   *  factory immediately after construction — kept out of the constructor
   *  so deps wiring and state restore are separate phases. */
  init() {
    this.restoreMeasurements();
  }

  nextMeasurementId(type: string): string {
    return this.store.nextId(type);
  }

  restoreMeasurements() {
    this.store.hydrate(this.store.load());
    this.store.all().forEach(m => {
      MODE_MAP[m.type as keyof typeof MODE_MAP]?.restore?.(this, m);
    });
    // Notify LayerControl to refresh the count column now that the
    // persisted measurements are back, so the count is correct on page load
    // rather than only after the next user action.
    this.store.emitCount();
    // Restored measurements are drawn before the filter is applied; hide the
    // ones the persisted filter excludes, then plan labels on the survivors.
    this.applyFilterVisibility();
    this.requestLabelPlan();
  }

  bindGlobalEvents() {
    this.onMapClick = (event: L.LeafletMouseEvent) => {
      const t = Util.getEventTarget(event);
      if (t?.closest?.(CONST.SEL.DEL_ICON)) return;
      // In edit mode, a click on empty map space is handled by each overlay's
      // own map-click handler (which closes it) — it does NOT exit edit mode.
      // Measurement-item clicks are intercepted by attach*UI handlers
      // (stopEvent) so they never reach here.
      if (this.isEditMode) return;
      hideDelIcons();
    };
    this.map.on("click", this.onMapClick);

    this.onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== KEY.ESCAPE) return;
      if (this.currentMode) {
        // A complete in-flight drawing commits on Escape; its finish path ends
        // the mode, so only fall through to clearActiveMode when nothing was
        // finalized (sparse geometry is discarded and the empty row drops).
        if (this.modeInstance?.finishOnExit() === true) return;
        this.clearActiveMode();
      } else if (this.isEditMode) {
        this.applyEditMode(false);
      }
    };
    this.interactionCleanup = registerInteractions(this);

    // On map unload (page refresh/close), flush any pending writes, then
    // clear transient UI state but KEEP persisted measurements.
    //
    // Flush first: marker drag persists via a rAF throttle, so the last
    // mutation during a drag lands only when the next frame fires — if the
    // browser closes inside that window, the position is in memory only.
    // store.persist() is write-through (debounceMs=0), so calling it here
    // writes the current list synchronously. clearAll() would wipe
    // localStorage, losing all saved data on every reload.
    this.onUnload = () => {
      this.store.persist();
      this.clearActiveMode();
      this.layers.clearLayers();
      this.disposeAllHandles();
    };
    this.map.on("unload", this.onUnload);
  }

  /** Activate a measurement mode, or toggle the edit / clear modes. */
  setMode(mode: string | null) {
    if (mode === CONST.MEASURE_MODE.CLEAR) {
      this.clearAll();
      return;
    }
    if (mode === CONST.MEASURE_MODE.EDIT) {
      if (this.isEditMode) {
        this.applyEditMode(false);
        return;
      }
      // Edit and drawing modes are mutually exclusive: cancel any active
      // drawing mode before entering edit.
      if (this.currentMode) this.clearActiveMode();
      // Nothing to edit yet — keep out of edit mode and explain instead of
      // entering a dead state with no clickable measurements.
      if (this.store.count() === 0) {
        this.map.foliplus!.hint.set(
          this.config.name,
          "",
          this.translate("hint_edit_empty"),
          {
            duration: HINT_DURATION.SHORT,
          },
        );
        return;
      }
      this.applyEditMode(true);
      return;
    }
    if (this.currentMode === mode) {
      this.clearActiveMode();
      return;
    }
    if (!mode) return;
    // Switching straight from one drawing mode to another must release the
    // previous mode's high-priority Escape registration before the new one
    // overwrites the cleanup handle — otherwise the old registration leaks
    // and keeps driving this manager. Deliberately NOT a full
    // clearActiveMode: the ModeManager suspension and layer surface stay
    // put across the switch (no second interaction walk, pinned by tests).
    if (this.currentMode) {
      this.measureEscapeCleanup?.();
      this.measureEscapeCleanup = undefined;
    }

    // Starting a drawing mode exits edit mode so node handles / drag don't
    // coexist with the drawing cursor.
    if (this.isEditMode) this.applyEditMode(false);

    // Symmetric lock with the other interactive components (focus / export).
    if (
      guardBlocked(this.map, this.config.name, this.translate("blocked"), [
        { blockedBy: COMPONENTS.ExportControl, text: this.translate("blocked_export") },
        { blockedBy: COMPONENTS.LayerControl, text: this.translate("blocked_layer") },
        { blockedBy: COMPONENTS.SearchControl, text: this.translate("blocked_search") },
        { blockedBy: COMPONENTS.LocateControl, text: this.translate("blocked_locate") },
      ])
    ) {
      return;
    }

    this.layers.register();

    this.cleanMapEvents();
    this.currentMode = mode;
    // Registering a mode in the ModeManager also suspends map-layer interaction
    // while measuring (see core/mode syncInteractionLock), so clicks fall
    // through to the map for node placement instead of firing layer handlers.
    this.modes.setMode(this.config.name, mode);

    this.toolBtns.forEach(btn =>
      btn.classList.toggle(PANEL_CLASS.ACTIVE, btn.dataset.mode === mode),
    );

    this.map.getContainer().classList.add(CONST.CLASSES.MEASURING);
    // The readout tracks the cursor for as long as a mode is active, including
    // before the first click: the operator wants the coordinate they are about
    // to place, not only the ones already placed.
    this.showCoordReadout();

    // Register a high-priority Escape so it wins over all container-bound
    // shortcuts (LayerControl/ExportControl) while a measurement is in
    // progress. priority=1 overrides the default 0 that those use.
    this.measureEscapeCleanup = registerActiveEscape(this);

    const hintKey = {
      [CONST.MEASURE_MODE.MARKER]: this.translate("hint_marker"),
      [CONST.MEASURE_MODE.DISTANCE]: this.translate("hint_dist_start"),
      [CONST.MEASURE_MODE.POLYGON]: this.translate("hint_polygon"),
      [CONST.MEASURE_MODE.CIRCLE]: this.translate("hint_circle_start"),
    }[mode];

    if (hintKey) {
      this.map.foliplus!.hint.set(this.config.name, "", hintKey, {
        duration: HINT_DURATION.PERSIST,
      });
    }

    const ModeClass = MODE_MAP[mode as keyof typeof MODE_MAP];
    this.modeInstance = ModeClass ? new ModeClass(this) : null;
    this.modeInstance?.start();
  }

  /** Clear all measurements, layers, and persisted data. Called only by the
   *  explicit CLEAR mode (setMode(CLEAR)) — the one place where dropping the
   *  saved list is the user's request. */
  clearAll() {
    this.clearTransientState();
    this.store.clear();
    // The CLEAR mode resets the measure filter source to its declared default:
    // the record is deleted and `filtersTouched` returns to false, so the
    // Python declaration re-seeds both this session and on reload. This is a
    // SINGLE-source reset (the measure source) — the same default scope as
    // Heatmap's panel Reset, whose `scope` defaults to "source" (focus.ts:34).
    // An ordinary filter edit writes the flag and sticks.
    this.clearFilter();
    // Same reason as Heatmap's clearHeatmapCanvas: the panel row is gone and
    // the next draw is new content, so the id must leave the stored order or
    // insertOverlayAt will place the re-drawn measurement back at the old
    // slot instead of the top.
    this.map.foliplus?.layerApi?.clearPersisted(this.layerId, "order");
  }

  /** Full cleanup including global events. Called on control removal; the
   *  in-memory list is left alone so a follow-up `removeControl` + `addControl`
   *  restores every saved measurement from localStorage (constructor calls
   *  restoreMeasurements). clearAll() would wipe the saved list here, losing
   *  everything the user had — hence the split above. */
  destroy() {
    finalize(
      [
        // Drop delayed work first: a finalize delay parked by a mode must not
        // add a measurement to a map the manager is letting go of.
        ["release-timers", () => this.timers.dispose()],
        ["off-mode-change", () => this.offModeChange?.()],
        ["off-layer-retired", () => this.offLayerRetired?.()],
        ["off-layer-deleted", () => this.offLayerDeleted?.()],
        ["detach-unload", () => this.map.off("unload", this.onUnload)],
        ["cancel-label-plan", () => this.scheduleLabelPlan.cancel()],
        ["clear-transient", () => this.clearTransientState()],
        ["hide-coord-readout", () => this.hideCoordReadout()],
        [
          "remove-coord-readout",
          () => {
            this.coordReadoutEl?.remove();
          },
        ],
        ["interaction-cleanup", () => this.interactionCleanup?.()],
        ["export-click-cleanup", () => this.exportClickCleanup?.()],
        ["detach-click", () => this.map.off("click", this.onMapClick)],
        ["flush-filter-frame", () => this.filterFrame.flushNow()],
        ["dispose-filter-frame", () => this.filterFrame.dispose()],
        // The map-level filter store outlives this manager: its host holds
        // these closures. Unregister only the host; saved filter state stays.
        [
          "unregister-filter-host",
          () => {
            if (this.filterHostDisposer) {
              this.filterHostDisposer();
              this.filterHostDisposer = null;
            }
          },
        ],
        // Flush and release this instance's measure record capability; the
        // last handle on the map unregisters the record. Stored measurements
        // stay, so a re-add restores them.
        ["dispose-measure-record", () => this.store.dispose()],
      ],
      failure => this.log.warn(`destroy step "${failure.name}" threw`, failure.error),
    );
    // Plain reset: the element is gone either way, and a failed step must not
    // leave the manager holding a detached node.
    this.coordReadoutEl = null;
  }
}

export { MeasureManager };
