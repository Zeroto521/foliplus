import type * as L from "leaflet";
import { describe, expect, it, vi } from "vitest";
import { EVENTS, EventBus } from "#core/event/index.js";
import {
  ModeManager,
  ensureModes,
  guardBlocked,
  peekMode,
} from "#core/lifecycle/index.js";

// Shared mocks for the ModeManager constructor (bus + map): a real EventBus
// with its publish spied (the surface the suites assert on), and a map fake
// carrying only the eachLayer surface the lock walk touches.
const makeBus = (): EventBus & { publish: ReturnType<typeof vi.fn> } => {
  const bus = new EventBus() as EventBus & { publish: ReturnType<typeof vi.fn> };
  bus.publish = vi.fn(bus.publish.bind(bus)) as typeof bus.publish;
  return bus;
};

const makeMap = (): L.Map => ({ eachLayer: vi.fn() }) as unknown as L.Map;

/** Build a map whose eachLayer yields a single interactive leaf (SVG path). */
const makeMapWithLeaf = (interactive = true) => {
  const el = document.createElement("path");
  if (interactive) el.classList.add("leaflet-interactive");
  const leaf = {
    options: { interactive },
    _path: el,
    _icon: undefined as HTMLElement | undefined,
    _container: undefined as HTMLElement | undefined,
    addInteractiveTarget: vi.fn(),
    removeInteractiveTarget: vi.fn(),
  };
  const map = {
    eachLayer: vi.fn((fn: (l: unknown) => void) =>
      fn({ eachLayer: (c: (l: unknown) => void) => c(leaf) }),
    ),
    on: vi.fn(),
  };
  (leaf as unknown as { _map: unknown })._map = map;
  return { map, leaf, el };
};

