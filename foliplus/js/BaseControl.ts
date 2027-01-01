// BaseControl — lifecycle hooks and auto-cleanup of listeners for every control
// Provides lifecycle hooks and auto-cleanup of listeners.
//
// Lifecycle contract:
//   1. Construction — `init()` runs exactly once.
//   2. onAdd()      — builds DOM via buildDom()/build() and installs a fresh
//                     AbortController for this mounting.
//   3. onRemove()   — destroys lifecycle resources in order:
//                        destroy() → onMap listener cleanup → effect cleanup
//                        → abort the current signal
//                     Then clears the abort-controller field. A re-add
//                     installs a fresh controller on the next onAdd.
//   4. The same instance may be removed and re-added repeatedly; each
//      mounting cycle gets brand-new DOM and brand-new lifecycle resources.
//      A stale, already-aborted signal would leave every `{signal}`
//      listener permanently dead without any error — the hardest class
//      of leak to track down — so a fresh controller per mounting is
//      mandatory.
//
// Helper surface (exactly three, all tracked, auto-cleaned on remove):
//   - this.on(target, event, fn, options?) — DOM listener via
//     `addEventListener(..., {signal: this.signal})`; the browser handles
//     teardown, so the component has nothing to remember. Returns an
//     early-unbind function. The `signal` option was introduced in Chrome 98
//     / Firefox 88 / Safari 15.4 (BCD, not verifiable offline). The actual
//     browserslist floor measured in this repo is Chrome 109 / Firefox 140 /
//     iOS-Safari 18.5, so the feature is available everywhere we target; a
//     tighter target would have to reimplement teardown itself.
//   - this.onMap(event, fn) — Leaflet event listener (map / layer / control);
//     Leaflet has no `signal` API, so this keeps its own bookkeeping.
//   - this.effect(setup) — anything else a component sets up and has to
//     tear down: debounce factories, MutationObserver, ResizeObserver,
//     setTimeout/Interval handle wrappers, raf loops. The setup closure
//     may return a cleanup function or a value carrying its own
//     `.cancel()` / `.disconnect()`; either is registered and runs on
//     remove.
//
// Notes:
//   - `map` is NOT a free variable here (common modules are imported, not
//     wrapped by the Jinja IIFE). Use `this._map`, which Leaflet sets
//     after the control is added to a map.
//   - document/window-level listeners, and any listener with capture /
//     passive / once options, MUST come through `this.on`. Bare
//     `addEventListener` has no removal owner, and the removal is exactly
//     what this class exists for.
//   - `this.signal` throws when the control is detached; a detached read
//     is a programming error, and a silent fallback would hide it.
import {
  CORE_OWNER_AUTHORITY,
  OwnerAlreadyMountedError,
  type OwnerMultiplicity,
  type OwnerRegistration,
  registerOwner,
} from "#core/controlIdentity.js";
import {
  type ComponentEventClaim,
  type ControlEventProducer,
  EVENTS,
  ensureEvents,
  publish,
} from "#core/event/index.js";
import { ensureTileSnap } from "#core/leaflet/index.js";
import { componentNameOf } from "#core/lifecycle/component.js";
import { dom } from "#platform/dom.js";
import { finalize } from "#platform/finalize.js";
import { createLogger } from "#platform/log.js";

const log = createLogger("BaseControl");

/** The neutral handle plus the event capability this layer knows how to use. */
type OwnerWithEvents = OwnerRegistration & {
  readonly events?: ControlEventProducer;
};

class BaseControl extends L.Control {
  /** The owner namespace this control type declares in `defineControl`; absent
   *  for anonymous controls, which can only subscribe. */
  static ownerNamespace?: string;
  /** Explicit component name for the CONTROL_ATTACHED payload. `defineControl`
   *  already names its class after `CONFIG.name`, so only a control built
   *  without the factory needs to declare it; otherwise the class name is the
   *  last fallback before "anonymous". */
  static componentName?: string;
  /** Internal authority for the reserved root; only core-owned entries carry
   *  the real symbol. It must be an own static of the concrete class: an
   *  inherited value never authorizes the reserved root. */
  static ownerAuthority?: symbol;
  /** Component-owned events this control claims when the event capability is
   *  available. */
  static ownerEvents?: readonly ComponentEventClaim[];
  /** Mounted-instance policy for the declared owner namespace. `defineControl`
   *  sets it (`single` unless the spec opts into `multi`); a raw subclass that
   *  omits it keeps the public `registerOwner` default (`multi`). */
  static ownerMultiplicity?: OwnerMultiplicity;

