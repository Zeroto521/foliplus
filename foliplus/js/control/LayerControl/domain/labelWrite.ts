// control/LayerControl/domain/labelWrite — the single LayerAPI.setLabel write funnel: merge in the core seam, then land intent, repaint and storage in order.
//
// Pure relocation of the controller's setLabel body. The part owns no state: every controller fact (panel, registry, label manager, warning sink) is an explicit dependency, so the public LayerAPI method stays a one-line forwarder and the write path has exactly one owner.
import type { LabelManager } from "../label/index.js";
import type { LayerUI } from "../ui/index.js";
import { getDimension } from "../ui/style/registry.js";
import {
  DIM,
  type LabelConfig,
  type LayerInfoRegistry,
  labelPatch,
} from "#core/layer/index.js";

interface LabelWriteDeps {
  uiOf: () => LayerUI | null;
  registryOf: () => LayerInfoRegistry;
  labelOf: () => LabelManager;
  warn: (message: string, ...args: unknown[]) => void;
}

/** Zero-state part: one write funnel over injected controller accessors. */
const createLabelWritePart = (deps: LabelWriteDeps) => {
  const { uiOf, registryOf, labelOf, warn } = deps;
  return {
    setLabel(id: string, patch: Partial<LabelConfig>): boolean {
      const layerInfo = registryOf().get(id);
      if (!layerInfo) return false;
      // A delegated layer owns its own value store: validate the patch against
      // the same core seam and hand it to the component's one write hook.
      // Persisting it here would be invisible (the provider wins on read).
      const apply = layerInfo.styleApply;
      if (typeof apply === "function") {
        const patchOf = labelPatch({} as LabelConfig, patch);
        if (!patchOf.changed) return false;
        apply({ label: patchOf.value });
        return true;
      }
      const ui = uiOf();
      if (!ui) {
        warn("setLabel called before the panel is attached; no-op");
        return false;
      }
      // Same two-layer gate the panel row and getStyle use: a surface that
      // cannot carry labels must not accept a write it can never paint.
      if (!(getDimension(DIM.LABEL)?.gate(ui, id) ?? false)) return false;
      const label = labelOf();
      const next = labelPatch(label.getConfig(id), patch);
      // An empty or wholly wrong-typed patch is not a choice: refuse it instead
      // of stamping an intent record that only repeats the resolved value.
      if (!next.changed) return false;
      label.setConfig(id, next.value);
      label.renderLabels(id);
      ui.saveState();
      return true;
    },
  };
};

export { createLabelWritePart };
