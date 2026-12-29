// Multi-map Escape semantics for the interaction manager.
//
// These tests are the kill tests for the page-level Escape contract:
// one keydown is consumed by exactly one handler, and the winner is
// deterministic (priority -> container specificity -> map attribution ->
// activation order), never map registration order.
//
// The T1-T4 cases were written as `it.fails` against the per-map fan-out and
// are flipped to `it` in the PR that lands the page-wide arbitration.
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ensureInteraction } from "#core/interaction/index.js";

// A stub map with a real container attached to the document, so focus and
// containment checks behave like a browser page with two maps.
const maps: any[] = [];

function makeMap(): any {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const map: any = {
    foliplus: {},
    on: vi.fn(),
    off: vi.fn(),
    getContainer: vi.fn(() => container),
  };
  maps.push(map);
  return map;
}

function pressEscape(target: EventTarget = document): KeyboardEvent {
  const event = new KeyboardEvent("keydown", {
    key: "Escape",
    bubbles: true,
    cancelable: true,
  });
  target.dispatchEvent(event);
  return event;
}

function focusInside(container: HTMLElement): HTMLElement {
  const input = document.createElement("input");
  container.appendChild(input);
  input.focus();
  return input;
}

function unloadOf(map: any): (() => void) | undefined {
  return map.on.mock.calls.find(([event]: [string]) => event === "unload")?.[1];
}

const cleanups: (() => void)[] = [];

