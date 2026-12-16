// test/js/control/LayerControl/ui/style/apply — the executor gates, idempotence and membership invariants.
import {
  makeOffMapFixture,
  makeOnMapFixture,
  paneCapableLayer,
} from "./apply.fixture.js";
import { TEST_ENV, installLeafletGlobals } from "./fixture.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  PANE_ROLE,
  carrierTargetOf,
  contentPanesOf,
  getLayerAlpha,
} from "#core/layer/index.js";
import { LayerController } from "#control/LayerControl/controller.js";
import { LayerIntentStore } from "#control/LayerControl/domain/index.js";
import {
  applyProjection,
  applyProjectionAll,
  dispatchStateOp,
} from "#control/LayerControl/ui/apply.js";
import { LayerUI } from "#control/LayerControl/ui/index.js";
import { getIntent, setIntent } from "#control/LayerControl/ui/intent.js";
import { intentVisibleOf, projectLayer } from "#control/LayerControl/ui/projection.js";

describe("executor: only intent authorises display", () => {
  beforeEach(() => {
    installLeafletGlobals();
  });

  afterEach(() => {
    document.body.innerHTML = "";
    vi.clearAllMocks();
    vi.useRealTimers();
  });

  it("gate 1 — the first projection must not add an author show=False layer", () => {
    const { container, layer, map } = makeOffMapFixture();

    const manager = new LayerController(map, [
      { id: "authorHidden", name: "Hidden", role: "overlay", layer, show: false },
    ]);
    manager.ui = new LayerUI(manager, TEST_ENV);

    vi.useFakeTimers();
    manager.attachUI(container);
    vi.advanceTimersByTime(350);
    vi.useRealTimers();

    // The invariant: author's declared default (off map) is respected.
    // The first projection may add a layer only if the user (or the
    // author's snapshot) authorized it — neither did here.
    expect(map.addLayer).not.toHaveBeenCalled();
  });

  it("gate 2 — a layer off the map stays off through a zoom change", () => {
    // #329 structural lock: zoom is a policy dimension, so it can never
    // authorize display. A derived dimension may only suppress, never
    // a stored zoomRange that excludes the current zoom can only keep
    // `effectiveShown = false`, never move it to `true`.
    const { container, layer, map } = makeOffMapFixture();

    const manager = new LayerController(map, [
      { id: "a", name: "A", role: "overlay", layer, show: false },
    ]);
    manager.ui = new LayerUI(manager, TEST_ENV);
    const ui = manager.ui as LayerUI;
    vi.useFakeTimers();
    manager.attachUI(container);
    vi.advanceTimersByTime(350);
    vi.useRealTimers();

    // No stored zoom range; author declared `show=False`; layer is not on
    // the map. A zoom crossing must not add it.
    map.getZoom.mockReturnValue(2);
    applyProjectionAll(ui);
    expect(map.addLayer).not.toHaveBeenCalled();
    expect(getIntent(ui, "a", "visible")).not.toBe(false);
  });
});

describe("executor: intent authorises, policy only suppresses", () => {
  beforeEach(() => {
    installLeafletGlobals();
  });

  afterEach(() => {
    document.body.innerHTML = "";
    vi.clearAllMocks();
    vi.useRealTimers();
  });

  it("range crossing retracts a layer the user checked on, then restores it when back in range", () => {
    // Range is a policy dimension that may retract a layer on the user's
    // behalf — because the user's intent is `visible=true`. When the map
    // re-enters the range the executor restores the layer. This is the
    // forward pass of the invariant: policy retracts -> policy
    // restores, and neither writes back to the user's intent.
    const { container, layer, map } = makeOnMapFixture();

    const manager = new LayerController(map, [
      { id: "r", name: "Range", role: "overlay", layer },
    ]);
    manager.ui = new LayerUI(manager, TEST_ENV);
    const ui = manager.ui as LayerUI;
    vi.useFakeTimers();
    manager.attachUI(container);
    vi.advanceTimersByTime(350);
    vi.useRealTimers();

    // Baseline: map.hasLayer → true, so the layer is on the map at the
    // current zoom (5). Add a stored range [3, 12] and move zoom to 2
    // (out of range).
    setIntent(ui, "r", "zoomRange", [3, 12]);
    ui.intentStore.seedProvenance("r", ["zoomRange"]);
    expect(map.hasLayer(layer)).toBe(true);

    map.getZoom.mockReturnValue(2);
    applyProjectionAll(ui);
    expect(map.removeLayer).toHaveBeenCalledWith(layer);

    // Back in range: the executor restores the layer.
    map.hasLayer.mockReturnValue(false);
    map.getZoom.mockReturnValue(8);
    applyProjectionAll(ui);
    expect(map.addLayer).toHaveBeenCalledWith(layer);

    // Intent is unchanged throughout: the user's choice is `visible`,
    // which never went into `intents.visible`. This is the #329 lock.
    expect(getIntent(ui, "r", "visible")).not.toBe(false);
    expect(ui.intentStore.dumpProvenance().r).toEqual(["zoomRange"]);
  });

  it("#329 lock — a policy-only zoom crossing never mutates intent", () => {
    // #329's specific assertion: after a zoom crossing out of the stored
    // range, the checkbox, intent values, and provenance are byte-identical
    // to before. The layer goes off the map (that is policy working), but
    // the user's own choice is not touched — the derived dimension cannot
    // authorize, and it also cannot record.
    const { container, layer, map } = makeOnMapFixture();

    const manager = new LayerController(map, [
      { id: "s", name: "S", role: "overlay", layer },
    ]);
    manager.ui = new LayerUI(manager, TEST_ENV);
    const ui = manager.ui as LayerUI;
    vi.useFakeTimers();
    manager.attachUI(container);
    vi.advanceTimersByTime(350);
    vi.useRealTimers();

    setIntent(ui, "s", "zoomRange", [3, 12]);
    ui.intentStore.seedProvenance("s", ["zoomRange"]);

    // Snapshot the intent state.
    const hiddenBefore = ui.intentStore.dumpIntents();
    const overridesBefore = ui.intentStore.dumpProvenance();

    map.getZoom.mockReturnValue(2);
    applyProjectionAll(ui);

    // The layer is removed from the map by policy.
    expect(map.removeLayer).toHaveBeenCalledWith(layer);
    // ...but the user's own choice is untouched.
    expect(ui.intentStore.dumpIntents()).toEqual(hiddenBefore);
    expect(ui.intentStore.dumpProvenance()).toEqual(overridesBefore);
  });
});

