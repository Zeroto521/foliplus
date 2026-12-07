// test/js/script/import-boundary.scan.test.ts - direct tests for the import-boundary scanner primitives.
//
// import-boundary.test.ts judges edges (tier direction, barrel rule, runtime ->
// resolve); this file judges the scanner itself: the path normalizers and the
// one import/export reader every aspect shares. A regression here would move
// every aspect at once, so the boundary spellings are pinned individually.
import {
  RELATIVE_RE,
  aliasForTarget,
  canonical,
  readRealImports,
  resolveRelative,
  sourceOf,
  walkOnce,
} from "./import-boundary.scan.js";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const tempDirs: string[] = [];
const tempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "import-boundary-scan-"));
  tempDirs.push(dir);
  return dir;
};

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("canonical", () => {
  it("folds the long #foliplus spelling onto the tier alias", () => {
    expect(canonical("#foliplus/ui/panel/x.js")).toBe("#ui/panel/x.js");
  });

  it("leaves every other specifier untouched", () => {
    for (const spec of [
      "#ui/x.js",
      "#control/LayerControl/x.js",
      "./x.js",
      "leaflet",
    ]) {
      expect(canonical(spec)).toBe(spec);
    }
  });
});

describe("resolveRelative", () => {
  it("resolves a relative specifier inside foliplus/js", () => {
    expect(resolveRelative("foliplus/js/core/a/b.ts", "../c.ts")).toBe(
      "foliplus/js/core/c.ts",
    );
    expect(resolveRelative("foliplus/js/ui/x.ts", "./y.js")).toBe(
      "foliplus/js/ui/y.js",
    );
  });

  it("returns null when the path climbs out of foliplus/js", () => {
    expect(resolveRelative("foliplus/js/x.ts", "../../y.ts")).toBeNull();
    expect(resolveRelative("foliplus/js/x.ts", "../../../test/y.ts")).toBeNull();
  });
});

describe("aliasForTarget", () => {
  it("maps a control target to its #control alias", () => {
    expect(aliasForTarget("foliplus/js/control/LayerControl/ui/x.ts")).toBe(
      "#control/LayerControl/ui/x.ts",
    );
  });

  it("maps tier targets and root files", () => {
    expect(aliasForTarget("foliplus/js/core/layer/x.ts")).toBe("#core/layer/x.ts");
    expect(aliasForTarget("foliplus/js/platform/dom.ts")).toBe("#platform/dom.ts");
    expect(aliasForTarget("foliplus/js/config-schema.ts")).toBe(
      "#foliplus/config-schema.ts",
    );
  });

  it("returns null outside foliplus/js", () => {
    expect(aliasForTarget("test/js/x.ts")).toBeNull();
  });
});

describe("RELATIVE_RE", () => {
  it("matches only ./ and ../ specifiers", () => {
    expect(RELATIVE_RE.test("./a.js")).toBe(true);
    expect(RELATIVE_RE.test("../a.js")).toBe(true);
    expect(RELATIVE_RE.test("#ui/a.js")).toBe(false);
    expect(RELATIVE_RE.test("a/b.js")).toBe(false);
  });
});

describe("readRealImports", () => {
  it("keeps value bindings of a mixed named clause", () => {
    const [im] = readRealImports('import { type A, B, C as D } from "#core/x.js";');
    expect(im).toEqual({
      spec: "#core/x.js",
      line: 1,
      typeOnly: false,
      valueBindings: ["B", "D"],
    });
  });

  it("marks a type-only clause (keyword or inline) as binding nothing", () => {
    expect(readRealImports('import type { A } from "#core/y.js";')[0]).toMatchObject({
      typeOnly: true,
      valueBindings: [],
    });
    expect(
      readRealImports('import { type A, type B } from "#core/z.js";')[0],
    ).toMatchObject({
      typeOnly: true,
      valueBindings: [],
    });
  });

  it("reads namespace and default bindings as values", () => {
    const ims = readRealImports(
      'import * as ns from "#ui/n.js";\nimport def from "#ui/d.js";',
    );
    expect(ims.map(im => im.valueBindings)).toEqual([["ns"], ["def"]]);
    expect(ims.every(im => im.typeOnly === false)).toBe(true);
  });

  it("reads side-effect, dynamic and import-equals spellings", () => {
    const src = [
      'import "#platform/s.js";',
      'const p = import("#core/dyn.js");',
      'import x = require("#core/eq.js");',
    ].join("\n");
    expect(readRealImports(src).map(im => im.spec)).toEqual([
      "#platform/s.js",
      "#core/dyn.js",
      "#core/eq.js",
    ]);
  });

  it("treats re-exports as the same edge", () => {
    const src = [
      'export { A } from "#core/re.js";',
      'export * from "#core/star.js";',
      'export type { A } from "#core/t.js";',
    ].join("\n");
    const ims = readRealImports(src);
    expect(ims.map(im => im.spec)).toEqual([
      "#core/re.js",
      "#core/star.js",
      "#core/t.js",
    ]);
    expect(ims[2].typeOnly).toBe(true);
  });

  it("ignores comments and string literals that spell an import", () => {
    const src = [
      '// import "#core/hidden.js";',
      '/* import "#core/block.js"; */',
      'const s = "import \\"#core/str.js\\"";',
    ].join("\n");
    expect(readRealImports(src)).toEqual([]);
  });

  it("drops relative specifiers unless keepRelative is set", () => {
    const src = 'import "./local.js";';
    expect(readRealImports(src)).toEqual([]);
    expect(readRealImports(src, { keepRelative: true }).map(im => im.spec)).toEqual([
      "./local.js",
    ]);
  });

  it("reports the line of the declaration, not of its specifier", () => {
    const src = 'const a = 1;\n\nimport {\n  B,\n} from "#core/multi.js";';
    expect(readRealImports(src)[0].line).toBe(3);
  });
});

describe("walkOnce and sourceOf caches", () => {
  it("walks once per directory and skips .d.ts", () => {
    const dir = tempDir();
    writeFileSync(join(dir, "a.ts"), "export {};\n");
    writeFileSync(join(dir, "b.d.ts"), "export {};\n");
    const first = walkOnce(dir);
    expect(
      first.map(f => f.replaceAll("\\", "/")).map(f => f.split("/").pop()),
    ).toEqual(["a.ts"]);
    expect(walkOnce(dir)).toBe(first);
  });

  it("reads a source once per path", () => {
    const dir = tempDir();
    const file = join(dir, "x.ts");
    writeFileSync(file, "one");
    expect(sourceOf(file)).toBe("one");
    writeFileSync(file, "two");
    expect(sourceOf(file)).toBe("one");
  });
});
