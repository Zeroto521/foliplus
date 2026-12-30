import { asInvalidInput } from "#test/fixture.js";
import { makeManager } from "./fixture.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as CONST from "#control/ExportControl/const.js";
import type { DragState, ExportManager } from "#control/ExportControl/manager.js";

vi.mock("#platform/locale.js", async () => {
  const real = await vi.importActual("#platform/locale.js");
  const TABLES: Record<string, string> = {
    hint_locked: "Locked: resize with the handles",
    hint_restore: "Restored saved crop area",
    hint_unlocked: "Resize the crop area",
    status_exporting: "Exporting map...",
    status_progress: "Exporting map... ({pct}%)",
    status_success: "Export successful",
  };
  return {
    ...real,
    createScopedTranslator: (_config: { name: string }) => (key: string) =>
      TABLES[key] ?? key,
  };
});

// Hoistable mock for guardBlocked — nudgeCropBoxDelta and other crop module
// paths run startExport through the manager delegate; guardBlocked sits in
// session.ts's startExport so the crop-module tests must neutralize it.
const modeMocks = await vi.hoisted(async () => {
  const { createGuardOnlyModeMocks } =
    await import("#test/core/lifecycle/mode.fixture.js");
  return createGuardOnlyModeMocks();
});

vi.mock("#core/lifecycle/mode.js", async () => {
  const real = (await vi.importActual("#core/lifecycle/mode.js")) as Record<
    string,
    unknown
  >;
  return {
    ...real,
    guardBlocked: modeMocks.guardBlocked,
  };
});

// geotiff bundles web-worker which cannot initialize under vitest --pool=threads.
vi.mock("geotiff", () => ({
  writeArrayBuffer: vi.fn().mockResolvedValue(new ArrayBuffer(0)),
}));
vi.mock("pako", async () => vi.importActual("pako"));

function setCropState(
  manager: ExportManager,
  rect = { left: 10, top: 10, width: 100, height: 100 },
) {
  const box = document.createElement("div");
  manager.cropState = {
    rect,
    isLocked: false,
    box,
    overlay: box,
    actions: box,
    geoBounds: undefined,
  };
}

describe("cropMethods — resetCropBox / nudgeCropBox", () => {
  let manager: ExportManager;

  beforeEach(() => {
    manager = makeManager();
    setCropState(manager);
    manager.mapContainer.getBoundingClientRect = () =>
      ({ width: 500, height: 400 }) as DOMRect;
  });

  it("resetCropBox restores the default centered box", () => {
    manager.cropState!.rect = { left: 10, top: 10, width: 100, height: 100 };
    manager.resetCropBox();
    // defaultRect with a 500x400 map and PADDING_RATIO 0.25
    expect(manager.cropState!.rect).toEqual({
      left: 125,
      top: 100,
      width: 250,
      height: 200,
    });
    expect(manager.updateBoxStyle).toHaveBeenCalled();
    expect(manager.showHintWithInfo).toHaveBeenCalled();
  });

  it("resetCropBox is a no-op when locked", () => {
    manager.cropState!.isLocked = true;
    manager.cropState!.rect = { left: 10, top: 10, width: 100, height: 100 };
    manager.resetCropBox();
    expect(manager.cropState!.rect).toEqual({
      left: 10,
      top: 10,
      width: 100,
      height: 100,
    });
    expect(manager.updateBoxStyle).not.toHaveBeenCalled();
  });

  it("nudgeCropBox moves right by NUDGE_STEP", () => {
    manager.cropState!.rect = { left: 100, top: 100, width: 100, height: 100 };
    manager.nudgeCropBox("ArrowRight");
    expect(manager.cropState!.rect.left).toBe(100 + CONST.CROP.NUDGE_STEP);
    expect(manager.updateBoxStyle).toHaveBeenCalled();
  });

  it("nudgeCropBox moves left by NUDGE_STEP", () => {
    manager.cropState!.rect = { left: 100, top: 100, width: 100, height: 100 };
    manager.nudgeCropBox("ArrowLeft");
    expect(manager.cropState!.rect.left).toBe(100 - CONST.CROP.NUDGE_STEP);
  });

  it("applyRect is a no-op without a crop box", () => {
    manager.cropState = null;
    // applyRect guards against a missing crop box; call it directly (private).
    manager.applyRect({ left: 0, top: 0, width: 50, height: 50 });
    expect(manager.updateBoxStyle).not.toHaveBeenCalled();
    expect(manager.showHintWithInfo).not.toHaveBeenCalled();
  });

  it("nudgeCropBox suppresses the box transition and does not refresh the hint", () => {
    // Keyboard auto-repeat fires several keydowns per second; the box's default
    // transition would make each nudge chase the input instead of tracking it,
    // so nudge adds the .dragging class (same suppression as mouse dragging).
    // And since the size never changes, the hint text is unchanged — refreshing
    // it would rebuild the element and re-run its entry animation every press.
    manager.nudgeCropBox("ArrowRight");
    expect(manager.cropState!.box.classList.contains(CONST.CLASSES.DRAGGING)).toBe(
      true,
    );
    expect(manager.showHintWithInfo).not.toHaveBeenCalled();
  });

  it("onKeyUp restores the box transition suppressed by nudging", () => {
    manager.nudgeCropBox("ArrowDown");
    expect(manager.cropState!.box.classList.contains(CONST.CLASSES.DRAGGING)).toBe(
      true,
    );

    manager.onKeyUp({ key: "ArrowDown" } as KeyboardEvent);
    expect(manager.cropState!.box.classList.contains(CONST.CLASSES.DRAGGING)).toBe(
      false,
    );
  });

  it("onKeyUp for an arrow key stops the smooth-nudge loop", () => {
    // keyup is the release signal that must stop the rafLoop — without it the
    // loop keeps ticking at ~60Hz and the box drifts forever after a single
    // press. The loop is stored on manager.nudgeLoop (via the private
    // nudgeStart/nudgeStop pair) so we can assert it's cleared after keyup.
    manager.nudgeCropBox("ArrowRight");

    // Simulate the loop the manager would create on a real keydown.
    const loopStop = vi.fn();
    manager.nudgeLoop = { start: vi.fn(), stop: loopStop };

    manager.onKeyUp({ key: "ArrowRight" } as KeyboardEvent);
    expect(loopStop).toHaveBeenCalledTimes(1);
    expect(manager.nudgeLoop).toBeUndefined();
  });

  it("onKeyUp ignores non-arrow keys and a missing crop box", () => {
    manager.onKeyUp({ key: "Enter" } as KeyboardEvent);
    expect(manager.cropState!.box.classList.contains(CONST.CLASSES.DRAGGING)).toBe(
      false,
    );

    manager.cropState = null;
    manager.onKeyUp({ key: "ArrowLeft" } as KeyboardEvent);
  });

  it("nudgeCropBox moves up and clamps at the map top edge", () => {
    manager.cropState!.rect = { left: 100, top: 0, width: 100, height: 100 };
    manager.nudgeCropBox("ArrowUp");
    expect(manager.cropState!.rect.top).toBe(0);
  });

  it("nudgeCropBox clamps right edge to the map width", () => {
    manager.cropState!.rect = { left: 400, top: 100, width: 100, height: 100 };
    manager.nudgeCropBox("ArrowRight");
    expect(manager.cropState!.rect.left).toBe(500 - 100);
  });

  it("nudgeCropBox is a no-op when locked", () => {
    manager.cropState!.isLocked = true;
    const before = { ...manager.cropState!.rect };
    manager.nudgeCropBox("ArrowRight");
    expect(manager.cropState!.rect).toEqual(before);
  });

  it("nudgeStop does not throw when the box is removed mid-nudge", () => {
    manager.nudgeCropBox("ArrowRight");
    manager.cropState = null;
    expect(() => manager.nudgeStop()).not.toThrow();
  });
});