describe("executor: late-carrier replay", () => {
  beforeEach(() => {
    installLeafletGlobals();
  });

  afterEach(() => {
    document.body.innerHTML = "";
    vi.clearAllMocks();
    vi.useRealTimers();
  });

  it("replays stored opacity onto a replaced canvas element", () => {
    // The core case: `prev.opacity` matches `next.opacity` on a re-registered
    // canvas, so a value-only diff misses the write. The executor records
    // which DOM element the last write hit; a fresh canvas is a different
    // element, so the rewrite fires. This is why the runtime `applied` row carries
    // the carrier token, not just the projection.
    const { container, map } = makeOffMapFixture();

    const oldCanvas = document.createElement("canvas");
    const freshCanvas = document.createElement("canvas");

    const manager = new LayerController(map, [
      { id: "h", name: "Heat", role: "overlay", canvas: oldCanvas },
    ]);
    manager.ui = new LayerUI(manager, TEST_ENV);
    const ui = manager.ui as LayerUI;
    vi.useFakeTimers();
    manager.attachUI(container);
    vi.advanceTimersByTime(350);
    vi.useRealTimers();

    setIntent(ui, "h", "opacity", 0.4);
    ui.intentStore.seedProvenance("h", ["opacity"]);
    applyProjection(ui, "h");
    // Default "redraw" branch: CSS live + layerAlpha stored for the next paint.
    expect(oldCanvas.style.opacity).toBe("0.4");
    expect(getLayerAlpha(oldCanvas)).toBeCloseTo(0.4);

    // Re-register with a fresh canvas: the stored opacity must snap in.
    manager.registerLayer({ id: "h", name: "Heat", canvas: freshCanvas });
    applyProjection(ui, "h");
    expect(freshCanvas.style.opacity).toBe("0.4");
    expect(getLayerAlpha(freshCanvas)).toBeCloseTo(0.4);
    expect(oldCanvas.style.opacity).toBe("0.4"); // the old element still holds it
    expect(getLayerAlpha(oldCanvas)).toBeCloseTo(0.4);
  });

  it("the label pane rides the surface's pane set — the first write covers it", () => {
    // Third cut of the dimension-registry series: the label pane is a
    // DECLARED `role: "label"`
    // PaneSpec of the layer's surface — the registration edge appends it
    // iff the layer's features expose a labelable field, and `carrierOf` /
    // the pane write read `surface.paneNames` alone. No side channel, no
    // late-carrier replay: the pane exists from surface construction, so
    // the stored value lands on it with the very first write. Settled
    // state rewrites nothing.
    const { container, map } = makeOffMapFixture();

    // Stable panes per name, so a write and a later read can meet.
    const panes = new Map<string, HTMLDivElement>();
    const paneFor = (name: string) => {
      let pane = panes.get(name);
      if (!pane) {
        pane = document.createElement("div");
        panes.set(name, pane);
      }
      return pane;
    };
    map.getPane = vi.fn((name: string) => paneFor(name));
    map.createPane = vi.fn((name: string) => paneFor(name));

    // A layer whose features carry a labelable field — the declaration
    // edge's probe (`hasLabelField`) hits, so the label spec rides
    // the surface's pane list.
    const layer = paneCapableLayer({ feature: { properties: { name: "Depot" } } });

    const manager = new LayerController(map, [
      { id: "a1", name: "Labels", role: "overlay", layer },
    ]);
    manager.ui = new LayerUI(manager, TEST_ENV);
    const ui = manager.ui as LayerUI;

    vi.useFakeTimers();
    manager.attachUI(container);
    vi.advanceTimersByTime(350);
    vi.useRealTimers();

    // The structural claim of this cut: the declared pane is part of the
    // face — the old `label.paneNameFor` side channel could never
    // satisfy this, which is what makes the test red without the fix.
    const li = manager.layerRegistry.get("a1")!;
    expect(manager.surfaceFor(li).paneNames).toContain("foliplus-label-a1");

    // Stored opacity: the first write covers every declared non-label
    // pane. The label pane is excluded from CSS (R11 bakes layerAlpha into
    // LabelCanvas draws) so the two carriers never double-compound.
    const applyAlpha = vi.spyOn(ui.c.label, "applyLayerAlpha");
    setIntent(ui, "a1", "opacity", 0.3);
    ui.intentStore.seedProvenance("a1", ["opacity"]);
    applyProjection(ui, "a1");
    expect(paneFor("foliplus-label-a1").style.opacity).toBe("");
    // The label manager received the bake write for this layer.
    expect(applyAlpha).toHaveBeenCalledWith("a1", 0.3);

    // Settled: value and carrier unchanged, so nothing is written again.
    (map.getPane as ReturnType<typeof vi.fn>).mockClear();
    applyProjection(ui, "a1");
    applyProjection(ui, "a1");
    expect(map.getPane).not.toHaveBeenCalled();
  });

  it("the write token and the export walk resolve one pane set", () => {
    // The executor keys its rewrite decision on `carrierTargetOf`; the exporter
    // walks `contentPanesOf` over the same declaration. Both read one carrier
    // per layer, so the panes a rewrite targets must be the panes an export
    // draws — asserted here against a real surface rather than a stub.
    const { container, map } = makeOffMapFixture();
    const panes = new Map<string, HTMLDivElement>();
    const paneFor = (name: string) => {
      let pane = panes.get(name);
      if (!pane) {
        pane = document.createElement("div");
        panes.set(name, pane);
      }
      return pane;
    };
    map.getPane = vi.fn((name: string) => paneFor(name));
    map.createPane = vi.fn((name: string) => paneFor(name));

    const layer = paneCapableLayer();
    const manager = new LayerController(map, [
      { id: "t1", name: "Token", role: "overlay", layer },
    ]);
    manager.ui = new LayerUI(manager, TEST_ENV);

    vi.useFakeTimers();
    manager.attachUI(container);
    vi.advanceTimersByTime(350);
    vi.useRealTimers();

    const li = manager.layerRegistry.get("t1")!;
    const surface = manager.surfaceFor(li);
    expect(surface.capabilities.opacity).toBe("pane");
    expect(surface.paneNames.length).toBeGreaterThan(0);

    const token = carrierTargetOf({
      canvas: li.canvas,
      layer: li.layer,
      panes: surface.paneNames,
      opacityTier: surface.capabilities.opacity,
    });
    const shadowPanes = new Set(
      surface.panes
        .filter(pane => pane.role === PANE_ROLE.SHADOW)
        .map(pane => pane.name),
    );
    const exported = contentPanesOf(surface.paneNames, shadowPanes);

    expect(typeof token).toBe("string");
    expect((token as string).split("|")).toEqual([...exported].sort());
  });
});

