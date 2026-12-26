// test/js/control/HeatmapControl/filter.host — the filter host registry's teardown contract
import { fsSources, makeManager } from "./fixture.js";
import { describe, expect, it, vi } from "vitest";
import type { LayerAPI } from "#core/layer/index.js";

describe("HeatmapManager — filter host teardown", () => {
  it("is a no-op with no registered hosts and stays idempotent", () => {
    const m = makeManager();
    m.unregisterFilterHosts();
    expect(m.filterHostDisposers.size).toBe(0);
    expect(() => m.unregisterFilterHosts()).not.toThrow();
  });

  it("registers and releases through the public LayerAPI host slot", () => {
    const m = makeManager();
    const release = vi.fn();
    const api: LayerAPI = {
      ...m.layerApi,
      registerFilterHost: () => release,
    };
    m.layerApi = api;
    m.ensureFilterHost("points");
    expect(m.filterHostDisposers.get("points")).toBe(release);
    expect(m.layerApi.registerFilterHost).toBeDefined();

    m.unregisterFilterHosts();

    expect(release).toHaveBeenCalledTimes(1);
    expect(m.filterHostDisposers.size).toBe(0);
  });

  it("drops every registered host while leaving the record intact", () => {
    const m = makeManager();
    m.ensureFilterHost("points");
    m.ensureFilterHost("other");
    expect(fsSources(m, m.layerId)).toEqual(["points", "other"]);

    m.unregisterFilterHosts();

    expect(fsSources(m, m.layerId)).toEqual([]);
    expect(() => m.unregisterFilterHosts()).not.toThrow();
  });
});
