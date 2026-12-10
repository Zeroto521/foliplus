// test/js/control/HeatmapControl/filter.host — the filter host registry's teardown contract
import { makeManager } from "./fixture.js";
import { describe, expect, it } from "vitest";

describe("HeatmapManager — filter host teardown", () => {
  it("is a no-op before the filter store exists", () => {
    const m = makeManager();
    (m as any).filterStore = undefined;
    expect(() => m.unregisterFilterHosts()).not.toThrow();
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
