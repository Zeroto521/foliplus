// test/js/core/layer/resolve/dimension/border — the single border write seam: sparse patches, type gates and provider-key translation.
import { describe, expect, it } from "vitest";
import {
  type BorderPatch,
  borderPatch,
  borderPatchFromProvider,
} from "#core/layer/index.js";

const BASE: BorderPatch = { color: "#333333", weight: 2 };

describe("border write seam", () => {
  it("merges only known, well-typed keys and reports a real change", () => {
    const next = borderPatch(BASE, { color: "#abcdef", bogus: 1 } as BorderPatch);
    expect(next.value).toEqual({ color: "#abcdef", weight: 2 });
    expect(next.changed).toBe(true);
    expect(BASE).toEqual({ color: "#333333", weight: 2 });
  });

  it("keeps the base value for keys the patch omits or mistypes", () => {
    const next = borderPatch(BASE, {
      color: 42,
      weight: "3",
    } as unknown as BorderPatch);
    expect(next.value).toBe(BASE);
    expect(next.changed).toBe(false);
    expect(borderPatch(BASE, { weight: 4 }).value).toEqual({
      color: "#333333",
      weight: 4,
    });
    expect(borderPatch(BASE, {}).changed).toBe(false);
  });

  it("rejects a non-finite weight before it can reach persistence or a component", () => {
    expect(borderPatch(BASE, { weight: Number.NaN }).changed).toBe(false);
    expect(borderPatch(BASE, { weight: Number.POSITIVE_INFINITY }).changed).toBe(false);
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
