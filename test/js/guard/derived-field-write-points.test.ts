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
// Allowed funnels (all inside control/LayerControl/controller.ts):
//   filter — init (author declaration seed) and commitFilter (committed write-through)
//   type   — getLayerType (lazy cache) and invalidateType (snapshot refresh)
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const REPO = process.cwd();
const OWNER = "foliplus/js/control/LayerControl/controller.ts";
const MIRRORS = ["filter", "type"] as const;
type Mirror = (typeof MIRRORS)[number];
const ALLOWED: Record<Mirror, { file: string; funnels: string[] }> = {
  filter: { file: OWNER, funnels: ["init", "commitFilter"] },
  type: { file: OWNER, funnels: ["getLayerType", "invalidateType"] },
};

function* walk(dir: string): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(full);
    else if (/\.ts$/.test(entry.name)) yield full;
  }
}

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
  for (const file of walk(join(root, dir))) {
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
      const stray = sites.filter(
        site => site.file !== allowed.file || !allowed.funnels.includes(site.enclosing),
      );
      expect(
        stray,
        `a bare ${prop} mirror write diverged from the funnel:\n${format(stray)}`,
      ).toEqual([]);
      // Every declared funnel must still exist: deleting one must not make the
      // guard silently vacuous (the write could move elsewhere unnoticed).
      for (const funnel of allowed.funnels) {
        expect(
          sites.some(site => site.file === allowed.file && site.enclosing === funnel),
          `${prop} funnel ${funnel} no longer writes the mirror`,
        ).toBe(true);
      }
    });
  }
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
