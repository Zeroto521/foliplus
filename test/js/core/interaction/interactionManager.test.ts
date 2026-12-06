// Multi-map Escape semantics for the interaction manager (task-73 S3a).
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
function makeMap(): any {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const map: any = {
    foliplus: {},
    on: vi.fn(),
    off: vi.fn(),
    getContainer: vi.fn(() => container),
  };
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

const cleanups: (() => void)[] = [];

afterEach(() => {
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

    // Current behaviour: both managers hear the document event -> [1, 1].
    expect([ha.mock.calls.length, hb.mock.calls.length]).toEqual([1, 0]);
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

describe("multi-map Escape: ownership", () => {
  it.fails("T7: N maps share ONE document keydown listener", async () => {
    const { ensureInteraction } = await import("#core/interaction/index.js");
    const add = vi.spyOn(document, "addEventListener");
    const maps = [makeMap(), makeMap(), makeMap()];
    for (const [index, map] of maps.entries()) {
      cleanups.push(
        ensureInteraction(map).register(`M${index}`, [
          { key: "Escape", handler: vi.fn() },
        ]),
      );
    }

    const keydownAdds = add.mock.calls.filter(([type]) => type === "keydown").length;
    // Current behaviour: one document listener per map -> 3.
    expect(keydownAdds).toBe(1);
  });

  it("T8: unloading one map drops only its entries; unloading all drops the listener", async () => {
    const { ensureInteraction } = await import("#core/interaction/index.js");
    const remove = vi.spyOn(document, "removeEventListener");
    const a = makeMap();
    const b = makeMap();
    const ha = vi.fn();
    const hb = vi.fn();
    ensureInteraction(a).register("A", [{ key: "Escape", handler: ha }]);
    ensureInteraction(b).register("B", [{ key: "Escape", handler: hb }]);

    // Fire the map's unload handler, as Leaflet does on removal.
    const unloadA = a.on.mock.calls.find(
      ([event]: [string]) => event === "unload",
    )?.[1];
    unloadA?.();
    pressEscape();
    expect(ha).not.toHaveBeenCalled();
    expect(hb).toHaveBeenCalledTimes(1);

    const unloadB = b.on.mock.calls.find(
      ([event]: [string]) => event === "unload",
    )?.[1];
    unloadB?.();
    const keydownRemoves = remove.mock.calls.filter(
      ([type]) => type === "keydown",
    ).length;
    expect(keydownRemoves).toBeGreaterThan(0);
  });

  it("T5: single-map priority and container specificity are unchanged", async () => {
    const { ensureInteraction } = await import("#core/interaction/index.js");
    const map = makeMap();
    const panel = document.createElement("div");
    map.getContainer().appendChild(panel);
    const low = vi.fn();
    const high = vi.fn();
    cleanups.push(
      ensureInteraction(map).register("Low", [{ key: "Escape", handler: low }]),
    );
    cleanups.push(
      ensureInteraction(map).register("High", [
        { key: "Escape", priority: 1, container: panel, handler: high },
      ]),
    );
    focusInside(panel);

    pressEscape();

    expect(high).toHaveBeenCalledTimes(1);
    expect(low).not.toHaveBeenCalled();
  });
});
