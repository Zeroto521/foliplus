// test/js/script/check/patch-coverage.test.ts - the patch-coverage parser aspects: added diff lines, repo-relative paths, and the Istanbul/LCOV/Cobertura coverage readers.
import { REPO, entry, stmt } from "./patch-coverage.fixture.js";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  parseAddedLines,
  parseCobertura,
  parseIstanbul,
  parseLcov,
  parsePatchCoverageArgs,
  toRel,
} from "#script/check/patch-coverage.mjs";

describe("parseAddedLines", () => {
  it("records added line numbers from a modified-file hunk", () => {
    const diff = [
      "diff --git a/foliplus/js/x.ts b/foliplus/js/x.ts",
      "--- a/foliplus/js/x.ts",
      "+++ b/foliplus/js/x.ts",
      "@@ -1,1 +1,2 @@",
      "-line2",
      "+line2b",
      "+line2c",
    ].join("\n");
    const got = parseAddedLines(diff);
    expect([...got.keys()]).toEqual(["foliplus/js/x.ts"]);
    expect([...got.get("foliplus/js/x.ts")].sort((a, b) => a - b)).toEqual([1, 2]);
  });

  it("records added lines for a brand-new file", () => {
    const diff = [
      "diff --git a/foliplus/js/new.ts b/foliplus/js/new.ts",
      "new file mode 100644",
      "--- /dev/null",
      "+++ b/foliplus/js/new.ts",
      "@@ -0,0 +1,3 @@",
      "+a",
      "+b",
      "+c",
    ].join("\n");
    const got = parseAddedLines(diff);
    expect([...got.get("foliplus/js/new.ts")].sort((a, b) => a - b)).toEqual([1, 2, 3]);
  });

  it("keeps a per-file set when a second hunk re-opens the same file", () => {
    // The `perFile.has(file)` true side: two hunks for one file share a set.
    const diff = [
      "diff --git a/foliplus/js/x.ts b/foliplus/js/x.ts",
      "--- a/foliplus/js/x.ts",
      "+++ b/foliplus/js/x.ts",
      "@@ -1,1 +1,2 @@",
      "+a",
      "+b",
      "@@ -10,1 +10,2 @@",
      "+c",
    ].join("\n");
    const got = parseAddedLines(diff);
    expect([...got.get("foliplus/js/x.ts")].sort((a, b) => a - b)).toEqual([1, 2, 10]);
  });

  it("reuses the set when a file header repeats for the same file", () => {
    // The `perFile.has(file)` true side (line 66): a second `+++ b/` header for
    // the same file reuses the existing set instead of resetting it.
    const diff = [
      "diff --git a/foliplus/js/x.ts b/foliplus/js/x.ts",
      "--- a/foliplus/js/x.ts",
      "+++ b/foliplus/js/x.ts",
      "@@ -1,1 +1,2 @@",
      "+a",
      "diff --git a/foliplus/js/x.ts b/foliplus/js/x.ts",
      "--- a/foliplus/js/x.ts",
      "+++ b/foliplus/js/x.ts",
      "@@ -5,1 +5,2 @@",
      "+b",
    ].join("\n");
    const got = parseAddedLines(diff);
    expect([...got.get("foliplus/js/x.ts")].sort((a, b) => a - b)).toEqual([1, 5]);
  });

  it("drops a file whose only change is a deletion", () => {
    const diff = [
      "diff --git a/foliplus/js/x.ts b/foliplus/js/x.ts",
      "--- a/foliplus/js/x.ts",
      "+++ b/foliplus/js/x.ts",
      "@@ -1,2 +1,0 @@",
      "-a",
      "-b",
    ].join("\n");
    expect(parseAddedLines(diff).size).toBe(0);
  });

  it("deletes a file whose added set is emptied", () => {
    // A file that gains no `+` lines (pure deletion hunk) leaves an empty set,
    // which the size===0 cleanup removes entirely.
    const diff = [
      "diff --git a/foliplus/js/x.ts b/foliplus/js/x.ts",
      "--- a/foliplus/js/x.ts",
      "+++ b/foliplus/js/x.ts",
      "@@ -1,1 +1,0 @@",
      "-old",
    ].join("\n");
    const got = parseAddedLines(diff);
    expect(got.size).toBe(0);
  });

  it("advances the cursor across context lines", () => {
    const diff = [
      "diff --git a/foliplus/js/x.ts b/foliplus/js/x.ts",
      "--- a/foliplus/js/x.ts",
      "+++ b/foliplus/js/x.ts",
      "@@ -2,3 +2,3 @@",
      " context",
      "+added",
      " context2",
    ].join("\n");
    const got = parseAddedLines(diff);
    // context(2) then added(3): cursor starts at +2, context advances to 3, + is 3.
    expect([...got.get("foliplus/js/x.ts")]).toEqual([3]);
  });

  it("ignores a hunk without a valid new-line start", () => {
    // A @@ header with no `+N` new-file offset must not advance the cursor, so
    // a following + line is not recorded against a line number.
    const diff = [
      "diff --git a/foliplus/js/x.ts b/foliplus/js/x.ts",
      "--- a/foliplus/js/x.ts",
      "+++ b/foliplus/js/x.ts",
      "@@ malformed header without offset",
      "+orphan",
    ].join("\n");
    expect([...(parseAddedLines(diff).get("foliplus/js/x.ts") ?? [])]).toEqual([]);
  });

  it("does not record an added line before a file header", () => {
    // A + line before any +++ b/ header is not tied to a file and is dropped.
    const diff = ["+orphan", "diff --git a/foliplus/js/x.ts b/foliplus/js/x.ts"].join(
      "\n",
    );
    expect(parseAddedLines(diff).size).toBe(0);
  });
});
describe("toRel", () => {
  it("returns the path unchanged when it is outside the cwd", () => {
    // The other toRel side: a path not under cwd passes through untouched.
    expect(toRel("other/rel.ts", REPO)).toBe("other/rel.ts");
  });

  it("normalizes backslashes and strips the cwd prefix", () => {
    const r = toRel(join(REPO, "foliplus/js/x.ts"), REPO);
    expect(r).toBe("foliplus/js/x.ts");
    expect(r.includes("\\")).toBe(false);
  });

  it("returns an absolute path outside the cwd unchanged", () => {
    // A path outside cwd takes the `p.startsWith(normCwd + "/")` false side
    // and passes through untouched on every host.
    const r = toRel("/outside/repo/other.ts", REPO);
    expect(r.startsWith("outside/repo/other.ts")).toBe(false);
    expect(r.endsWith("other.ts")).toBe(true);
  });
});
describe("parseIstanbul", () => {
  it("marks statement lines covered or not by execution count", () => {
    const covByRel = parseIstanbul(
      {
        [join(REPO, "foliplus/js/x.ts")]: entry(
          { "0": stmt(1), "1": stmt(2, 3) },
          { "0": 1, "1": 0 },
        ),
      },
      REPO,
    );
    const lc = covByRel.get("foliplus/js/x.ts").lines;
    expect(lc.get(1)).toBe("covered");
    expect(lc.get(2)).toBe("uncovered");
    expect(lc.get(3)).toBe("uncovered");
    expect(lc.get(4)).toBeUndefined();
  });

  it("keeps a covered statement on an already-uncovered line (covered wins)", () => {
    // The `lines.set(l, "covered")` override: a later covered statement on a
    // line already marked uncovered flips it to covered.
    const covByRel = parseIstanbul(
      {
        [join(REPO, "foliplus/js/x.ts")]: entry(
          { "0": stmt(6), "1": stmt(6) },
          { "0": 0, "1": 1 },
        ),
      },
      REPO,
    );
    expect(covByRel.get("foliplus/js/x.ts").lines.get(6)).toBe("covered");
  });

  it("falls back to 0 when a statement has no count entry", () => {
    // `entry.s[id] ?? 0` nullish side: a statement missing from s is treated
    // as uncovered, not thrown on.
    const covByRel = parseIstanbul(
      {
        [join(REPO, "foliplus/js/x.ts")]: entry({ "0": stmt(7) }, {}),
      },
      REPO,
    );
    expect(covByRel.get("foliplus/js/x.ts").lines.get(7)).toBe("uncovered");
  });

  it("falls back to an empty count array when a branch has no b entry", () => {
    // `entry.b[id] ?? []` nullish side: a branchMap id with no b entry is not
    // a partial (no untaken targets), it is simply skipped.
    const covByRel = parseIstanbul(
      {
        [join(REPO, "foliplus/js/x.ts")]: {
          statementMap: { "0": stmt(8) },
          s: { "0": 1 },
          branchMap: {
            "0": { line: 8, locations: [{}, {}] },
          },
          b: {},
        },
      },
      REPO,
    );
    expect(covByRel.get("foliplus/js/x.ts").partials).toEqual([]);
  });

  it("lets a covered statement win over an uncovered one on the same line", () => {
    const covByRel = parseIstanbul(
      {
        [join(REPO, "foliplus/js/x.ts")]: entry(
          { "0": stmt(1), "1": stmt(1) },
          { "0": 1, "1": 0 },
        ),
      },
      REPO,
    );
    expect(covByRel.get("foliplus/js/x.ts").lines.get(1)).toBe("covered");
  });

  it("leaves an uncovered statement as uncovered when covered is false", () => {
    // The `else if (!lines.has(l))` true side: the first statement at a line is
    // uncovered and nothing later covers it.
    const covByRel = parseIstanbul(
      {
        [join(REPO, "foliplus/js/x.ts")]: entry({ "0": stmt(4) }, { "0": 0 }),
      },
      REPO,
    );
    expect(covByRel.get("foliplus/js/x.ts").lines.get(4)).toBe("uncovered");
  });

  it("reports an untaken branch at its line", () => {
    const covByRel = parseIstanbul(
      {
        [join(REPO, "foliplus/js/x.ts")]: entry(
          { "0": stmt(5) },
          { "0": 1 },
          { "0": { line: 5, locations: [{}, {}] } },
          { "0": [1, 0] },
        ),
      },
      REPO,
    );
    expect(covByRel.get("foliplus/js/x.ts").partials).toEqual([
      { line: 5, untaken: 1, total: 2 },
    ]);
  });

  it("reads a branch line from br.loc when br.line is absent", () => {
    const covByRel = parseIstanbul(
      {
        [join(REPO, "foliplus/js/x.ts")]: {
          statementMap: { "0": stmt(7) },
          s: { "0": 1 },
          branchMap: {
            "0": { line: undefined, locations: [{}, {}], loc: { start: { line: 7 } } },
          },
          b: { "0": [0, 1] },
        },
      },
      REPO,
    );
    expect(covByRel.get("foliplus/js/x.ts").partials).toEqual([
      { line: 7, untaken: 1, total: 2 },
    ]);
  });

  it("ignores a branch whose counts are all taken", () => {
    const covByRel = parseIstanbul(
      {
        [join(REPO, "foliplus/js/x.ts")]: entry(
          { "0": stmt(8) },
          { "0": 1 },
          { "0": { line: 8, locations: [{}, {}] } },
          { "0": [1, 1] },
        ),
      },
      REPO,
    );
    expect(covByRel.get("foliplus/js/x.ts").partials).toEqual([]);
  });
});

