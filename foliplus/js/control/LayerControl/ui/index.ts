// LayerControl UI — class shell: state, lifecycle, event wiring, delegates.
// Heavy lifting lives in `ui/*` modules; this class owns state and delegates.
import * as CONST from "../const.js";
import type { LayerController } from "../controller.js";
import type { LayerIntentStore } from "../domain/index.js";
import {
  type VisibilityCommitBatch,
  applyProjection,
  applyProjectionAll,
} from "./apply.js";
import { hideSolidBasemap, resetSolidBasemap, showSolidBasemap } from "./color.js";
import {
  FocusController,
  cancelFocus,
  focusFolder,
  focusLayer,
  isFocusing,
} from "./focus/index.js";
import { seedAuthorVisible } from "./intent.js";
import {
  attachUI,
  bindLayerEvents,
  onLayerContentChanged,
  unbindEvents,
} from "./lifecycle.js";
import {
  blurActiveItem,
  clearActiveItem,
  getActiveLayerItem,
  getNavigableItems,
  setActiveItem,
} from "./listPanel/cursor.js";
import { ListPanel } from "./listPanel/index.js";
import {
  handleDblClick,
  handleKeyDown,
  handleOutsideMousedown,
} from "./listPanel/keyboard.js";
import {
  colorLayerName,
  initTypesAndVisibility,
  rebuildList,
  refreshTreeConnectors,
  renderInitialList,
  repaintRowContent,
} from "./listPanel/list.js";
import { displayName } from "./listPanel/rowView.js";
import {
  applyVisibility,
  getLayerItems,
  handleChange,
  syncNoBasemap,
  syncToggleAll,
  toggleAll,
} from "./listPanel/visibility.js";
import { closeAttrsPanel, openAttrsPanel } from "./overlayPanel/attr.js";
import { closeFilterPanel, openFilterPanel } from "./overlayPanel/filter.js";
import { OverlayPanel } from "./overlayPanel/index.js";
import { closeMoreMenu, openMoreMenu, openRoleMenu } from "./overlayPanel/menu.js";
import { finishRename, renameLayer } from "./overlayPanel/rename.js";
import { intentVisibleOf } from "./projection.js";
import type { ScopeSubscription } from "./scope.js";
import {
  applyIntentState,
  deletePersistedLayerState,
  loadPersistedState,
  saveFoldState,
  saveNamesState,
  saveState,
  setVisibleIntent,
} from "./state.js";
import { applyBorderToLayer, replayDeclaredBorder } from "./style/border.js";
import { applyIconToLayer } from "./style/icon.js";
import { applyIconColorToLayer } from "./style/iconColor.js";
import {
  applyStyleLabelState,
  closeStylePanel,
  invalidateFields,
  openStylePanel,
  replayDeclaredFill,
  replayFillState,
} from "./style/index.js";
import {
  applyMarkerColorToLayer,
  replayDeclaredMarkerColor,
} from "./style/markerColor.js";
import { applySizeToLayer } from "./style/size.js";
import {
  disposeStyleApplyOwner,
  disposeStyleDimApplies,
  setStyleApplyFailureReporter,
} from "./style/styleBag.js";
import type { LayerUI as LayerUISurface } from "./surface.js";
import {
  type ControlEventProducer,
  type EventBus,
  ensureEvents,
} from "#core/event/index.js";
import {
  type ColorHandle,
  type OrderView,
  refreshAggregates,
} from "#core/layer/index.js";
import type { ConfigLayer } from "#foliplus/config-schema.js";
import { createTimers } from "#platform/timer.js";
import type { Logger, Timers } from "#platform/type.js";

/** UI Controller for LayerControl.
 *  Per-panel state lives on one of three view subsystems:
 *  - listPanel:        fold state, cursor index, drag state
 *  - overlayPanel:     floating panels (menu / attrs / rename / style)
 *  - focusController:  focus spotlight + inverse mask
 *
 *  Cross-cutting code reads state through the subsystem handle
 *  (`ui.listPanel.foldedRoles`, `ui.overlayPanel.surface`, etc.);
 *  each subsystem owns the field and there is no compat layer.
 */
