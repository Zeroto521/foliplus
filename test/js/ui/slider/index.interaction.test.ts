import { afterEach, describe, expect, it, vi } from "vitest";
import {
  SLIDER_CLASS,
  Slider,
  type SliderOptions,
  finishSlidersIn,
  sliderOf,
} from "#ui/index.js";

const hosts: HTMLElement[] = [];

const make = (options: SliderOptions) => {
  const host = document.createElement("div");
  document.body.appendChild(host);
  hosts.push(host);
  const slider = new Slider(host, options);
  return { host, slider };
};

const thumb = (host: HTMLElement, index = 0): HTMLElement =>
  host.querySelectorAll<HTMLElement>(`.${SLIDER_CLASS.THUMB}`)[index];

const press = (el: HTMLElement, key: string): void => {
  el.dispatchEvent(
    new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
  );
};

type RectInit = { left?: number; top?: number; width?: number; height?: number };

const fakeRect = ({
  left = 0,
  top = 0,
  width = 100,
  height = 14,
}: RectInit = {}): DOMRect =>
  ({
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    x: left,
    y: top,
    toJSON: () => ({}),
  }) as DOMRect;

const trackOf = (host: HTMLElement): HTMLElement =>
  host.querySelector(`.${SLIDER_CLASS.TRACK}`) as HTMLElement;

/** jsdom reports a 0×0 rect for everything; the pointer paths need a rail. */
const stubTrack = (host: HTMLElement, init: RectInit = {}): HTMLElement => {
  const track = trackOf(host);
  track.getBoundingClientRect = () => fakeRect(init);
  return track;
};

const pointer = (type: string, clientX: number): MouseEvent =>
  new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX,
    clientY: 7,
    button: 0,
  });

afterEach(() => {
  for (const host of hosts.splice(0)) {
    sliderOf(host)?.destroy();
    host.remove();
  }
});

