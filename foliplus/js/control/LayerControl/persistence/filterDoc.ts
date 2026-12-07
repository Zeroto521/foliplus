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
  dataChanged: (layerId: string) => void;
}

/** Zero-state part: the controller's filter-document write. */
const createPersistenceFilterDoc = (deps: PersistenceFilterDocDeps) => {
  const { docOf, apply, dataChanged } = deps;

  /** The single filter-write funnel. The write goes through applyCommand (the
   *  same funnel as reorder/rename) and the layer's content revision moves
   *  once. No filter module calls storage. */
  const writeFilterDoc = (filters: FilterRecord | undefined, layerId: string): void => {
    const next: OrderDoc = { ...docOf(), filters };
    apply({
      type: COMMAND_TYPES.FILTER_WRITE,
      doc: next,
      opts: { persist: true },
    });
    dataChanged(layerId);
  };

  return { writeFilterDoc };
};

export { createPersistenceFilterDoc };
