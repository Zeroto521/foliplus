import { runCli as importScript } from "../fixture.js";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "fs";
import { join, resolve } from "path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  PUBLIC_RUNTIME_EXPORTS,
  collectExportSurface,
  collectExportedNames,
  generateRegistry,
  mergePublicRuntimeExports,
  parseOptions,
  registrySummary,
  registryUsedExports,
  resolvePaths,
} from "#script/build/scan-registry.mjs";

/** Drive one script's CLI entry in-process with `process.argv` replaced (a
 *  spawned child is invisible to the coverage collector), then report the code
 *  it left on `process.exitCode`; the fixture restores argv afterwards. */
const runEntry = async (spec: string, argv: string[]): Promise<number> => {
  const prev = process.exitCode;
  process.exitCode = 0;
  try {
    await importScript(spec, argv);
    return process.exitCode ?? 0;
  } finally {
    process.exitCode = prev;
  }
};

const FS = require("fs");
const PATH = require("path");
const OS = require("os");

let tmpDir: string;

afterEach(() => {
  if (tmpDir) {
    try {
      FS.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  }
});

function mkDir(name: string, files: Record<string, string>): string {
  tmpDir = PATH.join(OS.tmpdir(), `scan-registry-test-${Date.now()}`);
  mkdirSync(tmpDir, { recursive: true });
  for (const [relative, content] of Object.entries(files)) {
    const filePath = PATH.join(tmpDir, relative);
    mkdirSync(PATH.dirname(filePath), { recursive: true });
    writeFileSync(filePath, content, "utf-8");
  }
  return tmpDir;
}

const usedExports = (dir: string): Record<string, string[]> =>
  registryUsedExports(dir) as Record<string, string[]>;

describe("registryUsedExports", () => {
  it("scans named imports from component files", () => {
    const dir = mkDir("test", {
      "Component1/index.ts": `import { dom, cssVar } from "#platform/dom.js";`,
      "Component2/index.ts": `import { debounce } from "#platform/debounce.js";`,
    });
    const result = usedExports(dir);
    expect(result["platform/dom"]).toContain("dom");
    expect(result["platform/dom"]).toContain("cssVar");
    expect(result["platform/debounce"]).toContain("debounce");
  });

  it("scans imports from subdirectories", () => {
    const dir = mkDir("test", {
      "Component1/index.ts": `import { foo } from "#platform/foo.js";`,
      "Component1/util.ts": `import { bar } from "#platform/bar.js";`,
    });
    const result = usedExports(dir);
    expect(result["platform/foo"]).toContain("foo");
    expect(result["platform/bar"]).toContain("bar");
  });

  it("ignores type-only imports", () => {
    const dir = mkDir("test", {
      "Component1/index.ts": `import { type SomeType, dom } from "#platform/dom.js";`,
    });
    const result = usedExports(dir);
    expect(result["platform/dom"]).toContain("dom");
    expect(result["platform/dom"]).not.toContain("SomeType");
  });

  it("resolves import * as to property access", () => {
    const dir = mkDir("test", {
      "Component1/index.ts": `
        import * as Icons from "#platform/icon.js";
        const x = Icons.ICON_CLOSE;
        const y = Icons.OPEN;
      `,
      "Component1/util.ts": `
        import * as Storage from "#platform/storage.js";
        Storage.loadRecord();
        Storage.saveRecord();
      `,
    });
    const result = usedExports(dir);
    expect(result["platform/icon"]).toContain("ICON_CLOSE");
    expect(result["platform/icon"]).toContain("OPEN");
    expect(result["platform/storage"]).toContain("loadRecord");
    expect(result["platform/storage"]).toContain("saveRecord");
  });

  it("ignores array methods on namespace imports", () => {
    const dir = mkDir("test", {
      "Component1/index.ts": `
        import * as Icons from "#platform/icon.js";
        const arr = [];
        arr.forEach(x => Icons[x]);
        arr.push(Icons.ICON_CLOSE);
        arr.length;
      `,
    });
    const result = usedExports(dir);
    expect(result["platform/icon"]).toContain("ICON_CLOSE");
    // Should NOT contain array methods
    expect(result["platform/icon"]).not.toContain("forEach");
    expect(result["platform/icon"]).not.toContain("push");
    expect(result["platform/icon"]).not.toContain("length");
  });

  it("scans core imports", () => {
    const dir = mkDir("test", {
      "Component1/index.ts": `
        import { COMPONENTS, ModeManager } from "#core/lifecycle/index.js";
import { ensureHint } from "#core/overlay/index.js";
import { HIDDEN } from "#core/layer/index.js";

        import { EventBus } from "#core/event/index.js";
      `,
    });
    const result = usedExports(dir);
    expect(result["core/lifecycle"]).toContain("COMPONENTS");
    expect(result["core/lifecycle"]).toContain("ModeManager");
    expect(result["core/overlay"]).toContain("ensureHint");
    expect(result["core/layer"]).toContain("HIDDEN");
    expect(result["core/event"]).toContain("EventBus");
  });

  it("scans BaseControl import", () => {
    const dir = mkDir("test", {
      "Component1/index.ts": `import { BaseControl } from "#foliplus/BaseControl.js";`,
    });
    const result = usedExports(dir);
    expect(result["foliplus/BaseControl"]).toContain("BaseControl");
  });

  it("aggregates imports across files", () => {
    const dir = mkDir("test", {
      "Component1/index.ts": `import { dom } from "#platform/dom.js";`,
      "Component2/index.ts": `import { createIconButton, dom } from "#platform/dom.js";`,
    });
    const result = usedExports(dir);
    expect(result["platform/dom"]).toEqual(["createIconButton", "dom"]);
  });

  it("handles empty directory", () => {
    const dir = mkDir("empty", {});
    const result = usedExports(dir);
    expect(result).toEqual({});
  });

  it("resolves a top-level core barrel to the bare `core` key", () => {
    // The scanner maps a specifier onto a key with no domain awareness:
    // `#core/index.js` and `#core/geo/index.js` both strip the trailing
    // `/index.js`, so they come out as `core` and `core/geo`. The guard that
    // turns the bare `core` key into nothing lives in `generateRegistry`, not
    // here — if that layer ever lost its `index.ts` exclusion, `core` would be
    // published as a registry module. Locking the shape keeps that failure
    // visible at the scanner level instead of only at the registry.
    const dir = mkDir("test", {
      "core/geo/index.ts": `export const fromWgs84 = () => {};`,
      "core/index.ts": `export { fromWgs84 } from "./geo/index.js";`,
      "MyComponent/index.ts": `
        import { fromWgs84 } from "#core/geo/index.js";
        import { fromWgs84 as again } from "#core/index.js";
      `,
    });
    const result = usedExports(dir);
    expect(result).toEqual({
      core: ["fromWgs84"],
      "core/geo": ["fromWgs84"],
    });
  });

  it("ignores .d.ts files", () => {
    const dir = mkDir("test", {
      "Component1/index.ts": `import { dom } from "#platform/dom.js";`,
      "Component1/types.d.ts": `import { dom } from "#platform/dom.js";`,
    });
    const result = usedExports(dir);
    expect(result["platform/dom"]).toEqual(["dom"]);
  });
});

describe("generateRegistry", () => {
  // platform/storage.ts as the real module declares it, for the tests that
  // exercise the real manifest. Fake trees no longer seed it by default:
  // generateRegistry accepts an injected manifest, so an unrelated test passes
  // `{}` instead of depending on the shape of a real module.
  const STORAGE_MODULE = [
    "export const scopedStorageKey = () => {};",
    "export const loadRecord = () => {};",
    "export const saveRecord = () => {};",
    "export const removeRecord = () => {};",
  ].join("\n");

  /** Build a fake foliplus/js tree and return (jsDir, outputDir). `seed`
   *  supplies files a test does not name itself. */
  function buildFakeTree(
    files: Record<string, string>,
    seed: Record<string, string> = {},
  ): [string, string] {
    tmpDir = PATH.join(OS.tmpdir(), `scan-registry-gen-${Date.now()}`);
    const jsDir = PATH.join(tmpDir, "js");
    mkdirSync(jsDir, { recursive: true });
    for (const [relative, content] of Object.entries({ ...seed, ...files })) {
      const filePath = PATH.join(jsDir, relative);
      mkdirSync(PATH.dirname(filePath), { recursive: true });
      writeFileSync(filePath, content, "utf-8");
    }
    return [jsDir, tmpDir];
  }

  /** generateRegistry with an empty manifest unless a test names one, so a
   *  fake tree only carries the modules its own scenario needs. */
  function generate(
    jsDir: string,
    buildDir: string,
    manifest: Record<string, { public: string[]; internal: string[] }> = {},
  ) {
    return generateRegistry(jsDir, buildDir, manifest);
  }

  function readRegistry(buildDir: string): string {
    return readFileSync(PATH.join(buildDir, "_shared-registry.ts"), "utf-8");
  }

  it("seeds and publishes idempotently, so a second evaluation cannot replace the first build", () => {
    // The shared runtime is inlined once per Figure and a hot reload can
    // re-evaluate this module while window.foliplus survives. The first
    // evaluation's module instances stay authoritative (the runtime's
    // isInitialized guard says the same), so the generated code must never
    // reset or overwrite an existing namespace entry.
    const [jsDir, buildDir] = buildFakeTree({
      "platform/dom.ts": `export const dom = {};`,
      "ui/panelChrome.ts": `export const panelButton = () => {};`,
      "ui/index.ts": `export { panelButton } from "./panelChrome.js";`,
      "core/layer/index.ts": `export const STYLE_MODE = {};`,
      "runtime/index.ts": ``,
      "control/MyComponent/index.ts": `
        import { STYLE_MODE } from "#core/layer/index.js";
        import { panelButton } from "#ui/index.js";
        import { dom } from "#platform/dom.js";
      `,
    });
    generate(jsDir, buildDir);
    const output = readRegistry(buildDir);

    expect(output).toContain("window.foliplus.core ||= {};");
    expect(output).toContain("window.foliplus.platform ||= {};");
    expect(output).toContain("window.foliplus.ui ||= {};");
    expect(output).not.toContain("window.foliplus.core = {};");
    expect(output).not.toContain("window.foliplus.platform = {};");
    expect(output).not.toMatch(/window\.foliplus\.core\[[^\]]+\] = \{/);
    expect(output).toMatch(/window\.foliplus\.ui\[key\] \?\?= value;/);
  });

  it("publishes the whole public storage surface even when a component imports one name", () => {
    // The declared global contract is independent of the component scan: an
    // inline custom control cannot import modules, so every public storage
    // helper must stay on window.foliplus.platform.storage even if the only
    // component import in the tree is scopedStorageKey.
    const [jsDir, buildDir] = buildFakeTree({
      "platform/storage.ts": STORAGE_MODULE,
      "platform/dom.ts": `export const dom = {};\nexport const unusedByComponents = {};`,
      "core/empty.ts": ``,
      "control/MyComponent/index.ts": `
        import { scopedStorageKey } from "#platform/storage.js";
        import { dom } from "#platform/dom.js";
        const key = scopedStorageKey(map, "x");
        const node = dom;
      `,
    });
    generate(jsDir, buildDir, PUBLIC_RUNTIME_EXPORTS);
    const output = readRegistry(buildDir);
    expect(output).toContain(
      'import { loadRecord, removeRecord, saveRecord, scopedStorageKey } from "#platform/storage.js";',
    );
    expect(output).toMatch(
      /window\.foliplus\.platform\["storage"\] \?\?= \{ [^}]*loadRecord[^}]*removeRecord[^}]*saveRecord[^}]*scopedStorageKey[^}]* \};/,
    );
    // Other modules still publish exactly what components import.
    expect(output).toContain('window.foliplus.platform["dom"] ??= { dom };');
    expect(output).not.toContain("unusedByComponents");
  });

  it("fails when a classified public name is not exported by its module", () => {
    const [jsDir, buildDir] = buildFakeTree({
      "platform/storage.ts": `export const scopedStorageKey = () => {};`,
      "core/empty.ts": ``,
    });
    expect(() => generate(jsDir, buildDir, PUBLIC_RUNTIME_EXPORTS)).toThrow(
      /platform\/storage: "loadRecord" is classified but not exported/,
    );
  });

  it("fails when a module export is not classified as public or internal", () => {
    const [jsDir, buildDir] = buildFakeTree({
      "platform/storage.ts": `${STORAGE_MODULE}\nexport const newHelper = () => {};`,
      "core/empty.ts": ``,
    });
    expect(() => generate(jsDir, buildDir, PUBLIC_RUNTIME_EXPORTS)).toThrow(
      /platform\/storage: "newHelper" is exported but not classified/,
    );
  });

  it("fails when a declared public module is missing from the tree", () => {
    const [jsDir, buildDir] = buildFakeTree(
      { "platform/dom.ts": `export const dom = {};`, "core/empty.ts": `` },
      {},
    );
    expect(() => generate(jsDir, buildDir, PUBLIC_RUNTIME_EXPORTS)).toThrow(
      /platform\/storage: module is missing/,
    );
  });

  it("defaults both paths to the real tree when called with no arguments", () => {
    // The CLI calls generateRegistry() with no params; the srcDir/buildJs
    // default arms (?? right-hand sides) must resolve from repoRoot(import.meta.url)
    // and write the real registry. An isolated no-arg call exercises both arms
    // in-process without relying on the CLI subprocess.
    const result = generateRegistry();
    expect(result.lineCount).toBeGreaterThan(0);
    expect(result.publishedExports).toHaveProperty("platform/dom");
    expect(
      existsSync(resolve(process.cwd(), "foliplus/.build/js/_shared-registry.ts")),
    ).toBe(true);
  });

  it("generates registry with shared modules", () => {
    const [jsDir, buildDir] = buildFakeTree({
      "platform/dom.ts": `export const dom = {};`,
      "core/event/index.ts": `export const EventBus = {};`,
      "runtime/index.ts": `import { dom } from "#platform/dom.js";`,
      "control/MyComponent/index.ts": `import { dom } from "#platform/dom.js";`,
      "control/MyComponent/util.ts": `import { EventBus } from "#core/event/index.js";`,
    });
    generate(jsDir, buildDir);
    const output = readRegistry(buildDir);
    expect(output).toContain('window.foliplus.core["event"]');
    expect(output).toContain("#core/event/index.js");
    expect(output).toContain("window.foliplus.platform");
  });

  it("folds a non-barrel #core/<sub>/<file> import into the sub's namespace", () => {
    // canonicalSpec keys `#core/layer/const.js` as `core/layer/const`, a key
    // the namespace loop never reads — yet the runtime shim resolves that
    // specifier to `foliplus.core.layer`, so without the fold the name
    // registers nothing and the component reads `undefined`. The generated
    // import pulls from the sub's index.js, so the barrel must re-export
    // the name or the build fails.
    const [jsDir, buildDir] = buildFakeTree({
      "platform/dom.ts": `export const dom = {};`,
      "core/layer/index.ts": `export const HIDDEN = "hidden";`,
      "core/layer/const.ts": `export const HIDDEN = "hidden";`,
      "control/MyComponent/index.ts": `import { HIDDEN } from "#core/layer/const.js";`,
    });
    generate(jsDir, buildDir);
    const output = readRegistry(buildDir);
    expect(output).toContain('window.foliplus.core["layer"]');
    expect(output).toContain('from "#core/layer/index.js"');
    expect(output).toContain("HIDDEN");
    // The file key itself must not leak into the artifact.
    expect(output).not.toContain("core/layer/const");
  });

  it("folds a deep core module into the cluster barrel", () => {
    // There is no private core module any more: a component importing a deep
    // core path gets the sub's one namespace, backed by its index barrel.
    const [jsDir, buildDir] = buildFakeTree({
      "platform/dom.ts": `export const dom = {};`,
      "core/layer/index.ts": `export { PUBLIC_NAME } from "./const.js";\nexport { ensureFilterRuntime } from "./runtime/filterRuntime.js";`,
      "core/layer/const.ts": `export const PUBLIC_NAME = "public";`,
      "core/layer/runtime/filterRuntime.ts": `export const ensureFilterRuntime = () => {};`,
      "control/MyComponent/index.ts": `
        import { PUBLIC_NAME } from "#core/layer/index.js";
        import { ensureFilterRuntime } from "#core/layer/runtime/filterRuntime.js";
      `,
    });
    generate(jsDir, buildDir);
    const output = readRegistry(buildDir);
    expect(output).toContain('from "#core/layer/index.js"');
    expect(output).toContain("ensureFilterRuntime");
    expect(output).toContain("PUBLIC_NAME");
    // The file key itself must not leak into the artifact.
    expect(output).not.toContain("core/layer/runtime/filterRuntime");
  });

  it("skips a core subdirectory nothing imports from", () => {
    // The sub exists on disk (so the namespace loop visits it) but no
    // component imports anything from it — with or without folded file
    // keys, an empty name set must emit nothing rather than an empty
    // import.
    const [jsDir, buildDir] = buildFakeTree({
      "platform/dom.ts": `export const dom = {};`,
      "core/lonely/index.ts": `export const nothing = 1;`,
      "control/MyComponent/index.ts": `import { dom } from "#platform/dom.js";`,
    });
    generate(jsDir, buildDir);
    const output = readRegistry(buildDir);
    expect(output).not.toContain('window.foliplus.core["lonely"]');
    expect(output).not.toContain("#core/lonely/index.js");
  });

  it("skips core files registered in runtime/index.ts", () => {
    const [jsDir, buildDir] = buildFakeTree({
      "platform/dom.ts": `export const dom = {};`,
      "core/component.ts": `export const COMPONENTS = {};`,
      "core/hint.ts": `export const ensureHint = () => {};`,
      "core/mode.ts": `export const ModeManager = {};`,
      "runtime/index.ts": `import { dom } from "#platform/dom.js";`,
      "control/MyComponent/index.ts": `



        import { dom } from "#platform/dom.js";
      `,
    });
    generate(jsDir, buildDir);
    const output = readRegistry(buildDir);
    // component/hint/mode are registered manually in runtime/index.ts → skipped.
    expect(output).not.toContain("core/component");
    expect(output).not.toContain("core/hint");
    expect(output).not.toContain("core/mode");
  });

  it("keeps core subdirectories (event) in registry", () => {
    const [jsDir, buildDir] = buildFakeTree({
      "platform/dom.ts": `export const dom = {};`,
      "core/event/index.ts": `export const EventBus = {};`,
      "core/component.ts": `export const COMPONENTS = {};`,
      "runtime/index.ts": ``,
      "control/MyComponent/index.ts": `import { EventBus } from "#core/event/index.js";`,
    });
    generate(jsDir, buildDir);
    const output = readRegistry(buildDir);
    expect(output).toContain("core/event");
    expect(output).not.toContain("core/component");
  });

  it("never registers a bare domain barrel (core/index.ts)", () => {
    // coreSubs and coreSingleFiles both exclude index.ts, so the registry can
    // only ever expose core/<sub> or core/<file>. A `core/index` registration
    // would mean an import resolves to a specifier nobody bundles — a barrel
    // with no runtime surface.
    const [jsDir, buildDir] = buildFakeTree({
      "platform/dom.ts": `export const dom = {};`,
      "core/geo/index.ts": `export const fromWgs84 = () => {};`,
      "core/index.ts": `export { fromWgs84 } from "./geo/index.js";`,
      "runtime/index.ts": ``,
      "control/MyComponent/index.ts": `
        import { fromWgs84 } from "#core/geo/index.js";
        import { fromWgs84 as again } from "#core/index.js";
      `,
    });
    generate(jsDir, buildDir);
    const output = readRegistry(buildDir);
    expect(output).toContain('window.foliplus.core["geo"]');
    expect(output).not.toContain("core/index");
    expect(output).not.toContain("#core/index.js");
  });

  it("registers BaseControl", () => {
    const [jsDir, buildDir] = buildFakeTree({
      "platform/dom.ts": `export const dom = {};`,
      "core/empty.ts": ``,
      "runtime/index.ts": ``,
      "control/MyComponent/index.ts": `import { BaseControl } from "#foliplus/BaseControl.js";`,
    });
    generate(jsDir, buildDir);
    const output = readRegistry(buildDir);
    expect(output).toContain("window.foliplus.BaseControl");
    expect(output).toContain("#foliplus/BaseControl.js");
  });

  it("skips BaseControl when the import names nothing", () => {
    // An empty named import `import { } from "#foliplus/BaseControl.js"`
    // records an empty names array for the spec, so `baseNames` is `[]`
    // rather than falling back to `["BaseControl"]` — the `if` false branch.
    const [jsDir, buildDir] = buildFakeTree({
      "platform/dom.ts": `export const dom = {};`,
      "core/empty.ts": ``,
      "runtime/index.ts": ``,
      "control/MyComponent/index.ts": `import { } from "#foliplus/BaseControl.js";`,
    });
    generate(jsDir, buildDir);
    const output = readRegistry(buildDir);
    expect(output).not.toContain("BaseControlNS");
  });

  it("falls back to the first import when BaseControl is not among them", () => {
    // baseNames can be a single non-BaseControl name (a component importing a
    // helper alongside BaseControl); the ternary must pick that name rather
    // than silently publishing the hardcoded "BaseControl".
    const [jsDir, buildDir] = buildFakeTree({
      "platform/dom.ts": `export const dom = {};`,
      "core/empty.ts": ``,
      "runtime/index.ts": ``,
      "control/MyComponent/index.ts": `import { NotBase } from "#foliplus/BaseControl.js";`,
    });
    generate(jsDir, buildDir);
    const output = readRegistry(buildDir);
    expect(output).toContain("window.foliplus.BaseControl ??= NotBase;");
    expect(output).toContain('import { NotBase } from "#foliplus/BaseControl.js";');
  });

  it("uses an empty ui list when no ui/ directory exists", () => {
    // The existsSync(uiDir) ? ... : [] false branch: a source tree without a
    // ui/ layer must not throw and must not emit a ui namespace line.
    const [jsDir, buildDir] = buildFakeTree({
      "platform/dom.ts": `export const dom = {};`,
      "core/empty.ts": ``,
      "runtime/index.ts": ``,
      "control/MyComponent/index.ts": `import { dom } from "#platform/dom.js";`,
    });
    generate(jsDir, buildDir);
    const output = readRegistry(buildDir);
    expect(output).toContain("window.foliplus.ui ||= {};");
    expect(output).not.toContain("ui/panelChrome");
  });

  it("publishes ui modules a component actually imports", () => {
    const [jsDir, buildDir] = buildFakeTree({
      "platform/dom.ts": `export const dom = {};`,
      "ui/panelChrome.ts": `export const panelButton = () => {};`,
      "core/empty.ts": ``,
      "runtime/index.ts": ``,
      "control/MyComponent/index.ts": `
        import { panelButton } from "#ui/panelChrome.js";
        import { dom } from "#platform/dom.js";
      `,
    });
    generate(jsDir, buildDir);
    const output = readRegistry(buildDir);
    expect(output).toContain('window.foliplus.ui["panelChrome"]');
    expect(output).toContain('from "#ui/panelChrome.js"');
    expect(output).toContain("panelButton");
  });

  it("publishes the ui barrel at the flat window.foliplus.ui root", () => {
    // A component importing from "#ui/index.js" is scanned under canonical
    // key "ui" (canonicalSpec strips /index), separate from the per-module
    // ui/<name> keys. The registry must publish the barrel's re-exports at
    // window.foliplus.ui — the namespace the component shim reads
    // (sharedGlobalNamespace("#ui/index.js") === "foliplus.ui") — and not at
    // window.foliplus.ui.index (the index module is the package __init__, so
    // its names land on the package itself, not on a .index key).
    const [jsDir, buildDir] = buildFakeTree({
      "platform/dom.ts": `export const dom = {};`,
      "ui/panelChrome.ts": `export const panelButton = () => {};`,
      "ui/index.ts": `export { panelButton } from "./panelChrome.js";`,
      "core/empty.ts": ``,
      "runtime/index.ts": ``,
      "control/MyComponent/index.ts": `
        import { panelButton } from "#ui/index.js";
        import { dom } from "#platform/dom.js";
      `,
    });
    generate(jsDir, buildDir);
    const output = readRegistry(buildDir);
    expect(output).toContain("window.foliplus.ui[key] ??= value;");
    expect(output).toContain('from "#ui/index.js"');
    // Published as an inline object literal: the generated file carries no
    // per-namespace variable names, so there is nothing to keep consistent.
    // The bootstrap legitimately emits `window.foliplus.ui = {};`, so the
    // real negative is the old .index key: no `window.foliplus.ui["index"]`.
    expect(output).not.toContain('window.foliplus.ui["index"]');
    expect(output).toContain("panelButton");
  });

  it("throws when a ui barrel export name collides with a ui module name", () => {
    // A flat window.foliplus.ui root cannot hold both a per-module key and a
    // barrel export under the same name: the deep ui/<name>.js module and the
    // barrel re-export would fight for one key. The guard must throw loudly
    // rather than silently publish one of the two.
    const [jsDir, buildDir] = buildFakeTree({
      "platform/dom.ts": `export const dom = {};`,
      "ui/panelChrome.ts": `export const panelChrome = () => {};`,
      "ui/panelButton.ts": `export const panelChrome = () => {};`,
      "ui/index.ts": `export { panelChrome } from "./panelButton.js";`,
      "core/empty.ts": ``,
      "runtime/index.ts": ``,
      "control/MyComponent/index.ts": `
        import { panelChrome } from "#ui/index.js";
        import { dom } from "#platform/dom.js";
      `,
    });
    expect(() => generate(jsDir, buildDir)).toThrow(/collides with the ui module/);
  });

  it("aliases a same-named export from two modules (collision-safe)", () => {
    // A vocab const (core) and a locale-key const (ui) can legitimately share
    // a name like STYLE_MODE. A bare `import { STYLE_MODE }` from each would
    // collapse in esbuild to the LAST import, publishing the wrong value on
    // BOTH namespaces. The registry must alias the second import and keep the
    // published name, so each namespace resolves to its module's OWN value.
    const [jsDir, buildDir] = buildFakeTree({
      "core/layer/index.ts": `export const STYLE_MODE = { ORIGINAL: "original", SOLID: "solid" } as const;`,
      "control/LayerControl/ui/style/styleModeKey.ts": `export const STYLE_MODE = { ORIGINAL: "style_mode_original", SINGLE: "style_mode_single" } as const;`,
      "ui/index.ts": `export { STYLE_MODE } from "./styleModeKey.js";`,
      "platform/dom.ts": `export const dom = {};`,
      "runtime/index.ts": ``,
      "control/MyComponent/index.ts": `
        import { STYLE_MODE } from "#core/layer/index.js";
        import { STYLE_MODE as UIMODE } from "#ui/index.js";
        const a = STYLE_MODE.ORIGINAL;
        const b = UIMODE.ORIGINAL;
      `,
    });
    generate(jsDir, buildDir);
    const output = readRegistry(buildDir);
    // The second (ui barrel) import must be aliased; the core one stays bare.
    expect(output).toContain("STYLE_MODE as STYLE_MODE__ui");
    expect(output).toContain("STYLE_MODE: STYLE_MODE__ui");
    // The core import keeps the bare name (first use wins the published name).
    expect(output).toContain('window.foliplus.core["layer"] ??= {');
    expect(output).toMatch(
      /window\.foliplus\.core\["layer"\] \?\?= \{[^}]*STYLE_MODE[^}]*\}/,
    );
    // No bare duplicate import remains.
    const bareImports = output.match(/import { [^}]*STYLE_MODE[^}]* } from/g) || [];
    expect(bareImports.filter(s => !s.includes("as STYLE_MODE__ui")).length).toBe(1);
    // The registration must keep the published name STYLE_MODE on BOTH namespaces.
    expect(output).toMatch(
      /window\.foliplus\.core\["layer"\] \?\?= \{[^}]*\bSTYLE_MODE\b[^}]*\}/,
    );
  });

  it("registers a core single-file export through emitNamespace (coreSingleFiles path)", () => {
    const [jsDir, buildDir] = buildFakeTree({
      "core/classify.ts": `export const METHOD = { EQUAL: "equal", QUANTILE: "quantile" } as const;`,
      "core/layer/index.ts": `export const STYLE_MODE = { ORIGINAL: "original" } as const;`,
      "platform/dom.ts": `export const dom = {};`,
      "runtime/index.ts": ``,
      "control/MyComponent/index.ts": `
        import { METHOD } from "#core/classify.js";
        import { STYLE_MODE } from "#core/layer/index.js";
        const a = METHOD.EQUAL;
        const b = STYLE_MODE.ORIGINAL;
      `,
    });
    generate(jsDir, buildDir);
    const output = readRegistry(buildDir);
    expect(output).toContain('window.foliplus.core["classify"] ??= {');
    expect(output).toContain("METHOD");
  });

  it("resolves a directory import spec without a .js extension", () => {
    // branch line 123: spec.endsWith(".js") false -> idxBase stays the bare base.
    const [jsDir, buildDir] = buildFakeTree({
      "core/layer/index.ts": `export const STYLE_MODE = { ORIGINAL: "original" } as const;`,
      "platform/dom.ts": `export const dom = {};`,
      "runtime/index.ts": ``,
      "control/MyComponent/index.ts": `
        import { STYLE_MODE } from "#core/layer";
        const a = STYLE_MODE.ORIGINAL;
      `,
    });
    generate(jsDir, buildDir);
    const output = readRegistry(buildDir);
    expect(output).toContain('window.foliplus.core["layer"] ??= {');
    expect(output).toContain("STYLE_MODE");
  });
  it("skips a ui module nothing imports from", () => {
    // if (names.length === 0) continue — a ui module on disk that no
    // component imports must emit nothing (no empty namespace object).
    const [jsDir, buildDir] = buildFakeTree({
      "platform/dom.ts": `export const dom = {};`,
      "ui/panelChrome.ts": `export const panelButton = () => {};`,
      "core/empty.ts": ``,
      "runtime/index.ts": ``,
      "control/MyComponent/index.ts": `import { dom } from "#platform/dom.js";`,
    });
    generate(jsDir, buildDir);
    const output = readRegistry(buildDir);
    expect(output).not.toContain('window.foliplus.ui["panelChrome"]');
    expect(output).not.toContain("#ui/panelChrome.js");
  });
  it("writes valid output for empty component set", () => {
    const [jsDir, buildDir] = buildFakeTree({
      "platform/dom.ts": `export const dom = {};`,
      "core/empty.ts": ``,
      "runtime/index.ts": ``,
    });
    generate(jsDir, buildDir);
    const output = readRegistry(buildDir);
    expect(output).toContain("// AUTO-GENERATED");
    expect(output).toContain("window.foliplus = window.foliplus || {};");
  });

  it("core carries no domain barrel on disk", () => {
    // `script/build/build.mjs` skips `entry.name === "core"` when discovering
    // components, so `core/index.ts` was never an entry point; a file added
    // here would be a re-export nobody resolves. The four subdomain barrels are
    // load-bearing and must stay — they are the intended shape of `core`.
    const coreDir = resolve(process.cwd(), "foliplus/js", "core");
    expect(existsSync(join(coreDir, "index.ts"))).toBe(false);
    for (const sub of ["geo", "geocode", "layer", "event"]) {
      expect(existsSync(join(coreDir, sub, "index.ts"))).toBe(true);
    }
  });

  it("throws when a component imports a name the ui barrel does not re-export", () => {
    // The guard's core case: `ui/index.ts` re-exports `panelButton` but the
    // component asks the barrel for `missingName`. Without the guard the
    // registry would publish `window.foliplus.ui = { missingName }`
    // and the shimmed import would resolve to `undefined` at runtime.
    const [jsDir, buildDir] = buildFakeTree({
      "platform/dom.ts": `export const dom = {};`,
      "ui/panelChrome.ts": `export const panelButton = () => {};`,
      "ui/index.ts": `export { panelButton } from "./panelChrome.js";`,
      "core/empty.ts": ``,
      "runtime/index.ts": ``,
      "control/MyComponent/index.ts": `
        import { missingName } from "#ui/index.js";
        import { dom } from "#platform/dom.js";
      `,
    });
    expect(() => generate(jsDir, buildDir)).toThrow(/does not re-export: missingName/);
  });

  it("throws when the ui barrel is emptied but a component imports from it", () => {
    // A barrel whose re-exports were deleted while the component kept the
    // import is the silent-drift case: the build would stay green and the
    // component would read `undefined`. The guard must fail the build.
    const [jsDir, buildDir] = buildFakeTree({
      "platform/dom.ts": `export const dom = {};`,
      "ui/panelChrome.ts": `export const panelButton = () => {};`,
      "ui/index.ts": `// emptied — no re-exports`,
      "core/empty.ts": ``,
      "runtime/index.ts": ``,
      "control/MyComponent/index.ts": `
        import { panelButton } from "#ui/index.js";
        import { dom } from "#platform/dom.js";
      `,
    });
    expect(() => generate(jsDir, buildDir)).toThrow(/does not re-export: panelButton/);
  });

  it("throws when the ui barrel file is missing but a component imports from it", () => {
    // A barrel with no `index.ts` at all is the same failure one step
    // earlier: the component shim reads a namespace that is never published.
    const [jsDir, buildDir] = buildFakeTree({
      "platform/dom.ts": `export const dom = {};`,
      "ui/panelChrome.ts": `export const panelButton = () => {};`,
      "core/empty.ts": ``,
      "runtime/index.ts": ``,
      "control/MyComponent/index.ts": `
        import { panelButton } from "#ui/index.js";
        import { dom } from "#platform/dom.js";
      `,
    });
    expect(() => generate(jsDir, buildDir)).toThrow(/index\.ts is missing/);
  });

  it("returns the published-export map and emitted lines it generated from", () => {
    const [jsDir, buildDir] = buildFakeTree({
      "platform/dom.ts": `export const dom = {};`,
      "core/empty.ts": ``,
      "runtime/index.ts": ``,
      "control/MyComponent/index.ts": `import { dom } from "#platform/dom.js";`,
    });
    const result = generate(jsDir, buildDir);
    expect(result.publishedExports["platform/dom"]).toEqual(["dom"]);
    expect(result.lineCount).toBe(readRegistry(buildDir).split("\n").length);
  });

  it("resolves export * from the ui barrel for validation", () => {
    // `export * from` re-exports the target module's whole surface, so the
    // guard must follow the star clause to collect `panelButton`.
    const [jsDir, buildDir] = buildFakeTree({
      "platform/dom.ts": `export const dom = {};`,
      "ui/panelChrome.ts": `export const panelButton = () => {};`,
      "ui/index.ts": `export * from "./panelChrome.js";`,
      "core/empty.ts": ``,
      "runtime/index.ts": ``,
      "control/MyComponent/index.ts": `
        import { panelButton } from "#ui/index.js";
        import { dom } from "#platform/dom.js";
      `,
    });
    generate(jsDir, buildDir);
    const output = readRegistry(buildDir);
    expect(output).toContain("window.foliplus.ui");
    expect(output).toContain("panelButton");
  });

  it("lists every missing name in plural wording", () => {
    // Two dropped re-exports must both be reported, and the message chooses the
    // plural phrasing instead of naming a single export.
    const [jsDir, buildDir] = buildFakeTree({
      "platform/dom.ts": `export const dom = {};`,
      "ui/panelChrome.ts": `export const panelButton = () => {};`,
      "ui/index.ts": `// emptied — no re-exports`,
      "core/empty.ts": ``,
      "runtime/index.ts": ``,
      "control/MyComponent/index.ts": `
        import { missingOne, missingTwo } from "#ui/index.js";
        import { dom } from "#platform/dom.js";
      `,
    });
    expect(() => generate(jsDir, buildDir)).toThrow(
      /does not re-export: missingOne, missingTwo\. Add these names/,
    );
  });
});

