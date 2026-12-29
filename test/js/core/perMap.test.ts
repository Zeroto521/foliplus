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
    // The hook unbinds itself as it runs, so the map carries no inert listener
    // for the generation that already unloaded.
    expect(mapA.handlers.get("unload")?.size ?? 0).toBe(0);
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
    const slot = perMap((m: FakeMap) => ({ m }), {
      onUnload: () => seen.push("fired"),
    });
    slot.get(map);
    const stale = [...(map.handlers.get("unload") ?? [])][0]!;
    // Retire generation 1 and let generation 2 claim the same map.
    slot.delete(map);
    slot.get(map);
    // A duplicate delivery of generation 1's handler must not retire the live
    // entry, run the hook again or unbind generation 2's hook.
    stale();
    expect(seen).toEqual([]);
    expect(slot.peek(map)).toBeDefined();
    expect(map.handlers.get("unload")?.size).toBe(1);
    map.fire("unload");
    expect(seen).toEqual(["fired"]);
  });

  it("the hook sees an entry that is already retired (peek is undefined inside onUnload)", () => {
    // retire runs before the hook, so a rebuild inside the hook (a second get)
    // builds a fresh instance instead of resurrecting the torn-down one.
    const map = fakeMap();
    const peekInside: unknown[] = [];
    const slot = perMap((m: FakeMap) => ({ m }), {
      onUnload: () => peekInside.push(slot.peek(map)),
    });
    slot.get(map);
    map.fire("unload");
    expect(peekInside).toEqual([undefined]);
  });

  it("a throwing onUnload leaves no half-torn entry behind", () => {
    const map = fakeMap();
    const slot = perMap((m: FakeMap) => ({ m }), {
      onUnload: () => {
        throw new Error("boom");
      },
    });
    const first = slot.get(map);
    expect(() => map.fire("unload")).toThrow("boom");
    // The entry was retired before the hook ran, so the next get builds fresh
    // and the map keeps exactly one live unload hook (generation 2's).
    expect(slot.peek(map)).toBeUndefined();
    expect(slot.get(map)).not.toBe(first);
    expect(map.handlers.get("unload")?.size).toBe(1);
  });
});
