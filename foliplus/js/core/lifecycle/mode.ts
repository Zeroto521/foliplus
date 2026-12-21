// core/lifecycle/mode — cross-component active-mode registry (per-map).
// Tracks the active mode of each participating component and emits
// EVENTS.MODE_CHANGE on the per-map EventBus whenever a mode changes.
// No DOM / CONFIG dependency.
//
// Sibling of core/overlay/overlayRegistry.ts, not a duplicate: the registry
// owns mutually-exclusive *overlays* (exclusiveGroup single-open, ESC-ranked);
// this module owns mutually-exclusive *tool modes* (one active mode per map,
// plus the suspendMapInteractions lock). Different layers — do not merge.
import {
  EVENTS,
  type EventBus,
  INTENT_VIA,
  ORIGIN_KIND,
  ensureEvents,
  publish,
} from "../event/index.js";
import {
  MAP_OWNING_COMPONENTS,
  assertComponentName,
  blockedComponentsFor,
  componentNameOf,
} from "./component.js";
import { suspendMapInteractions } from "#core/interaction/index.js";
import { HINT_DURATION } from "#core/overlay/index.js";

interface ModeChangePayload {
  component: string;
  mode: string | null;
}

// Derived once from the component capability declarations. Only map owners
// block other participants; consumers and display-only components never do.
// Adding a component to COMPONENTS without declaring its mode role is a guard
// failure, so this table cannot silently fall behind the registry.
const MODE_BLOCKS: ReadonlyMap<string, ReadonlySet<string>> = new Map(
  [...MAP_OWNING_COMPONENTS].map(owner => [
    owner,
    new Set(blockedComponentsFor(owner)),
  ]),
);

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
    return this.modes.get(componentNameOf(component)) ?? null;
  }

  setMode(
    component: string,
    mode: string | null,
    suspendSkip?: (leaf: L.Layer) => boolean,
  ): void {
    // One resolved identity is the registry key and the payload name: the
    // declared component name, never a blank one.
    const owner = componentNameOf(component);
    assertComponentName(owner);
    if (this.modes.get(owner) === mode) return;
    this.modes.set(owner, mode);
    if (mode !== null && suspendSkip) this.modeSkips.set(owner, suspendSkip);
    else this.modeSkips.delete(owner);
    // Apply the lock before announcing: a consumer that throws must not leave
    // the registry saying "Measure owns the map" while the layers still take
    // pointer events. The settled broadcast then finishes every listener.
    this.syncInteractionLock();
    publish(
      this.bus,
      EVENTS.MODE_CHANGE,
      {
        component: owner,
        mode,
      } satisfies ModeChangePayload,
      { kind: ORIGIN_KIND.INTENT, via: INTENT_VIA.PANEL },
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
    const target = componentNameOf(component);
    for (const [otherComp, otherMode] of this.modes) {
      if (otherMode === null) continue;
      const blocked = MODE_BLOCKS.get(otherComp);
      if (blocked?.has(target)) return otherComp;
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
 * Return the per-map ModeManager, creating it on first use. Idempotent.
 *
 * The unload listener is installed on the FIRST call only: an existing
 * instance is returned early, so repeated calls never stack listeners and a
 * caller cannot re-run the teardown wiring. Callers that only need to *read*
 * state use `peekMode` rather than creating an instance they will not use.
 * The manager is NOT mounted on `map.foliplus`; core owns the per-map
 * WeakMap and controls reach the action API through this direct import.
 */
const ensureModes = (map: L.Map): ModeManager => {
  const existing = instances.get(map);
  if (existing) return existing;
  const manager = new ModeManager(ensureEvents(map), map);
  instances.set(map, manager);
  // On map unload, clear modes and release the interaction lock so manager
  // state and the disabled-layers closure do not outlive the map (mirrors the
  // per-map cleanup pattern used by core/interaction).
  map.on("unload", () => manager.clear());
  return manager;
};

/** Read one component's active mode without creating a ModeManager (and its
 *  unload listener). Core owns the per-map instances; there is no public mount. */
const peekMode = (map: L.Map, component: string): string | null =>
  instances.get(map)?.getMode(component) ?? null;

/** Check whether a component is blocked by an active mode and show a hint.
 *  Caller provides the translated hint text (e.g. `T("blocked")`).
 *  Returns `true` when blocked (caller should return early). */
const guardBlocked = (
  map: L.Map,
  name: string,
  hintFallback: string,
  candidates?: { blockedBy: string; text: string }[],
): boolean => {
  const modes = instances.get(map);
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

export { ModeManager, ensureModes, guardBlocked, peekMode };
