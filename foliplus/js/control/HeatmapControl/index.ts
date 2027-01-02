import * as CONST from "./const.js";
import * as SVGs from "./icon.js";
import { HeatmapManager } from "./manager/index.js";
import { bindControls, initScan, onPanelCollapse, onPanelExpand } from "./ui/index.js";
import { coreOwnerNamespace } from "#core/controlIdentity.js";
import { ensureLayerApi } from "#core/layer/index.js";
import {
  bindControlZoomRange,
  isolatePanelElement,
  panelOverlayFor,
} from "#core/leaflet/index.js";
import { defineControl } from "#core/lifecycle/index.js";
import type { ConfigHeatmap } from "#foliplus/config-schema.js";
import { finalize } from "#platform/finalize.js";
import { createTimers } from "#platform/timer.js";
import type { Timers } from "#platform/type.js";
import { type SchemePicker, bindFoldOverlay, createPanelControl } from "#ui/index.js";

class HeatmapControl extends defineControl<never, ConfigHeatmap>({
  config: CONFIG as ConfigHeatmap,
  ...coreOwnerNamespace(CONST.IDENTITY.namespace),
  expectedIdentity: { version: __FOLIPLUS_VERSION__, schema: __FOLIPLUS_SCHEMA__ },
  icon: SVGs.ICON_HEXAGON,
  setup: () => ensureLayerApi(map),
}) {
  /** Backing store for the lazy `mgr` accessor. */
  private manager: HeatmapManager | null = null;
  schemePicker: SchemePicker | null;
  declare ctrl: HTMLElement;
  declare layerSelect: HTMLSelectElement;
  declare extraBody: HTMLElement;
  declare aggSelect: HTMLSelectElement;
  declare fieldWrap: HTMLElement;
  declare fieldSelect: HTMLSelectElement;
  declare methodSelect: HTMLSelectElement;
  declare classSelect: HTMLSelectElement;
  declare schemeControlWrap: HTMLElement;
  declare schemeBar: HTMLElement;
  declare schemeBarInner: HTMLElement;
  declare schemeSelectHidden: HTMLSelectElement;
  /** The control's timer owner: the initial settle pass is named here and the
   *  destroy sequence disposes the owner, so a removed control cannot re-enter
   *  scan() just to have its own done flag refuse the work. startScan() installs
   *  a fresh owner on every add, so a re-added control can schedule again. */
  timers: Timers = createTimers();
  initScanCleanup: (() => void) | null = null;
  schemePickerCleanup: (() => void) | null = null;
  toggleDropdown: (() => void) | null = null;
  selectScheme: ((index: number) => void) | null = null;

  constructor(options?: L.ControlOptions) {
    super(options);
    this.schemePicker = null;
    this.schemePickerCleanup = null;
    this.toggleDropdown = null;
    this.selectScheme = null;
  }

  get mgr(): HeatmapManager {
    if (!this.manager) {
      const mgr = new HeatmapManager(map, {
        translate: this.translate,
        log: this.log,
        config: this.config,
      });
      // Store before init: a throw leaves the partial manager reachable for
      // destroy(). It is reused, not retried; destroy() nulls it for a re-add.
      this.manager = mgr;
      mgr.init();
    }
    return this.manager;
  }

  buildDom() {
    const { container, ctrl, panelContent, destroy } = createPanelControl({
      cssClass: CONST.CLASSES.HEATMAP_CTRL,
      isolate: isolatePanelElement,
      toggleTitle: this.translate("title"),
      toggleSvg: SVGs.ICON_HEXAGON,
      panelTitle: this.translate("title"),
      closeTitle: this.translate("close_title"),
      collapseOnOutside: this.config.isCollapsedOnOutside,
      // The author's declared starting state; Heatmap keeps no cross-session
      // open intent, so a reload returns to this default.
      initialOpen: this.config.isPanelOpen,
      // The registry owns outside-press dismissal; skip the factory's
      // document click listener so the exclusivity contract is the single mechanism.
      skipOutsideCollapse: true,
      // The panel hooks are the fold writer's notifications; they replace the
      // class-attribute observer (a DOM projection read) that used to do this.
      onExpand: () => {
        fold.groupOpen();
        onPanelExpand(this);
      },
      onCollapse: () => onPanelCollapse(this),
    });
    // The registry entry makes this panel exclusive against the other map
    // surfaces (row panels, the LayerControl menu) instead of the old document
    // click listener that a stopPropagation could kill.
    const fold = bindFoldOverlay({
      overlay: panelOverlayFor(this.mgr.map),
      container: ctrl,
      id: "heatmap.panel",
      exclusiveGroup: "map:panel",
      canClose: () => this.config.isCollapsedOnOutside !== false,
    });
    // See LayerControl.buildDom: keeps the factory's document-level listeners
    // from outliving a control that is removed but not garbage-collected.
    // Returns the cleanup (must not call it now): executing the body would
    // detach the registry entry at build time.
    const teardownFold = () => {
      destroy();
      fold.detach();
    };
    this.effect(() => teardownFold);
    this.ctrl = ctrl;
    this.mgr.ui = this;
    bindControls(this, panelContent);
    this.startScan();
    // The component-level zoom_range declaration gates the whole control;
    // the heatmap canvas is not touched (LayerControl still manages it as a
    // layer, exactly as it manages any other declared layer).
    this.effect(() =>
      bindControlZoomRange({
        map,
        container,
        range: this.config.zoomRange,
        log: this.log,
      }),
    );
    return container;
  }

  /** (Re)start the initial layer scan. Runs on every add, so the control
   *  recovers after removeControl + addControl (destroy cancels the old scan).
   *  The scheme picker is created by bindControls and destroyed by
   *  destroy() (via schemePickerCleanup). */
  startScan() {
    // destroy() disposed the previous timer owner, and a disposed owner drops
    // late schedules. buildDom() runs startScan() on every add, so install a
    // fresh owner before initScan schedules the settle pass.
    this.timers = createTimers();
    this.initScanCleanup?.();
    this.initScanCleanup = initScan(this);
  }

  destroy() {
    // Never resolve the lazy `mgr` getter here (defineControl.ts:33-35
    // convention): the getter constructs AND init()s a manager, so tearing
    // down a never-built or already-destroyed control would mount a fresh
    // manager only to tear it down again. The half-mounted case is already
    // covered without a resolution step — the getter stores the manager into
    // `this.manager` BEFORE init(), so a throwing init leaves it reachable,
    // and every step below reads `this.manager` and tolerates null.
    finalize(
      [
        ["detach-scan", () => this.initScanCleanup?.()],
        ["release-timers", () => this.timers.dispose()],
        // The shared scheme picker is destroyed here (permanent teardown);
        // the picker's close() only closes the dropdown for data-clear reuse.
        ["detach-scheme-picker", () => this.schemePickerCleanup?.()],
        ["detach-map-sync", () => this.manager?.mapCleanup?.()],
        [
          "detach-zoom-end",
          () => {
            const mgr = this.manager;
            // `declare` hides the fields init() assigns, so a manager whose
            // init threw can reach here without them.
            if (!mgr?.onZoomEnd) return;
            mgr.onZoomEnd.cancel();
            mgr.map.off("zoomend", mgr.onZoomEnd);
          },
        ],
        [
          "detach-layer-change",
          () => {
            const mgr = this.manager;
            if (!mgr?.onLayerChange) return;
            mgr.onLayerChange.cancel();
            mgr.removeLayerChangeListener();
          },
        ],
        ["detach-view-change", () => this.manager?.removeViewChangeListener?.()],
        ["detach-layer-deleted", () => this.manager?.removeLayerDeletedListener()],
        ["detach-export", () => this.manager?.removeExportListener()],
        // The filter store is map-level and outlives this control; its host
        // entries hold this manager's closures, so release them here. Values
        // and declarations stay for a re-add.
        ["flush-filter-frame", () => this.manager?.flushFilterFrame?.()],
        ["dispose-filter-frame", () => this.manager?.disposeFilterFrame?.()],
        ["unregister-filter-hosts", () => this.manager?.unregisterFilterHosts?.()],
        // Flush any pending write so the last user-initiated change is durable
        // (write-through here, so the flush is a no-op safety net). A storage
        // error is already swallowed inside saveRecord.
        ["flush", () => this.manager?.flush()],
        // Release this instance's record capability: the last handle on the
        // map unregisters the record after the flush above.
        ["dispose-persistence", () => this.manager?.disposePersistence()],
        // clearHeatmapCanvas retires the overlay entry and can raise; the
        // overlay's own destroy is queued after it so the canvas and pane are
        // released either way. It also closes the picker's dropdown through
        // close() on the picker — a no-op once it was destroyed.
        ["clear-canvas", () => this.manager?.clearHeatmapCanvas()],
        ["destroy-overlay", () => this.manager?.overlay.dispose()],
      ],
      failure => this.log.warn(`destroy step "${failure.name}" threw`, failure.error),
    );
    // Resets, not steps: a removed control must end with no manager or cleanup
    // callbacks even when one of the steps above threw.
    const mgr = this.manager;
    if (mgr) mgr.ui = null;
    // Branch-only listener: the filter panel adds the source-content debounce
    // and its subscription after main's finalize list was written, so cancel
    // them here while the manager is still reachable. Everything the finalize
    // steps already cover (map sync, zoom, layer change / delete, export)
    // is not repeated.
    if (mgr?.onSourceContentChange) mgr.onSourceContentChange.cancel();
    mgr?.removeContentChangeListener?.();
    this.manager = null;
    this.initScanCleanup = null;
    this.schemePickerCleanup = null;
    // Drop UI references to the removed DOM so a re-add starts clean.
    this.schemePicker = null;
  }
}

// Instantiate control, then add to map. The initial layer scan runs inside
// buildDom (startScan), so a destroy + re-add re-scans instead of stalling.
const heatmapCtrl = new HeatmapControl({ position: CONFIG.position });

heatmapCtrl.addTo(map);
