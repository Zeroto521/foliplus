// test/js/core/layer/paint/observation — the shared paint-opacity rule.
//
// The paint observation composition that used to live beside it was retired
// (no production consumer read the full record). `resolvePaintOpacity` is the
// one opacity rule the panel, the style projection and the attribution all
// call, so the precedence is pinned here.
import { describe, expect, it, vi } from "vitest";
import { resolvePaintOpacity } from "#core/layer/index.js";

describe("resolvePaintOpacity", () => {
  it("lets a live focus paint at full strength", () => {
    const declared = vi.fn(() => 0.2);
    expect(
      resolvePaintOpacity({
        isFocused: true,
        intent: 0.4,
        declared,
        authorDefault: 0.6,
      }),
    ).toBe(1);
    expect(declared).not.toHaveBeenCalled();
  });

  it("prefers the user intent over every author input", () => {
    const declared = vi.fn(() => 0.2);
    expect(
      resolvePaintOpacity({
        isFocused: false,
        intent: 0.7,
        declared,
        authorDefault: 0.6,
      }),
    ).toBe(0.7);
    // The declaration parse is paid for only when the user has no value.
    expect(declared).not.toHaveBeenCalled();
  });

  it("parses the declaration before falling back to the registry default", () => {
    const declared = vi.fn(() => 0.2);
    expect(
      resolvePaintOpacity({
        isFocused: false,
        intent: undefined,
        declared,
        authorDefault: 0.6,
      }),
    ).toBe(0.2);
    expect(declared).toHaveBeenCalledTimes(1);
    expect(
      resolvePaintOpacity({
        isFocused: false,
        intent: undefined,
        declared: () => undefined,
        authorDefault: 0.6,
      }),
    ).toBe(0.6);
    expect(
      resolvePaintOpacity({
        isFocused: false,
        intent: undefined,
        declared: () => undefined,
        authorDefault: undefined,
      }),
    ).toBe(1);
  });
});