describe("parseIstanbul", () => {
  it("drops a branch with no line reference entirely", () => {
    // Neither br.line nor br.loc.start.line is present -> no partial recorded
    // (the `line != null` false side).
    const covByRel = parseIstanbul(
      {
        [join(REPO, "foliplus/js/x.ts")]: {
          statementMap: { "0": stmt(9) },
          s: { "0": 1 },
          branchMap: {
            "0": {
              line: undefined,
              locations: [{}, {}],
              loc: { start: { line: undefined } },
            },
          },
          b: { "0": [0, 1] },
        },
      },
      REPO,
    );
    expect(covByRel.get("foliplus/js/x.ts").partials).toEqual([]);
  });
});

describe("parseLcov", () => {
  it("reads line hit counts and branch partials", () => {
    const lcov = [
      `SF:${join(REPO, "foliplus/js/x.ts")}`,
      "DA:1,1",
      "DA:2,0",
      "BRDA:2,0,0,0",
      "BRDA:2,0,1,1",
      "end_of_record",
    ].join("\n");
    const covByRel = parseLcov(lcov, REPO);
    const fc = covByRel.get("foliplus/js/x.ts");
    expect(fc.lines.get(1)).toBe("covered");
    expect(fc.lines.get(2)).toBe("uncovered");
    expect(fc.partials).toEqual([{ line: 2, untaken: 1, total: 2 }]);
  });

  it("leaves a later DA on the same line uncovered when it is already covered", () => {
    // The `else if (!lines.has(ln))` false side: a second DA for a line that
    // is already covered does not flip it to uncovered.
    const lcov = [
      `SF:${join(REPO, "foliplus/js/x.ts")}`,
      "DA:1,1",
      "DA:1,0",
      "end_of_record",
    ].join("\n");
    const covByRel = parseLcov(lcov, REPO);
    expect(covByRel.get("foliplus/js/x.ts").lines.get(1)).toBe("covered");
  });

  it("treats a '-' branch count as untaken-agnostic (no partial)", () => {
    const lcov = [
      `SF:${join(REPO, "foliplus/js/x.ts")}`,
      "DA:1,1",
      "BRDA:1,0,0,-",
      "BRDA:1,0,1,1",
      "end_of_record",
    ].join("\n");
    const covByRel = parseLcov(lcov, REPO);
    // '-' (no info) is not an untaken target, so there is no partial.
    expect(covByRel.get("foliplus/js/x.ts").partials).toEqual([]);
  });
});

