import { describe, expect, it, vi } from "vitest";
import { bindMapSync } from "#core/leaflet/index.js";

describe("bindMapSync", () => {
  function makeMap() {
    const handlers = {} as Record<string, (...args: unknown[]) => unknown>;
    return {
      on: vi.fn((event, fn) => {
        handlers[event] = fn;
      }),
      off: vi.fn(),
      _handlers: handlers,
    };
  }

  it("binds hide/update/show events and cleans up", () => {
    const map = makeMap();
    const opts = {
      map,
      hideEvents: ["zoom"],
      updateEvents: ["moveend"],
      showEvents: ["click"],
      onHide: vi.fn(),
      onUpdate: vi.fn(),
      onShow: vi.fn(),
    };
    const cleanup = bindMapSync(opts);

    expect(map.on).toHaveBeenCalledTimes(3);
    map._handlers.zoom();
    map._handlers.moveend();
    map._handlers.click();
    expect(opts.onHide).toHaveBeenCalled();
    expect(opts.onUpdate).toHaveBeenCalled();
    expect(opts.onShow).toHaveBeenCalled();

    cleanup();
    expect(map.off).toHaveBeenCalledTimes(3);
  });

  it("throttles onMove with requestAnimationFrame", () => {
    vi.useFakeTimers();
    const map = makeMap();
    const onMove = vi.fn();
    const cleanup = bindMapSync({ map, onMove });

    map._handlers.move();
    map._handlers.move();
    vi.advanceTimersByTime(16);
    expect(onMove).toHaveBeenCalledTimes(1);

    cleanup();
    vi.useRealTimers();
  });

  it("skips binding when events/fn missing", () => {
    const map = makeMap();
    const opts = { map, hideEvents: ["zoom"] } as unknown as Parameters<
      typeof bindMapSync
    >[0];
    const cleanup = bindMapSync(opts);
    expect(opts.onHide).toBeUndefined();
    expect(map.on).not.toHaveBeenCalled();
    cleanup();
  });
});
