// core/interaction/interactionManager — per-map user interaction manager (keyboard + mouse + touch).
// Registers shortcuts on their owning element or on the page hub's single
// document listener, and answers the hub's per-event candidate query. The hub
// decides which one map consumes a document event; this manager decides which
// of its own entries matches, so both delivery paths share one matcher and one
// one-shot rule.
import {
  type HubCandidate,
  acquirePageHub,
  addDocumentType,
  nextActivationSequence,
  releasePageHub,
  removeDocumentType,
  trackElement,
} from "./pageHub.js";
import { keyOwner, nativeConsumesKey } from "#platform/inputOwnership.js";

/**
 * A shortcut definition as accepted by `register()` (the caller-facing part).
 * Entries held in `InteractionManager.shortcuts` additionally carry the
 * bookkeeping fields that the manager itself writes (`elementHandler`,
 * `elementType`, `order`) — see {@link InteractionEntry}.
 */
interface InteractionDef {
  /** Event type: "keydown" (default), "mousedown", "mousemove", "mouseup", etc. */
  event?: string;
  /** Key to match (event.key) for keydown/keyup. If omitted, matches any key. */
  key?: string;
  /** Require Ctrl (or Cmd on macOS) */
  ctrl?: boolean;
  /** Require Shift */
  shift?: boolean;
  /** Require Alt */
  alt?: boolean;
  /** Require Meta (Cmd on macOS) */
  meta?: boolean;
  /** Handler called when the shortcut matches */
  handler: (event: Event) => void;
  /** Higher priority wins when multiple shortcuts match the same key.
   *  Default 0. Negative values are allowed for fallback handlers. */
  priority?: number;
  /** If set, the shortcut only fires when the container (or a child) has
   *  focus **and that focus is not held by a control that natively consumes
   *  the key** — the ownership half is decided once by the manager before
   *  dispatch, not re-checked by the handler. */
  container?: HTMLElement | null;
  /** If set, binds keydown directly to this element instead of the document.
   *  Only fires when this element has focus (native behavior). */
  element?: HTMLElement;
  /** If true, the entry is removed after its first *matching* trigger. A
   *  non-matching event never consumes it (the DOM's native `once` option
   *  would, which is why the manager wraps it explicitly instead). */
  once?: boolean;
  /** Whether a matched event is swallowed via preventDefault + stopPropagation
   *  (default true, the shortcut semantics). Set false for observers that must
   *  not disturb the event — e.g. a pointer handler that only watches for
   *  presses outside a panel while the press keeps its native behavior
   *  (focus move, drag start, text selection). */
  preventDefault?: boolean;
  /** Component name for debugging */
  component?: string;
}

/**
 * A stored shortcut: the caller-facing definition plus the bookkeeping the
 * manager writes when it binds and orders the entry. Kept separate from
 * {@link InteractionDef} so `register()`'s public signature does not expose
 * manager internals — the fields are assigned internally only.
 */
interface InteractionEntry extends InteractionDef {
  /** The `register()` call that created this entry. One component may mount
   *  several instances, so entries are torn down per registration, never per
   *  component name. */
  registration: number;
  /** The listener attached to `element` (needs the exact closure to remove it). */
  elementHandler?: (event: Event) => void;
  /** Event type the element listener was registered under. */
  elementType?: string;
  /** Registration sequence inside this map; the final stable tie-break. */
  order: number;
  /** Page-wide activation sequence; the LIFO tie-break across maps. */
  sequence: number;
}

// Per-map instance storage
const instances = new WeakMap<L.Map, InteractionManager>();

/** Return the per-map InteractionManager, creating it on first use. Idempotent.
 *  It is core-owned through this WeakMap and is NOT mounted on map.foliplus. */
const ensureInteraction = (map: L.Map): InteractionManager => {
  const existing = instances.get(map);
  if (existing) return existing;
  const km = new InteractionManager(map);
  instances.set(map, km);
  return km;
};

/**
 * Per-map interaction manager.
 *
 * Attaches a single `document`-level keydown listener and dispatches to
 * registered shortcuts by priority. Components register/unregister their
 * shortcuts on mount/unmount.
 */
