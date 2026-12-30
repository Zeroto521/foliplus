// core/layer/runtime/change — the one map/visibility change channel.
//
// LAYER_SHOWN_CHANGED (a carrier write landed), LAYER_MEMBERSHIP_CHANGED
// (registry/lifecycle) and LAYER_VISIBILITY_INTENT_CHANGED (the stored user
// choice) are three facts with one owner; the channel owns the contract every
// entry satisfies: the payload shape, the origin, the per-id superseding token
// and the settled fan-out. The intent half's per-owner baseline and
// cross-event revision live here too, so the SHOWN -> INTENT order is derived
// by the owner of the events instead of by a control that claims a revision
// and orders two emits by hand.
import type { VisibilityCommit } from "../command/visibility.js";
import type { LayerKind, LayerRecord } from "../model/type.js";
import {
  type DispatchFailure,
  EVENTS,
  type EventBus,
  ORIGIN_KIND,
  PROGRAMMATIC_VIA,
  SYSTEM_VIA,
  type SettledOperation,
} from "#core/event/index.js";

/** The origin every projection half carries: the executor's write is the
 *  control's own state change, not a user gesture on the bus. */
const PROJECTION_ORIGIN = {
  kind: ORIGIN_KIND.PROGRAMMATIC,
  via: PROGRAMMATIC_VIA.SELF,
} as const;

/** The origin the registry/lifecycle half carries: the map's layer set moved
 *  because a control registered, retired or re-attached a layer. */
const REGISTRY_ORIGIN = { kind: ORIGIN_KIND.SYSTEM, via: SYSTEM_VIA.TEARDOWN } as const;

/** One channel per owner object (a LayerUI), so the baseline follows the
 *  projection's own instance lifetime. */
const channels = new WeakMap<object, LayerChangeChannel>();

/** Registry identity check: a delta belongs to the entry that produced it. */
type EntryIsCurrent = (entry: LayerRecord) => boolean;

/** Owns one CHANGE/INTENT publication context for one owner (a LayerUI). */
class LayerChangeChannel {
  private readonly events: EventBus;
  /** Last resolved visible intent per layer id (the old applied-row intent). */
  private readonly baseline = new Map<string, boolean>();
  /** One counter per registry entry, shared with the entry's lifetime. */
  private readonly revisions = new WeakMap<LayerRecord, number>();

  constructor(events: EventBus) {
    this.events = events;
  }

  /** Record one pass's resolved intent. Returns whether it moved since the
   *  previous pass; a first pass never moves (there is no baseline yet). */
  record(id: string, visible: boolean): boolean {
    const previous = this.baseline.get(id);
    this.baseline.set(id, visible);
    return previous !== undefined && previous !== visible;
  }

  /** The delete path deletes the baseline together with the applied row. */
  delete(id: string): void {
    this.baseline.delete(id);
  }

  /** Announce a registry/lifecycle fact on the shared CHANGE entry. The
   *  caller keeps the authority (it knows a register happened); this owns the
   *  payload, the origin and the settled envelope.
   *
   *  Always routed through the caller's operation: this event has the same
   *  settled fan-out whichever lifecycle entry produced it, so a consumer
   *  cannot truncate the rest of a register/unregister/reorder by throwing. */
  announceMembership(id: string, kind: LayerKind, operation: SettledOperation): void {
    operation.emitSuperseding(
      EVENTS.LAYER_MEMBERSHIP_CHANGED,
      id,
      { id, kind },
      REGISTRY_ORIGIN,
    );
  }

  /** Announce one committed projection pass: CHANGE first (only when a real
   *  carrier write landed), then INTENT (only when the baseline moved and this
   *  round's revision is still current).
   *
   *  The revision is claimed before the CHANGE goes out. A subscriber that
   *  rewrites this layer inside the CHANGE delivery emits its own round while
   *  this one is between its two halves; the superseding token handles the
   *  same event, and the revision is the cross-event gate for the INTENT half
   *  (a newer INTENT already delivered the final state). */
  announce(
    commit: VisibilityCommit,
    isCurrent: EntryIsCurrent,
  ): DispatchFailure | undefined {
    if (!isCurrent(commit.entry)) return undefined;
    const revision = commit.hasIntentMoved ? this.claim(commit.entry) : null;
    let failure: DispatchFailure | undefined;
    if (commit.hasWrittenVisible) {
      failure = this.events.emitSupersedingSettled(
        EVENTS.LAYER_SHOWN_CHANGED,
        commit.id,
        { id: commit.id, kind: commit.kind },
        PROJECTION_ORIGIN,
      );
    }
    if (commit.hasIntentMoved) {
      // A subscriber can retire or replace the entry inside the CHANGE
      // delivery; the INTENT would then speak for an entry that no longer ran
      // the pass.
      if (!isCurrent(commit.entry)) return failure;
      const intentFailure = this.publishIntent(commit, revision);
      failure ??= intentFailure;
    }
    return failure;
  }

  /** Announce a whole round in sweep order. Every commit is attempted even
   *  after one failed, and the first failure is returned once: a consumer that
   *  throws cannot strand the layers behind it, whose state is already
   *  committed and would never announce again on a retry. */
  announceBatch(
    commits: readonly VisibilityCommit[],
    isCurrent: EntryIsCurrent,
  ): DispatchFailure | undefined {
    let failure: DispatchFailure | undefined;
    for (const commit of commits) {
      const observed = this.announce(commit, isCurrent);
      failure ??= observed;
    }
    return failure;
  }

  private claim(entry: LayerRecord): number {
    const next = (this.revisions.get(entry) ?? 0) + 1;
    this.revisions.set(entry, next);
    return next;
  }

  private publishIntent(
    commit: VisibilityCommit,
    revision: number | null,
  ): DispatchFailure | undefined {
    if (revision === null || this.revisions.get(commit.entry) !== revision) {
      return undefined;
    }
    return this.events.emitSupersedingSettled(
      EVENTS.LAYER_VISIBILITY_INTENT_CHANGED,
      commit.id,
      { id: commit.id, kind: commit.kind, intent: { visible: commit.isIntentVisible } },
      PROJECTION_ORIGIN,
    );
  }
}

const changeChannelOf = (owner: object, events: EventBus): LayerChangeChannel => {
  let channel = channels.get(owner);
  if (channel === undefined) {
    channel = new LayerChangeChannel(events);
    channels.set(owner, channel);
  }
  return channel;
};

export { changeChannelOf };
