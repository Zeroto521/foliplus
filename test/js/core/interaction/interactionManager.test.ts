// Multi-map Escape semantics for the interaction manager.
//
// These tests are the kill tests for the page-level Escape contract:
// one keydown is consumed by exactly one handler, and the winner is
// deterministic (priority -> container specificity -> map attribution ->
// activation order), never map registration order.
//
// The `it.fails` cases assert the TARGET behaviour while the per-map
// fan-out still exists. They keep CI green only as long as the bug is
// real: the moment a fix lands they start passing unexpectedly and must be
// flipped to `it` in the same PR. Do not delete them; flip them.
import { afterEach, describe, expect, it, vi } from "vitest";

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
  it.fails("T1: two maps, one Escape -> exactly one handler runs", async () => {
    const { ensureInteraction } = await import("#core/interaction/index.js");
    const a = makeMap();
    const b = makeMap();
    const ha = vi.fn();
    const hb = vi.fn();
    cleanups.push(ensureInteraction(a).register("A", [{ key: "Escape", handler: ha }]));
    cleanups.push(ensureInteraction(b).register("B", [{ key: "Escape", handler: hb }]));

    pressEscape();

    // The winner is pinned by T2/T3/T4; this case only pins the budget.
    // Current behaviour: both managers hear the document event -> 2.
    expect(ha.mock.calls.length + hb.mock.calls.length).toBe(1);
  });

  it.fails(
    "T2: focus inside map B -> B wins regardless of registration order",
    async () => {
      const { ensureInteraction } = await import("#core/interaction/index.js");
      const a = makeMap();
      const b = makeMap();
      const ha = vi.fn();
      const hb = vi.fn();
      cleanups.push(
        ensureInteraction(a).register("A", [{ key: "Escape", handler: ha }]),
      );
      cleanups.push(
        ensureInteraction(b).register("B", [{ key: "Escape", handler: hb }]),
      );
      focusInside(b.getContainer());

      pressEscape();

      expect([ha.mock.calls.length, hb.mock.calls.length]).toEqual([0, 1]);
    },
  );

  it.fails("T2b: reversed focus -> A wins even though B registered later", async () => {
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

  it.fails(
    "T3: no focus, both active -> most recently activated wins (LIFO)",
    async () => {
      const { ensureInteraction } = await import("#core/interaction/index.js");
      const a = makeMap();
      const b = makeMap();
      const ha = vi.fn();
      const hb = vi.fn();
      cleanups.push(
        ensureInteraction(a).register("A", [{ key: "Escape", handler: ha }]),
      );
      cleanups.push(
        ensureInteraction(b).register("B", [{ key: "Escape", handler: hb }]),
      );

      pressEscape();

      expect([ha.mock.calls.length, hb.mock.calls.length]).toEqual([0, 1]);
    },
  );

  it.fails(
    "T4: container-bound panel in A beats document-bound B when focus is in A",
    async () => {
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
      cleanups.push(
        ensureInteraction(b).register("B", [{ key: "Escape", handler: hb }]),
      );
      focusInside(panel);

      pressEscape();

      expect([ha.mock.calls.length, hb.mock.calls.length]).toEqual([1, 0]);
    },
  );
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
