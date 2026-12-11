// Shared fixture for control tests: the production filter store is configured
// by LayerControl's order doc, but a control-only fixture has no controller.
// This binds the same store to a persisted OrderDoc.filters record under the
// real layer_doc `order` domain, so a "reloaded" manager on the same map still
// sees its intents and the tests observe the same single document shape as
// production.
import {
  type FilterRecord,
  type FilterStore,
  type OrderDoc,
  ensureFilterStore,
  loadOrderDoc,
  parsePersistedFilter,
  saveOrderDoc,
} from "#core/layer/index.js";
import { clearOrderDoc } from "#core/layer/model/persist.js";

type MapWithFoliplus = {
  getContainer?: () => { id: string };
  foliplus?: { filterStore?: FilterStore; [key: string]: unknown };
};

const readDoc = (map: MapWithFoliplus): Record<string, unknown> =>
  (loadOrderDoc(map as never, parsePersistedFilter) ?? {
    nodes: {},
  }) as unknown as Record<string, unknown>;

const configureTestFilterStore = (map: MapWithFoliplus): void => {
  map.foliplus ??= {};
  ensureFilterStore(map as never, {
    read: () => readDoc(map).filters as FilterRecord | undefined,
    write: next => {
      const doc = readDoc(map);
      if (next === undefined || Object.keys(next).length === 0) {
        delete doc.filters;
        if (Object.keys(doc).length === 0) {
          clearOrderDoc(map as never);
          return;
        }
      } else {
        doc.filters = next;
      }
      saveOrderDoc(map as never, doc as unknown as OrderDoc);
    },
  });
};

const readTestFilterRecord = (map: MapWithFoliplus): FilterRecord | undefined =>
  readDoc(map).filters as FilterRecord | undefined;

export { configureTestFilterStore, readTestFilterRecord };
