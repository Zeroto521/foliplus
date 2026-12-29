// test/js/guard/model-type-face — the model type face is used, or it is not a face.
//
// Tree guard, not a script module: registered under GUARD_TREE_SUBJECTS.
// model/type.ts is the model tier's type home: the registry record's
// runtime-facing shape, the filter and order families, and the kind/dim-key
// vocabulary types. Every name it exports should be part of the model face a
// consumer can read — a type with fewer than two production consumers that is
// not referenced by another type in type.ts and is not allowlisted is a
// barely-used export, which is the same drift dead-barrel-export polices at the
// tier edge but one hop earlier (a model type is not "used" just because the
// barrel forwards it).
//
// Consumer counting is AST-based so aliasing (`Foo as Bar`), `import type`,
// multi-line import lists and re-export forwarding in another module are all
// read from the real bindings, not from a regex on the import line. type.ts
// itself and the tier barrel are excluded (a type's own module and the
// forwarding edge are not consumers). Comments never count: the parser only
// sees code.
//
// A second face is banned outright: runtime/type.ts must never re-export a
// model type. A model shape read through the runtime barrel is the upward
// dependency the model/type and runtime/type headers explicitly disown, so the
// guard also pins that split.
import { sourceFile } from "./kit/ast.js";
import { productionSources } from "./kit/sourceScan.js";
import { readFileSync } from "node:fs";
import { posix } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const TYPE_FILE = "foliplus/js/core/layer/model/type.ts";
const RUNTIME_TYPE = "foliplus/js/core/layer/runtime/type.ts";
const BARREL = "foliplus/js/core/layer/index.ts";
const MODEL_TYPE_MODULE = "core/layer/model/type.js";
const MIN_CONSUMERS = 2;

const typeSrc = readFileSync(TYPE_FILE, "utf8");

/** Names in a local `export type { ... };` block, via the AST. A re-export
 *  (`export type { X } from "..."`) has a module specifier and is not part of
 *  type.ts's own face, so it is not collected. */