describe("cropMethods — checkPixelLimit", () => {
  let manager: ExportManager;

  beforeEach(() => {
    manager = makeManager();
  });

  it("checkPixelLimit sets isPixelOverLimit when over maxPixels", () => {
    window.CONFIG.maxPixels = 10000; // 100x100
    manager.checkPixelLimit({ left: 0, top: 0, width: 200, height: 200 });
    expect(manager.isPixelOverLimit).toBe(true);
  });

  it("checkPixelLimit does not flag when under maxPixels", () => {
    window.CONFIG.maxPixels = 10000;
    manager.checkPixelLimit({ left: 0, top: 0, width: 50, height: 50 });
    expect(manager.isPixelOverLimit).toBe(false);
  });

  it("checkPixelLimit does not flag when maxPixels is null", () => {
    window.CONFIG.maxPixels = null;
    manager.checkPixelLimit({ left: 0, top: 0, width: 9999, height: 9999 });
    expect(manager.isPixelOverLimit).toBe(false);
  });

  // The limit judges the exported image (crop CSS size × scale), exactly as
  // the renderer computes it: sw = round(width*scale), sh = round(height*scale).
  it("flags a crop whose exported size exceeds maxPixels at the default scale", () => {
    window.CONFIG.maxPixels = 10_240_000;
    window.CONFIG.scale = 2;
    // 3200x3200 CSS exports at 6400x6400 = 40.96M pixels: over the limit.
    manager.checkPixelLimit({ left: 0, top: 0, width: 3200, height: 3200 });
    expect(manager.isPixelOverLimit).toBe(true);
  });

  it("allows a crop whose exported size exactly equals maxPixels", () => {
    window.CONFIG.maxPixels = 10_240_000;
    window.CONFIG.scale = 2;
    // 1600x1600 CSS exports at 3200x3200 = 10.24M: equal is allowed (strict >).
    manager.checkPixelLimit({ left: 0, top: 0, width: 1600, height: 1600 });
    expect(manager.isPixelOverLimit).toBe(false);
  });

  it("rounds the exported size like the renderer (non-square, fractional CSS)", () => {
    window.CONFIG.maxPixels = 100;
    window.CONFIG.scale = 1.5;
    // round(10.4*1.5)=16, round(4.3*1.5)=6 -> 96 <= 100 allowed. Without the
    // renderer's rounding the product is 15.6*6.45=100.62 > 100, so this
    // case only passes when the limit rounds exactly like the renderer.
    manager.checkPixelLimit({ left: 0, top: 0, width: 10.4, height: 4.3 });
    expect(manager.isPixelOverLimit).toBe(false);
    // round(10.4*1.5)=16, round(4.4*1.5)=7 -> 112 > 100 flagged.
    manager.checkPixelLimit({ left: 0, top: 0, width: 10.4, height: 4.4 });
    expect(manager.isPixelOverLimit).toBe(true);
  });

  it("keeps the old crop-area verdict at scale 1", () => {
    window.CONFIG.maxPixels = 10000;
    window.CONFIG.scale = 1;
    manager.checkPixelLimit({ left: 0, top: 0, width: 200, height: 200 });
    expect(manager.isPixelOverLimit).toBe(true);
    manager.checkPixelLimit({ left: 0, top: 0, width: 50, height: 50 });
    expect(manager.isPixelOverLimit).toBe(false);
  });

  it("falls back to 1 when scale is unusable and devicePixelRatio is 0", () => {
    window.CONFIG.maxPixels = 100;
    window.CONFIG.scale = Number.NaN;
    const dpr = Object.defineProperty(window, "devicePixelRatio", {
      value: 0,
      configurable: true,
    });
    manager.checkPixelLimit({ left: 0, top: 0, width: 10, height: 10 });
    // Scale resolves to 1: 10*10 = 100, exactly at the limit — allowed.
    expect(manager.isPixelOverLimit).toBe(false);
    void dpr;
  });

  it("falls back to devicePixelRatio when scale is not a usable number", () => {
    window.CONFIG.maxPixels = 100;
    window.CONFIG.scale = "2" as unknown as number;
    const dpr = Object.defineProperty(window, "devicePixelRatio", {
      value: 3,
      configurable: true,
    });
    manager.checkPixelLimit({ left: 0, top: 0, width: 10, height: 10 });
    // Exported at DPR 3: 30*30=900 > 100.
    expect(manager.isPixelOverLimit).toBe(true);
    void dpr;
  });
});