describe("pure CLI parsing", () => {
  it("parses flags into data without reading process.argv or exiting", () => {
    const parsed = parseOptions(["--root", "/tmp/proj", "--silent"]);
    expect(parsed.opts.root).toBe("/tmp/proj");
    expect(parsed.opts.silent).toBe(true);
    expect(parsed.help).toBe(false);
    expect(parsed.errors).toEqual([]);
  });

  it("returns help and invalid flags as data, never as a process exit", () => {
    expect(parseOptions(["--help"]).help).toBe(true);
    expect(parseOptions(["-h"]).help).toBe(true);
    expect(parseOptions(["--bogus"]).errors).toContain("Unknown flag: --bogus");
  });

  it("formats the summary line from the scan result", () => {
    expect(
      registrySummary({ "core/layer": ["HIDDEN"], "platform/dom": ["dom"] }, 74),
    ).toBe("_shared-registry.ts written (74 lines, 2 specs)");
    expect(registrySummary({}, 0)).toBe(
      "_shared-registry.ts written (0 lines, 0 specs)",
    );
  });

  it("resolves paths from the parsed root without touching the filesystem", () => {
    const paths = resolvePaths({ root: "/tmp/proj", silent: false });
    expect(paths.root).toBe(resolve("/tmp/proj"));
    expect(paths.srcDir).toBe(resolve("/tmp/proj/foliplus/js"));
    expect(paths.buildJs).toBe(resolve("/tmp/proj/foliplus/.build/js"));
  });

  it("an unrelated module can import the scanner with build flags in argv", async () => {
    // The bug: parseArgs ran at module top level, so importing this module
    // from a build script rejected that script's own --dev/--verify flags.
    // argv[1] deliberately does NOT name this module, so only the import
    // itself can produce the error.
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const mod = await runEntry("#script/build/scan-registry.mjs", [
        "node",
        "/some/other/script.mjs",
        "--dev",
        "--verify",
      ]);
      expect(mod.generateRegistry).toBeTypeOf("function");
      expect(error).not.toHaveBeenCalled();
    } finally {
      vi.restoreAllMocks();
    }
  });
});