afterEach(() => {
  // Unload every map a case created before dropping the mocks: a surviving
  // per-map instance would keep its document listener (and any page-level
  // hub) alive into the next case, so a later add/remove count would start
  // from a non-zero baseline.
  for (const map of maps.splice(0)) unloadOf(map)?.();
  for (const cleanup of cleanups.splice(0)) cleanup();
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("multi-map Escape: single consumer", () => {
  it("T1: two maps, one Escape -> exactly one handler runs", async () => {
    const { ensureInteraction } = await import("#core/interaction/index.js");
    const a = makeMap();
    const b = makeMap();
    const ha = vi.fn();
    const hb = vi.fn();
    cleanups.push(ensureInteraction(a).register("A", [{ key: "Escape", handler: ha }]));
    cleanups.push(ensureInteraction(b).register("B", [{ key: "Escape", handler: hb }]));

    pressEscape();

    // The winner is pinned by T2/T3/T4; this case only pins the budget.
    // Current behavior: both managers hear the document event -> 2.
    expect(ha.mock.calls.length + hb.mock.calls.length).toBe(1);
  });

  it("T2: focus inside map B -> B wins regardless of registration order", async () => {
    const { ensureInteraction } = await import("#core/interaction/index.js");
    const a = makeMap();
    const b = makeMap();
    const ha = vi.fn();
    const hb = vi.fn();
    cleanups.push(ensureInteraction(a).register("A", [{ key: "Escape", handler: ha }]));
    cleanups.push(ensureInteraction(b).register("B", [{ key: "Escape", handler: hb }]));
    focusInside(b.getContainer());

    pressEscape();

    expect([ha.mock.calls.length, hb.mock.calls.length]).toEqual([0, 1]);
  });

  it("T2b: reversed focus -> A wins even though B registered later", async () => {
    const { ensureInteraction } = await import("#core/interaction/index.js");
    const a = makeMap();
    const b = makeMap();
    const ha = vi.fn();
    const hb = vi.fn();
    cleanups.push(ensureInteraction(a).register("A", [{ key: "Escape", handler: ha }]));
    cleanups.push(ensureInteraction(b).register("B", [{ key: "Escape", handler: hb }]));
    focusInside(a.getContainer());

    pressEscape();

    // Map attribution outranks activation order: A, not the newer B.
    expect([ha.mock.calls.length, hb.mock.calls.length]).toEqual([1, 0]);
  });

  it("T3: no focus, both active -> most recently activated wins (LIFO)", async () => {
    const { ensureInteraction } = await import("#core/interaction/index.js");
    const a = makeMap();
    const b = makeMap();
    const ha = vi.fn();
    const hb = vi.fn();
    cleanups.push(ensureInteraction(a).register("A", [{ key: "Escape", handler: ha }]));
    cleanups.push(ensureInteraction(b).register("B", [{ key: "Escape", handler: hb }]));

    pressEscape();

    expect([ha.mock.calls.length, hb.mock.calls.length]).toEqual([0, 1]);
  });

  it("T4: container-bound panel in A beats document-bound B when focus is in A", async () => {
    const { ensureInteraction } = await import("#core/interaction/index.js");
    const a = makeMap();
    const b = makeMap();
    const panel = document.createElement("div");
    a.getContainer().appendChild(panel);
    const ha = vi.fn();
    const hb = vi.fn();
    cleanups.push(
      ensureInteraction(a).register("A", [
        { key: "Escape", container: panel, handler: ha },
      ]),
    );
    cleanups.push(ensureInteraction(b).register("B", [{ key: "Escape", handler: hb }]));
    focusInside(panel);

    pressEscape();

    expect([ha.mock.calls.length, hb.mock.calls.length]).toEqual([1, 0]);
  });
});

/** The caller-facing shortcut shape `register()` accepts; `InteractionDef` is
 *  not exported, so name it through `ensureInteraction`'s public signature. */
type InteractionDefOf = Parameters<
  ReturnType<typeof ensureInteraction>["register"]
>[1][number];

describe("Escape candidate matching", () => {
  const modifierCases: Array<
    [string, (h: () => void) => InteractionDefOf, KeyboardEventInit]
  > = [
    ["ctrl", h => ({ key: "Escape", ctrl: true, handler: h }), { ctrlKey: true }],
    ["meta", h => ({ key: "Escape", meta: true, handler: h }), { metaKey: true }],
    ["shift", h => ({ key: "Escape", shift: true, handler: h }), { shiftKey: true }],
    ["alt", h => ({ key: "Escape", alt: true, handler: h }), { altKey: true }],
  ];

  it.each(modifierCases)(
    "requires %s only while it is held",
    async (_field, makeDef, held) => {
      const { ensureInteraction } = await import("#core/interaction/index.js");
      const map = makeMap();
      const handler = vi.fn();
      cleanups.push(ensureInteraction(map).register("M", [makeDef(handler)]));

      document.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, ...held }),
      );
      expect(handler).toHaveBeenCalledTimes(1);

      handler.mockClear();
      document.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
      expect(handler).not.toHaveBeenCalled();
    },
  );

  it("matches a shortcut with no key on any keydown", async () => {
    const { ensureInteraction } = await import("#core/interaction/index.js");
    const map = makeMap();
    const handler = vi.fn();
    cleanups.push(ensureInteraction(map).register("M", [{ handler }]));
    pressEscape();
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("skips a non-keydown entry on an Escape keydown", async () => {
    const { ensureInteraction } = await import("#core/interaction/index.js");
    const map = makeMap();
    const handler = vi.fn();
    cleanups.push(
      ensureInteraction(map).register("M", [
        { event: "keyup", key: "Escape", handler },
      ]),
    );
    pressEscape();
    expect(handler).not.toHaveBeenCalled();
  });

  it("runs an observer shortcut without preventing the key", async () => {
    const { ensureInteraction } = await import("#core/interaction/index.js");
    const map = makeMap();
    const handler = vi.fn();
    cleanups.push(
      ensureInteraction(map).register("M", [
        { key: "Escape", preventDefault: false, handler },
      ]),
    );
    const event = pressEscape();
    expect(handler).toHaveBeenCalledTimes(1);
    expect(event.defaultPrevented).toBe(false);
  });
});

describe("multi-map Escape: phase layering", () => {
  it("T6: an open overlay surface consumes before a document shortcut", async () => {
    const { ensureInteraction } = await import("#core/interaction/index.js");
    const { ensureOverlayRegistry } = await import("#core/overlay/index.js");
    const a = makeMap();
    const b = makeMap();
    const panel = document.createElement("div");
    document.body.appendChild(panel);
    const close = vi.fn();
    const registry = ensureOverlayRegistry(a);
    registry.register({
      id: "test.surface",
      isOpen: () => true,
      close,
      panels: () => [panel],
      dismissOn: "mousedown",
      pressPriority: 0,
    });
    cleanups.push(() => registry.destroy());
    const shortcut = vi.fn();
    cleanups.push(
      ensureInteraction(b).register("B", [{ key: "Escape", handler: shortcut }]),
    );

    pressEscape();

    // The overlay owns the capture phase; the shortcut is the bubble fallback.
    expect(close).toHaveBeenCalledTimes(1);
    expect(shortcut).not.toHaveBeenCalled();
  });
});

describe("multi-map Escape: ownership", () => {
  it("T7: N maps share ONE document keydown listener and observer", async () => {
    const { ensureInteraction } = await import("#core/interaction/index.js");
    const add = vi.spyOn(document, "addEventListener");
    const remove = vi.spyOn(document, "removeEventListener");
    const observe = vi.spyOn(MutationObserver.prototype, "observe");
    const disconnect = vi.spyOn(MutationObserver.prototype, "disconnect");
    const maps = [makeMap(), makeMap(), makeMap()];
    for (const [index, map] of maps.entries()) {
      const container = map.getContainer();
      cleanups.push(
        ensureInteraction(map).register(`M${index}`, [
          { key: "Escape", container, handler: vi.fn() },
        ]),
      );
    }

    const keydownAdds = add.mock.calls.filter(([type]) => type === "keydown").length;
    const keydownRemoves = remove.mock.calls.filter(
      ([type]) => type === "keydown",
    ).length;
    // Active listeners, not raw adds: a hub may add once and keep it.
    expect(keydownAdds - keydownRemoves).toBe(1);
    expect(observe.mock.calls.length - disconnect.mock.calls.length).toBe(1);
  });

  it("T8: unloading one map drops only its entries; unloading all drops the listeners", async () => {
    const { ensureInteraction } = await import("#core/interaction/index.js");
    const add = vi.spyOn(document, "addEventListener");
    const remove = vi.spyOn(document, "removeEventListener");
    const observe = vi.spyOn(MutationObserver.prototype, "observe");
    const disconnect = vi.spyOn(MutationObserver.prototype, "disconnect");
    const a = makeMap();
    const b = makeMap();
    const ha = vi.fn();
    const hb = vi.fn();
    ensureInteraction(a).register("A", [
      { key: "Escape", container: a.getContainer(), handler: ha },
    ]);
    ensureInteraction(b).register("B", [
      { key: "Escape", container: b.getContainer(), handler: hb },
    ]);

    // Fire the map's unload handler, as Leaflet does on removal.
    unloadOf(a)?.();
    focusInside(b.getContainer());
    pressEscape();
    expect(ha).not.toHaveBeenCalled();
    expect(hb).toHaveBeenCalledTimes(1);

    unloadOf(b)?.();
    const keydownAdds = add.mock.calls.filter(([type]) => type === "keydown").length;
    const keydownRemoves = remove.mock.calls.filter(
      ([type]) => type === "keydown",
    ).length;
    // Non-zero first: 0 - 0 would also read as "no active listener".
    expect(keydownAdds).toBeGreaterThan(0);
    expect(keydownAdds - keydownRemoves).toBe(0);
    // Same shape for the observers: one per map while they lived, none after.
    expect(observe.mock.calls.length - disconnect.mock.calls.length).toBe(0);
  });

  it("T10: register after clear re-joins the hub and dispatches", async () => {
    const { ensureInteraction } = await import("#core/interaction/index.js");
    const map = makeMap();
    const im = ensureInteraction(map);
    const first = vi.fn();
    im.register("A", [{ key: "Escape", handler: first }]);
    im.clear();
    const second = vi.fn();
    im.register("B", [{ key: "Escape", handler: second }]);

    pressEscape();

    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });

  it("T11: an observer created after clear is still torn down", async () => {
    const { ensureInteraction } = await import("#core/interaction/index.js");
    const observe = vi.spyOn(MutationObserver.prototype, "observe");
    const disconnect = vi.spyOn(MutationObserver.prototype, "disconnect");
    const map = makeMap();
    const im = ensureInteraction(map);
    im.register("A", [{ key: "Escape", handler: vi.fn() }]);
    im.clear();

    const el = document.createElement("input");
    document.body.appendChild(el);
    im.register("B", [{ key: "Enter", element: el, handler: vi.fn() }]);
    expect(observe.mock.calls.length - disconnect.mock.calls.length).toBe(1);

    im.clear();
    expect(observe.mock.calls.length - disconnect.mock.calls.length).toBe(0);
    el.remove();
  });

  it("T5: same priority, only container specificity distinguishes", async () => {
    const { ensureInteraction } = await import("#core/interaction/index.js");
    const map = makeMap();
    const panel = document.createElement("div");
    map.getContainer().appendChild(panel);
    const documentBound = vi.fn();
    const containerBound = vi.fn();
    cleanups.push(
      ensureInteraction(map).register("Doc", [
        { key: "Escape", handler: documentBound },
      ]),
    );
    cleanups.push(
      ensureInteraction(map).register("Panel", [
        { key: "Escape", container: panel, handler: containerBound },
      ]),
    );
    focusInside(panel);

    pressEscape();

    expect(containerBound).toHaveBeenCalledTimes(1);
    expect(documentBound).not.toHaveBeenCalled();
  });
});

// T9 (re-entrancy: a handler that dispatches another Escape) is deferred to
// the arbitration slice: the queue contract belongs to the page-level
// dispatcher, not to the per-map managers, so it has nothing to pin yet.

describe("once: one shot only after a match", () => {
  it("does not burn an element-bound once on a non-matching key", async () => {
    const { ensureInteraction } = await import("#core/interaction/index.js");
    const map = makeMap();
    const el = document.createElement("input");
    document.body.appendChild(el);
    const handler = vi.fn();
    cleanups.push(
      ensureInteraction(map).register("Once", [
        { key: "Enter", element: el, once: true, handler },
      ]),
    );

    // The DOM's native once removes the listener on the first *call*, even
    // when the key filter inside the handler rejects it.
    el.dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true }));
    expect(handler).not.toHaveBeenCalled();

    el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(handler).toHaveBeenCalledTimes(1);

    el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("applies once to a document-level shortcut", async () => {
    const { ensureInteraction } = await import("#core/interaction/index.js");
    const map = makeMap();
    const handler = vi.fn();
    cleanups.push(
      ensureInteraction(map).register("Once", [{ key: "Enter", once: true, handler }]),
    );

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true }));
    expect(handler).not.toHaveBeenCalled();

    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
    expect(handler).toHaveBeenCalledTimes(1);

    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("retires only the one-shot entry, not its registration's siblings", async () => {
    const { ensureInteraction } = await import("#core/interaction/index.js");
    const map = makeMap();
    const onceHandler = vi.fn();
    const escapeHandler = vi.fn();
    cleanups.push(
      ensureInteraction(map).register("Mixed", [
        { key: "Enter", once: true, handler: onceHandler },
        { key: "Escape", handler: escapeHandler },
      ]),
    );

    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );

    expect(onceHandler).toHaveBeenCalledTimes(1);
    expect(escapeHandler).toHaveBeenCalledTimes(1);
  });
});

