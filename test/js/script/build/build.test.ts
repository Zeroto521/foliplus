import { execFileSync, spawnSync } from "child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import { dirname, join, resolve } from "path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SCHEMA_FINGERPRINT } from "#foliplus/config-schema.js";
import { verifyDist } from "#script/build/dist-verify.mjs";
import { esbuildCfgFor } from "#script/build/esbuild-config.mjs";
import { registryProblems } from "#script/build/registry-assert.mjs";
import { computeSourceHash } from "#script/build/source-hash.mjs";
import { resolveVersion } from "#script/build/version.mjs";

// Vitest runs with the repo root as cwd, same convention bundle-size-check
// relies on — so dist/ resolves without a parent-directory walk.
const ROOT = resolve(process.cwd());
const distDir = resolve(ROOT, "foliplus/dist");

// Artifact names come from dist/manifest.json, which `script/build/build.mjs`
// writes on every real build — the same list
// `test/python/script/build/test_asset.py` asserts wheel membership against.
// A new component therefore shows up in both stacks without either test
// hardcoding its name.
//
// The manifest read is existence-checked: `test-js` without a prior
// `build-js-dev` has no dist/, so the artifact describe skips cleanly instead
// of crashing the whole file at import time.
const manifestPath = resolve(distDir, "manifest.json");
const distReady = existsSync(manifestPath);
interface BuildManifest {
  artifacts: string[];
  sourceHash?: string;
  buildVersion?: string;
}
const manifest: BuildManifest | null = distReady
  ? (JSON.parse(readFileSync(manifestPath, "utf-8")) as BuildManifest)
  : null;
const names: string[] = manifest?.artifacts ?? [];
const artifactsFor = (ext: string): string[] =>
  names.map(name => `foliplus-${name}.min.${ext}`);

const JS_ARTIFACTS = artifactsFor("js");
const CSS_ARTIFACTS = artifactsFor("css");

describe("component compatibility wiring", () => {
  it("runtime publishes each build fact from one canonical binding", () => {
    const source = readFileSync(resolve(ROOT, "foliplus/js/runtime/index.ts"), "utf-8");
    expect(source.match(/__FOLIPLUS_VERSION__/g)).toHaveLength(1);
    expect(source.match(/__FOLIPLUS_SCHEMA__/g)).toHaveLength(1);
    expect(source).toContain("const buildVersion = __FOLIPLUS_VERSION__;");
    expect(source).toContain("const schemaFingerprint = __FOLIPLUS_SCHEMA__;");
    expect(source).toContain("foliplus.version = buildVersion;");
    expect(source).toContain("foliplus.runtimeFingerprint = schemaFingerprint;");
    expect(source).not.toContain("buildIdentity");
  });

  it("defineControl owns the compatibility check before env setup", () => {
    const source = readFileSync(
      resolve(ROOT, "foliplus/js/core/lifecycle/defineControl.ts"),
      "utf-8",
    );
    const callAt = source.indexOf("assertCompatible(");
    const envAt = source.indexOf("createControlEnv(");
    const setupAt = source.indexOf("setup?.(env)");
    expect(source).toContain("expectedIdentity?: ExpectedIdentity");
    expect(callAt).toBeGreaterThanOrEqual(0);
    expect(envAt).toBeGreaterThan(callAt);
    expect(setupAt).toBeGreaterThan(callAt);
  });

  it("every component entry supplies identity data without check logic", () => {
    const controlRoot = resolve(ROOT, "foliplus/js/control");
    const components = readdirSync(controlRoot, { withFileTypes: true })
      .filter(entry => entry.isDirectory())
      .map(entry => entry.name)
      .sort();
    for (const component of components) {
      const source = readFileSync(resolve(controlRoot, component, "index.ts"), "utf-8");
      expect(source.match(/__FOLIPLUS_VERSION__/g), component).toHaveLength(1);
      expect(source.match(/__FOLIPLUS_SCHEMA__/g), component).toHaveLength(1);
      expect(source, component).toContain(
        "expectedIdentity: { version: __FOLIPLUS_VERSION__, schema: __FOLIPLUS_SCHEMA__ }",
      );
      expect(source, component).not.toContain("assertCompatible");
      expect(source, component).not.toContain("typeof window.foliplus.version");
      expect(source, component).not.toContain(
        "typeof window.foliplus.runtimeFingerprint",
      );
    }
  });
});