describe("collectExportedNames", () => {
  const dir = (files: Record<string, string>): string => mkDir("test", files);

  it("collects named re-exports from a module clause", () => {
    const d = dir({
      "ui/index.ts": `export { panelButton, closeButton } from "./panelChrome.js";`,
      "ui/panelChrome.ts": `export const panelButton = () => {}; export const closeButton = () => {};`,
    });
    const names = collectExportedNames(PATH.join(d, "ui/index.ts"));
    expect(names.has("panelButton")).toBe(true);
    expect(names.has("closeButton")).toBe(true);
  });

  it("publishes the alias name for a re-export clause", () => {
    const d = dir({
      "ui/index.ts": `export { panelButton as primaryButton } from "./panelChrome.js";`,
      "ui/panelChrome.ts": `export const panelButton = () => {};`,
    });
    const names = collectExportedNames(PATH.join(d, "ui/index.ts"));
    expect(names.has("primaryButton")).toBe(true);
    expect(names.has("panelButton")).toBe(false);
  });

  it("follows export * from a relative module", () => {
    const d = dir({
      "ui/index.ts": `export * from "./panelChrome.js";`,
      "ui/panelChrome.ts": `export const panelButton = () => {}; export const closeButton = () => {};`,
    });
    const names = collectExportedNames(PATH.join(d, "ui/index.ts"));
    expect(names.has("panelButton")).toBe(true);
    expect(names.has("closeButton")).toBe(true);
  });

  it("reaches the non-.js index fallback for a missing relative re-export target", () => {
    // branch line 123: spec.endsWith(".js") false -> idxBase stays the bare base.
    // A non-.js spec whose path does not exist falls through the candidate list
    // to the directory-index fallback; the missing index makes it resolve null.
    const d = dir({
      "ui/index.ts": `export * from "./absent";`,
    });
    const names = collectExportedNames(PATH.join(d, "ui/index.ts"));
    expect(names.size).toBe(0);
  });

  it("collects local re-exports and direct declarations", () => {
    const d = dir({
      "ui/index.ts": `
        export const made = () => {};
        export function built() {}
        const local = () => {};
        export { local as exportedLocal };
      `,
    });
    const names = collectExportedNames(PATH.join(d, "ui/index.ts"));
    expect(names.has("made")).toBe(true);
    expect(names.has("built")).toBe(true);
    expect(names.has("exportedLocal")).toBe(true);
  });

  it("does not count a default alias as a named export", () => {
    const d = dir({
      "ui/index.ts": `export { panelButton as default } from "./panelChrome.js";`,
      "ui/panelChrome.ts": `export const panelButton = () => {};`,
    });
    const names = collectExportedNames(PATH.join(d, "ui/index.ts"));
    expect(names.has("default")).toBe(false);
  });

  it("returns an empty set when the file does not exist", () => {
    const d = dir({ "ui/index.ts": `// nothing` });
    const names = collectExportedNames(PATH.join(d, "ui/missing.ts"));
    expect(names.size).toBe(0);
  });

  it("resolves an export * target that lives behind a directory index", () => {
    // `./panel.js` matches no file, so the guard falls back to
    // `panel/index.ts` — the layout the ui sub-modules use.
    const d = dir({
      "ui/index.ts": `export * from "./panel.js";`,
      "ui/panel/index.ts": `export const panelButton = () => {};`,
    });
    const names = collectExportedNames(PATH.join(d, "ui/index.ts"));
    expect(names.has("panelButton")).toBe(true);
  });

  it("ignores an export * target that resolves to no file", () => {
    // A misspelled target cannot be read here; the guard leaves it to esbuild
    // instead of failing the scan on it.
    const d = dir({ "ui/index.ts": `export * from "./absent.js";` });
    const names = collectExportedNames(PATH.join(d, "ui/index.ts"));
    expect(names.size).toBe(0);
  });

  it("ignores an empty entry in a re-export clause", () => {
    // A trailing comma leaves an empty part; it must not publish an empty name.
    const d = dir({
      "ui/index.ts": `export { panelButton, } from "./panelChrome.js";`,
      "ui/panelChrome.ts": `export const panelButton = () => {};`,
    });
    const names = collectExportedNames(PATH.join(d, "ui/index.ts"));
    expect(names.has("panelButton")).toBe(true);
    expect(names.size).toBe(1);
  });

  it("leaves an aliased export * target to esbuild", () => {
    // A bare alias specifier cannot be read by this scan; skipping it keeps the
    // guard from reporting a phantom missing export.
    const d = dir({ "ui/index.ts": `export * from "#platform/dom.js";` });
    const names = collectExportedNames(PATH.join(d, "ui/index.ts"));
    expect(names.size).toBe(0);
  });

  it("resolves a relative export * target without an extension", () => {
    const d = dir({
      "ui/index.ts": `export * from "./panelChrome";`,
      "ui/panelChrome.ts": `export const panelButton = () => {};`,
    });
    const names = collectExportedNames(PATH.join(d, "ui/index.ts"));
    expect(names.has("panelButton")).toBe(true);
  });

  it("stops on a cycle instead of recursing forever", () => {
    const d = dir({
      "ui/a.ts": `export * from "./b.js"; export const fromA = 1;`,
      "ui/b.ts": `export * from "./a.js"; export const fromB = 1;`,
    });
    const names = collectExportedNames(PATH.join(d, "ui/a.ts"));
    expect(names.has("fromA")).toBe(true);
    expect(names.has("fromB")).toBe(true);
  });

  it("stops following star chains past the depth bound", () => {
    const files: Record<string, string> = {
      "ui/index.ts": `export * from "./m0.js";`,
    };
    for (let i = 0; i < 18; i++) {
      files[`ui/m${i}.ts`] = `export * from "./m${i + 1}.js"; export const n${i} = 1;`;
    }
    files["ui/m18.ts"] = `export const leaf = 1;`;
    const d = dir(files);
    const names = collectExportedNames(PATH.join(d, "ui/index.ts"));
    expect(names.has("n0")).toBe(true);
    expect(names.has("leaf")).toBe(false);
  });
});

