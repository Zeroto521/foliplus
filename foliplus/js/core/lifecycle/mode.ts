// core/lifecycle/mode — cross-component active-mode registry (per-map).
// Tracks the active mode of each participating component and emits
// EVENTS.MODE_CHANGE on the per-map EventBus whenever a mode changes.
// No DOM / CONFIG dependency.
import {
  EVENTS,
  type EventBus,
  ORIGIN_KIND,
  USER_VIA,
  ensureEvents,
  publish,
} from "../event/index.js";
import { COMPONENTS, assertComponentName } from "./component.js";
import { suspendMapInteractions } from "#core/interaction/index.js";
import { ensureMapFoliplus } from "#core/mapApi.js";
import { HINT_DURATION } from "#core/overlay/index.js";

interface ModeChangePayload {
  component: string;
  mode: string | null;
}

// Conflict matrix: when a component is in a non-null mode, which components
// are blocked from performing their primary actions?
//
// The policy is symmetric and exhaustive across the four interactive
// components — any component that owns the map blocks the other three from
// their primary action (search / locate / export / focus):
//   * MeasureControl + ExportControl — mutual lock. Exporting with measurement
//     geometry active would render a dirty map; drawing while the export pass
//     runs would read in-flight layers.
//   * Both block LayerControl focus. Focus draws a highlight mask/rectangle
//     on top of the map; rendering or drawing through that visual state is
//     nonsensical, and a focus overlay captured inside an export would
//     pollute the output.
//   * All three block each other's map-facing actions for the same reason:
//     only one component should "own" the visual map at a time.
const BLOCKED_BY: Record<string, string[]> = {
  [COMPONENTS.MeasureControl]: [
    COMPONENTS.SearchControl,
    COMPONENTS.LocateControl,
    COMPONENTS.ExportControl,
    COMPONENTS.LayerControl,
  ],
  [COMPONENTS.ExportControl]: [
    COMPONENTS.SearchControl,
    COMPONENTS.LocateControl,
    COMPONENTS.MeasureControl,
    COMPONENTS.LayerControl,
  ],
  [COMPONENTS.LayerControl]: [
    COMPONENTS.SearchControl,
    COMPONENTS.LocateControl,
    COMPONENTS.MeasureControl,
    COMPONENTS.ExportControl,
  ],
};

class ModeManager {
  private modes = new Map<string, string | null>();
  /** Per-component suspend-skip predicates (layers left interactive). */
  private modeSkips = new Map<string, (leaf: L.Layer) => boolean>();
  /** Restore closure for map layers disabled while a mode is active. */
  private interactionLock: (() => void) | null = null;
  /** Signature of the skip set that produced the current lock (see syncInteractionLock). */
  private interactionSkipSignature = "";

  constructor(
    private readonly bus: EventBus,
    private readonly map: L.Map,
  ) {}

  getMode(component: string): string | null {
    return this.modes.get(component) ?? null;
  }

  setMode(
    component: string,
    mode: string | null,
    suspendSkip?: (leaf: L.Layer) => boolean,
  ): void {
    assertComponentName(component);
    if (this.modes.get(component) === mode) return;
    this.modes.set(component, mode);
    if (mode !== null && suspendSkip) this.modeSkips.set(component, suspendSkip);
    else this.modeSkips.delete(component);
    // Apply the lock before announcing: a consumer that throws must not leave
    // the registry saying "Measure owns the map" while the layers still take
    // pointer events. The settled broadcast then finishes every listener.
    this.syncInteractionLock();
    publish(
      this.bus,
      EVENTS.MODE_CHANGE,
      {
        component,
        mode,
      } satisfies ModeChangePayload,
      { kind: ORIGIN_KIND.USER, via: USER_VIA.PANEL },
    );
  }

