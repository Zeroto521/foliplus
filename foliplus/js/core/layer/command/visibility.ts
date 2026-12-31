// core/layer/command/visibility — the one visibility projection commit.
//
// The decision (intent, policy, effective shown, authorization), the physical
// carrier write and its outcome are one command. The caller supplies only
// adapters: where the intent and the author default are read, how the policy
// inputs are gathered, how the carrier is read and written. The returned commit
// is immutable and is the only input of the change channel's announcement, so
// no control can merge or synthesize a "hasWrittenVisible" of its own.
//
// Failure is an answer, not an exception swallowed: a carrier that throws
// yields `{ ok: false }` with no commit, the intent baseline is not advanced, and
// the next successful pass announces the intent. Nothing is published for a
// write that did not land.
import type { LayerRecord } from "../model/type.js";

/** One committed projection pass. Immutable: a caller may carry it until its
 *  own side effects have settled, but it cannot merge or synthesize one. */
type VisibilityCommit = {
  readonly id: string;
  readonly kind: LayerRecord["kind"];
  readonly entry: LayerRecord;
  /** Whether the carrier really changed; the only gate of the CHANGE half. */
  readonly hasWrittenVisible: boolean;
  /** Whether the user-visible intent moved since the previous pass. */
  readonly hasIntentMoved: boolean;
  /** The resolved intent at commit time, carried into the INTENT payload. */
  readonly isIntentVisible: boolean;
};

/** The baseline sink a commit records into. The change channel implements it,
 *  so the command decides the projection without depending on the publisher. */
type VisibilityBaseline = {
  /** Record one pass's resolved intent; returns whether it moved. */
  record(id: string, isVisible: boolean): boolean;
};

/** The visibility slice of one layer's stored intent, with its provenance. */
type VisibilityIntentFact = {
  readonly value: boolean | undefined;
  /** Whether the user set the dimension (provenance marker or a stored value). */
  readonly isOwned: boolean;
};

/** The physical carrier of the shown face. Implemented by the control: Leaflet
 *  map membership, a canvas HIDDEN class, or no honest carrier at all. */
type VisibilityCarrier = {
  /** Current shown state read from the carrier; null = no honest carrier. */
  read(): boolean | null;
  /** Land the write; true only when the carrier really changed. */
  write(isShown: boolean): boolean;
};

interface VisibilityCommitPorts {
  intentOf(id: string): VisibilityIntentFact;
  authorVisibleOf(id: string): boolean | undefined;
  policyOf(id: string): boolean;
  carrierOf(id: string): VisibilityCarrier;
  /** The one channel that owns the intent baseline this commit records into. */
  change: VisibilityBaseline;
}

/** One commit's answer: the immutable outcome, or the carrier failure that
 *  forbids any announcement. */
type VisibilityCommitResult =
  | { readonly ok: true; readonly commit: VisibilityCommit }
  | { readonly ok: false; readonly error: unknown };

/** The resolved projection of one layer: the user-visible intent, whether
 *  anything authorizes a carrier write, and the effective shown face. */
type ResolvedVisibility = {
  readonly isIntentVisible: boolean;
  readonly isAuthorised: boolean;
  readonly isEffectiveShown: boolean;
};

/** Resolve intent (user choice, else author default), authorization and
 *  effective shown. Pure: the ports have already supplied the facts.
 *
 *  A layer whose author default has not been observed yet and that the user
 *  never touched is not authorized: writing its effective value would turn a
 *  guess into an add. */
const resolveShown = (
  intentFact: VisibilityIntentFact,
  authorVisible: boolean | undefined,
  policy: boolean,
): ResolvedVisibility => {
  const hasUserIntent = intentFact.isOwned || typeof intentFact.value === "boolean";
  const isIntentVisible = hasUserIntent
    ? (intentFact.value ?? true)
    : (authorVisible ?? true);
  return {
    isIntentVisible,
    isAuthorised: hasUserIntent || authorVisible !== undefined,
    isEffectiveShown: isIntentVisible && policy,
  };
};

/** Commit one layer's visibility projection: resolve, authorize, diff against
 *  the carrier, write, record the intent baseline. Never emits. */
const commitVisibility = (
  entry: LayerRecord,
  ports: VisibilityCommitPorts,
): VisibilityCommitResult => {
  const resolved = resolveShown(
    ports.intentOf(entry.id),
    ports.authorVisibleOf(entry.id),
    ports.policyOf(entry.id),
  );
  const carrier = ports.carrierOf(entry.id);
  let hasWrittenVisible = false;
  try {
    const current = carrier.read();
    if (
      resolved.isAuthorised &&
      current !== null &&
      current !== resolved.isEffectiveShown
    ) {
      hasWrittenVisible = carrier.write(resolved.isEffectiveShown);
    }
  } catch (error) {
    return { ok: false, error };
  }
  // Recorded even when nothing was announced: the baseline is "the intent the
  // last pass applied", and a later no-op pass must not re-announce it.
  const hasIntentMoved = ports.change.record(entry.id, resolved.isIntentVisible);
  return {
    ok: true,
    commit: Object.freeze({
      id: entry.id,
      kind: entry.kind,
      entry,
      hasWrittenVisible,
      hasIntentMoved,
      isIntentVisible: resolved.isIntentVisible,
    }),
  };
};

/** The write half of a visibility intent change: validate the id, write the
 *  value and its provenance, mirror the hidden fact, bump the aggregate
 *  version and (optionally) persist. The control supplies the store and DOM
 *  adapters; the order and the rule are here. */
interface VisibilityIntentPorts {
  has(id: string): boolean;
  setIntent(id: string, isVisible: boolean): void;
  setHiddenFact(id: string, isHidden: boolean): void;
  bumpVersion(): void;
  persist(): void;
}

/** Write one layer's visibility intent. Returns false for an unknown id (the
 *  caller reports the same failure with or without a panel). */
const writeVisibilityIntent = (
  id: string,
  isVisible: boolean,
  ports: VisibilityIntentPorts,
): boolean => {
  if (!ports.has(id)) return false;
  ports.setIntent(id, isVisible);
  // Visibility is a hidden FACT on the leaf mask, never a leaf class: the map
  // member / canvas container already projects it, and a filter-hidden class
  // would double-hide and corrupt the export channel.
  ports.setHiddenFact(id, !isVisible);
  ports.bumpVersion();
  ports.persist();
  return true;
};

export { commitVisibility, resolveShown, writeVisibilityIntent };
export type { VisibilityCarrier, VisibilityCommit, VisibilityIntentFact };
