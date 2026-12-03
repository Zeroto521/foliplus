// Shared fixture for control tests: the production filter store is configured
// by LayerControl's order doc, but a control-only fixture has no controller.
// This binds the same store to a persisted OrderDoc.filters record under the
// real layer_order key, so a "reloaded" manager on the same map still sees its
// intents and the tests observe the same single document shape as production.
import {
  type FilterRecord,
  type FilterStore,
  createFilterStore,
  orderKeyOf,
} from "#core/layer/index.js";

type MapWithFoliplus = {
  getContainer?: () => { id: string };
  foliplus?: { filterStore?: FilterStore; [key: string]: unknown };
};

const readDoc = (map: MapWithFoliplus): Record<string, unknown> => {
  const key = orderKeyOf(map as never);
  const raw = window.localStorage.getItem(key);
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
};

const configureTestFilterStore = (map: MapWithFoliplus): void => {
  map.foliplus ??= {};
  map.foliplus.filterStore ??= createFilterStore(map as never, {
    read: () => readDoc(map).filters as FilterRecord | undefined,
    write: next => {
      const doc = readDoc(map);
      const key = orderKeyOf(map as never);
      if (next === undefined || Object.keys(next).length === 0) {
        delete doc.filters;
        if (Object.keys(doc).length === 0) {
          window.localStorage.removeItem(key);
          return;
        }
      } else {
        doc.filters = next;
      }
      window.localStorage.setItem(key, JSON.stringify(doc));
    },
  });
};

const readTestFilterRecord = (map: MapWithFoliplus): FilterRecord | undefined =>
  readDoc(map).filters as FilterRecord | undefined;

export { configureTestFilterStore, readTestFilterRecord };
