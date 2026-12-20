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
  PatchMode,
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
  /** Live handle count per logical owner: the one owner bookkeeping. A domain
   *  is multi-owner when this map names anyone besides the writer asking. */
  readonly ownerCounts: Map<number, number>;
  value: unknown;
  raw: unknown;
}

/** One pending update: a reducer plus the field paths it may write. `paths`
 *  null is a whole-domain update, legal only while its domain has one owner. */
interface PatchEntry {
  readonly paths: readonly (readonly string[])[] | null;
  readonly reducer: DomainReducer<unknown>;
  readonly mode: PatchMode;
}

/** One ordered pending update. `owner` is the handle identity: only
 *  consecutive updates of the same owner and domain may merge, so two owners
 *  sharing a domain can never be composed into one reducer. */
interface PendingOp {
  readonly domain: string;
  readonly owner: number;
  readonly epoch: number;
  /** The merged updates, applied in submission order. An array, not a
   *  composed closure: 10k coalesced updates must not build a 10k-deep call
   *  chain at flush. */
  readonly entries: PatchEntry[];
}

/** One path-ownership trie node. `owner` owns exactly this path; every node's
 *  `subtreeOwners` is the union below it, so an ancestor write can see an owned
 *  descendant (and vice versa) in O(depth). */
interface OwnerNode {
  owner: number | undefined;
  readonly children: Map<string, OwnerNode>;
  readonly subtreeOwners: Set<number>;
}

const createOwnerNode = (): OwnerNode => ({
  owner: undefined,
  children: new Map(),
  subtreeOwners: new Set(),
});

/** Canonical identity of one path. */
const pathKey = (path: readonly string[]): string => JSON.stringify(path);

/** Validate one declared path: non-empty, non-empty segments, and no segment
 *  that could reach a prototype. */
const isCanonicalPath = (path: readonly string[]): boolean =>
  path.length > 0 &&
  path.every(
    segment =>
      segment !== "" &&
      segment !== "__proto__" &&
      segment !== "constructor" &&
      segment !== "prototype",
  );

/** True when any node at or below `path` is owned by a different owner. */
const ownershipConflict = (
  root: OwnerNode,
  path: readonly string[],
  owner: number,
): boolean => {
  let node = root;
  for (const segment of path) {
    if (node.owner !== undefined && node.owner !== owner) return true;
    const child = node.children.get(segment);
    if (child === undefined) return false;
    node = child;
  }
  for (const other of node.subtreeOwners) if (other !== owner) return true;
  return false;
};

/** Claim one path for `owner` (the caller has already checked the conflict). */
const ownershipAcquire = (
  root: OwnerNode,
  path: readonly string[],
  owner: number,
): void => {
  let node = root;
  node.subtreeOwners.add(owner);
  for (const segment of path) {
    let child = node.children.get(segment);
    if (child === undefined) {
      child = createOwnerNode();
      node.children.set(segment, child);
    }
    child.subtreeOwners.add(owner);
    node = child;
  }
  node.owner = owner;
};