describe.skipIf(!distReady)("build artifacts", () => {
  it("all JS artifacts exist", () => {
    for (const artifact of JS_ARTIFACTS) {
      expect(existsSync(resolve(distDir, artifact)), artifact).toBe(true);
    }
  });

  it("all CSS artifacts exist", () => {
    for (const artifact of CSS_ARTIFACTS) {
      expect(existsSync(resolve(distDir, artifact)), artifact).toBe(true);
    }
  });

  it("common JS contains BaseControl class", () => {
    const content = readFileSync(resolve(distDir, "foliplus-common.min.js"), "utf-8");
    expect(content).toContain("BaseControl");
  });

  it("common JS publishes no index key on the runtime namespaces", () => {
    const content = readFileSync(resolve(distDir, "foliplus-common.min.js"), "utf-8");
    // The index module is the Python __init__ of each package: its names must
    // land on the package itself (foliplus.ui.Slider), never on a .index key
    // (foliplus.ui.index.Slider). A .index publication is a namespace bug.
    expect(content).not.toMatch(/foliplus\.(?:core|ui|platform)\.index/);
  });

  it("common JS publishes foliplus.BaseControl as the class itself", () => {
    const content = readFileSync(resolve(distDir, "foliplus-common.min.js"), "utf-8");
    // foliplus.BaseControl IS the class (not a { BaseControl } wrapper), so a
    // component can write `class X extends foliplus.BaseControl`. The wrapper
    // form would make that a TypeError at runtime.
    expect(content).toMatch(/foliplus\.BaseControl\s*(?:\?\?=|=)\s*[A-Za-z_$][\w$]*/);
    expect(content).not.toMatch(
      /foliplus\.BaseControl\s*(?:\?\?=|=)\s*\{\s*BaseControl\s*\}/,
    );
  });

  it("common JS no longer publishes the manual core.component/core.mode entries", () => {
    const content = readFileSync(resolve(distDir, "foliplus-common.min.js"), "utf-8");
    // These two were manually registered in runtime/index.ts; after the
    // namespace collapse they are gone (the lifecycle sub carries them). A
    // stray foliplus.core.component would be a duplicate source of truth.
    expect(content).not.toContain("foliplus.core.component");
    expect(content).not.toContain("foliplus.core.mode");
  });

  it("common JS contains L.Control (Leaflet base)", () => {
    const content = readFileSync(resolve(distDir, "foliplus-common.min.js"), "utf-8");
    expect(content).toContain("L.Control");
  });

  it("common JS has version banner", () => {
    const content = readFileSync(resolve(distDir, "foliplus-common.min.js"), "utf-8");
    expect(content).toContain("foliplus@");
    expect(content).toMatch(/\/\*!/);
  });

  it("common JS exposes foliplus.version", () => {
    const content = readFileSync(resolve(distDir, "foliplus-common.min.js"), "utf-8");
    // The bundler renames the module-local `foliplus` binding under `build`
    // (minified), so assert the assignment shape rather than that identifier.
    const banner = /foliplus@([^\s*]+)/.exec(content)?.[1];
    expect(banner, "version banner missing").toBeTruthy();
    const assignments = [...content.matchAll(/\.version\s*=\s*([^,;]+)/g)].map(match =>
      match[1].trim(),
    );
    expect(
      assignments.some(
        assignment =>
          assignment === JSON.stringify(banner) ||
          /^[A-Za-z_$][\w$]*\.version$/.test(assignment) ||
          /^[A-Za-z_$][\w$]*$/.test(assignment),
      ),
      `unexpected version assignments: ${assignments.join(" | ")}`,
    ).toBe(true);
  });

  it("common JS exposes the flat runtime fingerprint", () => {
    const content = readFileSync(resolve(distDir, "foliplus-common.min.js"), "utf-8");
    const assignments = [
      ...content.matchAll(/\.runtimeFingerprint\s*=\s*([^,;]+)/g),
    ].map(match => match[1].trim());
    expect(
      assignments.some(
        assignment =>
          assignment === JSON.stringify(SCHEMA_FINGERPRINT) ||
          assignment === `'${SCHEMA_FINGERPRINT}'` ||
          /^[A-Za-z_$][\w$]*$/.test(assignment),
      ),
      `unexpected runtime fingerprint assignments: ${assignments.join(" | ")}`,
    ).toBe(true);
    expect(content).not.toContain("buildIdentity");
  });

  it("component JS externalizes the shared control factory", () => {
    const content = readFileSync(
      resolve(distDir, "foliplus-ScaleControl.min.js"),
      "utf-8",
    );
    // The control factory lives in core/lifecycle/defineControl; after the
    // clustering the shim reads it from the foliplus.core.lifecycle namespace
    // (the sub scan-registry folds into), so the externalisation marker is the
    // lifecycle namespace, not a flattened core.defineControl.
    expect(content).toContain("foliplus.core.lifecycle");
  });

  it("common JS owns the compatibility implementation", () => {
    const content = readFileSync(resolve(distDir, "foliplus-common.min.js"), "utf-8");
    expect(content).toContain("mixed foliplus builds");
    expect(content).toContain("diagnostic only");
    expect(content).not.toContain("buildIdentity");
  });

  it("every component carries only its expected identity data", () => {
    for (const artifact of JS_ARTIFACTS.filter(a => a !== "foliplus-common.min.js")) {
      const content = readFileSync(resolve(distDir, artifact), "utf-8");
      const banner = /foliplus@([^\s*]+)/.exec(content)?.[1];
      expect(banner, artifact).toBeTruthy();
      expect(content, artifact).toContain("expectedIdentity");
      expect(content, artifact).toContain(SCHEMA_FINGERPRINT);
      expect(content.split(banner ?? "").length - 1, artifact).toBeGreaterThanOrEqual(
        2,
      );
      expect(content, artifact).not.toContain("assertCompatible");
      expect(content, artifact).not.toContain("buildIdentity");
    }
  });

  it("component JS externalizes common modules", () => {
    const content = readFileSync(
      resolve(distDir, "foliplus-ExportControl.min.js"),
      "utf-8",
    );
    expect(content).toContain("foliplus.platform");
  });

  it("common JS publishes a usable storage helper surface on the runtime global", () => {
    // Custom inline controls read window.foliplus.platform.storage: they have
    // no module loader, so the global is their whole API. Execute the real
    // artifact (with the same Leaflet stub the unit tests use) in a fresh
    // jsdom page and exercise the helpers, so a registry that publishes only
    // the names components import fails here instead of in a downstream page.
    const { JSDOM, VirtualConsole } = require("jsdom");
    const content = readFileSync(resolve(distDir, "foliplus-common.min.js"), "utf-8");
    const page = new JSDOM("<!doctype html><html><body></body></html>", {
      url: "http://localhost/",
      runScripts: "outside-only",
      pretendToBeVisual: true,
      virtualConsole: new VirtualConsole(),
    });
    try {
      page.window.L = window.L;
      page.window.eval(content);
      const storage = page.window.foliplus.platform.storage;
      expect(Object.keys(storage).sort()).toEqual([
        "deleteRecord",
        "loadRecord",
        "saveRecord",
        "scopedStorageKey",
      ]);
      // The published functions are the real ones, not empty placeholders.
      expect(storage.saveRecord("record", { a: 1 })).toBe(true);
      expect(storage.loadRecord("record")).toEqual({ a: 1 });
      expect(storage.deleteRecord("record")).toBe(true);
      expect(storage.deleteRecord("record")).toBe(false);
      expect(storage.loadRecord("record")).toBeNull();
      const map = { getContainer: () => ({ id: "map-7" }) };
      expect(storage.scopedStorageKey(map, "layer_doc")).toBe(
        "foliplus_layer_doc_map-7",
      );
      // The documented fallback contract: a broken backend reports, never throws.
      Object.defineProperty(page.window.Storage.prototype, "setItem", {
        configurable: true,
        value: () => {
          throw new Error("quota");
        },
      });
      expect(storage.saveRecord("record", { a: 1 })).toBe(false);
      Object.defineProperty(page.window.Storage.prototype, "getItem", {
        configurable: true,
        value: () => {
          throw new Error("blocked");
        },
      });
      expect(storage.loadRecord("record")).toBeNull();
      expect(storage.deleteRecord("record")).toBe(false);
    } finally {
      page.window.close();
    }
  });

  it("component JS does NOT bundle common modules", () => {
    const content = readFileSync(
      resolve(distDir, "foliplus-ScaleControl.min.js"),
      "utf-8",
    );
    expect(content).not.toContain("class BaseControl");
  });

  it("common JS is non-empty", () => {
    const size = readFileSync(resolve(distDir, "foliplus-common.min.js")).length;
    expect(size).toBeGreaterThan(0);
  });

  it("component JS is non-empty", () => {
    for (const artifact of JS_ARTIFACTS.filter(a => a !== "foliplus-common.min.js")) {
      const size = readFileSync(resolve(distDir, artifact)).length;
      expect(size, artifact).toBeGreaterThan(500);
    }
  });

  it("CSS files are non-empty", () => {
    for (const artifact of CSS_ARTIFACTS) {
      const size = readFileSync(resolve(distDir, artifact)).length;
      expect(size, artifact).toBeGreaterThan(0);
    }
  });

  it("merged common CSS carries no @import statements", () => {
    // mergeCommonCss resolves the css/common/ import graph at build time and
    // strips the statements; a leftover @import would make the bundle fetch
    // modules at runtime (or fail to resolve) instead of shipping flat.
    const css = readFileSync(resolve(distDir, "foliplus-common.min.css"), "utf-8");
    expect(css).not.toMatch(/@import/);
  });

  it("has correct number of JS artifacts", () => {
    const jsFiles = readdirSync(distDir).filter(f => f.endsWith(".min.js"));
    expect(jsFiles.length).toBeGreaterThanOrEqual(JS_ARTIFACTS.length);
  });

  it("has correct number of CSS artifacts", () => {
    const cssFiles = readdirSync(distDir).filter(f => f.endsWith(".min.css"));
    expect(cssFiles.length).toBeGreaterThanOrEqual(CSS_ARTIFACTS.length);
  });

  it("manifest covers both halves of every component", () => {
    for (const name of names) {
      expect(JS_ARTIFACTS).toContain(`foliplus-${name}.min.js`);
      expect(CSS_ARTIFACTS).toContain(`foliplus-${name}.min.css`);
    }
    expect(names).toContain("common");
    expect(names).not.toContain("runtime");
  });
});

