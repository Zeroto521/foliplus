// core/persistence/kernel — the per-map record registry and typed capabilities.
//
// One kernel per map owns every registered record. A record handle is a
// capability the kernel mints at registration; the domain handles it opens are
// the only way to submit a typed reducer. Nothing here names a component or a
// stored field: specs and codecs arrive from their owners, and the kernel is
// the one place that turns them into ordered transactions, flushes and retries.
import {
  DEFAULT_DEBOUNCE_MS,
  RETRY_DELAYS_MS,
  cancel,
  enqueue,
  flushQueue,
  submitSyncOp,
} from "./queue.js";
import {
  type RecordState,
  createRecordState,
  disposeDomain,
  dropRecordState,
  ensureDomain,
  loadRecordState,
  readDomain,
  readRecordState,
  registerDomain,
  releaseOwnerPaths,
  resetRecordState,
} from "./record.js";
import { platformStorage } from "./storage.js";
import type {
  DomainCodec,
  DomainHandle,
  DomainMap,
  KernelOptions,
  PersistenceStats,
  RecordHandle,
  RecordSpec,
  TransactionHandle,
} from "./type.js";
import { createLogger } from "#platform/log.js";

/** One kernel per map (or any other per-session owner object). Weak so a
 * dropped map leaves nothing behind. */
const kernels = new WeakMap<object, PersistenceKernel>();

/** Module diagnostics prefix for every message this module throws. */
const log = createLogger("PersistenceKernel");

/** The options one kernel was created with, resolved once. */
type ResolvedOptions = {
  readonly storage: NonNullable<KernelOptions["storage"]>;
  readonly debounceMs: number;
  readonly retryDelaysMs: readonly number[];
  readonly onFailure: KernelOptions["onFailure"];
  readonly beforeWrite: KernelOptions["beforeWrite"];
};

const resolveOptions = (options: KernelOptions): ResolvedOptions => ({
  storage: options.storage ?? platformStorage,
  debounceMs: options.debounceMs ?? DEFAULT_DEBOUNCE_MS,
  retryDelaysMs: options.retryDelaysMs ?? RETRY_DELAYS_MS,
  onFailure: options.onFailure,
  beforeWrite: options.beforeWrite,
});

/** The kernel facade. It is intentionally not exported: `persistenceKernelOf`
 *  is the one entry and its return type stays opaque to callers, so nobody can
 *  construct a second registry for one map. */
class PersistenceKernel {
  private readonly options: ResolvedOptions;
  private readonly records = new Map<string, RecordState>();

  constructor(options: KernelOptions) {
    this.options = resolveOptions(options);
  }

  /** Register (or re-register, for a second component instance) one record.
   *  The stored envelope is read and version-gated exactly once per physical
   *  record; a conflicting version for the same key is a programming error,
   *  not a migration. */
  registerRecord<Domains extends DomainMap>(spec: RecordSpec): RecordHandle<Domains> {
    const existing = this.records.get(spec.key);
    if (existing !== undefined) {
      if (existing.version !== spec.version) {
        throw new Error(
          log.msg(
            `record "${spec.key}" is already registered at version ${existing.version}, not ${spec.version}`,
          ),
        );
      }
      existing.refs += 1;
      return this.recordHandle<Domains>(existing);
    }
    const state = createRecordState(spec, this.options);
    loadRecordState(state);
    this.records.set(spec.key, state);
    return this.recordHandle<Domains>(state);
  }

  /** TEST-ONLY: forget every record's content and cancel its timers, as if the
   *  page had just loaded. The registry entries stay, so handles a facade
   *  cached keep working against a fresh envelope. Production code never calls
   *  it: a real map's kernel dies with the map, and the name says so. */
  resetForTests(): void {
    for (const state of this.records.values()) {
      cancel(state);
      resetRecordState(state);
    }
  }

  private recordHandle<Domains extends DomainMap>(
    state: RecordState,
  ): RecordHandle<Domains> {
    let disposed = false;
    return {
      key: state.key,
      read: () =>
        disposed ? null : (readRecordState(state) as Readonly<Partial<Domains>> | null),
      domain: <K extends keyof Domains & string>(
        name: K,
        codec: DomainCodec<Domains[K]>,
        writerTag?: object,
      ): DomainHandle<Domains[K]> => {
        if (disposed) throw new Error(log.msg(`record "${state.key}" is disposed`));
        return this.domainHandle<Domains[K]>(state, name, codec, writerTag);
      },
      transaction: run => {
        if (disposed) return false;
        return this.transaction(state, run);
      },
      flush: () => (disposed ? false : flushQueue(state, true)),
      drop: () => (disposed ? false : dropRecordState(state)),
      stats: () => statsOf(state),
      dispose: () => {
        if (disposed) return;
        disposed = true;
        state.refs -= 1;
        if (state.refs > 0) return;
        // Teardown flushes its own dirty state before the registration goes.
        // Domain capabilities still held by an owner go inert with it
        // (state.refs === 0): they own no record any more, so a late submit
        // must not resurrect a write behind the controller's back.
        flushQueue(state, true);
        cancel(state);
        state.timers.dispose();
        this.records.delete(state.key);
      },
    };
  }

