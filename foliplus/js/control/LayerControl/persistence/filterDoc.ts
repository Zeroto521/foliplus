// control/LayerControl/persistence/filterDoc — the single filter-write funnel.
//
// The filter store hands back a whole new FilterRecord; the order doc is the
// only persisted intent home, so this part builds the write command and hands it
// to the injected apply port (the controller's one applyCommand funnel). It
// holds no state.
import {
  COMMAND_TYPES,
  type Command,
  type FilterRecord,
  type OrderDoc,
} from "#core/layer/index.js";

interface PersistenceFilterDocDeps {
  docOf: () => OrderDoc;
  apply: (cmd: Command) => void;
}

/** Zero-state part: the controller's filter-document write. */
const createPersistenceFilterDoc = (deps: PersistenceFilterDocDeps) => {
  const { docOf, apply } = deps;

  /** The single filter-write funnel. The write goes through applyCommand (the
   *  same funnel as reorder/rename) and persists the condition only. The
   *  store's host.apply projects that condition onto the leaves, so this path
   *  must never re-enter the content-change funnel: that projected twice and
   *  made a doc write look like a feature-content change. No filter module
   *  calls storage. */
  const writeFilterDoc = (
    filters: FilterRecord | undefined,
    _layerId: string,
  ): void => {
    const next: OrderDoc = { ...docOf(), filters };
    apply({
      type: COMMAND_TYPES.FILTER_WRITE,
      doc: next,
      opts: { persist: true },
    });
  };

  return { writeFilterDoc };
};

export { createPersistenceFilterDoc };