/** Release one path and prune the branch it leaves empty. */
const ownershipRelease = (
  root: OwnerNode,
  path: readonly string[],
  owner: number,
): void => {
  const trail: Array<{ parent: OwnerNode; segment: string; node: OwnerNode }> = [];
  let node = root;
  for (const segment of path) {
    const child = node.children.get(segment);
    if (child === undefined) return;
    trail.push({ parent: node, segment, node: child });
    node = child;
  }
  if (node.owner === owner) node.owner = undefined;
  for (let i = trail.length - 1; i >= 0; i -= 1) {
    const { parent, segment, node: current } = trail[i]!;
    const owners = new Set<number>();
    if (current.owner !== undefined) owners.add(current.owner);
    for (const child of current.children.values()) {
      for (const id of child.subtreeOwners) owners.add(id);
    }
    current.subtreeOwners.clear();
    for (const id of owners) current.subtreeOwners.add(id);
    if (current.owner === undefined && current.children.size === 0) {
      parent.children.delete(segment);
    }
    const parentOwners = new Set<number>();
    if (parent.owner !== undefined) parentOwners.add(parent.owner);
    for (const child of parent.children.values()) {
      for (const id of child.subtreeOwners) parentOwners.add(id);
    }
    parent.subtreeOwners.clear();
    for (const id of parentOwners) parent.subtreeOwners.add(id);
  }
};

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
  readonly ownership: OwnerNode;
  /** Reverse index of the ownership trie: owner -> claimed path keys. */
  readonly ownerPaths: Map<number, Set<string>>;
  /** Logical writer -> kernel owner id. One owner may hold several handles. */
  writerOwners: WeakMap<object, number>;
  /** Live handle count per owner; ownership is released at zero. */
  readonly ownerRefs: Map<number, number>;
  /** Owners whose last handle was released: their queued ops never land. */
  readonly releasedOwners: Set<number>;
  readonly stats: MutableStats;
  pending: PendingOp[];
  present: boolean;
  epoch: number;
  refs: number;
  nextOwner: number;
  retries: number;
  terminal: boolean;
  inTransaction: boolean;
  /** A flush is applying pending ops: nested writes only enqueue, nested
   *  flushes are ignored (no recursion). */
  applying: boolean;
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
    ownership: createOwnerNode(),
    ownerPaths: new Map(),
    writerOwners: new WeakMap(),
    ownerRefs: new Map(),
    releasedOwners: new Set(),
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
    applying: false,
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
    state.domains.set(name, {
      codec: null,
      ownerCounts: new Map(),
      value: undefined,
      raw,
    });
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
    domain = {
      codec: null,
      ownerCounts: new Map(),
      value: undefined,
      raw: undefined,
    };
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
  owner: number,
): DomainState => {
  const domain = ensureDomain(state, name, codec);
  domain.ownerCounts.set(owner, (domain.ownerCounts.get(owner) ?? 0) + 1);
  return domain;
};

/** True when a writer other than `owner` still holds `name`. A domain with one
 *  owner accepts whole-domain writes; with several it accepts paths only. */
const hasOtherOwner = (state: RecordState, name: string, owner: number): boolean => {
  const domain = state.domains.get(name);
  if (domain === undefined) return false;
  for (const other of domain.ownerCounts.keys()) if (other !== owner) return true;
  return false;
};

/** Drop one handle of one owner. The last owner unloads the codec but keeps
 *  the slice: the live value is serialized back to raw once, so another
 *  component writing the record later carries it through verbatim instead of
 *  losing it. */
