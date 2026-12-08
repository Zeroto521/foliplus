// core/layer/runtime/revisionStore — scoped integer revisions for derived-state invalidation.
//
// Only content changes (add/remove/replace features) and visibility-input changes
// bump a scope. Valid inputs include the applyDoc order/layout change
// (control/LayerControl/controller.ts:1095-1098) and dropPersistedLayerState
// (ui/state.ts:261); style-only changes never bump. There are exactly two
// scopes: the panel scope and one layer scope per layer id. The layer scope
// shares the order document's layer key prefix; it is not a second vocabulary.
// A third scope is a bug: every operation rejects unknown scopes instead of
// silently creating one.
//
// Page-global by design: this is one module-level store shared by every map and
// LayerControl on the page. Sharing is safe because a scope key is a layer id
// (folium Element.get_name: class name + 32 random hex, unique per layer object)
// and each LayerControl's count cache is instance-owned, so a bump or delete
// from one map can only make another map's cache miss and recompute - it can
// never make a stale count look fresh.
//
// Known limitation: when one layer object is mounted on two maps, map A bumping
// and then unregistering it resets the scope to 0 (the delete contract), so map
// B's cache sitting at version 0 can re-hit once. The delete-to-zero contract is
// kept deliberately; removing it would need a monotonic generation.
//
// clear() is a test-only reset; production never calls it.
import { type NODE_KEY_PREFIX, layerIdOf } from "#core/layer/model/kind.js";

type RevisionScope = "panel" | `${typeof NODE_KEY_PREFIX.LAYER}${string}`;

const revisions = new Map<RevisionScope, number>();

const checkScope = (scope: string): RevisionScope => {
  if (scope === "panel") return scope;
  const layerId = layerIdOf(scope);
  if (layerId !== null && layerId.length > 0) {
    return scope as RevisionScope;
  }
  throw new Error(`revisionStore: unknown scope "${scope}"`);
};

const get = (scope: RevisionScope): number => revisions.get(checkScope(scope)) ?? 0;

const bump = (scope: RevisionScope): number => {
  const key = checkScope(scope);
  const next = (revisions.get(key) ?? 0) + 1;
  revisions.set(key, next);
  return next;
};

const drop = (scope: RevisionScope): void => {
  revisions.delete(checkScope(scope));
};

const clear = (): void => {
  revisions.clear();
};

const revisionStore = { get, bump, delete: drop, clear };

export { revisionStore };