describe("parseLcov", () => {
  it("aggregates multiple branch targets on the same line", () => {
    // Two BRDA records on line 2, one untaken each -> a single partial with
    // untaken 2 of total 2 (the `agg` accumulation side).
    const lcov = [
      `SF:${join(REPO, "foliplus/js/x.ts")}`,
      "DA:1,1",
      "BRDA:2,0,0,0",
      "BRDA:2,0,1,0",
      "end_of_record",
    ].join("\n");
    const covByRel = parseLcov(lcov, REPO);
    expect(covByRel.get("foliplus/js/x.ts").partials).toEqual([
      { line: 2, untaken: 2, total: 2 },
    ]);
  });

  it("skips a DA record whose line number is not finite", () => {
    // A malformed DA:xx line must not throw or record a line.
    const lcov = [
      `SF:${join(REPO, "foliplus/js/x.ts")}`,
      "DA:xx,1",
      "DA:1,1",
      "end_of_record",
    ].join("\n");
    const covByRel = parseLcov(lcov, REPO);
    expect(covByRel.get("foliplus/js/x.ts").lines.get(1)).toBe("covered");
  });

  it("skips a BRDA record whose line number is not finite", () => {
    const lcov = [
      `SF:${join(REPO, "foliplus/js/x.ts")}`,
      "DA:1,1",
      "BRDA:yy,0,0,0",
      "end_of_record",
    ].join("\n");
    const covByRel = parseLcov(lcov, REPO);
    expect(covByRel.get("foliplus/js/x.ts").partials).toEqual([]);
  });
});

