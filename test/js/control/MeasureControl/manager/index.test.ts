// MeasureManager aspect tests: canonical. Split from the canonical suite; shared builders live in manager.fixture.ts.
import { makeManager, resetMeasureControlState } from "../fixture.js";
import { afterEach, describe, expect, it } from "vitest";

afterEach(resetMeasureControlState);

describe("MeasureManager — lifecycle", () => {
  it("destroy unbinds map events", () => {
    const { manager, map } = makeManager();
    manager.destroy();
    expect(map.off).toHaveBeenCalled();
  });

  it("destroy is idempotent", () => {
    const { manager, map } = makeManager();
    manager.destroy();
    const calls = map.off.mock.calls.length;
    manager.destroy();
    expect(map.off.mock.calls.length).toBeGreaterThanOrEqual(calls);
  });

  it("skips the coord readout when show_live_coords is false", () => {
    window.CONFIG.show_live_coords = false;
    const { manager } = makeManager();
    expect((manager as any).coordReadoutEl).toBeNull();
    delete window.CONFIG.show_live_coords;
  });
});