  private domainHandle<D>(
    state: RecordState,
    name: string,
    codec: DomainCodec<D>,
    writerTag?: object,
  ): DomainHandle<D> {
    if (typeof codec?.parse !== "function" || typeof codec.serialize !== "function") {
      throw new Error(log.msg(`domain "${name}" needs a parse/serialize codec`));
    }
    registerDomain(state, name, codec);
    let owner: number;
    if (writerTag === undefined) {
      owner = state.nextOwner++;
    } else {
      const known = state.writerOwners.get(writerTag);
      owner = known ?? state.nextOwner++;
      state.writerOwners.set(writerTag, owner);
      state.ownerRefs.set(owner, (state.ownerRefs.get(owner) ?? 0) + 1);
    }
    let disposed = false;
    return {
      name,
      read: () => (disposed ? undefined : (readDomain(state, name) as D | undefined)),
      submit: reducer => {
        if (disposed || state.refs === 0) return;
        enqueue(state, name, owner, reducer as (doc: unknown) => unknown);
      },
      submitReplace: reducer => {
        if (disposed || state.refs === 0) return;
        enqueue(state, name, owner, reducer as (doc: unknown) => unknown, "replace");
      },
      submitSync: reducer => {
        if (disposed || state.refs === 0) return true;
        return submitSyncOp(state, name, owner, reducer as (doc: unknown) => unknown);
      },
      patch: (paths, reducer, mode = "compose") => {
        if (disposed || state.refs === 0) return;
        enqueue(state, name, owner, reducer as (doc: unknown) => unknown, mode, paths);
      },
      patchSync: (paths, reducer) => {
        if (disposed || state.refs === 0) return true;
        return submitSyncOp(
          state,
          name,
          owner,
          reducer as (doc: unknown) => unknown,
          paths,
        );
      },
      dispose: () => {
        if (disposed) return;
        disposed = true;
        const refs =
          writerTag === undefined ? 0 : (state.ownerRefs.get(owner) ?? 1) - 1;
        if (refs > 0) state.ownerRefs.set(owner, refs);
        else {
          state.ownerRefs.delete(owner);
          releaseOwnerPaths(state, owner);
        }
        disposeDomain(state, name);
      },
    };
  }

  /** Apply one owner transaction atomically: reducers run against the current
   *  authority, a throw rolls back every staged domain, and the envelope is
   *  written once at the end. */
  private transaction(
    state: RecordState,
    run: (tx: TransactionHandle) => void,
  ): boolean {
    if (state.inTransaction) {
      throw new Error(log.msg("nested persistence transaction"));
    }
    // Read-merge-write: pending updates are part of the document this
    // transaction reads, so it can never overwrite an owner's earlier change.
    flushQueue(state, false);
    const backup = new Map<string, { value: unknown; raw: unknown }>();
    const dirtyBefore = new Set(state.dirty);
    const staged: Array<{ domain: string; reducer: (doc: unknown) => unknown }> = [];
    const tx: TransactionHandle = {
      domain: <D>(name: string, codec: DomainCodec<D>) => ({
        submit: reducer => {
          // Snapshot before ensureDomain: its one-time parse may set the value
          // or drop an unreadable raw slice, and a rollback must undo both.
          const known = state.domains.get(name);
          if (known !== undefined && !backup.has(name)) {
            backup.set(name, { value: known.value, raw: known.raw });
          }
          ensureDomain(state, name, codec);
          if (!backup.has(name)) backup.set(name, { value: undefined, raw: undefined });
          staged.push({ domain: name, reducer: reducer as (doc: unknown) => unknown });
        },
      }),
    };
    state.inTransaction = true;
    try {
      run(tx);
    } catch (error) {
      state.inTransaction = false;
      reportTransactionFailure(state, error);
      return false;
    }
    for (const { domain, reducer } of staged) {
      const slice = state.domains.get(domain);
      if (slice === undefined || slice.codec === null) continue;
      if (!backup.has(domain)) {
        backup.set(domain, { value: slice.value, raw: slice.raw });
      }
      try {
        slice.value = reducer(slice.value);
        state.dirty.add(domain);
        state.present = true;
      } catch (error) {
        for (const [name, saved] of backup) {
          const target = state.domains.get(name);
          if (target === undefined) continue;
          target.value = saved.value;
          target.raw = saved.raw;
        }
        for (const name of backup.keys()) {
          if (!dirtyBefore.has(name)) state.dirty.delete(name);
        }
        state.inTransaction = false;
        reportTransactionFailure(state, error);
        return false;
      }
    }
    state.inTransaction = false;
    return flushQueue(state, true);
  }
}

const reportTransactionFailure = (state: RecordState, error: unknown): void => {
  const failure = {
    key: state.key,
    ...(state.failureEvent !== undefined ? { event: state.failureEvent } : {}),
    error: new Error(
      log.msg(
        error instanceof Error
          ? `persistence transaction failed: ${error.message}`
          : "persistence transaction failed",
      ),
    ),
    attempts: 1,
  };
  try {
    state.onFailure?.(failure);
  } catch {
    // Same rule as the queue: a broken diagnostics hook never breaks the doc.
  }
};

/** A frozen observation of one record's counters. */
const statsOf = (state: RecordState): PersistenceStats =>
  Object.freeze({
    ...state.stats,
    pending: state.pending.length,
    ownedPaths: [...state.ownerPaths.values()].reduce(
      (sum, paths) => sum + paths.size,
      0,
    ),
  });

/** The map's kernel, created on first use. The first caller's options win:
 *  a later mount of another component joins the same kernel instead of
 *  opening a second registry with different storage. */
const persistenceKernelOf = (
  owner: object,
  options: KernelOptions = {},
): PersistenceKernel => {
  let kernel = kernels.get(owner);
  if (kernel === undefined) {
    kernel = new PersistenceKernel(options);
    kernels.set(owner, kernel);
  }
  return kernel;
};

export { persistenceKernelOf };
