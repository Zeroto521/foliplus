// control/LayerControl/domain/labelWrite — the single label write funnel: merge in the core seam, then land intent, repaint and storage in order.
//
// Pure relocation of the controller's setLabel body. The part owns no state: every controller fact (panel, registry, label manager, warning sink) is an explicit dependency, so the public write path has exactly one owner. It exposes a tri-state plan (used by the unified setStyle so every domain is checked before any is written) and the single-domain commit. The announcement is the core style funnel's (core/layer/runtime/styleCommit): the origin is the caller's, never a default.
import type { LabelManager } from "../label/index.js";
import { STYLE_WRITE_STATUS } from "../type.js";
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
  labelPatchFromProvider,
} from "#core/layer/index.js";

interface LabelWriteDeps {
  uiOf: () => LayerUI | null;
  registryOf: () => LayerRegistry;
  labelOf: () => LabelManager;
  warn: (message: string, ...args: unknown[]) => void;
}

/** The label keys a patch actually carries, for a no-op comparison. */
const suppliedKeys = (patch: Partial<LabelConfig>): (keyof LabelConfig)[] =>
  Object.keys(patch).filter(
    key => (patch as Record<string, unknown>)[key] !== undefined,
  ) as (keyof LabelConfig)[];

/** True when every supplied key already equals the owner's current value. */
const isNoop = (patch: Partial<LabelConfig>, current: Partial<LabelConfig>): boolean =>
  suppliedKeys(patch).every(key => patch[key] === current[key]);

/** Zero-state part: one write funnel over injected controller accessors. */
const createLabelWritePart = (deps: LabelWriteDeps) => {
  const { uiOf, registryOf, labelOf, warn } = deps;

  /** Validate the patch against the same seam the write uses, without writing.
   *  Null = unsupported (unknown id, detached panel, no capability); otherwise
   *  the tri-state tells an invalid domain (no field accepted) from a no-op
   *  (accepted fields already at their value) and a changed one. */
  const plan = (id: string, patch: Partial<LabelConfig>): StyleWritePlan | null => {
    const layerInfo = registryOf().get(id);
    if (!layerInfo) return null;
    const ui = uiOf();
    if (!ui) {
      warn("label write called before the panel is attached; no-op");
      return null;
    }
    const supplied = suppliedKeys(patch).length > 0;
    const apply = layerInfo.styleApply;
    if (typeof apply === "function") {
      const normalized = labelPatch({}, patch);
      if (!supplied) return { status: STYLE_WRITE_STATUS.NOOP, commit: () => false };
      if (!normalized.changed)
        return { status: STYLE_WRITE_STATUS.INVALID, commit: () => false };
      // The component's own provider keys are its declared capability: a
      // field it never publishes has no owner to paint it, so the domain is
      // invalid instead of being silently ignored by styleApply. A component
      // with no provider keeps the full delegated vocabulary (it declared
      // nothing to narrow against).
      const provider = layerInfo.styleProvider;
      const current = provider ? labelPatchFromProvider(provider()) : undefined;
      if (
        current === null ||
        (current !== undefined &&
          Object.keys(normalized.value).some(key => !Object.hasOwn(current, key)))
      ) {
        return { status: STYLE_WRITE_STATUS.INVALID, commit: () => false };
      }
      if (current !== undefined && isNoop(normalized.value, current)) {
        return { status: STYLE_WRITE_STATUS.NOOP, commit: () => false };
      }
      return {
        status: STYLE_WRITE_STATUS.CHANGED,
        commit: () => apply({ label: normalized.value }),
      };
    }
    // Same two-layer gate the panel row and getStyle use: a surface that
    // cannot carry labels must not accept a write it can never paint.
    if (!(getDimension(DIM.LABEL)?.gate(ui, id) ?? false)) return null;
    if (!supplied) return { status: STYLE_WRITE_STATUS.NOOP, commit: () => false };
    const label = labelOf();
    const current = label.getConfig(id);
    const hadConfig = label.hasConfig(id);
    // One landing point for the config manager: the commit and its revert both
    // go through it, so a second raw write cannot appear unnoticed.
    const writeConfig = (value: LabelConfig): void => label.setConfig(id, value);
    const next = labelPatch(current, patch);
    // A wholly wrong-typed patch is not a choice: refuse the whole write
    // instead of stamping an intent record that only repeats the value.
    if (!next.changed)
      return { status: STYLE_WRITE_STATUS.INVALID, commit: () => false };
    if (isNoop(next.value, current)) {
      return { status: STYLE_WRITE_STATUS.NOOP, commit: () => false };
    }
    return {
      status: STYLE_WRITE_STATUS.CHANGED,
      commit: () => {
        writeConfig(next.value);
        label.renderLabels(id);
        ui.saveState();
        return true;
      },
      // A later owner in the same setStyle may throw after this landed; the
      // orchestrator calls this so a failed multi-domain write does not leave
      // a silent label commit behind.
      revert: () => {
        if (hadConfig) writeConfig(current);
        else label.clearConfig(id);
        label.renderLabels(id);
        ui.saveState();
      },
    };
  };

  return {
    plan,
    setLabel(id: string, patch: Partial<LabelConfig>, origin: EventOrigin): boolean {
      const write = plan(id, patch);
      if (write?.status !== STYLE_WRITE_STATUS.CHANGED) return false;
      const events = uiOf()?.events;
      return events ? commitStyle(events, id, write.commit, origin) : write.commit();
    },
  };
};

export { createLabelWritePart };
