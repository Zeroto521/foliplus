// test/js/core/layer/runtime/capabilityContract — capability contract types and the cluster profile.
import { describe, expect, it } from "vitest";
import { CAP_TIER, CLUSTER_CAPABILITIES } from "#core/layer/index.js";

describe("capabilityContract", () => {
  it("publishes the exact honest cluster profile with no label slot", () => {
    expect(Object.keys(CLUSTER_CAPABILITIES).sort()).toEqual(
      [
        "bounds",
        "fill",
        "icon",
        "iconColor",
        "markerColor",
        "opacity",
        "relocatable",
        "size",
        "stroke",
        "visibility",
        "zoomRange",
      ].sort(),
    );
    expect(CLUSTER_CAPABILITIES).toEqual({
      fill: CAP_TIER.NONE,
      stroke: CAP_TIER.NONE,
      size: CAP_TIER.NONE,
      icon: CAP_TIER.NONE,
      iconColor: CAP_TIER.NONE,
      markerColor: CAP_TIER.NONE,
      opacity: CAP_TIER.NONE,
      zoomRange: CAP_TIER.NONE,
      visibility: CAP_TIER.NATIVE,
      relocatable: false,
      bounds: false,
    });
  });

  it("derives the honest tiers from one tier vocabulary", () => {
    for (const axis of [
      "fill",
      "stroke",
      "size",
      "icon",
      "iconColor",
      "markerColor",
      "opacity",
      "zoomRange",
    ] as const) {
      expect(CLUSTER_CAPABILITIES[axis]).toBe(CAP_TIER.NONE);
    }
    expect(CLUSTER_CAPABILITIES.visibility).toBe(CAP_TIER.NATIVE);
    expect(CLUSTER_CAPABILITIES.relocatable).toBe(false);
    expect(CLUSTER_CAPABILITIES.bounds).toBe(false);
  });

  it("keeps unregistered capability slots absent", () => {
    const profile = CLUSTER_CAPABILITIES as Record<string, unknown>;
    expect(profile.label).toBeUndefined();
    expect(Object.hasOwn(profile, "label")).toBe(false);
    expect(Object.hasOwn(profile, "tooltip")).toBe(false);
  });
});
