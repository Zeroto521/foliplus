// test/js/core/layer/runtime/capabilityContract — capability contract types and the cluster profile.
import { describe, expect, it } from "vitest";
import * as CONST from "#core/layer/const.js";
import { CLUSTER_CAPABILITIES } from "#core/layer/index.js";
import type {
  LayerCapabilities,
  LayerCarrier,
  LayerCarrierProbe,
} from "#core/layer/runtime/capabilityContract.js";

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
      fill: CONST.CAP_TIER.NONE,
      stroke: CONST.CAP_TIER.NONE,
      size: CONST.CAP_TIER.NONE,
      icon: CONST.CAP_TIER.NONE,
      iconColor: CONST.CAP_TIER.NONE,
      markerColor: CONST.CAP_TIER.NONE,
      opacity: CONST.CAP_TIER.NONE,
      zoomRange: CONST.CAP_TIER.NONE,
      visibility: CONST.CAP_TIER.NATIVE,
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
      expect(CLUSTER_CAPABILITIES[axis]).toBe(CONST.CAP_TIER.NONE);
    }
    expect(CLUSTER_CAPABILITIES.visibility).toBe(CONST.CAP_TIER.NATIVE);
    expect(CLUSTER_CAPABILITIES.relocatable).toBe(false);
    expect(CLUSTER_CAPABILITIES.bounds).toBe(false);
  });

  it("keeps unregistered capability slots absent", () => {
    const profile = CLUSTER_CAPABILITIES as Record<string, unknown>;
    expect(profile.label).toBeUndefined();
    expect(Object.hasOwn(profile, "label")).toBe(false);
    expect(Object.hasOwn(profile, "tooltip")).toBe(false);
  });

  it("exports contract types that describe the one carrier shape", () => {
    const carrier = { layer: null } satisfies LayerCarrier;
    const probe = {
      stroke: "native",
      fill: "none",
      size: "none",
      icon: "native",
      iconColor: "none",
      markerColor: "none",
      migratable: "ok",
    } satisfies LayerCarrierProbe;
    const capabilities = {
      ...CLUSTER_CAPABILITIES,
      label: "pane",
    } satisfies LayerCapabilities;
    expect(carrier.layer).toBeNull();
    expect(probe.migratable).toBe("ok");
    expect(capabilities.label).toBe("pane");
  });
});
