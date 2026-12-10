// test/js/core/layer/query/public.test.ts — the public LayerAPI type face is one frozen record.
import { describe, expect, it } from "vitest";
import { EVENTS } from "#core/event/index.js";
import {
  DIM,
  LAYER_API_CAPABILITIES,
  LAYER_API_VERSION,
  LAYER_COMMAND_KINDS,
  LAYER_KIND,
  PUBLIC_LAYER_EVENTS,
} from "#core/layer/index.js";

describe("public LayerAPI type face", () => {
  it("pins the version and its one numeric derivation", () => {
    expect(LAYER_API_VERSION).toBe("1");
    expect(LAYER_API_CAPABILITIES.version).toBe(Number(LAYER_API_VERSION));
  });

  it("advertises the visibility command kind", () => {
    expect(LAYER_COMMAND_KINDS).toContain("visibility");
  });

  it("only advertises real public events", () => {
    const all = new Set(Object.values(EVENTS));
    for (const event of PUBLIC_LAYER_EVENTS) expect(all.has(event)).toBe(true);
  });

  it("derives dims and kinds from the one vocabularies", () => {
    expect(LAYER_API_CAPABILITIES.dims).toEqual(Object.values(DIM));
    expect(LAYER_API_CAPABILITIES.kinds).toEqual(Object.values(LAYER_KIND));
  });

  it("is frozen at every level", () => {
    expect(Object.isFrozen(LAYER_API_CAPABILITIES)).toBe(true);
    for (const key of ["commands", "events", "dims", "kinds", "register", "filter"] as const) {
      expect(Object.isFrozen(LAYER_API_CAPABILITIES[key]), key).toBe(true);
    }
  });
});
