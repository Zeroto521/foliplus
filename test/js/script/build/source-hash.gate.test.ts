// test/js/script/build/source-hash.gate — gate scripts must not churn the build source hash.
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { dirname, join, resolve } from "path";
import { afterEach, describe, expect, it } from "vitest";
import { repoRoot } from "#script/build/build-path.mjs";
import {
  BUILD_INPUTS,
  GATE_SCRIPTS,
  computeSourceHash,
  sourceFiles,
} from "#script/build/source-hash.mjs";

const roots: string[] = [];

const tree = (files: Record<string, string>): string => {
  const root = mkdtempSync(join(tmpdir(), "source-hash-gate-"));
  roots.push(root);
  for (const [rel, content] of Object.entries(files)) {
    const abs = resolve(root, rel);
    mkdirp(dirname(abs));
    writeFileSync(abs, content);
  }
  return root;
};

const mkdirp = (dir: string): void => {
  const segments = dir.split(/[\\/]/);
  let current = segments[0] || "/";
  for (const segment of segments.slice(1)) {
    current = join(current, segment);
    try {
      require("fs").mkdirSync(current);
    } catch {
      // already present
    }
  }
};

afterEach(() => {
  while (roots.length > 0) {
    const root = roots.pop();
    if (root) rmSync(root, { recursive: true, force: true });
  }
});

describe("build inputs vs gate scripts", () => {
  it("does not change the hash when a pure report script changes", () => {
    const root = tree({
      "foliplus/js/a.ts": "export const a = 1;\n",
      "script/build/build.mjs": "// build v1\n",
      "script/build/codecov-bundle-report.mjs": "// report v1\n",
    });
    const before = computeSourceHash(root);
    writeFileSync(
      join(root, "script/build/codecov-bundle-report.mjs"),
      "// report v2\n",
    );
    expect(computeSourceHash(root)).toBe(before);
  });

  it("changes the hash when a real transform input changes", () => {
    const root = tree({
      "foliplus/js/a.ts": "export const a = 1;\n",
      "script/build/compress.mjs": "// transform v1\n",
    });
    const before = computeSourceHash(root);
    writeFileSync(join(root, "script/build/compress.mjs"), "// transform v2\n");
    expect(computeSourceHash(root)).not.toBe(before);
  });

  it("lists every build script in exactly one manifest", () => {
    const repo = repoRoot(import.meta.url);
    const scripts = readdirSync(join(repo, "script", "build"))
      .filter(name => name.endsWith(".mjs"))
      .sort();
    const inputs = BUILD_INPUTS.filter(path => path.startsWith("script/build/")).map(
      path => path.split("/").pop() ?? "",
    );
    const gates = GATE_SCRIPTS.map(path => path.split("/").pop() ?? "");
    const all = [...inputs, ...gates].sort();
    expect(all).toEqual(scripts);
    expect(new Set(all).size).toBe(all.length);
  });

  it("excludes gate scripts but keeps build inputs in sourceFiles", () => {
    const root = tree({
      "script/build/compress.mjs": "// transform\n",
      "script/build/bundle-fuse.mjs": "// gate\n",
    });
    const files = sourceFiles(root);
    expect(files).toContain("script/build/compress.mjs");
    expect(files).not.toContain("script/build/bundle-fuse.mjs");
  });
});