class InteractionManager {
  private map: L.Map;
  private shortcuts: InteractionEntry[] = [];
  private order = 0;
  private nextRegistration = 0;
  private hubJoined = false;

  constructor(map: L.Map) {
    this.map = map;
    // listener-exempt: Leaflet map unload is the per-map teardown hook; clear() releases the page hub.
    map.on("unload", () => this.clear());
  }

  /** Track an element for auto-cleanup when it's removed from the DOM. */
  private track(el: HTMLElement, registration: number): void {
    trackElement(this, el, registration);
  }

  /**
   * Register one or more shortcuts for a component.
   * @param component - Component name
   * @param defs - Shortcut definitions
   * @param container - Optional default container applied to all shortcuts that don't specify their own container
   * @returns A cleanup function that unregisters only this registration.
   *  Two registrations of one component (a `multi` owner) must stay
   *  independent; the first cleanup must not remove the second's shortcuts.
   */
  register(
    component: string,
    defs: InteractionDef[],
    container?: HTMLElement | null,
  ): () => void {
    // The document listener and the MutationObserver are page-level, not
    // per-map: the hub owns them and this manager is one of its hosts. Join
    // lazily so a manager that was cleared can register again.
    if (!this.hubJoined) {
      acquirePageHub(this);
      this.hubJoined = true;
    }
    const registration = ++this.nextRegistration;
    for (const d of defs) {
      const entry: InteractionEntry = {
        ...d,
        component,
        registration,
        order: this.order++,
        sequence: nextActivationSequence(),
      };
      if (container && !entry.container && !entry.element) {
        entry.container = container;
      }
      if (entry.element) {
        const eventType = entry.event ?? "keydown";
        const handler = (event: Event): void => {
          if (!this.matches(entry, event)) return;
          this.consume(entry, event);
        };
        // listener-exempt: element-bound shortcut; the exact closure is stored on the entry and removed on unregister/clear/once.
        entry.element.addEventListener(eventType, handler);
        entry.elementHandler = handler;
        entry.elementType = eventType;
        this.track(entry.element, registration);
      } else {
        addDocumentType(entry.event ?? "keydown");
      }
      if (entry.container && !entry.element) {
        this.track(entry.container, registration);
      }
      this.shortcuts.push(entry);
    }
    return () => this.unregisterRegistration(registration);
  }

  /** The one matcher for both delivery paths (a direct element listener and the
   *  document gateway): event type, key/modifier filter, input ownership and
   *  container focus. A `once` entry is retired only after this returns true,
   *  so a non-matching event can never burn the one shot. */
  private matches(entry: InteractionEntry, event: Event): boolean {
    const eventType = entry.event ?? "keydown";
    if (eventType !== event.type) return false;
    if (eventType === "keydown" || eventType === "keyup") {
      const ke = event as KeyboardEvent;
      if (entry.key) {
        if (entry.key !== ke.key) return false;
        if (entry.ctrl && !ke.ctrlKey && !ke.metaKey) return false;
        if (entry.meta && !ke.metaKey) return false;
        if (entry.shift && !ke.shiftKey) return false;
        if (entry.alt && !ke.altKey) return false;
      }
      // Input ownership is decided once per entry: a control that natively
      // consumes the key keeps it. A binding on the focused control itself is
      // the `element:` opt-in — an explicit claim (a combobox input navigating
      // its list with the arrows). A binding on a container that now holds a
      // *different* native consumer must stand aside rather than swallow it.
      const owner = keyOwner(event);
      if (owner !== entry.element && nativeConsumesKey(owner, ke.key)) return false;
    }
    if (
      !entry.element &&
      entry.container &&
      !entry.container.contains(document.activeElement)
    ) {
      return false;
    }
    return true;
  }