describe("executor: coalesced redraw-branch repaint", () => {
  beforeEach(() => {
    installLeafletGlobals();
  });

  afterEach(() => {
    document.body.innerHTML = "";
    vi.clearAllMocks();
    vi.useRealTimers();
  });

  it("drags write CSS synchronously; one repaint lands 60ms after the last commit", () => {
    vi.useFakeTimers();

    const { container, map } = makeOffMapFixture();
    const canvas = document.createElement("canvas");
    const onOpacity = vi.fn();

    const manager = new LayerController(map, [
      { id: "h", name: "Heat", role: "overlay", canvas, onOpacity },
    ]);
    manager.ui = new LayerUI(manager, TEST_ENV);
    const ui = manager.ui as LayerUI;
    ui.attachUI(container);

    // attachUI triggers an initial projection (repaintMode="none"), so
    // onOpacity is NOT called (no repaint). CSS opacity is set to the
    // default (1), but the canvas is not repainted.
    expect(onOpacity).not.toHaveBeenCalled();
    const initialCalls = onOpacity.mock.calls.length;

    const commit = (value: number) => {
      setIntent(ui, "h", "opacity", value);
      ui.intentStore.seedProvenance("h", ["opacity"]);
      applyProjection(ui, "h", "debounce");
    };

    // First commit: CSS + WeakMap written synchronously. The repaint is
    // deferred via the 60ms debounce, so onOpacity count is unchanged.
    commit(0.8);
    expect(canvas.style.opacity).toBe("0.8");
    expect(getLayerAlpha(canvas)).toBeCloseTo(0.8);
    expect(onOpacity.mock.calls.length).toBe(initialCalls);

    // Three rapid commits within 20ms each. CSS + WeakMap track the drag
    // synchronously on every commit; the debounce timer resets on each
    // one so no repaint fires yet.
    vi.advanceTimersByTime(20);
    commit(0.5);
    expect(canvas.style.opacity).toBe("0.5");
    expect(getLayerAlpha(canvas)).toBeCloseTo(0.5);
    expect(onOpacity.mock.calls.length).toBe(initialCalls);

    vi.advanceTimersByTime(20);
    commit(0.3);
    expect(canvas.style.opacity).toBe("0.3");
    expect(getLayerAlpha(canvas)).toBeCloseTo(0.3);
    expect(onOpacity.mock.calls.length).toBe(initialCalls);

    vi.advanceTimersByTime(20);
    commit(0.1);
    expect(canvas.style.opacity).toBe("0.1");
    expect(getLayerAlpha(canvas)).toBeCloseTo(0.1);
    expect(onOpacity.mock.calls.length).toBe(initialCalls);

    // 30ms of the 60ms window has elapsed since the 0.1 commit -- still
    // too early for the debounce to fire.
    vi.advanceTimersByTime(30);
    expect(onOpacity.mock.calls.length).toBe(initialCalls);

    // 60ms of quiet from the 0.1 commit. The debounced repaint fires
    // exactly once with the LATEST WeakMap value (0.1), converging the
    // pixel state to the slider's terminal position without any
    // pan/zoom event.
    vi.advanceTimersByTime(30);
    expect(onOpacity.mock.calls.length).toBe(initialCalls + 1);
    expect(onOpacity).toHaveBeenCalledWith(0.1);

    // No trailing repaint queued: advancing further does not fire again.
    vi.advanceTimersByTime(500);
    expect(onOpacity.mock.calls.length).toBe(initialCalls + 1);

    manager.destroy();
    vi.useRealTimers();
  });

  it("destroy cancels a pending debounced repaint", () => {
    vi.useFakeTimers();
    const { container, map } = makeOffMapFixture();
    const canvas = document.createElement("canvas");
    const onOpacity = vi.fn();

    const manager = new LayerController(map, [
      { id: "h", name: "Heat", role: "overlay", canvas, onOpacity },
    ]);
    manager.ui = new LayerUI(manager, TEST_ENV);
    const ui = manager.ui as LayerUI;
    ui.attachUI(container);
    setIntent(ui, "h", "opacity", 0.4);
    ui.intentStore.seedProvenance("h", ["opacity"]);
    applyProjection(ui, "h", "debounce");
    const before = onOpacity.mock.calls.length;

    // The repaint is parked on the 60ms debounce. Unmounting the control must
    // cancel it: a removed panel cannot paint into a canvas it no longer owns.
    manager.destroy();
    // The release runs through the panel's timer owner, not a bespoke table:
    // teardown disposes the owner, and a disposed owner drops late work.
    expect(ui.timers.disposed).toBe(true);
    vi.advanceTimersByTime(200);
    expect(onOpacity.mock.calls.length).toBe(before);
    vi.useRealTimers();
  });

  it("commit branch paints synchronously and schedules no timer", () => {
    vi.useFakeTimers();

    const { container, map } = makeOffMapFixture();
    const canvas = document.createElement("canvas");
    const onOpacity = vi.fn();

    const manager = new LayerController(map, [
      {
        id: "c",
        name: "Color",
        role: "overlay",
        canvas,
        onOpacity,
        opacityBake: "commit" as const,
      },
    ]);
    manager.ui = new LayerUI(manager, TEST_ENV);
    const ui = manager.ui as LayerUI;
    ui.attachUI(container);

    // The commit branch bakes immediately on every commit: onOpacity fires
    // synchronously with the new value and no timer is scheduled.
    setIntent(ui, "c", "opacity", 0.4);
    ui.intentStore.seedProvenance("c", ["opacity"]);
    applyProjection(ui, "c");

    expect(onOpacity).toHaveBeenCalledWith(0.4);
    expect(canvas.style.opacity).toBe("");

    // No pending timer: advancing time never triggers another repaint.
    const callsAfterCommit = onOpacity.mock.calls.length;
    vi.advanceTimersByTime(1000);
    expect(onOpacity.mock.calls.length).toBe(callsAfterCommit);

    manager.destroy();
    vi.useRealTimers();
  });

  it("replay path sets CSS opacity without scheduling a repaint", () => {
    vi.useFakeTimers();

    const { container, map } = makeOffMapFixture();
    const canvas = document.createElement("canvas");
    const onOpacity = vi.fn();

    const manager = new LayerController(map, [
      { id: "r", name: "Replay", role: "overlay", canvas, onOpacity },
    ]);
    manager.ui = new LayerUI(manager, TEST_ENV);
    const ui = manager.ui as LayerUI;
    ui.attachUI(container);

    // attachUI triggers an initial projection (repaintMode="none"), so
    // onOpacity is NOT called (no repaint). CSS opacity is set to the
    // default (1), but the canvas is not repainted.
    expect(onOpacity).not.toHaveBeenCalled();
    const initialCalls = onOpacity.mock.calls.length;

    // Replay path: applyProjection with repaintMode="none" sets CSS opacity
    // and layerAlpha, but does NOT schedule a repaint (the canvas will be
    // repainted on the next pan/zoom).
    setIntent(ui, "r", "opacity", 0.5);
    ui.intentStore.seedProvenance("r", ["opacity"]);
    applyProjection(ui, "r", "none");

    // CSS opacity is set, but onOpacity is NOT called (no repaint).
    expect(canvas.style.opacity).toBe("0.5");
    expect(getLayerAlpha(canvas)).toBeCloseTo(0.5);
    expect(onOpacity.mock.calls.length).toBe(initialCalls);

    // No pending timer: advancing time never triggers another repaint.
    vi.advanceTimersByTime(1000);
    expect(onOpacity.mock.calls.length).toBe(initialCalls);

    manager.destroy();
    vi.useRealTimers();
  });
});