// ──────────────────────────────────────────────────────────────────────────────
// Minify invariant: our compressed config strips comments, so a wall of comments
// in the source produces the same bytes as no comments at all. That is the
// invariant the bundle-size gates rely on: they measure the minified output, so
// comment noise must never count.
//
// The config we inspect comes from script/build/esbuild-config.mjs — the same factory
// script/build/build.mjs calls. Asserting `minify === true` here is what ties the
// "size gates measure compressed bytes" claim to the actual build; without it,
// someone could set `minify: false` in the real config and every gate would
// keep passing.
//
// esbuild's CLI is invoked in a child process rather than via the JS API
// because the jsdom test environment swaps globalThis.TextEncoder, which trips
// esbuild's `instanceof Uint8Array` check at module load. One short-lived
// execSync per case.
// ──────────────────────────────────────────────────────────────────────────────

let tmp = "";
const cwd = ROOT;
const cli = (() => {
  const p = process.platform;
  const a = process.arch;
  if (p === "win32" && a === "x64") {
    return resolve(cwd, "node_modules", "@esbuild", "win32-x64", "esbuild.exe");
  }
  if (p === "linux" && a === "x64") {
    return resolve(cwd, "node_modules", "@esbuild", "linux-x64", "bin", "esbuild");
  }
  throw new Error(`no esbuild native binary known for ${p}-${a}`);
})();

