// core/layer/runtime/revisionStore — scoped integer revisions for derived-state invalidation.
//
// Only content changes (add/remove/replace features) and visibility-input changes
// bump a scope. Style-only changes never bump. There are exactly two scopes:
// `panel` for panel-wide derived state and `layer:<id>` for one layer's caches.
// A third scope is a bug: every operation rejects unknown scopes instead of
// silently creating one.

type RevisionScope = "panel" | `layer:${string}`;

const revisions = new Map<RevisionScope, number>();

const checkScope = (scope: string): RevisionScope => {
  if (scope === "panel") return scope;
  if (scope.startsWith("layer:") && scope.length > "layer:".length) {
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
