// test/js/script/build/source-hash — the manifest freshness hash is stable, order-independent and excludes build outputs
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import { dirname, join, resolve } from "path";
import { afterEach, describe, expect, it } from "vitest";
import { repoRoot } from "#script/build/build-path.mjs";
import {
  BUILD_INPUTS,
  CONFIG_FILES,
  GATE_SCRIPTS,
  computeSourceHash,
  sourceFiles,
} from "#script/build/source-hash.mjs";

const roots: string[] = [];

/** Write a temp source tree, returning its root. */
const tree = (files: Record<string, string>): string => {
  const root = mkdtempSync(join(tmpdir(), "source-hash-"));
  roots.push(root);
  for (const [rel, content] of Object.entries(files)) {
    const abs = resolve(root, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content);
  }
  return root;
};

afterEach(() => {
  while (roots.length > 0) {
    const root = roots.pop();
    if (root) rmSync(root, { recursive: true, force: true });
  }
});

describe("computeSourceHash", () => {
  it("is deterministic for the same tree", () => {
    const files = {
      "foliplus/js/a.ts": "export const a = 1;\n",
      "foliplus/css/a.css": ".a { color: red; }\n",
    };
    expect(computeSourceHash(tree(files))).toBe(computeSourceHash(tree(files)));
  });

  it("does not depend on the order files were created", () => {
    const forward = tree({
      "foliplus/js/a.ts": "a",
      "foliplus/js/b.ts": "b",
    });
    const backward = tree({
      "foliplus/js/b.ts": "b",
      "foliplus/js/a.ts": "a",
    });
    expect(computeSourceHash(forward)).toBe(computeSourceHash(backward));
  });

  it("changes when a JS source changes", () => {
    const before = tree({ "foliplus/js/a.ts": "export const a = 1;\n" });
    const after = tree({ "foliplus/js/a.ts": "export const a = 2;\n" });
    expect(computeSourceHash(before)).not.toBe(computeSourceHash(after));
  });

  it("changes when a CSS source changes", () => {
    const before = tree({ "foliplus/css/a.css": ".a { color: red; }\n" });
    const after = tree({ "foliplus/css/a.css": ".a { color: blue; }\n" });
    expect(computeSourceHash(before)).not.toBe(computeSourceHash(after));
  });

  it("changes when a source file is renamed without changing content", () => {
    const before = tree({ "foliplus/js/a.ts": "same" });
    const after = tree({ "foliplus/js/b.ts": "same" });
    expect(computeSourceHash(before)).not.toBe(computeSourceHash(after));
  });

  it("ignores dist/, .build/, node_modules/ and sourcemaps", () => {
    const base = {
      "foliplus/js/a.ts": "export const a = 1;\n",
      "foliplus/css/a.css": ".a { color: red; }\n",
    };
    const withOutputs = {
      ...base,
      "foliplus/dist/foliplus-common.min.js": "// built\n",
      "foliplus/dist/manifest.json": "{}\n",
      "foliplus/.build/js/_shared-registry.ts": "// generated\n",
      "foliplus/node_modules/x/index.js": "// dep\n",
      "foliplus/js/a.ts.map": JSON.stringify({ version: 3 }),
    };
    expect(computeSourceHash(tree(withOutputs))).toBe(computeSourceHash(tree(base)));
  });

  it("ignores files outside foliplus/js and foliplus/css", () => {
    const base = { "foliplus/js/a.ts": "a" };
    const extra = {
      ...base,
      "foliplus/control/Thing.py": "class Thing: pass\n",
      "foliplus/locale/en.json": "{}\n",
    };
    expect(computeSourceHash(tree(extra))).toBe(computeSourceHash(tree(base)));
  });

  it("handles a root with only one of the two trees, and an empty tree", () => {
    const jsOnly = tree({ "foliplus/js/a.ts": "a" });
    expect(computeSourceHash(jsOnly)).toMatch(/^[0-9a-f]{64}$/);
    expect(computeSourceHash(tree({}))).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("sourceFiles", () => {
  it("lists POSIX relative paths in sorted order", () => {
    const root = tree({
      "foliplus/js/b.ts": "b",
      "foliplus/js/A/a.ts": "a",
      "foliplus/css/c.css": "c",
    });
    expect(sourceFiles(root)).toEqual([
      "foliplus/css/c.css",
      "foliplus/js/A/a.ts",
      "foliplus/js/b.ts",
    ]);
  });
});

describe("build-chain inputs", () => {
  const base = {
    "foliplus/js/a.ts": "export const a = 1;\n",
    "script/build/build.mjs": "// build v1\n",
    "script/build/esbuild-config.mjs": "// config v1\n",
    "package.json": '{ "browserslist": ["chrome 100"] }\n',
    "tsconfig.json": '{ "compilerOptions": {} }\n',
  };

  it("changes when a build script changes", () => {
    const after = { ...base, "script/build/build.mjs": "// build v2\n" };
    expect(computeSourceHash(tree(base))).not.toBe(computeSourceHash(tree(after)));
  });

  it("changes when esbuild config, package.json or tsconfig changes", () => {
    const variants = [
      { ...base, "script/build/esbuild-config.mjs": "// config v2\n" },
      { ...base, "package.json": '{ "browserslist": ["chrome 101"] }\n' },
      { ...base, "tsconfig.json": '{ "compilerOptions": { "target": "ES2024" } }\n' },
    ];
    const original = computeSourceHash(tree(base));
    for (const files of variants) {
      expect(computeSourceHash(tree(files))).not.toBe(original);
    }
  });

  it("ignores files outside the source trees and the build chain", () => {
    const withNoise = {
      ...base,
      "README.md": "# docs\n",
      "test/js/script/build/source-hash.test.ts": "// test\n",
      "foliplus/control/Thing.py": "class Thing: pass\n",
    };
    expect(computeSourceHash(tree(withNoise))).toBe(computeSourceHash(tree(base)));
  });

  it("lists build-chain inputs as sorted POSIX paths", () => {
    const root = tree(base);
    expect(sourceFiles(root)).toEqual([
      "foliplus/js/a.ts",
      "package.json",
      "script/build/build.mjs",
      "script/build/esbuild-config.mjs",
      "tsconfig.json",
    ]);
    expect(sourceFiles(root).every(p => !p.includes("\\"))).toBe(true);
  });
});

describe("root config inputs stay in step with the build scripts", () => {
  const REPO = repoRoot(import.meta.url);
  const BUILD = join(REPO, "script", "build");

  it("lists every root config referenced by a build script", () => {
    const rootFiles = new Set(
      readdirSync(REPO).filter(name => statSync(join(REPO, name)).isFile()),
    );
    const referenced = new Set<string>();
    for (const name of readdirSync(BUILD).filter(n => n.endsWith(".mjs"))) {
      const src = readFileSync(join(BUILD, name), "utf8");
      for (const m of src.matchAll(/["']([A-Za-z0-9._-]+\.(?:json|ts))["']/g)) {
        if (rootFiles.has(m[1])) referenced.add(m[1]);
      }
    }
    expect(referenced.size).toBeGreaterThan(0);
    for (const name of referenced) {
      expect(
        CONFIG_FILES,
        `${name} is read by a build script but not hashed`,
      ).toContain(name);
    }
  });

  it(
    "changes the repository hash when a real build script changes",
    { timeout: 30_000 },
    () => {
      const root = mkdtempSync(join(tmpdir(), "source-hash-repo-"));
      roots.push(root);
      for (const [from, to] of [
        [join(REPO, "foliplus", "js"), join(root, "foliplus", "js")],
        [join(REPO, "foliplus", "css"), join(root, "foliplus", "css")],
        [BUILD, join(root, "script", "build")],
      ] as const) {
        cpSync(from, to, { recursive: true });
      }
      for (const name of CONFIG_FILES) {
        cpSync(join(REPO, name), join(root, name));
      }
      const before = computeSourceHash(root);
      const scriptPath = join(root, "script", "build", "build.mjs");
      writeFileSync(
        scriptPath,
        `${readFileSync(scriptPath, "utf8")}\n// batch A1 hash probe\n`,
      );
      expect(computeSourceHash(root)).not.toBe(before);
    },
  );
});

describe("build inputs vs gate scripts", () => {
  it(
    "does not change the hash when a pure report script changes",
    { timeout: 30_000 },
    () => {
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
    },
  );

  it(
    "changes the hash when a real transform input changes",
    { timeout: 30_000 },
    () => {
      const root = tree({
        "foliplus/js/a.ts": "export const a = 1;\n",
        "script/build/compress.mjs": "// transform v1\n",
      });
      const before = computeSourceHash(root);
      writeFileSync(join(root, "script/build/compress.mjs"), "// transform v2\n");
      expect(computeSourceHash(root)).not.toBe(before);
    },
  );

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

  it("skips a sourcemap even when it appears in the explicit input list", () => {
    const map = "script/build/compress.mjs.map";
    const root = tree({ [map]: JSON.stringify({ version: 3 }) });
    BUILD_INPUTS.push(map);
    try {
      expect(sourceFiles(root)).not.toContain(map);
      expect(computeSourceHash(root)).toBe(computeSourceHash(tree({})));
    } finally {
      BUILD_INPUTS.splice(BUILD_INPUTS.indexOf(map), 1);
    }
  });
});