describe("ModeManager", () => {
  it("setMode/getMode round-trips", () => {
    const mm = new ModeManager(makeBus(), makeMap());
    mm.setMode("MeasureControl", "distance");
    expect(mm.getMode("MeasureControl")).toBe("distance");
  });

  it("returns null for unknown components", () => {
    const mm = new ModeManager(makeBus(), makeMap());
    expect(mm.getMode("Nope")).toBeNull();
  });

  it("setMode emits MODE_CHANGE when mode changes", () => {
    const bus = makeBus();
    const mm = new ModeManager(bus, makeMap());
    mm.setMode("SearchControl", "addr");
    expect(bus.publish).toHaveBeenCalledWith(
      "foliplus:mode:change",
      {
        component: "SearchControl",
        mode: "addr",
      },
      { kind: "intent", via: "panel" },
    );
  });

  it("a throwing MODE_CHANGE consumer is recorded, not raised, and the lock stays applied", () => {
    // MODE_CHANGE is a notification (see EVENT_POLICY): listeners all run,
    // consumer failures are recorded to the diagnostic log, and the
    // producer's local sync is never interrupted — setMode must not throw
    // and must leave mode + interaction lock consistent.
    const { map, leaf } = makeMapWithLeaf();
    const bus = new EventBus();
    const seen: (string | null)[] = [];
    bus.on(EVENTS.MODE_CHANGE, () => {
      throw new Error("mode boom");
    });
    bus.on(EVENTS.MODE_CHANGE, payload => seen.push(payload.mode));
    const mm = new ModeManager(bus, map as unknown as L.Map);

    expect(() => mm.setMode("MeasureControl", "distance")).not.toThrow();

    expect(mm.getMode("MeasureControl")).toBe("distance");
    expect(leaf.options.interactive).toBe(false);
    expect(seen).toEqual(["distance"]);
  });

  it("setMode does NOT emit when mode is unchanged (idempotent)", () => {
    const bus = makeBus();
    const mm = new ModeManager(bus, makeMap());
    mm.setMode("X", "a");
    bus.publish.mockClear();
    mm.setMode("X", "a");
    expect(bus.publish).not.toHaveBeenCalled();
  });

  it("keys returns all registered components", () => {
    const mm = new ModeManager(makeBus(), makeMap());
    mm.setMode("A", "a");
    mm.setMode("B", "b");
    expect(mm.keys().sort()).toEqual(["A", "B"]);
  });

  it("clear resets all modes", () => {
    const mm = new ModeManager(makeBus(), makeMap());
    mm.setMode("A", "a");
    mm.clear();
    expect(mm.keys()).toHaveLength(0);
    expect(mm.getMode("A")).toBeNull();
  });

  describe("interaction lock", () => {
    it("locks layer interaction on first non-null mode and restores on last null", () => {
      const { map, leaf, el } = makeMapWithLeaf();
      const mm = new ModeManager(makeBus(), map as unknown as L.Map);

      mm.setMode("MeasureControl", "distance");
      expect(leaf.options.interactive).toBe(false);
      expect(el.classList.contains("leaflet-interactive")).toBe(false);
      expect(leaf.removeInteractiveTarget).toHaveBeenCalledWith(el);

      mm.setMode("MeasureControl", null);
      expect(leaf.options.interactive).toBe(true);
      expect(el.classList.contains("leaflet-interactive")).toBe(true);
      expect(leaf.addInteractiveTarget).toHaveBeenCalledWith(el);
    });

    it("keeps the lock while any component is active (no double walk, no early restore)", () => {
      const { map, leaf } = makeMapWithLeaf();
      const mm = new ModeManager(makeBus(), map as unknown as L.Map);

      mm.setMode("MeasureControl", "distance");
      const walksAfterFirst = map.eachLayer.mock.calls.length;
      expect(walksAfterFirst).toBe(1);

      // Second component enters a mode — already locked, no re-walk.
      mm.setMode("ExportControl", "selecting");
      expect(map.eachLayer.mock.calls.length).toBe(walksAfterFirst);

      // One component clears but the other is still active — stays disabled.
      mm.setMode("MeasureControl", null);
      expect(leaf.options.interactive).toBe(false);

      // Last mode clears — interaction restored.
      mm.setMode("ExportControl", null);
      expect(leaf.options.interactive).toBe(true);
    });

    it("clear() releases the lock", () => {
      const { map, leaf } = makeMapWithLeaf();
      const mm = new ModeManager(makeBus(), map as unknown as L.Map);
      mm.setMode("MeasureControl", "distance");
      expect(leaf.options.interactive).toBe(false);
      mm.clear();
      expect(leaf.options.interactive).toBe(true);
    });

    it("does not re-walk when a mode value is unchanged", () => {
      const { map, leaf } = makeMapWithLeaf();
      const mm = new ModeManager(makeBus(), map as unknown as L.Map);
      mm.setMode("MeasureControl", "distance");
      map.eachLayer.mockClear();
      mm.setMode("MeasureControl", "distance"); // idempotent no-op
      expect(map.eachLayer).not.toHaveBeenCalled();
      expect(leaf.options.interactive).toBe(false);
    });

    it("keeps skipped layers interactive while suspending others", () => {
      const makeLeafWithPane = (pane: string) => {
        const el = document.createElement("path");
        el.classList.add("leaflet-interactive");
        return {
          options: { interactive: true, pane },
          _path: el,
          _icon: undefined,
          _container: undefined,
          addInteractiveTarget: vi.fn(),
          removeInteractiveTarget: vi.fn(),
        };
      };
      const measureLeaf = makeLeafWithPane("foliplus-measure-graph");
      const dataLeaf = makeLeafWithPane("overlayPane");
      const map = {
        eachLayer: vi.fn((fn: (l: unknown) => void) =>
          fn({
            eachLayer: (c: (l: unknown) => void) => {
              c(measureLeaf);
              c(dataLeaf);
            },
          }),
        ),
        on: vi.fn(),
      };
      (measureLeaf as unknown as { _map: unknown })._map = map;
      (dataLeaf as unknown as { _map: unknown })._map = map;
      const mm = new ModeManager(makeBus(), map as unknown as L.Map);

      mm.setMode(
        "MeasureControl",
        "edit",
        (leaf: L.Layer) =>
          (leaf as { options: { pane?: string } }).options.pane ===
          "foliplus-measure-graph",
      );

      expect(measureLeaf.options.interactive).toBe(true); // skipped → kept live
      expect(dataLeaf.options.interactive).toBe(false); // suspended

      mm.setMode("MeasureControl", null);
      expect(dataLeaf.options.interactive).toBe(true); // restored
    });

    it("an all-suspending mode overrides a skip (no leaf kept when both active)", () => {
      const makeLeafWithPane = (pane: string) => {
        const el = document.createElement("path");
        el.classList.add("leaflet-interactive");
        return {
          options: { interactive: true, pane },
          _path: el,
          _icon: undefined,
          _container: undefined,
          addInteractiveTarget: vi.fn(),
          removeInteractiveTarget: vi.fn(),
        };
      };
      const measureLeaf = makeLeafWithPane("foliplus-measure-graph");
      const map = {
        eachLayer: vi.fn((fn: (l: unknown) => void) =>
          fn({ eachLayer: (c: (l: unknown) => void) => c(measureLeaf) }),
        ),
        on: vi.fn(),
      };
      (measureLeaf as unknown as { _map: unknown })._map = map;
      const mm = new ModeManager(makeBus(), map as unknown as L.Map);

      // Edit mode keeps measure layers live...
      mm.setMode("MeasureControl", "edit", () => true);
      expect(measureLeaf.options.interactive).toBe(true);

      // ...but a component with no skip (export) suspends everything.
      mm.setMode("ExportControl", "exporting");
      expect(measureLeaf.options.interactive).toBe(false);

      mm.setMode("MeasureControl", null);
      mm.setMode("ExportControl", null);
      expect(measureLeaf.options.interactive).toBe(true);
    });
  });
});

