// core/layer/runtime/intentChange — the single LAYER_INTENT_CHANGE emitter.
//
// The projection computes what the user's visible intent now is; this channel
// owns everything between that fact and the bus: the per-owner baseline, the
// cross-event revision that drops a superseded round, the payload shape and the
// origin. It never reads the intent store or storage: the caller hands in the
// resolved value, exactly the fact the old control emitter read at emit time.
//
// Baseline is per owner (one LayerUI), keyed by layer id and dropped on the
// delete path, matching the projection's applied-row lifetime. Revision is
// keyed by registry entry identity: a replacement under the same id starts at
// its own revision instead of inheriting the retired entry's.
import type { LayerKind, LayerRecord } from "../model/layer.js";
import {
  type DispatchFailure,
  EVENTS,
  type EventBus,
  ORIGIN_KIND,
  PROGRAMMATIC_VIA,
} from "#core/event/index.js";

/** The origin every INTENT emit carries: the projection is the control's own
 *  write, not a user gesture on the bus. */
const INTENT_ORIGIN = {
  kind: ORIGIN_KIND.PROGRAMMATIC,
  via: PROGRAMMATIC_VIA.SELF,
} as const;

/** Owns the INTENT publication context for one owner (a LayerUI). */
class IntentChangeChannel {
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

  /** The delete path drops the baseline together with the applied row. */
  drop(id: string): void {
    this.baseline.delete(id);
  }

  /** Claim the revision for a moved pass, before the CHANGE half goes out. */
  claim(entry: LayerRecord): number {
    const next = (this.revisions.get(entry) ?? 0) + 1;
    this.revisions.set(entry, next);
    return next;
  }

  /** Emit the INTENT half when the claimed revision is still current. A
   *  reentrant round inside the CHANGE delivery has already claimed a newer
   *  revision, so this round's INTENT would duplicate its final state. */
  publish(
    entry: LayerRecord,
    id: string,
    kind: LayerKind,
    visible: boolean,
    revision: number | null,
  ): DispatchFailure | undefined {
    if (revision === null || this.revisions.get(entry) !== revision) return undefined;
    return this.events.emitSupersedingSettled(
      EVENTS.LAYER_INTENT_CHANGE,
      id,
      { id, kind, intent: { visible } },
      INTENT_ORIGIN,
    );
  }
}

/** One channel per owner object (a LayerUI), so the baseline follows the
 *  projection's own instance lifetime. */
const channels = new WeakMap<object, IntentChangeChannel>();

const intentChangeChannelOf = (
  owner: object,
  events: EventBus,
): IntentChangeChannel => {
  let channel = channels.get(owner);
  if (channel === undefined) {
    channel = new IntentChangeChannel(events);
    channels.set(owner, channel);
  }
  return channel;
};

export { intentChangeChannelOf };