describe("executor: idempotent writes", () => {
  beforeEach(() => {
    installLeafletGlobals();
  });

  afterEach(() => {
    document.body.innerHTML = "";
    vi.clearAllMocks();
    vi.useRealTimers();
  });

  it("a repeated applyProjection on unchanged state writes nothing to the map", () => {
    // The executor's contract: diffed against its own last write, a
    // changeless call is a no-op. Repeated applies must not accumulate
    // map/DOM writes; a spy-counted gate is what this refactor asks for.
    const { container, layer, map } = makeOffMapFixture();

    const manager = new LayerController(map, [
      { id: "p", name: "P", role: "overlay", layer, show: false },
    ]);
    manager.ui = new LayerUI(manager, TEST_ENV);
    const ui = manager.ui as LayerUI;
    vi.useFakeTimers();
    manager.attachUI(container);
    vi.advanceTimersByTime(350);
    vi.useRealTimers();

    // A single change: store opacity, apply.
    setIntent(ui, "p", "opacity", 0.5);
    ui.intentStore.seedProvenance("p", ["opacity"]);
    applyProjection(ui, "p");
    const callsAfterOne =
      map.addLayer.mock.calls.length + map.removeLayer.mock.calls.length;

    // Two more applies with nothing new: the map state must not change.
    applyProjection(ui, "p");
    applyProjection(ui, "p");
    const callsAfterRepeated =
      map.addLayer.mock.calls.length + map.removeLayer.mock.calls.length;

    expect(callsAfterRepeated).toBe(callsAfterOne);
  });

  it("row lookup is by id, not by registry position", () => {
    // Structural lock: the executor keys the runtime `applied` row by id
    // (the sweep walks registry ids for the same reason), so DOM order or
    // registration order shifting never misroutes a write. Two canvas layers — one with
    // an opacity intent and one without; each gets its own write regardless
    // of registration order. Canvas is chosen because its carrier is a
    // single element per layer, so the id-keyed diff is directly observable
    // on the DOM.
    const { container, map } = makeOffMapFixture();

    const aCanvas = document.createElement("canvas");
    const bCanvas = document.createElement("canvas");
    const manager = new LayerController(map, [
      { id: "b", name: "B", role: "overlay", canvas: bCanvas },
      { id: "a", name: "A", role: "overlay", canvas: aCanvas },
    ]);
    manager.ui = new LayerUI(manager, TEST_ENV);
    const ui = manager.ui as LayerUI;
    vi.useFakeTimers();
    manager.attachUI(container);
    vi.advanceTimersByTime(350);
    vi.useRealTimers();

    // Only layer "a" has a stored opacity — layer "b" is untouched and
    // keeps the author's declared default (1). Default "redraw" branch writes
    // CSS; layerAlpha is stored for the next bake paint.
    // The registry-position independence is proven by "a" landing its 0.7
    // on the right canvas: if the diff misrouted by position, either
    // canvas would end up with 0.7 and the other with 1.
    setIntent(ui, "a", "opacity", 0.7);
    ui.intentStore.seedProvenance("a", ["opacity"]);
    applyProjectionAll(ui);

    expect(aCanvas.style.opacity).toBe("0.7");
    expect(bCanvas.style.opacity).toBe("1");
    expect(getLayerAlpha(aCanvas)).toBeCloseTo(0.7);
    expect(getLayerAlpha(bCanvas)).toBe(1);
    expect(getIntent(ui, "b", "opacity")).toBeUndefined();
  });
});

