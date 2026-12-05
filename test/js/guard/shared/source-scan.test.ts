// test/js/guard/shared/source-scan — the one production tree walk every repo-wide guard reuses.
import { walkProductionTs } from "./source-scan.js";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();

/** Guards that scan the whole production TS tree; each must share the walker
 *  instead of re-implementing its own readdir recursion. This is a regression
 *  pin for the three existing users, not a claim that every repo-wide guard
 *  walks the same tree — narrower guards may legitimately walk their own scope. */
const SHARED_WALK_GUARDS = [
  "test/js/guard/assignment-schema.test.ts",
  "test/js/guard/storage-key-scope.test.ts",
  "test/js/guard/storage-key-vocabulary.test.ts",
] as const;

describe("shared production tree walk", () => {
  it("covers production .ts sources and skips generated runtime/type barrels", () => {
    const files = walkProductionTs(resolve(ROOT, "foliplus", "js")).map(f =>
      f.replace(/\\/g, "/"),
    );
    expect(files.length).toBeGreaterThan(300);
    for (const file of files) {
      expect(file.endsWith(".ts")).toBe(true);
      expect(file).not.toMatch(/\/(?:runtime|type)\//);
    }
  });

  it("keeps the three production-tree guards on the shared walker", () => {
    for (const rel of SHARED_WALK_GUARDS) {
      const src = readFileSync(resolve(ROOT, rel), "utf8");
      expect(src, `${rel} must import walkProductionTs`).toContain("walkProductionTs");
      expect(src, `${rel} must not keep a local walkTs copy`).not.toMatch(
        /(?:const|function)\s+walkTs\b/,
      );
    }
  });
});
