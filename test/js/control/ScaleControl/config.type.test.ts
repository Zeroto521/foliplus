import { describe, expect, it } from "vitest";
import type { ConfigScale } from "#foliplus/config-schema.js";

describe("ScaleControl config narrowing", () => {
  it("rejects a wide config with a misspelt show_zoom key", () => {
    // @ts-expect-error the entry narrows CONFIG to ConfigScale
    const wide: ConfigScale = { name: "ScaleControl", show_zoomm: true };
    expect(wide).toBeTruthy();
  });
});
