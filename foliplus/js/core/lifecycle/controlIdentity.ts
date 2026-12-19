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

/** Stable declarative owner name; lower-case dot-separated segments. */
type OwnerNamespace = string;
/** Opaque runtime owner id; only this registry allocates it. */
type OwnerId = number;

/** The pair a capability is bound to. */
interface ControlIdentity {
  readonly ownerId: OwnerId;
  readonly namespace: OwnerNamespace;
}

/** Who claims a namespace. `displayName` is shown to users, `ctor` and
 *  `packageName` are optional diagnostics; `providerKey` decides whether two
 *  registrations are the same provider (multi-instance) or a conflict. */
interface OwnerProvider {
  readonly displayName: string;
  readonly ctor?: string;
  readonly packageName?: string;
  readonly providerKey: string;
}

/** The public claim shape. It deliberately has no owner id: the registry
 *  allocates that. `provider` is an optional stable package/class key for the
 *  multi-instance check; without it `displayName` identifies the provider. */
interface OwnerDescriptor {
  readonly namespace: string;
  readonly displayName?: string;
  /** Optional stable provider key for the multi-instance check. */
  readonly provider?: string;
  /** Optional diagnostics: the class and package that made the claim. */
  readonly ctor?: string;
  readonly packageName?: string;
}

/** One namespace's active owner. `refs` is the number of mounted handles. */
interface OwnerEntry {
  readonly identity: ControlIdentity;
  readonly provider: OwnerProvider;
  refs: number;
}

const NAMESPACE_MAX_LENGTH = 64;
const NAMESPACE_SEGMENT = "[a-z][a-z0-9-]*";
const NAMESPACE_PATTERN = new RegExp(
  `^${NAMESPACE_SEGMENT}(?:\\.${NAMESPACE_SEGMENT})*$`,
);
/** Reserved first segment, matched case-insensitively. */
const RESERVED_NAMESPACE = "foliplus";

/** Built-in owners are the only ones allowed to use the reserved root. The
 *  manifest is a declaration, not a bypass: every entry still registers
 *  through the same registry, uniqueness and refcount rules as any other
 *  owner. Third-party owners cannot add to it. */
const BUILTIN_OWNER_MANIFEST = Object.freeze({
  "foliplus.export": "ExportControl",
  "foliplus.layer": "LayerControl",
} as const);

const isBuiltinOwner = (namespace: string, ctor: string): boolean =>
  (BUILTIN_OWNER_MANIFEST as Readonly<Record<string, string>>)[namespace] === ctor;

/** Why `namespace` is not a legal owner name, or null. Upper case is rejected,
 *  never silently lower-cased. `allowReserved` is only for the internal
 *  built-in path after the manifest check; the public registration never sets
 *  it. */
const namespaceProblem = (
  namespace: string,
  options: { readonly allowReserved?: boolean } = {},
): string | null => {
  const first = namespace.split(".")[0]?.toLowerCase();
  if (!options.allowReserved && first === RESERVED_NAMESPACE) {
    return `namespace "${namespace}" uses the reserved "${RESERVED_NAMESPACE}" prefix`;
  }
  if (!NAMESPACE_PATTERN.test(namespace)) {
    return `namespace "${namespace}" must match ${NAMESPACE_PATTERN.source}`;
  }
  if (namespace.length > NAMESPACE_MAX_LENGTH) {
    return `namespace "${namespace}" is longer than ${NAMESPACE_MAX_LENGTH}`;
  }
  return null;
};

const providerOf = (descriptor: OwnerDescriptor): OwnerProvider => {
  const displayName = descriptor.displayName ?? descriptor.namespace;
  return Object.freeze({
    displayName,
    providerKey: descriptor.provider ?? displayName,
    ...(descriptor.ctor ? { ctor: descriptor.ctor } : {}),
    ...(descriptor.packageName ? { packageName: descriptor.packageName } : {}),
  });
};

const describeProvider = (provider: OwnerProvider): string =>
  [
    provider.displayName,
    provider.ctor ? `(${provider.ctor})` : "",
    provider.packageName ? `[${provider.packageName}]` : "",
  ].join("");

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

  /** Register one mounted handle. Same namespace + same provider shares the
   *  entry (one owner id); a different provider is refused with both names. */
  register(
    namespace: OwnerNamespace,
    descriptor: OwnerDescriptor,
    options: { readonly allowReserved?: boolean } = {},
  ): OwnerEntry {
    const problem = namespaceProblem(namespace, options);
    if (problem) throw new Error(problem);
    const provider = providerOf(descriptor);
    const existing = this.active.get(namespace);
    if (existing) {
      if (existing.provider.providerKey !== provider.providerKey) {
        throw new Error(
          `owner namespace "${namespace}" is already owned by ${describeProvider(
            existing.provider,
          )}, not ${describeProvider(provider)}`,
        );
      }
      existing.refs += 1;
      return existing;
    }
    const entry: OwnerEntry = {
      identity: Object.freeze({ ownerId: this.nextOwnerId, namespace }),
      provider,
      refs: 1,
    };
    this.nextOwnerId += 1;
    this.active.set(namespace, entry);
    this.tombstones.set(namespace, entry.identity.ownerId);
    return entry;
  }

  /** Drop one mounted handle; the last one deactivates the namespace and runs
   *  its capabilities' release hooks. Returns whether this call released it. */
  release(namespace: OwnerNamespace, ownerId: OwnerId): boolean {
    const entry = this.active.get(namespace);
    if (entry?.identity.ownerId !== ownerId) return false;
    entry.refs -= 1;
    if (entry.refs > 0) return true;
    this.active.delete(namespace);
    for (const releaser of this.releasers.get(ownerId) ?? []) releaser();
    this.releasers.delete(ownerId);
    return true;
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

export {
  identityRegistryOf,
  isBuiltinOwner,
};
export type {
  ControlIdentity,
  ControlIdentityRegistry,
  OwnerDescriptor,
  OwnerEntry,
};
