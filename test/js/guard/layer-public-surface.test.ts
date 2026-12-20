// test/js/guard/layer-public-surface — G3 first-party purity: a control that does not own LayerControl may import only public names from #core/layer/*, or an explicitly admitted internal name.
//
// The public name set has two sources: the LayerAPI interface (the same surface
// the documentation table pins in layerapi-contract.test.ts, G1) and the
// documented filter sub-contract table in layer-api.md. A documented filter
// name is public only when it is a real export of a filter-domain module and
// reachable through the #core/layer barrel, so the doc cannot grant public
// status to an arbitrary internal. Every other named import is a second read of
// an internal fact and must be listed in layer-public-surface.allowlist.json
// with a reason and a tracking card. The admissions are a burn-down list, not a
// second whitelist: a name that stops being imported is stale and fails here,
// so the file cannot silently grow. A real tree scan plus injected forbidden
// imports prove the guard is live.
import { type AdmissionMap, admissionEntryProblems } from "./shared/admission.js";
import { consumerDirOf } from "./shared/layerConsumers.js";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { globSync } from "tinyglobby";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const ROOT = resolve(".");
const TYPES = "foliplus/js/core/layer/query/type.ts";
const ALLOWLIST = "test/js/guard/layer-public-surface.allowlist.json";
const DOC = "doc/source/guide/layer-api.md";
const DOC_FILTER_START = "<!-- layer-filter-surface-start -->";
const DOC_FILTER_END = "<!-- layer-filter-surface-end -->";
const BARREL = "foliplus/js/core/layer/index.ts";
/** Modules that own the filter sub-contract. A documented filter name must be a
 *  real export of one of them, so the table cannot name an arbitrary internal. */
const FILTER_MODULES = [
  "foliplus/js/core/layer/runtime/filterStore.ts",
  "foliplus/js/core/layer/model/filterSource.ts",
  "foliplus/js/core/layer/model/filterIntent.ts",
  "foliplus/js/core/layer/model/filterAst.ts",
  "foliplus/js/core/layer/model/persistedFilter.ts",
  "foliplus/js/core/layer/resolve/filterEval.ts",
  "foliplus/js/core/layer/query/public.ts",
];
/** extensions-contract 3.5 names these engine internals explicitly non-public:
 *  a documentation row can never grant them public status. */
const DENIED = ["buildFilterFeatures", "filterLeafSet", "normalizeFilter"];
/** The engine module that owns the DENIED names, so the denied set itself is
 *  stale-checked: a renamed or deleted name cannot silently stop guarding. */
const FILTER_ENGINE = "foliplus/js/core/layer/resolve/filterFeature.ts";
const CONTROL_ROOT = "foliplus/js/control/";
const OWNER_PREFIX = `${CONTROL_ROOT}LayerControl/`;
type Allowlist = AdmissionMap;

const read = (rel: string): string => readFileSync(resolve(ROOT, rel), "utf8");

const parse = (rel: string, src: string): ts.SourceFile =>
  ts.createSourceFile(rel, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);

/** The public surface is the LayerAPI interface plus its exported contract
 *  types, read from the source, not a copied list. */