  /** Run one matched entry: cancel per the entry's contract, call the handler,
   *  then retire it if it asked for one shot. Both delivery paths go through
   *  here, so `once` has a single definition instead of the DOM's first-call
   *  rule. */
  private consume(entry: InteractionEntry, event: Event): void {
    if (entry.preventDefault ?? true) {
      event.preventDefault();
      event.stopPropagation();
    }
    entry.handler(event);
    if (entry.once) this.retire(entry);
  }

  /** One-shot retirement: drop exactly this entry and its native side. Called
   *  after a successful match, never from the event itself, so a non-matching
   *  key cannot consume the one shot. */
  private retire(entry: InteractionEntry): void {
    const index = this.shortcuts.indexOf(entry);
    if (index === -1) return;
    this.shortcuts.splice(index, 1);
    this.detach([entry]);
  }

  /** Drop one registration's shortcuts and native listeners.
   *
   *  `unregister(component)` below stays as the deliberate "every instance of
   *  this component" teardown; the per-registration cleanup is what a control's
   *  own teardown must call.
   */
  unregisterRegistration(registration: number): void {
    const removed = this.shortcuts.filter(s => s.registration === registration);
    this.detach(removed);
    this.shortcuts = this.shortcuts.filter(s => s.registration !== registration);
  }

  /** Unregister every shortcut of a component (all registrations).
   *
   *  A mount's own teardown uses the cleanup returned by `register()` instead;
   *  this is the explicit component-wide reset, named so a caller cannot reach
   *  for it by accident. */
  unregisterAllInstances(component: string): void {
    const removed = this.shortcuts.filter(s => s.component === component);
    this.detach(removed);
    this.shortcuts = this.shortcuts.filter(s => s.component !== component);
  }

  /** Release the native side of the given entries. */
  private detach(entries: InteractionEntry[]): void {
    for (const s of entries) {
      if (s.element && s.elementHandler) {
        // type-enforced: register() writes elementType and elementHandler together.
        /* v8 ignore next */
        const eventType = s.elementType ?? "keydown";
        // listener-exempt: paired removal of the element-bound shortcut stored on the entry.
        s.element.removeEventListener(eventType, s.elementHandler);
      } else {
        removeDocumentType(s.event ?? "keydown");
      }
    }
  }

  /** Clear all shortcuts. */
  clear(): void {
    this.detach(this.shortcuts);
    this.shortcuts = [];
    if (this.hubJoined) {
      this.hubJoined = false;
      releasePageHub(this);
    }
  }

  /** Best matching document-level entries of this map for one event. The page
   *  hub orders the candidates of every map and lets exactly one consume the
   *  event, so no document event (Escape or not) can fan out across maps. */
  collectCandidates(event: Event): HubCandidate[] {
    const active = document.activeElement;
    const mapAttributed = this.mapAttributed(event);
    const out: HubCandidate[] = [];
    for (const s of this.shortcuts) {
      // Element-bound shortcuts use their own listeners, not this channel.
      if (s.element) continue;
      if (!this.matches(s, event)) continue;
      let containerDepth: number | null = null;
      if (s.container && active instanceof HTMLElement) {
        let depth = 0;
        let cur: HTMLElement | null = active;
        while (cur && cur !== s.container) {
          depth++;
          cur = cur.parentElement;
        }
        containerDepth = depth;
      }
      out.push({
        priority: s.priority ?? 0,
        containerDepth,
        mapAttributed,
        sequence: s.sequence,
        order: s.order,
        observer: (s.preventDefault ?? true) === false,
        consume: ev => this.consume(s, ev),
      });
    }
    return out;
  }

  /** Whether one document event is attributed to this map: the event target for
   *  pointer/mouse events, the focused element for keys. The hub uses it only as
   *  an ordering field, so an unattributed event still reaches exactly one map
   *  (the LIFO winner) instead of every map. */
  private mapAttributed(event: Event): boolean {
    const container = this.map.getContainer?.();
    if (!container) return false;
    if (event.target instanceof Node && container.contains(event.target)) {
      return true;
    }
    const active = document.activeElement;
    return active instanceof Node && container.contains(active);
  }

  destroy(): void {
    this.clear();
    instances.delete(this.map);
  }
}

export { ensureInteraction };
