// test/js/script/check/codecov-config.test.ts - the one codecov.yaml reader
// shared by the project and patch coverage mirrors.
import { describe, expect, it } from "vitest";
import { parseCodecovConfig, parsePercent } from "#script/check/codecov-config.mjs";

describe("parseCodecovConfig", () => {
  const YAML = [
    "coverage:",
    "  ignore:",
    '    - "foliplus/css/**"',
    '    - "test/**"',
    "  status:",
    "    project:",
    "      default:",
    "        target: 95%",
    "        threshold: 2%",
    "    patch:",
    "      default:",
    "        target: 90%",
    "bundle_analysis:",
    "  status:",
    "    project:",
    "      default:",
    "        target: auto",
    "        threshold: 5%",
    "    patch:",
    "      default:",
    "        target: 50%",
    "",
  ].join("\n");

  it("reads project target/threshold, patch target and ignore globs", () => {
    const cfg = parseCodecovConfig(YAML);
    expect(cfg.projectTarget).toBe(95);
    expect(cfg.projectThreshold).toBe(2);
    expect(cfg.patchTarget).toBe(90);
    expect(cfg.ignore).toEqual(["foliplus/css/**", "test/**"]);
  });

  it("does not mistake bundle_analysis's patch target for coverage's", () => {
    const cfg = parseCodecovConfig(
      [
        "bundle_analysis:",
        "  status:",
        "    patch:",
        "      default:",
        "        target: 50%",
        "",
      ].join("\n"),
    );
    expect(cfg.patchTarget).toBeNull();
  });

  it("returns null for a non-numeric percent and skips non-key YAML lines", () => {
    expect(parsePercent("auto")).toBeNull();
    const cfg = parseCodecovConfig(["- stray", "coverage:", "  key:", ""].join("\n"));
    expect(cfg.projectTarget).toBeNull();
  });

  it("accepts a bare number and leaves absent values null", () => {
    const cfg = parseCodecovConfig(
      [
        "coverage:",
        "  status:",
        "    project:",
        "      default:",
        "        target: 95",
        "",
      ].join("\n"),
    );
    expect(cfg.projectTarget).toBe(95);
    expect(cfg.projectThreshold).toBeNull();
    expect(cfg.patchTarget).toBeNull();
    expect(cfg.ignore).toEqual([]);
  });
});
