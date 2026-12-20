// core/layer/runtime/revisionStore — scoped integer revisions for derived-state invalidation.
//
// Only content changes (add/remove/replace features) and visibility-input changes
// bump a scope. Valid inputs include the applyOrder order/layout change
// (control/LayerControl/controller.ts:1095-1098) and dropPersistedLayerState
// (ui/state.ts:261); style-only changes never bump. There is exactly one scope
// family: one layer scope per layer id. The layer scope shares the order
// document's layer key prefix; it is not a second vocabulary. A scope outside
// that family is a bug: every operation rejects unknown scopes instead of
// silently creating one.
//
// Page-global by design: this is one module-level store shared by every map and
// LayerControl on the page. A revision is keyed by (owner, layer scope), where
// owner is the map itself: the standalone LayerAPI and a mounted
// LayerController share one counter per map, one layer object mounted on two
// maps keeps one counter per map, and map A forgetting the layer cannot reset
// map B's counter to zero.
//
// clear() is a test-only reset; production never calls it.
import { type NODE_KEY_PREFIX, layerIdOf } from "#core/layer/model/kind.js";

type RevisionScope = `${typeof NODE_KEY_PREFIX.LAYER}${string}`;
/** Per-map identity for a revision row. Opaque to this module. */
type RevisionOwner = object;

let revisions = new WeakMap<RevisionOwner, Map<RevisionScope, number>>();

const checkScope = (scope: string): RevisionScope => {
  const layerId = layerIdOf(scope);
  if (layerId !== null && layerId.length > 0) {
    return scope as RevisionScope;
  }
  throw new Error(`revisionStore: unknown scope "${scope}"`);
};

const rowsOf = (owner: RevisionOwner): Map<RevisionScope, number> => {
  let rows = revisions.get(owner);
  if (!rows) {
    rows = new Map();
    revisions.set(owner, rows);
  }
  return rows;
};

const get = (scope: RevisionScope, owner: RevisionOwner): number => {
  const key = checkScope(scope);
  return revisions.get(owner)?.get(key) ?? 0;
};

const bump = (scope: RevisionScope, owner: RevisionOwner): number => {
  const key = checkScope(scope);
  const rows = rowsOf(owner);
  const next = (rows.get(key) ?? 0) + 1;
  rows.set(key, next);
  return next;
};

const drop = (scope: RevisionScope, owner: RevisionOwner): void => {
  const key = checkScope(scope);
  const rows = revisions.get(owner);
  if (!rows) return;
  rows.delete(key);
  if (rows.size === 0) revisions.delete(owner);
};

const clear = (): void => {
  revisions = new WeakMap();
};

const revisionStore = { get, bump, delete: drop, clear };

export { revisionStore };