describe("cropMethods — pointer drag", () => {
  let manager: ExportManager;

  beforeEach(() => {
    manager = makeManager();
    setCropState(manager);
  });

  function makePointerEvent(
    opts: {
      clientX?: number;
      clientY?: number;
      pointerId?: number | null;
      buttons?: number;
      target?: Element | Document;
    } = {},
  ) {
    const target = opts.target ?? document.createElement("div");
    const ev = new PointerEvent("pointerdown", {
      clientX: opts.clientX ?? 0,
      clientY: opts.clientY ?? 0,
      pointerId: opts.pointerId ?? 1,
      bubbles: true,
      buttons: opts.buttons ?? 0,
    });
    Object.defineProperty(ev, "target", { value: target });
    if (opts.pointerId === null) {
      Object.defineProperty(ev, "pointerId", { value: null });
    }
    vi.spyOn(ev, "preventDefault");
    vi.spyOn(ev, "stopImmediatePropagation");
    vi.spyOn(ev, "stopPropagation");
    return ev;
  }

  /** A live drag, with the pointer bookkeeping the interrupt path needs. The
   *  fields default here so a test states only what it is about. */
  const drag = (overrides: Partial<DragState> = {}): DragState => ({
    isDragging: true,
    dragType: "br",
    lastX: 150,
    lastY: 130,
    pointerId: 7,
    captureTarget: null,
    ...overrides,
  });

  function makeDraggableContainer(width = 500, height = 400) {
    const container = manager.map.getContainer();
    container.getBoundingClientRect = () => ({
      left: 0,
      top: 0,
      width,
      height,
      right: width,
      bottom: height,
    });
    return container;
  }

  it("onPointerDown sets dragging true for box body", () => {
    const box = document.createElement("div");
    box.classList.add(CONST.CLASSES.EXPORT_BOX);
    manager.cropState!.box = box;
    const event = makePointerEvent({ target: box, clientX: 100, clientY: 100 });

    manager.onPointerDown(event);

    expect(manager.dragState.isDragging).toBe(true);
    expect(manager.dragState.dragType).toBe("move");
    expect(event.preventDefault).toHaveBeenCalled();
  });

  it("onPointerDown captures the pointer on the box", () => {
    const box = document.createElement("div");
    box.classList.add(CONST.CLASSES.EXPORT_BOX);
    box.setPointerCapture = vi.fn();
    manager.cropState!.box = box;
    const event = makePointerEvent({ target: box, pointerId: 42 });

    manager.onPointerDown(event);

    expect(box.setPointerCapture).toHaveBeenCalledWith(42);
  });

  it("onPointerDown still starts the drag if capture throws", () => {
    const box = document.createElement("div");
    box.classList.add(CONST.CLASSES.EXPORT_BOX);
    box.setPointerCapture = vi.fn(() => {
      throw new Error("capture failed");
    });
    manager.cropState!.box = box;

    manager.onPointerDown(makePointerEvent({ target: box }));

    expect(manager.dragState.isDragging).toBe(true);
  });

  it("onPointerDown ignores a press outside the box and handles", () => {
    const outside = document.createElement("div");
    const event = makePointerEvent({ target: outside });

    manager.onPointerDown(event);

    expect(manager.dragState.isDragging).toBe(false);
    expect(event.preventDefault).not.toHaveBeenCalled();
  });

  it("onPointerDown sets dragType for a handle", () => {
    const handle = document.createElement("div");
    handle.classList.add(CONST.CLASSES.HANDLE);
    handle.dataset.pos = "tl";
    manager.cropState!.box = document.createElement("div");

    manager.onPointerDown(makePointerEvent({ target: handle }));

    expect(manager.dragState.dragType).toBe("tl");
  });

  it("onPointerDown sets dragType move for the center", () => {
    const center = document.createElement("div");
    center.classList.add(CONST.CLASSES.EXPORT_CROP_CENTER);
    manager.cropState!.box = document.createElement("div");

    manager.onPointerDown(makePointerEvent({ target: center }));

    expect(manager.dragState.dragType).toBe("move");
  });

  it("onPointerDown ignores the press when the box is locked", () => {
    manager.cropState!.isLocked = true;
    const box = document.createElement("div");
    box.classList.add(CONST.CLASSES.EXPORT_BOX);
    manager.cropState!.box = box;
    const event = makePointerEvent({ target: box });

    manager.onPointerDown(event);

    expect(manager.dragState.isDragging).toBe(false);
    expect(event.preventDefault).not.toHaveBeenCalled();
  });

  it("onPointerDown handle without data-pos falls back to a null drag type", () => {
    const handle = document.createElement("div");
    handle.classList.add(CONST.CLASSES.HANDLE);
    manager.cropState!.box = document.createElement("div");

    manager.onPointerDown(makePointerEvent({ target: handle }));

    expect(manager.dragState.isDragging).toBe(true);
    expect(manager.dragState.dragType).toBeNull();
  });

  it("onPointerMove with a null drag type leaves the rect unchanged", () => {
    const rect = { left: 20, top: 20, width: 100, height: 80 };
    manager.cropState!.rect = rect;
    manager.dragState.isDragging = true;
    manager.dragState.dragType = null;
    manager.dragState.lastX = 10;
    manager.dragState.lastY = 10;
    makeDraggableContainer();

    manager.onPointerMove(makePointerEvent({ clientX: 30, clientY: 40 }));

    expect(manager.cropState!.rect).toEqual(rect);
  });

  it("onPointerDown cancels the press so mousedown cannot also fire", () => {
    const box = document.createElement("div");
    box.classList.add(CONST.CLASSES.EXPORT_BOX);
    manager.cropState!.box = box;
    const event = makePointerEvent({ target: box });

    manager.onPointerDown(event);

    expect(event.preventDefault).toHaveBeenCalled();
    expect(event.stopImmediatePropagation).toHaveBeenCalled();
  });

  it("onPointerDown does not claim a press outside the box", () => {
    const outside = document.createElement("div");
    const event = makePointerEvent({ target: outside });

    manager.onPointerDown(event);

    expect(manager.dragState.isDragging).toBe(false);
  });

  it("onPointerMove moves the box when dragging move", () => {
    manager.cropState!.rect = { left: 50, top: 50, width: 100, height: 80 };
    manager.dragState = drag({ dragType: "move", lastX: 100, lastY: 100 });
    makeDraggableContainer();

    manager.onPointerMove(makePointerEvent({ clientX: 130, clientY: 120 }));

    expect(manager.cropState!.rect.left).toBe(80);
    expect(manager.cropState!.rect.top).toBe(70);
    expect(manager.updateBoxStyle).toHaveBeenCalled();
  });

  it("onPointerMove does not advance the anchor when not dragging", () => {
    manager.cropState!.rect = { left: 50, top: 50, width: 100, height: 80 };
    manager.dragState.isDragging = false;
    makeDraggableContainer();

    manager.onPointerMove(makePointerEvent({ clientX: 200, clientY: 200 }));

    // Not dragging → early return; lastX/lastY are untouched.
    expect(manager.dragState.lastX).toBe(0);
    expect(manager.dragState.lastY).toBe(0);
  });

  it("onPointerMove resizes from a handle", () => {
    manager.cropState!.rect = { left: 50, top: 50, width: 100, height: 80 };
    manager.dragState = drag();
    makeDraggableContainer(500, 400);

    manager.onPointerMove(makePointerEvent({ clientX: 170, clientY: 150 }));

    expect(manager.cropState!.rect.width).toBe(120);
    expect(manager.cropState!.rect.height).toBe(100);
  });

  it("onPointerMove resizes from a left handle", () => {
    manager.cropState!.rect = { left: 50, top: 50, width: 100, height: 80 };
    manager.dragState = drag({ dragType: "l", lastX: 100, lastY: 100 });
    makeDraggableContainer();

    manager.onPointerMove(makePointerEvent({ clientX: 130, clientY: 100 }));

    expect(manager.cropState!.rect.left).toBe(80);
    expect(manager.cropState!.rect.width).toBe(70);
  });

  it("onPointerMove clamps a left handle at MIN_SIZE when shrinking from the left", () => {
    // Dragging the left handle rightward shrinks the box; the shrink is
    // capped so the width never drops below CONST.CROP.MIN_SIZE — regardless
    // of where the pointer lands.
    manager.cropState!.rect = { left: 10, top: 50, width: 100, height: 80 };
    manager.dragState = drag({ dragType: "l", lastX: 100, lastY: 100 });
    makeDraggableContainer();

    manager.onPointerMove(makePointerEvent({ clientX: 200, clientY: 100 }));

    // dx = 100, but the allowed shrink is width - MIN_SIZE = 60.
    expect(manager.cropState!.rect.left).toBe(10 + 60);
    expect(manager.cropState!.rect.width).toBe(40);
  });

  it("onPointerMove resizes from a top handle", () => {
    manager.cropState!.rect = { left: 50, top: 50, width: 100, height: 80 };
    manager.dragState = drag({ dragType: "t", lastX: 100, lastY: 100 });
    makeDraggableContainer();

    manager.onPointerMove(makePointerEvent({ clientX: 100, clientY: 130 }));

    expect(manager.cropState!.rect.top).toBe(80);
    expect(manager.cropState!.rect.height).toBe(50);
  });

  it("onPointerMove clamps a top handle at MIN_SIZE when shrinking from the top", () => {
    // Dragging the top handle downward shrinks the box; the shrink is capped
    // by MIN_SIZE so the height never collapses below the drag threshold.
    manager.cropState!.rect = { left: 50, top: 10, width: 100, height: 80 };
    manager.dragState = drag({ dragType: "t", lastX: 100, lastY: 100 });
    makeDraggableContainer();

    manager.onPointerMove(makePointerEvent({ clientX: 100, clientY: 200 }));

    // dy = 100, but the allowed shrink is height - MIN_SIZE = 40.
    expect(manager.cropState!.rect.top).toBe(10 + 40);
    expect(manager.cropState!.rect.height).toBe(40);
  });

  it("onPointerMove ignores a move after the crop box is gone", () => {
    manager.dragState = drag({ dragType: "move", lastX: 100, lastY: 100 });
    manager.cropState = null;
    makeDraggableContainer();

    manager.onPointerMove(makePointerEvent({ clientX: 130, clientY: 120 }));

    expect(manager.updateBoxStyle).not.toHaveBeenCalled();
  });

  it("onPointerUp releases the pointer and resets drag state", () => {
    const target = document.createElement("div");
    target.setPointerCapture = vi.fn();
    target.hasPointerCapture = vi.fn(() => true);
    target.releasePointerCapture = vi.fn();
    manager.dragState = drag({ dragType: "move", lastX: 0, lastY: 0 });
    manager.cropState!.box = document.createElement("div");

    manager.onPointerUp(makePointerEvent({ target, pointerId: 7 }));

    expect(manager.dragState.isDragging).toBe(false);
    expect(manager.dragState.dragType).toBeNull();
    expect(target.releasePointerCapture).toHaveBeenCalledWith(7);
  });

  it("onPointerUp unregisters the drag listeners", () => {
    const cleanup = vi.fn();
    manager.dragCleanup = cleanup;
    manager.dragState.isDragging = true;

    manager.onPointerUp(
      makePointerEvent({ target: document.createElement("div"), pointerId: null }),
    );

    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(manager.dragCleanup).toBeUndefined();
  });

  it("onPointerUp does not unregister when the gesture never started", () => {
    const cleanup = vi.fn();
    manager.dragCleanup = cleanup;
    manager.dragState.isDragging = false;

    manager.onPointerUp(
      makePointerEvent({ target: document.createElement("div"), pointerId: null }),
    );

    expect(cleanup).not.toHaveBeenCalled();
    expect(manager.dragCleanup).toBe(cleanup);
  });

  it("onPointerUp does not touch the box when the gesture never started", () => {
    manager.dragState.isDragging = false;
    const box = document.createElement("div");
    manager.cropState!.box = box;

    manager.onPointerUp(makePointerEvent({ target: box, pointerId: 1 }));

    expect(box.classList.contains(CONST.CLASSES.DRAGGING)).toBe(false);
  });

  it("onPointerUp ignores a non-element target", () => {
    manager.dragState.isDragging = true;
    manager.cropState!.box = document.createElement("div");

    manager.onPointerUp(makePointerEvent({ target: document, pointerId: 1 }));

    expect(manager.dragState.isDragging).toBe(false);
  });

  describe("an interrupted drag (no pointerup is delivered)", () => {
    /** What the manager looks like once the gesture really ended. */
    const expectIdle = () => {
      expect(manager.dragState.isDragging).toBe(false);
      expect(manager.dragState.dragType).toBeNull();
      expect(manager.dragState.pointerId).toBeNull();
      expect(manager.dragState.captureTarget).toBeNull();
      expect(manager.dragCleanup).toBeUndefined();
      // The session is the gesture: gone means the ending really ran.
      expect(manager.dragSession).toBeNull();
    };

    /** Start a real gesture through the press path, so the subscription the
     *  interrupt travels is the one production installs. */
    const beginDrag = (pointerId = 7): HTMLElement => {
      const handle = document.createElement("div");
      handle.classList.add(CONST.CLASSES.HANDLE);
      handle.dataset.pos = "br";
      handle.setPointerCapture = vi.fn();
      handle.hasPointerCapture = vi.fn(() => true);
      handle.releasePointerCapture = vi.fn();
      const box = document.createElement("div");
      box.appendChild(handle);
      manager.cropState!.box = box;
      manager.onPointerDown(
        makePointerEvent({
          target: handle,
          clientX: 120,
          clientY: 110,
          pointerId,
        }),
      );
      return handle;
    };

    it("a window blur ends the drag and gives the capture back", () => {
      // The reported shape: drag a handle, alt-tab away. No pointerup ever
      // arrives, so without an interrupt the box stops one delta short and the
      // next press inherits a stale anchor.
      const handle = beginDrag(11);
      expect(manager.dragState.isDragging).toBe(true);
      expect(manager.dragState.pointerId).toBe(11);

      window.dispatchEvent(new Event("blur"));

      expectIdle();
      // A blur names no target, so the capture is released through the one the
      // pointerdown recorded.
      expect(handle.releasePointerCapture).toHaveBeenCalledWith(11);
    });

    it("a hidden tab ends the drag too", () => {
      beginDrag();
      const state = Object.getOwnPropertyDescriptor(
        Document.prototype,
        "visibilityState",
      );
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        get: () => "hidden",
      });

      document.dispatchEvent(new Event("visibilitychange"));

      expectIdle();
      if (state) Object.defineProperty(document, "visibilityState", state);
    });

    it("re-enables the box transition after the interrupt", () => {
      beginDrag();
      expect(manager.cropState!.box.classList.contains(CONST.CLASSES.DRAGGING)).toBe(
        true,
      );

      window.dispatchEvent(new Event("blur"));

      // Left on, the next non-drag layout would animate from the interrupted
      // position instead of jumping to the final one.
      expect(manager.cropState!.box.classList.contains(CONST.CLASSES.DRAGGING)).toBe(
        false,
      );
    });

    it("is idempotent: repeated interrupts and a late release", () => {
      // Several signals can describe one interruption, and the browser may
      // still deliver the release afterwards.
      beginDrag();
      window.dispatchEvent(new Event("blur"));
      window.dispatchEvent(new Event("blur"));
      document.dispatchEvent(new Event("visibilitychange"));
      expect(() =>
        manager.onPointerUp(makePointerEvent({ target: document, pointerId: 7 })),
      ).not.toThrow();
      expectIdle();
    });

    it("ignores a cancel that names another pointer", () => {
      const handle = beginDrag(21);

      const cancel = new PointerEvent("pointercancel", { bubbles: true });
      Object.defineProperty(cancel, "pointerId", { value: 22 });
      window.dispatchEvent(cancel);

      // The gesture belongs to pointer 21 and must survive pointer 22's cancel.
      expect(manager.dragState.isDragging).toBe(true);
      expect(handle.releasePointerCapture).not.toHaveBeenCalled();
    });

    it("an interrupt after the drag already ended is harmless", () => {
      // A press, a release, then a blur: the subscription went with the
      // release, so the interrupt must not resurrect anything.
      beginDrag();
      manager.onPointerUp(
        makePointerEvent({ target: document.createElement("div"), pointerId: 7 }),
      );
      const before = manager.dragState.isDragging;

      expect(() => window.dispatchEvent(new Event("blur"))).not.toThrow();

      expect(manager.dragState.isDragging).toBe(before);
      expect(manager.dragSession).toBeNull();
    });

    it("ends the drag on a move whose button is already up", () => {
      // The release happened in another window, so this page never receives a
      // pointerup — and a focus change may not have blurred it either (a second
      // monitor, a window that never lost focus). The move itself carries the
      // truth: no button is down, so the gesture is over.
      beginDrag();
      const rect = manager.cropState!.rect;
      const before = { ...rect };

      manager.onPointerMove(
        makePointerEvent({
          clientX: 200,
          clientY: 180,
          pointerId: 7,
          buttons: 0,
          target: document.createElement("div"),
        }),
      );

      expect(manager.dragState.isDragging).toBe(false);
      expect(manager.dragState.dragType).toBeNull();
      expect(manager.dragState.pointerId).toBeNull();
      expect(manager.dragCleanup).toBeUndefined();
      // The box does not grow: the move ended the gesture instead of applying.
      expect(manager.cropState!.rect).toEqual(before);
    });

    it("keeps dragging on a move whose button is still down", () => {
      // The counterpart: a normal move must still resize.
      beginDrag();
      const before = { ...manager.cropState!.rect };

      manager.onPointerMove(
        makePointerEvent({
          clientX: 220,
          clientY: 190,
          pointerId: 7,
          buttons: 1,
          target: document.createElement("div"),
        }),
      );

      expect(manager.dragState.isDragging).toBe(true);
      expect(manager.cropState!.rect).not.toEqual(before);
    });

    it("refuses a second pointer instead of leaking the first gesture", () => {
      // A second press mid-drag would overwrite dragCleanup and the interrupt
      // subscription, so the first pair could never be released and the first
      // session would become unreachable.
      const handle = beginDrag(7);
      const firstCleanup = manager.dragCleanup;
      const firstSession = manager.dragSession;
      expect(firstCleanup).toBeTypeOf("function");
      expect(firstSession).not.toBeNull();
      const rectBefore = { ...manager.cropState!.rect };

      manager.onPointerDown(
        makePointerEvent({
          target: handle,
          clientX: 400,
          clientY: 300,
          pointerId: 8,
        }),
      );

      // Nothing taken over: same session, same cleanups, same geometry.
      expect(manager.dragState.pointerId).toBe(7);
      expect(manager.dragCleanup).toBe(firstCleanup);
      expect(manager.dragSession).toBe(firstSession);
      expect(manager.cropState!.rect).toEqual(rectBefore);
    });

    it("handles a press whose pointer id is unknown", () => {
      // Older synthetic events and some pointer implementations report no id;
      // the gesture must still start and end cleanly.
      const handle = document.createElement("div");
      handle.classList.add(CONST.CLASSES.HANDLE);
      handle.dataset.pos = "br";
      handle.setPointerCapture = vi.fn();
      handle.hasPointerCapture = vi.fn(() => true);
      handle.releasePointerCapture = vi.fn();
      const box = document.createElement("div");
      box.appendChild(handle);
      manager.cropState!.box = box;

      manager.onPointerDown(
        makePointerEvent({
          target: handle,
          clientX: 120,
          clientY: 110,
          pointerId: null,
        }),
      );

      expect(manager.dragState.isDragging).toBe(true);
      expect(manager.dragState.pointerId).toBeNull();
      expect(manager.dragSession).not.toBeNull();
    });

    it("a release with no event still gives the recorded capture back", () => {
      // An interrupt names no event at all; the capture recorded at press time
      // is the only handle left on it.
      const handle = beginDrag(13);

      // negative: interrupt path carries no event (dragEndEvent fallback)
      manager.onPointerUp(asInvalidInput<PointerEvent>(null));

      expect(manager.dragState.isDragging).toBe(false);
      expect(manager.dragSession).toBeNull();
      expect(handle.releasePointerCapture).toHaveBeenCalledWith(13);
    });

    it("ends the session after the drag really ends", () => {
      beginDrag();
      expect(manager.dragSession).not.toBeNull();

      manager.onPointerUp(
        makePointerEvent({ target: document.createElement("div"), pointerId: 7 }),
      );

      expect(manager.dragSession).toBeNull();
      // A later interrupt must not reach the finished gesture.
      expect(() => window.dispatchEvent(new Event("blur"))).not.toThrow();
      expect(manager.dragSession).toBeNull();
    });
  });

  it("onPointerCancel releases the drag like pointerup", () => {
    manager.dragState.isDragging = true;
    manager.cropState!.box = document.createElement("div");

    manager.onPointerCancel(
      makePointerEvent({ target: document.createElement("div"), pointerId: null }),
    );

    expect(manager.dragState.isDragging).toBe(false);
    expect(manager.dragState.dragType).toBeNull();
  });

  it("onPointerMove accumulates deltas across events without drift", () => {
    // The incremental model telescopes the deltas; clamping on one frame
    // must not leak an offset into the next frame.
    const startX = 100;
    const startY = 50;
    const travelX = 60;
    const travelY = 30;
    manager.cropState!.rect = { left: startX, top: startY, width: 50, height: 40 };
    manager.dragState = drag({ dragType: "move", lastX: startX, lastY: startY });
    makeDraggableContainer(500, 400);
    const steps: Array<[number, number]> = [];
    let x = startX;
    let y = startY;
    for (let i = 0; i < 6; i++) {
      x += Math.ceil(travelX / 6);
      y += Math.ceil(travelY / 6);
      steps.push([x, y]);
    }
    for (const [x2, y2] of steps) {
      manager.onPointerMove(makePointerEvent({ clientX: x2, clientY: y2 }));
    }
    expect(manager.cropState!.rect.left).toBe(startX + travelX);
    expect(manager.cropState!.rect.top).toBe(startY + travelY);
  });
});