describe("collectExportSurface", () => {
  const dir = (files: Record<string, string>): string => mkDir("test", files);

  it("classifies a `type` modifier inside a named export clause as a type", () => {
    // `export { type X }` marks X type-only even without an `export type`
    // clause; the parser strips the modifier before publishing the name, so a
    // type never lands in the value surface the registry imports.
    const d = dir({
      "ui/index.ts": `type LocalType = string;\nexport { type LocalType };`,
    });
    const { values, types } = collectExportSurface(PATH.join(d, "ui/index.ts"));
    expect(types.has("LocalType")).toBe(true);
    expect(values.has("LocalType")).toBe(false);
  });

  it("classifies a named re-export by the target's surface", () => {
    // A re-exported name takes the target's kind: a type there is a type here
    // too (importing it as a value would make the registration read
    // undefined), while a value stays a value.
    const d = dir({
      "ui/index.ts": `export { OnlyType, panelButton } from "./panelChrome.js";`,
      "ui/panelChrome.ts": `export type OnlyType = string;\nexport const panelButton = () => {};`,
    });
    const { values, types } = collectExportSurface(PATH.join(d, "ui/index.ts"));
    expect(types.has("OnlyType")).toBe(true);
    expect(values.has("OnlyType")).toBe(false);
    expect(values.has("panelButton")).toBe(true);
    expect(types.has("panelButton")).toBe(false);
  });

  it("classifies a local `export { X }` by its declaration kind", () => {
    // A bare local clause carries no modifier, so the declaration it names
    // decides: a type-only name is a type, while a name declared as both a
    // type and a value stays a value (it is importable at runtime).
    const d = dir({
      "ui/index.ts": [
        "type OnlyType = string;",
        "type Both = number;",
        "const Both = 1;",
        "export { OnlyType, Both };",
      ].join("\n"),
    });
    const { values, types } = collectExportSurface(PATH.join(d, "ui/index.ts"));
    expect(types.has("OnlyType")).toBe(true);
    expect(values.has("OnlyType")).toBe(false);
    expect(values.has("Both")).toBe(true);
    expect(types.has("Both")).toBe(false);
  });

  it("carries type-only names through a re-export clause and a star re-export", () => {
    // Both re-export forms relay the target's types, not just its values: a
    // dropped type would make the registry import a name esbuild removes.
    const d = dir({
      "ui/index.ts": [
        `export { type TypeFromClause } from "./typed.js";`,
        `export * from "./typed.js";`,
      ].join("\n"),
      "ui/typed.ts": [
        "export type TypeFromClause = string;",
        "export type StarType = number;",
        "export const value = 1;",
      ].join("\n"),
    });
    const { values, types } = collectExportSurface(PATH.join(d, "ui/index.ts"));
    expect(types.has("TypeFromClause")).toBe(true);
    expect(types.has("StarType")).toBe(true);
    expect(values.has("value")).toBe(true);
  });
});

