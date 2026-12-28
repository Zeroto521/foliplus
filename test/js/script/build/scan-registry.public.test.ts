// test/js/script/build/public-runtime-surface — one spec → namespace mapping
// shared by manifest validation, emission and the post-generation assertion.
//
// Every case injects its own manifest: generateRegistry takes one, so a fake
// tree carries only the modules its scenario needs and no test depends on the
// real platform/storage shape.
import { mkdirSync, readFileSync, writeFileSync } from "fs";
import { resolve } from "path";
import { afterEach, describe, expect, it } from "vitest";
import { PUBLIC_RUNTIME_MODULES } from "#script/build/global-surface.mjs";
import {
  generateRegistry,
  namespaceKeyOf,
  publicManifestProblems,
  publicPublishedProblems,
} from "#script/build/scan-registry.mjs";

const FS = require("fs");
const PATH = require("path");
const OS = require("os");

let tmpDir: string | undefined;

afterEach(() => {
  if (tmpDir) {
    try {
      FS.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
    tmpDir = undefined;
  }
});

type Manifest = Record<string, { public: string[]; internal: string[] }>;

/** A fake foliplus/js tree plus an output dir; returns (jsDir, buildDir). */
const mkTree = (files: Record<string, string>): [string, string] => {
  tmpDir = PATH.join(
    OS.tmpdir(),
    `public-runtime-${Date.now()}-${Math.random().toString(16).slice(2)}`,
  );
  const jsDir = PATH.join(tmpDir, "js");
  const buildDir = PATH.join(tmpDir, "build");
  mkdirSync(jsDir, { recursive: true });
  for (const [relative, content] of Object.entries(files)) {
    const filePath = PATH.join(jsDir, relative);
    mkdirSync(PATH.dirname(filePath), { recursive: true });
    writeFileSync(filePath, content, "utf-8");
  }
  return [jsDir, buildDir];
};

const registryText = (buildDir: string): string =>
  readFileSync(PATH.join(buildDir, "_shared-registry.ts"), "utf-8");

/** The smallest tree the generator accepts: a platform dir, a core dir and one
 *  core file so the module lists are non-empty. */
const BASE_TREE = {
  "platform/dom.ts": "export const dom = 1;",
  "core/empty.ts": "",
};

describe("namespaceKeyOf", () => {
  it("maps every spec shape onto the namespace the emitter publishes", () => {
    expect(namespaceKeyOf("platform/storage")).toBe("platform/storage");
    expect(namespaceKeyOf("core/layer/registry")).toBe("core/layer");
    expect(namespaceKeyOf("core/layer")).toBe("core/layer");
    expect(namespaceKeyOf("core/classify")).toBe("core/classify");
    expect(namespaceKeyOf("ui/index")).toBe("ui");
    expect(namespaceKeyOf("ui")).toBe("ui");
    expect(namespaceKeyOf("ui/panelChrome")).toBe("ui/panelChrome");
    expect(namespaceKeyOf("foliplus/BaseControl")).toBe("foliplus/BaseControl");
    expect(namespaceKeyOf("platform/nested/helper")).toBe("platform/nested/helper");
    // A `core/` spec with no sub segment has no namespace to fold onto; it
    // keeps its own key instead of producing `core/undefined`.
    expect(namespaceKeyOf("core/")).toBe("core/");
  });
});

describe("PUBLIC_RUNTIME_MODULES manifest", () => {
  it("is exported and accurate for the real source tree", () => {
    expect(PUBLIC_RUNTIME_MODULES["platform/storage"].public).toEqual([
      "loadRecord",
      "deleteRecord",
      "saveRecord",
      "scopedStorageKey",
    ]);
    expect(publicManifestProblems(resolve(process.cwd(), "foliplus/js"))).toEqual([]);
  });

  it("accepts an injected manifest instead of the real one", () => {
    expect(publicManifestProblems(resolve(process.cwd(), "foliplus/js"), {})).toEqual(
      [],
    );
  });

  it("validates a source tree with no platform or core directory", () => {
    // emittableNamespaceKeys only adds platform/core namespaces when those
    // dirs exist; an empty manifest stays valid instead of throwing.
    const [jsDir] = mkTree({ "ui/index.ts": "export const panelButton = 1;" });
    expect(publicManifestProblems(jsDir, {})).toEqual([]);
  });

  it("declares each spec once in the manifest literal", () => {
    // The manifest is an object literal, so a repeated spec key would be
    // silently collapsed by JS (last wins) before any validator could see it.
    const source = readFileSync(
      resolve(process.cwd(), "script/build/global-surface.mjs"),
      "utf-8",
    );
    const literal = source.match(/const PUBLIC_RUNTIME_MODULES = \{([\s\S]*?)\n\};/);
    expect(literal, "the manifest literal is found").toBeTruthy();
    const keys = [...literal![1].matchAll(/^\s*"([^"]+)":\s*\{/gm)].map(m => m[1]);
    expect(keys.length, "the manifest is not empty").toBeGreaterThan(0);
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe("spec domain matches the emit domain", () => {
  it("registers the ui barrel through the ui spec", () => {
    // `ui` used to be unregistrable: validation resolved ui.ts, which does not
    // exist (the barrel is ui/index.ts).
    const [jsDir, buildDir] = mkTree({
      ...BASE_TREE,
      "ui/className/glyph.ts": "export const GLYPH_CLASS = 1;",
      "ui/index.ts": 'export { GLYPH_CLASS } from "./className/glyph.js";',
    });
    const manifest: Manifest = { ui: { public: ["GLYPH_CLASS"], internal: [] } };
    expect(publicManifestProblems(jsDir, manifest)).toEqual([]);
    generateRegistry(jsDir, buildDir, manifest);
    expect(registryText(buildDir)).toContain("GLYPH_CLASS");
  });

  it("publishes a ui/index declaration under the flat ui namespace", () => {
    // The audit's silent case: ui/index validated but no emit loop read it.
    // A component already imported panelButton from the barrel, so the import
    // line existed and registryProblems() stayed empty while GLYPH_CLASS was
    // recorded in the JSON and missing from the registry text.
    const [jsDir, buildDir] = mkTree({
      ...BASE_TREE,
      "ui/className/glyph.ts": "export const GLYPH_CLASS = 1;",
      "ui/panelChrome.ts": "export const panelButton = 1;",
      "ui/index.ts":
        'export { GLYPH_CLASS } from "./className/glyph.js";\nexport { panelButton } from "./panelChrome.js";',
      "control/MyComponent/index.ts":
        'import { panelButton } from "#ui/index.js";\nconst b = panelButton;',
    });
    const manifest: Manifest = {
      "ui/index": { public: ["GLYPH_CLASS"], internal: ["panelButton"] },
    };
    expect(publicManifestProblems(jsDir, manifest)).toEqual([]);
    generateRegistry(jsDir, buildDir, manifest);
    const text = registryText(buildDir);
    expect(text).toContain("GLYPH_CLASS");
    expect(text).toContain("window.foliplus.ui[key] ??= value;");
  });

  it("registers a core sub barrel through its spec", () => {
    const [jsDir, buildDir] = mkTree({
      ...BASE_TREE,
      "core/layer/index.ts": "export const HIDDEN = 1;",
    });
    const manifest: Manifest = { "core/layer": { public: ["HIDDEN"], internal: [] } };
    expect(publicManifestProblems(jsDir, manifest)).toEqual([]);
    generateRegistry(jsDir, buildDir, manifest);
    expect(registryText(buildDir)).toContain('window.foliplus.core["layer"]');
  });

  it("folds a declared core file spec into its sub namespace", () => {
    const [jsDir, buildDir] = mkTree({
      ...BASE_TREE,
      "core/layer/index.ts": "export const HIDDEN = 1;",
      "core/layer/const.ts": "export const HIDDEN = 1;",
    });
    const manifest: Manifest = {
      "core/layer/const": { public: ["HIDDEN"], internal: [] },
    };
    expect(publicManifestProblems(jsDir, manifest)).toEqual([]);
    generateRegistry(jsDir, buildDir, manifest);
    expect(registryText(buildDir)).toContain('from "#core/layer/index.js"');
  });

  it("registers BaseControl through its spec", () => {
    const [jsDir, buildDir] = mkTree({
      ...BASE_TREE,
      "BaseControl.ts": "class BaseControl {}\nexport { BaseControl };",
    });
    const manifest: Manifest = {
      "foliplus/BaseControl": { public: ["BaseControl"], internal: [] },
    };
    expect(publicManifestProblems(jsDir, manifest)).toEqual([]);
    generateRegistry(jsDir, buildDir, manifest);
    expect(registryText(buildDir)).toContain(
      "window.foliplus.BaseControl ??= BaseControl;",
    );
  });

  it("rejects a declared spec whose namespace the emitter can never read", () => {
    const [jsDir, buildDir] = mkTree({
      ...BASE_TREE,
      "platform/nested/helper.ts": "export const helper = 1;",
    });
    const manifest: Manifest = {
      "platform/nested/helper": { public: ["helper"], internal: [] },
    };
    expect(publicManifestProblems(jsDir, manifest)).toEqual([
      'platform/nested/helper: namespace "platform/nested/helper" is never emitted by the registry generator',
    ]);
    expect(() => generateRegistry(jsDir, buildDir, manifest)).toThrow(/never emitted/);
  });
});

describe("manifest validation", () => {
  it("rejects a name classified as both public and internal", () => {
    const [jsDir, buildDir] = mkTree({
      ...BASE_TREE,
      "platform/storage.ts":
        "export const loadRecord = 1;\nexport const saveRecord = 1;",
    });
    const manifest: Manifest = {
      "platform/storage": {
        public: ["loadRecord"],
        internal: ["loadRecord", "saveRecord"],
      },
    };
    expect(publicManifestProblems(jsDir, manifest)).toContain(
      'platform/storage: "loadRecord" is classified as both public and internal',
    );
    expect(() => generateRegistry(jsDir, buildDir, manifest)).toThrow(
      /both public and internal/,
    );
  });

  it("refuses a type-only export as public", () => {
    const [jsDir, buildDir] = mkTree({
      ...BASE_TREE,
      "platform/typed.ts": "export type OnlyType = string;\nexport const value = 1;",
    });
    const manifest: Manifest = {
      "platform/typed": { public: ["OnlyType"], internal: ["value"] },
    };
    expect(publicManifestProblems(jsDir, manifest)).toEqual([
      'platform/typed: "OnlyType" is type-only and cannot be public (classify it internal)',
    ]);
    expect(() => generateRegistry(jsDir, buildDir, manifest)).toThrow(/type-only/);
  });

  it("does not publish a type-only name classified as internal", () => {
    const [jsDir, buildDir] = mkTree({
      ...BASE_TREE,
      "platform/typed.ts": "export type OnlyType = string;\nexport const value = 1;",
    });
    generateRegistry(jsDir, buildDir, {
      "platform/typed": { public: ["value"], internal: ["OnlyType"] },
    } as Manifest);
    const text = registryText(buildDir);
    expect(text).toContain('window.foliplus.platform["typed"] ??= { value };');
    expect(text).not.toContain("OnlyType");
  });
});

describe("post-generation assertion", () => {
  it("fails when a declared public name never reaches its registration", () => {
    const [jsDir, buildDir] = mkTree({
      ...BASE_TREE,
      "BaseControl.ts":
        "class BaseControl {}\nclass Extra {}\nexport { BaseControl, Extra };",
    });
    const manifest: Manifest = {
      "foliplus/BaseControl": { public: ["BaseControl", "Extra"], internal: [] },
    };
    // Validation passes: both names are real value exports...
    expect(publicManifestProblems(jsDir, manifest)).toEqual([]);
    // ...but the flat BaseControl registration publishes one value only.
    expect(() => generateRegistry(jsDir, buildDir, manifest)).toThrow(
      /foliplus\/BaseControl: public "Extra" is not published under namespace "foliplus\/BaseControl"/,
    );
  });

  it("checks the generated text, not just the emitter's record", () => {
    const published = new Map([["ui", new Set(["A"])]]);
    expect(
      publicPublishedProblems("A B", published, {
        ui: { public: ["A", "B"], internal: [] },
      }),
    ).toEqual(['ui: public "B" is not published under namespace "ui"']);
    expect(
      publicPublishedProblems("nothing", published, {
        ui: { public: ["A"], internal: [] },
      }),
    ).toEqual(['ui: public "A" is missing from the generated registry text']);
    expect(
      publicPublishedProblems("A", published, {
        ui: { public: ["A"], internal: [] },
      }),
    ).toEqual([]);
  });
});

describe("RegistryResult", () => {
  it("returns publishedExports rather than the old usedExports field", () => {
    const [jsDir, buildDir] = mkTree(BASE_TREE);
    const result = generateRegistry(jsDir, buildDir, {
      "platform/dom": { public: ["dom"], internal: [] },
    });
    expect(result.publishedExports["platform/dom"]).toEqual(["dom"]);
    expect("usedExports" in result).toBe(false);
  });
});
