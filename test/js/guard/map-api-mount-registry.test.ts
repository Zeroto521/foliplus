// test/js/guard/map-api-mount-registry — every `map.foliplus` mount is a
// classified, single-owner face.
//
// R1: MAP_API_MOUNTS is the exact, reviewed table (field + owners + face +
//     reason + optional doc pointer), parsed with the TypeScript AST.
// R2: PUBLIC_READ faces expose only pure reads/subscriptions — no mutating
//     verb member and no void-returning member — resolved through imports.
// R3: PUBLIC_ACTION faces point at a real guide heading anchor.
// R4: internal managers (modes, interaction) and the retired filterStore are
//     NOT mounted on map.foliplus, not declared on MapFoliplus, and never
//     reached through map.foliplus from any production module (AST + aliases).
// R5: every registered public field really mounts through mountMapApi.
// R6: direct writes to a registered field only exist behind the helper.
import { walkFiles } from "./shared/source-scan.js";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join, posix, relative, resolve, sep } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const REPO_ROOT = process.cwd();
const JS_ROOT = resolve(REPO_ROOT, "foliplus", "js");
const MAP_API_REL = "foliplus/js/core/mapApi.ts";
const GLOBAL_TYPES = "foliplus/js/type/global.d.ts";
const GLOBAL_REGISTRY = "script/build/scan-registry.mjs";

const relOf = (file: string) => relative(REPO_ROOT, file).split(sep).join("/");
const read = (rel: string) => readFileSync(join(REPO_ROOT, rel), "utf8");

type Entry = {
  field: string;
  owners: string[];
  face: string;
  reason: string;
  doc?: string;
};

const parse = (file: string, src: string): ts.SourceFile =>
  ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);

/** R1 parser: read MAP_API_MOUNTS structurally (layout/formatting independent). */
const parseRegistry = (src: string): Entry[] => {
  const sf = parse(MAP_API_REL, src);
  let array: ts.ArrayLiteralExpression | null = null;
  const visit = (node: ts.Node): void => {
    if (array) return;
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === "MAP_API_MOUNTS" &&
      node.initializer
    ) {
      let init: ts.Expression = node.initializer;
      while (ts.isAsExpression(init) || ts.isSatisfiesExpression(init)) {
        init = init.expression;
      }
      if (ts.isArrayLiteralExpression(init)) array = init;
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  if (!array) return [];
  const entries: Entry[] = [];
  for (const element of (array as ts.ArrayLiteralExpression).elements) {
    if (!ts.isObjectLiteralExpression(element)) continue;
    const entry: Partial<Entry> = {};
    for (const prop of element.properties) {
      if (!ts.isPropertyAssignment(prop) || !prop.name) continue;
      const key =
        ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name)
          ? prop.name.text
          : prop.name.getText(sf);
      if (key === "field" || key === "face" || key === "reason" || key === "doc") {
        if (
          ts.isStringLiteral(prop.initializer) ||
          ts.isNoSubstitutionTemplateLiteral(prop.initializer)
        ) {
          entry[key] = prop.initializer.text;
        }
      } else if (key === "owners" && ts.isArrayLiteralExpression(prop.initializer)) {
        entry.owners = prop.initializer.elements
          .filter(ts.isStringLiteral)
          .map(lit => lit.text);
      }
    }
    if (typeof entry.field === "string") entries.push(entry as Entry);
  }
  return entries;
};

const FACE_VALUES = new Set(["CONTRACT", "PUBLIC_READ", "PUBLIC_ACTION", "DATA"]);

/** R7 parser: read the HostInjectedField union structurally, like
 *  MAP_API_MOUNTS. It is a type, not a value: the classification is
 *  compile-time only and must add no runtime code. */