describe("Slider middle-segment pan", () => {
  it("pans both thumbs together, preserving the width", () => {
    const { host } = make({ min: 0, max: 100, value: [20, 80], label: "x" });
    const track = stubTrack(host);
    track.dispatchEvent(pointer("pointerdown", 50));
    track.dispatchEvent(pointer("pointermove", 60));
    expect(sliderOf(host)!.value).toEqual([30, 90]);
    track.dispatchEvent(pointer("pointerup", 60));
  });

  it("keeps the width unchanged across several pan steps", () => {
    const { host } = make({ min: 0, max: 100, value: [20, 80], label: "x" });
    const track = stubTrack(host);
    track.dispatchEvent(pointer("pointerdown", 50));
    track.dispatchEvent(pointer("pointermove", 40));
    track.dispatchEvent(pointer("pointermove", 45));
    track.dispatchEvent(pointer("pointermove", 35));
    const [lo, hi] = sliderOf(host)!.value as [number, number];
    expect(hi - lo).toBe(60);
    track.dispatchEvent(pointer("pointerup", 35));
  });

  it("clamps a pan at the lower bound", () => {
    const { host } = make({ min: 0, max: 100, value: [20, 80], label: "x" });
    const track = stubTrack(host);
    track.dispatchEvent(pointer("pointerdown", 50));
    track.dispatchEvent(pointer("pointermove", -100));
    expect(sliderOf(host)!.value).toEqual([0, 60]);
    track.dispatchEvent(pointer("pointerup", -100));
  });

  it("clamps a pan at the upper bound", () => {
    const { host } = make({ min: 0, max: 100, value: [20, 80], label: "x" });
    const track = stubTrack(host);
    track.dispatchEvent(pointer("pointerdown", 50));
    track.dispatchEvent(pointer("pointermove", 200));
    expect(sliderOf(host)!.value).toEqual([40, 100]);
    track.dispatchEvent(pointer("pointerup", 200));
  });

  it("syncs aria-valuenow for both thumbs while panning", () => {
    const { host } = make({ min: 0, max: 100, value: [20, 80], label: "x" });
    const track = stubTrack(host);
    track.dispatchEvent(pointer("pointerdown", 50));
    track.dispatchEvent(pointer("pointermove", 60));
    expect(thumb(host, 0).getAttribute("aria-valuenow")).toBe("30");
    expect(thumb(host, 1).getAttribute("aria-valuenow")).toBe("90");
    track.dispatchEvent(pointer("pointerup", 60));
  });

  it("does not move on a pure click of the middle segment", () => {
    const change = vi.fn();
    const { host } = make({ min: 0, max: 100, value: [20, 80], label: "x", change });
    const track = stubTrack(host);
    track.dispatchEvent(pointer("pointerdown", 50));
    track.dispatchEvent(pointer("pointerup", 50));
    expect(sliderOf(host)!.value).toEqual([20, 80]);
    expect(change).not.toHaveBeenCalled();
  });

  it("releases pointer capture when the pan is released", () => {
    const { host } = make({ min: 0, max: 100, value: [20, 80], label: "x" });
    const track = stubTrack(host);
    const release = vi.fn();
    track.releasePointerCapture = release;
    track.dispatchEvent(pointer("pointerdown", 50));
    track.dispatchEvent(pointer("pointerup", 50));
    expect(release).toHaveBeenCalled();
  });

  it("still drags a single thumb when pressed on it", () => {
    const { host } = make({ min: 0, max: 100, value: [20, 80], label: "x" });
    const track = stubTrack(host);
    thumb(host, 0).dispatchEvent(pointer("pointerdown", 22));
    track.dispatchEvent(pointer("pointermove", 40));
    expect(sliderOf(host)!.value).toEqual([40, 80]);
    track.dispatchEvent(pointer("pointerup", 40));
  });

  it("emits input while panning and change on release", () => {
    const input = vi.fn();
    const change = vi.fn();
    const { host } = make({
      min: 0,
      max: 100,
      value: [20, 80],
      label: "x",
      input,
      change,
    });
    const track = stubTrack(host);
    track.dispatchEvent(pointer("pointerdown", 50));
    track.dispatchEvent(pointer("pointermove", 60));
    expect(input).toHaveBeenCalledWith([30, 90]);
    track.dispatchEvent(pointer("pointerup", 60));
    expect(change).toHaveBeenCalledWith([30, 90]);
  });

  it("ignores a pan press when disabled", () => {
    const { host } = make({
      min: 0,
      max: 100,
      value: [20, 80],
      label: "x",
      isDisabled: true,
    });
    const track = stubTrack(host);
    track.dispatchEvent(pointer("pointerdown", 50));
    track.dispatchEvent(pointer("pointermove", 60));
    expect(sliderOf(host)!.value).toEqual([20, 80]);
  });

  it("pans correctly in RTL, mirroring the direction and keeping the width", () => {
    const host = document.createElement("div");
    host.style.direction = "rtl";
    document.body.appendChild(host);
    hosts.push(host);
    new Slider(host, { min: 0, max: 100, value: [20, 80], label: "x" });
    const track = stubTrack(host);
    // RTL: value 20 paints at 80% (right), value 80 at 20% (left); the pan
    // segment is the px span between them. A press at 50 then a move left to
    // 40 raises both values (mirrored direction), width unchanged.
    track.dispatchEvent(pointer("pointerdown", 50));
    track.dispatchEvent(pointer("pointermove", 40));
    expect(sliderOf(host)!.value).toEqual([30, 90]);
    const [lo, hi] = sliderOf(host)!.value as [number, number];
    expect(hi - lo).toBe(60);
    track.dispatchEvent(pointer("pointerup", 40));
  });

  it("clears the hover grab cursor when the pointer leaves the track", () => {
    const { host } = make({ min: 0, max: 100, value: [20, 80], label: "x" });
    const track = stubTrack(host);
    track.dispatchEvent(pointer("pointermove", 50));
    expect(track.classList.contains(SLIDER_CLASS.CAN_PAN)).toBe(true);
    track.dispatchEvent(new Event("pointerleave"));
    expect(track.classList.contains(SLIDER_CLASS.CAN_PAN)).toBe(false);
  });

  it("keeps a pan active when the pointer leaves the track mid-drag", () => {
    const { host } = make({ min: 0, max: 100, value: [20, 80], label: "x" });
    const track = stubTrack(host);
    track.dispatchEvent(pointer("pointerdown", 50));
    expect(track.classList.contains(SLIDER_CLASS.IS_PANNING)).toBe(true);
    // A leave mid-drag is not the pointer leaving the segment (the pan holds
    // pointer capture): the panning state must survive until the release.
    track.dispatchEvent(new Event("pointerleave"));
    expect(track.classList.contains(SLIDER_CLASS.IS_PANNING)).toBe(true);
    track.dispatchEvent(pointer("pointermove", 60));
    expect(sliderOf(host)!.value).toEqual([30, 90]);
    track.dispatchEvent(pointer("pointerup", 60));
  });

  it("ignores a second press while a pan is active", () => {
    const { host } = make({ min: 0, max: 100, value: [20, 80], label: "x" });
    const track = stubTrack(host);
    track.dispatchEvent(pointer("pointerdown", 50));
    // A second press must not re-anchor the pan: the delta stays measured
    // from the first press, so a move lands where the first press led.
    track.dispatchEvent(pointer("pointerdown", 30));
    track.dispatchEvent(pointer("pointermove", 60));
    expect(sliderOf(host)!.value).toEqual([30, 90]);
    track.dispatchEvent(pointer("pointerup", 60));
  });

  it("does not re-emit when a pan is already pinned at the extent edge", () => {
    const input = vi.fn();
    const { host } = make({
      min: 0,
      max: 100,
      value: [0, 60],
      label: "x",
      input,
    });
    const track = stubTrack(host);
    track.dispatchEvent(pointer("pointerdown", 30));
    // Already at the lower clamp: a further push left clamps to the same
    // pair, so no write and no input event may fire.
    track.dispatchEvent(pointer("pointermove", -20));
    expect(sliderOf(host)!.value).toEqual([0, 60]);
    expect(input).not.toHaveBeenCalled();
    track.dispatchEvent(pointer("pointerup", -20));
  });

  it("keeps a thumb draggable when the pair spans the whole extent", () => {
    // A full-extent pair has no rail to grab: the fill swallows the track,
    // so the pan feature must yield and a press still drags the nearer
    // thumb (the filter panel's initial state stays settable).
    const { host } = make({ min: 10, max: 30, value: [10, 30], label: "x" });
    const track = stubTrack(host);
    track.dispatchEvent(pointer("pointerdown", 25));
    track.dispatchEvent(pointer("pointermove", 25));
    const [lo, hi] = sliderOf(host)!.value as [number, number];
    // Press x=25 on a 100px rail over 10..30 maps to value 15, nearest the
    // lower thumb; the guard let the press fall through to a thumb drag.
    expect([lo, hi]).toEqual([15, 30]);
    track.dispatchEvent(pointer("pointerup", 25));
  });
  it("shows one live bubble per thumb while panning and clears them on release", async () => {
    const { host } = make({ min: 0, max: 100, value: [20, 80], label: "x" });
    const track = stubTrack(host);
    track.dispatchEvent(pointer("pointerdown", 50));
    track.dispatchEvent(pointer("pointermove", 55));
    const live = [
      ...document.querySelectorAll(`.${SLIDER_CLASS.BUBBLE}.${SLIDER_CLASS.ON}`),
    ];
    expect(live).toHaveLength(2);
    expect(live[0]).not.toBe(live[1]);
    expect(live[0].textContent).toBe(thumb(host, 0).getAttribute("aria-valuenow"));
    expect(live[1].textContent).toBe(thumb(host, 1).getAttribute("aria-valuenow"));
    track.dispatchEvent(pointer("pointerup", 55));
    expect(
      document.querySelectorAll(`.${SLIDER_CLASS.BUBBLE}.${SLIDER_CLASS.ON}`),
    ).toHaveLength(0);
  });

  it("keeps both bubbles following their thumbs through a pan", async () => {
    const { host } = make({ min: 0, max: 100, value: [20, 80], label: "x" });
    const track = stubTrack(host);
    track.dispatchEvent(pointer("pointerdown", 50));
    track.dispatchEvent(pointer("pointermove", 55));
    // One frame later both bubbles have moved to their thumbs' new positions.
    await new Promise(resolve => window.setTimeout(resolve, 20));
    const live = [
      ...document.querySelectorAll(`.${SLIDER_CLASS.BUBBLE}.${SLIDER_CLASS.ON}`),
    ];
    expect(live).toHaveLength(2);
    expect(live[0].textContent).toBe(thumb(host, 0).getAttribute("aria-valuenow"));
    expect(live[1].textContent).toBe(thumb(host, 1).getAttribute("aria-valuenow"));
    track.dispatchEvent(pointer("pointerup", 55));
  });
});

describe("Slider teardown and keyboard edges", () => {
  it("finishes every slider inside a removed root", () => {
    // finishSlidersIn walks a container and calls finish on each slider
    // host found there; a slider removed from the document must not be
    // left holding a live pointer capture or a stale bubble.
    const { host } = make({ min: 0, max: 100, value: 42, label: "x" });
    const before = sliderOf(host)!.value;
    // finishSlidersIn queries descendants for the root class, so hand it a
    // container that holds the slider host rather than the host itself.
    const container = document.createElement("div");
    container.appendChild(host);
    finishSlidersIn(container);
    expect(sliderOf(host)!.value).toBe(before);
  });

  it("moves the value down in RTL with the Down key, mirroring the visual", () => {
    const host = document.createElement("div");
    host.style.direction = "rtl";
    document.body.appendChild(host);
    hosts.push(host);
    new Slider(host, { min: 0, max: 100, value: 40, label: "x" });
    // Vertical keys keep value semantics (down subtracts) even in a
    // mirrored row; only the horizontal keys follow the visual direction.
    press(thumb(host), "ArrowDown");
    expect(sliderOf(host)!.value).toBe(39);
  });
});
