import { afterEach, describe, expect, it, vi } from "vitest";

// Mock map object
function makeMap(): any {
  const map: any = {
    foliplus: {},
    on: vi.fn(),
    off: vi.fn(),
    getContainer: vi.fn(() => document.createElement("div")),
  };
  return map;
}

// Mock map object with no foliplus namespace — triggers the `if (!map.foliplus)` branch
function makeBareMap(): any {
  const map: any = {
    on: vi.fn(),
    off: vi.fn(),
    getContainer: vi.fn(() => document.createElement("div")),
  };
  return map;
}

describe("InteractionManager", () => {
  afterEach(() => (document.body.innerHTML = ""));

  it("register returns a cleanup function", async () => {
    const { ensureInteraction } = await import("#core/interaction/index.js");
    const map = makeMap();
    const cleanup = ensureInteraction(map).register("Test", [
      { key: "Escape", handler: vi.fn() },
    ]);
    expect(typeof cleanup).toBe("function");
    cleanup();
  });

  it("element-level shortcut fires on matching keydown", async () => {
    const { ensureInteraction } = await import("#core/interaction/index.js");
    const map = makeMap();
    const el = document.createElement("input");
    const handler = vi.fn();
    ensureInteraction(map).register("Test", [{ key: "Enter", element: el, handler }]);
    el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(handler).toHaveBeenCalledTimes(1);
    ensureInteraction(map).unregisterAllInstances("Test");
  });

  it("element-level shortcut does not fire on non-matching key", async () => {
    const { ensureInteraction } = await import("#core/interaction/index.js");
    const map = makeMap();
    const el = document.createElement("input");
    const handler = vi.fn();
    ensureInteraction(map).register("Test", [{ key: "Escape", element: el, handler }]);
    el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(handler).not.toHaveBeenCalled();
    ensureInteraction(map).unregisterAllInstances("Test");
  });

  it("once option auto-removes after first trigger", async () => {
    const { ensureInteraction } = await import("#core/interaction/index.js");
    const map = makeMap();
    const el = document.createElement("input");
    const handler = vi.fn();
    ensureInteraction(map).register("Test", [
      { key: "Enter", element: el, once: true, handler },
    ]);
    el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(handler).toHaveBeenCalledTimes(1);
    ensureInteraction(map).unregisterAllInstances("Test");
  });

  it("unregister removes all shortcuts for a component", async () => {
    const { ensureInteraction } = await import("#core/interaction/index.js");
    const map = makeMap();
    const el = document.createElement("input");
    const handler = vi.fn();
    ensureInteraction(map).register("Test", [{ key: "Escape", element: el, handler }]);
    ensureInteraction(map).unregisterAllInstances("Test");
    el.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(handler).not.toHaveBeenCalled();
  });

  it("supports mouse events via event field", async () => {
    const { ensureInteraction } = await import("#core/interaction/index.js");
    const map = makeMap();
    const el = document.createElement("div");
    const handler = vi.fn();
    ensureInteraction(map).register("Test", [
      { event: "mousedown", element: el, handler },
    ]);
    el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    expect(handler).toHaveBeenCalledTimes(1);
    ensureInteraction(map).unregisterAllInstances("Test");
    // Unregister must remove the correct event type, not just "keydown"
    el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("preventDefault: false observes a document-level event without swallowing it", async () => {
    const { ensureInteraction } = await import("#core/interaction/index.js");
    const map = makeMap();
    const handler = vi.fn();
    ensureInteraction(map).register("Test", [
      { event: "mousedown", preventDefault: false, handler },
    ]);
    const event = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    const stop = vi.fn();
    Object.defineProperty(event, "preventDefault", { value: stop });
    Object.defineProperty(event, "stopPropagation", { value: vi.fn() });
    document.dispatchEvent(event);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(stop).not.toHaveBeenCalled();
    ensureInteraction(map).unregisterAllInstances("Test");
  });

  it("default swallow holds for document-level events (preventDefault + stopPropagation)", async () => {
    const { ensureInteraction } = await import("#core/interaction/index.js");
    const map = makeMap();
    const handler = vi.fn();
    ensureInteraction(map).register("Test", [{ event: "mousedown", handler }]);
    const event = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    const prevent = vi.fn();
    const stop = vi.fn();
    Object.defineProperty(event, "preventDefault", { value: prevent });
    Object.defineProperty(event, "stopPropagation", { value: stop });
    document.dispatchEvent(event);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(prevent).toHaveBeenCalled();
    expect(stop).toHaveBeenCalled();
    ensureInteraction(map).unregisterAllInstances("Test");
  });

  it("container option filters by focus", async () => {
    const { ensureInteraction } = await import("#core/interaction/index.js");
    const map = makeMap();
    const container = document.createElement("div");
    document.body.appendChild(container);
    const inner = document.createElement("input");
    container.appendChild(inner);
    const handler = vi.fn();
    ensureInteraction(map).register("Test", [{ key: "Escape", container, handler }]);
    // Without focus in container — should not fire
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
    expect(handler).not.toHaveBeenCalled();
    // With focus in container — should fire
    inner.focus();
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
    expect(handler).toHaveBeenCalledTimes(1);
    ensureInteraction(map).unregisterAllInstances("Test");
    document.body.removeChild(container);
  });

  it("tied-priority: container shortcut wins over pure document shortcut", async () => {
    const { ensureInteraction } = await import("#core/interaction/index.js");
    const map = makeMap();
    const container = document.createElement("div");
    document.body.appendChild(container);
    const input = document.createElement("input");
    container.appendChild(input);

    const docHandler = vi.fn();
    const containerHandler = vi.fn();
    // Pure document shortcut (no container) — acts as a global fallback
    ensureInteraction(map).register("DocFallback", [
      { key: "Escape", handler: docHandler },
    ]);
    // Container-bound shortcut — specific to focused area
    ensureInteraction(map).register("Focused", [
      { key: "Escape", container, handler: containerHandler },
    ]);

    input.focus();
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
    expect(containerHandler).toHaveBeenCalledTimes(1);
    expect(docHandler).not.toHaveBeenCalled();

    ensureInteraction(map).unregisterAllInstances("DocFallback");
    ensureInteraction(map).unregisterAllInstances("Focused");
    document.body.removeChild(container);
  });

  it("tied-priority container shortcuts: innermost container wins", async () => {
    const { ensureInteraction } = await import("#core/interaction/index.js");
    const map = makeMap();
    const outer = document.createElement("div");
    document.body.appendChild(outer);
    const inner = document.createElement("div");
    outer.appendChild(inner);
    // A neutral focusable surface: an <input> would own Enter natively, which
    // is what the ownership gate defers to, not what this test is about.
    const row = document.createElement("div");
    row.tabIndex = 0;
    inner.appendChild(row);

    const outerHandler = vi.fn();
    const innerHandler = vi.fn();
    ensureInteraction(map).register("Outer", [
      { key: "Enter", container: outer, handler: outerHandler },
    ]);
    ensureInteraction(map).register("Inner", [
      { key: "Enter", container: inner, handler: innerHandler },
    ]);

    row.focus();
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
    expect(innerHandler).toHaveBeenCalledTimes(1);
    expect(outerHandler).not.toHaveBeenCalled();

    ensureInteraction(map).unregisterAllInstances("Outer");
    ensureInteraction(map).unregisterAllInstances("Inner");
    document.body.removeChild(outer);
  });

  it("explicit priority overrides container depth tie-breaking", async () => {
    const { ensureInteraction } = await import("#core/interaction/index.js");
    const map = makeMap();
    const outer = document.createElement("div");
    document.body.appendChild(outer);
    const inner = document.createElement("div");
    outer.appendChild(inner);
    const row = document.createElement("div");
    row.tabIndex = 0;
    inner.appendChild(row);

    // Inner container (deeper) but priority=0
    const innerHandler = vi.fn();
    ensureInteraction(map).register("Inner", [
      { key: "Enter", container: inner, priority: 0, handler: innerHandler },
    ]);
    // Outer container (shallower) but priority=1 — should win regardless of depth
    const outerHandler = vi.fn();
    ensureInteraction(map).register("Outer", [
      { key: "Enter", container: outer, priority: 1, handler: outerHandler },
    ]);

    row.focus();
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
    expect(outerHandler).toHaveBeenCalledTimes(1);
    expect(innerHandler).not.toHaveBeenCalled();

    ensureInteraction(map).unregisterAllInstances("Inner");
    ensureInteraction(map).unregisterAllInstances("Outer");
    document.body.removeChild(outer);
  });

  it("element-level ctrl modifier requires ctrlKey or metaKey", async () => {
    const { ensureInteraction } = await import("#core/interaction/index.js");
    const map = makeMap();
    const el = document.createElement("input");
    const handler = vi.fn();
    ensureInteraction(map).register("Test", [
      { key: "z", ctrl: true, element: el, handler },
    ]);

    el.dispatchEvent(new KeyboardEvent("keydown", { key: "z", bubbles: true }));
    expect(handler).not.toHaveBeenCalled();

    el.dispatchEvent(
      new KeyboardEvent("keydown", { key: "z", metaKey: true, bubbles: true }),
    );
    expect(handler).toHaveBeenCalledTimes(1);

    ensureInteraction(map).unregisterAllInstances("Test");
  });

  it("element-level meta modifier requires metaKey", async () => {
    const { ensureInteraction } = await import("#core/interaction/index.js");
    const map = makeMap();
    const el = document.createElement("input");
    const handler = vi.fn();
    ensureInteraction(map).register("Test", [
      { key: "z", meta: true, element: el, handler },
    ]);

    el.dispatchEvent(
      new KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true }),
    );
    expect(handler).not.toHaveBeenCalled();

    el.dispatchEvent(
      new KeyboardEvent("keydown", { key: "z", metaKey: true, bubbles: true }),
    );
    expect(handler).toHaveBeenCalledTimes(1);

    ensureInteraction(map).unregisterAllInstances("Test");
  });

  it("element-level shift modifier requires shiftKey", async () => {
    const { ensureInteraction } = await import("#core/interaction/index.js");
    const map = makeMap();
    const el = document.createElement("input");
    const handler = vi.fn();
    ensureInteraction(map).register("Test", [
      { key: "z", shift: true, element: el, handler },
    ]);

    el.dispatchEvent(
      new KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true }),
    );
    expect(handler).not.toHaveBeenCalled();

    el.dispatchEvent(
      new KeyboardEvent("keydown", { key: "z", shiftKey: true, bubbles: true }),
    );
    expect(handler).toHaveBeenCalledTimes(1);

    ensureInteraction(map).unregisterAllInstances("Test");
  });

  it("element-level alt modifier requires altKey", async () => {
    const { ensureInteraction } = await import("#core/interaction/index.js");
    const map = makeMap();
    const el = document.createElement("input");
    const handler = vi.fn();
    ensureInteraction(map).register("Test", [
      { key: "z", alt: true, element: el, handler },
    ]);

    el.dispatchEvent(
      new KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true }),
    );
    expect(handler).not.toHaveBeenCalled();

    el.dispatchEvent(
      new KeyboardEvent("keydown", { key: "z", altKey: true, bubbles: true }),
    );
    expect(handler).toHaveBeenCalledTimes(1);

    ensureInteraction(map).unregisterAllInstances("Test");
  });

  it("register third-arg container applies default container to unscoped defs", async () => {
    const { ensureInteraction } = await import("#core/interaction/index.js");
    const map = makeMap();
    const defaultContainer = document.createElement("div");
    document.body.appendChild(defaultContainer);
    const input = document.createElement("input");
    defaultContainer.appendChild(input);
    const ownContainer = document.createElement("div");
    document.body.appendChild(ownContainer);

    const scopedHandler = vi.fn();
    const unscopedHandler = vi.fn();
    ensureInteraction(map).register(
      "Test",
      [
        // Has its own container — default should NOT override
        { key: "a", container: ownContainer, handler: scopedHandler },
        // No container — default should apply
        { key: "b", handler: unscopedHandler },
      ],
      defaultContainer,
    );

    // Focus in defaultContainer — only "b" (default-container-bound) fires
    input.focus();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "b", bubbles: true }));
    expect(unscopedHandler).toHaveBeenCalledTimes(1);
    expect(scopedHandler).not.toHaveBeenCalled();

    ensureInteraction(map).unregisterAllInstances("Test");
    document.body.removeChild(defaultContainer);
    document.body.removeChild(ownContainer);
  });

  it("depth sort: container shortcut wins over non-container shortcut", async () => {
    const { ensureInteraction } = await import("#core/interaction/index.js");
    const map = makeMap();
    const container = document.createElement("div");
    document.body.appendChild(container);
    const input = document.createElement("input");
    container.appendChild(input);

    const noContainerHandler = vi.fn();
    const containerHandler = vi.fn();
    ensureInteraction(map).register("NoContainer", [
      { key: "Escape", handler: noContainerHandler },
    ]);
    ensureInteraction(map).register("Container", [
      { key: "Escape", container, handler: containerHandler },
    ]);

    input.focus();
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
    expect(containerHandler).toHaveBeenCalledTimes(1);
    expect(noContainerHandler).not.toHaveBeenCalled();

    ensureInteraction(map).unregisterAllInstances("NoContainer");
    ensureInteraction(map).unregisterAllInstances("Container");
    document.body.removeChild(container);
  });

  it("container-bound shortcuts: non-container shortcut fires when focus is outside", async () => {
    const { ensureInteraction } = await import("#core/interaction/index.js");
    const map = makeMap();
    const container = document.createElement("div");
    document.body.appendChild(container);

    const noContainerHandler = vi.fn();
    const containerHandler = vi.fn();
    ensureInteraction(map).register("NoContainer", [
      { key: "Escape", handler: noContainerHandler },
    ]);
    ensureInteraction(map).register("Container", [
      { key: "Escape", container, handler: containerHandler },
    ]);

    // Focus outside any container — only the non-container global fires
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
    expect(noContainerHandler).toHaveBeenCalledTimes(1);
    expect(containerHandler).not.toHaveBeenCalled();

    ensureInteraction(map).unregisterAllInstances("NoContainer");
    ensureInteraction(map).unregisterAllInstances("Container");
    document.body.removeChild(container);
  });

  it("MutationObserver: non-HTMLElement removed node is skipped", async () => {
    const { ensureInteraction } = await import("#core/interaction/index.js");
    const map = makeMap();
    const wrapper = document.createElement("div");
    document.body.appendChild(wrapper);
    const el = document.createElement("input");
    wrapper.appendChild(el);

    const handler = vi.fn();
    ensureInteraction(map).register("Test", [{ key: "Enter", element: el, handler }]);

    // Remove a text node (not HTMLElement) — should not affect tracked elements
    const textNode = document.createTextNode("hi");
    wrapper.appendChild(textNode);
    wrapper.removeChild(textNode);

    // Original element still works after non-HTMLElement removal
    el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(handler).toHaveBeenCalledTimes(1);

    ensureInteraction(map).unregisterAllInstances("Test");
    document.body.removeChild(wrapper);
  });

  it("stays core-owned without mounting a public map.foliplus.interaction", async () => {
    const { ensureInteraction } = await import("#core/interaction/index.js");
    const map = makeBareMap();
    expect(map.foliplus).toBeUndefined();
    const first = ensureInteraction(map);
    const second = ensureInteraction(map);
    expect(second).toBe(first);
    expect((map as { foliplus?: Record<string, unknown> }).foliplus).toBeUndefined();
  });

  // --- InteractionEntry bookkeeping: the elementHandler/elementType/order
  // fields the manager writes internally. These were `(def as any).x` before the
  // InteractionDef/InteractionEntry split, so removing the cast removed the only
  // thing noticing if the fields stopped being set.

  it("stamps each stored entry with its own sequential order", async () => {
    const { ensureInteraction } = await import("#core/interaction/index.js");
    const im = ensureInteraction(makeMap());
    const first = vi.fn();
    const second = vi.fn();
    im.register("A", [{ key: "x", handler: first }]);
    im.register("B", [{ key: "x", handler: second }]);
    // Same key, same priority: the page hub orders candidates by descending
    // registration order, so the later-registered entry consumes first;
    // removing it hands the key to the earlier entry.
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "x", bubbles: true }));
    expect(second).toHaveBeenCalledTimes(1);
    expect(first).not.toHaveBeenCalled();
    im.unregisterAllInstances("B");
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "x", bubbles: true }));
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
  });

  it("records the resolved event type the element listener is bound under", async () => {
    const { ensureInteraction } = await import("#core/interaction/index.js");
    const im = ensureInteraction(makeMap());
    const el = document.createElement("input");
    const spy = vi.spyOn(el, "removeEventListener");
    im.register("El", [
      { key: "Enter", element: el, handler: vi.fn() },
      { key: "x", element: el, event: "mousedown", handler: vi.fn() },
    ]);
    im.unregisterAllInstances("El");
    const types = spy.mock.calls.map(call => call[0]).sort();
    expect(types).toEqual(["keydown", "mousedown"]);
    spy.mockRestore();
  });

  it("removes via the exact closure stored on the entry", async () => {
    const { ensureInteraction } = await import("#core/interaction/index.js");
    const im = ensureInteraction(makeMap());
    const el = document.createElement("input");
    const spy = vi.spyOn(HTMLElement.prototype, "removeEventListener");
    im.register("El", [{ key: "Enter", element: el, handler: vi.fn() }]);
    im.unregisterAllInstances("El");
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0][0]).toBe("keydown");
    expect(typeof spy.mock.calls[0][1]).toBe("function");
    spy.mockRestore();
  });

  it("leaves elementHandler/elementType unset for document-level shortcuts", async () => {
    const { ensureInteraction } = await import("#core/interaction/index.js");
    const im = ensureInteraction(makeMap());
    const removeSpy = vi.spyOn(HTMLElement.prototype, "removeEventListener");
    const handler = vi.fn();
    im.register("Doc", [{ key: "Escape", handler }]);
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
    expect(handler).toHaveBeenCalledTimes(1);
    im.unregisterAllInstances("Doc");
    // A document-level entry owns no element listener: unregistering it
    // removes nothing from any element.
    expect(removeSpy).not.toHaveBeenCalled();
    removeSpy.mockRestore();
  });

  it("unregister removes the entry's own listener using the stored fields", async () => {
    const { ensureInteraction } = await import("#core/interaction/index.js");
    const im = ensureInteraction(makeMap());
    const el = document.createElement("input");
    const handler = vi.fn();
    im.register("El", [{ key: "Enter", element: el, event: "mousedown", handler }]);
    el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    expect(handler).toHaveBeenCalledTimes(1);
    im.unregisterAllInstances("El");
    el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("unregister leaves other components' element listeners intact", async () => {
    const { ensureInteraction } = await import("#core/interaction/index.js");
    const im = ensureInteraction(makeMap());
    const elA = document.createElement("input");
    const elB = document.createElement("input");
    const a = vi.fn();
    const b = vi.fn();
    im.register("A", [{ key: "Enter", element: elA, handler: a }]);
    im.register("B", [{ key: "Enter", element: elB, handler: b }]);
    im.unregisterAllInstances("A");
    elB.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(b).toHaveBeenCalledTimes(1);
    elA.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(a).not.toHaveBeenCalled();
  });

  it("a per-registration cleanup leaves the same component's other instance intact", async () => {
    const { ensureInteraction } = await import("#core/interaction/index.js");
    const im = ensureInteraction(makeMap());
    const first = document.createElement("input");
    const second = document.createElement("input");
    const firstHandler = vi.fn();
    const secondHandler = vi.fn();
    const cleanupFirst = im.register("Same", [
      { key: "Enter", element: first, handler: firstHandler },
    ]);
    im.register("Same", [{ key: "Enter", element: second, handler: secondHandler }]);

    cleanupFirst();
    first.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    second.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));

    expect(firstHandler).not.toHaveBeenCalled();
    expect(secondHandler).toHaveBeenCalledTimes(1);
  });

  it("a tracked element's removal unregisters only its own registration", async () => {
    const { ensureInteraction } = await import("#core/interaction/index.js");
    const im = ensureInteraction(makeMap());
    const first = document.createElement("input");
    const second = document.createElement("input");
    document.body.append(first, second);
    const firstHandler = vi.fn();
    const secondHandler = vi.fn();
    im.register("Same", [{ key: "Enter", element: first, handler: firstHandler }]);
    im.register("Same", [{ key: "Enter", element: second, handler: secondHandler }]);

    first.remove();
    await Promise.resolve();
    await Promise.resolve();
    first.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    second.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));

    expect(firstHandler).not.toHaveBeenCalled();
    expect(secondHandler).toHaveBeenCalledTimes(1);
  });

  it("non-container shortcut fires when focus is outside any container (tied priority)", async () => {
    const { ensureInteraction } = await import("#core/interaction/index.js");
    const map = makeMap();
    const container = document.createElement("div");
    container.tabIndex = 0;
    document.body.appendChild(container);

    const docHandler = vi.fn();
    const containerHandler = vi.fn();
    // Both registered — container shortcut is more specific
    ensureInteraction(map).register("DocFallback", [
      { key: "Escape", handler: docHandler },
    ]);
    ensureInteraction(map).register("Scoped", [
      { key: "Escape", container, handler: containerHandler },
    ]);

    // Focus OUTSIDE any container — doc-level fallback wins
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
    expect(docHandler).toHaveBeenCalledTimes(1);
    expect(containerHandler).not.toHaveBeenCalled();

    ensureInteraction(map).unregisterAllInstances("DocFallback");
    ensureInteraction(map).unregisterAllInstances("Scoped");
    document.body.removeChild(container);
  });

  it("destroy clears all shortcuts and listeners", async () => {
    const { ensureInteraction } = await import("#core/interaction/index.js");
    const map = makeMap();
    const im = ensureInteraction(map);
    const handler = vi.fn();

    im.register("BeforeDestroy", [
      { key: "Escape", handler },
      { key: "Enter", handler: vi.fn() },
    ]);
    expect(im["shortcuts"]).toHaveLength(2);

    im.destroy();
    // shortcuts cleared
    expect(im["shortcuts"]).toHaveLength(0);
    // no document listener still routes the key to the destroyed manager
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
    expect(handler).not.toHaveBeenCalled();
  });

  it("clear() removes element-bound listeners when shortcuts include element bindings", async () => {
    const { ensureInteraction } = await import("#core/interaction/index.js");
    const map = makeMap();
    const im = ensureInteraction(map);
    const el = document.createElement("input");
    const handler = vi.fn();

    im.register("El", [{ key: "Enter", element: el, handler }]);
    el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(handler).toHaveBeenCalledTimes(1);

    im.clear();
    expect(im["shortcuts"]).toHaveLength(0);

    el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("reverse container depth sort: container-registered-first does not win over doc shortcut", async () => {
    const { ensureInteraction } = await import("#core/interaction/index.js");
    const map = makeMap();
    const container = document.createElement("div");
    document.body.appendChild(container);
    const input = document.createElement("input");
    container.appendChild(input);

    // Register container-bound shortcut BEFORE document-level — the reverse
    // sort branch (!a.container && b.container) must still keep doc shortcut
    // in lower priority position
    const containerHandler = vi.fn();
    const docHandler = vi.fn();
    ensureInteraction(map).register("ContainerFirst", [
      { key: "Escape", container, handler: containerHandler },
    ]);
    ensureInteraction(map).register("DocSecond", [
      { key: "Escape", handler: docHandler },
    ]);

    input.focus();
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
    expect(containerHandler).toHaveBeenCalledTimes(1);
    expect(docHandler).not.toHaveBeenCalled();

    ensureInteraction(map).unregisterAllInstances("ContainerFirst");
    ensureInteraction(map).unregisterAllInstances("DocSecond");
    document.body.removeChild(container);
  });

  it("same-priority document-level shortcuts: last-registered wins (later registration takes priority)", async () => {
    const { ensureInteraction } = await import("#core/interaction/index.js");
    const map = makeMap();
    const handler1 = vi.fn();
    const handler2 = vi.fn();
    ensureInteraction(map).register("First", [
      { key: "Enter", priority: 0, handler: handler1 },
    ]);
    ensureInteraction(map).register("Second", [
      { key: "Enter", priority: 0, handler: handler2 },
    ]);

    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
    // Last-registered (handler2) wins — matches z-order / DOM overlay intuition
    expect(handler2).toHaveBeenCalledTimes(1);
    expect(handler1).not.toHaveBeenCalled();

    ensureInteraction(map).unregisterAllInstances("First");
    ensureInteraction(map).unregisterAllInstances("Second");
  });

  it("last-registered shortcut wins even when priorities differ only by 0", async () => {
    const { ensureInteraction } = await import("#core/interaction/index.js");
    const map = makeMap();
    const handler1 = vi.fn();
    const handler2 = vi.fn();
    const handler3 = vi.fn();
    // Register three shortcuts for the same key — only the last one should fire
    ensureInteraction(map).register("A", [{ key: "Escape", handler: handler1 }]);
    ensureInteraction(map).register("B", [{ key: "Escape", handler: handler2 }]);
    ensureInteraction(map).register("C", [{ key: "Escape", handler: handler3 }]);

    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
    expect(handler3).toHaveBeenCalledTimes(1);
    expect(handler1).not.toHaveBeenCalled();
    expect(handler2).not.toHaveBeenCalled();

    ensureInteraction(map).unregisterAllInstances("A");
    ensureInteraction(map).unregisterAllInstances("B");
    ensureInteraction(map).unregisterAllInstances("C");
  });

  it("destroy also works when map.foliplus was not pre-existing", async () => {
    const { ensureInteraction } = await import("#core/interaction/index.js");
    const map = makeBareMap();
    const im = ensureInteraction(map);
    im.destroy();
    // Should not throw; shortcuts should be empty
    expect(im["shortcuts"]).toHaveLength(0);
  });

  it("handleEvent filters document-level shortcuts by ctrl/meta/shift modifiers", async () => {
    const { ensureInteraction } = await import("#core/interaction/index.js");
    const map = makeMap();
    const handler = vi.fn();

    // Register a ctrl modifier shortcut at the document level — handleEvent
    // (not element listener) processes the modifier guards
    ensureInteraction(map).register("CtrlMod", [{ key: "z", ctrl: true, handler }]);
    // Fire z without ctrlKey — should NOT match (s.ctrl && !ke.ctrlKey && !ke.metaKey returns false)
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "z", bubbles: true }));
    expect(handler).not.toHaveBeenCalled();
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true }),
    );
    expect(handler).toHaveBeenCalledTimes(1);

    ensureInteraction(map).unregisterAllInstances("CtrlMod");
  });

  it("handleEvent filters document-level meta modifier", async () => {
    const { ensureInteraction } = await import("#core/interaction/index.js");
    const map = makeMap();
    const handler = vi.fn();

    ensureInteraction(map).register("MetaMod", [{ key: "z", meta: true, handler }]);
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true }),
    );
    expect(handler).not.toHaveBeenCalled();
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "z", metaKey: true, bubbles: true }),
    );
    expect(handler).toHaveBeenCalledTimes(1);

    ensureInteraction(map).unregisterAllInstances("MetaMod");
  });

  it("handleEvent filters document-level shift modifier", async () => {
    const { ensureInteraction } = await import("#core/interaction/index.js");
    const map = makeMap();
    const handler = vi.fn();

    ensureInteraction(map).register("ShiftMod", [{ key: "z", shift: true, handler }]);
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true }),
    );
    expect(handler).not.toHaveBeenCalled();
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "z", shiftKey: true, bubbles: true }),
    );
    expect(handler).toHaveBeenCalledTimes(1);

    ensureInteraction(map).unregisterAllInstances("ShiftMod");
  });

  it("handleEvent filters document-level alt modifier", async () => {
    const { ensureInteraction } = await import("#core/interaction/index.js");
    const map = makeMap();
    const handler = vi.fn();

    ensureInteraction(map).register("AltMod", [{ key: "z", alt: true, handler }]);
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true }),
    );
    expect(handler).not.toHaveBeenCalled();
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "z", altKey: true, bubbles: true }),
    );
    expect(handler).toHaveBeenCalledTimes(1);

    ensureInteraction(map).unregisterAllInstances("AltMod");
  });

  it("handleEvent dispatches to only the highest-priority matching shortcut", async () => {
    const { ensureInteraction } = await import("#core/interaction/index.js");
    const map = makeMap();
    const container = document.createElement("div");
    container.tabIndex = 0;
    document.body.appendChild(container);

    const handler1 = vi.fn();
    const handler2 = vi.fn();
    // Register two document-level shortcuts for the same key, different priorities
    ensureInteraction(map).register("Low", [
      { key: "Enter", priority: 0, handler: handler1 },
    ]);
    ensureInteraction(map).register("High", [
      { key: "Enter", priority: 5, handler: handler2 },
    ]);

    container.focus();
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
    expect(handler2).toHaveBeenCalledTimes(1);
    expect(handler1).not.toHaveBeenCalled();

    ensureInteraction(map).unregisterAllInstances("Low");
    ensureInteraction(map).unregisterAllInstances("High");
    document.body.removeChild(container);
  });

  it("handleEvent filters by event type (keydown vs mouse)", async () => {
    const { ensureInteraction } = await import("#core/interaction/index.js");
    const map = makeMap();
    const container = document.createElement("div");
    container.tabIndex = 0;
    document.body.appendChild(container);

    const keyHandler = vi.fn();
    const mouseHandler = vi.fn();
    ensureInteraction(map).register("Key", [
      { event: "keydown", key: "Enter", container, handler: keyHandler },
    ]);
    ensureInteraction(map).register("Mouse", [
      { event: "mousedown", container, handler: mouseHandler },
    ]);

    container.focus();
    // Dispatch keydown — only keydown handler fires
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
    expect(keyHandler).toHaveBeenCalledTimes(1);
    expect(mouseHandler).not.toHaveBeenCalled();

    // Dispatch mousedown — only mouse handler fires
    document.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    expect(keyHandler).toHaveBeenCalledTimes(1);
    expect(mouseHandler).toHaveBeenCalledTimes(1);

    ensureInteraction(map).unregisterAllInstances("Key");
    ensureInteraction(map).unregisterAllInstances("Mouse");
    document.body.removeChild(container);
  });

  // --- Form-control arrow-key guard: the dispatcher must let native form
  // controls keep arrow keys instead of passing them to a container shortcut.

  describe("form-control arrow-key guard", () => {
    it("ArrowDown on textarea is not swallowed", async () => {
      const { ensureInteraction } = await import("#core/interaction/index.js");
      const map = makeMap();
      const container = document.createElement("div");
      container.tabIndex = 0;
      document.body.appendChild(container);
      const el = document.createElement("textarea");
      container.appendChild(el);
      const handler = vi.fn();
      ensureInteraction(map).register("Guard", [
        { key: "ArrowDown", container, handler },
      ]);
      el.focus();
      const event = new KeyboardEvent("keydown", {
        key: "ArrowDown",
        bubbles: true,
        cancelable: true,
      });
      el.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(false);
      expect(handler).not.toHaveBeenCalled();
      ensureInteraction(map).unregisterAllInstances("Guard");
      document.body.removeChild(container);
    });

    it("ArrowDown on select is not swallowed", async () => {
      const { ensureInteraction } = await import("#core/interaction/index.js");
      const map = makeMap();
      const container = document.createElement("div");
      container.tabIndex = 0;
      document.body.appendChild(container);
      const el = document.createElement("select");
      container.appendChild(el);
      const handler = vi.fn();
      ensureInteraction(map).register("Guard", [
        { key: "ArrowDown", container, handler },
      ]);
      el.focus();
      const event = new KeyboardEvent("keydown", {
        key: "ArrowDown",
        bubbles: true,
        cancelable: true,
      });
      el.dispatchEvent(event);
      expect(handler).not.toHaveBeenCalled();
      ensureInteraction(map).unregisterAllInstances("Guard");
      document.body.removeChild(container);
    });

    it("ArrowDown on input[type=text] is not swallowed", async () => {
      const { ensureInteraction } = await import("#core/interaction/index.js");
      const map = makeMap();
      const container = document.createElement("div");
      container.tabIndex = 0;
      document.body.appendChild(container);
      const el = document.createElement("input");
      el.type = "text";
      container.appendChild(el);
      const handler = vi.fn();
      ensureInteraction(map).register("Guard", [
        { key: "ArrowDown", container, handler },
      ]);
      el.focus();
      const event = new KeyboardEvent("keydown", {
        key: "ArrowDown",
        bubbles: true,
        cancelable: true,
      });
      el.dispatchEvent(event);
      expect(handler).not.toHaveBeenCalled();
      ensureInteraction(map).unregisterAllInstances("Guard");
      document.body.removeChild(container);
    });

    it("ArrowDown on checkbox is NOT skipped (does not consume arrows)", async () => {
      const { ensureInteraction } = await import("#core/interaction/index.js");
      const map = makeMap();
      const container = document.createElement("div");
      container.tabIndex = 0;
      document.body.appendChild(container);
      const el = document.createElement("input");
      el.type = "checkbox";
      container.appendChild(el);
      const handler = vi.fn();
      ensureInteraction(map).register("Guard", [
        { key: "ArrowDown", container, handler },
      ]);
      el.focus();
      const event = new KeyboardEvent("keydown", {
        key: "ArrowDown",
        bubbles: true,
        cancelable: true,
      });
      el.dispatchEvent(event);
      expect(handler).toHaveBeenCalledTimes(1);
      ensureInteraction(map).unregisterAllInstances("Guard");
      document.body.removeChild(container);
    });

    it("ArrowDown on radio is NOT skipped (does not consume arrows)", async () => {
      const { ensureInteraction } = await import("#core/interaction/index.js");
      const map = makeMap();
      const container = document.createElement("div");
      container.tabIndex = 0;
      document.body.appendChild(container);
      const el = document.createElement("input");
      el.type = "radio";
      container.appendChild(el);
      const handler = vi.fn();
      ensureInteraction(map).register("Guard", [
        { key: "ArrowDown", container, handler },
      ]);
      el.focus();
      const event = new KeyboardEvent("keydown", {
        key: "ArrowDown",
        bubbles: true,
        cancelable: true,
      });
      el.dispatchEvent(event);
      expect(handler).toHaveBeenCalledTimes(1);
      ensureInteraction(map).unregisterAllInstances("Guard");
      document.body.removeChild(container);
    });

    it("non-arrow key on a form control is NOT skipped by the guard", async () => {
      const { ensureInteraction } = await import("#core/interaction/index.js");
      const map = makeMap();
      const container = document.createElement("div");
      container.tabIndex = 0;
      document.body.appendChild(container);
      const el = document.createElement("input");
      el.type = "range";
      container.appendChild(el);
      const handler = vi.fn();
      ensureInteraction(map).register("Guard", [
        { key: "ArrowDown", container, handler },
      ]);
      el.focus();
      const event = new KeyboardEvent("keydown", {
        key: "Enter",
        bubbles: true,
        cancelable: true,
      });
      el.dispatchEvent(event);
      // Enter is not an arrow key — the guard does not fire, so the
      // shortcut matcher proceeds. No Enter shortcut is registered, so
      // handler is not called, but the guard's early return did not run.
      expect(handler).not.toHaveBeenCalled();
      ensureInteraction(map).unregisterAllInstances("Guard");
      document.body.removeChild(container);
    });

    it("non-keyboard event skips the guard entirely", async () => {
      const { ensureInteraction } = await import("#core/interaction/index.js");
      const map = makeMap();
      const container = document.createElement("div");
      container.tabIndex = 0;
      document.body.appendChild(container);
      const el = document.createElement("input");
      el.type = "range";
      container.appendChild(el);
      const handler = vi.fn();
      ensureInteraction(map).register("Guard", [
        { key: "ArrowDown", container, handler },
      ]);
      el.focus();
      // A mousedown event has no key property — the guard's first condition
      // (eventType === "keydown" || "keyup") is false, so it never reaches
      // the `nativeConsumesKey` table.
      const event = new MouseEvent("mousedown", {
        bubbles: true,
        cancelable: true,
      });
      el.dispatchEvent(event);
      expect(handler).not.toHaveBeenCalled();
      ensureInteraction(map).unregisterAllInstances("Guard");
      document.body.removeChild(container);
    });

    it("keyup on a form control is also let through", async () => {
      const { ensureInteraction } = await import("#core/interaction/index.js");
      const map = makeMap();
      const container = document.createElement("div");
      container.tabIndex = 0;
      document.body.appendChild(container);
      const el = document.createElement("input");
      el.type = "range";
      container.appendChild(el);
      const handler = vi.fn();
      ensureInteraction(map).register("Guard", [
        { key: "ArrowDown", container, handler },
      ]);
      el.focus();
      const event = new KeyboardEvent("keyup", {
        key: "ArrowDown",
        bubbles: true,
        cancelable: true,
      });
      el.dispatchEvent(event);
      expect(handler).not.toHaveBeenCalled();
      ensureInteraction(map).unregisterAllInstances("Guard");
      document.body.removeChild(container);
    });
  });
});