const disposeDomain = (state: RecordState, name: string, owner: number): void => {
  const domain = state.domains.get(name);
  if (domain === undefined) return;
  const count = domain.ownerCounts.get(owner);
  if (count === undefined) return;
  if (count > 1) {
    domain.ownerCounts.set(owner, count - 1);
    return;
  }
  domain.ownerCounts.delete(owner);
  if (domain.ownerCounts.size > 0 || domain.codec === null) return;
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

/** One declared path's value in the reducer's candidate. `present` is false
 *  when the leaf (or one of its ancestors) is absent: an absent path is not a
 *  write, so a typo can never delete the authority's value. An explicit
 *  `undefined` value is present and is the documented delete. */
interface PathValue {
  readonly present: boolean;
  readonly value: unknown;
}

/** Read one path from a document, keeping "absent" distinct from an explicit
 *  `undefined` by walking with own-key checks. */
const readPathValue = (doc: unknown, path: readonly string[]): PathValue => {
  let node = doc;
  for (const segment of path) {
    if (node === null || typeof node !== "object") {
      return { present: false, value: undefined };
    }
    if (!Object.prototype.hasOwnProperty.call(node, segment)) {
      return { present: false, value: undefined };
    }
    node = (node as Record<string, unknown>)[segment];
  }
  return { present: true, value: node };
};

/** Plain read: absent and explicit `undefined` are the same observation. */
const readPath = (doc: unknown, path: readonly string[]): unknown =>
  readPathValue(doc, path).value;

/** True for the two containers a path may be written through. */
const isContainer = (value: unknown): value is Record<string, unknown> | unknown[] =>
  value !== null && typeof value === "object";

/** Canonical array index: "0" or a decimal without a leading zero. */
const isIndexSegment = (segment: string): boolean => /^(0|[1-9]\d*)$/.test(segment);

/** True when `value` can hold `segment` as a child: arrays only take indices,
 *  objects take any segment. */
const acceptsSegment = (value: unknown, segment: string): boolean =>
  isContainer(value) && (!Array.isArray(value) || isIndexSegment(segment));

/** True when the candidate's chain for `path` is writable: every ancestor it
 *  actually has is a container and an array only holds index segments. A
 *  scalar ancestor is a contract violation of the reducer, never a no-op that
 *  is silently dropped. */
const writableCandidateChain = (after: unknown, path: readonly string[]): boolean => {
  let node = after;
  for (let i = 0; i < path.length; i += 1) {
    const segment = path[i]!;
    if (node === undefined) return true;
    if (!isContainer(node)) return false;
    if (Array.isArray(node) && !isIndexSegment(segment)) return false;
    if (i === path.length - 1) return true;
    if (!Object.prototype.hasOwnProperty.call(node, segment)) return true;
    node = (node as Record<string, unknown>)[segment];
  }
  return true;
};

/** One merge-back's copy-once state. Every ancestor object is cloned at most
 *  once per pending op, so N paths under one 2000-key parent cost one copy. */
interface MergeContext {
  root: unknown;
  readonly clones: Map<object, unknown>;
}

const cloneOnce = <T extends object>(context: MergeContext, node: T): T => {
  const known = context.clones.get(node);
  if (known !== undefined) return known as T;
  const copy = (Array.isArray(node) ? [...node] : { ...node }) as T;
  context.clones.set(node, copy);
  return copy;
};

/** Write one present path into the cloned authority. A missing parent is
 *  created as an empty container of the candidate's kind (the parent chain is
 *  taken from the candidate, never its undeclared siblings); a parent of a
 *  different type is a rejection, never a silent coercion. Returns false when
 *  the path cannot be written, in which case the caller discards the context. */
const writePath = (
  context: MergeContext,
  after: unknown,
  path: readonly string[],
  value: unknown,
): boolean => {
  let source = after;
  if (context.root === undefined) {
    // A first write on an empty domain: the root is an empty container of the
    // candidate's kind, never the candidate itself (only declared paths land).
    // A present path already proved the candidate chain is a container.
    context.root = Array.isArray(source) ? [] : {};
  } else if (!isContainer(context.root)) {
    return false;
  } else {
    context.root = cloneOnce(context, context.root);
  }
  let parent = context.root as Record<string, unknown>;
  for (let i = 0; i < path.length - 1; i += 1) {
    const segment = path[i]!;
    let child = parent[segment];
    if (child === undefined) {
      const fromCandidate = isContainer(source)
        ? (source as Record<string, unknown>)[segment]
        : undefined;
      child = Array.isArray(fromCandidate) ? [] : {};
    }
    if (!acceptsSegment(child, path[i + 1]!)) return false;
    const cloned = cloneOnce(context, child as object);
    parent[segment] = cloned;
    parent = cloned as Record<string, unknown>;
    source = isContainer(source)
      ? (source as Record<string, unknown>)[segment]
      : undefined;
  }
  if (!acceptsSegment(parent, path[path.length - 1]!)) return false;
  const leaf = path[path.length - 1]!;
  if (Array.isArray(parent)) parent[Number(leaf)] = value;
  else if (value === undefined) delete (parent as Record<string, unknown>)[leaf];
  else (parent as Record<string, unknown>)[leaf] = value;
  return true;
};

const isEmptyPlainObject = (value: unknown): boolean =>
  value !== null &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  Object.keys(value as object).length === 0;

/** After a deletion at `path`, drop the empty plain-object ancestors it left
 *  behind, bottom-up, until one is non-empty or the domain root is reached
 *  (a filter id removed from a layer entry must not leave `{}`). Array
 *  elements keep their shape: no index is ever spliced away. */
const pruneEmptyAncestors = (context: MergeContext, path: readonly string[]): void => {
  for (let depth = path.length - 1; depth > 0; depth -= 1) {
    const parent = readPath(context.root, path.slice(0, depth - 1));
    if (!isContainer(parent) || Array.isArray(parent)) return;
    const segment = path[depth - 1]!;
    if (!isEmptyPlainObject(parent[segment])) return;
    delete parent[segment];
  }
};

/** Release every path one owner claimed. */
const disposeOwnerPaths = (state: RecordState, owner: number): void => {
  const paths = state.ownerPaths.get(owner);
  if (paths === undefined) return;
  for (const key of paths) {
    const path = JSON.parse(key) as string[];
    ownershipRelease(state.ownership, path, owner);
  }
  state.ownerPaths.delete(owner);
};

/** The first declared path that is malformed or owned by another owner. */
const conflictingPath = (
  state: RecordState,
  owner: number,
  paths: readonly (readonly string[])[],
): readonly string[] | null =>
  paths.find(
    path => !isCanonicalPath(path) || ownershipConflict(state.ownership, path, owner),
  ) ?? null;

/** A restorable copy of every claimed path. */
const snapshotOwnership = (state: RecordState): Array<[number, string[]]> =>
  [...state.ownerPaths].map(([owner, keys]) => [owner, [...keys]]);

/** Restore a snapshot taken before a failed transaction. */
const restoreOwnership = (
  state: RecordState,
  snapshot: Array<[number, string[]]>,
): void => {
  state.ownership.owner = undefined;
  state.ownership.children.clear();
  state.ownership.subtreeOwners.clear();
  state.ownerPaths.clear();
  for (const [owner, keys] of snapshot) {
    for (const key of keys) {
      ownershipAcquire(state.ownership, JSON.parse(key) as string[], owner);
      const paths = state.ownerPaths.get(owner);
      if (paths === undefined) state.ownerPaths.set(owner, new Set([key]));
      else paths.add(key);
    }
  }
};

/** The result of one merge-back: the new authority, or a rejection that must
 *  isolate the whole entry (nothing written, no path claimed). */
type MergeOutcome =
  { readonly ok: true; readonly value: unknown } | { readonly ok: false };

const MERGE_REJECTED: MergeOutcome = { ok: false };

/** Merge the declared paths of `after` into `before` and claim exactly the
 *  paths that changed for `owner`. The caller has already validated the
 *  canonical form of every path.
 *
 * Semantics: a present path is written with its candidate value; an absent
 * path is not a write; an explicit `undefined` deletes the key and prunes
 * emptied plain-object ancestors; a missing parent is created empty from the
 * candidate's chain; a parent of another type rejects the entry. */
const mergeDeclared = (
  state: RecordState,
  owner: number,
  before: unknown,
  after: unknown,
  declared: readonly (readonly string[])[],
): MergeOutcome => {
  const context: MergeContext = { root: before, clones: new Map() };
  // Shallow first, declaration order for equal lengths: a descendant write
  // lands after its ancestor and wins, as the spec requires.
  const ordered = declared
    .map((path, index) => ({ path, index }))
    .sort((a, b) => a.path.length - b.path.length || a.index - b.index)
    .map(entry => entry.path);
  const changed = new Set<string>();
  for (const path of ordered) {
    if (!writableCandidateChain(after, path)) return MERGE_REJECTED;
    const { present, value } = readPathValue(after, path);
    if (!present) continue;
    if (Object.is(readPath(context.root, path), value)) continue;
    if (!writePath(context, after, path, value)) return MERGE_REJECTED;
    if (value === undefined) pruneEmptyAncestors(context, path);
    changed.add(pathKey(path));
  }
  if (changed.size === 0) return { ok: true, value: before };
  for (const key of changed) {
    const existing = state.ownerPaths.get(owner);
    if (existing?.has(key) === true) continue;
    ownershipAcquire(state.ownership, JSON.parse(key) as string[], owner);
    if (existing === undefined) state.ownerPaths.set(owner, new Set([key]));
    else existing.add(key);
  }
  return { ok: true, value: context.root };
};

/** Apply one pending op to the authority. A throwing or conflicting entry is
 *  isolated: it changes nothing, the failure is reported, and the queue keeps
 *  going with the next entry. */
const applyPendingOp = (state: RecordState, op: PendingOp): boolean => {
  if (op.epoch !== state.epoch) return false;
  // A released writer's queued updates never land and never re-claim a path,
  // even while another owner keeps the codec loaded.
  if (state.releasedOwners.has(op.owner)) return false;
  const domain = state.domains.get(op.domain);
  if (domain === undefined || domain.codec === null) return false;
  let next = domain.value;
  let groupSource: unknown = null;
  let groupPaths: Array<readonly string[]> = [];
  const settleGroup = (): void => {
    if (groupPaths.length === 0) return;
    const outcome = mergeDeclared(state, op.owner, next, groupSource, groupPaths);
    if (outcome.ok) next = outcome.value;
    else {
      reportFailure(
        state,
        `persistence path write rejected for ${op.domain}`,
        new Error(
          log.msg("a declared path cannot be written through a non-container parent"),
        ),
        1,
      );
    }
    groupPaths = [];
    groupSource = null;
  };
  for (const entry of op.entries) {
    if (entry.paths === null) {
      settleGroup();
      if (hasOtherOwner(state, op.domain, op.owner)) {
        reportFailure(
          state,
          `persistence whole-domain write rejected for ${op.domain}`,
          new Error(log.msg("a multi-owner domain only accepts path writes")),
          1,
        );
        continue;
      }
      try {
        const candidate = entry.reducer(next);
        if (!Object.is(candidate, next)) next = candidate;
      } catch (error) {
        reportFailure(state, `persistence reducer failed for ${op.domain}`, error, 1);
      }
      continue;
    }
    const paths = entry.paths;
    if (paths.length === 0) {
      reportFailure(
        state,
        `persistence path write rejected for ${op.domain}`,
        new Error(log.msg("a path write needs at least one path")),
        1,
      );
      continue;
    }
    const bad = conflictingPath(state, op.owner, paths);
    if (bad !== null) {
      reportFailure(
        state,
        `persistence path conflict for ${op.domain}`,
        new Error(
          log.msg(`path ${pathKey(bad)} is invalid or owned by another writer`),
        ),
        1,
      );
      continue;
    }
    try {
      // Fold consecutive path entries on one candidate, then merge them into
      // the authority once: a whole-domain entry in between settles the group.
      const base = groupPaths.length > 0 ? groupSource : next;
      const candidate = entry.reducer(base);
      if (candidate === undefined) {
        reportFailure(
          state,
          `persistence path reducer cleared ${op.domain}`,
          new Error(log.msg("a path reducer must return its domain, not undefined")),
          1,
        );
        continue;
      }
      if (Object.is(candidate, base)) continue;
      groupSource = candidate;
      groupPaths.push(...paths);
    } catch (error) {
      reportFailure(state, `persistence reducer failed for ${op.domain}`, error, 1);
    }
  }
  settleGroup();
  if (Object.is(next, domain.value)) return false;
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
    domain.ownerCounts.clear();
    domain.value = undefined;
    domain.raw = undefined;
  }
  state.dirty.clear();
  state.present = false;
  state.retries = 0;
  state.terminal = false;
  state.ownership.owner = undefined;
  state.ownership.children.clear();
  state.ownership.subtreeOwners.clear();
  state.ownerPaths.clear();
  state.writerOwners = new WeakMap();
  state.ownerRefs.clear();
  state.releasedOwners.clear();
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
  hasOtherOwner,
  loadRecordState,
  readDomain,
  readRecordState,
  mergeDeclared,
  conflictingPath,
  restoreOwnership,
  snapshotOwnership,
  registerDomain,
  disposeOwnerPaths,
  disposeDomain,
  reportFailure,
  resetRecordState,
  writeRecordState,
};