class LayerUI implements LayerUISurface {
  controller: LayerController;
  /** Per-map event bus — bound once in the constructor (ensure-style getters
   *  return the cached instance, so hold it like the logger does). */
  events: EventBus;
  /** Owner capability for component-owned events; null in bare test hosts. */
  eventProducer: ControlEventProducer | null;
  /** Component config — carried on the instance so the ui/* modules read it
   *  from `ui.config` instead of a module-level free variable. */
  config: ConfigLayer;
  /** Translator bound to `config`, forwarded from the module const. */
  translate: (key: string) => string;
  /** Unscoped translator for the shared `foliplus.*` vocabulary (the label
   *  controls the style panel shares with HeatmapControl). Kept beside `translate` so
   *  a test can inject either independently. */
  _: (key: string) => string;
  /** Component logger — every ui/* module reads diagnostics through `ui.log`
   *  so all LayerControl output shares one `[LayerControl]` prefix. Bound at
   *  construction from the runtime env (`env.log`), which is the same
   *  instance the controller holds. */
  log: Logger;
  /** The panel's timer owner: every delayed effect (settle pass, deferred
   *  rename teardown, delete-confirm disarm, focus auto-dismiss, opacity
   *  repaint) is named here, and one teardown step disposes the owner. */
  readonly timers: Timers;
  /** Visibility-input version, bumped only by the write funnels. */
  panelVersion = 0;
  /** View subsystem: row layout state (fold, cursor, drag). */
  listPanel: ListPanel;
  /** View subsystem: floating panels (menu / attrs / rename / style). */
  overlayPanel: OverlayPanel;
  /** View subsystem: focus spotlight + inverse mask. */
  focusController: FocusController;
  /** Per-layer intent store — the single source for every user-chosen
   *  dimension (visible / fill / border / opacity / zoomRange / name /
   *  label). Absent key = never touched. Provenance rides the same
   *  `IntentRow` beside the values (`IntentRow.provenance`).
   *
   *  Domain-owned: `ui.c.domain.intentStore` is the single instance and
   *  every ui/* reader goes through this getter. Read-only — callers that
   *  need a different store must inject it on the controller side (tests do
   *  this via `makeLayerUIMock`'s `extra.intentStore` override, which
   *  shadows the getter on the mock object). */
  get intentStore(): LayerIntentStore {
    return this.c.domain.intentStore;
  }
  /** Author-declared visibility overrides: ids whose default is not the
   *  registry declaration (the color basemap's hidden policy) or was
   *  observed after registration. The registry's `LayerRecord.isShown` stays the
   *  declared source; this map only records what the panel has seen or
   *  overridden. Absent = read the registry. */
  private readonly authorDefaults = new Map<string, boolean>();
  currentColor: string;
  /** Lazy-created color basemap surface — the pane-owned canvas that carries
   *  the fill. Built on first show (via `factory.createColor`), which also
   *  upserts the LayerRecord so the pane participates in `enforceOrder`.
   *  Null until the color basemap is first displayed. */
  colorSurface: ColorHandle | null;
  /** Cleanup for the geometry-focus marquee (focusin/focusout). */
  geometryMarqueeCleanup?: (() => void) | null;
  declare onChange: ((event: Event) => void) | null;
  declare onClick: ((event: Event) => void) | null;
  declare onFocusIn: ((event: FocusEvent) => void) | null;
  declare onFocusOut: ((event: FocusEvent) => void) | null;
  declare onDragStart: ((event: DragEvent) => void) | null;
  declare onDragOver: ((event: DragEvent) => void) | null;
  declare onDragLeave: ((event: DragEvent) => void) | null;
  declare onDragEnd: ((event: DragEvent) => void) | null;
  declare onDrop: ((event: DragEvent) => void) | null;
  /** Double-click handler: focus the map on the row's layer. */
  onDblClick: ((event: MouseEvent) => void) | null;
  /** Click handler for the "more" (⋮) button. */
  onMoreClick: ((event: Event) => void) | null;
  /** Listen-map handler to detect clicks outside the open menu. */
  onMoreMapClick: ((event: L.LeafletEvent) => void) | null;
  /** Map zoomend handler — re-evaluates every layer's effective-shown after
   *  a zoom change so a layer whose range excludes the new level is hidden
   *  (and vice versa). Writes through the single pipeline, never touches
   *  intents.visible / overrides. */
  onZoomEnd: (() => void) | null;
  /** Unsubscribe function for LAYER_CONTENT_CHANGED. */
  unsubscribeContentChange: (() => void) | null;
  /** Unsubscribe for the control-attached ready signal. */
  unsubscribeControlAttached: (() => void) | null;
  unsubscribeEscape: (() => void) | null;
  /** Unsubscribers for the controller-driven layer-signal events (item add /
   *  update / refresh, list rebuild, role count change, no-basemap
   *  change, content invalidation). Batched into one array so a single
   *  unbind call tears down every listener; the controller no longer drives
   *  these UI methods directly. */
  unsubscribeLayerSignals: ScopeSubscription[];

