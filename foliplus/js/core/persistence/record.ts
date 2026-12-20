// core/persistence/record — the in-memory authority for one registered record.
//
// One RecordState owns the loaded envelope, the per-domain value/raw slices and
// the codec registry. It performs no I/O and owns no timer: queue.ts schedules
// and writes, kernel.ts mints the typed handles. Structural sharing is the
// rule: a reducer replaces one domain value by reference and every untouched
// domain keeps its identity.
import type {
  DomainCodec,
  DomainReducer,
  KernelOptions,
  PersistenceFailure,
  RecordSpec,
  StoragePort,
} from "./type.js";
import { createLogger } from "#platform/log.js";
import { createTimers } from "#platform/timer.js";
import type { Timers } from "#platform/type.js";

/** The envelope member every record owns; never a domain. */
const VERSION_FIELD = "version" as const;

/** Module diagnostics prefix for every message this module throws or reports. */
const log = createLogger("PersistenceRecord");

/** One domain slice: its registered codec (null while nobody owns it), the
 *  parsed value and the raw JSON kept for opaque passthrough. */
interface DomainState {
  codec: DomainCodec<unknown> | null;
  owners: number;
  value: unknown;
  raw: unknown;
}

/** One ordered pending update. `owner` is the handle identity: only
 *  consecutive updates of the same owner and domain may merge, so two owners
 *  sharing a domain can never be composed into one reducer. */
interface PendingOp {
  readonly domain: string;
  readonly owner: number;
  readonly epoch: number;
  /** The merged pure reducers, applied in submission order. An array, not a
   *  composed closure: 10k coalesced updates must not build a 10k-deep call
   *  chain at flush. */
  readonly reducers: DomainReducer<unknown>[];
}

/** The mutable counters behind the read-only stats snapshot. */
interface MutableStats {
  reads: number;
  domainParses: number;
  parseMisses: number;
  serializes: number;
  writes: number;
  failures: number;
  retries: number;
}

/** The one record state. Storage and timers are the only effects; every value
 *  here is the authority until the queue writes it out. */
interface RecordState {
  readonly key: string;
  readonly version: number;
  readonly name: string;
  readonly debounceMs: number;
  readonly failureEvent: string | undefined;
  readonly storage: StoragePort;
  readonly onFailure: KernelOptions["onFailure"];
  readonly beforeWrite: KernelOptions["beforeWrite"];
  readonly retryDelaysMs: readonly number[];
  readonly timers: Timers;
  readonly domains: Map<string, DomainState>;
  readonly dirty: Set<string>;
  readonly stats: MutableStats;
  pending: PendingOp[];
  present: boolean;
  epoch: number;
  refs: number;
  nextOwner: number;
  retries: number;
  terminal: boolean;
  inTransaction: boolean;
}

/** Resolve the kernel-wide defaults once, at record creation. */
const createRecordState = (
  spec: RecordSpec,
  {
    storage,
    debounceMs,
    retryDelaysMs,
    onFailure,
    beforeWrite,
  }: {
    storage: StoragePort;
    debounceMs: number;
    retryDelaysMs: readonly number[];
    onFailure?: KernelOptions["onFailure"];
    beforeWrite?: KernelOptions["beforeWrite"];
  },
): RecordState => {
  if (spec.key === "") {
    throw new Error(log.msg("persistence record needs a storage key"));
  }
  if (!Number.isInteger(spec.version) || spec.version < 1) {
    throw new Error(log.msg(`persistence record ${spec.key} needs a positive version`));
  }
  return {
    key: spec.key,
    version: spec.version,
    name: spec.name ?? "persistence",
    debounceMs: spec.debounceMs ?? debounceMs,
    failureEvent: spec.failureEvent,
    storage,
    onFailure,
    beforeWrite,
    retryDelaysMs,
    timers: createTimers(),
    domains: new Map(),
    dirty: new Set(),
    stats: {
      reads: 0,
      domainParses: 0,
      parseMisses: 0,
      serializes: 0,
      writes: 0,
      failures: 0,
      retries: 0,
    },
    pending: [],
    present: false,
    epoch: 0,
    refs: 1,
    nextOwner: 1,
    retries: 0,
    terminal: false,
    inTransaction: false,
  };
};

