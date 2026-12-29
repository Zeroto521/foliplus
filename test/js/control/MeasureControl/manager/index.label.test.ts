// MeasureManager aspect tests: label. Split from the canonical suite; shared builders live in manager.fixture.ts.
import {
  type CollidableLabel,
  createLabelFixture,
  createLayersOpts,
} from "./index.fixture.js";
import { describe, expect, it, vi } from "vitest";

const placeLabels = vi.hoisted(() => vi.fn(() => 0));
vi.mock("#control/MeasureControl/collision.js", () => ({
  placeLabels,
  mapProjector: () => ({ box: () => ({ x: 0, y: 0, w: 64, h: 18 }) }),
}));

const {
  makeLabelMarker,
  flushRaf,
  makeLabelManager,
  install: installLabelFixture,
} = createLabelFixture(placeLabels);
installLabelFixture();

describe("MeasureManager — registerLabel lifecycle", () => {
  it("runs a placement plan on the next frame after registering a label", () => {
    const { manager } = makeLabelManager();
    const marker = makeLabelMarker();

    manager.registerLabel(marker, 60);

    flushRaf();
    expect(placeLabels).toHaveBeenCalledTimes(1);
    expect(
      ((placeLabels.mock.calls as unknown as unknown[][])[0][0] as CollidableLabel[])
        .length,
    ).toBe(1);
  });

  it("passes the collide flag through to placeLabels", () => {
    const { manager } = makeLabelManager({ isLabelCollisionAvoided: true });
    const marker = makeLabelMarker();
    manager.registerLabel(marker, 60);

    flushRaf();
    expect((placeLabels.mock.calls as unknown as unknown[][])[0][2] as boolean).toBe(
      true,
    );
  });

  it("passes collide=false through when detection is off", () => {
    const { manager } = makeLabelManager({ isLabelCollisionAvoided: false });
    const marker = makeLabelMarker();
    manager.registerLabel(marker, 60);

    flushRaf();
    expect((placeLabels.mock.calls as unknown as unknown[][])[0][2] as boolean).toBe(
      false,
    );
  });

  it("isLabelCollisionAvoided defaults to true and flips via setLabelCollide", () => {
    const { manager } = makeLabelManager();
    expect(manager.isLabelCollisionAvoided).toBe(true);

    manager.setLabelCollide(false);
    expect(manager.isLabelCollisionAvoided).toBe(false);
  });

  it("forwards the marker and priority to the label passed into placeLabels", () => {
    const { manager } = makeLabelManager();
    const marker = makeLabelMarker();

    manager.registerLabel(marker, 60);

    flushRaf();
    const label = (
      (placeLabels.mock.calls as unknown as unknown[][])[0][0] as CollidableLabel[]
    )[0]!;
    expect(label.marker).toBe(marker);
    expect(label.priority).toBe(60);
  });

  it("re-plans the live label set when a map-move event fires", () => {
    const { manager, map } = makeLabelManager();
    const marker = makeLabelMarker();

    manager.registerLabel(marker, 60);
    flushRaf();
    const initialCalls = placeLabels.mock.calls.length;

    const moveendCall = (map.on.mock.calls as unknown as [string, () => void][]).find(
      ([ev]) => ev === "moveend",
    )![1];

    moveendCall();
    flushRaf();
    expect(placeLabels.mock.calls.length).toBe(initialCalls + 1);
  });

  it("coalesces multiple same-frame registerLabel calls into one plan", () => {
    const { manager } = makeLabelManager();

    manager.registerLabel(makeLabelMarker(), 60);
    manager.registerLabel(makeLabelMarker(), 60);
    manager.registerLabel(makeLabelMarker(), 60);

    // Two rAF callbacks may be queued (the coalescing guard skips the
    // schedule work, but requestAnimationFrame is still called), so drain
    // them; placeLabels must run exactly once with all three labels.
    flushRaf();
    expect(placeLabels).toHaveBeenCalledTimes(1);
    expect(
      ((placeLabels.mock.calls as unknown as unknown[][])[0][0] as CollidableLabel[])
        .length,
    ).toBe(3);
  });

  it("passes a runtime isLabelCollisionAvoided flip through to the next plan", () => {
    const { manager, map } = makeLabelManager({ isLabelCollisionAvoided: true });
    const marker = makeLabelMarker();
    manager.registerLabel(marker, 60);
    flushRaf();
    expect((placeLabels.mock.calls as unknown as unknown[][])[0][2] as boolean).toBe(
      true,
    );

    const moveendCall = (map.on.mock.calls as unknown as [string, () => void][]).find(
      ([ev]) => ev === "moveend",
    )![1];

    manager.setLabelCollide(false);
    moveendCall();
    flushRaf();
    expect((placeLabels.mock.calls as unknown as unknown[][])[1][2] as boolean).toBe(
      false,
    );
  });

  it("setLabelsVisible hides and restores every chip via visibility", () => {
    const { manager } = makeLabelManager();
    const marker = makeLabelMarker();
    manager.registerLabel(marker, 60);

    manager.setLabelsVisible(false);
    const chip = (marker.getElement() as HTMLElement).querySelector<HTMLElement>(
      ".foliplus-measure-label",
    )!;
    expect(chip.style.visibility).toBe("hidden");

    manager.setLabelsVisible(true);
    expect(chip.style.visibility).toBe("");
  });

  it("registerLabel hides the chip when isLabelShown starts false", () => {
    const { manager } = makeLabelManager({ isLabelShown: false });
    const marker = makeLabelMarker();
    manager.registerLabel(marker, 60);

    const chip = (marker.getElement() as HTMLElement).querySelector<HTMLElement>(
      ".foliplus-measure-label",
    )!;
    expect(chip.style.visibility).toBe("hidden");
  });

  it("styleProvider returns the live isLabelShown and isLabelCollisionAvoided values", () => {
    const { manager, map } = makeLabelManager({ isLabelCollisionAvoided: false });
    const createLayers = (
      map.foliplus!.layerApi as unknown as { createLayers: ReturnType<typeof vi.fn> }
    ).createLayers;
    const opts = createLayers.mock.calls[0][0] as {
      styleProvider: () => Record<string, unknown>;
    };
    expect(opts.styleProvider()).toEqual({ labelShow: true, labelCollide: false });

    manager.setLabelCollide(true);
    expect(opts.styleProvider().labelCollide).toBe(true);
  });

  it("forwards CONFIG.folder to createLayers", () => {
    const { map } = makeLabelManager({ folder: "工具图层" });
    const createLayers = (
      map.foliplus!.layerApi as unknown as { createLayers: ReturnType<typeof vi.fn> }
    ).createLayers;
    const opts = createLayers.mock.calls[0][0] as { folder?: string | null };
    expect(opts.folder).toBe("工具图层");
  });

  it("defaults CONFIG.folder to null when absent", () => {
    const { map } = makeLabelManager();
    const createLayers = (
      map.foliplus!.layerApi as unknown as { createLayers: ReturnType<typeof vi.fn> }
    ).createLayers;
    const opts = createLayers.mock.calls[0][0] as { folder?: string | null };
    expect(opts.folder).toBeNull();
  });

  it("styleDefaultsProvider returns the Python CONFIG snapshot, not live toggles", () => {
    const { manager, map } = makeLabelManager({
      isLabelShown: true,
      isLabelCollisionAvoided: false,
    });
    const createLayers = (
      map.foliplus!.layerApi as unknown as { createLayers: ReturnType<typeof vi.fn> }
    ).createLayers;
    const opts = createLayers.mock.calls[0][0] as {
      styleDefaultsProvider?: () => Record<string, unknown>;
    };
    expect(typeof opts.styleDefaultsProvider).toBe("function");
    expect(opts.styleDefaultsProvider!()).toEqual({
      labelShow: true,
      labelCollide: false,
    });

    // Runtime toggles must not leak into the Reset snapshot.
    manager.setLabelsVisible(false);
    manager.setLabelCollide(true);
    expect(opts.styleDefaultsProvider!()).toEqual({
      labelShow: true,
      labelCollide: false,
    });
  });

  it("a setter repaints without publishing LAYER_STYLE_CHANGED", () => {
    const { manager } = makeLabelManager();
    const emitSpy = vi.spyOn(manager.events, "publish");

    manager.setLabelsVisible(false);

    // The LayerApi funnel (core/layer/runtime/styleCommit) owns the one announcement;
    // the component only repaints.
    expect(emitSpy).not.toHaveBeenCalled();
  });

  it("styleApply reports whether it repainted so the funnel announces once", () => {
    const { map } = makeLabelManager();
    const apply = createLayersOpts(map).styleApply as (patch: unknown) => boolean;

    expect(apply({ label: { is_shown: false, is_collision_avoided: true } })).toBe(
      true,
    );
    expect(apply({ label: { field: "not-a-label-style" } })).toBe(false);
  });

  it("re-plans a smaller set when a label is removed mid-measurement", () => {
    const { manager } = makeLabelManager();
    const a = makeLabelMarker();
    const b = makeLabelMarker();

    const unregisterA = manager.registerLabel(a, 60);
    flushRaf();
    expect(
      ((placeLabels.mock.calls as unknown as unknown[][])[0][0] as CollidableLabel[])
        .length,
    ).toBe(1);

    manager.registerLabel(b, 60);
    flushRaf();
    expect(
      ((placeLabels.mock.calls as unknown as unknown[][])[1][0] as CollidableLabel[])
        .length,
    ).toBe(2);

    unregisterA();
    flushRaf();

    expect(placeLabels).toHaveBeenCalledTimes(3);
    const last = (placeLabels.mock.calls as unknown as unknown[][])[2] as [
      CollidableLabel[],
    ];
    expect(last[0].length).toBe(1);
    expect(last[0][0]!.marker).toBe(b);
  });

  it("skips the planner when the label set is empty after unregistering the last label", () => {
    // planLabels returns early when collidableLabels is empty; unregistering
    // the final label must not pass an empty array into the planner.
    const { manager } = makeLabelManager();
    const marker = makeLabelMarker();

    const unregister = manager.registerLabel(marker, 60);
    flushRaf();
    expect(placeLabels).toHaveBeenCalledTimes(1);

    unregister();
    flushRaf();

    expect(placeLabels).toHaveBeenCalledTimes(1);
  });
});