  /**
   * Suppress map-layer interaction while any component owns the map, and
   * restore it once the last mode clears. The policy is "any non-null mode
   * needs exclusive map interaction" — today measure modes, export crop/export
   * modes, and LayerControl focus all register a mode and require it.
   *
   * A component may opt to keep some of its own layers interactive while its
   * mode is active (MeasureControl's edit mode keeps measurement layers live)
   * by passing a `suspendSkip` predicate to setMode. A leaf then stays
   * interactive only when EVERY active component opts to skip it, so a mode
   * that suspends everything (drawing / export) always wins over edit mode.
   */
  private syncInteractionLock() {
    const active = [...this.modes.entries()].filter(([, m]) => m !== null);
    if (active.length === 0) {
      if (this.interactionLock) {
        this.interactionLock();
        this.interactionLock = null;
      }
      this.interactionSkipSignature = "";
      return;
    }
    // A component without a skip predicate suspends everything, which makes
    // the intersection skip irrelevant. Encode that regime (and otherwise the
    // sorted set of skip-carrying components) so we only re-walk when the
    // effective suspension policy actually changes — a switch between two
    // all-suspending modes reuses the existing lock.
    const hasSuspender = active.some(([component]) => !this.modeSkips.has(component));
    const signature = hasSuspender
      ? "suspend-all"
      : active
          .map(([component]) => component)
          .sort()
          .join(",");
    if (this.interactionLock && this.interactionSkipSignature === signature) return;
    if (this.interactionLock) this.interactionLock();
    const skip = (leaf: L.Layer) =>
      !hasSuspender &&
      active.every(([component]) => this.modeSkips.get(component)?.(leaf) ?? false);
    this.interactionLock = suspendMapInteractions(this.map, skip);
    this.interactionSkipSignature = signature;
  }

  /** Check whether a component is blocked by any active mode. */
  isBlocked(component: string): boolean {
    return this.getBlocking(component) !== null;
  }

  /** Get the component currently blocking the given component, or null.
   *  Used by guardBlocked to pick a specific hint text describing *why*
   *  the action is blocked (e.g. "Measurement in progress" vs generic). */
  getBlocking(component: string): string | null {
    for (const [otherComp, otherMode] of this.modes) {
      if (otherMode === null) continue;
      const blocked = BLOCKED_BY[otherComp];
      if (blocked?.includes(component)) return otherComp;
    }
    return null;
  }

  keys(): string[] {
    return [...this.modes.keys()];
  }

  /** Drop every active mode and re-derive the map interaction lock.
   *
   *  Not a `finalize` list: the two `Map.clear()` calls cannot throw, and
   *  `syncInteractionLock` is the one invariant that has to hold afterwards —
   *  there is no failing step to isolate. Use `finalize` only where a step can
   *  throw and the ones behind it must still run. */
  clear(): void {
    this.modes.clear();
    this.modeSkips.clear();
    this.syncInteractionLock();
  }
}

// Per-map instance storage (WeakMap so destroyed maps are GC'd).
const instances = new WeakMap<L.Map, ModeManager>();

/**
 * Ensure `map.foliplus.modes` has a per-map ModeManager. Idempotent.
 *
 * First-call side effect: registers `map.on('unload', ...)` (see line below).
 * WeakMap dedupes the manager instance but does NOT skip that registration,
 * so callers that only need to *read* state should go through
 * `map.foliplus?.modes` rather than `ensureModes`. Teardown paths that call
 * this without an active mode will install the unload listener for nothing.
 */
const ensureModes = (map: L.Map): ModeManager => {
  const existing = instances.get(map);
  if (existing) return existing;
  const manager = new ModeManager(ensureEvents(map), map);
  instances.set(map, manager);
  const api = ensureMapFoliplus(map);
  api.modes = manager;
  // On map unload, clear modes and release the interaction lock so manager
  // state and the disabled-layers closure do not outlive the map (mirrors the
  // per-map cleanup pattern used by core/interaction).
  map.on("unload", () => manager.clear());
  return manager;
};

/** Check whether a component is blocked by an active mode and show a hint.
 *  Caller provides the translated hint text (e.g. `T("blocked")`).
 *  Returns `true` when blocked (caller should return early). */
const guardBlocked = (
  map: L.Map,
  name: string,
  hintFallback: string,
  candidates?: { blockedBy: string; text: string }[],
): boolean => {
  const modes = map.foliplus?.modes;
  if (!modes?.isBlocked(name)) return false;
  // Find the blocking component and pick a specific hint text describing
  // *why* the action is blocked (e.g. "Measurement in progress — finish
  // before exporting" instead of the generic "Map is temporarily unavailable").
  let text = hintFallback;
  if (candidates?.length) {
    const blocker = modes.getBlocking(name);
    if (blocker) {
      const candidate = candidates.find(c => c.blockedBy === blocker);
      if (candidate) text = candidate.text;
    }
  }
  map.foliplus?.hint.set(name, "", text, { duration: HINT_DURATION.SHORT });
  return true;
};

export { ModeManager, ensureModes, guardBlocked };