  constructor(
    controller: LayerController,
    env: {
      translate: (key: string) => string;
      _: (key: string) => string;
      log: Logger;
      config: ConfigLayer;
      eventProducer?: ControlEventProducer | null;
    },
  ) {
    this.controller = controller;
    this.events = ensureEvents(this.c.map);
    this.eventProducer = env.eventProducer ?? null;
    this.config = env.config;
    this.translate = env.translate;
    this._ = env._;
    this.log = env.log;
    // The style scheduler's trailing frames need an async failure channel:
    // the operation that scheduled them has long returned, so a throw can
    // no longer ride its error contract. Route it to the map's diagnostic
    // hook — the same channel notification consumer failures use — so a
    // host observes it instead of catching a stray rAF error. The reporter
    // is scoped to this UI: another LayerControl's late frame reports to
    // its own map, and this one stops reporting once the UI is released.
    setStyleApplyFailureReporter(failure => {
      this.c.map.foliplus?.onError?.(failure.source, failure.error);
    }, this);
    this.timers = createTimers();
    this.listPanel = new ListPanel();
    this.overlayPanel = new OverlayPanel();
    this.focusController = new FocusController();
    // Seed the author's declared default off the registry, which carries
    // `isShown` from the Python config (data[].isShown), before any policy moves
    // layers. Late registrations (Heatmap / Measure) have no data[] entry and
    // get the same seed in `insertLateRow`.
    for (const layerInfo of this.c.layers) {
      seedAuthorVisible(this, layerInfo);
    }
    this.currentColor = CONST.COLOR.DEFAULT;
    this.colorSurface = null;
    this.unsubscribeContentChange = null;
    this.unsubscribeControlAttached = null;
    this.unsubscribeEscape = null;
    this.unsubscribeLayerSignals = [];
    this.onDblClick = null;
    this.onMoreClick = null;
    this.onMoreMapClick = null;
    this.onZoomEnd = null;
  }

  /** Alias for convenience */
  get c() {
    return this.controller;
  }

  /** The attached panel container. Null before attachUI() and after a
   *  teardown — the type says so, because a subscriber can retire the control
   *  inside any notify and every continuation then has to decide for itself
   *  whether it still has a panel to paint into. */
  get uiContainer(): HTMLElement | null {
    return this.c.uiContainer;
  }

  /** Whether the panel is still attached. A subscriber can retire the control
   *  inside any notify, so a continuation that reached into the panel without
   *  asking first would deref a null container. */
  get isLive(): boolean {
    return !!this.uiContainer;
  }

