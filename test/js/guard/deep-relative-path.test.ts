import { walkFiles } from "./shared/source-scan.js";
import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

// Drift guard: no test file may reach the repo root (or any path outside its
// own subtree) with a parent-dir chain of three or more `../` segments.
// Deep chains were the failure mode — each `resolve(__dirname, up4)`
// encoded the file's own nesting depth (up4 = four parent levels), so moving one file (or the test tree)
// silently broke the anchor. The shared helper test/js/path.ts (imported via
// the #test alias) is now the single source for repo-relative paths; a test
// that needs the repo root imports { ROOT } or { repoPath } and lets the helper
// own the depth.
//
// This guard scans the tracked test tree and fails on any match, so a future
// author reintroducing a long parent-dir chain is caught at authoring time
// (CI), not in review.
const REPO_ROOT = resolve(".");
// 3+ parent segments (three parents, two slashes); the old
// /(?:..\/){3,}/ only caught 4+ levels and missed the common 3-level
// chain the lead's grep targets. A chain of two parent segments is
// legitimate for test-internal fixture imports, so it stays allowed.
const CHAIN_RE = /(?:\.\.\/){2,}\.\.(?=\/|["']|$)/;
const SOURCE_EXT = new Set([".ts", ".tsx", ".js", ".mjs", ".cjs"]);

/** Hits for one file's text: a 3+ parent-dir chain, if any. */
const deepChainHits = (rel: string, text: string): string[] => {
  const m = text.match(CHAIN_RE);
  return m ? [`${rel}: 3+ parent-dir chain "${m[0]}"`] : [];
};

describe("no deep parent-dir chains in the test suite", () => {
  it("finds no 3+ ../ segment in any test/js source file", () => {
    const files = [
      ...walkFiles(resolve(REPO_ROOT, "test/js"), {
        skip: new Set(["node_modules"]),
        extensions: [...SOURCE_EXT],
      }),
    ];
    const hits: string[] = [];
    for (const file of files) {
      const rel = relative(REPO_ROOT, file).replace(/\\/g, "/");
      hits.push(...deepChainHits(rel, readFileSync(file, "utf-8")));
    }
    expect(hits).toEqual([]);
  });

  it("flags an injected 3+ chain and allows a 2-segment import (RED)", () => {
    // Built from segments so this file does not itself contain a 3+ chain.
    const up3 = "../".repeat(3);
    expect(deepChainHits("a.ts", `import x from "${up3}x.js";`)).toHaveLength(1);
    expect(deepChainHits("a.ts", 'import x from "../../x.js";')).toEqual([]);
  });
});