describe("applyProjectionAll: the sweep walks the registry, not the intent store", () => {
  beforeEach(() => {
    installLeafletGlobals();
  });

  afterEach(() => {
    document.body.innerHTML = "";
    vi.clearAllMocks();
    vi.useRealTimers();
  });

  it("keeps an id with stored dimensions even when nothing is registered under it", () => {
    // "Not in the registry" never means "gone": Heatmap and Measure register
    // after the panel attaches, so their ids are unresolvable on the first
    // pass and must not be pruned from the projection.
    const { container, map } = makeOffMapFixture();
    const manager = new LayerController(map, [
      { id: "a", name: "A", role: "overlay", layer: { options: {} } as L.Layer },
    ]);
    manager.ui = new LayerUI(manager, TEST_ENV);
    const ui = manager.ui as LayerUI;
    vi.useFakeTimers();
    manager.attachUI(container);
    vi.advanceTimersByTime(350);
    vi.useRealTimers();

    setIntent(ui, "late", "opacity", 0.3);
    ui.intentStore.seedProvenance("late", ["opacity"]);
    expect(() => applyProjectionAll(ui)).not.toThrow();
    // The record is untouched — the id simply has nothing to write to yet.
    expect(getIntent(ui, "late", "opacity")).toBe(0.3);
    expect(ui.intentStore.dumpProvenance().late).toEqual(["opacity"]);
  });

  it("projectAll treats an empty LayerIntentStore as empty", () => {
    const { container, map } = makeOffMapFixture();
    const manager = new LayerController(map, [
      { id: "a", name: "A", role: "overlay", layer: { options: {} } as L.Layer },
    ]);
    manager.ui = new LayerUI(manager, TEST_ENV);
    const ui = manager.ui as LayerUI;
    vi.useFakeTimers();
    manager.attachUI(container);
    vi.advanceTimersByTime(350);
    vi.useRealTimers();

    ui.intentStore.clearAll();
    expect(() => applyProjectionAll(ui)).not.toThrow();
  });
});

