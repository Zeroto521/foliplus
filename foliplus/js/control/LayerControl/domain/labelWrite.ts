// control/LayerControl/domain/labelWrite — the single label write funnel: merge in the core seam, then land intent, repaint and storage in order.
//
// Pure relocation of the controller's setLabel body. The part owns no state: every controller fact (panel, registry, label manager, warning sink) is an explicit dependency, so the public write path has exactly one owner. It exposes a pre-validated plan (used by the unified setStyle so every domain is checked before any is written) and the single-domain commit. The announcement is the core style funnel's (core/layer/runtime/styleCommit): the origin is the caller's, never a default.
import type { LabelManager } from "../label/index.js";
import type { StyleWritePlan } from "../type.js";
import type { LayerUI } from "../ui/index.js";
import { getDimension } from "../ui/style/registry.js";
import type { EventOrigin } from "#core/event/index.js";
import {
  DIM,
  type LabelConfig,
  type LayerRegistry,
  commitStyle,
  labelPatch,
} from "#core/layer/index.js";

interface LabelWriteDeps {
  uiOf: () => LayerUI | null;
  registryOf: () => LayerRegistry;
  labelOf: () => LabelManager;
  warn: (message: string, ...args: unknown[]) => void;
}

/** Zero-state part: one write funnel over injected controller accessors. */
const createLabelWritePart = (deps: LabelWriteDeps) => {
  const { uiOf, registryOf, labelOf, warn } = deps;

  /** Validate the patch against the same seam the write uses, without writing.
   *  Null = refused (unknown id, detached panel, no capability, no valid
   *  field); a plan with `changed: false` is a valid no-op. */
  const plan = (id: string, patch: Partial<LabelConfig>): StyleWritePlan | null => {
    const layerInfo = registryOf().get(id);
    if (!layerInfo) return null;
    const apply = layerInfo.styleApply;
    if (typeof apply === "function") {
      const patchOf = labelPatch({} as LabelConfig, patch);
      if (!patchOf.changed) return null;
      return {
        changed: true,
        announces: true,
        commit: () => apply({ label: patchOf.value }),
      };
    }
    const ui = uiOf();
    if (!ui) {
      warn("setLabel called before the panel is attached; no-op");
      return null;
    }
    // Same two-layer gate the panel row and getStyle use: a surface that
    // cannot carry labels must not accept a write it can never paint.
    if (!(getDimension(DIM.LABEL)?.gate(ui, id) ?? false)) return null;
    const label = labelOf();
    const next = labelPatch(label.getConfig(id), patch);
    // An empty or wholly wrong-typed patch is not a choice: refuse the whole
    // write instead of stamping an intent record that only repeats the value.
    if (!next.changed) return null;
    return {
      changed: true,
      announces: true,
      commit: () => {
        label.setConfig(id, next.value);
        label.renderLabels(id);
        ui.saveState();
        return true;
      },
    };
  };

  return {
    plan,
    setLabel(id: string, patch: Partial<LabelConfig>, origin: EventOrigin): boolean {
      const write = plan(id, patch);
      if (!write || !write.changed) return false;
      const events = uiOf()?.events;
      return events ? commitStyle(events, id, write.commit, origin) : write.commit();
    },
  };
};

export { createLabelWritePart };
