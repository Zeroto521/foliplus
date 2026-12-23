// test/js/core/perMap - one lazily created instance per map, shared by every caller.
import { describe, expect, it, vi } from "vitest";
import { perMap } from "#core/perMap.js";

/** The minimal Leaflet map surface perMap's unload policy touches. */
const fakeMap = () => {
  const handlers = new Map<string, Set<() => void>>();
  return {
    handlers,
    on(event: string, handler: () => void) {
      let set = handlers.get(event);
      if (!set) {
        set = new Set();
        handlers.set(event, set);
      }
      set.add(handler);
    },
    off(event: string, handler: () => void) {
      handlers.get(event)?.delete(handler);
    },
    fire(event: string) {
      for (const handler of [...(handlers.get(event) ?? [])]) handler();
    },
  };
};
type FakeMap = ReturnType<typeof fakeMap>;

describe("perMap", () => {
  it("creates one instance per map and returns it by identity", () => {
    const slot = perMap((map: object) => ({ map }));
    const a = {};
    const b = {};
    expect(slot.get(a)).toBe(slot.get(a));
    expect(slot.get(a)).not.toBe(slot.get(b));
  });

  it("peek never creates and reports the live instance", () => {
    const factory = vi.fn((map: object) => ({ map }));
    const slot = perMap(factory);
    const a = {};
    expect(slot.peek(a)).toBeUndefined();
    expect(factory).not.toHaveBeenCalled();
    const value = slot.get(a);
    expect(slot.peek(a)).toBe(value);
    expect(factory).toHaveBeenCalledTimes(1);
  });

  it("delete retires the entry so the next get builds a new one", () => {
    const slot = perMap((map: object) => ({ map }));
    const a = {};
    const first = slot.get(a);
    expect(slot.delete(a)).toBe(true);
    expect(slot.delete(a)).toBe(false);
    expect(slot.peek(a)).toBeUndefined();
    expect(slot.get(a)).not.toBe(first);
  });

  it("runs the unload hook once for the map that unloaded and retires it", () => {
    const mapA = fakeMap();
    const mapB = fakeMap();
    const seen: unknown[] = [];
    const slot = perMap((map: FakeMap) => ({ map }), {
      onUnload: value => seen.push(value),
    });
    const a = slot.get(mapA);
    const b = slot.get(mapB);
    mapA.fire("unload");
    expect(seen).toEqual([a]);
    expect(slot.peek(mapA)).toBeUndefined();
    expect(slot.peek(mapB)).toBe(b);
    // The handler stays on the fake map; a second unload must not run it again.
    mapA.fire("unload");
    expect(seen).toEqual([a]);
  });

  it("unbinds the unload hook when an entry is deleted explicitly", () => {
    const map = fakeMap();
    const slot = perMap((m: FakeMap) => ({ m }), { onUnload: vi.fn() });
    slot.get(map);
    expect(map.handlers.get("unload")?.size).toBe(1);
    slot.delete(map);
    expect(map.handlers.get("unload")?.size).toBe(0);
  });

  it("keeps a stale unload handler from an earlier generation inert", () => {
    const map = fakeMap();
    const seen: string[] = [];
    const first = perMap((m: FakeMap) => ({ m }), {
      onUnload: () => seen.push("old"),
    });
    first.get(map);
    map.fire("unload");
    seen.length = 0;
    const second = perMap((m: FakeMap) => ({ m }), {
      onUnload: () => seen.push("new"),
    });
    second.get(map);
    // Both handlers are registered now; only the live owner may act.
    map.fire("unload");
    expect(seen).toEqual(["new"]);
  });
});