  /**
   * One AbortController per mounting. Installed on every `onAdd()` so
   * listeners registered inside `buildDom()` capture the signal for that
   * mounting; aborted on `onRemove()` and the field set to `null`. A
   * re-attached instance never carries a stale, already-aborted signal —
   * an aborted signal would leave every `{signal}` listener permanently
   * dead without any error (no error, no warning, just silently-dead
   * handlers), the hardest class of leak to track down. The field is
   * `null` between construction and the first `onAdd()`, which is why
   * the `signal` getter throws on a detached read.
   */
  private abortController: AbortController | null = null;

  /**
   * Idempotency flag for `onRemove()`. Distinct from `abortController === null`:
   * the latter also covers "never mounted", and a component that calls
   * `onRemove()` without a preceding `onAdd()` (the unit-test pattern)
   * must still have its registered listeners cleaned up. Only the
   * second call within the same mounting cycle short-circuits.
   */
  private isRemoved = false;

  /** This mounting was refused by the owner policy (a second `single`
   *  instance): no DOM or manager was built, so `onRemove` must not run the
   *  component's destroy hook against a half-initialized instance. */
  private isRefused = false;

  /** Active owner handle for this mounting; null when not registered. */
  private owner: OwnerWithEvents | null = null;

  /** The typed capability for component-owned events; null when this control
   *  declares no namespace. Subclasses produce through it, never through the
   *  bus. */
  protected eventProducer: ControlEventProducer | null = null;

  mapListeners: Array<[string, L.LeafletEventHandlerFn]> = [];
  cleanups: Array<() => void> = [];

  _map!: L.Map;
  init?(): void;
  buildDom?(): HTMLElement;
  build?(): HTMLElement;

  constructor(options?: L.ControlOptions) {
    super(options);
    this.init?.();
  }

  onAdd(): HTMLElement {
    // Every mounting cycle installs a brand-new controller BEFORE building
    // the DOM, so listeners registered inside buildDom() capture the
    // signal for this mounting. An aborted signal (from a previous mount)
    // would silently disable every `{signal}` listener registered against
    // it — no error, no warning, just dead handlers — so a stale
    // controller is exactly the failure mode to prevent.
    this.abortController = new AbortController();
    this.isRemoved = false;
    this.isRefused = false;
    // Claim the namespace before the DOM/build runs: a manager constructed
    // from buildDom may need its producer during construction. A refused
    // single-instance mount returns inert; any other claim failure releases
    // the handle in the catch below.
    let events: ReturnType<typeof ensureEvents> | null = null;
    try {
      events = ensureEvents(this._map);
    } catch {
      // A lightweight stub map has no bus; a namespace-owning control then
      // has no producer, which its manager must tolerate in that environment.
    }
    if (this._map) {
      try {
        this.bindOwner(events);
      } catch (error) {
        // The owner policy refused this mounting (a second instance of a
        // `single` owner). Nothing was built yet: no DOM, no manager, no
        // persistence record. Return an inert hidden container instead of a
        // half-mount and tell the user why nothing appeared.
        if (error instanceof OwnerAlreadyMountedError) {
          this.isRefused = true;
          this.onOwnerRefused();
          const inert = dom.el("div");
          inert.hidden = true;
          return inert;
        }
        // Any other failure (e.g. a component event claim conflict) happens
        // after the owner handle exists: release it before propagating so the
        // namespace is not left registered to a dead control.
        this.disposeEventProducer();
        throw error;
      }
    }
    try {
      const container = this.buildDom?.() ?? this.build?.() ?? dom.el("div");
      L.DomEvent.disableClickPropagation(container);
      L.DomEvent.disableScrollPropagation(container);
      // Tiles are laid out in CSS pixels but rasterized on the device grid; at
      // a fractional scale their shared edges anti-alias into a visible seam.
      // The snap is per-map and idempotent, so every mounting control may
      // ensure it. A detached mount (no map) has no tile layer to snap.
      if (this._map) ensureTileSnap(this._map);
      // Ready signal: other controls (LayerControl's init pass) can run on
      // attach completion instead of a fixed delay.
      // Only the bus acquisition is best-effort: a map without a bus is a
      // lightweight stub, where init falls back to its synchronous pass. A
      // CONTROL_ATTACHED consumer failure is not swallowed — it is a settled
      // broadcast, so every listener has run and the first failure propagates
      // to the control that just attached.
      if (events) {
        // origin-exempt: attachment is a lifecycle broadcast with no self-echo
        // consumer — every control is new, no subscriber initiated it.
        publish(events, EVENTS.CONTROL_ATTACHED, {
          component: componentNameOf(this),
        });
      }
      return container;
    } catch (error) {
      this.disposeEventProducer();
      throw error;
    }
  }