describe("ensureModes", () => {
  it("keeps the ModeManager off map.foliplus and is idempotent", () => {
    const map = { on: vi.fn() } as unknown as L.Map;
    const m1 = ensureModes(map);
    const m2 = ensureModes(map);
    expect(m2).toBe(m1);
    expect(
      (map.foliplus as unknown as Record<string, unknown> | undefined)?.modes,
    ).toBeUndefined();
    expect(peekMode(map, "ExportControl")).toBeNull();
  });

  it("peekMode and guardBlocked never create a manager", () => {
    const map = { on: vi.fn() } as unknown as L.Map;
    expect(peekMode(map, "ExportControl")).toBeNull();
    expect(guardBlocked(map, "SearchControl", "hint")).toBe(false);
    // No instance was created, so no per-map unload hook was installed.
    expect(map.on).not.toHaveBeenCalled();
  });

  it("is per-map — separate maps get separate managers", () => {
    const mapA = { on: vi.fn() } as unknown as L.Map;
    const mapB = { on: vi.fn() } as unknown as L.Map;
    expect(ensureModes(mapA)).not.toBe(ensureModes(mapB));
  });

  it("releases modes and the interaction lock on map unload", () => {
    const { map, leaf } = makeMapWithLeaf();
    const mm = ensureModes(map as unknown as L.Map);
    mm.setMode("MeasureControl", "distance");
    expect(leaf.options.interactive).toBe(false);

    // Both the bus and the mode manager register unload teardown; the mode
    // manager's is registered last, so it owns the final cleanup.
    const unloads = vi.mocked(map.on).mock.calls.filter(call => call[0] === "unload");
    const unloadHandler = unloads[unloads.length - 1]?.[1];
    expect(unloadHandler).toBeDefined();
    unloadHandler();

    expect(mm.keys()).toHaveLength(0);
    expect(leaf.options.interactive).toBe(true);
  });
});

