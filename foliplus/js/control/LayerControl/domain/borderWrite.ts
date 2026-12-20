// control/LayerControl/domain/borderWrite — the single border write funnel: validate in the core seam, then commit owned or delegated style once.
//
// Owned vector layers land through the styleBag scheduler, whose flush is the
// real commit point; the origin therefore rides the scheduled box. Delegated
// layers (HeatmapControl/MeasureControl) commit synchronously through their
// styleApply hook and the core funnel announces once. The part owns no state:
// every controller fact is an explicit dependency, so the controller keeps
// only the forwarding. It exposes a pre-validated plan (the unified setStyle
// checks every domain before writing any) and the single-domain commit.
import type { StyleWritePlan } from "../type.js";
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

  /** Validate the patch against the same seam the write uses, without writing.
   *  Null = refused (unknown id, detached panel, no capability, no valid
   *  field). `announce` decides whether the owned styleBag flush publishes;
   *  the unified setStyle passes false because it announces once itself. */
  const plan = (
    id: string,
    patch: BorderPatch,
    origin: EventOrigin,
    announce: boolean,
  ): StyleWritePlan | null => {
    const layerInfo = registryOf().get(id);
    if (!layerInfo) return null;
    const next = borderPatch({}, patch);
    if (!next.changed) return null;
    const apply = layerInfo.styleApply;
    if (typeof apply === "function") {
      return {
        changed: true,
        announces: true,
        commit: () => apply({ border: next.value }),
      };
    }
    const ui = uiOf();
    if (!ui) {
      warn("setBorder called before the panel is attached; no-op");
      return null;
    }
    const dim = getDimension(DIM.BORDER);
    if (!dim?.write || !dim.gate(ui, id)) return null;
    return {
      changed: true,
      announces: false,
      commit: () => {
        writeDimension(DIM.BORDER, ui, id, next.value, { origin, announce });
        return true;
      },
    };
  };

  return {
    plan,
    commit(id: string, patch: BorderPatch, origin: EventOrigin): boolean {
      const write = plan(id, patch, origin, true);
      if (!write) return false;
      const events = uiOf()?.events;
      return write.announces && events
        ? commitStyle(events, id, write.commit, origin)
        : write.commit();
    },
  };
};

export { createBorderWritePart };