  onRemove(): void {
    // Idempotent: a second call (e.g. Leaflet removing the control again
    // after an internal state change) must not re-run destroy() or
    // re-iterate the already-cleared arrays. `removed` is set before
    // destroy() so a re-entrant call from destroy() itself is also
    // guarded; the second call hits the early return and never reaches
    // the cleanup — which is correct, because the first call's finally
    // block has already torn everything down.
    // The flag is `removed`, not `ac === null` — the latter also
    // matches "never mounted", and a component that calls `onRemove()`
    // without a preceding `onAdd()` (the unit-test pattern) must still
    // have its registered listeners cleaned up.
    if (this.isRemoved) return;
    this.isRemoved = true;
    try {
      // A refused mounting never built DOM or a manager, so its destroy hook
      // would run against uninitialized state; skip it and release only the
      // lifecycle resources this onAdd did install (the abort controller).
      if (!this.isRefused) this.destroy();
    } finally {
      // Auto-unbind tracked listeners — always runs, cannot be skipped by
      // subclasses or by a throwing destroy(). Order matters: map listeners
      // are unbound against a live map, effect cleanups may still consult
      // the signal (they see it live here), and only then does the signal
      // abort. DOM listeners attached via `{signal}` are dropped by the
      // browser on abort — no callback fires — so there is no window of
      // double-cleanup to worry about.
      //
      // One step per listener/cleanup, not one step per collection: a throwing
      // `off()` or cleanup used to skip every entry behind it, and — because
      // `ac.abort()` sat after the loop — could leave every `{signal}` DOM
      // listener in the page with no owner. That is a permanent leak the
      // control can never take back.
      finalize(
        [
          ...this.mapListeners.map(
            ([event, fn]) =>
              [`map-listener:${event}`, () => this._map.off(event, fn)] as const,
          ),
          ...this.cleanups.map((fn, i) => [`cleanup:${i}`, fn] as const),
          ["abort-signal", () => this.abortController?.abort()],
        ],
        failure => log.warn(`onRemove step "${failure.name}" threw`, failure.error),
      );
      // Plain reset: the arrays are the controller's own tracking state, so it
      // must not depend on a step having succeeded.
      this.mapListeners = [];
      this.cleanups = [];
      this.abortController = null;
      this.disposeEventProducer();
    }
  }

  private disposeEventProducer(): void {
    this.owner?.dispose();
    this.owner = null;
    this.eventProducer = null;
  }

  /** Claim this control's declared namespace for this mounting. The neutral
   *  owner API allocates the id; the event capability is attached when the
   *  map's event runtime is present. */
  private bindOwner(events: ReturnType<typeof ensureEvents> | null): void {
    if (this.owner) return;
    const Ctor = this.constructor as typeof BaseControl;
    const namespace = Ctor.ownerNamespace;
    if (!namespace) return;
    // Static fields are inherited, so an in-process subclass of a core-owned
    // control can observe the authority. It is a same-realm capability, not a
    // security boundary: the symbol is never mounted on the public map API.
    const reservedAuthority = Ctor.ownerAuthority === CORE_OWNER_AUTHORITY;
    this.owner = registerOwner(
      this._map,
      {
        namespace,
        displayName: Ctor.name,
        provider: Ctor.name,
        ctor: Ctor.name,
        ...(Ctor.ownerMultiplicity ? { multiplicity: Ctor.ownerMultiplicity } : {}),
        ...(reservedAuthority ? { [CORE_OWNER_AUTHORITY]: true as const } : {}),
      },
      events ? { events: true } : {},
    ) as OwnerWithEvents;
    this.eventProducer = this.owner.events ?? null;
    for (const claim of Ctor.ownerEvents ?? []) {
      this.eventProducer?.own(claim.name, claim.policy);
    }
  }

