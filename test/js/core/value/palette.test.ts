// Unit tests for core/palette — the shared scheme vocabulary and color
// scale builder.
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CATEGORY_SCHEMES,
  DEFAULT_SCHEMES,
  SCHEME_FALLBACK_COLOR,
  getCategoryColors,
  getColorScale,
  safeColorScale,
} from "#core/value/index.js";

afterEach(() => {
  delete globalThis.chroma;
});

describe("DEFAULT_SCHEMES", () => {
  it("offers the seven canonical schemes", () => {
    expect(DEFAULT_SCHEMES).toEqual([
      "Blues",
      "Greens",
      "Reds",
      "Oranges",
      "Purples",
      "YlOrRd",
      "Viridis",
    ]);
  });
});

describe("getColorScale", () => {
  it("builds a chroma scale with n colors when chroma is available", () => {
    const colorsSpy = vi.fn(() => ["#a", "#b"]);
    const modeSpy = vi.fn(() => ({ colors: colorsSpy }));
    const scaleSpy = vi.fn(() => ({ mode: modeSpy }));
    globalThis.chroma = { scale: scaleSpy } as never;
    expect(getColorScale("Reds", 2)).toEqual(["#a", "#b"]);
    expect(scaleSpy).toHaveBeenCalledWith("Reds");
    expect(modeSpy).toHaveBeenCalledWith("lab");
    expect(colorsSpy).toHaveBeenCalledWith(2);
  });

  it("falls back to a flat SCHEME_FALLBACK_COLOR array when chroma is absent", () => {
    expect(getColorScale("Reds", 3)).toEqual([
      SCHEME_FALLBACK_COLOR,
      SCHEME_FALLBACK_COLOR,
      SCHEME_FALLBACK_COLOR,
    ]);
  });

  it("raises a project-owned error when chroma rejects the scheme", () => {
    // chroma throws on a name it cannot parse. Letting its own exception
    // escape meant the same shared function degraded in LayerControl's ramp but
    // aborted Heatmap's panel; a project-owned type is what lets each consumer
    // degrade on its own axis.
    globalThis.chroma = {
      scale: () => {
        throw new Error("unknown scheme");
      },
    } as never;
    expect(() => getColorScale("NotAScheme", 2)).toThrow(
      /chroma cannot build a scale from "NotAScheme"/,
    );
    // Namespaced like every other foliplus diagnostic.
    expect(() => getColorScale("NotAScheme", 2)).toThrow(/^\[foliplus\] /);
  });

  it("wraps a non-Error throw without failing a second time", () => {
    // A dependency or a test double can throw a non-Error. Reading `.message`
    // off that used to turn this wrapper into a TypeError of its own, which
    // then escaped the very total form that exists to stop it.
    globalThis.chroma = {
      scale: () => {
        const thrown: unknown = null;
        throw thrown;
      },
    } as never;
    expect(() => getColorScale("Reds", 2)).toThrow(
      /chroma cannot build a scale from "Reds"/,
    );
    expect(safeColorScale("Reds", 2)).toEqual([
      SCHEME_FALLBACK_COLOR,
      SCHEME_FALLBACK_COLOR,
    ]);
  });

  it("safeColorScale paints the fallback instead of failing", () => {
    // The total form: a caller that must not abort the control it is
    // painting uses this instead of catching the error itself.
    globalThis.chroma = {
      scale: () => {
        throw new Error("unknown scheme");
      },
    } as never;
    expect(safeColorScale("NotAScheme", 2)).toEqual([
      SCHEME_FALLBACK_COLOR,
      SCHEME_FALLBACK_COLOR,
    ]);
    expect(safeColorScale("NotAScheme", 0)).toEqual([]);
  });

  it("returns an empty array for n = 0", () => {
    expect(getColorScale("Reds", 0)).toEqual([]);
  });
});

describe("CATEGORY_SCHEMES", () => {
  it("offers the five qualitative schemes with their discrete counts", () => {
    expect(CATEGORY_SCHEMES).toEqual({
      Set3: 12,
      Paired: 12,
      Set1: 9,
      Set2: 8,
      Dark2: 8,
    });
  });
});

describe("getCategoryColors", () => {
  it("requests discrete colors without interpolating in lab mode", () => {
    const colorsSpy = vi.fn(() => ["#a", "#b", "#c"]);
    const scaleSpy = vi.fn(() => ({ colors: colorsSpy }));
    globalThis.chroma = { scale: scaleSpy } as never;
    expect(getCategoryColors("Set3", 3)).toEqual(["#a", "#b", "#c"]);
    expect(scaleSpy).toHaveBeenCalledWith("Set3");
    // No .mode() call: a qualitative scheme must stay discrete.
    expect(colorsSpy).toHaveBeenCalledWith(3);
  });
  it("caps the count at the family max so colors never cycle", () => {
    const colorsSpy = vi.fn(() => ["#1", "#2"]);
    globalThis.chroma = { scale: () => ({ colors: colorsSpy }) } as never;
    // Set2 has 8 colors; asking for 12 must request only 8.
    getCategoryColors("Set2", 12);
    expect(colorsSpy).toHaveBeenCalledWith(8);
  });
  it("does not treat an inherited table key as a family cap", () => {
    // CATEGORY_SCHEMES is a plain object, so an inherited name resolves
    // through Object.prototype. Inject a numeric inherited entry so the wrong
    // read is observable as a cap the family never declared.
    Object.setPrototypeOf(CATEGORY_SCHEMES, { inheritedScheme: 1 });
    try {
      const colorsSpy = vi.fn(() => ["#a", "#b"]);
      globalThis.chroma = { scale: () => ({ colors: colorsSpy }) } as never;
      getCategoryColors("inheritedScheme", 2);
      expect(colorsSpy).toHaveBeenCalledWith(2);
    } finally {
      Object.setPrototypeOf(CATEGORY_SCHEMES, Object.prototype);
    }
  });
  it("falls back to a flat fallback array when chroma is absent", () => {
    expect(getCategoryColors("Set3", 3)).toEqual([
      SCHEME_FALLBACK_COLOR,
      SCHEME_FALLBACK_COLOR,
      SCHEME_FALLBACK_COLOR,
    ]);
  });
  it("fills with the fallback grey when chroma rejects the scheme name", () => {
    globalThis.chroma = {
      scale: () => {
        throw new Error("unknown scheme");
      },
    } as never;
    expect(getCategoryColors("NotAScheme", 3)).toEqual([
      SCHEME_FALLBACK_COLOR,
      SCHEME_FALLBACK_COLOR,
      SCHEME_FALLBACK_COLOR,
    ]);
  });
  it("returns an empty array for n = 0", () => {
    expect(getCategoryColors("Set3", 0)).toEqual([]);
  });
});
