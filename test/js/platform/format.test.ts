import { describe, expect, it } from "vitest";
import { cssVar } from "#platform/cssvar.js";
import { debounce } from "#platform/debounce.js";
import {
  NUMBER_FORMAT,
  formatCoord,
  formatLabelNumber,
  formatLatLng,
  formatNumber,
  formatTimestamp,
} from "#platform/format.js";

describe("NUMBER_FORMAT", () => {
  it("covers every NumberStyle key", () => {
    expect(Object.values(NUMBER_FORMAT)).toEqual(["auto", "int", "comma", "percent"]);
  });
});

describe("formatTimestamp", () => {
  it("renders epoch ms and date strings", () => {
    expect(formatTimestamp(Date.UTC(2026, 8, 12, 6, 5, 0))).toContain("2026");
    expect(formatTimestamp("2026-09-12T06:05:00Z")).toContain("2026");
  });

  it("returns an empty string for unparsable input", () => {
    expect(formatTimestamp("not-a-date")).toBe("");
    expect(formatTimestamp(NaN)).toBe("");
  });

  it("uses the mapped locale for the short code, not the code itself", () => {
    // zh maps to zh-CN (intlLocale), so the date renders in the zh-CN
    // calendar with a digit day, and never degrades to the English month
    // name. en stays en.
    const ms = Date.UTC(2026, 8, 12, 6, 5, 0);
    expect(formatTimestamp(ms, "zh")).toBe(
      new Date(ms).toLocaleString("zh-CN", {
        dateStyle: "medium",
        timeStyle: "short",
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      }),
    );
    expect(formatTimestamp(ms, "zh")).not.toMatch(/September/);
    expect(formatTimestamp(ms, "en")).toBe(
      new Date(ms).toLocaleString("en", {
        dateStyle: "medium",
        timeStyle: "short",
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      }),
    );
  });
});