  /**
   * Attach UI to the given container div.
   * @param {HTMLElement} containerDiv - The panel-content div.
   */
  attachUI(containerDiv: HTMLElement) {
    return attachUI(this, containerDiv);
  }

  /** Load every persisted dimension in one call. */
  bindEvents() {
    return bindLayerEvents(this);
  }

  /** Called when a layer's content changes (count or type may shift at runtime).
   *  Re-computes geometry type so a layer that mixes geometry through the
   *  createLayers API (Point + LineString, etc.) shows the correct icon,
   *  not the one cached at initial attach. */
  onLayerContentChanged(id: string) {
    return onLayerContentChanged(this, id);
  }

  /** Repaint row content through the one keyed commit (all rows, or one). */
  repaintRowContent(layers?: ReadonlySet<string>) {
    return repaintRowContent(this, layers);
  }

  /** Re-derive each member row's tree connector (├ vs └) from the layout. */
  refreshTreeConnectors() {
    return refreshTreeConnectors(this);
  }

  unbindEvents() {
    return unbindEvents(this);
  }

  // ── delegates: state ──
  loadPersistedState() {
    return loadPersistedState(this);
  }
  saveFoldState() {
    return saveFoldState(this);
  }
  setVisibleIntent(id: string, isVisible: boolean, shouldPersist: boolean = true) {
    return setVisibleIntent(this, id, isVisible, shouldPersist);
  }
  saveState() {
    return saveState(this);
  }
  /** The one version writer. Every visibility-input funnel calls this after
   *  its write lands; aggregate caches compare only this number. */
  bumpPanelVersion() {
    this.panelVersion += 1;
    // The resolved View owns the role tables: refresh them at the one version
    // writer, so every reader sees a table for this version (no control cache).
    // Before the first order apply there is no View yet; the first bump after
    // it fills the tables.
    const view: OrderView | undefined = this.c.orderView();
    if (view) refreshAggregates(view, id => intentVisibleOf(this, id));
  }
  /** The author's declared visibility for one id, or undefined when this id
   *  was never seeded — callers supply the fallback themselves (`?? true`).
   *  Absent and a stored `false` are distinct states here, which is why
   *  {@link hasAuthorVisible} exists separately. The declaration itself is
   *  read from the registry at the seed points, never re-derived here. */
  getAuthorVisible(id: string): boolean | undefined {
    return this.authorDefaults.get(id);
  }
  /** Whether a default was ever seeded for this id. True also for a stored
   *  `false` — {@link getAuthorVisible} cannot tell that from an id that was
   *  never seeded, both collapse to undefined. */
  hasAuthorVisible(id: string): boolean {
    return this.authorDefaults.has(id);
  }
  /** Author-default visibility write funnel: the override write and the version
   *  bump are one operation, so a seed/reset cannot leave a stale count. An
   *  unchanged value does not bump — seeding N layers at attach must not
   *  invalidate N aggregate reads. */
  setAuthorVisible(id: string, isVisible: boolean) {
    if (this.getAuthorVisible(id) === isVisible) return;
    this.authorDefaults.set(id, isVisible);
    this.bumpPanelVersion();
  }
  /** Replay stored state for one layer (or every layer) and return the round.
   *  This method does NOT publish: it collects what moved so the caller can
   *  settle its own rows, counts and chrome first, then `announceCommits` itself.
   *  Calling it and ignoring the result silently drops the notifications. */
  applyIntentState(id?: string): VisibilityCommitBatch {
    const moved = applyIntentState(this, id);
    // The executor carries visible / opacity / zoomRange only. Border, fill
    // and size are direct Leaflet writes (setStyle / setRadius), so without
    // their own replay a reload would restore the drawer's swatch while the
    // map kept the author's values. Hooked here rather than in state.ts to keep state.ts free of
    // style-row imports (border.js and fill.js import state.js for
    // markOverride/saveState).
    //
    // Both dimensions enumerate provenance — the single source of truth
    // for which layers the user actually touched. Border's map-union
    // enumeration and fill's provenance loop were asymmetric: a value in
    // `intent.borderColor` that was never recorded as an override would replay
    // for border but not for fill, and vice versa, so a reload could restore
    // the drawer's swatch for one dimension while leaving the map with the
    // author's for the other.
    //
    // The round goes back to the caller rather than out of here: the entry that
    // owns the replay also owns the rows, counts and chrome it has to settle
    // before announcing, and only it knows when that is done.
    const layerIds = id !== undefined ? [id] : this.intentStore.intentSetIds();
    for (const layerId of layerIds) {
      applyBorderToLayer(this, layerId);
      replayFillState(this, layerId);
      applySizeToLayer(this, layerId);
      applyIconToLayer(this, layerId);
      applyIconColorToLayer(this, layerId);
      applyMarkerColorToLayer(this, layerId);
    }
    // Author-declared fills are read-time defaults, not stored overrides, so
    // the provenance loop above never reaches a layer the user left alone.
    // The attach sweep is the only pass that covers the initial registry, so
    // replay them here — otherwise a declared ramp stays unpainted until the
    // first panel touch. (The id-specified path above already replayed its
    // own layer; this is the full-sweep half.)
    if (id === undefined) {
      for (const layerInfo of this.c.layerRegistry.layers) {
        replayDeclaredFill(this, layerInfo.id);
        replayDeclaredBorder(this, layerInfo.id);
        replayDeclaredMarkerColor(this, layerInfo.id);
      }
    }
    return moved;
  }
  deletePersistedLayerState(layerId: string) {
    return deletePersistedLayerState(this, layerId);
  }
  saveNamesState() {
    return saveNamesState(this);
  }
  // ── delegates: list ──
  initTypesAndVisibility() {
    return initTypesAndVisibility(this);
  }
  renderInitialList() {
    return renderInitialList(this);
  }
  colorLayerName() {
    return colorLayerName(this);
  }
  displayName(id: string) {
    return displayName(this, id);
  }
  rebuildAfterLayoutChange() {
    // The rebuild entry owns rows, counts, readiness and the round; a caller
    // that just moved a layer only has to ask for it.
    return rebuildList(this);
  }