/** Read the stored record exactly once. The version field is the one shape
 *  gate: a record of another generation is treated as absent, never migrated.
 *  Domains stay raw here; a codec parses one only when its owner registers. */
const loadRecordState = (state: RecordState): void => {
  const stored = state.storage.read(state.key, state.name);
  state.stats.reads += 1;
  if (stored === null || typeof stored !== "object" || Array.isArray(stored)) return;
  const envelope = stored as Record<string, unknown>;
  if (envelope[VERSION_FIELD] !== state.version) return;
  state.present = true;
  for (const [name, raw] of Object.entries(envelope)) {
    if (name === VERSION_FIELD) continue;
    state.domains.set(name, { codec: null, owners: 0, value: undefined, raw });
  }
};

/** Parse one raw slice through a codec, isolating a throwing parser. */
const parseSlice = (
  state: RecordState,
  name: string,
  codec: DomainCodec<unknown>,
  raw: unknown,
): unknown => {
  state.stats.domainParses += 1;
  try {
    const parsed = codec.parse(raw);
    if (parsed === undefined) state.stats.parseMisses += 1;
    return parsed;
  } catch (error) {
    reportFailure(state, `persistence parse failed for ${name}`, error, 1);
    state.stats.parseMisses += 1;
    return undefined;
  }
};

/** Bind a codec to a domain without an owner capability. The first codec for a
 *  slice parses the stored raw value once; a later one must be the same codec
 *  identity (a second parser for one slice would be two sources of truth). */
const ensureDomain = <D>(
  state: RecordState,
  name: string,
  codec: DomainCodec<D>,
): DomainState => {
  if (name === VERSION_FIELD) {
    throw new Error(log.msg(`"${VERSION_FIELD}" is the envelope member`));
  }
  let domain = state.domains.get(name);
  if (domain === undefined) {
    domain = { codec: null, owners: 0, value: undefined, raw: undefined };
    state.domains.set(name, domain);
  }
  if (domain.codec !== null && domain.codec !== (codec as DomainCodec<unknown>)) {
    throw new Error(
      log.msg(`codec conflict for domain "${name}" of record "${state.key}"`),
    );
  }
  if (domain.codec === null) {
    domain.codec = codec as DomainCodec<unknown>;
    if (domain.raw !== undefined) {
      const parsed = parseSlice(state, name, domain.codec, domain.raw);
      // An unreadable slice is dropped from the next envelope write: the owner
      // asked for this domain and its parser refused the stored data.
      if (parsed === undefined) domain.raw = undefined;
      else domain.value = parsed;
    }
  }
  return domain;
};

/** Bind one owner to a domain. Owners are the merge identities of the queue:
 *  two owners sharing a domain are ordered, never composed. */
const registerDomain = <D>(
  state: RecordState,
  name: string,
  codec: DomainCodec<D>,
): DomainState => {
  const domain = ensureDomain(state, name, codec);
  domain.owners += 1;
  return domain;
};

/** Drop one owner. The last owner unloads the codec but keeps the slice: the
 *  live value is serialized back to raw once, so another component writing the
 *  record later carries it through verbatim instead of losing it. */
const disposeDomain = (state: RecordState, name: string): void => {
  const domain = state.domains.get(name);
  if (domain === undefined || domain.owners === 0) return;
  domain.owners -= 1;
  if (domain.owners > 0 || domain.codec === null) return;
  domain.raw =
    domain.value === undefined ? undefined : domain.codec.serialize(domain.value);
  domain.codec = null;
  domain.value = undefined;
};

/** The authority read for one domain. */
const readDomain = (state: RecordState, name: string): unknown =>
  state.domains.get(name)?.value;

/** The whole current envelope as an owner sees it, or null before anything was
 *  ever loaded or written. Raw domains are returned as their stored slice. */
