import { describe, expect, it } from "vitest";
import type { toggleFullscreen } from "#control/FullscreenControl/logic.js";

/** The env slice passed by the entry carries ConfigFullscreen, not the flat type. */
type ToggleEnv = Parameters<typeof toggleFullscreen>[3];

describe("FullscreenControl config narrowing", () => {
  it("rejects a wide config in the downstream env", () => {
    const wide: ToggleEnv = {
      // @ts-expect-error isSelfHidden is a required boolean, not an optional unknown
      config: { name: "FullscreenControl", isSelfHidden: "true", isOthersHidden: true },
      translate: key => key,
    };
    expect(wide).toBeTruthy();
  });
});
