// test/js/guard/derived-field-write-points — the derived filter/type mirrors on
// LayerInfo keep exactly one funnel each in production code.
//
// `layerInfo.filter` and `layerInfo.type` are committed-value mirrors of
// authoritative stores (filterStore / surface geometry). A second write site
// is a silent divergence: a panel read or a type-filter read then sees a value
// no funnel published. The TypeScript AST is used instead of a regex so a
// plain or compound assignment to a property on a known identifier base
// (`layerInfo.filter = …`, `li.type += …`, with `const li = layerInfo` tracked
// as an alias) is recognised, while comments and code-looking string contents
// are not. Scope limit: destructuring targets, computed keys and writes through
// a non-const alias are NOT covered — assert only what the scan actually sees.
//
// Allowed funnels:
//   filter — commit in domain/filterHost.ts (committed write-through). The
//            init seed in controller.ts used to write it too; it was redundant
//            (reads fall back to the declaration channel) and is gone.
//   type   — domain/count.ts getLayerType (lazy cache) and invalidateType (snapshot refresh)
import { walkFiles } from "./shared/source-scan.js";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const REPO = process.cwd();
const HOST = "foliplus/js/control/LayerControl/domain/filterHost.ts";
const MIRRORS = ["filter", "type"] as const;
type Mirror = (typeof MIRRORS)[number];
type Funnels = { file: string; funnels: string[] };
const ALLOWED: Record<Mirror, Funnels[]> = {
  filter: [{ file: HOST, funnels: ["commit"] }],
  type: [
    {
      file: "foliplus/js/control/LayerControl/domain/count.ts",
      funnels: ["getLayerType", "invalidateType"],
    },
  ],
};

const sourceFile = (src: string, file: string): ts.SourceFile =>
  ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);

/** The named function/method/constructor that lexically contains a node. */
const enclosing = (node: ts.Node, sf: ts.SourceFile): string => {
  let current: ts.Node | undefined = node.parent;
  while (current) {
    if (ts.isConstructorDeclaration(current)) return "constructor";
    if (
      ts.isFunctionDeclaration(current) ||
      ts.isMethodDeclaration(current) ||
      ts.isFunctionExpression(current) ||
      ts.isArrowFunction(current)
    ) {
      return current.name?.getText(sf) ?? "(anonymous)";
    }
    current = current.parent;
  }
  return "(top-level)";
};

interface Site {
  file: string;
  line: number;
  prop: Mirror;
  enclosing: string;
}

/**
 * Collect every write to `layerInfo.<mirror>` / `li.<mirror>` in a tree.
 * Only an identifier base in the recognised set counts: a different object
 * that happens to carry a `filter`/`type` field is unrelated. The assignment
 * operators cover plain and compound writes and the identifier base also
 * covers a destructuring-free alias introduced as `const li = layerInfo`.
 */