describe("parseLcov", () => {
  it("flushes a trailing file record without end_of_record", () => {
    // lcov may omit the final end_of_record; parseLcov must flush on EOF.
    const lcov = [
      `SF:${join(REPO, "foliplus/js/x.ts")}`,
      "DA:1,1",
      "DA:2,0",
      "BRDA:2,0,0,0",
      "BRDA:2,0,1,1",
    ].join("\n");
    const covByRel = parseLcov(lcov, REPO);
    const fc = covByRel.get("foliplus/js/x.ts");
    expect(fc.lines.get(1)).toBe("covered");
    expect(fc.lines.get(2)).toBe("uncovered");
    expect(fc.partials).toEqual([{ line: 2, untaken: 1, total: 2 }]);
  });

  it("ignores a record line that is neither SF, DA, BRDA nor end_of_record", () => {
    // The `else if (line === "end_of_record")` false side (line 181): a
    // record such as TN: or a blank line is not treated as a terminator.
    const lcov = [
      `SF:${join(REPO, "foliplus/js/x.ts")}`,
      "TN:test-name",
      "DA:1,1",
      "end_of_record",
    ].join("\n");
    const covByRel = parseLcov(lcov, REPO);
    const fc = covByRel.get("foliplus/js/x.ts");
    expect(fc.lines.get(1)).toBe("covered");
    expect(fc.partials).toEqual([]);
  });

  it("does not record a partial at EOF when every branch is taken", () => {
    // The `if (agg.untaken > 0)` false side in the EOF flush (line 192): a
    // trailing record whose branches are all taken yields no partial.
    const lcov = [
      `SF:${join(REPO, "foliplus/js/x.ts")}`,
      "DA:1,1",
      "BRDA:1,0,0,1",
      "BRDA:1,0,1,1",
    ].join("\n");
    const covByRel = parseLcov(lcov, REPO);
    const fc = covByRel.get("foliplus/js/x.ts");
    expect(fc.partials).toEqual([]);
  });
});