describe("executor: the branches behind the gates", () => {
  beforeEach(() => {
    installLeafletGlobals();
  });

  afterEach(() => {
    document.body.innerHTML = "";
    vi.clearAllMocks();
    vi.useRealTimers();
  });

  const boot = (layers: ConstructorParameters<typeof LayerController>[1]) => {
    const { container, map } = makeOffMapFixture();
    const manager = new LayerController(map, layers);
    manager.ui = new LayerUI(manager, TEST_ENV);
    const ui = manager.ui as LayerUI;
    vi.useFakeTimers();
    manager.attachUI(container);
    vi.advanceTimersByTime(350);
    vi.useRealTimers();
    return { container, map, manager, ui };
  };

  it("removes a layer that is on the map when policy takes it off", () => {
    // The `else if (!op.value && has)` half of the membership branch: the
    // fixture otherwise reports `hasLayer` as false, so the remove side was
    // never reached.
    const { container, map } = makeOffMapFixture();
    const layer = paneCapableLayer();
    map.hasLayer = vi.fn(() => true);
    map.addLayer = vi.fn();
    map.removeLayer = vi.fn();

    const manager = new LayerController(map, [
      { id: "on", name: "On", role: "overlay", layer },
    ]);
    manager.ui = new LayerUI(manager, TEST_ENV);
    const ui = manager.ui as LayerUI;
    vi.useFakeTimers();
    manager.attachUI(container);
    vi.advanceTimersByTime(350);
    vi.useRealTimers();

    map.removeLayer.mockClear();
    map.hasLayer = vi.fn(() => true);
    setIntent(ui, "on", "visible", false);
    ui.intentStore.seedProvenance("on", ["visible"]);
    applyProjection(ui, "on");

    expect(map.removeLayer).toHaveBeenCalledWith(layer);
  });

  it("captures the author's opacity base once, defaulting to 1 when undeclared", () => {
    // `nativeBaseOf` caches on first use; the author's declared `opacity`
    // seeds it, and an undeclared layer falls back to fully opaque. The
    // slider is then a multiplier over that base, so a repeat apply must
    // not compound on its own output.
    const layer = paneCapableLayer();
    const { ui, manager } = boot([{ id: "b", name: "B", role: "overlay", layer }]);
    vi.spyOn(manager, "surfaceFor").mockReturnValue({
      capabilities: { opacity: "native", zoomRange: "none" },
      paneNames: [],
      geometryType: () => "polygon",
    } as unknown as ReturnType<typeof manager.surfaceFor>);

    setIntent(ui, "b", "opacity", 0.5);
    ui.intentStore.seedProvenance("b", ["opacity"]);
    applyProjection(ui, "b");
    expect((layer.options as { opacity?: number }).opacity).toBe(0.5);

    // Reset: the stored value leaves, so the write returns to the author's
    // base rather than to zero, and the mirror reads fully opaque.
    ui.intentStore.clearValue("b", "opacity");
    ui.intentStore.seedProvenance("b", []);
    applyProjection(ui, "b");
    expect((layer.options as { opacity?: number }).opacity).toBe(1);
    expect(manager.layerRegistry.get("b")?.opacity).toBe(1);
  });

  it("an opacity op with no Leaflet layer and no canvas writes nothing", () => {
    // `if (!layer) return` — a stale registry entry whose layer object has
    // already left. Nothing to carry the write, and nothing to throw on.
    const { ui, manager } = boot([
      { id: "stale", name: "Stale", role: "overlay", layer: null as never },
    ]);
    vi.spyOn(manager, "surfaceFor").mockReturnValue({
      capabilities: { opacity: "pane", zoomRange: "none" },
      paneNames: [],
      geometryType: () => "point",
    } as unknown as ReturnType<typeof manager.surfaceFor>);

    setIntent(ui, "stale", "opacity", 0.3);
    ui.intentStore.seedProvenance("stale", ["opacity"]);
    expect(() => applyProjection(ui, "stale")).not.toThrow();
    expect(manager.layerRegistry.get("stale")?.opacity).toBe(1);
  });

  it("a pane write still lands when its element has already left the map", () => {
    // `if (pane)` — a pane released mid-session (teardown racing a write)
    // must be skipped rather than throw.
    const { container, map } = makeOffMapFixture();
    map.getPane = vi.fn(() => null as never);
    const layer = paneCapableLayer({
      // The group holds one migratable leaf, so the carrier probe sees a
      // family the migrator can relocate (an empty group reads as unknown).
      eachLayer: (cb: (l: L.Layer) => void) => cb(paneCapableLayer()),
      getBounds: vi.fn(() => ({ isValid: () => true })),
    });
    const manager = new LayerController(map, [
      { id: "gone", name: "Gone", role: "overlay", layer },
    ]);
    manager.ui = new LayerUI(manager, TEST_ENV);
    const ui = manager.ui as LayerUI;
    vi.useFakeTimers();
    manager.attachUI(container);
    vi.advanceTimersByTime(350);
    vi.useRealTimers();

    setIntent(ui, "gone", "opacity", 0.4);
    ui.intentStore.seedProvenance("gone", ["opacity"]);
    expect(() => applyProjection(ui, "gone")).not.toThrow();
    expect(manager.layerRegistry.get("gone")?.opacity).toBe(0.4);
  });

  it("a ui with an empty LayerIntentStore still projects", () => {
    // The `?? false` fallbacks on both choice axes: `applyProjection`,
    // `intentVisibleOf` and `projectLayer` treat an empty store as "no user
    // choice", so a thin stub degrades to the author default.
    const bare = {
      intentStore: new LayerIntentStore(),
      getAuthorVisible: () => undefined,
      hasAuthorVisible: () => false,
      focusController: { focusingLayerId: null },
      c: {
        layerRegistry: {
          get: vi.fn(() => ({ id: "n", layer: { options: {} } })),
        },
        layers: [],
        findLayer: vi.fn(() => null),
        label: null,
        surfaceFor: vi.fn(() => ({
          capabilities: { opacity: "none", zoomRange: "none" },
          paneNames: [],
          geometryType: () => "point",
        })),
        map: {
          getZoom: vi.fn(() => 5),
          getMinZoom: vi.fn(() => 0),
          getMaxZoom: vi.fn(() => 18),
          hasLayer: vi.fn(() => false),
        },
      },
    } as never;

    const info = { id: "n", layer: { options: {} } } as any;
    const projection = projectLayer(bare, info);
    expect(projection.intent.visible).toBe(true);
    expect(projection.effectiveShown).toBe(true);
    expect(intentVisibleOf(bare, info.id)).toBe(true);
    expect(() => applyProjection(bare, "n")).not.toThrow();
  });

  it("adds an author-visible layer that is not yet on the map", () => {
    // The other half of the membership write: gate 1 holds the executor
    // back from an *unauthorized* add, so this pins the authorized one.
    // Author snapshot says shown, intent has no override, policy is fine —
    // and the map has never been told.
    const layer = paneCapableLayer();
    const { ui, map } = boot([{ id: "a2", name: "A2", role: "overlay", layer }]);
    ui.setAuthorVisible("a2", true);
    (map.addLayer as ReturnType<typeof vi.fn>).mockClear();

    applyProjection(ui, "a2");

    expect(map.addLayer).toHaveBeenCalledWith(layer);
    expect(ui.intentVisible("a2")).toBe(true);
  });

  it("a repeated projection is idempotent when the value already matches", () => {
    // The carrier write is diffed against what is really on the map, so a
    // second pass over unchanged state must not write again: a redundant write
    // is a no-op, not a re-add.
    const layer = paneCapableLayer();
    const { ui, map } = boot([{ id: "dup", name: "Dup", role: "overlay", layer }]);
    const onMap = new Set<unknown>();
    map.hasLayer = vi.fn((l: unknown) => onMap.has(l));
    map.addLayer = vi.fn((l: unknown) => onMap.add(l));
    map.removeLayer = vi.fn((l: unknown) => onMap.delete(l));
    ui.setAuthorVisible("dup", true);

    applyProjection(ui, "dup");
    applyProjection(ui, "dup");

    // The first pass writes the membership; the second sees the carrier
    // already matching and writes nothing.
    expect(map.addLayer).toHaveBeenCalledTimes(1);
    expect(map.removeLayer).not.toHaveBeenCalled();
  });

  it("the dispatcher no-ops when the carrier already matches (exported guard)", () => {
    // The projection diffs `currentShown` against `effectiveShown` first, so
    // the dispatcher's own `op.value === has` no-op branch has no public entry.
    // This is the one direct dispatchStateOp call left in Phase 1: it pins the
    // exported guard's no-op branch, and the exception goes away with the
    // export in Phase 2.
    const layer = paneCapableLayer();
    const { ui, map } = boot([
      { id: "dup-carrier", name: "Dup", role: "overlay", layer },
    ]);
    map.hasLayer = vi.fn(() => true);
    map.addLayer = vi.fn();
    map.removeLayer = vi.fn();

    const wrote = dispatchStateOp(ui, ui.c.layerRegistry.get("dup-carrier")!, {
      type: "visible",
      value: true,
    });

    expect(wrote).toBe(false);
    expect(map.addLayer).not.toHaveBeenCalled();
    expect(map.removeLayer).not.toHaveBeenCalled();
  });

  it("leaves a layer that is already on the map when asked to show it", () => {
    // The third shape of the membership branch: `op.value && has` is neither
    // "add it" nor "remove it" — the layer is where it should already be, so
    // neither side fires. Covered here so the `else if` is the only run
    // path exercised by omission.
    const { container, map } = makeOffMapFixture();
    const layer = paneCapableLayer();
    map.hasLayer = vi.fn(() => true);
    map.addLayer = vi.fn();

    const manager = new LayerController(map, [
      { id: "up", name: "Up", role: "overlay", layer },
    ]);
    manager.ui = new LayerUI(manager, TEST_ENV);
    const ui = manager.ui as LayerUI;
    vi.useFakeTimers();
    manager.attachUI(container);
    vi.advanceTimersByTime(350);
    vi.useRealTimers();

    map.addLayer.mockClear();
    map.removeLayer = vi.fn();
    map.hasLayer = vi.fn(() => true);
    // No `intents.visible` / override, and the author's default was observed as
    // `true` while the layer sits on the map — so intent and policy both
    // say "shown" and the layer is already shown.
    ui.setAuthorVisible("up", true);
    applyProjection(ui, "up");

    expect(map.addLayer).not.toHaveBeenCalled();
    expect(map.removeLayer).not.toHaveBeenCalled();
  });
});

