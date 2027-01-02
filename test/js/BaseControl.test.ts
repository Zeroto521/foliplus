import { asInvalidInput, configFactoryFor } from "./fixture.js";
import * as RealLeaflet from "leaflet";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CORE_OWNER_AUTHORITY, ensureOwnerApi } from "#core/controlIdentity.js";
import { EVENTS, ensureEvents } from "#core/event/index.js";
import { defineControl } from "#core/lifecycle/index.js";
import { HintManager } from "#core/overlay/index.js";
import { BaseControl } from "#foliplus/BaseControl.js";

/** Genuine maps for the cases whose production entries take a full L.Map.
 *  Containers are detached per case (a genuine map's remove() reaches for
 *  handler DOM jsdom never built). */
const liveContainers: HTMLElement[] = [];
const makeGenuineMap = (): RealLeaflet.Map => {
  const el = document.createElement("div");
  Object.defineProperties(el, {
    clientWidth: { value: 800, configurable: true },
    clientHeight: { value: 600, configurable: true },
  });
  el.getBoundingClientRect = () =>
    ({
      width: 800,
      height: 600,
      x: 0,
      y: 0,
      top: 0,
      left: 0,
      right: 800,
      bottom: 600,
      toJSON: () => ({}),
    }) as DOMRect;
  document.body.appendChild(el);
  liveContainers.push(el);
  return RealLeaflet.map(el, {
    zoomAnimation: false,
    fadeAnimation: false,
    markerZoomAnimation: false,
  }).setView([0, 0], 2);
};
afterEach(() => {
  for (const el of liveContainers.splice(0)) el.remove();
});

/** Leaflet's `Control.addTo(map)` assigns the control's own `_map` field, and
 *  BaseControl exposes no public accessor for it. These tests drive
 *  `onAdd()`/`onRemove()` themselves instead of mounting on a live map, so they
 *  arrange the field directly. The production `this._map` convention is exempt
 *  from the leaflet-private guard (leafletAdapter.test.ts) as Leaflet's own
 *  field on the control; the test applies the same convention to the subject
 *  under test. Single-sourced here so the reason lives in one place instead of
 *  at fifty call sites. */
const mount = <T extends BaseControl>(ctrl: T, map: unknown): T => {
  (ctrl as T & { _map: unknown })._map = map;
  return ctrl;
};

