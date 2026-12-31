// test/js/core/layer/resolve/dimension/border — the border read seam (single-owner synthesis + mode derivation) and the write seam: sparse patches, type gates and provider-key translation.
import { asDouble } from "#test/fixture.js";
import { describe, expect, it } from "vitest";
import {
  type BorderPatch,
  type ValueConfig,
  borderOf,
  borderPatch,
  borderPatchFromProvider,
} from "#core/layer/index.js";

const VALUE: ValueConfig = {
  field: "pop",
  method: "quantile",
  classes: 5,
  scheme: "YlOrBr",
};

describe("borderOf (read seam)", () => {
  it("merges colour/weight intent over declared over author, per key", () => {
    expect(
      borderOf({
        intent: { color: "#111111" },
        declared: { color: "#222222", weight: 5 },
        author: { color: "#333333", weight: 2 },
      }),
    ).toEqual({ color: "#111111", weight: 5, mode: "solid", value: undefined });
  });

  it("derives the mode from the merged value when no explicit mode exists", () => {
    expect(
      borderOf({
        intent: {},
        declared: { value: VALUE },
        author: { color: "#333333", weight: 2 },
      }),
    ).toEqual({ color: "#333333", weight: 2, mode: "value", value: VALUE });
  });

  it("prefers an explicit declared mode over the value-derived mode", () => {
    expect(
      borderOf({
        intent: {},
        declared: { mode: "solid", value: VALUE },
        author: { color: "#333333", weight: 2 },
      }).mode,
    ).toBe("solid");
  });

  it("prefers an explicit intent mode and value over the declared tier", () => {
    const intentValue = { ...VALUE, field: "intent-field" };
    expect(
      borderOf({
        intent: { mode: "value", value: intentValue },
        declared: { mode: "solid", value: VALUE },
        author: { color: "#333333", weight: 2 },
      }),
    ).toEqual({ color: "#333333", weight: 2, mode: "value", value: intentValue });
  });

  it("falls back to the captured author stroke with a solid mode", () => {
    expect(
      borderOf({
        intent: {},
        declared: {},
        author: { color: "#333333", weight: 2 },
      }),
    ).toEqual({ color: "#333333", weight: 2, mode: "solid", value: undefined });
  });
});

const BASE: BorderPatch = { color: "#333333", weight: 2 };

describe("border write seam", () => {
  it("merges only known, well-typed keys and reports a real change", () => {
    const next = borderPatch(BASE, { color: "#abcdef", bogus: 1 } as BorderPatch);
    expect(next.value).toEqual({ color: "#abcdef", weight: 2 });
    expect(next.isChanged).toBe(true);
    expect(BASE).toEqual({ color: "#333333", weight: 2 });
  });

  it("keeps the base value for keys the patch omits or mistypes", () => {
    const next = borderPatch(
      BASE,
      asDouble<BorderPatch>({
        color: 42,
        weight: "3",
      }),
    );
    expect(next.value).toBe(BASE);
    expect(next.isChanged).toBe(false);
    expect(borderPatch(BASE, { weight: 4 }).value).toEqual({
      color: "#333333",
      weight: 4,
    });
    expect(borderPatch(BASE, {}).isChanged).toBe(false);
  });

  it("rejects a non-finite weight before it can reach persistence or a component", () => {
    expect(borderPatch(BASE, { weight: Number.NaN }).isChanged).toBe(false);
    expect(borderPatch(BASE, { weight: Number.POSITIVE_INFINITY }).isChanged).toBe(
      false,
    );
  });

  it("translates the delegated provider vocabulary with the same field contract", () => {
    expect(
      borderPatchFromProvider({
        borderColor: "#00ff00",
        borderWeight: 3,
        labelShow: true,
      }),
    ).toEqual({ color: "#00ff00", weight: 3 });
    expect(borderPatchFromProvider({ borderColor: 42, borderWeight: "3" })).toBeNull();
    expect(borderPatchFromProvider({})).toBeNull();
  });

  it("reads a provider patch back into the same shape the write seam accepts", () => {
    const provider = { borderColor: "#abcdef", borderWeight: 1 };
    const patch = borderPatchFromProvider(provider)!;
    expect(borderPatch(BASE, patch).value).toEqual({ color: "#abcdef", weight: 1 });
  });
});