// Translate the config's scalar fields to CLI flags. `plugins`, `alias`,
// `define`, `entryPoints`, `outfile`, `treeShaking` and `banner` are skipped:
// plugins are JS functions (they don't serialize to CLI), the rest aren't
// used by the invariant being tested (comment stripping under `minify`).
//
// `--sourcemap` is only emitted when truthy — the CLI takes
// `linked|inline|external|both` and rejects `false`, so a falsy value is
// expressed by omission.
const cliArgs = (config: ReturnType<typeof esbuildCfgFor>) =>
  [
    "--log-level=error",
    `--format=${config.format}`,
    config.minify ? "--minify" : "--minify=false",
    `--keep-names=${config.keepNames}`,
    config.sourcemap ? `--sourcemap=${config.sourcemap}` : "",
    config.allowOverwrite ? "--allow-overwrite" : "",
  ].filter(Boolean);

const buildWithConfig = (src: string, config: ReturnType<typeof esbuildCfgFor>) => {
  writeFileSync(join(tmp, "in.ts"), src);
  return execFileSync(cli, [...cliArgs(config), join(tmp, "in.ts")], { cwd });
};

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), "minify-inv-"));
});

afterAll(() => {
  rmSync(tmp, { recursive: true, force: true });
});

// One synthetic TypeScript source, and the same source with a 51,196-char
// `//` comment prefix. The comment size is deliberately above the largest
// comment budget recorded in build.test.ts history (~17 KB), so any build
// path that counts comments will visibly change between the two.
const SRC = "export function add(a: number, b: number): number { return a + b; }";
const NOISE = `// ${"x".repeat(51196)}\n`;

