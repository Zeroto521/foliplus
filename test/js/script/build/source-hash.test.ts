// test/js/script/build/source-hash — the manifest freshness hash is stable, order-independent, excludes build outputs, and covers every build input
import {
  cpSync,
  existsSync,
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
  BUILD_ENTRY,
  CONFIG_FILES,
  GATE_SCRIPT_FILES,
  SOURCE_DIRS,
  buildInputScripts,
  buildInputs,
  computeSourceHash,
  localSpecifiers,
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

  it("skips a sourcemap even when the closure names one", () => {
    // The file-prefix half of the input list is derived, so a `.map` can only
    // reach it through an import; the exclusion must hold for that path too.
    const root = tree({
      "script/build/build.mjs": 'import "./compress.mjs.map";\n',
      "script/build/compress.mjs.map": JSON.stringify({ version: 3 }),
    });
    expect(buildInputScripts(root)).toContain("script/build/compress.mjs.map");
    expect(sourceFiles(root)).not.toContain("script/build/compress.mjs.map");
  });
});

describe("build-chain inputs", () => {
  const base = {
    "foliplus/js/a.ts": "export const a = 1;\n",
    "script/build/build.mjs": 'import "./esbuild-config.mjs";\n',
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

describe("buildInputScripts", () => {
  it("includes the entry itself", () => {
    expect(buildInputScripts(tree({}))).toEqual([BUILD_ENTRY]);
  });

  it("follows a cross-directory import out of script/build", () => {
    // The drift this replaced: `script/arg-parser.mjs` is imported by the entry but
    // sat outside the hand list, so editing it never changed sourceHash.
    const root = tree({
      "script/build/build.mjs": 'import { usageText } from "../arg-parser.mjs";\n',
      "script/arg-parser.mjs": "export const help = 1;\n",
    });
    expect(buildInputScripts(root)).toContain("script/arg-parser.mjs");
  });

  it("follows every static form: named, default, star, side-effect, re-export", () => {
    const root = tree({
      "script/build/build.mjs": [
        'import a from "./a.mjs";',
        'import * as b from "./b.mjs";',
        'import {\n  c,\n  d as e,\n} from "./c.mjs";',
        'import "./d.mjs";',
        'export * from "./e.mjs";',
        'export { f } from "./f.mjs";',
        "",
      ].join("\n"),
      "script/build/a.mjs": "",
      "script/build/b.mjs": "",
      "script/build/c.mjs": "",
      "script/build/d.mjs": "",
      "script/build/e.mjs": "",
      "script/build/f.mjs": "",
    });
    expect(buildInputScripts(root)).toEqual(
      [
        "script/build/a.mjs",
        "script/build/b.mjs",
        "script/build/build.mjs",
        "script/build/c.mjs",
        "script/build/d.mjs",
        "script/build/e.mjs",
        "script/build/f.mjs",
      ].sort(),
    );
  });

  it("follows a dynamic import and a spawned build script", () => {
    const root = tree({
      "script/build/build.mjs": [
        'const { x } = await import("./sonda-adapter.mjs");',
        'spawnSync(process.execPath, [resolve(import.meta.dirname, "scan.mjs"), "--silent"]);',
        "",
      ].join("\n"),
      "script/build/sonda-adapter.mjs": "",
      "script/build/scan.mjs": "",
    });
    expect(buildInputScripts(root)).toEqual(
      [
        "script/build/build.mjs",
        "script/build/scan.mjs",
        "script/build/sonda-adapter.mjs",
      ].sort(),
    );
  });

  it("follows imports transitively", () => {
    const root = tree({
      "script/build/build.mjs": 'import "./middle.mjs";\n',
      "script/build/middle.mjs": 'import { leaf } from "../lib/leaf.mjs";\n',
      "script/lib/leaf.mjs": "export const leaf = 1;\n",
    });
    expect(buildInputScripts(root)).toContain("script/lib/leaf.mjs");
  });

  it("ignores bare specifiers, comment examples and missing files", () => {
    const root = tree({
      "script/build/build.mjs": [
        'import { build } from "esbuild";',
        'import { readFileSync } from "node:fs";',
        'const { Config } = await import("sonda");',
        '// export { A } from "./commented.mjs";',
        'import { gone } from "./missing.mjs";',
        "",
      ].join("\n"),
      "script/build/commented.mjs": "export const A = 1;\n",
    });
    expect(buildInputScripts(root)).toEqual([BUILD_ENTRY]);
  });

  it("ignores a specifier that escapes the root, even when the target exists", () => {
    // The target must be real on disk. With a missing file this case cannot
    // tell the escape guard from the missing-file guard — it used to stay green
    // after `startsWith("..")` was removed, because `existsSync` dropped the
    // specifier first. Now only the escape guard can drop it.
    const parent = mkdtempSync(join(tmpdir(), "source-hash-escape-"));
    roots.push(parent);
    const root = join(parent, "repo");
    mkdirSync(join(root, "script", "build"), { recursive: true });
    writeFileSync(join(parent, "outside.mjs"), "export const x = 1;\n");
    // Assembled rather than written out: a literal run of parent segments is
    // banned in test sources (deep-relative-path guard).
    const escape = ["..", "..", "..", "outside.mjs"].join("/");
    writeFileSync(
      join(root, "script", "build", "build.mjs"),
      `import { x } from "${escape}";\n`,
    );
    expect(existsSync(join(parent, "outside.mjs"))).toBe(true);
    expect(buildInputScripts(root)).toEqual([BUILD_ENTRY]);
  });

  it("survives an import cycle", () => {
    const root = tree({
      "script/build/build.mjs": 'import "./a.mjs";\n',
      "script/build/a.mjs": 'import "./build.mjs";\n',
    });
    expect(buildInputScripts(root)).toEqual(
      ["script/build/a.mjs", "script/build/build.mjs"].sort(),
    );
  });
});

describe("localSpecifiers", () => {
  it("returns local specifiers in file order, skipping bare ones", () => {
    const specs = localSpecifiers(
      [
        'import { a } from "./a.mjs";',
        'import b from "esbuild";',
        'export * from "../shared.mjs";',
        'const m = await import("./dyn.mjs");',
        "",
      ].join("\n"),
    );
    expect(specs).toEqual(["./a.mjs", "../shared.mjs", "./dyn.mjs"]);
  });

  it("is stateless across calls (no lastIndex leak)", () => {
    const source = 'import { a } from "./a.mjs";\n';
    expect(localSpecifiers(source)).toEqual(localSpecifiers(source));
  });
});

describe("root config inputs stay in step with the build scripts", () => {
  const REPO = repoRoot(import.meta.url);
  const BUILD = join(REPO, "script", "build");

  /** A temp copy of the repository's hash inputs (sources, build scripts, the
   *  cross-directory `script/arg-parser.mjs`, root configs) — everything
   *  computeSourceHash reads, and nothing else. */
  const repoCopy = (prefix: string): string => {
    const root = mkdtempSync(join(tmpdir(), prefix));
    roots.push(root);
    for (const rel of [
      join("foliplus", "js"),
      join("foliplus", "css"),
      join("script", "build"),
      join("script", "arg-parser.mjs"),
      ...CONFIG_FILES,
    ]) {
      cpSync(join(REPO, rel), join(root, rel), { recursive: true });
    }
    return root;
  };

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
      const root = repoCopy("source-hash-repo-");
      const before = computeSourceHash(root);
      const scriptPath = join(root, "script", "build", "build.mjs");
      writeFileSync(
        scriptPath,
        `${readFileSync(scriptPath, "utf8")}\n// batch A1 hash probe\n`,
      );
      expect(computeSourceHash(root)).not.toBe(before);
    },
  );

  it(
    "changes the repository hash when the shared argv parser changes",
    { timeout: 30_000 },
    () => {
      // The regression guard: `script/arg-parser.mjs` is imported by the build entry
      // but lived outside the old hand list, so a parser edit left sourceHash
      // unchanged and `--verify` accepted a dist built by the old parser.
      const root = repoCopy("source-hash-args-");
      const before = computeSourceHash(root);
      const argsPath = join(root, "script", "arg-parser.mjs");
      writeFileSync(
        argsPath,
        `${readFileSync(argsPath, "utf8")}\n// argv parser probe\n`,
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
        "script/build/build.mjs": 'import "./compress.mjs";\n',
        "script/build/compress.mjs": "// transform v1\n",
      });
      const before = computeSourceHash(root);
      writeFileSync(join(root, "script/build/compress.mjs"), "// transform v2\n");
      expect(computeSourceHash(root)).not.toBe(before);
    },
  );

  it("derives every build input from the entry graph on the real repository", () => {
    const REPO = repoRoot(import.meta.url);
    const derived = buildInputs(REPO);
    expect(derived).toEqual(expect.arrayContaining([...SOURCE_DIRS, BUILD_ENTRY]));
    // The drift this replaced, pinned by name: the shared argv parser is
    // imported by the entry, so it must be an input without a hand entry.
    expect(derived).toContain("script/arg-parser.mjs");
    expect(derived).toContain("script/build/scan-registry.mjs");
    for (const path of derived) {
      expect(existsSync(resolve(REPO, path)), `${path} is not on disk`).toBe(true);
    }
  });

  it("classifies every script/build module as derived or gate, disjointly", () => {
    const REPO = repoRoot(import.meta.url);
    const scripts = readdirSync(join(REPO, "script", "build"))
      .filter(name => name.endsWith(".mjs"))
      .map(name => `script/build/${name}`)
      .sort();
    const derived = buildInputScripts(REPO).filter(path =>
      path.startsWith("script/build/"),
    );
    const gates = [...GATE_SCRIPT_FILES].sort();

    // Coverage both ways: a new script that is neither reachable nor listed
    // fails here instead of silently escaping the hash.
    expect([...derived, ...gates].sort()).toEqual(scripts);
    // No script is in both lists: a gate script that becomes reachable would
    // mean a rebuild
    // no longer reproduces the dist, so the split has to be re-decided.
    expect(derived.filter(path => gates.includes(path))).toEqual([]);
  });

  it("rejects a gate entry that no longer exists (stale allowlist)", () => {
    const REPO = repoRoot(import.meta.url);
    for (const path of GATE_SCRIPT_FILES) {
      expect(existsSync(resolve(REPO, path)), `${path} is listed but absent`).toBe(
        true,
      );
    }
  });

  it("excludes gate scripts but keeps derived inputs in sourceFiles", () => {
    const root = tree({
      "script/build/build.mjs": 'import "./compress.mjs";\n',
      "script/build/compress.mjs": "// transform\n",
      "script/build/bundle-fuse.mjs": "// gate\n",
    });
    const files = sourceFiles(root);
    expect(files).toContain("script/build/compress.mjs");
    expect(files).not.toContain("script/build/bundle-fuse.mjs");
  });
});