describe("formatNumber", () => {
  it("defaults to 'auto' style and 'en' locale", () => {
    // Every real caller passes the style explicitly, so the default is only
    // reached here.
    expect(formatNumber(1234)).toBe("1.2K");
    expect(formatNumber(6000)).toBe("6K");
    expect(formatNumber(150)).toBe("150");
  });

  it("formats small numbers as-is (auto style)", () => {
    expect(formatNumber(42)).toBe("42");
  });

  it("uses compact notation for large numbers (auto style)", () => {
    expect(formatNumber(1234)).toBe("1.2K");
  });

  it("handles values >= 100 with 0 fractional digits", () => {
    expect(formatNumber(150)).toBe("150");
  });

  it("uses thousands separator for comma style", () => {
    expect(formatNumber(6000, "comma", "en", 0)).toBe("6,000");
  });

  it("respects locale (auto style)", () => {
    expect(formatNumber(1234, "auto", "zh")).toBe("1234");
    expect(formatNumber(1234, "auto", "ja")).toBe("1234");
  });

  // --- auto style: compact below its unit boundary renders ungrouped ---
  it("zh sub-10000 auto values use no thousands separator: 6000, not 6,000", () => {
    // zh's compact unit (ten-thousand) begins at 10000, so 1000–9999 format without a
    // grouping separator -> 6000, matching Chinese 4-digit grouping.
    expect(formatNumber(6000, "auto", "zh")).toBe("6000");
    expect(formatNumber(9999, "auto", "zh")).toBe("9999");
    expect(formatNumber(1234, "auto", "zh")).toBe("1234");
    expect(formatNumber(6000, "auto", "zh-CN")).toBe("6000");
  });

  it("zh >= 10000 uses compact ten-thousand notation", () => {
    expect(formatNumber(10000, "auto", "zh")).toBe("1万");
    expect(formatNumber(12000, "auto", "zh")).toBe("1.2万");
  });

  it("ja shares the 4-digit ten-thousand grouping and is also ungrouped below 10000", () => {
    expect(formatNumber(6000, "auto", "ja")).toBe("6000");
    expect(formatNumber(12000, "auto", "ja")).toBe("1.2万");
  });

  it("en sub-1000 auto values stay ungrouped; en >= 1000 uses compact K", () => {
    expect(formatNumber(999, "auto", "en")).toBe("999");
    expect(formatNumber(6000, "auto", "en")).toBe("6K");
    expect(formatNumber(12000, "auto", "en")).toBe("12K");
  });

  it("comma style groups regardless of locale and always uses en separators", () => {
    // comma is language-agnostic: the locale code is not consulted at all, so
    // zh renders with an en comma instead of ten-thousand-based 4-digit grouping.
    expect(formatNumber(6000, "comma", "zh")).toBe("6,000.0");
    expect(formatNumber(6000, "comma", "en")).toBe("6,000.0");
  });

  it("int style is a plain integer with no grouping (6000 in zh)", () => {
    // int strips the grouping separator and fractional digits.
    expect(formatNumber(6000, "int", "zh")).toBe("6000");
    expect(formatNumber(1234.5, "int", "zh")).toBe("1235");
    expect(formatNumber(6000, "int", "en")).toBe("6000");
  });

  it("comma style groups and keeps one decimal by default", () => {
    // Default is a fixed 1 fraction digit, so the decimal never gets trimmed.
    expect(formatNumber(42.7, "comma")).toBe("42.7");
    expect(formatNumber(99.9, "comma")).toBe("99.9");
    expect(formatNumber(1234.5, "comma")).toBe("1,234.5");
    expect(formatNumber(5, "comma")).toBe("5.0");
  });

  it("comma style takes a numeric fraction-digit count", () => {
    // Both min and max are set, so decimals stay fixed (1.0, 2.50) rather
    // than trailing-digit-trimmed. The locale is ignored here — grouping is
    // pinned to en and language-agnostic.
    expect(formatNumber(1.5, "comma", "en", 2)).toBe("1.50");
    expect(formatNumber(10, "comma", "en", 2)).toBe("10.00");
    expect(formatNumber(0.1, "comma", "en", 2)).toBe("0.10");
    expect(formatNumber(1000, "comma", "en", 1)).toBe("1,000.0");
    expect(formatNumber(6000, "comma", "en", 0)).toBe("6,000");
    expect(formatNumber(6000, "comma", "en", 1)).toBe("6,000.0");
  });

  it("handles zero and negative values", () => {
    expect(formatNumber(0, "auto")).toBe("0");
    expect(formatNumber(-6000, "auto", "zh")).toBe("-6000");
    expect(formatNumber(-6000, "comma", "en")).toBe("-6,000.0");
    expect(formatNumber(-1234.5, "int", "zh")).toBe("-1235");
  });

  it("auto rounds up across the grouping boundary (999.9 -> 1,000)", () => {
    expect(formatNumber(999.9, "auto", "en")).toBe("1,000");
    expect(formatNumber(999.5, "auto", "en")).toBe("1,000");
  });

  it("percent multiplies by 100 and trims trailing digits (default max 1)", () => {
    expect(formatNumber(0.35, "percent", "en")).toBe("35%");
    expect(formatNumber(0.3333, "percent", "en")).toBe("33.3%");
  });

  it("percent caps decimals via fractionDigits (0 gives whole percents)", () => {
    expect(formatNumber(0.3333, "percent", "en", 0)).toBe("33%");
    expect(formatNumber(0.3333, "percent", "en", 2)).toBe("33.33%");
    // The label panel passes 0 for comma/int; percent now honors it too.
    expect(formatNumber(0.35, "percent", "en", 0)).toBe("35%");
  });
});

describe("formatCoord / formatLatLng", () => {
  it("pins six decimals so a short stored value still reads at full precision", () => {
    // A history entry saved from "121.47" stores 121.47, not 121.470000. The
    // shared formatter is what keeps every readout at the same width.
    expect(formatCoord(121.47)).toBe("121.470000");
    expect(formatCoord(0)).toBe("0.000000");
  });

  it("groups the integer part with the en comma from 1000 up", () => {
    // Intl en grouping needs 4+ integer digits — 999.5 rounds to "999.5",
    // 1000.0 to "1,000.0". Since grouping is inherited from formatNumber's
    // comma style, the measure chip's distances and these coordinates cannot
    // disagree on the separator.
    expect(formatCoord(121.123456)).toBe("121.123456");
    expect(formatCoord(999.5)).toBe("999.500000");
    expect(formatCoord(1000)).toBe("1,000.000000");
    expect(formatLatLng(121.123456, 31.234567)).toBe("121.123456, 31.234567");
  });

  it("accepts an explicit precision", () => {
    expect(formatCoord(1.5, 2)).toBe("1.50");
    expect(formatLatLng(1.5, -2.25, 0)).toBe("2, -2");
  });

  it("uses six decimals by default so displays cannot drift apart", () => {
    expect(formatCoord(1.23456789)).toBe("1.234568");
  });
});

