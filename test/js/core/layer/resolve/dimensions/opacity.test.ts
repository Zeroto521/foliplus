// test/js/core/layer/resolve/dimensions/opacity.test.ts — opacity seam parity.
import { describe, expect, it } from "vitest";
import { resolvePaintOpacity } from "#core/layer/index.js";
import { opacityOf } from "#core/layer/resolve/dimensions/opacity.js";

const view = {} as Parameters<typeof opacityOf>[0];

describe("opacityOf seam", () => {
  it("matches the owner across focus, intent, declared and default", () => {
    for (const input of [
      { focused: true, intent: 0.2, declared: () => 0.4, authorDefault: 0.6 },
      { focused: false, intent: 0.2, declared: () => 0.4, authorDefault: 0.6 },
      { focused: false, intent: undefined, declared: () => 0.4, authorDefault: 0.6 },
      {
        focused: false,
        intent: undefined,
        declared: () => undefined,
        authorDefault: 0.6,
      },
      {
        focused: false,
        intent: undefined,
        declared: () => undefined,
        authorDefault: undefined,
      },
    ]) {
      expect(opacityOf(view, "a", input)).toBe(resolvePaintOpacity(input));
    }
  });
});
