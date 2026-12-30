// test/js/guard/visibility-aggregate-single-call - one filler for the role table.
//
// resolve/view.ts's refreshAggregates is the only writer of OrderView.aggregates, and
// the control supplies its visibility predicate at exactly one call site. A second
// caller would be a second predicate that can disagree with the panel's, so this
// guard pins the calls by file and reports a new caller, a lost definition or a
// stale allowlist row.
import { walkProductionTs } from "./kit/sourceScan.js";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const REPO = join(process.cwd());

type Hit = { file: string; line: number };

/** The one file allowed to call the filler, and the only caller. */
const CALLER = "foliplus/js/control/LayerControl/ui/index.ts";
/** The one file that defines it. */
const OWNER = "foliplus/js/core/layer/resolve/view.ts";

/** Call sites allowed by file. Exact list: a new file is a failure. */
const ALLOWED: ReadonlyArray<{ file: string; reason: string }> = [
  { file: CALLER, reason: "the one predicate call site: intentVisibleOf" },
];

type Scan = { calls: Hit[]; definitions: Hit[] };

/** Calls (name followed by an argument list) and the const definition. */
const scan = (root: string): Scan => {
  const calls: Hit[] = [];
  const definitions: Hit[] = [];
  for (const file of walkProductionTs(join(root, "foliplus/js"))) {
    const rel = file.slice(root.length + 1).replace(/\\/g, "/");
    readFileSync(file, "utf8")
      .split("\n")
      .forEach((text, i) => {
        if (/\brefreshAggregates\s*\(/.test(text)) {
          calls.push({ file: rel, line: i + 1 });
        }
        if (/const refreshAggregates = \(/.test(text)) {
          definitions.push({ file: rel, line: i + 1 });
        }
      });
  }
  return { calls, definitions };
};

/** New callers, a wrong caller count, a lost definition or a stale row. */
const problems = (found: Scan, allowed = ALLOWED): string[] => {
  const problems: string[] = [];
  const seen = new Map(allowed.map(row => [row.file, 0]));
  for (const call of found.calls) {
    if (!seen.has(call.file)) {
      problems.push(
        `${call.file}:${call.line} calls refreshAggregates outside the allowlist`,
      );
    } else {
      seen.set(call.file, (seen.get(call.file) ?? 0) + 1);
    }
  }
  for (const row of allowed) {
    if ((seen.get(row.file) ?? 0) === 0) {
      problems.push(`${row.file}: stale allowlist row - no refreshAggregates call`);
    }
  }
  const callers = found.calls.filter(call => call.file === CALLER).length;
  if (callers !== 1) {
    problems.push(`${CALLER}: predicate call sites = ${callers}, expected 1`);
  }
  const defs = found.definitions.filter(def => def.file === OWNER).length;
  if (defs !== 1) {
    problems.push(`${OWNER}: refreshAggregates definitions = ${defs}, expected 1`);
  }
  return problems;
};

describe("visibility aggregate single call", () => {
  it("has one filler and one predicate call site", () => {
    const found = scan(REPO);
    // Prove the scan read real sources before trusting an empty problem list.
    expect(found.calls.length).toBeGreaterThan(0);
    expect(found.definitions.length).toBeGreaterThan(0);
    expect(problems(found)).toEqual([]);
  });

  it("turns RED on a second call site (injected)", () => {
    const found = scan(REPO);
    found.calls.push({ file: "foliplus/js/control/LayerControl/ui/extra.ts", line: 1 });
    expect(problems(found)).toContainEqual(
      expect.stringContaining("calls refreshAggregates outside the allowlist"),
    );
  });

  it("turns RED on a stale allowlist row (injected)", () => {
    const found = scan(REPO);
    found.calls = found.calls.filter(call => call.file !== CALLER);
    expect(problems(found)).toContainEqual(
      expect.stringContaining("stale allowlist row"),
    );
  });
});
