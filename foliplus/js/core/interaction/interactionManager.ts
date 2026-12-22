// core/interaction/interactionManager — per-map user interaction manager (keyboard + mouse + touch).
// Provides a central document-level keydown listener that dispatches to
// registered shortcuts by priority, avoiding duplicate listeners across
// components and resolving key conflicts.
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
  /** If true, the listener is automatically removed after the first trigger. */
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
        const handler = (event: Event) => {
          if ((eventType === "keydown" || eventType === "keyup") && entry.key) {
            const ke = event as KeyboardEvent;
            if (entry.key !== ke.key) return;
            if (entry.ctrl && !ke.ctrlKey && !ke.metaKey) return;
            if (entry.meta && !ke.metaKey) return;
            if (entry.shift && !ke.shiftKey) return;
            if (entry.alt && !ke.altKey) return;
            // Same gate as the document-level path. A binding on the focused
            // control itself is the `element:` opt-in — an explicit claim (a
            // combobox input navigating its list with the arrows). A binding
            // on a container that now holds a *different* native consumer must
            // stand aside rather than swallow the key.
            const owner = keyOwner(event);
            if (owner !== entry.element && nativeConsumesKey(owner, ke.key)) return;
          }
          if (entry.preventDefault ?? true) {
            event.preventDefault();
            event.stopPropagation();
          }
          entry.handler(event);
        };
        // listener-exempt: element-bound shortcut; the exact closure is stored on the entry and removed on unregister/clear.
        entry.element.addEventListener(
          eventType,
          handler,
          entry.once ? { once: true } : undefined,
        );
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

  /** Best matching document-level Escape entries of this map. The page hub
   *  orders the candidates of every map and lets exactly one consume the event,
   *  so a keypress can never fan out across maps. */
  collectEscapeCandidates(event: KeyboardEvent): HubCandidate[] {
    // Input ownership is decided once before matching: a control that natively
    // consumes the key keeps it, and no map acts on it.
    if (nativeConsumesKey(keyOwner(event), event.key)) return [];
    const active = document.activeElement;
    const out: HubCandidate[] = [];
    for (const s of this.shortcuts) {
      // Element-bound shortcuts use their own listeners, not this channel.
      if (s.element) continue;
      if ((s.event ?? "keydown") !== "keydown") continue;
      if (s.key) {
        if (s.key !== event.key) continue;
        if (s.ctrl && !event.ctrlKey && !event.metaKey) continue;
        if (s.meta && !event.metaKey) continue;
        if (s.shift && !event.shiftKey) continue;
        if (s.alt && !event.altKey) continue;
      }
      if (s.container && !s.container.contains(active)) continue;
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
        mapAttributed: this.map.getContainer?.()?.contains(active) ?? false,
        sequence: s.sequence,
        order: s.order,
        consume: ev => {
          if (s.preventDefault ?? true) {
            ev.preventDefault();
            ev.stopPropagation();
          }
          s.handler(ev);
        },
      });
    }
    return out;
  }

  /** Document-level dispatch, forwarded by the page hub. */
  handleDocumentEvent(event: Event): void {
    const eventType = event.type;
    const ke = event as KeyboardEvent;
    // Input ownership, decided once before dispatch: a control that natively
    // consumes the key keeps it — foliplus neither acts nor cancels. The
    // table in inputOwnership is the single source, so a new native control
    // in a panel is let through here without touching any handler.
    if (
      (eventType === "keydown" || eventType === "keyup") &&
      nativeConsumesKey(keyOwner(event), ke.key)
    ) {
      return;
    }
    // For container-bound shortcuts, the deepest (innermost) container that
    // contains activeElement should win when priorities are tied — matches
    // how native DOM focus/keyboard events work.
    const active = document.activeElement;
    const sort = (a: InteractionEntry, b: InteractionEntry) => {
      const pDiff = (b.priority ?? 0) - (a.priority ?? 0);
      if (pDiff !== 0) return pDiff;
      // Container-bound shortcuts are more specific than pure document-
      // level ones, so they take precedence when priorities are tied.
      if (a.container && !b.container) return -1;
      if (!a.container && b.container) return 1;
      // Both containers present: innermost (closest to activeElement) wins.
      if (a.container && b.container && active instanceof HTMLElement) {
        const depth = (c: HTMLElement) => {
          let n = 0;
          let cur: HTMLElement | null = active;
          while (cur && cur !== c) {
            n++;
            cur = cur.parentElement;
          }
          return n;
        };
        return depth(a.container) - depth(b.container);
      }
      // Same priority + same container binding: later-registered wins
      return b.order - a.order;
    };
    // Separate element-bound shortcuts (they use direct element listeners,
    // not document-level dispatch) from document-level ones.
    const docShortcuts = this.shortcuts.filter(s => !s.element);
    const matches = docShortcuts
      .filter(s => {
        // Match event type
        const sType = s.event ?? "keydown";
        if (sType !== eventType) return false;
        // Key matching for key events (keydown / keyup)
        if ((sType === "keydown" || sType === "keyup") && s.key) {
          if (s.key !== ke.key) return false;
          if (s.ctrl && !ke.ctrlKey && !ke.metaKey) return false;
          if (s.meta && !ke.metaKey) return false;
          if (s.shift && !ke.shiftKey) return false;
          if (s.alt && !ke.altKey) return false;
        }
        // Container focus check
        if (s.container && !s.container.contains(document.activeElement)) return false;
        return true;
      })
      .sort(sort);

    if (matches.length === 0) return;

    const best = matches[0];
    if (best.preventDefault ?? true) {
      event.preventDefault();
      event.stopPropagation();
    }
    best.handler(event);
  }

  destroy(): void {
    this.clear();
    instances.delete(this.map);
  }
}

export { ensureInteraction };
