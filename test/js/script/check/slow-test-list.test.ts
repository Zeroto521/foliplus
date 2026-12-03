// test/js/script/check/slow-test-list — slow-project patterns and matcher.
import { describe, expect, it } from "vitest";
import { SLOW_TEST_INCLUDES, isSlowTest } from "#script/check/slow-test-list.mjs";

describe("slow test list", () => {
  it("matches directory prefixes and exact files only", () => {
    expect(isSlowTest("test/js/perf/fillValue.test.ts")).toBe(true);
    expect(isSlowTest("test/js/platform/frameBatch.bench.test.ts")).toBe(true);
    expect(isSlowTest("test/js/platform/cache.test.ts")).toBe(false);
    expect(isSlowTest("test/js/perf-extra/fillValue.test.ts")).toBe(false);
  });

  it("keeps every declared pattern inside test/js", () => {
    expect(SLOW_TEST_INCLUDES.length).toBeGreaterThan(5);
    for (const pattern of SLOW_TEST_INCLUDES) {
      expect(pattern.startsWith("test/js/")).toBe(true);
    }
  });
});
