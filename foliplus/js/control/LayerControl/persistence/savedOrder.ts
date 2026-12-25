// control/LayerControl/persistence/savedOrder — saved-order replay and stored-state replay.
//
// Pure relocation from controller.ts. The part holds no state: the live fields
// it reads (orderDoc, ui, the filter host, the registry) are injected as lazy
// getters, so a notify that re-enters or destroys the control mid-call sees the
// same values a direct field read would have.
import type { createFilterHost } from "../domain/filterHost.js";
import type { VisibilityCommitBatch } from "../ui/apply.js";
import type { LayerUI } from "../ui/index.js";
import {
  COMMAND_TYPES,
  type Command,
  type LayerRegistry,
  type OrderDoc,
} from "#core/layer/index.js";

interface PersistenceSavedOrderDeps {
  docOf: () => OrderDoc;
  apply: (cmd: Command) => void;
  uiOf: () => LayerUI | null;
  filterHostOf: () => ReturnType<typeof createFilterHost>;
  registryOf: () => LayerRegistry;
}

/** Zero-state part: the controller's saved-order and stored-state replay. */
const createPersistenceSavedOrder = (deps: PersistenceSavedOrderDeps) => {
  const { docOf, apply, uiOf, filterHostOf, registryOf } = deps;

  // Order-domain forward: re-apply the persisted order document so the
  // registry follows the persisted ranks.
  const loadSavedOrder = (): void => {
    // The doc is the single order source (read at boot in readOrderDoc); the
    // old savedOrder string[] protocol is gone. Re-apply the doc so the
    // registry follows the persisted ranks (a no-op on an already-synced doc).
    apply({
      type: COMMAND_TYPES.REAPPLY,
      doc: docOf(),
      opts: { persist: false, force: true },
    });
  };

  const reapplyOrder = (): void => {
    // The doc is the single order source. The registry is a derived cache, so
    // a raw registry reorder never writes back into the doc; every real order
    // change goes through applyCommand with its own command. Named for what it
    // does, not for what callers expect: this is the commit step for a caller
    // that expects a save boundary, and it re-applies the current doc without
    // changing ranks and without writing a record.
    apply({
      type: COMMAND_TYPES.REAPPLY,
      doc: docOf(),
      opts: { persist: false, force: true },
    });
  };

  const replaySavedOrder = (): void => {
    // The tree is the single order source: re-derive the registry from the
    // doc (force so an unchanged doc still re-applies the ranks a prior
    // user reorder may have drifted from).
    apply({
      type: COMMAND_TYPES.REAPPLY,
      doc: docOf(),
      opts: { persist: false, force: true },
    });
  };

  /** The single replay entry for every stored dimension of one layer.
   *  Both registration paths — construction-seeded (A) and layeradd /
   *  registerLayer (B) — route through here, so a new dimension has exactly
   *  one replay site and neither path can drift (replay convergence). Fixed order:
   *  projection (visible/opacity/zoomRange) → name → order → style dims →
   *  filter, because filter's hidden class depends on the DOM the style pass
   *  paints and order depends on the registry entry existing. Idempotent:
   *  the attach sequence and a repeat layeradd may run this more than once.
   *  The projection batch is returned (not published) so the caller can
   *  settle its own rows/counts before announcing — same contract as
   *  applyIntentState. */
  const replayStoredState = (id: string): VisibilityCommitBatch => {
    const moved = uiOf()?.applyIntentState(id) ?? [];
    filterHostOf().replay(id);
    return moved;
  };

  /** Replay every registered layer's stored state — the A-path (attach) sweep.
   *  Construction-seeded layers never pass through registerLayer or layeradd,
   *  so the initial registry is routed through this once. Keeps the full-sweep
   *  semantics of applyIntentState() (projection-all, name over the intent store,
   *  full order replay, declared fill/border replay) and adds the per-layer
   *  filter replay that would otherwise only reach seed layers via a separate
   *  pass. Returns the combined projection batch for the caller's notify. */
  const replayStoredStateAll = (): VisibilityCommitBatch => {
    // this.ui is always set before the attach sweep runs (lifecycle.ts calls
    // replayStoredStateAll after ui exists); the ?? [] is a defensive read.
    // unreachable: the null side of this.ui?.applyIntentState() cannot run.
    /* v8 ignore next */
    const moved = uiOf()?.applyIntentState() ?? [];
    for (const layerInfo of registryOf().items) {
      filterHostOf().replay(layerInfo.id);
    }
    return moved;
  };

  return {
    loadSavedOrder,
    reapplyOrder,
    replaySavedOrder,
    replayStoredState,
    replayStoredStateAll,
  };
};

export { createPersistenceSavedOrder };