  // ── delegates: visibility ──
  getLayerItems(role: string) {
    return getLayerItems(this, role);
  }
  toggleAll(role: string, newState: boolean) {
    return toggleAll(this, role, newState);
  }
  syncToggleAll(role: string) {
    return syncToggleAll(this, role);
  }
  syncNoBasemap() {
    return syncNoBasemap(this);
  }
  applyVisibility(id: string, isVisible: boolean) {
    return applyVisibility(this, id, isVisible);
  }
  /** The user's stored visibility choice for a layer id (persisted intent
   *  or the author's declared default). This is the panel checkbox's fact,
   *  not the map's membership — the projection's `effectiveShown` composes
   *  intent with policy and is what the map reflects. Only LayerController
   *  (via the `intentVisible` API slot) and tests reach this through LayerUI;
   *  everything internal calls the module function directly. */
  intentVisible(id: string) {
    return intentVisibleOf(this, id);
  }
  applyProjection(layerId: string) {
    return applyProjection(this, layerId);
  }
  /** Sweep every layer's projection and return the round. Same contract as
   *  `applyIntentState`: the sweep's side effects land here, the notifications
   *  are the caller's — ignore the result and the round is dropped. */
  applyProjectionAll() {
    return applyProjectionAll(this);
  }
  handleChange(event: Event) {
    return handleChange(this, event);
  }

