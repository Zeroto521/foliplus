import { describe, expect, it } from "vitest";
import type { ExportManager } from "#control/ExportControl/manager.js";

/** The entry narrows CONFIG once; the manager receives that exact type. */
type ManagerConfig = ConstructorParameters<typeof ExportManager>[2];

describe("ExportControl config narrowing", () => {
  it("rejects a flat config with a misspelt required key", () => {
    const wide: ManagerConfig = {
      name: "ExportControl",
      // @ts-expect-error filename is required; the flat ComponentConfig would admit filenam
      filenam: "map",
      format: "png",
      quality: 0.92,
      scale: 2,
      max_pixels: null,
      timeout: 7500,
    };
    expect(wide).toBeTruthy();
  });
});