const exportedTypeNames = (src: string): string[] => {
  const sf = sourceFile(TYPE_FILE, src);
  const names: string[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier === undefined &&
      node.exportClause &&
      ts.isNamedExports(node.exportClause)
    ) {
      for (const element of node.exportClause.elements) {
        names.push(element.name.text);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return names.sort();
};

/** Whether an import specifier resolves to `core/layer/model/type.js`.
 *  Relative specifiers are resolved against the importing file's directory;
 *  the `#core/...` alias resolves against the module root. */
const resolvesToModelType = (file: string, specifier: string): boolean => {
  if (specifier.startsWith("#")) {
    return specifier.endsWith(MODEL_TYPE_MODULE);
  }
  if (!specifier.startsWith(".")) return false;
  const dir = posix.dirname(file.replace(/^foliplus\/js\//, ""));
  return (
    posix.normalize(posix.join(dir, specifier)) === MODEL_TYPE_MODULE ||
    posix.normalize(posix.join(dir, specifier)) === MODEL_TYPE_MODULE.replace(".js", "")
  );
};

/** Every production file that imports a name from model/type.js, keyed by the
 *  imported name. The original binding is read (`propertyName` when aliased),
 *  so `FilterStore as Store` counts as a FilterStore consumer. */
const modelTypeConsumers = (
  sources: ReadonlyMap<string, string>,
): Map<string, Set<string>> => {
  const consumers = new Map<string, Set<string>>();
  for (const [file, src] of sources) {
    if (file === TYPE_FILE || file === BARREL) continue;
    const sf = sourceFile(file, src);
    const visit = (node: ts.Node): void => {
      if (ts.isImportDeclaration(node)) {
        const specifier = node.moduleSpecifier;
        if (
          specifier &&
          ts.isStringLiteral(specifier) &&
          resolvesToModelType(file, specifier.text)
        ) {
          const clause = node.importClause;
          if (clause?.namedBindings && ts.isNamedImports(clause.namedBindings)) {
            for (const element of clause.namedBindings.elements) {
              const name = element.propertyName?.text ?? element.name.text;
              if (!consumers.has(name)) consumers.set(name, new Set());
              consumers.get(name)!.add(file);
            }
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  return consumers;
};

/** Whether a name appears as a dependency inside type.ts's own declarations —
 *  an identifier outside its own declaration and outside the export block. A
 *  type that supports another type here (LayerStylePatch via
 *  DelegatedStylePatch, FillAuthor via LayerRecord) is part of the face even
 *  when few files import it directly. The export block is skipped so an export
 *  element is never mistaken for a use. */
const referencedInType = (name: string, src: string): boolean => {
  const sf = sourceFile(TYPE_FILE, src);
  let found = false;
  const visit = (node: ts.Node): void => {
    if (ts.isExportDeclaration(node) && node.moduleSpecifier === undefined) return;
    if (
      (ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)) &&
      node.name.text === name
    ) {
      // Skip the declared name; visit the body so a self-referencing type still
      // counts as used (OrderNode children).
      ts.forEachChild(node, child => {
        if (child !== node.name) visit(child);
      });
      return;
    }
    if (ts.isIdentifier(node) && node.text === name) {
      found = true;
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return found;
};

/** Names runtime/type.ts re-exports from model/type.js. The re-export is the
 *  upward hop; reading a model type through the runtime barrel is banned. */
const modelReExports = (src: string): string[] => {
  const sf = sourceFile(RUNTIME_TYPE, src);
  const names: string[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier) &&
      resolvesToModelType(RUNTIME_TYPE, node.moduleSpecifier.text) &&
      node.exportClause &&
      ts.isNamedExports(node.exportClause)
    ) {
      for (const element of node.exportClause.elements) {
        names.push(element.name.text);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return names.sort();
};

/** Exported model types that are neither consumed by two production files nor
 *  referenced inside type.ts nor allowlisted. Each problem names the type to
 *  fix, so a RED run points at the export rather than at the guard. */
const typeFaceProblems = (
  src: string,
  consumers: Map<string, Set<string>>,
  allowlist: Record<string, { reason: string }>,
): string[] => {
  const problems: string[] = [];
  for (const name of exportedTypeNames(src)) {
    const count = (consumers.get(name) ?? new Set()).size;
    if (count >= MIN_CONSUMERS) continue;
    if (referencedInType(name, src)) continue;
    if (allowlist[name]) continue;
    problems.push(
      `${name}: exported from model/type.ts but imported by ${count} production file(s), not referenced inside type.ts, and not allowlisted; give it a second consumer, reference it here, or add a reviewed allowlist entry`,
    );
  }
  return problems;
};

/** Types with fewer than two direct model/type.js consumers that are still a
 *  legitimate face. Each is a decision on record: a stale entry (name no longer
 *  exported) is red, and a reason is required. */
const ALLOWLIST: Record<string, { reason: string }> = {
  FilterKind: {
    reason:
      "the filter-kind vocabulary type (element type of the filter AST family), consumed by the resolve evaluator; the filter-kind vocabulary is a model fact owned here",
  },
  FilterStore: {
    reason:
      "the filter-store host contract, consumed and re-exported by the runtime filterStore module; deliberately not a barrel export (index.ts:284 comment)",
  },
  LayerDeclaration: {
    reason:
      "public layer-declaration type re-exported through the tier barrel and consumed by LayerControl controller/persistence via the barrel; direct consumers are one model module plus the barrel consumers",
  },
  LayerDimKey: {
    reason:
      "public dimension-key vocabulary type re-exported through the tier barrel and consumed by LayerControl via the barrel (key: LayerDimKey); zero direct model/type.js consumers by design",
  },
};

describe("model type face", () => {
  it("every exported model type is genuinely used or allowlisted", () => {
    const consumers = modelTypeConsumers(productionSources(ROOT));
    expect(typeFaceProblems(typeSrc, consumers, ALLOWLIST)).toEqual([]);
  });

  it("turns RED when a single-consumer type is added to the export block", () => {
    // The export block is the last `};` in the file; append before it. A regex
    // replace would fight the CRLF line endings Windows checks out.
    const closer = typeSrc.lastIndexOf("};");
    expect(closer).toBeGreaterThan(0);
    const injected = typeSrc.slice(0, closer) + "  FakeSingleConsumer,\n};";
    expect(injected).not.toBe(typeSrc);
    const consumers = new Map(modelTypeConsumers(productionSources(ROOT)));
    consumers.set("FakeSingleConsumer", new Set(["foliplus/js/core/layer/model/x.ts"]));
    const problems = typeFaceProblems(injected, consumers, ALLOWLIST);
    expect(problems.some(problem => problem.startsWith("FakeSingleConsumer"))).toBe(
      true,
    );
  });

  it("allowlist entries carry a reason and still exist", () => {
    const names = exportedTypeNames(typeSrc);
    for (const [name, entry] of Object.entries(ALLOWLIST)) {
      expect(entry.reason.trim().length).toBeGreaterThan(0);
      expect(names).toContain(name);
    }
  });

  it("runtime/type.ts never re-exports a model type", () => {
    expect(modelReExports(readFileSync(RUNTIME_TYPE, "utf8"))).toEqual([]);
  });

  it("turns RED when runtime/type.ts re-exports a model type", () => {
    const injected =
      readFileSync(RUNTIME_TYPE, "utf8") +
      '\nexport type { PaneRole } from "../model/type.js";\n';
    expect(modelReExports(injected)).toEqual(["PaneRole"]);
  });
});