describe("membership invariants: only intent + author snapshot authorise membership", () => {
  beforeEach(() => {
    installLeafletGlobals();
  });

  afterEach(() => {
    document.body.innerHTML = "";
    vi.clearAllMocks();
    vi.useRealTimers();
  });

  /** Boot a manager with one leaflet layer that the author declared
   *  hidden (`show: false`) and is not on the map. No user intent. */
  const bootUnobserved = (id = "x") => {
    const { container, map } = makeOffMapFixture();
    const layer = paneCapableLayer();
    const manager = new LayerController(map, [
      { id, name: id, role: "overlay", layer, show: false },
    ]);
    manager.ui = new LayerUI(manager, TEST_ENV);
    const ui = manager.ui as LayerUI;
    vi.useFakeTimers();
    manager.attachUI(container);
    vi.advanceTimersByTime(350);
    vi.useRealTimers();
    return { map, manager, ui, layer };
  };

  it("a policy-only flip can never add a layer the user has hidden", () => {
    // intent.visible = false (user chose to hide), policy permissive.
    // effectiveShown is false by `intent && policy`, so the projection
    // already says "not shown" — the policy dimension cannot flip it back.
    const { map, ui } = bootUnobserved("hidden");

    setIntent(ui, "hidden", "visible", false);
    ui.intentStore.seedProvenance("hidden", ["visible"]);
    ui.focusController.focusingLayerId = null; // policy permissive

    applyProjectionAll(ui);
    expect(map.addLayer).not.toHaveBeenCalled();
    expect(getIntent(ui, "hidden", "visible")).toBe(false);
  });

  it("dismissing focus after intent=false does not add the layer back", () => {
    // The reverse half of the one-way gate: focus retracts a layer the
    // user has checked on and dismissing focus restores it via the
    // executor's own write path. But intent=false + policy=true must stay
    // false — a policy dimension can only suppress.
    const { map, ui } = bootUnobserved("p");
    setIntent(ui, "p", "visible", false);
    ui.intentStore.seedProvenance("p", ["visible"]);
    ui.focusController.focusingLayerId = null;

    applyProjectionAll(ui);
    expect(map.addLayer).not.toHaveBeenCalled();
    expect(getIntent(ui, "p", "visible")).toBe(false);
  });
});
