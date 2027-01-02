import { describe, expect, it } from "vitest";
import { createLogger } from "#platform/log.js";
import type { LayerUi } from "#control/LayerControl/ui/index.js";

/** LayerUi receives the entry-narrowed config through its env. */
type LayerUiEnv = ConstructorParameters<typeof LayerUi>[1];

describe("LayerControl config narrowing", () => {
  it("rejects a flat config missing required author fields", () => {
    const wide: LayerUiEnv = {
      config: {
        name: "LayerControl",
        isLabelCollisionAvoided: true,
        isCollapsedOnOutside: true,
        iconPrefix: "fa-regular",
        folders: null,
        roles: null,
        // @ts-expect-error iconPrefix is a required literal union
        icon_prefux: "fa-solid",
      },
      translate: key => key,
      _: key => key,
      log: createLogger("LayerControl"),
    };
    expect(wide).toBeTruthy();
  });
});
