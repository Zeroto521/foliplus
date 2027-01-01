// test/js/guard/type-import-query.test.ts - no type-position import("...") in foliplus/js.
//
// A type query (`import("mod").T`, `typeof import("mod")`) names a module's
// member inline at the use site instead of the module top. The user directive
// is "all imports across the repo are hoisted to the top": a module's dependency contract is the top
// of the file, and a type query hides a dependency in the middle of a type.
// Convert to a top-level `import type { ... }` / `import type * as ...`.
//
// Scope is the production tree (`foliplus/js`, including `.d.ts`): that is the
// surface a type query affects at runtime. Test code keeps `import("...")` for
// isolation (vi.importActual, lazy fixtures) — converting test/js is a separate
// concern and stays out of this guard. `import-boundary` owns the *tier* edge
// rule; this guard owns the *type-query shape* rule, so the two do not overlap.
import { sourceFile } from "./kit/ast.js";
import { walkFiles } from "./kit/sourceScan.js";
import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const REPO = process.cwd();
const PROD_ROOT = join(REPO, "foliplus/js");
const SKIP = new Set(["node_modules", "dist", ".build", "coverage"]);

type Hit = { readonly file: string; readonly line: number };

const repoPathOf = (file: string): string => relative(REPO, file).replaceAll("\\", "/");

/** Every type-query `import("...")` (with or without a `.T` qualifier) in one
 *  source, as (line) hits. A `typeof import("...")` is also an ImportTypeNode,
 *  so both forms surface here. */
const typeQueryHits = (file: string, source: string): Hit[] => {
  const sf = sourceFile(file, source);
  const hits: Hit[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isImportTypeNode(node)) {
      hits.push({
        file,
        line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1,
      });
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return hits;
};

describe("type-query import shape", () => {
  it("scans a non-trivial production tree", () => {
    const files = [...walkFiles(PROD_ROOT, { skip: SKIP, extensions: [".ts"] })];
    // Anti-vacuous: foliplus/js is a real tree, not one small directory.
    expect(files.length).toBeGreaterThan(300);
    expect(files.some(file => file.endsWith(".d.ts"))).toBe(true);
  });

  it("has no type-query import in foliplus/js", () => {
    const files = [...walkFiles(PROD_ROOT, { skip: SKIP, extensions: [".ts"] })];
    const hits = files.flatMap(file =>
      typeQueryHits(repoPathOf(file), readFileSync(file, "utf8")),
    );
    expect(hits).toEqual([]);
  });

  it("turns RED on a type-query import", () => {
    const hits = typeQueryHits("probe.ts", 'type T = import("x.js").A;');
    expect(hits).toEqual([{ file: "probe.ts", line: 1 }]);
    expect(typeQueryHits("probe.ts", "type N = typeof import('x.js');")).toHaveLength(
      1,
    );
  });

  it("leaves a top-level import type alone", () => {
    expect(typeQueryHits("probe.ts", 'import type { A } from "x.js";')).toEqual([]);
    expect(typeQueryHits("probe.ts", 'import type * as NS from "x.js";')).toEqual([]);
  });
});
