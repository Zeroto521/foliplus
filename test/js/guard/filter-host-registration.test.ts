// test/js/guard/filter-host-registration — plugins (first-party included) reach
// filters ONLY through the public LayerAPI filter slot.
//
// v7 removed the public `map.foliplus.filterStore`, the `FilterStoreReader`
// face and the `ensureFilterStore` / `FilterStore` barrel exports. The only
// internal entry is core/layer/internal.ts, and exactly one plugin-side file
// (control/LayerControl/controller.ts, the LayerAPI implementation owner that
// binds the LayerDoc persistence adapter) may import it. Every other control
// imports nothing from the filter runtime, and no control imports the removed
// store names from the public barrel — even if a later change re-adds them.
//
// AST-based so aliasing (`FilterStore as S`), `import type`, namespace
// imports, re-exports and renamed specifiers cannot slip past a text grep.
import { walkFiles } from "./shared/source-scan.js";
import { readFileSync } from "node:fs";
import { relative, resolve, sep } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const JS_ROOT = resolve(ROOT, "foliplus", "js");
const CONTROL_ROOT = resolve(JS_ROOT, "control");
const BARREL = "foliplus/js/core/layer/index.ts";
const GLOBAL_TYPES = "foliplus/js/type/global.d.ts";

const relOf = (file: string) => relative(ROOT, file).split(sep).join("/");
const read = (rel: string) => readFileSync(resolve(ROOT, rel), "utf8");
const parse = (file: string, src: string): ts.SourceFile =>
  ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);

const REMOVED_STORE_NAMES = new Set([
  "ensureFilterStore",
  "FilterStore",
  "FilterStoreReader",
  "ensureFilterRuntime",
  "filterStoreOf",
  "bindFilterPersistence",
]);