const collect = (root: string, dir = "foliplus/js"): Site[] => {
  const hits: Site[] = [];
  for (const file of walkFiles(join(root, dir), { extensions: [".ts"] })) {
    const rel = relative(root, file).replace(/\\/g, "/");
    const sf = sourceFile(readFileSync(file, "utf8"), rel);
    // Track local aliases of a LayerInfo-shaped value (e.g. `const li =
    // layerInfo`) so a write through the alias is still attributed to the
    // mirror rather than silently skipped.
    const aliases = new Set(["layerInfo", "li"]);
    const visit = (node: ts.Node): void => {
      if (
        ts.isVariableDeclaration(node) &&
        ts.isIdentifier(node.name) &&
        node.initializer &&
        ts.isIdentifier(node.initializer) &&
        aliases.has(node.initializer.text)
      ) {
        aliases.add(node.name.text);
      }
      if (
        ts.isBinaryExpression(node) &&
        /^(=|[+\-*/|&^]?=|\*\*=|\?\?=|&&=|\|\|=)$/.test(
          node.operatorToken.getText(sf),
        ) &&
        ts.isPropertyAccessExpression(node.left) &&
        ts.isIdentifier(node.left.expression) &&
        aliases.has(node.left.expression.text) &&
        (MIRRORS as readonly string[]).includes(node.left.name.text)
      ) {
        const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
        hits.push({
          file: rel,
          line: line + 1,
          prop: node.left.name.text as Mirror,
          enclosing: enclosing(node, sf),
        });
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  return hits;
};

// One production scan per root, reused across the invariant assertions.
const productionHits = (root: string): Site[] => {
  const cached = SCAN_CACHE.get(root);
  if (cached) return cached;
  const hits = collect(root);
  SCAN_CACHE.set(root, hits);
  return hits;
};
const SCAN_CACHE = new Map<string, Site[]>();

const format = (sites: Site[]): string =>
  sites.length === 0
    ? "  (none)"
    : sites
        .map(s => `  ${s.file}:${s.line} ${s.enclosing} writes ${s.prop}`)
        .join("\n");

describe("derived filter/type write funnels", () => {
  it("scans the production tree, not an empty walk", () => {
    expect(productionHits(REPO).length, "no mirror writes found").toBeGreaterThan(0);
  }, 60_000); // cache, and the memoised result is reused by the two assertions below. // Parses the whole foliplus/js tree with the TypeScript AST; slow on a cold

  for (const prop of MIRRORS) {
    it(`routes every ${prop} write through its named funnel`, () => {
      const sites = productionHits(REPO).filter(site => site.prop === prop);
      const allowed = ALLOWED[prop];
      const isAllowed = (site: Site): boolean =>
        allowed.some(a => a.file === site.file && a.funnels.includes(site.enclosing));
      const stray = sites.filter(site => !isAllowed(site));
      expect(
        stray,
        `a bare ${prop} mirror write diverged from the funnel:\n${format(stray)}`,
      ).toEqual([]);
      // Every declared funnel must still exist: deleting one must not make the
      // guard silently vacuous (the write could move elsewhere unnoticed).
      for (const owner of allowed) {
        for (const funnel of owner.funnels) {
          expect(
            sites.some(site => site.file === owner.file && site.enclosing === funnel),
            `${prop} funnel ${funnel} in ${owner.file} no longer writes the mirror`,
          ).toBe(true);
        }
      }
    });
  }
});

describe("second mirror write point", () => {
  it("flags a write outside the declared funnel", () => {
    const root = mkdtempSync(join(tmpdir(), "derived-write-second-"));
    try {
      const hostDir = join(root, "foliplus", "js", "control", "LayerControl", "domain");
      const strayDir = join(root, "foliplus", "js", "control", "Y");
      mkdirSync(hostDir, { recursive: true });
      mkdirSync(strayDir, { recursive: true });
      writeFileSync(
        join(hostDir, "filterHost.ts"),
        [
          "function commit(layerInfo: { filter?: unknown }) {",
          "  layerInfo.filter = 1;",
          "}",
          "export { commit };",
        ].join("\n"),
      );
      writeFileSync(
        join(strayDir, "y.ts"),
        ["const li = { filter: 0 };", "li.filter = 2;"].join("\n"),
      );
      const sites = collect(root);
      expect(sites.map(s => `${s.file}:${s.enclosing}`).sort()).toEqual([
        "foliplus/js/control/LayerControl/domain/filterHost.ts:commit",
        "foliplus/js/control/Y/y.ts:(top-level)",
      ]);
      const allowed = ALLOWED.filter;
      const isAllowed = (site: Site): boolean =>
        allowed.some(a => a.file === site.file && a.funnels.includes(site.enclosing));
      expect(sites.filter(s => !isAllowed(s)).map(s => s.file)).toEqual([
        "foliplus/js/control/Y/y.ts",
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("scan semantics", () => {
  it("goes RED for a bare write, including through an alias, and ignores prose/strings", () => {
    const root = mkdtempSync(join(tmpdir(), "derived-write-"));
    try {
      const dir = join(root, "foliplus", "js", "control", "X");
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, "x.ts"),
        [
          "const layerInfo = { filter: 0, type: 0 };",
          "layerInfo.filter = 1;",
          "const li = layerInfo;",
          "li.type = 2;",
          "li.filter += 3;",
          'const note = "layerInfo.filter = 99";',
          "// layerInfo.type = 42;",
        ].join("\n"),
      );
      const hits = collect(root);
      expect(hits.map(h => `${h.prop}@${h.line}`)).toEqual([
        "filter@2",
        "type@4",
        "filter@5",
      ]);
      expect(hits.every(h => h.enclosing === "(top-level)")).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