const readRecordState = (
  state: RecordState,
): Readonly<Record<string, unknown>> | null => {
  if (!state.present) return null;
  const out: Record<string, unknown> = { [VERSION_FIELD]: state.version };
  for (const [name, domain] of state.domains) {
    const value = domain.codec === null ? domain.raw : domain.value;
    if (value !== undefined) out[name] = value;
  }
  return out;
};

/** Assemble the envelope for the one write. Registered domains go through
 *  their codec; unregistered domains are copied verbatim. */
const serializeRecordState = (state: RecordState): Record<string, unknown> => {
  const out: Record<string, unknown> = { [VERSION_FIELD]: state.version };
  for (const [name, domain] of state.domains) {
    const value =
      domain.codec === null
        ? domain.raw
        : domain.value === undefined
          ? undefined
          : domain.codec.serialize(domain.value);
    if (value !== undefined) out[name] = value;
  }
  return out;
};

/** Apply one pending reducer to the authority. A throwing reducer is isolated:
 *  this update changes nothing, the failure is reported, and the queue keeps
 *  going with the next owner's update. */
const applyPendingOp = (state: RecordState, op: PendingOp): boolean => {
  if (op.epoch !== state.epoch) return false;
  const domain = state.domains.get(op.domain);
  if (domain === undefined || domain.codec === null) return false;
  let next = domain.value;
  let changed = false;
  for (const reducer of op.reducers) {
    // Each merged reducer is isolated: one throwing update neither reverts the
    // updates before it nor swallows the ones after it.
    try {
      const candidate = reducer(next);
      if (Object.is(candidate, next)) continue;
      next = candidate;
      changed = true;
    } catch (error) {
      reportFailure(state, `persistence reducer failed for ${op.domain}`, error, 1);
    }
  }
  if (!changed) return false;
  domain.value = next;
  state.dirty.add(op.domain);
  state.present = true;
  return true;
};

/** Report one failure to the owner's hook without ever throwing from the hook
 *  back into the kernel. */
const reportFailure = (
  state: RecordState,
  message: string,
  cause: unknown,
  attempts: number,
): void => {
  const detail = cause instanceof Error ? `${message}: ${cause.message}` : message;
  const error = new Error(
    log.msg(detail),
    cause instanceof Error ? { cause } : undefined,
  );
  const failure: PersistenceFailure = {
    key: state.key,
    ...(state.failureEvent !== undefined ? { event: state.failureEvent } : {}),
    error,
    attempts,
  };
  try {
    state.onFailure?.(failure);
  } catch {
    // A broken diagnostics hook is worse than none; the kernel keeps working.
  }
};

/** One storage write of the current authority. */
const writeRecordState = (state: RecordState): boolean => {
  if (state.dirty.size === 0) return true;
  const payload = serializeRecordState(state);
  state.stats.serializes += 1;
  state.beforeWrite?.(state.key, payload);
  const ok = state.storage.write(state.key, payload, state.name);
  if (!ok) return false;
  state.stats.writes += 1;
  state.present = true;
  state.dirty.clear();
  return true;
};

/** Forget the record's content and invalidate every update captured before the
 *  reset. Codecs and owner capabilities survive: handles cached by a facade
 *  keep working and start a fresh envelope. */
const resetRecordState = (state: RecordState): void => {
  state.epoch += 1;
  state.pending = [];
  for (const domain of state.domains.values()) {
    domain.value = undefined;
    domain.raw = undefined;
  }
  state.dirty.clear();
  state.present = false;
  state.retries = 0;
  state.terminal = false;
};

/** Drop the record's content from the authority and from storage. */
const dropRecordState = (state: RecordState): boolean => {
  let hadState = state.present || state.pending.length > 0;
  for (const domain of state.domains.values()) {
    if (domain.value !== undefined || domain.raw !== undefined) hadState = true;
  }
  resetRecordState(state);
  // An absent storage key is not a failed drop when the authority held state.
  return state.storage.remove(state.key, state.name) || hadState;
};

export type { RecordState };
export {
  applyPendingOp,
  createRecordState,
  dropRecordState,
  ensureDomain,
  loadRecordState,
  readDomain,
  readRecordState,
  registerDomain,
  disposeDomain,
  reportFailure,
  resetRecordState,
  writeRecordState,
};