describe("cropMethods — nudge continuous stream", () => {
  let manager: ExportManager;
  let container: HTMLElement;

  beforeEach(async () => {
    vi.useFakeTimers();
    // Start from a known clock so performance.now() is deterministic.
    vi.setSystemTime(new Date(2000, 0, 1));

    manager = makeManager(setTimeout);
    container = manager.map.getContainer();
    document.body.appendChild(container);
    container.getBoundingClientRect = () =>
      ({ left: 0, top: 0, width: 500, height: 400 }) as DOMRect;
    setCropState(manager, { left: 100, top: 100, width: 100, height: 100 });
  });

  afterEach(() => {
    vi.useRealTimers();
    if (container && document.body.contains(container)) {
      document.body.removeChild(container);
    }
  });

  it("tap yields exactly one sync step, no continuous stream", async () => {
    manager.onKeyDown({ key: "ArrowRight" } as KeyboardEvent);
    expect(manager.cropState!.rect.left).toBe(100 + CONST.CROP.NUDGE_STEP);

    // Hold well past the delay WITHOUT releasing — the loop should be ticking
    // but we haven't called keyup yet. Advance past the gate.
    vi.setSystemTime(new Date(2000, 0, 1, 0, 0, 0, 350));
    await vi.advanceTimersByTimeAsync(300);

    // Still exactly the sync step — per-frame deltas only apply AFTER the gate.
    expect(manager.cropState!.rect.left).toBe(100 + CONST.CROP.NUDGE_STEP);

    // Release. No further motion should happen.
    manager.onKeyUp({ key: "ArrowRight" } as KeyboardEvent);
    const finalLeft = manager.cropState!.rect.left;
    await vi.advanceTimersByTimeAsync(100);
    expect(manager.cropState!.rect.left).toBe(finalLeft);
  });

  it("hold past NUDGE_HOLD_DELAY triggers continuous fractional motion", async () => {
    const realDelta = manager.nudgeCropBoxDelta.bind(manager);
    vi.spyOn(manager, "nudgeCropBoxDelta").mockImplementation(
      (dx: number, dy: number) => realDelta(dx, dy),
    );

    manager.onKeyDown({ key: "ArrowRight" } as KeyboardEvent);
    expect(manager.cropState!.rect.left).toBe(100 + CONST.CROP.NUDGE_STEP);

    const startLeft = manager.cropState!.rect.left;
    for (let i = 0; i < 30; i++) {
      vi.setSystemTime(new Date(2000, 0, 1, 0, 0, 0, 16 + i * 16));
      await vi.advanceTimersByTimeAsync(16);
    }

    expect(manager.cropState!.rect.left).toBeGreaterThan(startLeft);
    expect(vi.mocked(manager.nudgeCropBoxDelta).mock.calls.length).toBeGreaterThan(1);
  });

  it("left/up continuous nudge moves at the same speed as right/down", async () => {
    const realDelta = manager.nudgeCropBoxDelta.bind(manager);
    vi.spyOn(manager, "nudgeCropBoxDelta").mockImplementation(
      (dx: number, dy: number) => realDelta(dx, dy),
    );
    setCropState(manager, { left: 200, top: 200, width: 100, height: 100 });

    manager.onKeyDown({ key: "ArrowRight" } as KeyboardEvent);
    const startRight = manager.cropState!.rect.left;
    for (let i = 0; i < 30; i++) {
      vi.setSystemTime(new Date(2000, 0, 1, 0, 0, 0, 16 + i * 16));
      await vi.advanceTimersByTimeAsync(16);
    }
    const right = manager.cropState!.rect.left - startRight;

    manager.onKeyUp({ key: "ArrowRight" } as KeyboardEvent);
    manager.onKeyDown({ key: "ArrowLeft" } as KeyboardEvent);
    const startLeft = manager.cropState!.rect.left;
    for (let i = 0; i < 30; i++) {
      vi.setSystemTime(new Date(2000, 0, 1, 0, 0, 0, 600 + i * 16));
      await vi.advanceTimersByTimeAsync(16);
    }
    const left = startLeft - manager.cropState!.rect.left;

    // A held arrow key moves at NUDGE_SPEED in every direction; the left/up
    // accumulator must not floor one extra pixel per frame.
    expect(right).toBeGreaterThan(0);
    expect(left).toBe(right);
  });

  it("crop box removal mid-loop stops the loop without throwing", async () => {
    manager.onKeyDown({ key: "ArrowRight" } as KeyboardEvent);
    expect(manager.cropState!.rect.left).toBe(100 + CONST.CROP.NUDGE_STEP);

    manager.cropState = null;
    vi.setSystemTime(new Date(2000, 0, 1, 0, 0, 0, 350));
    expect(async () => {
      await vi.advanceTimersByTimeAsync(500);
    }).not.toThrow();
    await vi.advanceTimersByTimeAsync(500);
  });

  it("direction switch stops the stale Right loop and starts a fresh Up loop", async () => {
    const realDelta2 = manager.nudgeCropBoxDelta.bind(manager);
    vi.spyOn(manager, "nudgeCropBoxDelta").mockImplementation(
      (dx: number, dy: number) => realDelta2(dx, dy),
    );

    manager.onKeyDown({ key: "ArrowRight" } as KeyboardEvent);
    expect(manager.cropState!.rect.left).toBe(100 + CONST.CROP.NUDGE_STEP);
    expect(manager.cropState!.rect.top).toBe(100);

    vi.setSystemTime(new Date(2000, 0, 1, 0, 0, 0, 50));
    await vi.advanceTimersByTimeAsync(32);

    manager.onKeyDown({ key: "ArrowUp" } as KeyboardEvent);
    expect(manager.cropState!.rect.top).toBe(100 - CONST.CROP.NUDGE_STEP);
    expect(manager.cropState!.rect.left).toBe(100 + CONST.CROP.NUDGE_STEP);

    const leftAtSwitch = manager.cropState!.rect.left;
    vi.setSystemTime(new Date(2000, 0, 1, 0, 0, 0, 350));
    for (let i = 0; i < 25; i++) {
      vi.setSystemTime(new Date(2000, 0, 1, 0, 0, 0, 350 + i * 16));
      await vi.advanceTimersByTimeAsync(16);
    }
    expect(manager.cropState!.rect.left).toBe(leftAtSwitch);
    expect(manager.cropState!.rect.top).toBeLessThan(100 - CONST.CROP.NUDGE_STEP);
  });

  it("Nudge_HOLD_DELAY boundary: at 299ms no stream, at 301ms stream begins", async () => {
    const realDelta3 = manager.nudgeCropBoxDelta.bind(manager);
    vi.spyOn(manager, "nudgeCropBoxDelta").mockImplementation(
      (dx: number, dy: number) => realDelta3(dx, dy),
    );

    manager.onKeyDown({ key: "ArrowRight" } as KeyboardEvent);
    const afterSync = manager.cropState!.rect.left;
    expect(afterSync).toBe(100 + CONST.CROP.NUDGE_STEP);

    vi.setSystemTime(new Date(2000, 0, 1, 0, 0, 0, 299));
    await vi.advanceTimersByTimeAsync(299);
    expect(manager.cropState!.rect.left).toBe(afterSync);

    vi.setSystemTime(new Date(2000, 0, 1, 0, 0, 0, 315));
    await vi.advanceTimersByTimeAsync(16);
    expect(manager.cropState!.rect.left).toBeGreaterThan(afterSync);
  });
});