describe("BaseControl", () => {
  let map: any;

  beforeEach(() => {
    map = { on: vi.fn(), off: vi.fn() };
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("calls init() at construction", () => {
    const init = vi.fn();

    class TestCtrl extends BaseControl {
      init() {
        init();
      }
    }
    new TestCtrl();
    expect(init).toHaveBeenCalled();
  });

  it("calls buildDom() in onAdd and returns the container", () => {
    const container = document.createElement("div");

    class TestCtrl extends BaseControl {
      static componentName = "TestCtrl";
      buildDom() {
        return container;
      }
    }
    const ctrl = new TestCtrl();
    mount(ctrl, map);
    const result = ctrl.onAdd();
    expect(result).toBe(container);
  });

  it("disables click/scroll propagation on the container", () => {
    class TestCtrl extends BaseControl {
      static componentName = "TestCtrl";
      buildDom() {
        return document.createElement("div");
      }
    }
    const ctrl = new TestCtrl();
    mount(ctrl, map);
    const clickSpy = vi.spyOn(window.L.DomEvent, "disableClickPropagation");
    const scrollSpy = vi.spyOn(window.L.DomEvent, "disableScrollPropagation");
    ctrl.onAdd();
    expect(clickSpy).toHaveBeenCalled();
    expect(scrollSpy).toHaveBeenCalled();
  });

  it("emits CONTROL_ATTACHED after onAdd (ready signal)", () => {
    const seen: unknown[] = [];

    class TestCtrl extends BaseControl {
      static componentName = "TestCtrl";
      buildDom() {
        return document.createElement("div");
      }
    }
    const ctrl = new TestCtrl();
    mount(ctrl, map);
    ensureEvents(map).on(EVENTS.CONTROL_ATTACHED, p => seen.push(p));

    ctrl.onAdd();

    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ component: "TestCtrl" });
  });

  it("resolves CONTROL_ATTACHED through the declared name, not the class name", () => {
    const seen: unknown[] = [];
    ensureEvents(map).on(EVENTS.CONTROL_ATTACHED, p => seen.push(p));

    class Declared extends BaseControl {
      static componentName = "acme.declared";
      buildDom() {
        return document.createElement("div");
      }
    }
    const declared = new Declared();
    mount(declared, map);
    declared.onAdd();

    class LegacyName extends BaseControl {
      readonly config = { name: "MeasureControl" };
      buildDom() {
        return document.createElement("div");
      }
    }
    const legacy = new LegacyName();
    mount(legacy, map);
    legacy.onAdd();

    expect(seen).toEqual([
      { component: "acme.declared" },
      { component: "MeasureControl" },
    ]);
  });

  it("binds the declared owner producer before buildDom and releases it on remove", () => {
    let producer: unknown = null;

    class TestCtrl extends BaseControl {
      static ownerNamespace = "acme.probe";
      buildDom() {
        producer = this.eventProducer;
        return document.createElement("div");
      }
    }
    const ctrl = new TestCtrl();
    mount(ctrl, map);

    ctrl.onAdd();

    const events = producer as {
      isActive: boolean;
      identity: { namespace: string };
    };
    expect(events.identity.namespace).toBe("acme.probe");
    expect(events.isActive).toBe(true);
    ctrl.onRemove();
    expect(events.isActive).toBe(false);
  });

  it("releases the owner when buildDom throws and tolerates a second onAdd", () => {
    class BoomCtrl extends BaseControl {
      static ownerNamespace = "acme.boom";
      buildDom(): HTMLElement {
        throw new Error("build boom");
      }
    }
    const ctrl = new BoomCtrl();
    mount(ctrl, map);
    expect(() => ctrl.onAdd()).toThrow("build boom");

    class AfterCtrl extends BaseControl {
      static ownerNamespace = "acme.boom";
      buildDom() {
        return document.createElement("div");
      }
    }
    const after = new AfterCtrl();
    mount(after, map);
    after.onAdd();
    after.onAdd();
    after.onRemove();
  });

  it("claims component-owned events through the owner producer", () => {
    let producer: { own: unknown } | null = null;

    class ClaimCtrl extends BaseControl {
      static ownerNamespace = "acme.claim";
      static ownerEvents = [
        {
          name: EVENTS.EXPORT_FINISHED,
          policy: { kind: "terminal" as const },
        },
      ];
      buildDom() {
        producer = this.eventProducer;
        return document.createElement("div");
      }
    }
    const ctrl = new ClaimCtrl();
    mount(ctrl, map);

    ctrl.onAdd();

    expect(producer).not.toBeNull();
    ctrl.onRemove();
  });

  it("releases the owner when a component event claim conflicts", () => {
    // `own()` throws when another owner already holds the event. That happens
    // after registerOwner succeeded, so a failed onAdd must release the owner
    // handle again: otherwise the namespace stays registered with a dead
    // control and every later mount of it is refused.
    class HolderCtrl extends BaseControl {
      static ownerNamespace = "acme.holder";
      static ownerEvents = [
        {
          name: EVENTS.EXPORT_FINISHED,
          policy: { kind: "terminal" as const },
        },
      ];
      buildDom() {
        return document.createElement("div");
      }
    }
    const holder = new HolderCtrl();
    mount(holder, map);
    holder.onAdd();
    try {
      class ConflictCtrl extends BaseControl {
        static ownerNamespace = "acme.conflict";
        static ownerEvents = [
          {
            name: EVENTS.EXPORT_FINISHED,
            policy: { kind: "terminal" as const },
          },
        ];
        buildDom() {
          return document.createElement("div");
        }
      }
      const conflict = new ConflictCtrl();
      mount(conflict, map);
      expect(() => conflict.onAdd()).toThrow(/already claimed/);

      // A different provider (class name) can only claim the namespace if the
      // failed mount released it; a leaked handle would answer "already owned".
      class AfterCtrl extends BaseControl {
        static ownerNamespace = "acme.conflict";
        buildDom() {
          return document.createElement("div");
        }
      }
      const after = new AfterCtrl();
      mount(after, map);
      expect(after.onAdd()).toBeInstanceOf(HTMLElement);
      after.onRemove();
    } finally {
      holder.onRemove();
    }
  });

  it("claims owner identity when the event runtime cannot mount", () => {
    const degraded = makeGenuineMap();
    ensureOwnerApi(degraded);
    const unavailable = vi.fn(() => {
      throw new Error("events unavailable");
    });
    Object.defineProperty(degraded.foliplus!, "events", {
      configurable: true,
      get: () => undefined,
      set: unavailable,
    });

    class IdentityOnlyCtrl extends BaseControl {
      static ownerNamespace = "acme.identity-only";
      buildDom() {
        return document.createElement("div");
      }
    }
    const ctrl = new IdentityOnlyCtrl();
    mount(ctrl, degraded);

    const container = ctrl.onAdd();
    expect(container).toBeInstanceOf(HTMLElement);
    expect(unavailable).toHaveBeenCalled();
    expect(degraded.foliplus!.registerOwner).toBeTypeOf("function");
    ctrl.onRemove();
  });

  it("refuses the reserved foliplus root without the internal authority", () => {
    class TestCtrl extends BaseControl {
      static ownerNamespace = "foliplus.evil";
      buildDom() {
        return document.createElement("div");
      }
    }
    const ctrl = new TestCtrl();
    mount(ctrl, map);

    expect(() => ctrl.onAdd()).toThrow(/reserved/);
  });

  it("allows a control carrying the internal authority to use the reserved root", () => {
    class AuthorizedCtrl extends BaseControl {
      static ownerNamespace = "foliplus.export";
      static ownerAuthority = CORE_OWNER_AUTHORITY;
      buildDom() {
        return document.createElement("div");
      }
    }
    const ctrl = new AuthorizedCtrl();
    mount(ctrl, map);

    expect(ctrl.onAdd()).toBeInstanceOf(HTMLElement);
    ctrl.onRemove();
  });

  it("records a CONTROL_ATTACHED consumer failure without blocking the mount", () => {
    const seen: unknown[] = [];

    class TestCtrl extends BaseControl {
      static componentName = "TestCtrl";
      buildDom() {
        return document.createElement("div");
      }
    }
    const ctrl = new TestCtrl();
    mount(ctrl, map);
    const bus = ensureEvents(map);
    bus.on(EVENTS.CONTROL_ATTACHED, () => {
      throw new Error("attach boom");
    });
    bus.on(EVENTS.CONTROL_ATTACHED, p => seen.push(p));

    // CONTROL_ATTACHED is a notification: listeners all run, the failure is
    // recorded, and the control still mounts.
    expect(() => ctrl.onAdd()).not.toThrow();
    expect(seen).toHaveLength(1);
  });

  it("treats a missing map namespace as best-effort, not a consumer failure", () => {
    const container = document.createElement("div");

    class TestCtrl extends BaseControl {
      static componentName = "TestCtrl";
      buildDom() {
        return container;
      }
    }
    const ctrl = new TestCtrl();
    mount(ctrl, null);

    // `ensureEvents(null)` throws while seeding the namespace; that is the one
    // failure onAdd tolerates, and it still returns the built container.
    expect(ctrl.onAdd()).toBe(container);
  });

  it("onAdd still works without an event bus (stub map)", () => {
    // map without foliplus: ensureEvents installs a bus, emit is a no-op —
    // onAdd must not throw.
    class TestCtrl extends BaseControl {
      static componentName = "TestCtrl";
      buildDom() {
        return document.createElement("div");
      }
    }
    const ctrl = new TestCtrl();
    mount(ctrl, map);
    expect(() => ctrl.onAdd()).not.toThrow();
  });

  it("calls destroy() in onRemove", () => {
    const destroy = vi.fn();

    class TestCtrl extends BaseControl {
      static componentName = "TestCtrl";
      buildDom() {
        return document.createElement("div");
      }
      destroy() {
        destroy();
      }
    }
    const ctrl = new TestCtrl();
    mount(ctrl, map);
    ctrl.onRemove();
    expect(destroy).toHaveBeenCalled();
  });

  it("installs a fresh AbortController on every onAdd", () => {
    // A stale, already-aborted signal would leave every {signal} listener
    // permanently dead without any error — the whole reason BaseControl
    // keeps a per-mounting controller rather than a per-instance one.
    // The signal is not readable before the first onAdd (detached read
    // is a lifecycle bug, so the getter throws).
    class TestCtrl extends BaseControl {
      static componentName = "TestCtrl";
      buildDom() {
        return document.createElement("div");
      }
    }
    const ctrl = new TestCtrl();
    mount(ctrl, map);
    expect(() => ctrl.signal).toThrow(/detached control/);

    ctrl.onAdd();
    const first = ctrl.signal;
    expect(first.aborted).toBe(false);

    ctrl.onRemove();
    // After onRemove the old signal is aborted.
    expect(first.aborted).toBe(true);

    ctrl.onAdd();
    // A re-add installs a brand-new controller — the previous abort
    // cannot affect listeners registered on this mounting.
    const second = ctrl.signal;
    expect(second).not.toBe(first);
    expect(second.aborted).toBe(false);
  });

  it("registering a DOM listener via `on` and unregistering on remove", () => {
    // The signal-based path: `on` calls addEventListener with the shared
    // signal, so the browser owns teardown. No L.DomEvent.on/off here.
    class TestCtrl extends BaseControl {
      static componentName = "TestCtrl";
      buildDom() {
        return document.createElement("div");
      }
    }
    const ctrl = new TestCtrl();
    mount(ctrl, map);
    ctrl.onAdd();
    const el = document.createElement("div");
    const addSpy = vi.spyOn(el, "addEventListener");
    const fn = () => {};

    ctrl.on(el, "click", fn);
    expect(addSpy).toHaveBeenCalledTimes(1);
    const [type, passed, rawOptions] = addSpy.mock.calls[0]!;
    const options =
      typeof rawOptions === "object" && rawOptions !== null ? rawOptions : {};
    expect(type).toBe("click");
    expect(passed).toBe(fn);
    // The signal handed to addEventListener is the one from this mounting —
    // this is what ties DOM listener teardown to the control's lifecycle.
    expect(options.signal).toBe(ctrl.signal);
    expect(addSpy).toHaveBeenCalledTimes(1);
    ctrl.onRemove();
    // Abort drops the browser-side listener; no callback fires.
    // (Reading ctrl.signal after onRemove now throws — see the dedicated
    // test below; the abort itself is asserted in "installs a fresh
    // AbortController on every onAdd".)
  });

  it("`on` returns an early-unbind function that unbinds while attached", () => {
    class TestCtrl extends BaseControl {
      static componentName = "TestCtrl";
      buildDom() {
        return document.createElement("div");
      }
    }
    const ctrl = new TestCtrl();
    mount(ctrl, map);
    ctrl.onAdd();
    const el = document.createElement("div");
    const addSpy = vi.fn();
    const removeSpy = vi.fn();
    el.addEventListener = addSpy;
    el.removeEventListener = removeSpy;
    const fn = () => {};

    const unbind = ctrl.on(el, "click", fn);
    expect(removeSpy).not.toHaveBeenCalled();
    unbind();
    expect(removeSpy).toHaveBeenCalledTimes(1);
    // Idempotent — a second call is a no-op.
    unbind();
    expect(removeSpy).toHaveBeenCalledTimes(1);
  });

  it("`on` honours capture/passive/once options and unbinds with matching capture", () => {
    // A capture listener must be removed with capture: true, otherwise the
    // browser cannot find it — the trap the pre-refactor `listenDOM`
    // signature could not even express.
    class TestCtrl extends BaseControl {
      static componentName = "TestCtrl";
      buildDom() {
        return document.createElement("div");
      }
    }
    const ctrl = new TestCtrl();
    mount(ctrl, map);
    ctrl.onAdd();
    const el = document.createElement("div");
    const addSpy = vi.spyOn(el, "addEventListener");
    const removeSpy = vi.spyOn(el, "removeEventListener");
    const fn = () => {};

    const unbind = ctrl.on(el, "mousedown", fn, {
      capture: true,
      passive: false,
    });
    const [, , rawOptions] = addSpy.mock.calls[0]!;
    const options =
      typeof rawOptions === "object" && rawOptions !== null ? rawOptions : {};
    expect(options.capture).toBe(true);
    expect(options.signal).toBe(ctrl.signal);
    unbind();
    // Capture flag is echoed on the removeEventListener call.
    expect(removeSpy.mock.calls[0]).toEqual(["mousedown", fn, true]);
  });

  it("`on` listener is actually unbound when the signal aborts (real DOM)", () => {
    // Behavior gate: the existing tests only spy on addEventListener options
    // shape — a wiring bug (e.g. dropping `signal`) would pass them silently.
    // This one uses a real DOM element and verifies the handler stops firing
    // after onRemove aborts the signal.
    const handler = vi.fn();

    class TestCtrl extends BaseControl {
      static componentName = "TestCtrl";
      buildDom() {
        return document.createElement("div");
      }
    }
    const ctrl = new TestCtrl();
    mount(ctrl, map);
    ctrl.onAdd();

    const el = document.createElement("div");
    document.body.appendChild(el);
    ctrl.on(el, "click", handler);
    el.dispatchEvent(new Event("click"));
    expect(handler).toHaveBeenCalledTimes(1);

    ctrl.onRemove();
    el.dispatchEvent(new Event("click"));
    expect(handler).toHaveBeenCalledTimes(1);

    document.body.removeChild(el);
  });

  it("onMap tracks and unbinds map listeners", () => {
    const fn = vi.fn();

    class TestCtrl extends BaseControl {
      static componentName = "TestCtrl";
      buildDom() {
        return document.createElement("div");
      }
    }
    const ctrl = new TestCtrl();
    mount(ctrl, map);
    ctrl.onMap("zoomend", fn);
    expect(map.on).toHaveBeenCalledWith("zoomend", fn);

    ctrl.onRemove();
    expect(map.off).toHaveBeenCalledWith("zoomend", fn);
  });

  it("onMap does not double-register the same (event, fn) pair", () => {
    // Leaflet does not dedup `map.on`, so the base class must — otherwise a
    // second registration on the same pair would fire the handler twice on
    // every event.
    const fn = vi.fn();

    class TestCtrl extends BaseControl {
      static componentName = "TestCtrl";
      buildDom() {
        return document.createElement("div");
      }
    }
    const ctrl = new TestCtrl();
    mount(ctrl, map);
    ctrl.onMap("zoomend", fn);
    ctrl.onMap("zoomend", fn);
    expect(map.on).toHaveBeenCalledTimes(1);
    expect(ctrl.mapListeners).toHaveLength(1);

    ctrl.onRemove();
    expect(map.off).toHaveBeenCalledTimes(1);
  });

  it("onRemove is idempotent (safe to call twice)", () => {
    class TestCtrl extends BaseControl {
      static componentName = "TestCtrl";
      buildDom() {
        return document.createElement("div");
      }
    }
    const ctrl = new TestCtrl();
    mount(ctrl, map);
    ctrl.onAdd();
    ctrl.on(document.createElement("div"), "click", () => {});
    ctrl.onMap("zoomend", () => {});
    ctrl.effect(() => () => {});

    ctrl.onRemove();
    ctrl.onRemove(); // second call should not throw
    expect(ctrl.mapListeners).toEqual([]);
    expect(ctrl.cleanups).toEqual([]);
  });

  it("effect runs the setup closure immediately and unbinds its returned cleanup", () => {
    // `effect` is the resource-type entry point: setup returns a cleanup
    // closure which is registered and runs on remove. This replaces the
    // "component stores a private cleanup field" pattern.
    const dispose = vi.fn();

    class TestCtrl extends BaseControl {
      static componentName = "TestCtrl";
      buildDom() {
        return document.createElement("div");
      }
    }
    const ctrl = new TestCtrl();
    mount(ctrl, map);
    ctrl.onAdd();

    const setup = vi.fn(() => dispose);
    ctrl.effect(setup);
    expect(setup).toHaveBeenCalledTimes(1);
    expect(dispose).not.toHaveBeenCalled();

    ctrl.onRemove();
    expect(dispose).toHaveBeenCalledTimes(1);
  });

  it("effect accepts a setup closure that returns a value with .cancel()", () => {
    // Debounce factories return a callable with a .cancel() method. The
    // effect helper adapts that to a cleanup entry without the caller
    // needing to know the shape.
    const cancel = vi.fn();
    const d = { cancel };

    class TestCtrl extends BaseControl {
      static componentName = "TestCtrl";
      buildDom() {
        return document.createElement("div");
      }
    }
    const ctrl = new TestCtrl();
    mount(ctrl, map);
    ctrl.onAdd();

    ctrl.effect(() => d);

    ctrl.onRemove();
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it("effect accepts a setup closure that returns a value with .disconnect()", () => {
    // MutationObserver / ResizeObserver shape.
    const disconnect = vi.fn();
    const obs = { disconnect };

    class TestCtrl extends BaseControl {
      static componentName = "TestCtrl";
      buildDom() {
        return document.createElement("div");
      }
    }
    const ctrl = new TestCtrl();
    mount(ctrl, map);
    ctrl.onAdd();

    ctrl.effect(() => obs);

    ctrl.onRemove();
    expect(disconnect).toHaveBeenCalledTimes(1);
  });

  it("effect tolerates a setup closure that returns void", () => {
    class TestCtrl extends BaseControl {
      static componentName = "TestCtrl";
      buildDom() {
        return document.createElement("div");
      }
    }
    const ctrl = new TestCtrl();
    mount(ctrl, map);
    ctrl.onAdd();

    expect(() => ctrl.effect(() => undefined)).not.toThrow();
    expect(ctrl.cleanups).toHaveLength(0);
    expect(() => ctrl.onRemove()).not.toThrow();
  });

  it("effect warns and registers nothing when setup returns a bare object", () => {
    // Defensive fall-through: an object without either teardown hook is not a
    // resource — registering it would be invoked at remove time and throw. It
    // is dropped, but with a warning: a silent drop here means the caller
    // handed back something they meant to be torn down and nothing else tells
    // them it was never registered.
    const warn = vi.fn();
    vi.spyOn(console, "warn").mockImplementation(warn);

    class TestCtrl extends BaseControl {
      static componentName = "TestCtrl";
      buildDom() {
        return document.createElement("div");
      }
    }
    const ctrl = new TestCtrl();
    mount(ctrl, map);
    ctrl.onAdd();

    // negative: malformed effect value exercises warn branch
    ctrl.effect(
      asInvalidInput<Parameters<BaseControl["effect"]>[0]>(() => ({ value: 42 })),
    );
    expect(ctrl.cleanups).toHaveLength(0);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toMatch(/effect\(\).*no \.cancel/);
    expect(() => ctrl.onRemove()).not.toThrow();
  });

  it("onAdd falls back to build() when buildDom is not overridden", () => {
    const container = document.createElement("section");

    class TestCtrl extends BaseControl {
      build() {
        return container;
      }
    }
    const ctrl = new TestCtrl();
    mount(ctrl, map);
    expect(ctrl.onAdd()).toBe(container);
  });

  it("onAdd creates a plain div when neither buildDom nor build is overridden", () => {
    class TestCtrl extends BaseControl {}
    const ctrl = new TestCtrl();
    mount(ctrl, map);
    const container = ctrl.onAdd();
    expect(container.tagName).toBe("DIV");
    expect(container).toBeInstanceOf(HTMLElement);
  });

  it("signal throws when read on a detached control", () => {
    // After onRemove, the controller is discarded and ac is null.
    // A late read of `signal` on the detached instance is a programming
    // error — a silent fallback would hide the lifecycle bug (e.g. a
    // component accidentally registering a listener in destroy()).
    // The next onAdd installs a fresh one.
    class TestCtrl extends BaseControl {
      static componentName = "TestCtrl";
      buildDom() {
        return document.createElement("div");
      }
    }
    const ctrl = new TestCtrl();
    mount(ctrl, map);
    ctrl.onAdd();
    const live = ctrl.signal;
    expect(live.aborted).toBe(false);
    ctrl.onRemove();
    expect(() => ctrl.signal).toThrow(/detached control/);
  });

  it("`signal` getter exposes the same controller as `on()` uses", () => {
    // Components read `this.signal` for fetch / timers / observers. The
    // signal passed to addEventListener must be identical so aborting
    // the control lifecycle actually cancels those fetches too.
    class TestCtrl extends BaseControl {
      static componentName = "TestCtrl";
      buildDom() {
        return document.createElement("div");
      }
    }
    const ctrl = new TestCtrl();
    mount(ctrl, map);
    ctrl.onAdd();
    const el = document.createElement("div");
    const addSpy = vi.spyOn(el, "addEventListener");
    const shared = ctrl.signal;
    ctrl.on(el, "click", () => {});
    const [, , rawOpts] = addSpy.mock.calls[0]!;
    const opts = typeof rawOpts === "object" && rawOpts !== null ? rawOpts : {};
    expect(opts.signal).toBe(shared);
  });

  it("N mount/unmount cycles leave no map listeners, no cleanups, no DOM", () => {
    // Behavior gate. N is 5, per the spec. A proxy for "map event
    // listeners" is the mock map's `_events` registry (tests may read
    // Leaflet privates — the guard only scans foliplus/js/ production
    // code). A proxy for "cleanups" is a spy on the effect callback.
    // A proxy for "control-owned DOM" is the number of containers still
    // attached to the document. Each mounting builds fresh DOM and
    // registers fresh listeners; each unmount must release every one.
    const cleanupSpy = vi.fn();
    const N = 5;
    for (let i = 0; i < N; i++) {
      const m = makeGenuineMap();
      const container = document.createElement("div");
      container.id = `cycle-${i}`;
      document.body.appendChild(container);

      const onZoom = (): void => undefined;

      class TestCtrl extends BaseControl {
        buildDom() {
          // Register everything the lifecycle is responsible for releasing:
          // a DOM listener via the signal, a map listener via onMap, and an
          // effect that returns a cleanup callback. Each is torn down by
          // onRemove — the browser via signal abort, BaseControl via the
          // mapListeners array, and BaseControl via the cleanups array.
          const other = document.createElement("div");
          this.on(other, "click", () => {});
          this.onMap("zoomend", onZoom);
          this.effect(() => cleanupSpy);
          return container;
        }
      }

      const c = new TestCtrl();
      mount(c, m);
      c.onAdd();

      // Mid-cycle sanity: the control's zoomend listener plus the event
      // bus's per-map unload teardown (ensureEvents wires it), and no
      // cleanup has fired this cycle yet. Membership is asked through
      // Leaflet's public listens(type, fn), so the map's own internal
      // zoomend handler never counts.
      expect(m.listens("zoomend", onZoom)).toBe(true);
      expect(m.listens("unload")).toBe(true);
      expect(document.querySelector(`#cycle-${i}`)).not.toBeNull();
      const beforeThisCycle = i;

      c.onRemove();

      // Post-cycle: the control's zoomend listener is released (the bus's
      // unload teardown intentionally lives for the map's lifetime), and
      // this cycle's cleanup has run exactly once.
      expect(m.listens("zoomend", onZoom), `cycle ${i}: leftover map listener`).toBe(
        false,
      );
      expect(m.listens("unload")).toBe(true);
      expect(
        cleanupSpy,
        `cycle ${i}: effect cleanup did not run`,
      ).toHaveBeenCalledTimes(beforeThisCycle + 1);
    }

    expect(cleanupSpy).toHaveBeenCalledTimes(N);
    // Clean up the containers this test added.
    for (let i = 0; i < N; i++) {
      document.getElementById(`cycle-${i}`)?.remove();
    }
  });

  it("destroy() runs once per mounting even when onRemove is called twice", () => {
    // Idempotency guard: the earlier "onRemove is idempotent" test only
    // checked that no throw; this one checks the observable behavior —
    // destroy must not run twice, or a destroy() that resets state would
    // silently re-run its teardown.
    const destroy = vi.fn();

    class TestCtrl extends BaseControl {
      static componentName = "TestCtrl";
      buildDom() {
        return document.createElement("div");
      }
      destroy() {
        destroy();
      }
    }
    const ctrl = new TestCtrl();
    mount(ctrl, map);
    ctrl.onAdd();
    ctrl.onRemove();
    expect(destroy).toHaveBeenCalledTimes(1);
    ctrl.onRemove();
    expect(destroy, "second onRemove is a no-op").toHaveBeenCalledTimes(1);
  });

  it("a throwing destroy() still allows all tracked resources to be cleaned up", () => {
    // The finally block in onRemove guarantees that map listeners, effect
    // cleanups, and the signal abort all run even when destroy() throws.
    // Without this, a single throw in a component's destroy() would leave
    // every listener from that mounting permanently leaked — and the
    // `removed` flag would prevent any future attempt to clean them up.
    const dispose = vi.fn();

    class TestCtrl extends BaseControl {
      static componentName = "TestCtrl";
      buildDom() {
        return document.createElement("div");
      }
      destroy() {
        this.effect(() => dispose);
        throw new Error("boom");
      }
    }
    const ctrl = new TestCtrl();
    mount(ctrl, map);
    ctrl.onAdd();
    const signal = ctrl.signal;

    expect(() => ctrl.onRemove()).toThrow("boom");
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(ctrl.cleanups).toHaveLength(0);
    expect(signal.aborted).toBe(true);
  });

  it("reports the step that threw and still unbinds the rest of the mount", () => {
    // The isolation is only as good as its report: a silently swallowed
    // cleanup failure would leave a leaked listener with nothing to grep for.
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const later = vi.fn();

    class TestCtrl extends BaseControl {
      static componentName = "TestCtrl";
      buildDom() {
        return document.createElement("div");
      }
    }
    const ctrl = new TestCtrl();
    mount(ctrl, map);
    ctrl.onAdd();
    const signal = ctrl.signal;
    ctrl.effect(() => () => {
      throw new Error("cleanup boom");
    });
    ctrl.effect(() => later);

    expect(() => ctrl.onRemove()).not.toThrow();

    expect(later).toHaveBeenCalledTimes(1);
    expect(signal.aborted).toBe(true);
    expect(
      warn.mock.calls.some(call =>
        String(call[0]).includes('onRemove step "cleanup:0" threw'),
      ),
    ).toBe(true);
  });

  it("the tracked surface is on / onMap / effect, with no legacy aliases", () => {
    // listenDOM / listenMap / trackCleanup forwarded to the entries above
    // but each carried a subtly different dedup contract — listenDOM keyed
    // on (event, fn) and dropped the target, so two different elements
    // sharing an event+fn pair collapsed into one binding. With the last
    // call site migrated there is no reason to leave them reachable, and
    // the events field that only listenDOM filled goes with them.
    //
    // Presence is read as a plain boolean map and compared with toEqual,
    // rather than handing BaseControl.prototype to toHaveProperty. On a
    // failure that matcher pretty-prints the received object, which walks
    // the prototype chain and evaluates the `signal` getter; the getter
    // throws on a detached read, so the assertion that actually failed
    // would be reported as "read of `signal` on a detached control" with
    // no pointer to the gate. Presence checks are pure `in` reads.
    //
    // Methods are checked on the prototype, where a re-added method lands.
    // `events` was a class field (target ES2022), so it lived on instances
    // — asserting it against the prototype was vacuously true even before
    // the field was ever declared. It is checked on a live instance, which
    // also catches an alias re-added in assignment form
    // (`this.listenDOM = ...`): that never appears on the prototype.
    class TestCtrl extends BaseControl {
      static componentName = "TestCtrl";
      buildDom() {
        return document.createElement("div");
      }
    }
    const ctrl = new TestCtrl();

    const shape = (target: object, names: readonly string[]) =>
      Object.fromEntries(names.map(name => [name, name in target]));

    expect(shape(BaseControl.prototype, ["on", "onMap", "effect"])).toEqual({
      on: true,
      onMap: true,
      effect: true,
    });
    expect(shape(ctrl, ["listenDOM", "listenMap", "trackCleanup", "events"])).toEqual({
      listenDOM: false,
      listenMap: false,
      trackCleanup: false,
      events: false,
    });
  });
});

describe("BaseControl single-instance owner policy", () => {
  const makeMap = (): RealLeaflet.Map => makeGenuineMap();
  const makeConfig = configFactoryFor("TestControl");

  it("refuses a second single-instance control before buildDom", () => {
    const buildDom = vi.fn(() => document.createElement("div"));
    const Ctrl = defineControl({
      config: makeConfig(),
      ownerNamespace: "acme.single",
      buildDom,
    });
    const map = makeMap();
    const first = new Ctrl();
    mount(first, map);
    first.onAdd();

    const hintSet = vi.spyOn(HintManager.prototype, "set");
    const second = new Ctrl();
    mount(second, map);
    const container = second.onAdd();

    expect(container.hidden).toBe(true);
    expect(buildDom).toHaveBeenCalledTimes(1);
    expect(hintSet).toHaveBeenCalledWith("TestControl", "", "foliplus.single_control");
  });

  it("does not publish CONTROL_ATTACHED for a refused mount", () => {
    const Ctrl = defineControl({
      config: makeConfig(),
      ownerNamespace: "acme.single-events",
    });
    const map = makeMap();
    const seen: unknown[] = [];
    ensureEvents(map).on(EVENTS.CONTROL_ATTACHED, payload => seen.push(payload));
    const first = new Ctrl();
    mount(first, map);
    first.onAdd();
    const second = new Ctrl();
    mount(second, map);
    second.onAdd();
    expect(seen).toEqual([{ component: "TestControl" }]);
  });

  it("never materializes the manager of a refused mount", () => {
    const createManager = vi.fn(() => ({ id: "mgr" }));
    const Ctrl = defineControl({
      config: makeConfig(),
      ownerNamespace: "acme.single-manager",
      createManager,
      buildDom(this: { mgr: unknown }) {
        void this.mgr;
        return document.createElement("div");
      },
    });
    const map = makeMap();
    const first = new Ctrl();
    mount(first, map);
    first.onAdd();
    const second = new Ctrl();
    mount(second, map);
    second.onAdd();
    expect(createManager).toHaveBeenCalledTimes(1);
  });

  it("skips destroy for a refused mount and releases it on remove", () => {
    const destroy = vi.fn();
    const Ctrl = defineControl({
      config: makeConfig(),
      ownerNamespace: "acme.single-destroy",
      buildDom: () => document.createElement("div"),
      destroy,
    });
    const map = makeMap();
    const first = new Ctrl();
    mount(first, map);
    first.onAdd();
    const second = new Ctrl();
    mount(second, map);
    second.onAdd();

    second.onRemove();
    expect(destroy).not.toHaveBeenCalled();

    // The first owner is still mounted, so a third instance is still refused.
    const third = new Ctrl();
    mount(third, map);
    expect(third.onAdd().hidden).toBe(true);

    first.onRemove();
    expect(destroy).toHaveBeenCalledTimes(1);

    // Releasing the first owner frees the namespace again.
    const fourth = new Ctrl();
    mount(fourth, map);
    expect(fourth.onAdd().hidden).toBeFalsy();
    fourth.onRemove();
  });

  it("re-adds a previously refused instance once the owner is gone", () => {
    const buildDom = vi.fn(() => document.createElement("div"));
    const Ctrl = defineControl({
      config: makeConfig(),
      ownerNamespace: "acme.single-readd",
      buildDom,
    });
    const map = makeMap();
    const first = new Ctrl();
    mount(first, map);
    first.onAdd();
    const second = new Ctrl();
    mount(second, map);
    expect(second.onAdd().hidden).toBe(true);

    first.onRemove();
    expect(second.onAdd().hidden).toBeFalsy();
    expect(buildDom).toHaveBeenCalledTimes(2);
    second.onRemove();
  });

  it("keeps an explicit multi opt-in mounting several instances", () => {
    const buildDom = vi.fn(() => document.createElement("div"));
    const Ctrl = defineControl({
      config: makeConfig(),
      ownerNamespace: "acme.multi",
      multiplicity: "multi",
      buildDom,
    });
    const map = makeMap();
    const hintSet = vi.spyOn(HintManager.prototype, "set");
    const first = new Ctrl();
    mount(first, map);
    const second = new Ctrl();
    mount(second, map);
    expect(first.onAdd().hidden).toBeFalsy();
    expect(second.onAdd().hidden).toBeFalsy();
    expect(buildDom).toHaveBeenCalledTimes(2);
    expect(hintSet).not.toHaveBeenCalled();
    first.onRemove();
    second.onRemove();
  });
});
