// core/controlIdentity — the shared owner identity model: one registry per map,
// opaque owner ids, declarative namespaces and capability handles.
//
// This is the only place the owner rules live. Event, filter and persistence
// capabilities attach to the same handle instead of re-inventing component
// names. It knows nothing about events, filters or layers: no domain
// vocabulary, no bus, no DOM.
//
// Two facts are kept apart on purpose:
//   - `OwnerNamespace` is the stable, declarative string a component chooses
//     (validated, unique per map while active, shared by its instances).
//   - `OwnerId` is allocated by core at runtime (monotonic per map, never
//     reused); it authorizes, and it is not persisted.
import { mountMapApi } from "./mapApi.js";
import type L from "leaflet";
import { createLogger } from "#platform/log.js";

const log = createLogger("ControlIdentity");

/** Stable declarative owner name; lower-case dot-separated segments. */
type OwnerNamespace = string;
/** Opaque runtime owner id; only this registry allocates it. */
type OwnerId = number;

/** The capability that lets core-owned entries use the reserved root. */
const CORE_OWNER_AUTHORITY: unique symbol = Symbol("foliplus.coreOwner");

/** The pair a capability is bound to. */
interface OwnerIdentity {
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
  readonly provider?: string;
  readonly ctor?: string;
  readonly packageName?: string;
  /** Internal authority; never documented and never mounted on `map.foliplus`. */
  readonly [CORE_OWNER_AUTHORITY]?: true;
}

/** One namespace's active owner. `refs` is the number of mounted handles. */
interface OwnerEntry {
  readonly identity: OwnerIdentity;
  readonly provider: OwnerProvider;
  refs: number;
}

/** Capability names a caller can request. Extended by the owning domain. */
interface OwnerCapabilityNeeds {}

/** Capabilities merged into the registration handle. Extended by the owning
 *  domain, so the neutral handle stays free of event/filter names. */
interface OwnerCapabilities {}

/** What a capability factory receives. `key` is the shared owner entry (a
 *  stable object per active owner), while `isActive` is this handle's view. */
interface OwnerCapabilityContext {
  readonly identity: OwnerIdentity;
  readonly key: object;
  isActive(): boolean;
  onRelease(hook: () => void): void;
}

interface OwnerCapabilityBinding {
  readonly value: object;
  deactivate(): void;
}

type OwnerCapabilityFactory = (
  context: OwnerCapabilityContext,
) => OwnerCapabilityBinding;

interface OwnerHandle {
  readonly identity: OwnerIdentity;
  readonly active: boolean;
  release(): void;
}

type OwnerRegistration = OwnerHandle & OwnerCapabilities;

const NAMESPACE_MAX_LENGTH = 64;
const NAMESPACE_SEGMENT = "[a-z][a-z0-9-]*";
const NAMESPACE_PATTERN = new RegExp(
  `^${NAMESPACE_SEGMENT}(?:\\.${NAMESPACE_SEGMENT})*$`,
);
/** Reserved first segment, matched case-insensitively. */
const RESERVED_NAMESPACE = "foliplus";

/** Why `namespace` is not a legal owner name, or null. Upper case is rejected,
 *  never silently lower-cased. `allowReserved` is only reachable through the
 *  internal authority symbol; the public registration never carries it. */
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
  register(namespace: OwnerNamespace, descriptor: OwnerDescriptor): OwnerEntry {
    const problem = namespaceProblem(namespace, {
      allowReserved: descriptor[CORE_OWNER_AUTHORITY] === true,
    });
    if (problem) throw new Error(log.msg(problem));
    const provider = providerOf(descriptor);
    const existing = this.active.get(namespace);
    if (existing) {
      if (existing.provider.providerKey !== provider.providerKey) {
        throw new Error(
          log.msg(
            `owner namespace "${namespace}" is already owned by ${describeProvider(
              existing.provider,
            )}, not ${describeProvider(provider)}`,
          ),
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

/** Per-map capability factories. A domain registers its factory when its
 *  runtime initializes; the owner API stays unaware of the domain. */
const capabilityFactories = new WeakMap<L.Map, Map<string, OwnerCapabilityFactory>>();

const provideOwnerCapability = (
  map: L.Map,
  name: string,
  factory: OwnerCapabilityFactory,
): void => {
  let factories = capabilityFactories.get(map);
  if (!factories) {
    factories = new Map();
    capabilityFactories.set(map, factories);
  }
  factories.set(name, factory);
};

/** Register one owner handle on a map. The registry allocates the owner id;
 *  the caller never supplies one and never sees the registry. */
const registerOwner = (
  map: L.Map,
  descriptor: OwnerDescriptor,
  needs: OwnerCapabilityNeeds = {},
): OwnerRegistration => {
  ensureOwnerApi(map);
  const registry = identityRegistryOf(map);
  const entry = registry.register(descriptor.namespace, descriptor);
  const bindings: OwnerCapabilityBinding[] = [];
  const capabilities: Record<string, object> = {};
  let released = false;
  const isActive = (): boolean =>
    !released &&
    registry.currentOwner(entry.identity.namespace) === entry.identity.ownerId;
  const context: OwnerCapabilityContext = {
    identity: entry.identity,
    key: entry,
    isActive,
    onRelease: hook =>
      registry.onRelease(entry.identity.namespace, entry.identity.ownerId, hook),
  };
  try {
    for (const [name, wanted] of Object.entries(needs)) {
      if (!wanted) continue;
      const factory = capabilityFactories.get(map)?.get(name);
      if (!factory) {
        throw new Error(
          log.msg(
            `owner "${descriptor.namespace}" requested capability "${name}", but no provider is registered on this map`,
          ),
        );
      }
      const binding = factory(context);
      bindings.push(binding);
      capabilities[name] = binding.value;
    }
  } catch (error) {
    for (const binding of bindings.reverse()) binding.deactivate();
    registry.release(entry.identity.namespace, entry.identity.ownerId);
    throw error;
  }
  const release = (): void => {
    if (released) return;
    released = true;
    for (const binding of bindings.reverse()) binding.deactivate();
    registry.release(entry.identity.namespace, entry.identity.ownerId);
  };
  return Object.freeze({
    identity: entry.identity,
    get active() {
      return isActive();
    },
    release,
    ...capabilities,
  }) as OwnerRegistration;
};

/** Seed the neutral owner registration on `map.foliplus`. Idempotent; the
 *  registry itself is never mounted. */
const ensureOwnerApi = (map: L.Map): void => {
  if (map.foliplus?.registerOwner) return;
  mountMapApi(map, "registerOwner", ((descriptor, needs) =>
    registerOwner(map, descriptor, needs)) as MapFoliplus["registerOwner"]);
};

/** The internal authority pair a core-owned entry spreads into its control
 *  spec. It grants only the reserved root; it is not an owner manifest and
 *  does not exempt the entry from uniqueness, refcount or tombstone rules. */
const coreOwnerNamespace = (namespace: string) =>
  Object.freeze({
    ownerNamespace: namespace,
    ownerAuthority: CORE_OWNER_AUTHORITY,
  });

export {
  CORE_OWNER_AUTHORITY,
  coreOwnerNamespace,
  ensureOwnerApi,
  provideOwnerCapability,
  registerOwner,
};
export type {
  OwnerCapabilityBinding,
  OwnerCapabilityContext,
  OwnerCapabilityNeeds,
  OwnerDescriptor,
  OwnerRegistration,
};
