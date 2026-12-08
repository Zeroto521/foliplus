// control/LayerControl/persistence/orderDoc — the order document's storage half.
//
// The document itself stays on the controller (one fact, one place); this part
// only reads it from storage and writes it back through injected ports. It
// holds no state: every port is a lazy read of the live controller field, so a
// notify that re-enters or destroys the control mid-call observes the same
// values a direct field read would have.
import {
  type LayerDeclaration,
  type OrderDoc,
  defaultDoc,
  loadOrderDoc,
  mergeOrderDocs,
  parsePersistedFilter,
  saveOrderDoc,
} from "#core/layer/index.js";

interface PersistenceOrderDocDeps {
  mapOf: () => L.Map;
  docOf: () => OrderDoc;
  setDoc: (doc: OrderDoc) => void;
  declarationsOf: () => readonly LayerDeclaration[];
}

/** Zero-state part: the controller's order-document storage members. */
const createPersistenceOrderDoc = (deps: PersistenceOrderDocDeps) => {
  const { mapOf, docOf, setDoc, declarationsOf } = deps;

  /** Read the persisted doc: the saved record merged over the default built
   *  from CONF.data declaration order when it exists, else the default. An
   *  unknown/incomplete shape is DROPPED (loadOrderDoc returns null) and the
   *  default is used — no version, no migrate, no error. */
  const restoreOrderDoc = (): void => {
    const saved = loadOrderDoc(mapOf(), parsePersistedFilter);
    const defaults = defaultDoc(declarationsOf());
    setDoc(saved ? mergeOrderDocs(saved, defaults, parsePersistedFilter) : defaults);
  };

  /** Persist the doc as a bare record (raw JSON, no version). */
  const persistOrderDoc = (): void => {
    saveOrderDoc(mapOf(), docOf());
  };

  return { restoreOrderDoc, persistOrderDoc };
};

export { createPersistenceOrderDoc };