const publicNames = (src: string): string[] => {
  const sf = parse(TYPES, src);
  const names: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isInterfaceDeclaration(node) && node.name.text === "LayerAPI") {
      for (const member of node.members) {
        const name = member.name?.getText(sf);
        if (name) names.push(name);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  for (const statement of sf.statements) {
    if (
      ts.isExportDeclaration(statement) &&
      statement.exportClause &&
      ts.isNamedExports(statement.exportClause)
    ) {
      for (const element of statement.exportClause.elements) {
        names.push(element.name.text);
      }
    }
  }
  return names.sort();
};

const hasExportModifier = (node: ts.Node): boolean =>
  ts.canHaveModifiers(node) &&
  (ts.getModifiers(node) ?? []).some(
    modifier => modifier.kind === ts.SyntaxKind.ExportKeyword,
  );

/** Names a module exports: export declarations (value, type and re-export
 *  lists) plus exported declarations. The filter modules use explicit lists.
 *  A star re-export is NOT resolved: if a module adopts one, its documented
 *  names report missing (the guard fails closed) rather than silently widening
 *  the set, so the parser must be extended then. */
const exportedNames = (rel: string, src: string): string[] => {
  const sf = parse(rel, src);
  const names = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (ts.isExportDeclaration(node)) {
      const clause = node.exportClause;
      if (clause && ts.isNamedExports(clause)) {
        for (const element of clause.elements) names.add(element.name.text);
      }
    } else if (
      (ts.isFunctionDeclaration(node) ||
        ts.isClassDeclaration(node) ||
        ts.isInterfaceDeclaration(node) ||
        ts.isTypeAliasDeclaration(node) ||
        ts.isEnumDeclaration(node)) &&
      node.name &&
      hasExportModifier(node)
    ) {
      names.add(node.name.text);
    } else if (ts.isVariableStatement(node) && hasExportModifier(node)) {
      for (const declaration of node.declarationList.declarations) {
        if (ts.isIdentifier(declaration.name)) names.add(declaration.name.text);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return [...names].sort();
};

/** The documented filter sub-contract: backticked first cells between its own
 *  markers, so no other Markdown table in the page can leak in. */
const documentedFilterNames = (src: string): string[] => {
  const start = src.indexOf(DOC_FILTER_START);
  const end = src.indexOf(DOC_FILTER_END);
  if (start < 0 || end <= start) return [];
  const rows: string[] = [];
  for (const line of src.slice(start, end).split(/\r?\n/)) {
    const match = /^\s*\|\s*`([^`]+)`\s*\|/.exec(line);
    if (match?.[1]) rows.push(match[1]);
  }
  return rows.sort();
};

const productionSources = (): Map<string, string> => {
  const sources = new Map<string, string>();
  const files = globSync({ cwd: ROOT, patterns: ["foliplus/js/control/**/*.ts"] });
  for (const file of files) {
    const rel = file.replaceAll("\\", "/");
    if (rel.startsWith(OWNER_PREFIX)) continue;
    sources.set(rel, read(rel));
  }
  return sources;
};

/** file → sorted exported names imported from #core/layer/* (alias resolved). */
const coreImports = (sources: Map<string, string>): Map<string, string[]> => {
  const imports = new Map<string, string[]>();
  for (const [rel, src] of sources) {
    const sf = parse(rel, src);
    const names = new Set<string>();
    const visit = (node: ts.Node): void => {
      if (
        ts.isImportDeclaration(node) &&
        ts.isStringLiteral(node.moduleSpecifier) &&
        /^#core\/layer\//.test(node.moduleSpecifier.text) &&
        node.importClause?.namedBindings &&
        ts.isNamedImports(node.importClause.namedBindings)
      ) {
        for (const element of node.importClause.namedBindings.elements) {
          names.add(element.propertyName?.text ?? element.name.text);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
    if (names.size > 0) imports.set(rel, [...names].sort());
  }
  return imports;
};

const admitted = (list: Allowlist, file: string, name: string): boolean =>
  Boolean(list[file]?.[name]);

const violations = (
  imports: Map<string, string[]>,
  list: Allowlist,
  publicSet: ReadonlySet<string>,
): string[] => {
  const hits: string[] = [];
  for (const [file, names] of imports) {
    for (const name of names) {
      if (!publicSet.has(name) && !admitted(list, file, name)) {
        hits.push(`${file}: ${name} is neither public nor admitted`);
      }
    }
  }
  return hits;
};

const staleEntries = (imports: Map<string, string[]>, list: Allowlist): string[] =>
  Object.entries(list).flatMap(([file, names]) =>
    Object.keys(names)
      .filter(name => !imports.get(file)?.includes(name))
      .map(name => `${file}: ${name}`),
  );

/** Thin reasons and malformed cards, through the one admission rule the
 *  consumer-boundary guard also uses. */
const entryProblems = (list: Allowlist): string[] =>
  Object.entries(list).flatMap(([file, names]) =>
    Object.entries(names).flatMap(([name, entry]) =>
      admissionEntryProblems(`${file}: ${name}`, entry),
    ),
  );

/** Admissions whose name has become public: the exemption is obsolete and
 *  must be deleted, not carried as a permanent pass. */
const obsoleteAdmissions = (
  list: Allowlist,
  publicSet: ReadonlySet<string>,
): string[] =>
  Object.entries(list).flatMap(([file, names]) =>
    Object.keys(names)
      .filter(name => publicSet.has(name))
      .map(name => `${file}: ${name}`),
  );

describe("layer public surface (G3)", () => {
  const sources = productionSources();
  const imports = coreImports(sources);
  const list = JSON.parse(read(ALLOWLIST)) as Allowlist;
  const filterExports = new Set(
    FILTER_MODULES.flatMap(rel => exportedNames(rel, read(rel))),
  );
  const barrelExports = new Set(exportedNames(BARREL, read(BARREL)));
  const documentedFilters = documentedFilterNames(read(DOC));
  // Constructive: a documented name enters the public set only after both
  // checks pass, so deleting the doc test cannot leave an unexported name
  // public.
  const filterPublic = documentedFilters.filter(
    name => filterExports.has(name) && barrelExports.has(name),
  );
  const publicSet = new Set([...publicNames(read(TYPES)), ...filterPublic]);

  it("scans real control modules, not an empty tree", () => {
    expect(sources.size).toBeGreaterThan(50);
    expect(
      [...imports.values()].reduce((n, names) => n + names.length, 0),
    ).toBeGreaterThan(20);
    expect(publicSet.size).toBeGreaterThan(20);
    expect(Object.keys(list).length).toBeGreaterThan(0);
  });

  it("documents the filter sub-contract from real filter exports", () => {
    expect(documentedFilters.length).toBeGreaterThan(5);
    expect(new Set(documentedFilters).size).toBe(documentedFilters.length);
    expect(
      documentedFilters.filter(name => !filterExports.has(name)),
      "a documented filter name must be exported by a filter module",
    ).toEqual([]);
    // Controls may only import through the tier barrel, so every documented
    // name must also be reachable there.
    expect(
      documentedFilters.filter(name => !barrelExports.has(name)),
      "a documented filter name must be exported by the barrel",
    ).toEqual([]);
  });

  it("never documents an engine internal that the contract keeps non-public", () => {
    const deniedExports = new Set([
      ...filterExports,
      ...exportedNames(FILTER_ENGINE, read(FILTER_ENGINE)),
    ]);
    expect(
      DENIED.filter(name => !deniedExports.has(name)),
      "a DENIED name must still be a real export, or the denial is stale",
    ).toEqual([]);
    expect(documentedFilters.filter(name => DENIED.includes(name))).toEqual([]);
    const injected = read(DOC).replace(
      DOC_FILTER_START,
      [DOC_FILTER_START, "| `normalizeFilter` | helper | injected |", ""].join("\n"),
    );
    expect(
      documentedFilterNames(injected).filter(name => DENIED.includes(name)),
    ).toEqual(["normalizeFilter"]);
  });

  it("turns RED on a filter row that is not a filter export", () => {
    const injected = read(DOC).replace(
      DOC_FILTER_START,
      [DOC_FILTER_START, "| \`ghostFilterName\` | type | injected |", ""].join("\n"),
    );
    const names = documentedFilterNames(injected);
    expect(names).toContain("ghostFilterName");
    expect(names.filter(name => !filterExports.has(name))).toEqual(["ghostFilterName"]);
  });

  it("imports only public names or carded admissions", () => {
    expect(violations(imports, list, publicSet)).toEqual([]);
  });

  it("keeps every admission live, reasoned and carded", () => {
    expect(staleEntries(imports, list), "remove or re-point a stale admission").toEqual(
      [],
    );
    expect(entryProblems(list), "each admission needs a real reason and card").toEqual(
      [],
    );
  });

  it("turns RED on a thin or malformed admission", () => {
    expect(
      admissionEntryProblems("injected.ts: ghost", {
        reason: "short",
        card: "#1",
      }),
    ).toEqual(["injected.ts: ghost: admission reason is too short"]);
    expect(
      admissionEntryProblems("injected.ts: ghost", {
        reason: "a reason that is comfortably long enough",
        card: "1",
      }),
    ).toEqual(["injected.ts: ghost: admission card is not #<number>"]);
  });

  it("turns RED on an injected non-owner internal import", () => {
    const injected = new Map(sources);
    const file = `${consumerDirOf("HeatmapControl")}/injected.ts`;
    injected.set(
      file,
      'import { internalFact } from "#core/layer/index.js";\nexport const use = internalFact;\n',
    );
    expect(violations(coreImports(injected), list, publicSet)).toContain(
      `${file}: internalFact is neither public nor admitted`,
    );
    expect(violations(imports, list, publicSet)).toEqual([]);
  });

  it("turns RED on a stale admission after the import is removed", () => {
    const shrunk = new Map(sources);
    const file = `${consumerDirOf("ExportControl")}/renderer/index.ts`;
    shrunk.set(
      file,
      (sources.get(file) ?? "").replace(/contentPanesOf\b/g, "RemovedPanes"),
    );
    expect(staleEntries(coreImports(shrunk), list)).toContain(
      `${file}: contentPanesOf`,
    );
    expect(staleEntries(imports, list)).toEqual([]);
  });

  it("keeps no admission whose name is now public", () => {
    expect(obsoleteAdmissions(list, publicSet)).toEqual([]);
    // Teeth: a real public name admitted by hand is reported, not silently kept.
    const injected: Allowlist = {
      ...list,
      "injected.ts": { view: { reason: "probe", card: "#1" } },
    };
    expect(obsoleteAdmissions(injected, publicSet)).toEqual(["injected.ts: view"]);
  });
});