describe("mergePublicRuntimeExports", () => {
  it("skips a manifest entry that declares no public names", () => {
    // An entry with only internal names adds nothing to the published map;
    // it must not create an empty key the emitter would then visit.
    const merged = mergePublicRuntimeExports(
      { "platform/dom": ["dom"] },
      { "platform/empty": { public: [], internal: ["internalOnly"] } },
    );
    expect(merged).toEqual({ "platform/dom": ["dom"] });
  });
});

describe("CLI entry", () => {
  const SCRIPT = resolve(process.cwd(), "script", "build", "scan-registry.mjs");

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("--help prints the usage and exits 0", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    expect(
      await runEntry("#script/build/scan-registry.mjs", ["node", SCRIPT, "--help"]),
    ).toBe(0);
    expect(log.mock.calls.join("\n")).toContain("Usage:");
  });

  it("prints the error and exits 1 on an unknown flag", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(
      await runEntry("#script/build/scan-registry.mjs", ["node", SCRIPT, "--bogus"]),
    ).toBe(1);
    expect(error.mock.calls.join("\n")).toContain("Unknown flag: --bogus");
  });

  it("runs the scan when launched directly as a script", async () => {
    // `process.argv[1]` matching this module's own URL is the guard's true
    // branch (`main()`), only reachable by re-importing with argv replaced.
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    await runEntry("#script/build/scan-registry.mjs", ["node", SCRIPT]);
    const out = log.mock.calls.join("\n");
    expect(out).toContain("_shared-registry.ts written");
  });

  it("stays silent under --silent", async () => {
    // The `!opts.silent` guard's false branch: a silent run writes the registry
    // without printing the summary line.
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    await runEntry("#script/build/scan-registry.mjs", ["node", SCRIPT, "--silent"]);
    expect(log).not.toHaveBeenCalled();
  });
});