describe("minify invariant", () => {
  it("the real build config minifies when not in dev mode", () => {
    // The invariant the gates depend on: the compressed config must have
    // minify on. If this flips, every bundle-size gate silently measures
    // unminified bytes and every reported number is a lie.
    expect(esbuildCfgFor({ dev: false, root: cwd }).minify).toBe(true);
    expect(esbuildCfgFor({ dev: true, root: cwd }).minify).toBe(false);
  });

  // Two real esbuild builds each: the default 5s test budget is spent on
  // parallel-suite load alone, not on the assertions. Explicit per-test
  // budget so the invariant stays a format check rather than a load check.
  it("comments are stripped when minify is on", { timeout: 30_000 }, () => {
    const config = esbuildCfgFor({ dev: false, root: cwd });
    const a = buildWithConfig(SRC, config);
    const b = buildWithConfig(NOISE + SRC, config);
    expect(Buffer.compare(a, b)).toBe(0);
  });

  it(
    "reverse proof: @preserve comments survive, so stripping is real",
    { timeout: 30_000 },
    () => {
      // Directly the mirror of the previous test. esbuild keeps `@preserve`
      // and `@license` comments even under --minify (they are "legal
      // comments" — the tool can't legally strip attribution). So if we swap
      // the plain `//` comment for a `@preserve` block, the two outputs must
      // differ: the invariant really is about ordinary comments being
      // stripped, not about trivially-passing assertions.
      const LEGAL = `/* @preserve ${"x".repeat(51196)} */\n`;
      const config = esbuildCfgFor({ dev: false, root: cwd });
      const a = buildWithConfig(SRC, config);
      const b = buildWithConfig(LEGAL + SRC, config);
      // The preserved comment shows up in the output as-is: 51,200+ bytes.
      expect(b.byteLength).toBeGreaterThan(a.byteLength + 50_000);
      expect(Buffer.compare(a, b)).not.toBe(0);
    },
  );

  it(
    "the noise really is comment-only — whitespace padding behaves the same",
    { timeout: 30_000 },
    () => {
      const blank = " ".repeat(51196) + SRC;
      // Under --minify both comments and excess whitespace are stripped, so
      // three inputs (no noise, comment noise, blank noise) all collapse to
      // the same bytes. If the previous test weren't a quirk of `//`, this
      // still holds.
      const config = esbuildCfgFor({ dev: false, root: cwd });
      const a = buildWithConfig(SRC, config);
      const c = buildWithConfig(blank, config);
      expect(Buffer.compare(a, c)).toBe(0);
    },
  );
});

