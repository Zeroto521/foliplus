// test/js/guard/layer-public-surface — G3 first-party purity: a control that does not own LayerControl may import only the public LayerAPI names from #core/layer/*, or an explicitly admitted internal name.
//
// The public name set is read from the LayerAPI interface, the same surface the
// documentation table pins in layerapi-contract.test.ts (G1). Every other named
// import is a second read of an internal fact and must be listed in
// layer-public-surface.allowlist.json with a reason and a tracking card. The
// admissions are a burn-down list, not a second whitelist: a name that stops
// being imported is stale and fails here, so the file cannot silently grow.
// A real tree scan plus an injected forbidden import prove the guard is live.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { globSync } from "tinyglobby";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const ROOT = resolve(".");
const TYPES = "foliplus/js/core/layer/query/type.ts";
const ALLOWLIST = "test/js/guard/layer-public-surface.allowlist.json";
const CONTROL_ROOT = "foliplus/js/control/";
const OWNER_PREFIX = `${CONTROL_ROOT}LayerControl/`;
const MIN_REASON_LENGTH = 30;
const CARD = /^(?:task-\d+|#\d+)$/;

type Admission = { reason: string; card: string };
type Allowlist = Record<string, Record<string, Admission>>;

const read = (rel: string): string => readFileSync(resolve(ROOT, rel), "utf8");

const parse = (rel: string, src: string): ts.SourceFile =>
  ts.createSourceFile(rel, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);

/** The public surface is the LayerAPI interface itself, not a copied list. */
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
  return names.sort();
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

const thinEntries = (list: Allowlist): string[] =>
  Object.entries(list).flatMap(([file, names]) =>
    Object.entries(names)
      .filter(([, entry]) => entry.reason.trim().length < MIN_REASON_LENGTH)
      .map(([name]) => `${file}: ${name}`),
  );

const uncardedEntries = (list: Allowlist): string[] =>
  Object.entries(list).flatMap(([file, names]) =>
    Object.entries(names)
      .filter(([, entry]) => !CARD.test(entry.card))
      .map(([name]) => `${file}: ${name}`),
  );

describe("layer public surface (G3)", () => {
  const sources = productionSources();
  const imports = coreImports(sources);
  const list = JSON.parse(read(ALLOWLIST)) as Allowlist;
  const publicSet = new Set(publicNames(read(TYPES)));

  it("scans real control modules, not an empty tree", () => {
    expect(sources.size).toBeGreaterThan(50);
    expect(
      [...imports.values()].reduce((n, names) => n + names.length, 0),
    ).toBeGreaterThan(20);
    expect(publicSet.size).toBeGreaterThan(20);
    expect(Object.keys(list).length).toBeGreaterThan(0);
  });

  it("imports only public names or carded admissions", () => {
    expect(violations(imports, list, publicSet)).toEqual([]);
  });

  it("keeps every admission live, reasoned and carded", () => {
    expect(staleEntries(imports, list), "remove or re-point a stale admission").toEqual(
      [],
    );
    expect(thinEntries(list), "each admission needs a real reason").toEqual([]);
    expect(uncardedEntries(list), "each admission needs a card number").toEqual([]);
  });

  it("turns RED on an injected non-owner internal import", () => {
    const injected = new Map(sources);
    const file = `${CONTROL_ROOT}HeatmapControl/injected.ts`;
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
    const file = `${CONTROL_ROOT}ExportControl/renderer/index.ts`;
    shrunk.set(file, (sources.get(file) ?? "").replace(/LayerInfo\b/g, "RemovedInfo"));
    expect(staleEntries(coreImports(shrunk), list)).toContain(`${file}: LayerInfo`);
    expect(staleEntries(imports, list)).toEqual([]);
  });
});
