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
import { NODE_KEY_PREFIX } from "#core/layer/model/kind.js";

type RevisionScope = "panel" | `${typeof NODE_KEY_PREFIX.LAYER}${string}`;

const LAYER_PREFIX = NODE_KEY_PREFIX.LAYER;
const revisions = new Map<RevisionScope, number>();

const checkScope = (scope: string): RevisionScope => {
  if (scope === "panel") return scope;
  if (scope.startsWith(LAYER_PREFIX) && scope.length > LAYER_PREFIX.length) {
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