// ── Dist freshness (manifest sourceHash / buildVersion) ─────────────
//
// `--verify` used to prove only that the artifact names existed, so a source
// edit without a rebuild passed and the Python tests rendered the old bundle.
// The manifest now records the source-tree hash and the build version; these
// tests pin the writer, the reader, and the CLI exit code on a stale tree.

const gateRoots: string[] = [];

// A minimal platform/storage.ts: the build validates the declared public
// runtime surface against the source tree before generating the registry, and
// these gate tests are about the registry assertion that runs afterwards.
const GATE_STORAGE = [
  "export const scopedStorageKey = () => {};",
  "export const loadRecord = () => {};",
  "export const saveRecord = () => {};",
  "export const deleteRecord = () => {};",
].join("\n");

/** A throwaway project root with a foliplus/js + foliplus/css source tree. */
const gateTree = (files: Record<string, string>): string => {
  const root = mkdtempSync(join(tmpdir(), "build-gate-"));
  gateRoots.push(root);
  const tree = { "foliplus/js/platform/storage.ts": GATE_STORAGE, ...files };
  for (const [rel, content] of Object.entries(tree)) {
    const abs = resolve(root, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content);
  }
  // The build inlines __FOLIPLUS_SCHEMA__ from the SCHEMA_FINGERPRINT embedded
  // in the generated config-schema.ts (esbuild-config.mjs reads it back); a
  // gate tree that drives the real esbuildCfgFor must carry one too.
  const schemaTs = resolve(root, "foliplus/js/config-schema.ts");
  if (!existsSync(schemaTs)) {
    mkdirSync(dirname(schemaTs), { recursive: true });
    writeFileSync(schemaTs, 'const SCHEMA_FINGERPRINT = "0123456789ab";\n', "utf-8");
  }
  return root;
};

afterAll(() => {
  while (gateRoots.length > 0) {
    const root = gateRoots.pop();
    if (root) rmSync(root, { recursive: true, force: true });
  }
});

/** A dist tree the manifest claims was built from `sourceHash`. */
const fakeDist = (root: string, sourceHash: string | null): void => {
  const dist = resolve(root, "foliplus/dist");
  mkdirSync(dist, { recursive: true });
  for (const ext of ["js", "css"]) {
    writeFileSync(resolve(dist, `foliplus-common.min.${ext}`), "// built\n");
  }
  const data: Record<string, unknown> = {
    artifacts: ["common"],
    buildVersion: resolveVersion(),
  };
  if (sourceHash !== null) data.sourceHash = sourceHash;
  writeFileSync(resolve(dist, "manifest.json"), `${JSON.stringify(data, null, 2)}\n`);
};

const runBuild = (root: string, ...args: string[]) =>
  spawnSync(
    process.execPath,
    [resolve(ROOT, "script/build/build.mjs"), "--root", root, ...args],
    { cwd: ROOT, encoding: "utf-8" },
  );

describe("dist freshness manifest", () => {
  it.skipIf(!distReady)("records the hash of the tree it was built from", () => {
    expect(manifest?.sourceHash).toBe(computeSourceHash(ROOT));
  });

  it.skipIf(!distReady)("records the version this build reports", () => {
    expect(manifest?.buildVersion).toBe(resolveVersion());
  });

  it.skipIf(!distReady)("accepts the current dist tree", () => {
    expect(verifyDist({ root: ROOT, buildVersion: resolveVersion() })).toEqual([]);
  });

  it.skipIf(!distReady)("the generated registry covers every scanned spec", () => {
    const registry = readFileSync(
      resolve(ROOT, "foliplus/.build/js/_shared-registry.ts"),
      "utf-8",
    );
    const used = JSON.parse(
      readFileSync(
        resolve(ROOT, "foliplus/.build/js/registry-used-exports.json"),
        "utf-8",
      ),
    );
    expect(registryProblems(registry, used)).toEqual([]);
  });
});

