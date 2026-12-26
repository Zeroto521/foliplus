// control/LayerControl/domain/styleWrite — the one public LayerAPI.setStyle commit: validate every named domain, write the changed ones, announce once.
//
// The public patch is grouped by style domain (LayerStylePatch). The domain
// keys are the core dimension registry's `publicPatch` projection, so the
// public surface and the owner routing cannot drift; each domain's owner seam
// (labelWrite / borderWrite) pre-validates it with a tri-state plan. The
// announcement is the core style funnel's: exactly one LAYER_STYLE_CHANGED when
// at least one domain changed, none for an all-noop patch or a throw.
import { STYLE_WRITE_STATUS } from "../type.js";
import type { LayerUI } from "../ui/index.js";
import type { createBorderWritePart } from "./borderWrite.js";
import type { createLabelWritePart } from "./labelWrite.js";
import type { EventOrigin } from "#core/event/index.js";
import {
  type LayerRegistry,
  type LayerStylePatch,
  PUBLIC_STYLE_PATCH,
  type StylePatchDomain,
  borderPatch,
  commitStyle,
  labelPatch,
} from "#core/layer/index.js";
import { asObject } from "#platform/object.js";

interface StyleWriteDeps {
  uiOf: () => LayerUI | null;
  registryOf: () => LayerRegistry;
  labelWrite: ReturnType<typeof createLabelWritePart>;
  borderWrite: ReturnType<typeof createBorderWritePart>;
}

/** The registry projection is the one list of public domains; this predicate
 *  is the single narrowing point for a runtime key (an unknown key is refused
 *  before any owner sees the patch). */
const isStylePatchDomain = (key: string): key is StylePatchDomain =>
  (PUBLIC_STYLE_PATCH as ReadonlyMap<string, unknown>).has(key);

/** Zero-state part: one public style write over the per-domain owner seams. */
const createStyleWritePart = (deps: StyleWriteDeps) => {
  const { uiOf, registryOf, labelWrite, borderWrite } = deps;
  return {
    commit(id: string, patch: LayerStylePatch, origin: EventOrigin): boolean {
      const layerInfo = registryOf().get(id);
      if (!layerInfo || !patch || typeof patch !== "object") return false;
      const domains: StylePatchDomain[] = [];
      for (const key of Object.keys(patch)) {
        if (!isStylePatchDomain(key)) return false;
        domains.push(key);
      }
      if (domains.length === 0) return false;
      for (const domain of domains) {
        const value: unknown = patch[domain];
        if (value !== undefined && asObject(value) === null) {
          return false;
        }
      }
      // Pre-validate every named domain. An unsupported/invalid domain rejects
      // the whole patch before the first write; a no-op domain is valid and
      // does not block the other domain.
      const labelPlan =
        patch.label === undefined ? null : labelWrite.plan(id, patch.label);
      if (
        patch.label !== undefined &&
        (!labelPlan || labelPlan.status === STYLE_WRITE_STATUS.INVALID)
      ) {
        return false;
      }
      const borderPlan =
        patch.border === undefined
          ? null
          : borderWrite.plan(id, patch.border, origin, false);
      if (
        patch.border !== undefined &&
        (!borderPlan || borderPlan.status === STYLE_WRITE_STATUS.INVALID)
      ) {
        return false;
      }
      const labelChanged = labelPlan?.status === STYLE_WRITE_STATUS.CHANGED;
      const borderChanged = borderPlan?.status === STYLE_WRITE_STATUS.CHANGED;
      if (!labelChanged && !borderChanged) return false;
      const events = uiOf()?.events;
      if (typeof layerInfo.styleApply === "function") {
        // One component call carrying exactly the changed domains, normalized
        // through the core seams; the component paints once.
        const label = labelChanged ? labelPatch({}, patch.label!).value : undefined;
        const border = borderChanged ? borderPatch({}, patch.border!).value : undefined;
        const write = (): boolean => layerInfo.styleApply!({ label, border });
        return events ? commitStyle(events, id, write, origin) : write();
      }
      const land = (): boolean => {
        let wrote = false;
        if (labelChanged) wrote = labelPlan!.commit() || wrote;
        if (borderChanged) {
          try {
            wrote = borderPlan!.commit() || wrote;
          } catch (error) {
            // The border owner threw after the label owner landed: undo the
            // label so the failed call leaves no silent partial commit, then
            // rethrow. The border owner's own partial write is its contract.
            if (labelChanged) labelPlan!.revert?.();
            throw error;
          }
        }
        return wrote;
      };
      // One funnel call for the whole patch: the announcement happens only
      // after `land` reports a real write, and a throw skips it.
      return events ? commitStyle(events, id, land, origin) : land();
    },
  };
};

export { createStyleWritePart };
