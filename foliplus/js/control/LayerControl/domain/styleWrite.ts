// control/LayerControl/domain/styleWrite — the one public LayerAPI.setStyle commit: validate every named domain, write the changed ones, announce once.
//
// The public patch is grouped by style domain (LayerStylePatch). The domain
// keys are the core dimension registry's `publicPatch` projection, so the
// public surface and the owner routing cannot drift; each domain's owner seam
// (labelWrite / borderWrite) validates and applies it. The announcement is the
// core style funnel's: exactly one LAYER_STYLE_CHANGE when at least one domain
// actually changed, none for a no-op or a throw.
import type { LayerUI } from "../ui/index.js";
import type { createBorderWritePart } from "./borderWrite.js";
import type { createLabelWritePart } from "./labelWrite.js";
import type { EventOrigin } from "#core/event/index.js";
import {
  type LabelConfig,
  type LayerRegistry,
  type LayerStylePatch,
  PUBLIC_STYLE_PATCH,
  announceStyleChange,
  borderPatch,
  commitStyle,
  labelPatch,
} from "#core/layer/index.js";

interface StyleWriteDeps {
  uiOf: () => LayerUI | null;
  registryOf: () => LayerRegistry;
  labelWrite: ReturnType<typeof createLabelWritePart>;
  borderWrite: ReturnType<typeof createBorderWritePart>;
}

/** Zero-state part: one public style write over the per-domain owner seams. */
const createStyleWritePart = (deps: StyleWriteDeps) => {
  const { uiOf, registryOf, labelWrite, borderWrite } = deps;
  return {
    commit(id: string, patch: LayerStylePatch, origin: EventOrigin): boolean {
      const layerInfo = registryOf().get(id);
      if (!layerInfo || !patch || typeof patch !== "object") return false;
      const domains = Object.keys(patch);
      if (domains.length === 0) return false;
      // The registry projection is the one list of public domains: an unknown
      // key is refused before any owner sees the patch.
      if (domains.some(key => !PUBLIC_STYLE_PATCH.has(key))) return false;
      for (const key of domains) {
        const value = (patch as Record<string, unknown>)[key];
        if (
          value !== undefined &&
          (value === null || typeof value !== "object" || Array.isArray(value))
        ) {
          return false;
        }
      }
      const events = uiOf()?.events;
      const apply = layerInfo.styleApply;
      if (typeof apply === "function") {
        // One component call for the whole patch: normalise each named domain
        // through the core seam, then let the component paint once.
        const label =
          patch.label === undefined
            ? undefined
            : labelPatch({} as LabelConfig, patch.label);
        const border =
          patch.border === undefined ? undefined : borderPatch({}, patch.border);
        if (patch.label !== undefined && !label?.changed) return false;
        if (patch.border !== undefined && !border?.changed) return false;
        const write = (): boolean =>
          apply({ label: label?.value, border: border?.value });
        return events ? commitStyle(events, id, write, origin) : write();
      }
      // Owned surface: pre-validate both domains before the first write, then
      // land them and announce once for the whole patch.
      const labelPlan =
        patch.label === undefined ? null : labelWrite.plan(id, patch.label);
      if (patch.label !== undefined && !labelPlan) return false;
      const borderPlan =
        patch.border === undefined
          ? null
          : borderWrite.plan(id, patch.border, origin, false);
      if (patch.border !== undefined && !borderPlan) return false;
      if (!labelPlan?.changed && !borderPlan?.changed) return false;
      let changed = false;
      if (labelPlan?.changed) changed = labelPlan.commit() || changed;
      if (borderPlan?.changed) changed = borderPlan.commit() || changed;
      if (changed && events) announceStyleChange(events, id, origin);
      return changed;
    },
  };
};

export { createStyleWritePart };
