// test/js/core/layer/query/public.test.ts — the public LayerAPI type face is one frozen record.
import { describe, expect, it } from "vitest";
import { EVENTS } from "#core/event/index.js";
import { DIM, LAYER_API_CAPABILITIES, LAYER_KIND } from "#core/layer/index.js";

describe("public LayerAPI type face", () => {
  it("pins the contract version", () => {
    expect(LAYER_API_CAPABILITIES.version).toBe(10);
  });

  it("keeps the contract version a numeric literal type", () => {
    // Compile-time: `version` is the literal 10, not widened to `number`.
    const literal: number extends typeof LAYER_API_CAPABILITIES.version ? never : true =
      true;
    expect(literal).toBe(true);
  });

  it("advertises the visibility command kind", () => {
    expect(LAYER_API_CAPABILITIES.commands).toContain("visibility");
  });

  it("only advertises real public events", () => {
    const all = new Set(Object.values(EVENTS));
    for (const event of LAYER_API_CAPABILITIES.events) {
      expect(all.has(event)).toBe(true);
    }
  });

  it("derives dimensions and carrier kinds from the one vocabularies", () => {
    expect(LAYER_API_CAPABILITIES.dimensions).toEqual(Object.values(DIM));
    expect(LAYER_API_CAPABILITIES.carrierKinds).toEqual(Object.values(LAYER_KIND));
  });

  it("is frozen at every level", () => {
    expect(Object.isFrozen(LAYER_API_CAPABILITIES)).toBe(true);
    for (const key of [
      "commands",
      "events",
      "dimensions",
      "carrierKinds",
      "register",
      "filter",
    ] as const) {
      expect(Object.isFrozen(LAYER_API_CAPABILITIES[key]), key).toBe(true);
    }
  });
});
