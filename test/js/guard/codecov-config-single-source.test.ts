// test/js/script/check/codecov-config.single-source - R6: the codecov thresholds have one source.
//
// codecov.yaml is the only source. A fallback constant in the reader would be a second
// place that can disagree, so these tests pin: the yaml drives the value, a missing key
// throws instead of defaulting, and no FALLBACK_* export comes back.
import { describe, expect, it } from "vitest";
import * as reader from "#script/check/codecov-config.mjs";

const yamlText = (patch: string | null): string =>
  [
    "coverage:",
    "  status:",
    "    project:",
    "      default:",
    "        target: 95%",
    "        threshold: 2%",
    "    patch:",
    "      default:",
    ...(patch === null ? [] : [`        target: ${patch}`]),
  ].join("\n");

describe("codecov thresholds have one source", () => {
  it("reads the patch target from codecov.yaml", () => {
    expect(reader.requireCodecovConfig(yamlText("90%")).patchTarget).toBe(90);
    expect(reader.requireCodecovConfig(yamlText("95%")).patchTarget).toBe(95);
  });

  it("throws when the patch target key is missing instead of defaulting", () => {
    expect(() => reader.requireCodecovConfig(yamlText(null))).toThrow(
      /coverage\.status\.patchTarget\.default\.target/,
    );
  });

  it("exports no fallback constant that could disagree with the yaml", () => {
    expect(Object.keys(reader).filter(k => k.startsWith("FALLBACK_"))).toEqual([]);
  });
});
