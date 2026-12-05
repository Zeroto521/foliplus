// core/layer/query/debug — the read-only observability surface of the layer control.
//
// Three keys, each a live accessor over the single source (never a copied
// snapshot): the current order doc, the last real apply, and the view version
// that apply published. The object itself is frozen, so a host can only read
// through it; a caller that needs a stable copy clones what it reads.
import type { Command } from "../command/command.js";
import type { EffectName } from "../command/effect.js";
import type { OrderDoc } from "../model/doc.js";

/** One real apply, as the debug surface reports it. The command and effect
 *  types are derived from their vocabularies, not restated as literals. */
type LayerApplyRecord = {
  /** The COMMAND_TYPES value whose apply this was. */
  command: Command["type"];
  /** The ordered effect plan (EFFECT_ORDER) the apply ran — the shared frozen
   *  vocabulary, never a per-call trace list. */
  effects: readonly EffectName[];
  /** The view version this apply allocated (== viewVersion() right after). */
  revision: number;
  /** Wall-clock duration of the apply funnel. */
  ms: number;
};

/** The single sources the debug surface reads from. */
type LayerDebugSources = {
  doc: () => OrderDoc;
  lastApply: () => LayerApplyRecord | null;
  viewVersion: () => number;
};

/** Read-only observability surface mounted as `map.foliplus.debug`. */
type LayerDebug = {
  /** The live order doc the apply funnel currently owns — the same object, not
   *  a snapshot, returned read-only at the type level (it is not frozen: a
   *  caller must not write through it). */
  doc: () => Readonly<OrderDoc>;
  /** The last real apply, or null until an apply changes the view. */
  lastApply: () => LayerApplyRecord | null;
  /** The monotonic view version the apply port allocated. */
  viewVersion: () => number;
};

/** Bind the surface to its sources once. Each key forwards on every read, so
 *  the values can never drift from the state they describe. */
const createLayerDebug = (sources: LayerDebugSources): LayerDebug =>
  Object.freeze({
    doc: () => sources.doc(),
    lastApply: () => sources.lastApply(),
    viewVersion: () => sources.viewVersion(),
  });

export { createLayerDebug };
export type { LayerApplyRecord, LayerDebug };
