// control/LayerControl/domain/borderWrite — the single LayerAPI.setBorder write funnel: validate in the core seam, then commit owned or delegated style once.
//
// Owned vector layers land through the styleBag scheduler, whose flush is the
// real commit point; the origin therefore rides the scheduled box. Delegated
// layers (HeatmapControl/MeasureControl) commit synchronously through their
// styleApply hook and the core funnel announces once. The part owns no state:
// every controller fact is an explicit dependency, so the controller keeps
// only the LayerAPI forwarding.
import type { LayerUI } from "../ui/index.js";
import { getDimension } from "../ui/style/registry.js";
import { writeDimension } from "../ui/style/styleDimensionWriter.js";
import type { EventOrigin } from "#core/event/index.js";
import {
  type BorderPatch,
  DIM,
  type LayerRegistry,
  borderPatch,
  commitStyle,
} from "#core/layer/index.js";

interface BorderWriteDeps {
  uiOf: () => LayerUI | null;
  registryOf: () => LayerRegistry;
  warn: (message: string, ...args: unknown[]) => void;
}

/** Zero-state part: one write funnel over injected controller accessors. */
const createBorderWritePart = (deps: BorderWriteDeps) => {
  const { uiOf, registryOf, warn } = deps;
  return {
    commit(id: string, patch: BorderPatch, origin: EventOrigin): boolean {
      const layerInfo = registryOf().get(id);
      if (!layerInfo) return false;
      const next = borderPatch({}, patch);
      if (!next.changed) return false;
      const events = uiOf()?.events;
      const apply = layerInfo.styleApply;
      if (typeof apply === "function") {
        const write = (): boolean => apply({ border: next.value });
        return events ? commitStyle(events, id, write, origin) : write();
      }
      const ui = uiOf();
      if (!ui) {
        warn("setBorder called before the panel is attached; no-op");
        return false;
      }
      const dim = getDimension(DIM.BORDER);
      if (!dim?.write || !dim.gate(ui, id)) return false;
      writeDimension(DIM.BORDER, ui, id, next.value, origin);
      return true;
    },
  };
};

export { createBorderWritePart };
