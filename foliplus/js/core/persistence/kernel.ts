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
  type DomainSnapshot,
  type RecordState,
  assertOwnershipConsistent,
  conflictingPath,
  createRecordState,
  disposeDomain,
  dropRecordState,
  ensureDomain,
  hasOtherOwner,
  loadRecordState,
  mergeDeclared,
  readDomain,
  readRecordState,
  registerDomain,
  restoreDomain,
  restoreOwnership,
  retireOwner,
  revokeRecordState,
  sealAuthority,
  snapshotDomain,
  snapshotOwnership,
  writerOwnerOf,
} from "./record.js";
import { platformStorage } from "./storage.js";
import type {
  DomainCodec,
  DomainHandle,
  DomainMap,
  KernelOptions,
  PatchMode,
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
   *  page had just loaded. Registry entries stay, but every cached owner
   *  capability is detached with the content: a handle left undisposed by the
   *  previous test must not count as an owner of the next one. Production code
   *  never calls it: a real map's kernel dies with the map, and the name says
   *  so. */
  resetForTests(): void {
    for (const state of this.records.values()) {
      cancel(state);
      revokeRecordState(state);
    }
  }

  /** TEST-ONLY: assert one registered record's path-ownership trie is exactly
   *  the fold of its owner index. The trie is a hand-maintained index over
   *  `ownerPaths`, so a property test drives the ordinary acquire / release /
   *  rollback paths and calls this after each one; production has no second
   *  reader of the trie and pays nothing for it. */
  checkOwnershipInvariant(key: string): void {
    const state = this.records.get(key);
    if (state === undefined) {
      throw new Error(log.msg(`no record "${key}" to check ownership for`));
    }
    assertOwnershipConsistent(state);
  }

  /** TEST-ONLY: the mutable state behind one registered record, so a guard
   *  test can corrupt one representation on purpose and watch the invariant
   *  report it. Production code never asks for it: the handle's capability is
   *  the only production door to a record. */
  recordStateForTests(key: string): RecordState | undefined {
    return this.records.get(key);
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
    const owner =
      writerTag === undefined ? state.nextOwner++ : writerOwnerOf(state, writerTag);
    registerDomain(state, name, codec, owner);
    let disposed = false;
    /** Whole-domain writes are legal only while this writer is the one owner:
     *  another writer's pending field writes are invisible to them. */
    const assertWholeDomain = (): void => {
      if (hasOtherOwner(state, name, owner)) {
        throw new Error(log.msg("a multi-owner domain only accepts path writes"));
      }
    };
    return {
      name,
      read: () => (disposed ? undefined : (readDomain(state, name) as D | undefined)),
      submit: reducer => {
        if (disposed || state.refs === 0) return;
        assertWholeDomain();
        enqueue(state, name, owner, reducer as (doc: unknown) => unknown);
      },
      submitReplace: reducer => {
        if (disposed || state.refs === 0) return;
        assertWholeDomain();
        enqueue(state, name, owner, reducer as (doc: unknown) => unknown, "replace");
      },
      submitSync: reducer => {
        if (disposed || state.refs === 0) return true;
        assertWholeDomain();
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
        retireOwner(state, owner);
        disposeDomain(state, name, owner);
      },
    };
  }

  /** Apply one owner transaction atomically: reducers run against the current
   *  authority, a throw or a rejected path rolls back every staged domain and
   *  the path ownership, and the envelope is written once at the end. */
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
    const backup = new Map<string, DomainSnapshot>();
    const dirtyBefore = new Set(state.dirty);
    const presentBefore = state.present;
    const ownershipBefore = snapshotOwnership(state);
    const staged: Array<{
      domain: string;
      owner: number;
      paths: readonly (readonly string[])[] | null;
      reducer: (doc: unknown) => unknown;
      mode: PatchMode;
    }> = [];
    const stage = (
      name: string,
      codec: DomainCodec<unknown>,
      owner: number,
      paths: readonly (readonly string[])[] | null,
      reducer: (doc: unknown) => unknown,
      mode: PatchMode,
    ): void => {
      // Snapshot before ensureDomain: its one-time parse may set the value
      // or drop an unreadable raw slice, and a rollback must undo both.
      const known = state.domains.get(name);
      if (known !== undefined && !backup.has(name)) {
        backup.set(name, snapshotDomain(state, name)!);
      }
      ensureDomain(state, name, codec);
      if (!backup.has(name)) backup.set(name, snapshotDomain(state, name)!);
      staged.push({ domain: name, owner, paths, reducer, mode });
    };
    const rollback = (): void => {
      // stage() ensured every backed-up domain, and a domain is never removed
      // from the record, so every snapshot always resolves.
      for (const [name, saved] of backup) restoreDomain(state, name, saved);
      for (const name of backup.keys()) {
        if (!dirtyBefore.has(name)) state.dirty.delete(name);
      }
      state.present = presentBefore;
      restoreOwnership(state, ownershipBefore);
    };
    const reject = (error: unknown): false => {
      state.inTransaction = false;
      rollback();
      reportTransactionFailure(state, error);
      return false;
    };
    const tx: TransactionHandle = {
      domain: <D>(name: string, codec: DomainCodec<D>, writerTag: object) => {
        if (writerTag === null || typeof writerTag !== "object") {
          throw new Error(log.msg("a transaction domain needs a writer tag"));
        }
        const owner = writerOwnerOf(state, writerTag);
        return {
          submit: reducer => {
            if (hasOtherOwner(state, name, owner)) {
              throw new Error(log.msg("a multi-owner domain only accepts path writes"));
            }
            stage(
              name,
              codec as DomainCodec<unknown>,
              owner,
              null,
              reducer as (doc: unknown) => unknown,
              "compose",
            );
          },
          patch: (paths, reducer, mode = "compose") =>
            stage(
              name,
              codec as DomainCodec<unknown>,
              owner,
              paths,
              reducer as (doc: unknown) => unknown,
              mode,
            ),
        };
      },
    };
    state.inTransaction = true;
    try {
      run(tx);
    } catch (error) {
      return reject(error);
    }
    for (const entry of staged) {
      const slice = state.domains.get(entry.domain);
      if (slice === undefined || slice.codec === null) continue;
      if (entry.paths === null && hasOtherOwner(state, entry.domain, entry.owner)) {
        return reject(
          new Error(log.msg("a multi-owner domain only accepts path writes")),
        );
      }
      if (
        entry.paths !== null &&
        conflictingPath(state, entry.owner, entry.paths) !== null
      ) {
        return reject(
          new Error(log.msg("a transaction path is owned by another writer")),
        );
      }
      try {
        const next = entry.reducer(slice.value);
        if (entry.paths !== null && next === undefined) {
          return reject(
            new Error(log.msg("a path reducer must return its domain, not undefined")),
          );
        }
        let merged: unknown = next;
        if (entry.paths !== null) {
          const outcome = mergeDeclared(
            state,
            entry.owner,
            slice.value,
            next,
            entry.paths,
          );
          if (!outcome.ok) {
            return reject(
              new Error(
                log.msg(
                  "a transaction path cannot be written through a non-container parent",
                ),
              ),
            );
          }
          merged = outcome.value;
        }
        if (!Object.is(merged, slice.value)) {
          slice.value = sealAuthority(merged);
          state.dirty.add(entry.domain);
          state.present = true;
        }
      } catch (error) {
        return reject(error);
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