describe("document events: one action, every observer", () => {
  it("delivers a pointermove to the attributed map only", async () => {
    const { ensureInteraction } = await import("#core/interaction/index.js");
    const a = makeMap();
    const b = makeMap();
    const ha = vi.fn();
    const hb = vi.fn();
    cleanups.push(
      ensureInteraction(a).register("A", [{ event: "pointermove", handler: ha }]),
    );
    cleanups.push(
      ensureInteraction(b).register("B", [{ event: "pointermove", handler: hb }]),
    );

    a.getContainer().dispatchEvent(new Event("pointermove", { bubbles: true }));

    // The pointer is over map A: only A's drag/crop handler may see it.
    expect([ha.mock.calls.length, hb.mock.calls.length]).toEqual([1, 0]);
  });

  it("falls back to the most recently activated map when unattributed", async () => {
    const { ensureInteraction } = await import("#core/interaction/index.js");
    const a = makeMap();
    const b = makeMap();
    const ha = vi.fn();
    const hb = vi.fn();
    cleanups.push(
      ensureInteraction(a).register("A", [{ event: "pointerup", handler: ha }]),
    );
    cleanups.push(
      ensureInteraction(b).register("B", [{ event: "pointerup", handler: hb }]),
    );

    document.dispatchEvent(new Event("pointerup", { bubbles: true }));

    // No map owns the target or the focus: the LIFO activation order decides,
    // instead of both maps acting on the same pointer event.
    expect([ha.mock.calls.length, hb.mock.calls.length]).toEqual([0, 1]);
  });

  it("broadcasts an observer event to every map", async () => {
    const { ensureInteraction } = await import("#core/interaction/index.js");
    const a = makeMap();
    const b = makeMap();
    const ha = vi.fn();
    const hb = vi.fn();
    cleanups.push(
      ensureInteraction(a).register("A", [
        { event: "mousedown", preventDefault: false, handler: ha },
      ]),
    );
    cleanups.push(
      ensureInteraction(b).register("B", [
        { event: "mousedown", preventDefault: false, handler: hb },
      ]),
    );

    document.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));

    // Observers never claim the event, so one map's panel cursor must not
    // starve the other map's observer.
    expect([ha.mock.calls.length, hb.mock.calls.length]).toEqual([1, 1]);
  });

  it("keeps an action event to exactly one map", async () => {
    const { ensureInteraction } = await import("#core/interaction/index.js");
    const a = makeMap();
    const b = makeMap();
    const ha = vi.fn();
    const hb = vi.fn();
    cleanups.push(
      ensureInteraction(a).register("A", [{ event: "mousedown", handler: ha }]),
    );
    cleanups.push(
      ensureInteraction(b).register("B", [{ event: "mousedown", handler: hb }]),
    );

    document.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));

    expect(ha.mock.calls.length + hb.mock.calls.length).toBe(1);
  });

  it("keeps a low-priority observer as a fallback behind an action", async () => {
    const { ensureInteraction } = await import("#core/interaction/index.js");
    const a = makeMap();
    const b = makeMap();
    const observer = vi.fn();
    const action = vi.fn();
    // The pseudo-fullscreen Escape observer: it must not exit fullscreen on the
    // same press that a panel action keeps ("the panel keeps the first press").
    cleanups.push(
      ensureInteraction(a).register("A", [
        { key: "Escape", priority: -1, preventDefault: false, handler: observer },
      ]),
    );
    cleanups.push(
      ensureInteraction(b).register("B", [{ key: "Escape", handler: action }]),
    );

    pressEscape();

    expect(action).toHaveBeenCalledTimes(1);
    expect(observer).not.toHaveBeenCalled();
  });
});