  // ── delegates: keyboard ──
  /** The row element the roving cursor points at (null when no cursor). Kept
   *  on the shell rather than imported by `focus/index.ts` from
   *  `listPanel/keyboard.js`: `keyboard.js` already imports
   *  `../focus/index.js` for the focus-disabled hints, so a value import
   *  back from `focus/index.js` would re-close that cycle. Callers reach it
   *  through the `ui` instance they already hold, never as a free
   *  function. */
  activeLayerItem() {
    return getActiveLayerItem(this);
  }
  getNavigableItems() {
    return getNavigableItems(this);
  }
  setActiveItem(index: number) {
    return setActiveItem(this, index);
  }
  blurActiveItem() {
    return blurActiveItem(this);
  }
  clearActiveItem() {
    return clearActiveItem(this);
  }
  handleOutsideMousedown(event: MouseEvent) {
    return handleOutsideMousedown(this, event);
  }
  handleKeyDown(event: KeyboardEvent) {
    return handleKeyDown(this, event);
  }
  handleDblClick(event: MouseEvent) {
    return handleDblClick(this, event);
  }

  // ── delegates: color / menu / attrs / rename / focus ──
  showSolidBasemap(color: string) {
    return showSolidBasemap(this, color);
  }
  hideSolidBasemap() {
    return hideSolidBasemap(this);
  }
  resetSolidBasemap() {
    return resetSolidBasemap(this);
  }
  openMoreMenu(item: HTMLElement) {
    return openMoreMenu(this, item);
  }
  openRoleMenu(item: HTMLElement) {
    return openRoleMenu(this, item);
  }
  closeMoreMenu(setFocus: boolean) {
    return closeMoreMenu(this, setFocus);
  }
  openAttrsPanel(item: HTMLElement) {
    return openAttrsPanel(this, item);
  }
  closeAttrsPanel(setFocus: boolean) {
    return closeAttrsPanel(this, setFocus);
  }
  openStylePanel(layerId: string) {
    return openStylePanel(this, layerId);
  }
  closeStylePanel(setFocus: boolean) {
    return closeStylePanel(this, setFocus);
  }
  openFilterPanel(item: HTMLElement) {
    return openFilterPanel(this, item);
  }
  closeFilterPanel(setFocus: boolean) {
    return closeFilterPanel(this, setFocus);
  }
  /** Part of the surface `controller` drives (`unregisterLayer` drops a layer's
   *  cached field list). Peer ui/ modules call the module function directly
   *  instead — see the sibling-import convention from #296. */
  invalidateFields(layerId: string) {
    return invalidateFields(this, layerId);
  }
  /** Unregister teardown for the style-apply schedulers: cancel any pending
   *  rAF walk and free the Map entries (every face — fill / stroke / size /
   *  label — in one pass) so a churning map cannot accumulate boxes keyed by
   *  dead ids. Manager drives this from `unregisterLayer` — the single drop
   *  hook — and the drop is scoped to this UI. */
  disposeStyleDimApplies(layerId: string) {
    return disposeStyleDimApplies(layerId, this);
  }
  /** Release everything this UI owns in the style-apply scheduler: pending
   *  frames cancelled and the failure reporter detached. Scoped to this UI —
   *  another map's in-flight writes are not touched. Idempotent; the
   *  controller calls it on destroy and `unbindEvents` calls it on a
   *  standalone teardown. */
  disposeStyleApplies() {
    return disposeStyleApplyOwner(this);
  }
  /** Spy-sensitive entry point: the CONTROL_ATTACHED re-entry test asserts this
   *  ran, and `vi.spyOn` needs a method on the instance (an imported function
   *  is captured at load time). Kept for the same reason #296 kept the menu
   *  and rename hubs. */
  applyStyleLabelState() {
    return applyStyleLabelState(this);
  }
  renameLayer(layerId: string) {
    return renameLayer(this, layerId);
  }
  finishRename(restoreText?: boolean) {
    return finishRename(this, restoreText);
  }
  focusLayer(layerId: string) {
    return focusLayer(this, layerId);
  }
  focusFolder(folderKey: string) {
    return focusFolder(this, folderKey);
  }
  isFocusing() {
    return isFocusing(this);
  }
  cancelFocus() {
    return cancelFocus(this);
  }
  // ── focus helpers (also used internally by focus.ts) ──
}

export { LayerUI };