  /** Override to release resources on removal. Called before auto-unbind. */
  // eslint-disable-next-line @typescript-eslint/no-empty-function -- base hook; the default releases nothing
  destroy(): void {}

  /** Override to explain a refused mount. Runs only when the owner policy
   *  rejected this mounting; nothing was built, so implementations must stay
   *  side-effect-free apart from user feedback (a hint). */
  // eslint-disable-next-line @typescript-eslint/no-empty-function -- base hook; the default explains nothing
  protected onOwnerRefused(): void {}

  /**
   * The abort signal for the current mounting. Components register DOM
   * listeners against it (via `this.on`) and can hand it to fetch /
   * timers / observers so they all share one lifecycle concept.
   *
   * A new controller is installed on every `onAdd()`; the previous one
   * is aborted on `onRemove()`. Reading this while detached throws — a
   * detached read is a lifecycle bug, and a silent fallback would hide
   * it.
   */
  get signal(): AbortSignal {
    if (!this.abortController) {
      throw new Error(
        log.msg(
          `${this.constructor.name}: read of \`signal\` on a detached control — register listeners inside onAdd/buildDom, not at construction.`,
        ),
      );
    }
    return this.abortController.signal;
  }

  /**
   * Register a DOM event listener for the current mounting. Any
   * `EventTarget` (window, document, element); any `capture` / `passive`
   * / `once` options. Teardown is the browser's job via the shared
   * signal — no pairing bookkeeping on the component side.
   *
   * Returns an unbind function for early removal while the control is
   * still attached. Calling it twice is a no-op.
   */
  on(
    target: EventTarget,
    type: string,
    fn: EventListenerOrEventListenerObject,
    options?: AddEventListenerOptions,
  ): () => void {
    const signal = this.signal;
    const capture = options?.capture ?? false;
    target.addEventListener(type, fn, { ...options, signal });
    let isUnbound = false;
    return () => {
      if (isUnbound) return;
      isUnbound = true;
      target.removeEventListener(type, fn, capture);
    };
  }

  /**
   * Register a Leaflet event listener (map / layer / control). Leaflet
   * has no `signal` API, so these live in a bookkeeping array the base
   * class unbinds on remove. Idempotent on the same `(event, fn)` pair.
   */
  onMap(event: string, fn: L.LeafletEventHandlerFn): void {
    if (this.mapListeners.some(it => it[0] === event && it[1] === fn)) return;
    this._map.on(event, fn);
    this.mapListeners.push([event, fn]);
  }

  /**
   * Run a one-shot setup function for the current mounting; register
   * anything it returns as a cleanup to run on remove.
   *
   * Setup may return void (nothing to clean up), a teardown closure, or
   * a value carrying its own `.cancel()` / `.disconnect()` — any of which
   * is wrapped into a cleanup and registered. A value with neither hook
   * is a no-op that logs a warning: registering it would be invoked at
   * remove time and throw.
   *
   * Covers every shape of "resource the component owns for this
   * mounting": debounce factories, MutationObserver / ResizeObserver,
   * timers, raf loops, helper factories that return their own unbind,
   * and multi-step setup that installs several sub-resources and has to
   * unwind them all.
   *
   * A timer goes in wrapped, not as the bare handle: `setInterval` returns
   * a number, which has no teardown hook, so returning it lands on the
   * warning above. The closure hands back the disposer instead.
   */
  effect(
    setup: () => void | (() => void) | { cancel?: () => void; disconnect?: () => void },
  ): void {
    const result = setup();
    if (result == null) return;
    if (typeof result !== "function") {
      const cancel =
        (result as { cancel?: () => void }).cancel ??
        (result as { disconnect?: () => void }).disconnect;
      if (typeof cancel === "function") {
        this.cleanups.push(cancel.bind(result));
        return;
      }
      log.warn(
        `${this.constructor.name}.effect(): setup returned a value with no .cancel() or .disconnect() — nothing registered`,
      );
      return;
    }
    this.cleanups.push(result);
  }
}

export { BaseControl };
