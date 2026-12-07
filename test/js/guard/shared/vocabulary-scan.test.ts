// test/js/guard/shared/vocabulary-scan.test — the scanner kit's contract.
import {
  STRING_MARK,
  codeOnly,
  codeOnlyLiterals,
  staleLineAllowlist,
  tokenizeStrings,
} from "./vocabulary-scan.js";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();

/** Guards migrated off a private comment stripper. Each must keep importing the
 *  shared owner and keep no local copy. resolve-once is deliberately absent: it
 *  is migrated by the in-flight #1949, not by this batch. */
/** Guards whose scan only needs comments blanked; string content stays
 *  visible on purpose for the guards that match tokens inside strings. */
const SHARED_CODE_ONLY_GUARDS = [
  "test/js/guard/author-name-single-write.test.ts",
  "test/js/guard/bare-timer.test.ts",
  "test/js/guard/crs-conversion-boundary.test.ts",
  "test/js/guard/crs-type-literal.test.ts",
  "test/js/guard/glyph-prefix-guard.test.ts",
  "test/js/guard/layer-view-facade.test.ts",
  "test/js/guard/layerdoc-single-record.test.ts",
  "test/js/guard/listener-guard.test.ts",
  "test/js/guard/marker-icon-set-icon-guard.test.ts",
  "test/js/guard/placement-provenance.test.ts",
  "test/js/guard/provenance-vocabulary.test.ts",
  "test/js/guard/rail-listener-scope.test.ts",
  "test/js/guard/reveal-consumer.test.ts",
] as const;

/** Guards that must not see string/template contents: a banned token quoted
 *  in a message is not a use, so they import codeOnlyLiterals. */
const SHARED_CODE_ONLY_LITERAL_GUARDS = [
  "test/js/guard/panel-row-sequence.test.ts",
  "test/js/guard/row-frame-commit.test.ts",
  "test/js/guard/row-order-invariance.test.ts",
] as const;

type Stripper = "codeOnly" | "codeOnlyLiterals";

/** A migrated guard must import its semantic stripper and define no local
 *  copy. The expected primitive is per guard: the two needs are different and
 *  collapsing them into one rule was the #1959 P1. */
const ownerViolations = (
  sources: Readonly<Record<string, string>>,
  expected: Readonly<Record<string, Stripper>>,
): string[] => {
  const out: string[] = [];
  for (const [rel, primitive] of Object.entries(expected)) {
    const src = sources[rel] ?? "";
    const importLine =
      "import { " + primitive + ' } from "./shared/vocabulary-scan.js";';
    if (!src.includes(importLine)) {
      out.push(rel + ": no shared " + primitive + " import");
    }
    if (src.includes("const codeOnly") || src.includes("function codeOnly")) {
      out.push(rel + ": local codeOnly copy");
    }
  }
  return out;
};

const expectedGroups = (): Record<string, Stripper> => ({
  ...Object.fromEntries(
    SHARED_CODE_ONLY_GUARDS.map(rel => [rel, "codeOnly" as Stripper]),
  ),
  ...Object.fromEntries(
    SHARED_CODE_ONLY_LITERAL_GUARDS.map(rel => [rel, "codeOnlyLiterals" as Stripper]),
  ),
});

describe("codeOnly ownership", () => {
  it("keeps each guard on the stripper its scan semantics needs", () => {
    const expected = expectedGroups();
    const sources = Object.fromEntries(
      Object.keys(expected).map(rel => [rel, readFileSync(resolve(ROOT, rel), "utf8")]),
    );
    expect(ownerViolations(sources, expected)).toEqual([]);
  });

  it("turns RED on a re-added copy, a dropped import and a wrong primitive", () => {
    const expected = expectedGroups();
    const literal = SHARED_CODE_ONLY_LITERAL_GUARDS[0];
    const sources = Object.fromEntries(
      Object.keys(expected).map(rel => [rel, readFileSync(resolve(ROOT, rel), "utf8")]),
    );
    expect(
      ownerViolations(
        {
          ...sources,
          [literal]: sources[literal] + "\nconst codeOnly = (s: string) => s;",
        },
        expected,
      ),
    ).toEqual([literal + ": local codeOnly copy"]);
    const noImport = sources[literal].replace(
      'import { codeOnlyLiterals } from "./shared/vocabulary-scan.js";',
      "",
    );
    expect(ownerViolations({ ...sources, [literal]: noImport }, expected)).toEqual([
      literal + ": no shared codeOnlyLiterals import",
    ]);
    // Judged against the comment-only primitive, the literals guard is a
    // violation: the grouping is what keeps the two needs from collapsing.
    expect(ownerViolations(sources, { ...expected, [literal]: "codeOnly" })).toEqual([
      literal + ": no shared codeOnly import",
    ]);
  });
});
