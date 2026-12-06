// control/HeatmapControl/ui/scan — initial map scan with control-attached and settle passes.
import { rebuildLayerDropdown, updateFieldSelector } from "./field.js";
import { type HeatmapControlUI } from "./type.js";
import { EVENTS, ensureEvents } from "#core/event/index.js";
import { HINT_DURATION } from "#core/overlay/index.js";

/**
 * Scan the map for point layers. Driven by the ready signal instead of a
 * retry loop: an immediate first pass, a re-scan on every CONTROL_ATTACHED
 * (a control — usually LayerControl — finishing attach), and a final pass
 * one macrotask later to settle the "no point layers" hint — every control
 * attaches in the same synchronous script stack, so by then the layer set is
 * final (dynamic layer changes after that flow through LAYER_CHANGE in the
 * manager). Returns a cleanup that unsubscribes.
 */
const initScan = (ctrl: HeatmapControlUI): (() => void) => {
  let done = false;

  const scan = (final: boolean): void => {
    if (done) return;
    try {
      ctrl.mgr.scanMapLayers();
    } catch {
      // scanMapLayers may throw when LayerControl is missing (e.g.
      // map.foliplus.LayerAPI is the lightweight stub that lacks the
      // full registry methods). The error is harmless — we just
      // treat it as "no layers found" and continue to the hint logic.
    }
    if (ctrl.mgr.pointLayers.length > 0) {
      rebuildLayerDropdown(ctrl);
      // Mark scanned only after the first rebuild completes, so the
      // one-shot single-layer auto-select inside buildLayerListItems can
      // still fire for the initial map load but never again afterwards.
      ctrl.mgr.hasScanned = true;
      // Restore path: rebuild only syncs the dropdown value — refresh the
      // field selector and draw the saved layer so a reload shows the saved
      // configuration without waiting for user input.
      if (ctrl.mgr.selectedLayerId) {
        updateFieldSelector(ctrl);
        if (!ctrl.mgr.cachedFeatures) ctrl.mgr.renderHexagons();
      }
      ctrl.ctrl?.setAttribute("data-ready", "true");
      done = true;
      cleanup();
    } else if (final) {
      // Settle: no drawable point layer showed up. Distinguish the three
      // causes so the hint points the user at the right fix:
      // isLayerControl===false means only the lightweight LayerAPI stub is
      // installed (no LayerControl added); hasHiddenPointLayers means the
      // layers exist but LayerControl has every one unchecked; otherwise the
      // map really has no point layer.
      const missingLayerControl = !ctrl.mgr.map.foliplus?.LayerAPI?.isLayerControl;
      // Each key stays a literal T("...") call: the locale guard proves a
      // table entry is used by scanning for the call, not for the key name.
      const hintText = missingLayerControl
        ? ctrl.T("no_layercontrol")
        : ctrl.mgr.hasHiddenPointLayers
          ? ctrl.T("no_visible_layer")
          : ctrl.T("no_layer");
      ctrl.mgr.map.foliplus!.hint.set(ctrl.config.name, "", hintText, {
        duration: HINT_DURATION.LONG,
      });
      ctrl.mgr.hasScanned = true;
      ctrl.ctrl?.setAttribute("data-ready", "true");
      done = true;
      cleanup();
    }
  };

  const events = ensureEvents(ctrl.mgr.map);
  const cleanup = events.on(EVENTS.CONTROL_ATTACHED, () => scan(false));

  // Settle after the synchronous attach sequence: a control that attached
  // before this subscription (e.g. LayerControl added before Heatmap) is
  // covered by the immediate pass below; the final pass here ends the
  // initial scan. No fixed delay — the attach stack is synchronous.
  ctrl.timers.timeout("settle-scan", () => scan(true), 0);

  scan(false);

  return () => {
    if (done) return;
    done = true;
    cleanup();
  };
};

export { initScan };
