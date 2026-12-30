// MeasureManager aspect tests: isLabelShown vs. the collision plan. Unlike
// index.label.test.ts this suite runs the REAL collision planner, so the final
// chip visibility after a placement pass is what gets asserted.
import { createLabelFixture } from "./index.fixture.js";
import { describe, expect, it, vi } from "vitest";

// The fixture builder wants the caller's collision spy; this suite has no
// vi.mock, so it passes an unused stand-in and the real placeLabels runs.
const { makeLabelMarker, flushRaf, makeLabelManager, install } = createLabelFixture(
  vi.fn(),
);
install();

const chipOf = (marker: L.Marker): HTMLElement =>
  (marker.getElement() as HTMLElement).querySelector<HTMLElement>(
    ".foliplus-measure-label",
  )!;

const moveendOf = (map: { on: ReturnType<typeof vi.fn> }): (() => void) =>
  (map.on.mock.calls as [string, () => void][]).find(([ev]) => ev === "moveend")![1];

describe("MeasureManager — isLabelShown versus the collision plan", () => {
  it("keeps a chip hidden when isLabelShown starts false and the first plan runs", () => {
    const { manager } = makeLabelManager({ isLabelShown: false });
    const marker = makeLabelMarker();

    manager.registerLabel(marker, 60);
    flushRaf();

    expect(chipOf(marker).style.visibility).toBe("hidden");
  });

  it("keeps every chip hidden across a map move while isLabelShown is false", () => {
    const { manager, map } = makeLabelManager({ isLabelShown: false });
    const marker = makeLabelMarker();

    manager.registerLabel(marker, 60);
    flushRaf();
    moveendOf(map)();
    flushRaf();

    expect(chipOf(marker).style.visibility).toBe("hidden");
  });

  it("keeps a chip hidden when isLabelShown is turned off while a plan is pending", () => {
    const { manager } = makeLabelManager();
    const marker = makeLabelMarker();

    manager.registerLabel(marker, 60); // schedules a plan for the next frame
    manager.setLabelsVisible(false); // user hides before that frame runs
    flushRaf();

    expect(chipOf(marker).style.visibility).toBe("hidden");
  });

  it("keeps a chip hidden across a map move after the user hides labels", () => {
    const { manager, map } = makeLabelManager();
    const marker = makeLabelMarker();

    manager.registerLabel(marker, 60);
    flushRaf();
    manager.setLabelsVisible(false);

    moveendOf(map)();
    flushRaf();

    expect(chipOf(marker).style.visibility).toBe("hidden");
  });

  it("shows the chip again after isLabelShown is restored", () => {
    const { manager } = makeLabelManager();
    const marker = makeLabelMarker();

    manager.registerLabel(marker, 60);
    manager.setLabelsVisible(false);
    flushRaf();
    expect(chipOf(marker).style.visibility).toBe("hidden");

    manager.setLabelsVisible(true);
    flushRaf();

    expect(chipOf(marker).style.visibility).toBe("");
  });

  it("keeps a chip hidden when both isLabelShown and isLabelCollisionAvoided are off", () => {
    const { manager } = makeLabelManager({
      isLabelShown: false,
      isLabelCollisionAvoided: false,
    });
    const marker = makeLabelMarker();

    manager.registerLabel(marker, 60);
    flushRaf();

    expect(chipOf(marker).style.visibility).toBe("hidden");
  });

  it("still hides a colliding weaker chip while isLabelShown is true (no regression)", () => {
    const { manager } = makeLabelManager();
    const strong = makeLabelMarker();
    const weak = makeLabelMarker();

    manager.registerLabel(strong, 90);
    manager.registerLabel(weak, 10);
    flushRaf();

    expect(chipOf(strong).style.visibility).toBe("");
    expect(chipOf(weak).style.visibility).toBe("hidden");
  });
});
