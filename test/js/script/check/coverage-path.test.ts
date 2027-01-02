// test/js/script/check/coverage-path.test.ts — the one default for each
// coverage report path family, so the project and patch coverage mirrors
// cannot drift apart from the paths the toolchain actually writes.
import { describe, expect, it } from "vitest";
import {
  DEFAULT_JS_REPORT_FILES,
  DEFAULT_PY_REPORT,
} from "#script/check/coverage-path.mjs";
import { parsePatchCoverageArgs } from "#script/check/patch-coverage.mjs";
import { parseProjectCoverageArgs } from "#script/check/project-coverage.mjs";

describe("coverage-path", () => {
  it("owns the exact defaults the coverage mirrors consume", () => {
    expect(DEFAULT_JS_REPORT_FILES).toEqual([
      "coverage/coverage-final.json",
      "coverage/lcov.info",
    ]);
    expect(DEFAULT_PY_REPORT).toBe("coverage.xml");
  });

  it("project-coverage reads its Python default from the same single source", () => {
    expect(parseProjectCoverageArgs([]).py).toBe(DEFAULT_PY_REPORT);
  });

  it("patch-coverage reads its JS and Python defaults from the same single source", () => {
    const args = parsePatchCoverageArgs([]);
    expect(args.coverage).toBe(DEFAULT_JS_REPORT_FILES[0]);
    expect(args.pyCoverage).toBe(DEFAULT_PY_REPORT);
  });
});
