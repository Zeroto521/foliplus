// test/js/core/geocode/runtime.test.ts - the page-level geocode runtime contract.
import { describe, expect, it, vi } from "vitest";
import { GeocodeRuntime } from "#core/geocode/runtime.js";
import type { GeocodeProvider } from "#core/geocode/type.js";

/** Only identity and throttle matter to the runtime. */
const providerOf = (id: string, throttleMs = 1000): GeocodeProvider =>
  ({ id, throttleMs }) as unknown as GeocodeProvider;

describe("GeocodeRuntime", () => {
  it("keeps one queue per provider identity", () => {
    const runtime = new GeocodeRuntime();
    const first = runtime.queueOf(providerOf("nominatim@a"));
    expect(runtime.queueOf(providerOf("nominatim@a"))).toBe(first);
    expect(runtime.queueOf(providerOf("nominatim@b"))).not.toBe(first);
  });

  it("shares nothing between two runtimes", () => {
    const a = new GeocodeRuntime();
    const b = new GeocodeRuntime();
    a.cache.set("key", "value");
    a.markRequest("p", 5);
    expect(b.cache.get("key")).toBeUndefined();
    expect(b.lastRequestAt("p")).toBe(0);
  });

  it("honours the strictest interval ever declared for an id", () => {
    const runtime = new GeocodeRuntime();
    expect(runtime.intervalOf("p", 500)).toBe(500);
    expect(runtime.intervalOf("p", 100)).toBe(500); // laxer declaration does not win
    expect(runtime.intervalOf("p", 2000)).toBe(2000);
  });

  it("bounds the answer cache", () => {
    const runtime = new GeocodeRuntime();
    for (let i = 0; i < 501; i += 1) runtime.cache.set(`k${i}`, String(i));
    expect(runtime.cache.size).toBe(500);
    expect(runtime.cache.get("k0")).toBeUndefined(); // oldest evicted
    expect(runtime.cache.get("k500")).toBe("500");
  });

  it("reads the injected clock instead of the wall clock", () => {
    let now = 0;
    const runtime = new GeocodeRuntime(() => now);
    runtime.markRequest("p");
    expect(runtime.lastRequestAt("p")).toBe(0);
    now = 42;
    runtime.markRequest("p");
    expect(runtime.lastRequestAt("p")).toBe(42);
  });

  it("follows a replaced Date.now instead of a captured reference", () => {
    // Fake timers replace Date.now after module load; a runtime that captured
    // the function at construction would keep reading the wall clock and
    // silently break every throttle-window test.
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2024-01-01T00:00:00.000Z"));
    try {
      const runtime = new GeocodeRuntime();
      runtime.markRequest("p");
      expect(runtime.lastRequestAt("p")).toBe(
        new Date("2024-01-01T00:00:00.000Z").getTime(),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("dispose drops the cache and every provider bucket", () => {
    const runtime = new GeocodeRuntime();
    const queueBefore = runtime.queueOf(providerOf("p"));
    runtime.cache.set("k", "v");
    runtime.markRequest("p", 10);
    runtime.intervalOf("p", 900);

    runtime.dispose();

    expect(runtime.cache.size).toBe(0);
    expect(runtime.lastRequestAt("p")).toBe(0);
    // The strict interval and the queue entry are gone: a fresh declaration
    // starts from its own value and a new queue instance.
    expect(runtime.intervalOf("p", 100)).toBe(100);
    expect(runtime.queueOf(providerOf("p"))).not.toBe(queueBefore);
  });
});
