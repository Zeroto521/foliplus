// test/js/control/HeatmapControl/filter.host — the filter host registry's teardown contract
import { makeManager } from "./fixture.js";
import { describe, expect, it, vi } from "vitest";

describe("HeatmapManager — filter host teardown", () => {
  it("is a no-op before the filter store exists", () => {
    const m = makeManager();
    (m as any).filterStore = undefined;
    expect(() => m.unregisterFilterHosts()).not.toThrow();
  });

  it("registers and releases through the host API when it is present", () => {
    const m = makeManager();
    const release = vi.fn();
    (m as any).filterHostApi = {
      registerHost: () => release,
      setFilterDeclaration: vi.fn(),
    };
    m.ensureFilterHost("points");
    expect((m as any).filterHostDisposers.get("points")).toBe(release);

    m.unregisterFilterHosts();

    expect(release).toHaveBeenCalledTimes(1);
    expect((m as any).filterHostDisposers.size).toBe(0);
  });

  it("drops every registered host while leaving the record intact", () => {
    const m = makeManager();
    m.ensureFilterHost("points");
    m.ensureFilterHost("other");
    const store = (m as any).filterStore as {
      sources: (id: string) => readonly string[];
    };
    expect(store.sources(m.layerId)).toEqual(["points", "other"]);

    m.unregisterFilterHosts();

    expect(store.sources(m.layerId)).toEqual([]);
    expect(() => m.unregisterFilterHosts()).not.toThrow();
  });
});