describe("entry retirement and candidate collection edges", () => {
  it("retires once even when the handler already tore its registration down", async () => {
    const { ensureInteraction } = await import("#core/interaction/index.js");
    const map = makeMap();
    const im = ensureInteraction(map);
    // A handler is allowed to unregister itself. The one-shot wrapper must
    // then find the entry already gone instead of detaching it twice.
    const handler = vi.fn(() => im.unregisterAllInstances("Once"));
    im.register("Once", [{ key: "Enter", once: true, handler }]);

    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );

    expect(handler).toHaveBeenCalledTimes(1);
    expect(im["shortcuts"]).toHaveLength(0);
  });

  it("skips element-bound entries when collecting document candidates", async () => {
    const { ensureInteraction } = await import("#core/interaction/index.js");
    const map = makeMap();
    const el = document.createElement("input");
    document.body.appendChild(el);
    const elementHandler = vi.fn();
    const documentHandler = vi.fn();
    cleanups.push(
      ensureInteraction(map).register("Mixed", [
        { key: "Enter", element: el, handler: elementHandler },
        { key: "Enter", handler: documentHandler },
      ]),
    );

    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );

    // The element entry is delivered by its own listener, never by the hub.
    expect(elementHandler).not.toHaveBeenCalled();
    expect(documentHandler).toHaveBeenCalledTimes(1);
  });

  it("treats a map without a container as unattributed but still dispatches", async () => {
    const { ensureInteraction } = await import("#core/interaction/index.js");
    // A partial map double: the manager only needs the events it subscribes to.
    const map: any = {
      foliplus: {},
      on: vi.fn(),
      off: vi.fn(),
      getContainer: vi.fn(() => undefined),
    };
    maps.push(map);
    const handler = vi.fn();
    cleanups.push(
      ensureInteraction(map).register("NoContainer", [{ key: "Escape", handler }]),
    );

    pressEscape();

    expect(handler).toHaveBeenCalledTimes(1);
  });
});