const parseHostInjected = (src: string): string[] => {
  const sf = parse(MAP_API_REL, src);
  const names: string[] = [];
  const collect = (type: ts.TypeNode): void => {
    if (ts.isUnionTypeNode(type)) {
      for (const member of type.types) collect(member);
    } else if (ts.isLiteralTypeNode(type) && ts.isStringLiteral(type.literal)) {
      names.push(type.literal.text);
    }
  };
  const visit = (node: ts.Node): void => {
    if (ts.isTypeAliasDeclaration(node) && node.name.text === "HostInjectedField") {
      collect(node.type);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return names;
};

/** Member names declared by one (possibly merged) interface in a .d.ts source. */
const interfaceMembers = (file: string, src: string, name: string): string[] => {
  const sf = parse(file, src);
  const members: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isInterfaceDeclaration(node) && node.name.text === name) {
      for (const member of node.members) {
        if (
          (ts.isPropertySignature(member) || ts.isMethodSignature(member)) &&
          (ts.isIdentifier(member.name) || ts.isStringLiteral(member.name))
        ) {
          members.push(member.name.text);
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return members;
};

/** R7: MapFoliplus's members must be exactly the mount table plus the
 *  explicitly host-injected ones, each declared once. */
const memberProblems = (
  mounted: readonly string[],
  hostInjected: readonly string[],
  declared: readonly string[],
): string[] => {
  const problems: string[] = [];
  const expected = new Set([...mounted, ...hostInjected]);
  for (const name of declared) {
    if (!expected.has(name)) {
      problems.push(
        `${name}: declared on MapFoliplus but neither mounted nor host-injected`,
      );
    }
  }
  for (const name of expected) {
    if (!declared.includes(name)) {
      problems.push(`${name}: classified but not declared on MapFoliplus`);
    }
  }
  const seen = new Set<string>();
  for (const name of declared) {
    if (seen.has(name)) problems.push(`${name}: declared twice on MapFoliplus`);
    seen.add(name);
  }
  return problems;
};

/** Every `window.foliplus.<member>` the registry generator seeds or registers,
 *  read from its source (the generated artifact is not checked in). */
const seededGlobalMembers = (src: string): string[] => {
  const names = new Set<string>();
  // (?!\{) skips template interpolations like window.foliplus.${target}.
  for (const m of src.matchAll(/window\.foliplus\.([A-Za-z_$][\w$]*)(?!\{)/g)) {
    names.add(m[1]);
  }
  return [...names].sort();
};

/** R7: every member the registry writes must be declared on Foliplus. */
const globalMemberProblems = (
  declared: readonly string[],
  seeded: readonly string[],
): string[] =>
  seeded
    .filter(name => !declared.includes(name))
    .map(name => `${name}: seeded by the registry but not declared on Foliplus`);

/** Public-face fields that must never be mounted or reachable via foliplus. */
const FORBIDDEN_PUBLIC_FIELDS = ["modes", "interaction", "filterStore"] as const;

/** R1 face rules. */
const faceProblems = (entries: ReadonlyArray<Entry>): string[] => {
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    if (!FACE_VALUES.has(entry.face)) {
      problems.push(`${entry.field}: unknown face ${entry.face}`);
    }
    if (seen.has(entry.field)) problems.push(`${entry.field}: duplicate mount`);
    seen.add(entry.field);
    if (!entry.reason.trim()) problems.push(`${entry.field}: face without a reason`);
    if (entry.owners.length === 0) {
      problems.push(`${entry.field}: face without an owner`);
    }
    if (entry.face === "PUBLIC_ACTION" && !entry.doc) {
      problems.push(`${entry.field}: PUBLIC_ACTION without a doc pointer`);
    }
  }
  return problems;
};

type Member = { name: string; returnType: string };

const MUTATING_MEMBER =
  /^(?:set|register|unregister|reset|clear|emit|publish|drop|restore|revalidate|release|destroy|handle|update|add|remove|delete|toggle|mount|unmount)(?:[A-Z_]|$)/;

/** R2 read-face closure rules over the resolved member list. */
const readFaceProblems = (field: string, members: readonly Member[]): string[] => {
  if (members.length === 0) {
    return [`${field}: PUBLIC_READ face resolved to no members`];
  }
  const problems: string[] = [];
  for (const member of members) {
    if (MUTATING_MEMBER.test(member.name)) {
      problems.push(`${field}.${member.name}: mutating member on a PUBLIC_READ face`);
    }
    if (/^\s*void\s*$/.test(member.returnType)) {
      problems.push(
        `${field}.${member.name}: void-returning member on a PUBLIC_READ face`,
      );
    }
  }
  return problems;
};

/** R4: internal managers must not be mounted, declared on MapFoliplus, or
 *  reached through any foliplus alias. AST walk catches optional chains,
 *  bracket access, destructuring and local aliases of map.foliplus. */
const forbiddenPublicProblems = (
  entries: ReadonlyArray<Entry>,
  sources: Readonly<Record<string, string>>,
  globalSrc: string,
): string[] => {
  const problems: string[] = [];
  const fieldSet = new Set<string>(FORBIDDEN_PUBLIC_FIELDS);
  for (const entry of entries) {
    if (fieldSet.has(entry.field) || entry.face === "FIRST_PARTY_INTERNAL") {
      problems.push(
        `${entry.field}: internal manager must not be mounted on map.foliplus`,
      );
    }
  }
  const globalSf = parse(GLOBAL_TYPES, globalSrc);
  const globalVisit = (node: ts.Node): void => {
    if (ts.isInterfaceDeclaration(node) && node.name.text === "MapFoliplus") {
      for (const member of node.members) {
        if (
          ts.isPropertySignature(member) &&
          ts.isIdentifier(member.name) &&
          fieldSet.has(member.name.text)
        ) {
          problems.push(`${member.name.text}: undeclared on MapFoliplus`);
        }
      }
    }
    ts.forEachChild(node, globalVisit);
  };
  globalVisit(globalSf);
  for (const [rel, src] of Object.entries(sources)) {
    const sf = parse(rel, src);
    const hits = new Map<string, number>();
    const aliases = new Set<string>();
    const bump = (field: string): void => {
      hits.set(field, (hits.get(field) ?? 0) + 1);
    };
    const receiverIsFoliplus = (expr: ts.Expression): boolean => {
      if (/\bfoliplus\b/.test(expr.getText(sf))) return true;
      if (ts.isIdentifier(expr) && aliases.has(expr.text)) return true;
      return false;
    };
    const visit = (node: ts.Node): void => {
      if (
        ts.isVariableDeclaration(node) &&
        ts.isIdentifier(node.name) &&
        node.initializer &&
        receiverIsFoliplus(node.initializer)
      ) {
        aliases.add(node.name.text);
      }
      if (ts.isCallExpression(node)) {
        const callee = node.expression;
        let calleeName = "";
        if (ts.isIdentifier(callee)) calleeName = callee.text;
        else if (
          ts.isPropertyAccessExpression(callee) &&
          ts.isIdentifier(callee.name)
        ) {
          calleeName = callee.name.text;
        }
        if (calleeName === "mountMapApi" || calleeName === "unmountMapApi") {
          const fieldArg = node.arguments[1];
          if (fieldArg && ts.isStringLiteral(fieldArg) && fieldSet.has(fieldArg.text)) {
            bump(fieldArg.text);
          }
        }
      } else if (ts.isPropertyAccessExpression(node)) {
        const name = node.name.text;
        if (fieldSet.has(name) && receiverIsFoliplus(node.expression)) bump(name);
      } else if (ts.isElementAccessExpression(node)) {
        const arg = node.argumentExpression;
        if (
          ts.isStringLiteral(arg) &&
          fieldSet.has(arg.text) &&
          receiverIsFoliplus(node.expression)
        ) {
          bump(arg.text);
        }
      } else if (
        ts.isVariableDeclaration(node) &&
        ts.isObjectBindingPattern(node.name)
      ) {
        if (node.initializer && receiverIsFoliplus(node.initializer)) {
          for (const el of node.name.elements) {
            const name = el.propertyName ?? el.name;
            const text =
              ts.isIdentifier(name) || ts.isStringLiteral(name) ? name.text : "";
            if (fieldSet.has(text)) bump(text);
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
    for (const [field, count] of hits) {
      problems.push(`${rel}: ${count} use(s) of forbidden public field ${field}`);
    }
  }
  return problems;
};

/** Resolve the public type closure for one MapFoliplus field. */
const typeResolver = (allSources: ReadonlyMap<string, string>) => {
  const cache = new Map<string, ts.SourceFile>();
  const sourceOf = (rel: string): ts.SourceFile => {
    let sf = cache.get(rel);
    if (!sf) {
      const text =
        allSources.get(rel) ?? (existsSync(join(REPO_ROOT, rel)) ? read(rel) : "");
      sf = parse(rel, text);
      cache.set(rel, sf);
    }
    return sf;
  };
  const moduleFile = (fromRel: string, spec: string): string | null => {
    let base: string;
    if (spec.startsWith("#core/")) {
      base = `foliplus/js/core/${spec.slice("#core/".length)}`;
    } else if (spec.startsWith(".")) {
      base = posix.normalize(posix.join(posix.dirname(fromRel), spec));
    } else return null;
    const tsRel = base.replace(/\.js$/, ".ts");
    return allSources.has(tsRel) ? tsRel : null;
  };
  const importBinding = (
    rel: string,
    localName: string,
  ): { file: string; name: string } | null => {
    const sf = sourceOf(rel);
    for (const stmt of sf.statements) {
      if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier)) {
        continue;
      }
      const clause = stmt.importClause;
      if (!clause) continue;
      const moduleFileRel = moduleFile(rel, stmt.moduleSpecifier.text);
      if (!moduleFileRel) continue;
      if (clause.name?.text === localName) {
        return { file: moduleFileRel, name: "default" };
      }
      if (clause.namedBindings && ts.isNamedImports(clause.namedBindings)) {
        for (const el of clause.namedBindings.elements) {
          if (el.name.text === localName) {
            return { file: moduleFileRel, name: (el.propertyName ?? el.name).text };
          }
        }
      }
    }
    return null;
  };
  const exportBinding = (
    rel: string,
    exportedName: string,
  ): { file: string; name: string } | null => {
    const sf = sourceOf(rel);
    for (const stmt of sf.statements) {
      if (
        ts.isExportDeclaration(stmt) &&
        stmt.moduleSpecifier &&
        ts.isStringLiteral(stmt.moduleSpecifier)
      ) {
        const target = moduleFile(rel, stmt.moduleSpecifier.text);
        if (!target) continue;
        if (!stmt.exportClause) {
          return { file: target, name: exportedName };
        }
        if (ts.isNamedExports(stmt.exportClause)) {
          for (const el of stmt.exportClause.elements) {
            if (el.name.text === exportedName) {
              return { file: target, name: (el.propertyName ?? el.name).text };
            }
          }
        }
      }
    }
    return null;
  };
  const membersFrom = (
    members: ts.NodeArray<ts.TypeElement>,
    sf: ts.SourceFile,
  ): Member[] => {
    const out: Member[] = [];
    for (const member of members) {
      if (ts.isPropertySignature(member) || ts.isMethodSignature(member)) {
        const name =
          ts.isIdentifier(member.name) || ts.isStringLiteral(member.name)
            ? member.name.text
            : member.name.getText(sf);
        let returnType = "unknown";
        if (member.type) returnType = member.type.getText(sf);
        else if (ts.isMethodSignature(member)) returnType = "void";
        out.push({ name, returnType });
      }
    }
    return out;
  };
  const membersOf = (rel: string, typeName: string, depth = 0): Member[] | null => {
    if (depth > 12) return null;
    const sf = sourceOf(rel);
    for (const stmt of sf.statements) {
      if (ts.isInterfaceDeclaration(stmt) && stmt.name.text === typeName) {
        return membersFrom(stmt.members, sf);
      }
      if (ts.isTypeAliasDeclaration(stmt) && stmt.name.text === typeName) {
        if (ts.isTypeLiteralNode(stmt.type)) return membersFrom(stmt.type.members, sf);
        if (ts.isTypeReferenceNode(stmt.type)) {
          return resolveType(rel, stmt.type.typeName.getText(sf), depth + 1);
        }
        return null;
      }
    }
    const imported = importBinding(rel, typeName);
    if (imported) return membersOf(imported.file, imported.name, depth + 1);
    const exported = exportBinding(rel, typeName);
    if (exported) return membersOf(exported.file, exported.name, depth + 1);
    return null;
  };
  const resolveType = (rel: string, typeText: string, depth = 0): Member[] | null => {
    const trimmed = typeText.trim();
    const ident = /^([A-Za-z_$][\w$]*)$/.exec(trimmed);
    if (ident) return membersOf(rel, ident[1], depth + 1);
    const qualified = trimmed.match(/^([A-Za-z_$][\w$]*)\.([A-Za-z_$][\w$]*)$/);
    if (qualified) {
      // Namespace-qualified type: follow the import of the namespace owner.
      const imported = importBinding(rel, qualified[1]);
      if (imported) return membersOf(imported.file, qualified[2], depth + 1);
    }
    const sf = sourceOf(rel);
    void sf;
    return null;
  };
  return { resolveType, sourceOf };
};

/** R3: a PUBLIC_ACTION doc pointer must exist and its anchor must be a heading. */
const docProblems = (entries: ReadonlyArray<Entry>): string[] => {
  const problems: string[] = [];
  const slug = (heading: string): string =>
    heading
      .trim()
      .toLowerCase()
      .replace(/[`*_~]/g, "")
      .replace(/[^a-z0-9\s-]/g, "")
      .replace(/\s+/g, "-")
      .replace(/-+/g, "-");
  for (const entry of entries) {
    if (entry.face !== "PUBLIC_ACTION") continue;
    if (!entry.doc) {
      problems.push(`${entry.field}: PUBLIC_ACTION without a doc pointer`);
      continue;
    }
    const match = /^(doc\/source\/guide\/[a-z0-9-]+\.md)#([a-z0-9-]+)$/.exec(entry.doc);
    if (!match) {
      problems.push(`${entry.field}: malformed doc pointer ${entry.doc}`);
      continue;
    }
    const file = join(REPO_ROOT, match[1]);
    if (!existsSync(file) || !statSync(file).isFile()) {
      problems.push(`${entry.field}: doc file missing ${match[1]}`);
      continue;
    }
    const headings = [...read(match[1]).matchAll(/^#{1,6}\s+(.+)$/gm)].map(m =>
      slug(m[1]),
    );
    if (!headings.includes(match[2])) {
      problems.push(`${entry.field}: doc anchor #${match[2]} not found in ${match[1]}`);
    }
  }
  return problems;
};

const DIRECT_WRITE =
  /\b(?:api|map\.foliplus!?)\.([A-Za-z_$][\w$]*)\s*(?:\?\?=|=)(?![=>])/g;
const HELPER_CALL =
  /\b(?:mountMapApi|unmountMapApi)\(\s*[^,]+,\s*"([A-Za-z_$][\w$]*)"/g;

const unregisteredIn = (src: string, fields: Set<string>): string[] =>
  [...src.matchAll(DIRECT_WRITE), ...src.matchAll(HELPER_CALL)]
    .map(m => m[1])
    .filter(field => !fields.has(field));

const callsIn = (src: string, field: string): number =>
  [...src.matchAll(HELPER_CALL)].filter(m => m[1] === field).length;

const productionSources = (): Map<string, string> => {
  const out = new Map<string, string>();
  for (const file of walkFiles(JS_ROOT, { extensions: [".ts"] })) {
    out.set(relOf(file), readFileSync(file, "utf8"));
  }
  return out;
};

describe("mapApi mount registry", () => {
  const registry = parseRegistry(read(MAP_API_REL));
  const fields = new Set(registry.map(e => e.field));

  it("declares every namespace field with its owning modules (R1/R5)", () => {
    expect(registry.map(e => ({ field: e.field, owners: e.owners }))).toEqual([
      {
        field: "LayerAPI",
        owners: ["core/layer/api.ts", "control/LayerControl/ui/lifecycle.ts"],
      },
      { field: "hint", owners: ["core/overlay/hint.ts"] },
      { field: "events", owners: ["core/event/eventBus.ts"] },
      { field: "registerOwner", owners: ["core/controlIdentity.ts"] },
      { field: "geocodeProvider", owners: ["control/SearchControl/index.ts"] },
    ]);
    // v7 removed the public store object entirely.
    expect(fields.has("filterStore")).toBe(false);
    expect(fields.has("modes")).toBe(false);
    expect(fields.has("interaction")).toBe(false);
  });

  it("classifies every mount's public face (R1)", () => {
    expect(registry.length, "the mount table must not be empty").toBeGreaterThan(0);
    expect(faceProblems(registry)).toEqual([]);
    // The classification is a decision, not a default: pin the reviewed faces.
    expect(registry.map(e => [e.field, e.face])).toEqual([
      ["LayerAPI", "CONTRACT"],
      ["hint", "PUBLIC_ACTION"],
      ["events", "PUBLIC_READ"],
      ["registerOwner", "PUBLIC_ACTION"],
      ["geocodeProvider", "DATA"],
    ]);
  });

  it("keeps every PUBLIC_READ declaration free of mutating or void members (R2)", () => {
    const sources = productionSources();
    const resolver = typeResolver(sources);
    const globalSf = resolver.sourceOf(GLOBAL_TYPES);
    let mapFoliplus: ts.InterfaceDeclaration | undefined;
    const findMapFoliplus = (node: ts.Node): void => {
      if (ts.isInterfaceDeclaration(node) && node.name.text === "MapFoliplus") {
        mapFoliplus = node;
      }
      ts.forEachChild(node, findMapFoliplus);
    };
    findMapFoliplus(globalSf);
    expect(mapFoliplus, "MapFoliplus declaration exists").toBeDefined();
    const problems: string[] = [];
    for (const entry of registry.filter(e => e.face === "PUBLIC_READ")) {
      const field = mapFoliplus!.members.find(
        (m): m is ts.PropertySignature =>
          ts.isPropertySignature(m) &&
          ts.isIdentifier(m.name) &&
          m.name.text === entry.field,
      );
      expect(field, `${entry.field} is declared on MapFoliplus`).toBeDefined();
      const typeText = field!.type?.getText(globalSf) ?? "";
      const members = resolver.resolveType(GLOBAL_TYPES, typeText);
      if (!members) {
        problems.push(`${entry.field}: cannot resolve PUBLIC_READ type ${typeText}`);
        continue;
      }
      problems.push(...readFaceProblems(entry.field, members));
    }
    expect(problems).toEqual([]);
  });

  it("turns RED on a PUBLIC_READ façade that grows emit/setMode or a void member (R2)", () => {
    expect(
      readFaceProblems("events", [
        { name: "on", returnType: 'EventBus["on"]' },
        { name: "emit", returnType: "void" },
        { name: "setMode", returnType: "boolean" },
      ]),
    ).toEqual([
      "events.emit: mutating member on a PUBLIC_READ face",
      "events.emit: void-returning member on a PUBLIC_READ face",
      "events.setMode: mutating member on a PUBLIC_READ face",
    ]);
    expect(readFaceProblems("events", [])).toEqual([
      "events: PUBLIC_READ face resolved to no members",
    ]);
  });

  it("documents every PUBLIC_ACTION at a real guide heading (R3)", () => {
    expect(docProblems(registry)).toEqual([]);
    expect(
      docProblems([{ field: "probe", owners: [], face: "PUBLIC_ACTION", reason: "x" }]),
    ).toEqual(["probe: PUBLIC_ACTION without a doc pointer"]);
    expect(
      docProblems([
        {
          field: "probe",
          owners: [],
          face: "PUBLIC_ACTION",
          reason: "x",
          doc: "doc/source/guide/layer-api.md#no-such-heading",
        },
      ]),
    ).toEqual([
      "probe: doc anchor #no-such-heading not found in doc/source/guide/layer-api.md",
    ]);
    expect(
      docProblems([
        {
          field: "probe",
          owners: [],
          face: "PUBLIC_ACTION",
          reason: "x",
          doc: "doc/source/guide/missing-guide.md#hint-actions",
        },
      ]),
    ).toEqual(["probe: doc file missing doc/source/guide/missing-guide.md"]);
  });

  it("keeps modes/interaction off map.foliplus, MapFoliplus and all production code (R4)", () => {
    const sources = productionSources();
    expect(sources.size, "the production scan must not be empty").toBeGreaterThan(100);
    const sourceRecord = Object.fromEntries(sources);
    const globalSrc = read(GLOBAL_TYPES);
    expect(forbiddenPublicProblems(registry, {}, globalSrc)).toEqual([]);
    expect(forbiddenPublicProblems(registry, sourceRecord, globalSrc)).toEqual([]);
    // The one public type still carries the two removed names nowhere.
    expect(globalSrc).not.toMatch(/\bmodes\s*:\s*CoreModeManager/);
    expect(globalSrc).not.toMatch(/\binteraction\s*:\s*InteractionManager/);
  });

  it("goes RED for an unclassified mount, an internal mount or a public alias access (R4)", () => {
    expect(
      faceProblems([{ field: "rogue", owners: ["a"], face: "UNKNOWN", reason: "x" }]),
    ).toContain("rogue: unknown face UNKNOWN");
    expect(
      faceProblems([
        { field: "rogue", owners: ["a"], face: "PUBLIC_READ", reason: " " },
      ]),
    ).toContain("rogue: face without a reason");
    expect(
      faceProblems([{ field: "rogue", owners: [], face: "DATA", reason: "x" }]),
    ).toContain("rogue: face without an owner");
    const mountedInternal: Entry[] = [
      { field: "modes", owners: ["a"], face: "DATA", reason: "x" },
    ];
    expect(
      forbiddenPublicProblems(mountedInternal, {}, "interface MapFoliplus {}"),
    ).toEqual(["modes: internal manager must not be mounted on map.foliplus"]);
    expect(
      forbiddenPublicProblems(
        [],
        {
          "control/probe.ts": "map.foliplus!.modes.setMode('a', 'b');",
        },
        "interface MapFoliplus {}",
      ),
    ).toEqual(["control/probe.ts: 1 use(s) of forbidden public field modes"]);
    expect(
      forbiddenPublicProblems(
        [],
        {
          "control/probe.ts":
            "const f = map.foliplus!; f.interaction.register('A', []); f.modes.clear();",
        },
        "interface MapFoliplus {}",
      ),
    ).toEqual([
      "control/probe.ts: 1 use(s) of forbidden public field interaction",
      "control/probe.ts: 1 use(s) of forbidden public field modes",
    ]);
    expect(
      forbiddenPublicProblems(
        [],
        {
          "core/lifecycle/mode.ts": 'mountMapApi(map, "modes", manager);',
          "control/probe.ts": "map.foliplus!['modes']?.setMode('a', 'b');",
        },
        "interface MapFoliplus {}",
      ),
    ).toEqual([
      "core/lifecycle/mode.ts: 1 use(s) of forbidden public field modes",
      "control/probe.ts: 1 use(s) of forbidden public field modes",
    ]);
    expect(
      forbiddenPublicProblems(
        [],
        {},
        "interface MapFoliplus { modes: CoreModeManager; }",
      ),
    ).toEqual(["modes: undeclared on MapFoliplus"]);
  });

  it("parses the registry structurally, independent of layout (R1)", () => {
    const reformatted = `
      const MAP_API_MOUNTS = [
        {
          field: "events",
          owners: ["core/event/eventBus.ts"],
          face: "PUBLIC_READ",
          reason: "only subscriptions",
        },
      ] as const satisfies ReadonlyArray<unknown>;
    `;
    expect(parseRegistry(reformatted)).toEqual([
      {
        field: "events",
        owners: ["core/event/eventBus.ts"],
        face: "PUBLIC_READ",
        reason: "only subscriptions",
      },
    ]);
    expect(parseRegistry("const MAP_API_MOUNTS = [];")).toEqual([]);
  });

  it("routes every production write through a registered helper (R6)", () => {
    const violations: string[] = [];
    for (const file of walkFiles(JS_ROOT, { extensions: [".ts"] })) {
      const rel = relOf(file);
      if (rel === MAP_API_REL) continue;
      const src = readFileSync(file, "utf8");
      const direct = [...src.matchAll(DIRECT_WRITE)].map(m => m[1]);
      expect(direct, `${rel} writes map.foliplus fields directly`).toEqual([]);
      for (const field of unregisteredIn(src, fields)) {
        violations.push(`${rel} uses unregistered field ${field}`);
      }
    }
    expect(violations).toEqual([]);
  });

  it("every registered field has a helper call in its owning module (R5)", () => {
    for (const entry of registry) {
      const owners = entry.owners.map(owner => ({
        rel: `foliplus/js/${owner}`,
        calls: callsIn(read(`foliplus/js/${owner}`), entry.field),
      }));
      for (const owner of owners) {
        expect(
          owner.calls,
          `${entry.field} is not mounted by ${owner.rel}`,
        ).toBeGreaterThan(0);
      }
      const total = owners.reduce((sum, owner) => sum + owner.calls, 0);
      expect(total, `${entry.field} is registered but never mounted`).toBeGreaterThan(
        0,
      );
    }
  });

  it("goes RED for an unregistered factory write (R5/R6)", () => {
    expect(unregisteredIn("const api = {}; api.rogue = 1;", fields)).toEqual(["rogue"]);
    expect(unregisteredIn('mountMapApi(map, "rogue", value);', fields)).toEqual([
      "rogue",
    ]);
  });

  it("classifies every MapFoliplus member as a mount or an explicit host injection (R7)", () => {
    // The interface is the public shape of map.foliplus; the mount table is the
    // only factory-owned part of it. Without this assertion a new optional
    // member could be declared, documented, and never classified.
    const hostInjected = parseHostInjected(read(MAP_API_REL));
    expect(hostInjected).toEqual(["onError"]);
    const declared = interfaceMembers(GLOBAL_TYPES, read(GLOBAL_TYPES), "MapFoliplus");
    expect(declared.length, "MapFoliplus must not be empty").toBeGreaterThan(0);
    expect(
      memberProblems(
        registry.map(e => e.field),
        hostInjected,
        declared,
      ),
    ).toEqual([]);
    // onError is the documented host hook, not a factory mount.
    expect(registry.map(e => e.field)).not.toContain("onError");
  });

  it("goes RED for an unclassified MapFoliplus member (R7)", () => {
    expect(memberProblems(["hint"], ["onError"], ["hint", "onError", "rogue"])).toEqual(
      ["rogue: declared on MapFoliplus but neither mounted nor host-injected"],
    );
    expect(memberProblems(["hint"], ["onError"], ["hint"])).toEqual([
      "onError: classified but not declared on MapFoliplus",
    ]);
    expect(memberProblems(["hint"], ["onError"], ["hint", "onError", "hint"])).toEqual([
      "hint: declared twice on MapFoliplus",
    ]);
  });
});

describe("global namespace declarations", () => {
  it("declares every member the registry seeds on Foliplus (R7)", () => {
    // platform was written by the registry but missing from Foliplus, so
    // window.foliplus.platform.storage was a TS error despite being documented.
    const seeded = seededGlobalMembers(read(GLOBAL_REGISTRY));
    expect(seeded.length, "the registry seed scan must not be empty").toBeGreaterThan(
      0,
    );
    expect(seeded).toEqual(expect.arrayContaining(["core", "platform", "ui"]));
    const declared = interfaceMembers(GLOBAL_TYPES, read(GLOBAL_TYPES), "Foliplus");
    expect(declared).toContain("platform");
    expect(globalMemberProblems(declared, seeded)).toEqual([]);
  });

  it("goes RED for a registry seed missing from Foliplus (R7)", () => {
    expect(globalMemberProblems(["core", "ui"], ["core", "platform", "ui"])).toEqual([
      "platform: seeded by the registry but not declared on Foliplus",
    ]);
    expect(globalMemberProblems(["core", "platform", "ui"], ["core", "ui"])).toEqual(
      [],
    );
  });
});