describe("build gate CLI", () => {
  it(
    "--verify exits non-zero on a stale dist and names the rebuild",
    { timeout: 30_000 },
    () => {
      const root = gateTree({
        "foliplus/js/a.ts": "export const a = 1;\n",
        "foliplus/css/a.css": ".a { color: red; }\n",
      });
      const staleHash = computeSourceHash(root);
      // The source moves after the "build": the manifest now lies about it.
      writeFileSync(resolve(root, "foliplus/js/a.ts"), "export const a = 2;\n");
      fakeDist(root, staleHash);

      const run = runBuild(root, "--verify");
      expect(run.status).toBe(1);
      expect(run.stderr).toContain("stale dist:");
      expect(run.stderr).toContain("npm run build");
    },
  );

  it(
    "--verify exits zero on a dist that matches the sources",
    { timeout: 30_000 },
    () => {
      const root = gateTree({
        "foliplus/js/a.ts": "export const a = 1;\n",
        "foliplus/css/a.css": ".a { color: red; }\n",
      });
      fakeDist(root, computeSourceHash(root));

      const run = runBuild(root, "--verify");
      expect(run.status).toBe(0);
      expect(run.stdout).toContain("complete and was built from this source tree");
    },
  );

  it(
    "a build exits non-zero when the registry would miss a used spec",
    { timeout: 30_000 },
    () => {
      const root = gateTree({
        "foliplus/js/platform/index.ts": "export {};\n",
        "foliplus/js/ui/index.ts": "export {};\n",
        "foliplus/js/core/index.ts": "export {};\n",
        // core/nope is not a module: the generator silently drops the spec, and
        // the assertion must fail the build before esbuild ever runs.
        "foliplus/js/control/Foo/index.ts":
          'import { nope } from "#core/nope.js";\nexport const Foo = nope;\n',
      });
      const run = runBuild(root);
      expect(run.status).not.toBe(0);
      expect(run.stderr).toContain("Shared registry is incomplete");
      expect(run.stderr).toContain("core/nope");
    },
  );

  it(
    "a failed dev build removes the dev marker so the cap cases cannot silently skip",
    { timeout: 30_000 },
    () => {
      const root = gateTree({
        "foliplus/js/platform/index.ts": "export {};\n",
        "foliplus/js/ui/index.ts": "export {};\n",
        "foliplus/js/core/index.ts": "export {};\n",
        "foliplus/js/control/Foo/index.ts":
          'import { nope } from "#core/nope.js";\nexport const Foo = nope;\n',
      });
      const marker = resolve(root, "foliplus/dist/.dev-build");

      // --dev writes the marker before building; the registry assertion then
      // fails. The marker must be settled in a finally, or the next
      // absolute-cap bundle test skips on a dist that is not a real dev build.
      const run = runBuild(root, "--dev");

      expect(run.status).not.toBe(0);
      expect(run.stderr).toContain("Shared registry is incomplete");
      expect(existsSync(marker)).toBe(false);
    },
  );

  it(
    "a failed esbuild leaves the previous manifest untouched",
    { timeout: 30_000 },
    () => {
      const root = gateTree({
        "foliplus/js/platform/index.ts": "export {};\n",
        "foliplus/js/ui/index.ts": "export {};\n",
        "foliplus/js/core/index.ts": "export {};\n",
        // Invalid syntax passes registry generation and fails inside esbuild.
        "foliplus/js/control/Foo/index.ts": "export const Foo = ;\n",
      });
      const dist = resolve(root, "foliplus/dist");
      mkdirSync(dist, { recursive: true });
      const manifestPath = resolve(dist, "manifest.json");
      const previous = `${JSON.stringify(
        {
          artifacts: ["previous"],
          sourceHash: "previous",
          buildVersion: "previous",
        },
        null,
        2,
      )}\n`;
      writeFileSync(manifestPath, previous);

      const run = runBuild(root);

      expect(run.status).toBe(1);
      // Overwriting it here would claim the failed build produced every
      // artifact at the current sourceHash, letting --verify accept stale dist.
      expect(readFileSync(manifestPath, "utf-8")).toBe(previous);
    },
  );
});