const isBarrelSpec = (spec: string): boolean =>
  /(?:^|[/#])core\/layer\/index\.js$/.test(spec);
const isInternalSpec = (spec: string): boolean =>
  /(?:^|[/#])core\/layer\/internal\.js$/.test(spec) ||
  /(?:^|[/#])core\/layer\/runtime\/filter(?:Store|Runtime)\.js$/.test(spec);

type Violation = { file: string; spec: string; name?: string };

/** One reviewed row: file -> exact internal specifier it may import. */
const ALLOWED: ReadonlyArray<{ file: string; spec: string; reason: string }> = [
  {
    file: "foliplus/js/control/LayerControl/controller.ts",
    spec: "#core/layer/internal.js",
    reason:
      "LayerAPI implementation owner: binds the LayerDoc persistence adapter through the single internal entry",
  },
];

const moduleSpecifier = (stmt: ts.Statement): ts.StringLiteral | null => {
  if (
    (ts.isImportDeclaration(stmt) || ts.isExportDeclaration(stmt)) &&
    stmt.moduleSpecifier &&
    ts.isStringLiteral(stmt.moduleSpecifier)
  ) {
    return stmt.moduleSpecifier;
  }
  return null;
};

/** Collect every forbidden import/re-export in one source. */
const violationsIn = (file: string, src: string): Violation[] => {
  const sf = parse(file, src);
  const out: Violation[] = [];
  const namespaceBindings = new Set<string>();
  for (const stmt of sf.statements) {
    const spec = moduleSpecifier(stmt);
    if (!spec) continue;
    const text = spec.text;
    if (ts.isImportDeclaration(stmt)) {
      const clause = stmt.importClause;
      if (!clause) continue;
      if (isInternalSpec(text)) {
        out.push({ file, spec: text });
        continue;
      }
      if (!isBarrelSpec(text)) continue;
      const bindings = clause.namedBindings;
      if (clause.name) {
        // A default import cannot name a removed export; nothing to check.
      }
      if (bindings && ts.isNamespaceImport(bindings)) {
        namespaceBindings.add(bindings.name.text);
      } else if (bindings && ts.isNamedImports(bindings)) {
        for (const el of bindings.elements) {
          const importedName = (el.propertyName ?? el.name).text;
          if (REMOVED_STORE_NAMES.has(importedName)) {
            out.push({ file, spec: text, name: el.name.text });
          }
        }
      }
    } else if (ts.isExportDeclaration(stmt)) {
      if (isInternalSpec(text)) {
        out.push({ file, spec: text });
        continue;
      }
      if (!isBarrelSpec(text)) continue;
      const clause = stmt.exportClause;
      if (clause && ts.isNamedExports(clause)) {
        for (const el of clause.elements) {
          const exportedSourceName = (el.propertyName ?? el.name).text;
          if (REMOVED_STORE_NAMES.has(exportedSourceName)) {
            out.push({ file, spec: text, name: el.name.text });
          }
        }
      } else if (clause && ts.isNamespaceExport(clause)) {
        namespaceBindings.add(clause.name.text);
      }
    }
  }
  // Namespace imports: any property access naming a removed store export.
  if (namespaceBindings.size > 0) {
    const visit = (node: ts.Node): void => {
      if (ts.isPropertyAccessExpression(node)) {
        const base = node.expression;
        if (ts.isIdentifier(base) && namespaceBindings.has(base.text)) {
          if (REMOVED_STORE_NAMES.has(node.name.text)) {
            out.push({ file, spec: "namespace", name: node.name.text });
          }
        }
      } else if (ts.isElementAccessExpression(node)) {
        const base = node.expression;
        const arg = node.argumentExpression;
        if (
          ts.isIdentifier(base) &&
          namespaceBindings.has(base.text) &&
          ts.isStringLiteral(arg) &&
          REMOVED_STORE_NAMES.has(arg.text)
        ) {
          out.push({ file, spec: "namespace", name: arg.text });
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  // Dynamic imports and require() cannot evade the static import scan.
  const visitDynamic = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && node.arguments[0]) {
      const callee = node.expression;
      const dynamicImport = callee.kind === ts.SyntaxKind.ImportKeyword;
      const requireCall = ts.isIdentifier(callee) && callee.text === "require";
      const arg = node.arguments[0];
      if ((dynamicImport || requireCall) && ts.isStringLiteralLike(arg)) {
        const text = arg.text;
        if (isInternalSpec(text)) {
          out.push({ file, spec: text });
        } else if (isBarrelSpec(text)) {
          // A dynamic barrel load returns the module namespace. Catch a
          // destructuring/access of a removed export from that namespace too.
          const parent = node.parent;
          if (
            ts.isVariableDeclaration(parent) &&
            ts.isObjectBindingPattern(parent.name)
          ) {
            for (const el of parent.name.elements) {
              const prop = el.propertyName ?? el.name;
              const importedName =
                ts.isIdentifier(prop) || ts.isStringLiteral(prop) ? prop.text : "";
              if (REMOVED_STORE_NAMES.has(importedName) && ts.isIdentifier(el.name)) {
                out.push({ file, spec: text, name: el.name.text });
              }
            }
          }
        }
      }
    }
    ts.forEachChild(node, visitDynamic);
  };
  visitDynamic(sf);
  return out;
};

const staleRows = (hits: readonly Violation[], allowed: typeof ALLOWED): string[] => {
  return allowed
    .filter(
      row =>
        !hits.some(
          hit =>
            hit.file === row.file && hit.spec === row.spec && hit.name === undefined,
        ),
    )
    .map(row => `${row.file}: stale internal-import allowance`);
};

/** Remove the reviewed internal-entry hits from the raw reference list. */
const forbidden = (hits: readonly Violation[]): Violation[] =>
  hits.filter(
    hit =>
      !ALLOWED.some(
        row => hit.file === row.file && hit.spec === row.spec && hit.name === undefined,
      ),
  );

type SourceMap = Map<string, string>;

const controlSources = (): SourceMap => {
  const out: SourceMap = new Map();
  for (const file of walkFiles(CONTROL_ROOT, { extensions: [".ts"] })) {
    out.set(relOf(file), readFileSync(file, "utf8"));
  }
  return out;
};

const allProductionSources = (): SourceMap => {
  const out: SourceMap = new Map();
  for (const file of walkFiles(JS_ROOT, { extensions: [".ts"] })) {
    out.set(relOf(file), readFileSync(file, "utf8"));
  }
  return out;
};

/** The public barrel exports no internal filter-store symbol. */
const barrelStoreExports = (src: string): string[] => {
  const sf = parse(BARREL, src);
  const out: string[] = [];
  for (const stmt of sf.statements) {
    if (!ts.isExportDeclaration(stmt) || !stmt.exportClause) continue;
    if (ts.isNamedExports(stmt.exportClause)) {
      for (const el of stmt.exportClause.elements) {
        const exported = el.name.text;
        if (REMOVED_STORE_NAMES.has(exported)) out.push(exported);
      }
    }
  }
  return out;
};

/** map.foliplus.filterStore (or bracket/destructure) must not come back. */
const filterStoreMountRefs = (sources: SourceMap): string[] => {
  const out: string[] = [];
  for (const [file, src] of sources) {
    const sf = parse(file, src);
    const visit = (node: ts.Node): void => {
      if (
        ts.isPropertyAccessExpression(node) &&
        node.name.text === "filterStore" &&
        /\bfoliplus\b/.test(node.expression.getText(sf))
      ) {
        out.push(`${file}: foliplus.filterStore reference`);
      } else if (
        ts.isElementAccessExpression(node) &&
        ts.isStringLiteral(node.argumentExpression) &&
        node.argumentExpression.text === "filterStore" &&
        /\bfoliplus\b/.test(node.expression.getText(sf))
      ) {
        out.push(`${file}: foliplus.filterStore reference`);
      } else if (
        ts.isVariableDeclaration(node) &&
        ts.isObjectBindingPattern(node.name) &&
        node.initializer &&
        /\bfoliplus\b/.test(node.initializer.getText(sf)) &&
        node.name.elements.some(
          el => ts.isIdentifier(el.name) && el.name.text === "filterStore",
        )
      ) {
        out.push(`${file}: foliplus.filterStore reference`);
      } else if (
        (ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) &&
        node.name.getText(sf) === "filterStore"
      ) {
        const owner = node.parent;
        if (ts.isObjectLiteralExpression(owner)) {
          if (/\bMAP_API_MOUNTS\b/.test(src.slice(0, node.pos))) {
            out.push(`${file}: filterStore re-added to MAP_API_MOUNTS`);
          } else if (
            ts.isCallExpression(owner.parent) &&
            /\bObject\.assign\b/.test(owner.parent.expression.getText(sf)) &&
            owner.parent.arguments.some(arg => /\bfoliplus\b/.test(arg.getText(sf)))
          ) {
            out.push(`${file}: foliplus.filterStore reference`);
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  return out;
};

/** MapFoliplus must not declare the removed filterStore field again. */
const globalTypeProblems = (src: string): string[] => {
  const sf = parse(GLOBAL_TYPES, src);
  for (const stmt of sf.statements) {
    if (ts.isInterfaceDeclaration(stmt) && stmt.name.text === "MapFoliplus") {
      if (
        stmt.members.some(
          m =>
            (ts.isPropertySignature(m) || ts.isMethodSignature(m)) &&
            ts.isIdentifier(m.name) &&
            m.name.text === "filterStore",
        )
      ) {
        return ["MapFoliplus.filterStore is back"];
      }
    }
  }
  return [];
};

describe("plugins reach filters only through the public LayerAPI slot", () => {
  const controls = controlSources();
  const all = allProductionSources();

  it("scans a non-vacuous control tree with real public barrel imports", () => {
    expect(controls.size).toBeGreaterThan(100);
    const publicImports = [...controls.values()].filter(src => {
      const sf = parse("probe.ts", src);
      return sf.statements.some(stmt => {
        const spec = moduleSpecifier(stmt);
        return spec !== null && isBarrelSpec(spec.text);
      });
    });
    expect(publicImports.length).toBeGreaterThan(50);
    expect(ALLOWED.length).toBeGreaterThan(0);
    for (const row of ALLOWED) {
      expect(row.reason.length).toBeGreaterThan(20);
      expect(existsInTree(row.file)).toBe(true);
    }
  });

  it("keeps every plugin — Heatmap/Measure/LayerControl UI included — off the internal filter store", () => {
    const violations = [...controls].flatMap(([file, src]) => violationsIn(file, src));
    expect(forbidden(violations)).toEqual([]);
  });

  it("keeps the one internal-import allowance exact and non-stale", () => {
    const violations = [...controls].flatMap(([file, src]) => violationsIn(file, src));
    expect(staleRows(violations, ALLOWED)).toEqual([]);
    expect(
      violations.some(
        hit => hit.file === ALLOWED[0].file && hit.spec === ALLOWED[0].spec,
      ),
    ).toBe(true);
    // Stale allowance is RED: an allowance whose file no longer hits is stale.
    expect(staleRows([], ALLOWED)).toEqual(
      ALLOWED.map(row => `${row.file}: stale internal-import allowance`),
    );
  });

  it("turns RED when Heatmap or Measure imports the old store names or the internal entry", () => {
    const heatmap = "foliplus/js/control/HeatmapControl/render/init.ts";
    expect(
      forbidden(
        violationsIn(
          heatmap,
          'import { FILTER_KIND, ensureFilterStore } from "#core/layer/index.js";',
        ),
      ),
    ).toEqual([
      { file: heatmap, spec: "#core/layer/index.js", name: "ensureFilterStore" },
    ]);
    expect(
      forbidden(
        violationsIn(
          heatmap,
          'import type { FilterStore as Store } from "#core/layer/index.js";',
        ),
      ),
    ).toEqual([{ file: heatmap, spec: "#core/layer/index.js", name: "Store" }]);
    const measure = "foliplus/js/control/MeasureControl/manager/index.ts";
    expect(
      forbidden(
        violationsIn(
          measure,
          'import { bindFilterPersistence } from "#core/layer/internal.js";',
        ),
      ),
    ).toEqual([{ file: measure, spec: "#core/layer/internal.js" }]);
    expect(
      violationsIn(
        "foliplus/js/control/HeatmapControl/scan/filter.ts",
        'import * as layer from "#core/layer/index.js";\nconst s = layer.ensureFilterStore;',
      ),
    ).toEqual([
      {
        file: "foliplus/js/control/HeatmapControl/scan/filter.ts",
        spec: "namespace",
        name: "ensureFilterStore",
      },
    ]);
    expect(
      violationsIn(
        "foliplus/js/control/HeatmapControl/scan/filter.ts",
        'import { filterStoreOf } from "#core/layer/runtime/filterStore.js";',
      ),
    ).toHaveLength(1);
    expect(
      violationsIn(
        "foliplus/js/control/HeatmapControl/scan/filter.ts",
        'const internal = await import("#core/layer/internal.js");',
      ),
    ).toEqual([
      {
        file: "foliplus/js/control/HeatmapControl/scan/filter.ts",
        spec: "#core/layer/internal.js",
      },
    ]);
    expect(
      violationsIn(
        "foliplus/js/control/HeatmapControl/scan/filter.ts",
        'const runtime = require("#core/layer/runtime/filterRuntime.js");',
      ),
    ).toEqual([
      {
        file: "foliplus/js/control/HeatmapControl/scan/filter.ts",
        spec: "#core/layer/runtime/filterRuntime.js",
      },
    ]);
    expect(
      violationsIn(
        "foliplus/js/control/HeatmapControl/scan/filter.ts",
        'const { ensureFilterStore } = require("#core/layer/index.js");',
      ),
    ).toEqual([
      {
        file: "foliplus/js/control/HeatmapControl/scan/filter.ts",
        spec: "#core/layer/index.js",
        name: "ensureFilterStore",
      },
    ]);
    expect(
      filterStoreMountRefs(
        new Map([
          [
            "foliplus/js/control/probe.ts",
            "Object.assign(map.foliplus!, { filterStore });",
          ],
        ]),
      ),
    ).toEqual(["foliplus/js/control/probe.ts: foliplus.filterStore reference"]);
    // A re-export from a plugin is caught too.
    expect(
      violationsIn(
        "foliplus/js/control/HeatmapControl/scan/filter.ts",
        'export { ensureFilterStore as go } from "#core/layer/index.js";',
      ),
    ).toHaveLength(1);
    // The allowlisted controller file is still allowed to import the internal entry.
    const allowedHit = violationsIn(
      "foliplus/js/control/LayerControl/controller.ts",
      'import { bindFilterPersistence } from "#core/layer/internal.js";',
    );
    expect(allowedHit).toEqual([
      {
        file: "foliplus/js/control/LayerControl/controller.ts",
        spec: "#core/layer/internal.js",
      },
    ]);
    expect(forbidden(allowedHit)).toEqual([]);
  });

  it("keeps the public barrel free of FilterStore / ensureFilterStore exports", () => {
    const barrel = read(BARREL);
    expect(barrelStoreExports(barrel)).toEqual([]);
    expect(
      barrelStoreExports(
        `${barrel}\nexport { ensureFilterStore } from "./runtime/filterStore.js";\n`,
      ),
    ).toEqual(["ensureFilterStore"]);
    expect(
      barrelStoreExports(
        `${barrel}\nexport type { FilterStore } from "./model/filterSource.js";\n`,
      ),
    ).toEqual(["FilterStore"]);
  });

  it("keeps the public mount and the global namespace free of filterStore", () => {
    expect(filterStoreMountRefs(all)).toEqual([]);
    expect(globalTypeProblems(read(GLOBAL_TYPES))).toEqual([]);
    expect(
      filterStoreMountRefs(
        new Map([
          ["probe.ts", "const r = map.foliplus.filterStore;"],
          ["probe2.ts", "const r = map.foliplus!['filterStore'];"],
        ]),
      ),
    ).toEqual([
      "probe.ts: foliplus.filterStore reference",
      "probe2.ts: foliplus.filterStore reference",
    ]);
    expect(
      globalTypeProblems(
        "interface MapFoliplus {\n  filterStore: FilterStoreReader;\n}\n",
      ),
    ).toEqual(["MapFoliplus.filterStore is back"]);
  });
});

function existsInTree(rel: string): boolean {
  try {
    readFileSync(resolve(ROOT, rel));
    return true;
  } catch {
    return false;
  }
}
