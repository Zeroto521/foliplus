import { afterEach, describe, expect, it, vi } from "vitest";
import {
  inlineSVGComputedStyles,
  isCorsBlocked,
  pooledEach,
} from "#control/ExportControl/renderer/util.js";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("pooledEach", () => {
  it("returns empty array for empty input", async () => {
    expect(await pooledEach([], 3, () => 42)).toEqual([]);
  });

  it("processes all items and preserves order", async () => {
    const input = [10, 20, 30];
    const result = await pooledEach(input, 2, item => item * 2);
    expect(result).toEqual([20, 40, 60]);
  });

  it("converts returned undefined/null to null in results", async () => {
    const input = [1, 2, 3];
    const result = await pooledEach(input, 3, item => (item === 2 ? null : item));
    expect(result).toEqual([1, null, 3]);
  });

  it("swallows per-item errors and records null", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const input = [1, 2, 3];
    const result = await pooledEach(input, 3, item => {
      if (item === 2) throw new Error("boom");
      return item;
    });
    expect(result).toEqual([1, null, 3]);
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining("tile load failed"),
      expect.any(Error),
    );
  });

  it("caps concurrency at 1 (serial)", async () => {
    let active = 0;
    let maxActive = 0;
    const input = [1, 2, 3, 4];
    await pooledEach(input, 1, async item => {
      active++;
      maxActive = Math.max(maxActive, active);
      await new Promise(r => setTimeout(r, 5));
      active--;
      return item;
    });
    expect(maxActive).toBe(1);
  });

  it("honors concurrency cap > 1", async () => {
    let active = 0;
    let maxActive = 0;
    const input = Array.from({ length: 8 }, (_, i) => i);
    await pooledEach(input, 3, async () => {
      active++;
      maxActive = Math.max(maxActive, active);
      await new Promise(r => setTimeout(r, 8));
      active--;
    });
    expect(maxActive).toBe(3);
  });

  it("handles negative concurrency gracefully (cap = 1)", async () => {
    const result = await pooledEach([1, 2], -5, item => item);
    expect(result).toEqual([1, 2]);
  });

  it("handles async null correctly", async () => {
    const result = await pooledEach([1, 2], 2, async () => null);
    expect(result).toEqual([null, null]);
  });

  it("receives correct index argument", async () => {
    const indices: number[] = [];
    await pooledEach([10, 20, 30], 5, (_item, idx) => {
      indices.push(idx);
      return null;
    });
    expect(indices.sort()).toEqual([0, 1, 2]);
  });
});

describe("inlineSVGComputedStyles", () => {
  const mount = (markup: string): { svg: SVGSVGElement; clone: SVGSVGElement } => {
    const host = document.createElement("div");
    host.innerHTML = markup;
    document.body.append(host);
    const svg = host.querySelector("svg") as unknown as SVGSVGElement;
    const clone = svg.cloneNode(true) as SVGSVGElement;
    return { svg, clone };
  };

  afterEach(() => {
    document.querySelectorAll("[data-export-test]").forEach(n => n.remove());
  });

  it("class-driven fill:none is inlined onto the clone", () => {
    // The paint comes from a stylesheet class, not the element's own
    // style/attributes, so only the inliner's computed-style copy can
    // carry fill:none to the standalone clone (the real export path).
    const styleEl = document.createElement("style");
    styleEl.textContent = ".export-test-unfilled { fill: none; stroke: #f00; }";
    document.body.append(styleEl);
    const { svg, clone } = mount(
      `<svg data-export-test xmlns="http://www.w3.org/2000/svg"><rect class="export-test-unfilled" width="10" height="10"/></svg>`,
    );
    inlineSVGComputedStyles(svg, clone);
    const rect = clone.querySelector("rect") as unknown as SVGRectElement;
    expect(rect.style.fill).toBe("none");
    expect(rect.style.stroke).toBe("rgb(255, 0, 0)");
    styleEl.remove();
  });

  it("attribute fill=none survives on the clone", () => {
    // jsdom does not cascade presentation attributes into getComputedStyle
    // (a real browser does); the clone carries the attribute itself, so it
    // survives serialisation either way. The computed path is covered by
    // the inline-style cases above.
    const { svg, clone } = mount(
      `<svg data-export-test xmlns="http://www.w3.org/2000/svg"><circle r="5" fill="none" stroke="#00f"/></svg>`,
    );
    inlineSVGComputedStyles(svg, clone);
    const circle = clone.querySelector("circle") as unknown as SVGCircleElement;
    expect(circle.getAttribute("fill")).toBe("none");
  });

  it("class-driven stroke none stays none", () => {
    const styleEl = document.createElement("style");
    styleEl.textContent = ".export-test-solid { fill: #f00; stroke: none; }";
    document.body.append(styleEl);
    const { svg, clone } = mount(
      `<svg data-export-test xmlns="http://www.w3.org/2000/svg"><rect class="export-test-solid" width="10" height="10"/></svg>`,
    );
    inlineSVGComputedStyles(svg, clone);
    const rect = clone.querySelector("rect") as unknown as SVGRectElement;
    expect(rect.style.stroke).toBe("none");
    expect(rect.style.fill).toBe("rgb(255, 0, 0)");
    styleEl.remove();
  });

  it("normal fill/stroke unchanged, black fill skip intact", () => {
    const { svg, clone } = mount(
      `<svg data-export-test xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10" style="fill:#0f0;stroke:#000"/><path d="M0 0h4" style="fill:#000"/></svg>`,
    );
    inlineSVGComputedStyles(svg, clone);
    const rect = clone.querySelector("rect") as unknown as SVGRectElement;
    const path = clone.querySelector("path") as unknown as SVGPathElement;
    expect(rect.style.fill).toBe("rgb(0, 255, 0)");
    expect(rect.style.stroke).toBe("rgb(0, 0, 0)");
    // Painted-black is the standalone default: the inliner adds no second
    // declaration (the source style it cloned already paints black).
    expect(path.style.fill).toBe("rgb(0, 0, 0)");
    expect(path.getAttribute("style")?.match(/fill\s*:/g)).toHaveLength(1);
  });

  it("display none element is removed, not inlined", () => {
    const { svg, clone } = mount(
      `<svg data-export-test xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10" style="display:none;fill:none"/><circle r="5" style="fill:#f00"/></svg>`,
    );
    inlineSVGComputedStyles(svg, clone);
    expect(clone.querySelector("rect")).toBeNull();
    const circle = clone.querySelector("circle") as unknown as SVGCircleElement;
    expect(circle.style.fill).toBe("rgb(255, 0, 0)");
  });
});

describe("isCorsBlocked", () => {
  it("never flags a layer that drew every tile", () => {
    expect(isCorsBlocked({ total: 4, failed: 0 })).toBe(false);
  });

  it("never flags empty or un-attempted layers", () => {
    expect(isCorsBlocked({ total: 0, failed: 0 })).toBe(false);
    expect(isCorsBlocked({ total: 0, failed: 3 })).toBe(false);
  });

  it("ignores sporadic misses at or below the majority", () => {
    expect(isCorsBlocked({ total: 10, failed: 5 })).toBe(false);
    expect(isCorsBlocked({ total: 10, failed: 4 })).toBe(false);
  });

  it("flags a layer whose majority failed to load", () => {
    expect(isCorsBlocked({ total: 10, failed: 6 })).toBe(true);
    expect(isCorsBlocked({ total: 1, failed: 1 })).toBe(true);
  });
});
