// core/persistence/type — the schema-agnostic kernel contracts.
//
// The kernel owns mechanism only: records, domains and owners are registered
// by the domain layer that owns them, and nothing here names a component, a
// field or a stored shape. A record is one storage key holding one versioned
// envelope; its domains are the top-level payload slices inside that envelope.

/** One domain slice's stored-shape codec. `parse` receives the raw JSON slice
 *  and returns `undefined` for a slice it cannot understand (the kernel treats
 *  the domain as missing and keeps the refusal observable). `serialize` is the
 *  inverse and must never return a half-parsed value. */
interface DomainCodec<D> {
  readonly parse: (raw: unknown) => D | undefined;
  readonly serialize: (value: D) => unknown;
}

/** A pure domain update. The kernel owns when it runs, in which order, and how
 *  often the record is written. `undefined` clears the domain from the
 *  envelope. */
type DomainReducer<D> = (doc: D | undefined) => D | undefined;

/** One field path inside a domain value: non-empty string segments. A patch
 *  declares the paths it may write; the kernel owns the rest of the domain. */
type LayerPath = readonly string[];

/** How a submitted update relates to an owner's still-pending ones. `compose`
 *  keeps them in submission order; `replace` drops this owner's pending updates
 *  whose paths overlap the new one. */
type PatchMode = "compose" | "replace";

/** The kernel's only I/O seam. The production port wraps the platform storage
 *  helpers; tests inject an in-memory fake with counters. */
interface StoragePort {
  readonly read: (key: string, name?: string) => unknown;
  readonly write: (key: string, value: unknown, name?: string) => boolean;
  readonly remove: (key: string, name?: string) => boolean;
}

/** One save failure reported to the owner's hook. `event` is the owner-supplied
 *  diagnostic name (the kernel itself has no vocabulary of its own). */
interface PersistenceFailure {
  readonly key: string;
  readonly event?: string;
  readonly error: Error;
  readonly attempts: number;
}

/** Per-map kernel options. `beforeWrite` is a test-only observation seam: it
 *  sees the exact envelope immediately before the one storage write. */
interface KernelOptions {
  readonly storage?: StoragePort;
  readonly debounceMs?: number;
  readonly retryDelaysMs?: readonly number[];
  readonly onFailure?: (failure: PersistenceFailure) => void;
  readonly beforeWrite?: (key: string, value: unknown) => void;
}

/** One record's identity: the storage key, the one envelope version gate and
 *  the optional owner diagnostics. The record shape itself is never listed
 *  here: domains arrive with their codecs at registration time. */
interface RecordSpec {
  readonly key: string;
  readonly version: number;
  /** Diagnostic prefix for storage logs. Owner-supplied data, not vocabulary. */
  readonly name?: string;
  readonly debounceMs?: number;
  readonly failureEvent?: string;
}

/** Read-only counters for tests and benchmarks. They are observations, not a
 *  control surface. */
interface PersistenceStats {
  readonly reads: number;
  readonly domainParses: number;
  readonly parseMisses: number;
  readonly serializes: number;
  readonly writes: number;
  readonly failures: number;
  readonly pending: number;
  readonly retries: number;
  /** Paths this record's domains currently have an owner for. */
  readonly ownedPaths: number;
}

/** One owner's typed capability on one domain. Two handles for the same domain
 *  are two owners: their pending updates are ordered, never merged together.
 *
 *  Reads hand out the in-memory authority itself (zero copy, stable identity):
 *  its root is frozen, and the whole value MUST be treated as immutable -
 *  mutating it bypasses the dirty set, so the kernel may persist the mutation
 *  together with an unrelated later update. Nested values are structurally
 *  shared for the same reason. */
interface DomainHandle<D> {
  readonly name: string;
  read(): D | undefined;
  submit(reducer: DomainReducer<D>): void;
  /** Submit an absolute patch: it supersedes every still-pending update of this
   *  owner on this domain. Use it when the reducer recomputes the whole domain
   *  from live sources (the last resolver wins, as the pre-kernel queue did);
   *  `submit` keeps composing for incremental reducers. */
  submitReplace(reducer: DomainReducer<D>): void;
  submitSync(reducer: DomainReducer<D>): boolean;
  /** Write only `paths`: the reducer sees the whole doc and the kernel merges
   *  back exactly those paths. A path that is owned by another handle (equal,
   *  ancestor or descendant) is a contract violation: the update is isolated
   *  and reported, and nothing is written. */
  patch(paths: readonly LayerPath[], reducer: DomainReducer<D>, mode?: PatchMode): void;
  /** Synchronous form: returns whether the write reached storage. */
  patchSync(paths: readonly LayerPath[], reducer: DomainReducer<D>): boolean;
  dispose(): void;
}

/** The write-only capability a transaction hands out. */
interface TransactionHandle {
  /** `writerTag` is the logical writer's identity: a transaction inherits the
   *  path ownership of that writer's handles. */
  domain<D>(
    name: string,
    codec: DomainCodec<D>,
    writerTag: object,
  ): Pick<DomainHandle<D>, "patch" | "submit">;
}

/** The domain map a record's typed handle is parameterized by. */
type DomainMap = Record<string, unknown>;

/** One registered record. The handle is a capability minted by the kernel:
 *  `domain` only accepts the domains of this record's declared map, so a
 *  reducer cannot be submitted against another record or an untyped string. */
interface RecordHandle<Domains extends DomainMap = DomainMap> {
  readonly key: string;
  /** The frozen envelope observation, or null before anything was loaded or
   *  written. Every slice root is sealed authority; the same immutable contract
   *  as `DomainHandle.read` covers the nested values. */
  read(): Readonly<Partial<Domains>> | null;
  domain<K extends keyof Domains & string>(
    name: K,
    codec: DomainCodec<Domains[K]>,
    /** The logical writer's identity. Handles that pass the same tag share one
     *  kernel owner (and therefore one path-ownership record); omitting it
     *  mints a fresh owner per handle. */
    writerTag?: object,
  ): DomainHandle<Domains[K]>;
  transaction(run: (tx: TransactionHandle) => void): boolean;
  flush(): boolean;
  drop(): boolean;
  stats(): PersistenceStats;
  dispose(): void;
}

export type {
  DomainCodec,
  DomainHandle,
  DomainMap,
  DomainReducer,
  KernelOptions,
  LayerPath,
  PatchMode,
  PersistenceFailure,
  PersistenceStats,
  RecordHandle,
  RecordSpec,
  StoragePort,
  TransactionHandle,
};
