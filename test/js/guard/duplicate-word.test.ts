// test/js/guard/duplicate-word — a word is not written twice in a row in prose.
//
// A word written twice in a row survives review because the eye skips
// it. The scan is prose-only: a hit counts when it is in the raw text but not in
// the comment-stripped text (class names, CSS values and test data are code, not
// prose), plus every line of doc/**/*.md. Legitimate collisions are allowlisted
// one by one with a reason; a stale entry is RED.
import { maskComments, walkFiles } from "./kit/sourceScan.js";
import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const JS_ROOT = join(ROOT, "foliplus", "js");
const TEST_ROOT = join(ROOT, "test", "js");
const DOC_ROOT = join(ROOT, "doc");
const SKIP = new Set(["node_modules", "dist", "coverage", ".agents"]);

/** Legitimate collisions: two different words that happen to repeat, a class
 *  name, a CSS value or a test datum. Key: `<path>|<matched text>`; the reason
 *  says why the repeat is not a prose defect. */
const ALLOWED: Record<string, string> = {
  "foliplus/js/control/MeasureControl/collision.ts|for for":
    "two different words: accounted for, then for free",
  "foliplus/js/core/layer/runtime/traverse.ts|in in": "a stand-in followed by in tests",
  "test/js/guard/filter-op-vocabulary.test.ts|in in": "the FILTER_OP member list",
  "test/js/core/leaflet/deliconMount.test.ts|no no": "no followed by no-op",
};
const PATTERN = /\b([A-Za-z]+)\s+\1\b/g;

/** Prose hits in one source map; `.md` files are prose end to end. */
const duplicateProblems = (
  sources: Record<string, string>,
  allowed: Record<string, string> = ALLOWED,
): string[] => {
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const [path, raw] of Object.entries(sources)) {
    const isDoc = path.endsWith(".md");
    const code = isDoc ? null : maskComments(raw).split("\n");
    raw.split("\n").forEach((line, index) => {
      for (const match of line.matchAll(PATTERN)) {
        if (match[1].length < 2) {
          continue;
        }
        if (code !== null && (code[index] ?? "").includes(match[0])) continue;
        const key = `${path}|${match[0]}`;
        seen.add(key);
        if (!(key in allowed)) {
          problems.push(`${path}:${index + 1}: repeated word \"${match[0]}\"`);
        }
      }
    });
  }
  for (const key of Object.keys(allowed)) {
    if (!seen.has(key)) {
      problems.push(`${key}: stale allowlist entry (${allowed[key]})`);
    }
  }
  return problems;
};

const sourcesOf = (): Record<string, string> => {
  const out: Record<string, string> = {};
  const add = (root: string, extensions: string[]): void => {
    for (const file of walkFiles(root, { skip: SKIP, extensions })) {
      out[relative(ROOT, file).replace(/\\/g, "/")] = readFileSync(file, "utf8");
    }
  };
  add(JS_ROOT, [".ts"]);
  add(TEST_ROOT, [".ts"]);
  add(DOC_ROOT, [".md"]);
  return out;
};

describe("duplicate words in prose", () => {
  // The real-tree scan reads every JS/test/doc source (~17.5s on a developer
  // machine); the default 10s budget flakes under CI load, so this one case
  // carries an explicit timeout. Scan logic and the allowlist are unchanged.
  it("scans a real tree and finds no unexplained duplicate", () => {
    const sources = sourcesOf();
    expect(Object.keys(sources).length).toBeGreaterThan(100);
    expect(duplicateProblems(sources)).toEqual([]);
  }, 120_000);

  it("RED: a duplicated word in a comment is reported", () => {
    expect(duplicateProblems({ "probe.ts": "// the row row is wrong\n" }, {})).toEqual([
      'probe.ts:1: repeated word "row row"',
    ]);
  });

  it("RED: a stale allowlist entry is reported", () => {
    expect(
      duplicateProblems({ "probe.ts": "// clean\n" }, { "probe.ts|old old": "gone" }),
    ).toEqual(["probe.ts|old old: stale allowlist entry (gone)"]);
  });
});
