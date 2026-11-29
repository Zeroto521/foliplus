// Own-code leading underscores are reserved for Leaflet's private API names.
// These four identifiers were renamed to semantic names; this test drives the
// same scan the CLI runs, so an old spelling cannot return unnoticed.
import { describe, expect, it } from "vitest";
import { scan } from "#script/check/underscore-prefix-scan.mjs";

describe("own-code underscore prefixes", () => {
  it("does not reintroduce the renamed own-code identifiers", () => {
    expect(scan()).toEqual([]);
  });
});
