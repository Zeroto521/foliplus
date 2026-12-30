import { asInvalidInput } from "#test/fixture.js";
import { asDouble } from "#test/fixture.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SLIDER_CLASS, Slider, type SliderOptions, sliderOf } from "#ui/index.js";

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

afterEach(() => {
  for (const host of hosts.splice(0)) {
    sliderOf(host)?.destroy();
    host.remove();
  }
});

describe("Slider width-adaptive end numbers", () => {
  const stubRow = (host: HTMLElement, width: number): HTMLElement => {
    const row = host.querySelector(`.${SLIDER_CLASS.VALUES}`) as HTMLElement;
    Object.defineProperty(row, "clientWidth", { value: width, configurable: true });
    return row;
  };

  /** The default thumb width (--foliplus-slider-thumb-size). */
  const THUMB_W = 14;
  const stubThumb = (host: HTMLElement, width = THUMB_W): void => {
    thumb(host).getBoundingClientRect = () => fakeRect({ width });
  };

  /** Stub the label's RENDERED box width (the width rule reads
   *  getBoundingClientRect().width, not scrollWidth). */
  const stubLabel = (el: HTMLElement, width: number): void => {
    el.getBoundingClientRect = () => fakeRect({ width });
  };

  const endNumbers = (host: HTMLElement): [HTMLElement, HTMLElement] => [
    host.querySelector(`.${SLIDER_CLASS.VALUE_MIN}`) as HTMLElement,
    host.querySelector(`.${SLIDER_CLASS.VALUE_MAX}`) as HTMLElement,
  ];

  const measure = (slider: Slider): void =>
    asDouble<{ measureValuesFit: () => void }>(slider).measureValuesFit();

  it("centers a narrow number and clamps a wider one", () => {
    // The alignment rule keys on RENDERED width vs the thumb: a label no wider
    // than the thumb ("0") stays dot-centered (its center on the parked dot's
    // center); a label wider than the thumb ("100") clamps to the control's
    // edge.
    const { host } = make({
      min: 0,
      max: 100,
      value: 40,
      label: "x",
      values: { min: "0", max: "100" },
    });
    stubRow(host, 160);
    stubThumb(host);
    const [minEl, maxEl] = endNumbers(host);
    stubLabel(minEl, 10);
    stubLabel(maxEl, 20);
    measure(sliderOf(host)!);
    expect(minEl.classList.contains(SLIDER_CLASS.VALUE_EDGE)).toBe(false);
    expect(maxEl.classList.contains(SLIDER_CLASS.VALUE_EDGE)).toBe(true);
    // The stylesheet keys on the literal token: asserting only through the
    // constant would stay green if the constant itself drifted from the CSS.
    expect(maxEl.classList.contains("is-edge")).toBe(true);
  });

  it("centers a narrow min and clamps a long max", () => {
    // A label no wider than the thumb ("0") stays dot-centered; a long bound
    // clamps to its control edge (truncating inward).
    const { host } = make({
      min: 0,
      max: 100,
      value: 40,
      label: "x",
      values: { min: "0", max: "a very long upper bound" },
    });
    stubRow(host, 160);
    stubThumb(host);
    const [minEl, maxEl] = endNumbers(host);
    stubLabel(minEl, 10);
    stubLabel(maxEl, 90);
    measure(sliderOf(host)!);
    expect(minEl.classList.contains(SLIDER_CLASS.VALUE_EDGE)).toBe(false);
    expect(maxEl.classList.contains(SLIDER_CLASS.VALUE_EDGE)).toBe(true);
  });

  it("keeps a narrow label centered whatever the row's width", () => {
    // The row's width never decides a narrow label's alignment: a label no
    // wider than the thumb stays dot-centered on a narrow and a wide row
    // alike, while a wider label ("100") clamps the same way.
    const { host } = make({
      min: 0,
      max: 100,
      value: 40,
      label: "x",
      values: { min: "0", max: "100" },
    });
    stubRow(host, 160);
    stubThumb(host);
    const [minEl, maxEl] = endNumbers(host);
    stubLabel(minEl, 10);
    stubLabel(maxEl, 20);
    measure(sliderOf(host)!);
    expect(minEl.classList.contains(SLIDER_CLASS.VALUE_EDGE)).toBe(false);
    expect(maxEl.classList.contains(SLIDER_CLASS.VALUE_EDGE)).toBe(true);
    stubRow(host, 40);
    measure(sliderOf(host)!);
    expect(minEl.classList.contains(SLIDER_CLASS.VALUE_EDGE)).toBe(false);
    expect(maxEl.classList.contains(SLIDER_CLASS.VALUE_EDGE)).toBe(true);
    stubRow(host, 240);
    measure(sliderOf(host)!);
    expect(minEl.classList.contains(SLIDER_CLASS.VALUE_EDGE)).toBe(false);
    expect(maxEl.classList.contains(SLIDER_CLASS.VALUE_EDGE)).toBe(true);
  });

  it("clamps a text bound to its edge even when it fits on its half", () => {
    // A date / category token renders wider than the thumb, so it reads as the
    // row's edge, not the dot's value — the same edge pin a number gets.
    const { host } = make({
      min: 0,
      max: 100,
      value: 40,
      label: "x",
      values: { min: "Jan 1, 2020", max: "Dec 31, 2024" },
    });
    stubRow(host, 160);
    stubThumb(host);
    const [minEl, maxEl] = endNumbers(host);
    stubLabel(minEl, 20);
    stubLabel(maxEl, 20);
    measure(sliderOf(host)!);
    expect(minEl.classList.contains(SLIDER_CLASS.VALUE_EDGE)).toBe(true);
    expect(maxEl.classList.contains(SLIDER_CLASS.VALUE_EDGE)).toBe(true);
  });

  it("clamps a percent bound to its edge", () => {
    // The user's report: a percent bound (0% / 100%) reads flush with the
    // control's two ends, not centered on the dots.
    const { host } = make({
      min: 0,
      max: 100,
      value: 40,
      label: "x",
      values: { min: "0%", max: "100%" },
    });
    stubRow(host, 160);
    stubThumb(host);
    const [minEl, maxEl] = endNumbers(host);
    stubLabel(minEl, 17);
    stubLabel(maxEl, 28);
    measure(sliderOf(host)!);
    expect(minEl.classList.contains(SLIDER_CLASS.VALUE_EDGE)).toBe(true);
    expect(maxEl.classList.contains(SLIDER_CLASS.VALUE_EDGE)).toBe(true);
  });
  it("clamps a long numeric label (like 5860 / 28654) to its edge", () => {
    // The user's report: 5860 / 28654 must read as the control's two ends,
    // not centered on the dots (which overhang the control edge).
    const { host } = make({
      min: 0,
      max: 100,
      value: 40,
      label: "x",
      values: { min: "5860", max: "28654" },
    });
    stubRow(host, 160);
    stubThumb(host);
    const [minEl, maxEl] = endNumbers(host);
    stubLabel(minEl, 40);
    stubLabel(maxEl, 60);
    measure(sliderOf(host)!);
    expect(minEl.classList.contains(SLIDER_CLASS.VALUE_EDGE)).toBe(true);
    expect(maxEl.classList.contains(SLIDER_CLASS.VALUE_EDGE)).toBe(true);
  });

  it("clamps a wide glyph (a CJK bound) to its edge", () => {
    // A CJK / full-width glyph renders wider than the thumb, so it clamps to
    // the control's edge (it would overhang a dot-centered narrow slot),
    // and a Chinese text bound clamps the same way a long number does.
    const { host } = make({
      min: 0,
      max: 100,
      value: 40,
      label: "x",
      values: { min: "一", max: "中文" },
    });
    stubRow(host, 160);
    stubThumb(host);
    const [minEl, maxEl] = endNumbers(host);
    stubLabel(minEl, 20);
    stubLabel(maxEl, 20);
    measure(sliderOf(host)!);
    expect(minEl.classList.contains(SLIDER_CLASS.VALUE_EDGE)).toBe(true);
    expect(maxEl.classList.contains(SLIDER_CLASS.VALUE_EDGE)).toBe(true);
  });

  it("clamps every wide-glyph range to its edge", () => {
    // One character from each wide-glyph block (Hangul Jamo, Hangul
    // syllables, CJK compatibility, CJK compatibility forms, full-width
    // forms and full-width ASCII) renders wider than the thumb, so each
    // clamps.
    const ranges = [
      "\u1100", // Hangul Jamo
      "\uAC00", // Hangul syllables
      "\uF900", // CJK compatibility ideographs
      "\uFE30", // CJK compatibility forms
      "\uFF10", // full-width digits
      "\uFFE0", // full-width forms (full-width cent)
    ];
    for (const glyph of ranges) {
      const { host } = make({
        min: 0,
        max: 100,
        value: 40,
        label: "x",
        values: { min: glyph, max: glyph },
      });
      stubRow(host, 160);
      stubThumb(host);
      const [minEl, maxEl] = endNumbers(host);
      stubLabel(minEl, 20);
      stubLabel(maxEl, 20);
      measure(sliderOf(host)!);
      expect(minEl.classList.contains(SLIDER_CLASS.VALUE_EDGE)).toBe(true);
      expect(maxEl.classList.contains(SLIDER_CLASS.VALUE_EDGE)).toBe(true);
    }
  });

  it("clamps a wide narrow-label glyph whose rendered width exceeds the thumb", () => {
    // The width rule (not the character rule) decides alignment: a label whose
    // RENDERED width exceeds the thumb's width clamps to the edge, even if it
    // is one display column. An emoji / wide glyph that the old Unicode table
    // missed (Yi, Ethiopic, emoji) is exactly this case — one code point but
    // wider than the 14px thumb.
    const { host } = make({
      min: 0,
      max: 100,
      value: 40,
      label: "x",
      values: { min: "0", max: "100" },
    });
    stubRow(host, 160);
    const [minEl, maxEl] = endNumbers(host);
    const thumbEl = thumb(host);
    // A 14px thumb (the CSS --foliplus-slider-thumb-size default).
    thumbEl.getBoundingClientRect = () => fakeRect({ width: 14 });
    // The "0" label renders 20px wide (a wide glyph), exceeding the thumb.
    minEl.getBoundingClientRect = () => fakeRect({ width: 20 });
    maxEl.getBoundingClientRect = () => fakeRect({ width: 20 });
    measure(sliderOf(host)!);
    // Width rule: 20 > 14 → both clamp.
    expect(minEl.classList.contains(SLIDER_CLASS.VALUE_EDGE)).toBe(true);
    expect(maxEl.classList.contains(SLIDER_CLASS.VALUE_EDGE)).toBe(true);
  });
});

