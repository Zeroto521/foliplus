// control/LayerControl/domain/borderWrite — the single border write funnel: validate in the core seam, then commit owned or delegated style once.
//
// Owned vector layers land through the styleBag scheduler, whose flush is the
// real commit point; the origin therefore rides the scheduled box. Delegated
// layers (HeatmapControl/MeasureControl) commit synchronously through their
// styleApply hook and the core funnel announces once. The part owns no state:
// every controller fact is an explicit dependency, so the controller keeps
// only the forwarding. It exposes a tri-state plan (the unified setStyle
// checks every domain before writing any) and the single-domain commit.
import { STYLE_WRITE_STATUS } from "../type.js";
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
  borderPatchFromProvider,
  commitStyle,
} from "#core/layer/index.js";

interface BorderWriteDeps {
  uiOf: () => LayerUI | null;
  registryOf: () => LayerRegistry;
  warn: (message: string, ...args: unknown[]) => void;
}

/** The border keys a patch actually carries, for a no-op comparison. */
const suppliedKeys = (patch: BorderPatch): (keyof BorderPatch)[] =>
  Object.keys(patch).filter(
    key => (patch as Record<string, unknown>)[key] !== undefined,
  ) as (keyof BorderPatch)[];

/** True when every supplied key already equals the owner's current value. */
const isNoop = (patch: BorderPatch, current: BorderPatch): boolean =>
  suppliedKeys(patch).every(key => patch[key] === current[key]);

/** Zero-state part: one write funnel over injected controller accessors. */
const createBorderWritePart = (deps: BorderWriteDeps) => {
  const { uiOf, registryOf, warn } = deps;

  /** Validate the patch against the same seam the write uses, without writing.
   *  Null = unsupported (unknown id, detached panel, no capability); otherwise
   *  the tri-state tells an invalid domain (no field accepted) from a no-op
   *  (accepted fields already at their value) and a changed one. `announce`
   *  decides whether the owned styleBag flush publishes; the unified setStyle
   *  passes false because it announces once itself. */
  const plan = (
    id: string,
    patch: BorderPatch,
    origin: EventOrigin,
    announce: boolean,
  ): StyleWritePlan | null => {
    const layerInfo = registryOf().get(id);
    if (!layerInfo) return null;
    const ui = uiOf();
    if (!ui) {
      warn("border write called before the panel is attached; no-op");
      return null;
    }
    const supplied = suppliedKeys(patch).length > 0;
    const normalized = borderPatch({}, patch);
    if (!supplied) return { status: STYLE_WRITE_STATUS.NOOP, commit: () => false };
    if (!normalized.changed)
      return { status: STYLE_WRITE_STATUS.INVALID, commit: () => false };
    const apply = layerInfo.styleApply;
    if (typeof apply === "function") {
      // The component's provider keys are its declared capability: a border
      // it never publishes (Measure) is refused before styleApply can ignore
      // it and still report a painted change. No provider = no declaration to
      // narrow against, so the full delegated vocabulary stays available.
      const provider = layerInfo.styleProvider;
      const current = provider ? borderPatchFromProvider(provider()) : undefined;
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
        commit: () => apply({ border: normalized.value }),
      };
    }
    const dim = getDimension(DIM.BORDER);
    if (!dim?.write || !dim.gate(ui, id)) return null;
    const current = (dim.value(ui, id) ?? {}) as BorderPatch;
    if (isNoop(normalized.value, current)) {
      return { status: STYLE_WRITE_STATUS.NOOP, commit: () => false };
    }
    return {
      status: STYLE_WRITE_STATUS.CHANGED,
      commit: () => {
        writeDimension(DIM.BORDER, ui, id, normalized.value, { origin, announce });
        return true;
      },
    };
  };

  return {
    plan,
    commit(id: string, patch: BorderPatch, origin: EventOrigin): boolean {
      const write = plan(id, patch, origin, true);
      if (write?.status !== STYLE_WRITE_STATUS.CHANGED) return false;
      const events = uiOf()?.events;
      const delegated = typeof registryOf().get(id)?.styleApply === "function";
      return delegated && events
        ? commitStyle(events, id, write.commit, origin)
        : write.commit();
    },
  };
};

export { createBorderWritePart };
