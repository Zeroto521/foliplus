// control/HeatmapControl/ui/scan — initial map scan with control-attached and settle passes.
import { rebuildLayerDropdown, updateFieldSelector } from "./field.js";
import type { HeatmapControlUI } from "./type.js";
import { EVENTS, ensureEvents } from "#core/event/index.js";
import { HINT_DURATION } from "#core/overlay/index.js";

/**
 * Scan the map for point layers. Driven by the ready signal instead of a
 * retry loop: an immediate first pass, a re-scan on every CONTROL_ATTACHED
 * (a control — usually LayerControl — finishing attach), and a final pass
 * one macrotask later to settle the "no point layers" hint — every control
 * attaches in the same synchronous script stack, so by then the layer set is
 * final (dynamic layer changes after that flow through the core change channel in the
 * manager). Returns a cleanup that unsubscribes.
 */
const initScan = (ctrl: HeatmapControlUI): (() => void) => {
  let isDone = false;

  const scan = (isFinal: boolean): void => {
    if (isDone) return;
    try {
      ctrl.manager.scanMapLayers();
    } catch {
      // scanMapLayers may throw when LayerControl is missing (e.g.
      // map.foliplus.layerApi is the lightweight stub that lacks the
      // full registry methods). The error is harmless — we just
      // treat it as "no layers found" and continue to the hint logic.
    }
    if (ctrl.manager.pointLayers.length > 0) {
      rebuildLayerDropdown(ctrl);
      // Mark scanned only after the first rebuild completes, so the
      // one-shot single-layer auto-select inside buildLayerListItems can
      // still fire for the initial map load but never again afterwards.
      ctrl.manager.state.hasScanned = true;
      // Restore path: rebuild only syncs the dropdown value — refresh the
      // field selector and draw the saved layer so a reload shows the saved
      // configuration without waiting for user input.
      if (ctrl.manager.selectedLayerId) {
        updateFieldSelector(ctrl);
        if (!ctrl.manager.cache.features) ctrl.manager.renderHexagons();
      }
      ctrl.ctrl?.setAttribute("data-ready", "true");
      isDone = true;
      cleanup();
    } else if (isFinal) {
      // Settle: no point layer showed up. Distinguish the two causes so the
      // hint points the user at the right fix: no registered owner means
      // only the lightweight LayerApi stub is installed (no LayerControl
      // added), whereas an owner means LayerControl is present but the map has no
      // point layer. Hidden layers are NOT a cause: LayerControl visibility
      // only controls the map draw, and the heatmap selects its own source.
      const missingLayerControl =
        !ctrl.manager.map.foliplus!.layerApi!.isLayerControlMounted;
      ctrl.manager.map.foliplus!.hint.set(
        ctrl.config.name,
        "",
        ctrl.translate(missingLayerControl ? "no_layercontrol" : "no_layer"),
        { duration: HINT_DURATION.LONG },
      );
      ctrl.manager.state.hasScanned = true;
      ctrl.ctrl?.setAttribute("data-ready", "true");
      isDone = true;
      cleanup();
    }
  };

  const events = ensureEvents(ctrl.manager.map);
  const cleanup = events.on(EVENTS.CONTROL_ATTACHED, () => scan(false));

  // Settle after the synchronous attach sequence: a control that attached
  // before this subscription (e.g. LayerControl added before Heatmap) is
  // covered by the immediate pass below; the final pass here ends the
  // initial scan. No fixed delay — the attach stack is synchronous.
  ctrl.timers.timeout("settle-scan", () => scan(true), 0);

  scan(false);

  return () => {
    if (isDone) return;
    isDone = true;
    cleanup();
  };
};

export { initScan };
