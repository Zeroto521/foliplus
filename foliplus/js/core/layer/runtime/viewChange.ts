// core/layer/runtime/viewChange — the single LAYER_VIEW_CHANGED emitter.
//
// The apply pipeline allocates the one view version and derives the bounded
// hints (effect.ts); this channel owns everything between that version and the
// bus: the same-version dedupe, the listener fast path, the payload shape, the
// default origin and the optional settled operation. Controls no longer build
// the payload or call the bus for this event; they hand the channel the bus and
// the projection-only apply it needs for announcements.
import {
  EVENTS,
  type EventBus,
  type EventOrigin,
  ORIGIN_KIND,
  PROGRAMMATIC_VIA,
  type SettledOperation,
  type ViewChangeHint,
  publish,
} from "#core/event/index.js";

type ViewChangeChannelOptions = {
  /** The per-map bus this channel is the only writer of for the view event. */
  events: EventBus;
  /** Run one projection-only apply: the order document is unchanged, but the
   *  apply allocates the one version and rebuilds the public view. */
  applyProjection(): void;
};

/** Owns the view-change publication context. One instance per controller. */
class ViewChangeChannel {
  private readonly options: ViewChangeChannelOptions;
  /** The version most recently published (or consumed by a no-listener pass).
   *  A version is never announced twice. */
  private lastPublishedVersion = -1;
  /** Hints/origin/operation supplied by an announcement: a projection with no
   *  doc write behind it still goes through the one apply funnel, so its
   *  context has to ride the channel rather than a second emit path. */
  private pendingHints: readonly ViewChangeHint[] | null = null;
  private pendingOperation: SettledOperation | null = null;
  private pendingOrigin: EventOrigin | null = null;

  constructor(options: ViewChangeChannelOptions) {
    this.options = options;
  }

  /** Whether anyone watches the view channel. The apply pipeline uses this to
   *  skip hint work for a channel nobody subscribes to. */
  hasListeners(): boolean {
    return this.options.events.hasListeners(EVENTS.LAYER_VIEW_CHANGED);
  }

  /** Announce one resolved view version. Deduped by version; a no-listener
   *  pass still consumes the version (the old single seam's behaviour), so a
   *  late subscriber never receives a stale version twice. */
  publish(version: number, hints: readonly ViewChangeHint[]): void {
    if (this.lastPublishedVersion === version) return;
    this.lastPublishedVersion = version;
    if (!this.hasListeners()) return;
    const payload = { version, changes: this.pendingHints ?? hints };
    const origin = this.pendingOrigin ?? {
      kind: ORIGIN_KIND.PROGRAMMATIC,
      via: PROGRAMMATIC_VIA.SELF,
    };
    const operation = this.pendingOperation;
    if (operation) operation.emit(EVENTS.LAYER_VIEW_CHANGED, payload, origin);
    else publish(this.options.events, EVENTS.LAYER_VIEW_CHANGED, payload, origin);
  }

  /** Announce a projection with no doc write behind it (row insert/refresh,
   *  capability recovery, delete/basemap hints): the context is installed for
   *  the duration of one forced projection apply and restored afterwards, so a
   *  nested announcement cannot leak its hints into the outer one. */
  announce(
    hints: readonly ViewChangeHint[],
    operation: SettledOperation,
    origin: EventOrigin,
  ): void {
    const priorHints = this.pendingHints;
    const priorOperation = this.pendingOperation;
    const priorOrigin = this.pendingOrigin;
    this.pendingHints = hints;
    this.pendingOperation = operation;
    this.pendingOrigin = origin;
    try {
      this.options.applyProjection();
    } finally {
      this.pendingHints = priorHints;
      this.pendingOperation = priorOperation;
      this.pendingOrigin = priorOrigin;
    }
  }
}

export { ViewChangeChannel };
