// test/js/script/check/underscore-prefix-scan.test.ts — mirror of the canonical scan module.
import { describe, expect, it } from "vitest";
import { scan } from "#script/check/underscore-prefix-scan.mjs";

describe("underscore-prefix scan", () => {
  it("finds no old own-code spellings in the production JS tree", () => {
    expect(scan()).toEqual([]);
  });
});