describe("Slider width-adaptive current label", () => {
  const stubRow = (host: HTMLElement, width: number): HTMLElement => {
    const row = host.querySelector(`.${SLIDER_CLASS.VALUES}`) as HTMLElement;
    Object.defineProperty(row, "clientWidth", { value: width, configurable: true });
    row.getBoundingClientRect = () => fakeRect({ left: 0, top: 0, width, height: 14 });
    return row;
  };
  const stubLabel = (el: HTMLElement, intrinsic: number): void => {
    Object.defineProperty(el, "scrollWidth", { value: intrinsic, configurable: true });
  };
  const stubDot = (host: HTMLElement, cx: number): void => {
    const dot = host.querySelector(`.${SLIDER_CLASS.DOT_CURRENT}`) as HTMLElement;
    if (dot) {
      dot.getBoundingClientRect = () =>
        fakeRect({ left: cx - 5, top: 0, width: 10, height: 10 });
    }
  };
  const makeCurrent = (over: Partial<SliderOptions> = {}) =>
    make({
      min: 0,
      max: 100,
      value: 40,
      label: "x",
      values: { min: "0", max: "100" },
      current: { at: 40, text: "40" },
      marks: [
        { at: 0, tone: "limit" },
        { at: 40, tone: "current" },
        { at: 100, tone: "limit" },
      ],
      ...over,
    });
  const stubEndLabels = (host: HTMLElement, width: number): void => {
    // The end numbers are dot-centered at the row edges; give them real inner
    // edges so the current label has a finite room between them (jsdom rects
    // are 0x0 otherwise, which makes the right bound negative).
    const minEl = host.querySelector(`.${SLIDER_CLASS.VALUE_MIN}`) as HTMLElement;
    const maxEl = host.querySelector(`.${SLIDER_CLASS.VALUE_MAX}`) as HTMLElement;
    if (minEl) {
      minEl.getBoundingClientRect = () =>
        fakeRect({ left: 0, top: 0, width: 20, height: 14 });
    }
    if (maxEl) {
      maxEl.getBoundingClientRect = () =>
        fakeRect({ left: width - 20, top: 0, width: 20, height: 14 });
    }
  };
  const currentEl = (host: HTMLElement) =>
    host.querySelector(`.${SLIDER_CLASS.VALUE_CURRENT}`) as HTMLElement;
  const measure = (slider: Slider): void =>
    asDouble<{ measureValuesFit: () => void }>(slider).measureValuesFit();
  const positionCurrent = (slider: Slider): void =>
    asDouble<{ positionCurrent: () => void }>(slider).positionCurrent();
  const dotCenter = (slider: Slider): number | null =>
    asInvalidInput<{ currentDotCenter: () => number | null }>(
      slider,
    ).currentDotCenter();
  const measureCurrent = (slider: Slider): void =>
    asDouble<{ measureCurrentFit: () => void }>(slider).measureCurrentFit();

  it("keeps a current number that fits between the ends unclamped", () => {
    const { host } = makeCurrent();
    stubRow(host, 160);
    stubDot(host, 80);
    stubEndLabels(host, 160);
    const cur = currentEl(host);
    stubLabel(cur, 20);
    // The min/max labels are dot-centered, so their boxes are the stubs' rects
    // (0x0 unless stubbed); the current label fits, so no clamp.
    measure(sliderOf(host)!);
    expect(cur.classList.contains(SLIDER_CLASS.VALUE_EDGE)).toBe(false);
    expect(cur.style.maxWidth).toBe("");
  });

  it("clamps a current number that no longer fits between the ends", () => {
    const { host } = makeCurrent();
    stubRow(host, 160);
    stubDot(host, 80);
    stubEndLabels(host, 160);
    const cur = currentEl(host);
    stubLabel(cur, 200);
    measure(sliderOf(host)!);
    expect(cur.classList.contains(SLIDER_CLASS.VALUE_EDGE)).toBe(false);
    expect(cur.style.maxWidth).not.toBe("");
    expect(parseFloat(cur.style.maxWidth)).toBeGreaterThan(0);
  });

  it("does not clamp when the row has no laid-out width", () => {
    const { host } = makeCurrent();
    stubRow(host, 0);
    const cur = currentEl(host);
    stubLabel(cur, 200);
    measure(sliderOf(host)!);
    expect(cur.classList.contains(SLIDER_CLASS.VALUE_EDGE)).toBe(false);
  });
  it("defers the current label while its dot has no laid-out box", () => {
    const { host } = makeCurrent();
    const cur = currentEl(host);
    // The constructor sync runs before the panel has laid the row out, so
    // both the row and the dot report zero width. The label must keep the
    // CSS row-center default rather than pinning to a fabricated 0.
    expect(dotCenter(sliderOf(host)!)).toBeNull();
    positionCurrent(sliderOf(host)!);
    expect(cur.style.left).toBe("");
    // Once the row reports real geometry the same label lands on its dot.
    stubRow(host, 160);
    stubDot(host, 80);
    expect(dotCenter(sliderOf(host)!)).toBe(80);
    positionCurrent(sliderOf(host)!);
    expect(cur.style.left).toBe("80px");
  });

  it("caps the current label to the room left of its dot", () => {
    const { host } = makeCurrent();
    stubRow(host, 160);
    stubDot(host, 80);
    stubEndLabels(host, 160);
    const cur = currentEl(host);
    stubLabel(cur, 200);
    measureCurrent(sliderOf(host)!);
    // The nearer end number sits 56px away from the dot, and a dot-
    // centered label may grow that far on either side of the dot: 2 * 56.
    expect(cur.style.maxWidth).toBe("112px");
  });

  it("skips the current fit while the dot has no box", () => {
    const { host } = makeCurrent();
    stubRow(host, 160);
    const cur = currentEl(host);
    stubLabel(cur, 200);
    // The row is laid out but its dot is not (jsdom reports a 0x0 box), so
    // there is no center to measure against and the cap stays off.
    measureCurrent(sliderOf(host)!);
    expect(cur.style.maxWidth).toBe("");
  });

  it("keeps the fit deferred across a re-render of the current label", async () => {
    const { host } = makeCurrent();
    stubRow(host, 160);
    stubDot(host, 80);
    stubEndLabels(host, 160);
    // A new level rebuilds the label node and schedules the re-measure a
    // frame later: a synchronous read at that point would still see zero
    // boxes and pin the label to the row edge instead of its dot.
    sliderOf(host)!.setCurrent({ at: 60, text: "60" });
    const cur = currentEl(host);
    stubLabel(cur, 200);
    await new Promise(resolve => window.setTimeout(resolve, 40));
    expect(cur.style.left).toBe("80px");
    expect(cur.style.maxWidth).toBe("112px");
  });

  it("re-measures the end numbers when the row resizes", async () => {
    const callbacks: Array<(entries: unknown[], observer: unknown) => void> = [];

    class StubObserver {
      constructor(cb: (entries: unknown[], observer: unknown) => void) {
        callbacks.push(cb);
      }
      observe = (): void => {};
      disconnect = (): void => {};
      unobserve = (): void => {};
    }
    vi.stubGlobal("ResizeObserver", StubObserver);
    const { host } = makeCurrent();
    stubRow(host, 160);
    stubDot(host, 80);
    stubEndLabels(host, 160);
    const cur = currentEl(host);
    stubLabel(cur, 200);
    await new Promise(resolve => window.setTimeout(resolve, 40));
    expect(callbacks.length).toBeGreaterThan(0);
    // The resize callback is the only path that re-measures after the
    // first frame, so it must run the same fit pass as a render.
    for (const cb of callbacks) cb([], null);
    expect(cur.style.maxWidth).toBe("112px");
    vi.unstubAllGlobals();
  });
  it("skips the current fit when the row has no laid-out width", () => {
    const { host } = makeCurrent();
    stubRow(host, 160);
    stubDot(host, 80);
    stubEndLabels(host, 160);
    const cur = currentEl(host);
    stubLabel(cur, 200);
    // The row reports geometry but then loses it (the panel collapses):
    // there is no space to measure against, so the cap must stay off
    // rather than cap to the room of a row that no longer exists.
    const row = host.querySelector(`.${SLIDER_CLASS.VALUES}`) as HTMLElement;
    row.getBoundingClientRect = () =>
      fakeRect({ left: 0, top: 0, width: 0, height: 14 });
    measureCurrent(sliderOf(host)!);
    expect(cur.style.maxWidth).toBe("");
  });

  it("caps the current label when one end number is not in the document", () => {
    const { host } = makeCurrent();
    stubRow(host, 160);
    stubDot(host, 80);
    stubEndLabels(host, 160);
    const cur = currentEl(host);
    stubLabel(cur, 200);
    // The end numbers own the row's two edges; when an end number is not
    // in the document its edge is unknown, so the boundary falls back to the
    // row's own edge instead of pinning the label to an overhang.
    const [minEl, maxEl] = [
      host.querySelector(`.${SLIDER_CLASS.VALUE_MIN}`),
      host.querySelector(`.${SLIDER_CLASS.VALUE_MAX}`),
    ];
    minEl!.getBoundingClientRect = () => asInvalidInput<DOMRect>(null);
    maxEl!.getBoundingClientRect = () => asInvalidInput<DOMRect>(null);
    measureCurrent(sliderOf(host)!);
    // Left bound falls back to the gap, right bound to the row's edge: the
    // dot sits 80px in, so the cap is 2 * min(76, 76) = 152px. A fallback
    // that collapsed to 0 would cap the label to nothing.
    expect(cur.style.maxWidth).toBe("152px");
  });
});