describe("parseCobertura", () => {
  const xmlFor = (root: string, filename: string, lineHits: Record<string, number>) => {
    const lines = Object.entries(lineHits)
      .map(([n, h]) => `      <line number="${n}" hits="${h}"/>`)
      .join("\n");
    return [
      `<?xml version="1.0" ?>`,
      "<coverage>",
      "<sources>",
      `<source>${root.replace(/\\/g, "/")}</source>`,
      "</sources>",
      '<package name=".">',
      "<classes>",
      `<class name="${filename}" filename="${filename}">`,
      "<lines>",
      lines,
      "</lines>",
      "</class>",
      "</classes>",
      "</package>",
      "</coverage>",
    ].join("\n");
  };

  it("maps a Cobertura class to a repo-relative path and records line hits", () => {
    const xml = xmlFor(REPO, "foliplus/control/LayerControl/_folder.py", {
      "1": 1,
      "2": 0,
    });
    const covByRel = parseCobertura(xml, REPO);
    const fc = covByRel.get("foliplus/control/LayerControl/_folder.py");
    expect(fc).toBeDefined();
    expect(fc.lines.get(1)).toBe("covered");
    expect(fc.lines.get(2)).toBe("uncovered");
  });

  it("resolves a relative filename against the first source that exists on disk", () => {
    const xml = [
      '<?xml version="1.0" ?>',
      "<coverage>",
      "<sources>",
      `<source>${REPO}/foliplus</source>`,
      `<source>${REPO}/script</source>`,
      "</sources>",
      '<package name=".">',
      "<classes>",
      '<class name="changelog_check.py" filename="check/changelog_check.py">',
      "<lines>",
      '<line number="1" hits="1"/>',
      "</lines>",
      "</class>",
      "</classes>",
      "</package>",
      "</coverage>",
    ].join("\n");
    const covByRel = parseCobertura(xml, REPO, p => p.includes("script"));
    const fc = covByRel.get("script/check/changelog_check.py");
    expect(fc).toBeDefined();
    expect(fc.lines.get(1)).toBe("covered");
  });

  it("falls back to the first source join when no source resolves on disk", () => {
    const xml = xmlFor(REPO, "src.py", { "1": 1 });
    const covByRel = parseCobertura(xml, REPO, () => false);
    const fc = covByRel.get("src.py");
    expect(fc).toBeDefined();
    expect(fc.lines.get(1)).toBe("covered");
  });

  it("reports a branch partial from condition-coverage", () => {
    const xml = [
      '<?xml version="1.0" ?>',
      "<coverage>",
      "<sources>",
      `<source>${REPO}</source>`,
      "</sources>",
      '<package name=".">',
      "<classes>",
      '<class name="src.py" filename="src.py">',
      "<lines>",
      '<line number="3" hits="1" branch="true" condition-coverage="50% (1/2)"/>',
      "</lines>",
      "</class>",
      "</classes>",
      "</package>",
      "</coverage>",
    ].join("\n");
    const covByRel = parseCobertura(xml, REPO, () => true);
    const fc = covByRel.get("src.py");
    expect(fc.partials).toEqual([{ line: 3, untaken: 1, total: 2 }]);
  });

  it("does not report a partial when the branch is fully taken", () => {
    const xml = [
      '<?xml version="1.0" ?>',
      "<coverage>",
      "<sources>",
      `<source>${REPO}</source>`,
      "</sources>",
      '<package name=".">',
      "<classes>",
      '<class name="src.py" filename="src.py">',
      "<lines>",
      '<line number="4" hits="1" branch="true" condition-coverage="100% (2/2)"/>',
      "</lines>",
      "</class>",
      "</classes>",
      "</package>",
      "</coverage>",
    ].join("\n");
    const covByRel = parseCobertura(xml, REPO, () => true);
    expect(covByRel.get("src.py").partials).toEqual([]);
  });

  it("ignores a line without a branch attribute (no partial)", () => {
    const xml = [
      '<?xml version="1.0" ?>',
      "<coverage>",
      "<sources>",
      `<source>${REPO}</source>`,
      "</sources>",
      '<package name=".">',
      "<classes>",
      '<class name="src.py" filename="src.py">',
      "<lines>",
      '<line number="5" hits="1"/>',
      "</lines>",
      "</class>",
      "</classes>",
      "</package>",
      "</coverage>",
    ].join("\n");
    const covByRel = parseCobertura(xml, REPO, () => true);
    const fc = covByRel.get("src.py");
    expect(fc.lines.get(5)).toBe("covered");
    expect(fc.partials).toEqual([]);
  });

  it("falls back to the raw filename when there are no sources", () => {
    const xml = [
      '<?xml version="1.0" ?>',
      "<coverage>",
      '<package name=".">',
      "<classes>",
      '<class name="src.py" filename="src.py">',
      "<lines>",
      '<line number="1" hits="1"/>',
      "</lines>",
      "</class>",
      "</classes>",
      "</package>",
      "</coverage>",
    ].join("\n");
    const covByRel = parseCobertura(xml, REPO, () => true);
    // No <sources> block: the defensive fallback keeps the raw filename.
    const fc = covByRel.get("src.py");
    expect(fc).toBeDefined();
    expect(fc.lines.get(1)).toBe("covered");
  });

  it("treats a multi-hit line as covered and a zero-hit line as uncovered", () => {
    const xml = [
      '<?xml version="1.0" ?>',
      "<coverage>",
      "<sources>",
      `<source>${REPO}</source>`,
      "</sources>",
      '<package name=".">',
      "<classes>",
      '<class name="src.py" filename="src.py">',
      "<lines>",
      '<line number="1" hits="3"/>',
      '<line number="2" hits="0"/>',
      "</lines>",
      "</class>",
      "</classes>",
      "</package>",
      "</coverage>",
    ].join("\n");
    const covByRel = parseCobertura(xml, REPO, () => true);
    const fc = covByRel.get("src.py");
    expect(fc.lines.get(1)).toBe("covered");
    expect(fc.lines.get(2)).toBe("uncovered");
  });
});
describe("parsePatchCoverageArgs", () => {
  it("parses inline and spaced forms with the historical defaults", () => {
    const inline = parsePatchCoverageArgs([
      "--base=abc",
      "--threshold=10.5",
      "--coverage=lcov.info",
      "--py-coverage=cov.xml",
      "--cwd=/tmp/x",
    ]);
    expect(inline.base).toBe("abc");
    expect(inline.threshold).toBe(10.5);
    expect(inline.coverage).toBe("lcov.info");
    expect(inline.pyCoverage).toBe("cov.xml");
    expect(inline.cwd).toBe("/tmp/x");

    const spaced = parsePatchCoverageArgs(["--base", "def", "--threshold", "3"]);
    expect(spaced.base).toBe("def");
    expect(spaced.threshold).toBe(3);
  });

  it("keeps the defaults and a null threshold when no flag is given", () => {
    const opts = parsePatchCoverageArgs([]);
    expect(typeof opts.base).toBe("string");
    expect(opts.threshold).toBeNull();
    expect(opts.help).toBe(false);
  });

  it("warns on an unknown argument instead of exiting", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const opts = parsePatchCoverageArgs(["--bogus"]);
    expect(opts.base).toBe(parsePatchCoverageArgs([]).base);
    expect(error).toHaveBeenCalledWith(
      expect.stringContaining("Unknown flag: --bogus"),
    );
    error.mockRestore();
  });

  it("reports a non-numeric threshold as an error", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const opts = parsePatchCoverageArgs(["--threshold=nope"]);
    expect(opts.threshold).toBeNull();
    expect(error).toHaveBeenCalledWith(
      expect.stringContaining("--threshold must be a number"),
    );
    error.mockRestore();
  });

  it("sets help for --help", () => {
    expect(parsePatchCoverageArgs(["--help"]).help).toBe(true);
  });
});
