// test/js/ui/scheme/schemePickerColorBar — the extracted swatch-bar paint.
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderColorBar } from "#ui/scheme/schemePickerColorBar.js";

const BLOCK = "foliplus-scheme-picker-bar-block";
const container = (): HTMLElement => document.createElement("div");

afterEach(() => {
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("renderColorBar", () => {
  it("paints one block per color with even widths", () => {
    const el = container();
    const scale = vi.fn(() => ["#f00", "#0f0", "#00f"]);
    renderColorBar(el, "Reds", 3, BLOCK, scale);
    expect(scale).toHaveBeenCalledWith("Reds", 3);
    expect(Array.from(el.children).map(c => (c as HTMLElement).className)).toEqual([
      BLOCK,
      BLOCK,
      BLOCK,
    ]);
    expect((el.firstElementChild as HTMLElement).style.width).toBe("33.3333%");
  });

  it("uses the consumer-supplied neutral fallback when the scale throws", () => {
    const el = container();
    renderColorBar(el, "boom", 4, BLOCK, () => {
      throw new Error("scale boom");
    });
    expect(el.children).toHaveLength(4);
    for (const block of Array.from(el.children)) {
      expect((block as HTMLElement).style.background).toContain("rgb(153, 153, 153)");
    }
  });

  it("paints no swatches when the consumer scale returns an empty array", () => {
    const el = container();
    renderColorBar(el, "Reds", 3, BLOCK, () => []);
    expect(el.children).toHaveLength(0);
  });

  it("full-rebuilds so a stale swatch cannot survive a shorter scale", () => {
    const el = container();
    renderColorBar(el, "Reds", 3, BLOCK, () => ["#f00", "#0f0", "#00f"]);
    renderColorBar(el, "Blues", 1, BLOCK, () => ["#00f"]);
    expect(el.children).toHaveLength(1);
    expect((el.firstElementChild as HTMLElement).style.width).toBe("100%");
  });
});