describe("debounce", () => {
  it("debounces rapid calls, invoking once after delay", () => {
    vi.useFakeTimers();
    const fn = vi.fn();
    const debounced = debounce(fn, 100);

    debounced();
    debounced();
    debounced();

    expect(fn).not.toHaveBeenCalled();
    vi.advanceTimersByTime(100);
    expect(fn).toHaveBeenCalledTimes(1);

    vi.useRealTimers();
  });

  it("exposes .cancel() to prevent pending invocation", () => {
    vi.useFakeTimers();
    const fn = vi.fn();
    const debounced = debounce(fn, 100);

    debounced();
    debounced.cancel();
    vi.advanceTimersByTime(100);

    expect(fn).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it("exposes .flush() to invoke immediately", () => {
    vi.useFakeTimers();
    const fn = vi.fn();
    const debounced = debounce(fn, 100);

    debounced();
    debounced.flush();

    expect(fn).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });
});

describe("formatLabelNumber", () => {
  it("keeps a whole number whole under an explicit style", () => {
    // A map label states a count or an id; the comma style's one-decimal
    // default would put "6,000.0" on the map.
    expect(formatLabelNumber(6000, "comma")).toBe("6,000");
    expect(formatLabelNumber(6000, "int")).toBe("6000");
  });

  it("leaves auto to trim its own decimals", () => {
    expect(formatLabelNumber(6000, "auto")).toBe(formatNumber(6000, "auto"));
    expect(formatLabelNumber(12.5, "auto")).toBe(formatNumber(12.5, "auto"));
  });

  it("defaults to auto, so a missing config still renders", () => {
    expect(formatLabelNumber(42)).toBe(formatNumber(42, "auto"));
  });

  it("is the label contract, not the table contract", () => {
    // The difference from formatNumber is the whole point: a table cell may
    // carry 6,000.0, a label over the map may not.
    expect(formatNumber(6000, "comma")).toBe("6,000.0");
    expect(formatLabelNumber(6000, "comma")).toBe("6,000");
    expect(formatLabelNumber(0.35, "percent")).toBe("35%");
  });
});

describe("numberFormat reuse", () => {
  it("constructs one Intl.NumberFormat per locale+options", () => {
    const Real = Intl.NumberFormat;
    // A constructable implementation: an arrow cannot be called with `new`.
    const Counting = function (
      locale?: string,
      options?: Intl.NumberFormatOptions,
    ): Intl.NumberFormat {
      return new Real(locale, options);
    } as typeof Intl.NumberFormat;
    const spy = vi.spyOn(Intl, "NumberFormat").mockImplementation(Counting);
    try {
      // A combination no other test uses, so the module cache is cold for it.
      formatNumber(0.1234, "percent", "de", 3);
      expect(spy).toHaveBeenCalledTimes(1);
      formatNumber(0.5678, "percent", "de", 3);
      expect(spy).toHaveBeenCalledTimes(1);
      // Counter-example arm: a different option set must not hit the same
      // entry, or a cache keyed by locale alone would pass the checks above.
      formatNumber(0.5, "percent", "de", 2);
      expect(spy).toHaveBeenCalledTimes(2);
    } finally {
      spy.mockRestore();
    }
  });
});

describe("cssVar", () => {
  it("reads a CSS custom property from computed styles", () => {
    const el = document.createElement("div");
    Object.defineProperty(window, "getComputedStyle", {
      value: () => ({ getPropertyValue: () => " 42px " }),
      configurable: true,
    });
    expect(cssVar(el, "--test-var")).toBe("42px");
  });

  it("falls back to provided default when empty", () => {
    const el = document.createElement("div");
    Object.defineProperty(window, "getComputedStyle", {
      value: () => ({ getPropertyValue: () => "" }),
      configurable: true,
    });
    expect(cssVar(el, "--test-var", "default")).toBe("default");
  });
});
