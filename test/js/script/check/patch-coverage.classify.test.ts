// test/js/script/check/patch-coverage.classify.test.ts - the patch-coverage scoring aspects: file-scope classification and the per-file patch computation.
import { asDouble } from "#test/fixture.js";
import { type PatchResult, REPO, entry, stmt } from "./patch-coverage.fixture.js";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  computePatch,
  isJsFile,
  isPythonFile,
  parseIstanbul,
} from "#script/check/patch-coverage.mjs";

describe("scope classification (Python vs JS vs other)", () => {
  it("classifies a foliplus .py source as Python (excluded)", () => {
    expect(isPythonFile("foliplus/control/LayerControl.py")).toBe(true);
    expect(isJsFile("foliplus/control/LayerControl.py")).toBe(false);
  });

  it("classifies a test/python file as Python (excluded)", () => {
    expect(isPythonFile("test/python/test_layer_control.py")).toBe(true);
    expect(isJsFile("test/python/test_layer_control.py")).toBe(false);
  });

  it("classifies a script .py as Python (excluded)", () => {
    expect(isPythonFile("script/check/foo.py")).toBe(true);
    expect(isJsFile("script/check/foo.py")).toBe(false);
  });

  it("classifies a .ts source as JS (counted)", () => {
    expect(isJsFile("foliplus/js/core/layer/role.ts")).toBe(true);
    expect(isPythonFile("foliplus/js/core/layer/role.ts")).toBe(false);
  });

  it("classifies a test .ts as JS (counted)", () => {
    expect(isJsFile("test/js/script/check/patch-coverage.test.ts")).toBe(true);
    expect(isPythonFile("test/js/script/check/patch-coverage.test.ts")).toBe(false);
  });

  it("classifies a non-JS non-Python file as neither (excluded)", () => {
    const rel = "CHANGELOG.md";
    expect(isJsFile(rel)).toBe(false);
    expect(isPythonFile(rel)).toBe(false);
  });

  it("classifies a .mjs build script as JS (counted)", () => {
    expect(isJsFile("script/build/build.mjs")).toBe(true);
    expect(isPythonFile("script/build/build.mjs")).toBe(false);
  });
});
describe("computePatch", () => {
  const coverage = {
    [join(REPO, "foliplus/js/x.ts")]: entry(
      {
        "0": stmt(1),
        "1": stmt(2),
        "2": stmt(3),
        "3": stmt(4, 5),
      },
      { "0": 1, "1": 0, "2": 1, "3": 0 },
    ),
  };
  const covByRel = parseIstanbul(coverage, REPO);
  it("counts covered/uncovered added executable lines", () => {
    const diffAdded = new Map([["foliplus/js/x.ts", new Set([1, 2, 3])]]);
    const res = asDouble<PatchResult>(computePatch(diffAdded, covByRel));
    expect(res.covered).toBe(2);
    expect(res.uncovered).toBe(1);
    expect(res.total).toBe(3);
    expect(res.pct).toBeCloseTo(2 / 3, 5);
    expect(res.missing).toEqual([{ file: "foliplus/js/x.ts", lines: [2] }]);
  });

  it("skips non-executable added lines (no statement)", () => {
    const diffAdded = new Map([["foliplus/js/x.ts", new Set([1, 2, 99])]]);
    const res = asDouble<PatchResult>(computePatch(diffAdded, covByRel));
    expect(res.total).toBe(2); // line 99 is not a statement
    expect(res.covered).toBe(1);
  });

  it("scores a changed file missing from the coverage report as uncovered", () => {
    const diffAdded = new Map([
      ["foliplus/js/x.ts", new Set([1])],
      ["script/check/other.mjs", new Set([1])],
    ]);
    const res = asDouble<PatchResult>(computePatch(diffAdded, covByRel));
    const other = res.files.find(f => f.file === "script/check/other.mjs");
    expect(other?.status).toBe("no-coverage");
    expect(other?.uncovered).toBe(1);
    // x.ts line 1 is covered; other.mjs line 1 has no record and is a miss.
    expect(res.covered).toBe(1);
    expect(res.uncovered).toBe(1);
    expect(res.total).toBe(2);
    expect(res.pct).toBeCloseTo(0.5, 5);
    expect(res.missing).toEqual([{ file: "script/check/other.mjs", lines: [1] }]);
  });

  it("cannot look green when the whole patch is an unmeasured file", () => {
    const res = asDouble<PatchResult>(
      computePatch(new Map([["script/check/new.mjs", new Set([3, 4, 5])]]), new Map()),
    );
    expect(res.covered).toBe(0);
    expect(res.uncovered).toBe(3);
    expect(res.total).toBe(3);
    expect(res.pct).toBe(0);
  });

  it("filters branch partials to the added lines", () => {
    const withBranch = parseIstanbul(
      {
        [join(REPO, "foliplus/js/x.ts")]: entry(
          { "0": stmt(5) },
          { "0": 1 },
          {
            "0": { line: 5, locations: [{}, {}] },
            "1": { line: 9, locations: [{}, {}] },
          },
          { "0": [1, 0], "1": [1, 0] },
        ),
      },
      REPO,
    );
    const res = asDouble<PatchResult>(
      computePatch(new Map([["foliplus/js/x.ts", new Set([5])]]), withBranch),
    );
    expect(res.files[0].partials).toEqual([{ line: 5, untaken: 1, total: 2 }]);
  });
});

describe("computePatch", () => {
  it("reports 100% (pct 1) when there are no added executable lines", () => {
    const res = asDouble<PatchResult>(computePatch(new Map(), new Map()));
    expect(res.total).toBe(0);
    expect(res.pct).toBe(1);
    expect(res.files).toEqual([]);
  });
});