describe("guardBlocked", () => {
  const makeGuardedMap = () => {
    const { map } = makeMapWithLeaf();
    const showHint = vi.fn();
    ensureModes(map as unknown as L.Map);
    (map as unknown as L.Map).foliplus!.hint.set = showHint;
    return { map, showHint };
  };

  it("shows a hint and returns true when blocked by an active mode", () => {
    const { map, showHint } = makeGuardedMap();
    ensureModes(map as unknown as L.Map).setMode("MeasureControl", "distance");

    expect(guardBlocked(map as unknown as L.Map, "SearchControl", "blocked hint")).toBe(
      true,
    );
    expect(showHint).toHaveBeenCalledWith("SearchControl", "", "blocked hint", {
      duration: expect.any(Number),
    });
  });

  it("returns false when nothing blocks the component", () => {
    const { map, showHint } = makeGuardedMap();

    expect(guardBlocked(map as unknown as L.Map, "FullscreenControl", "hint")).toBe(
      false,
    );
    expect(showHint).not.toHaveBeenCalled();
  });

  it("uses the specific hint from candidates when a blocking component matches", () => {
    const { map, showHint } = makeGuardedMap();
    ensureModes(map as unknown as L.Map).setMode("ExportControl", "exporting");

    expect(
      guardBlocked(map as unknown as L.Map, "MeasureControl", "generic blocked", [
        { blockedBy: "ExportControl", text: "Export is active" },
        { blockedBy: "LayerControl", text: "Layer focus is active" },
      ]),
    ).toBe(true);
    expect(showHint).toHaveBeenCalledWith("MeasureControl", "", "Export is active", {
      duration: expect.any(Number),
    });
  });

  it("falls back to the generic hint when no candidate matches the blocker", () => {
    const { map, showHint } = makeGuardedMap();
    ensureModes(map as unknown as L.Map).setMode("LayerControl", "focusing");

    expect(
      guardBlocked(map as unknown as L.Map, "ExportControl", "generic blocked", [
        { blockedBy: "MeasureControl", text: "Measure is active" },
      ]),
    ).toBe(true);
    expect(showHint).toHaveBeenCalledWith("ExportControl", "", "generic blocked", {
      duration: expect.any(Number),
    });
  });

  it("uses the generic hint when candidates is not provided", () => {
    const { map, showHint } = makeGuardedMap();
    ensureModes(map as unknown as L.Map).setMode("MeasureControl", "distance");

    expect(
      guardBlocked(map as unknown as L.Map, "ExportControl", "generic blocked"),
    ).toBe(true);
    expect(showHint).toHaveBeenCalledWith("ExportControl", "", "generic blocked", {
      duration: expect.any(Number),
    });
  });
});

describe("isBlocked", () => {
  it("returns false when no modes are active", () => {
    const mm = new ModeManager(makeBus(), makeMap());
    expect(mm.isBlocked("SearchControl")).toBe(false);
    expect(mm.isBlocked("LocateControl")).toBe(false);
  });

  it("MeasureControl active blocks SearchControl, LocateControl, ExportControl, LayerControl", () => {
    const mm = new ModeManager(makeBus(), makeMap());
    mm.setMode("MeasureControl", "distance");
    expect(mm.isBlocked("SearchControl")).toBe(true);
    expect(mm.isBlocked("LocateControl")).toBe(true);
    expect(mm.isBlocked("ExportControl")).toBe(true);
    expect(mm.isBlocked("LayerControl")).toBe(true);
  });

  it("ExportControl exporting blocks SearchControl, LocateControl, MeasureControl, LayerControl", () => {
    const mm = new ModeManager(makeBus(), makeMap());
    mm.setMode("ExportControl", "exporting");
    expect(mm.isBlocked("SearchControl")).toBe(true);
    expect(mm.isBlocked("LocateControl")).toBe(true);
    expect(mm.isBlocked("MeasureControl")).toBe(true);
    expect(mm.isBlocked("LayerControl")).toBe(true);
  });

  it("LayerControl focusing blocks SearchControl, LocateControl, MeasureControl, ExportControl", () => {
    const mm = new ModeManager(makeBus(), makeMap());
    mm.setMode("LayerControl", "focusing");
    expect(mm.isBlocked("SearchControl")).toBe(true);
    expect(mm.isBlocked("LocateControl")).toBe(true);
    expect(mm.isBlocked("MeasureControl")).toBe(true);
    expect(mm.isBlocked("ExportControl")).toBe(true);
  });

  it("does not block unrelated components", () => {
    const mm = new ModeManager(makeBus(), makeMap());
    mm.setMode("MeasureControl", "distance");
    expect(mm.isBlocked("FullscreenControl")).toBe(false);
  });

  it("cleared mode no longer blocks", () => {
    const mm = new ModeManager(makeBus(), makeMap());
    mm.setMode("MeasureControl", "distance");
    mm.setMode("MeasureControl", null);
    expect(mm.isBlocked("SearchControl")).toBe(false);
  });
});
