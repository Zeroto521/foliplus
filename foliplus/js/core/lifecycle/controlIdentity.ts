// core/lifecycle/controlIdentity.ts — the shared control identity model: one
// owner registry per map, opaque owner ids and declarative namespaces.
//
// This is the only place the owner rules live. The event producer, and later
// the filter host or S2 handles, consume the same registry instead of
// re-inventing component names. It knows nothing about events, filters or
// layers: no domain vocabulary, no bus, no DOM.
//
// Two facts are kept apart on purpose:
//   - `OwnerNamespace` is the stable, declarative string a component chooses
//     (validated, unique per map while active, shared by its instances).
//   - `OwnerId` is allocated by core at runtime (monotonic per map, never
//     reused); it authorizes, and it is not persisted.
import type L from "leaflet";

/** Stable declarative owner name; lower case, 2-32 chars, no colon or dot. */
type OwnerNamespace = string;
/** Opaque runtime owner id; only this registry allocates it. */
type OwnerId = number;

/** The pair a capability is bound to. */
interface ControlIdentity {
  readonly ownerId: OwnerId;
  readonly namespace: OwnerNamespace;
}

const NAMESPACE_PATTERN = /^[a-z][a-z0-9-]{1,31}$/;
/** Reserved first segment, matched case-insensitively. */
const RESERVED_NAMESPACE = "foliplus";

/** Why `namespace` is not a legal owner name, or null. Upper case is rejected,
 *  never silently lower-cased. */
const namespaceProblem = (namespace: string): string | null => {
  if (!NAMESPACE_PATTERN.test(namespace)) {
    return `namespace "${namespace}" must match ${NAMESPACE_PATTERN.source} (2-32 lower-case characters)`;
  }
  if (namespace.split(":")[0].toLowerCase() === RESERVED_NAMESPACE) {
    return `namespace "${namespace}" uses the reserved "${RESERVED_NAMESPACE}" prefix`;
  }
  return null;
};

/** One namespace's active owner. `refs` is the number of mounted instances. */
interface OwnerEntry {
  readonly identity: ControlIdentity;
  readonly ctor: string;
  refs: number;
}

/** Per-map owner registry: allocation, uniqueness, tombstones and release
 *  hooks. Owner ids are monotonic and never reused; a released namespace keeps
 *  a tombstone so the last owner stays auditable and a stale handle cannot
 *  write after the namespace is handed to a new owner. */
class ControlIdentityRegistry {
  private nextOwnerId = 1;
  private readonly active = new Map<OwnerNamespace, OwnerEntry>();
  private readonly tombstones = new Map<OwnerNamespace, OwnerId>();
  private readonly releasers = new Map<OwnerId, Set<() => void>>();

  /** The current owner of `namespace`, or undefined when none is active. */
  currentOwner(namespace: OwnerNamespace): OwnerId | undefined {
    return this.active.get(namespace)?.identity.ownerId;
  }

  /** The last owner id ever issued for `namespace` (diagnostics only). */
  lastOwner(namespace: OwnerNamespace): OwnerId | undefined {
    return this.tombstones.get(namespace);
  }

  /** Register one mounted instance. Same namespace + same ctor shares the
   *  entry (one owner id); a different ctor is refused with both class names. */
  register(namespace: OwnerNamespace, ctor: string): OwnerEntry {
    const problem = namespaceProblem(namespace);
    if (problem) throw new Error(problem);
    const existing = this.active.get(namespace);
    if (existing) {
      if (existing.ctor !== ctor) {
        throw new Error(
          `owner namespace "${namespace}" is already owned by ${existing.ctor}, not ${ctor}`,
        );
      }
      existing.refs += 1;
      return existing;
    }
    const entry: OwnerEntry = {
      identity: Object.freeze({ ownerId: this.nextOwnerId, namespace }),
      ctor,
      refs: 1,
    };
    this.nextOwnerId += 1;
    this.active.set(namespace, entry);
    this.tombstones.set(namespace, entry.identity.ownerId);
    return entry;
  }

  /** Drop one mounted instance; the last one deactivates the namespace and runs
   *  its handles' release hooks. */
  release(namespace: OwnerNamespace, ownerId: OwnerId): void {
    const entry = this.active.get(namespace);
    if (!entry || entry.identity.ownerId !== ownerId) return;
    entry.refs -= 1;
    if (entry.refs > 0) return;
    this.active.delete(namespace);
    for (const releaser of this.releasers.get(ownerId) ?? []) releaser();
    this.releasers.delete(ownerId);
  }

  /** Run `hook` when `ownerId` stops being active (capability teardown). */
  onRelease(namespace: OwnerNamespace, ownerId: OwnerId, hook: () => void): void {
    if (this.currentOwner(namespace) !== ownerId) {
      hook();
      return;
    }
    const hooks = this.releasers.get(ownerId) ?? new Set<() => void>();
    hooks.add(hook);
    this.releasers.set(ownerId, hooks);
  }
}

/** One registry per map, created on first use and isolated across maps. */
const registries = new WeakMap<L.Map, ControlIdentityRegistry>();

const identityRegistryOf = (map: L.Map): ControlIdentityRegistry => {
  let registry = registries.get(map);
  if (!registry) {
    registry = new ControlIdentityRegistry();
    registries.set(map, registry);
  }
  return registry;
};

export { identityRegistryOf };
export type { ControlIdentity, ControlIdentityRegistry, OwnerEntry, OwnerId };
