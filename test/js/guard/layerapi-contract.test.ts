// test/js/guard/layerapi-contract — the LayerApi capability table is one frozen
// object, referenced (never copied) by both implementations, and it advertises
// only bits the code can honour today.
//
// Third parties feature-detect against capabilities instead of sniffing the
// mounted implementation, so two rules must hold:
//   1. one value, one owner - the table is declared once in core/layer/const.ts
//      and every LayerApi implementation references that binding. A same-value
//      copy would let the lightweight stub and LayerController drift apart.
//   2. no aspirational bits - register.* true means the entry point exists. A
//      true bit without an implementation is a lie the consumer cannot detect.
// The frozen shape is checked structurally (AST over const.ts), so a spread, a
// reassignment or a nested mutable sub-object fails here, not at runtime.
// The optionality half: an interface member declared with `?` must say
// "Optional" on its documented row, and a required member must not - the row
// is the consumer-facing statement of the same fact.
// The v1 contract copy (test/js/guard/layerapi-surface.json) is the machine half
// of the whitelist: it closes the contract over the interface and records the
// deferred slots. It is the only machine copy, and this guard reads nothing
// outside the repository.
import { sourceFile } from "./kit/ast.js";
import { productionSources } from "./kit/sourceScan.js";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { LAYER_API_CAPABILITIES, LAYER_REASON } from "#core/layer/index.js";

const ROOT = resolve(".");
const PUBLIC = "foliplus/js/core/layer/query/public.ts";
const API = "foliplus/js/core/layer/api.ts";
const CONTROLLER = "foliplus/js/control/LayerControl/controller.ts";
const QTYPE = "foliplus/js/core/layer/query/type.ts";
const FOLDER_VIEW = "foliplus/js/core/layer/resolve/folderView.ts";
const BARREL = "foliplus/js/core/layer/index.ts";
const DOC = "doc/source/guide/layer-api.md";
const DOC_START = "<!-- layer-api-surface-start -->";
const DOC_END = "<!-- layer-api-surface-end -->";
const DEFERRED_START = "<!-- layer-api-deferred-start -->";
const DEFERRED_END = "<!-- layer-api-deferred-end -->";
const VAR = "LAYER_API_CAPABILITIES";
const SURFACE = "test/js/guard/layerapi-surface.json";
/** Files allowed to mention the table: declaration, barrel, derived type, and
 *  the two implementations. A new consumer must be added here deliberately. */
const OWNER_FILES: readonly string[] = [PUBLIC, BARREL, QTYPE, API, CONTROLLER].sort();

/** Bits the runtime can honour today. Every entry names the PR that landed the
 *  implementation; a listed bit that is false is stale and fails. Empty here:
 *  transient registration (PR B), layer types and row actions land later. */
const IMPLEMENTED: ReadonlyArray<readonly [string, string]> = [];

const read = (rel: string): string => readFileSync(resolve(ROOT, rel), "utf8");

const parse = (file: string, src: string): ts.SourceFile => sourceFile(file, src);

/** Every member of the named interfaces or type literals must carry readonly.
 *  Recurses into anonymous object type literals so a nested mutable field is
 *  reported too. Pure over the source so a broken copy can be injected. */
const mutableMembers = (
  file: string,
  src: string,
  typeNames: readonly string[],
): string[] => {
  const sf = parse(file, src);
  const out: string[] = [];
  const checkMembers = (members: ts.NodeArray<ts.TypeElement>, owner: string): void => {
    for (const member of members) {
      if (!ts.isPropertySignature(member)) continue;
      const name = member.name?.getText(sf) ?? "(anonymous)";
      const readonly =
        member.modifiers?.some(m => m.kind === ts.SyntaxKind.ReadonlyKeyword) ?? false;
      if (!readonly) out.push(`${file}: ${owner}.${name} is missing readonly`);
      if (member.type && ts.isTypeLiteralNode(member.type)) {
        checkMembers(member.type.members, `${owner}.${name}`);
      }
    }
  };
  const visit = (node: ts.Node): void => {
    if (ts.isInterfaceDeclaration(node) && typeNames.includes(node.name.text)) {
      checkMembers(node.members, node.name.text);
    }
    if (
      ts.isTypeAliasDeclaration(node) &&
      typeNames.includes(node.name.text) &&
      ts.isTypeLiteralNode(node.type)
    ) {
      checkMembers(node.type.members, node.name.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
};

/** Files that reference the binding as an identifier (comments and strings are
 *  invisible to the parser), i.e. the real ownership set. */
const referencingFiles = (sources: ReadonlyMap<string, string>): string[] => {
  const hits: string[] = [];
  for (const [file, src] of sources) {
    let isFound = false;
    const visit = (node: ts.Node): void => {
      if (isFound) return;
      if (ts.isIdentifier(node) && node.text === VAR) {
        isFound = true;
        return;
      }
      ts.forEachChild(node, visit);
    };
    visit(parse(file, src));
    if (isFound) hits.push(file);
  }
  return hits.sort();
};

/** Files that declare the table. AST, not text: a declaration is unique and
 *  this check is about count, so a comment or string spelling the same words
 *  must not count as a second owner. */
const declarationFiles = (sources: ReadonlyMap<string, string>): string[] => {
  const hits: string[] = [];
  for (const [file, src] of sources) {
    let isFound = false;
    const visit = (node: ts.Node): void => {
      if (isFound) return;
      if (
        ts.isVariableDeclaration(node) &&
        ts.isIdentifier(node.name) &&
        node.name.text === VAR
      ) {
        isFound = true;
        return;
      }
      ts.forEachChild(node, visit);
    };
    visit(parse(file, src));
    if (isFound) hits.push(file);
  }
  return hits.sort();
};

/** Copy spellings: an object spread, structuredClone or Object.assign of the
 *  binding produces a second, driftable table. */
const copyViolations = (file: string, src: string): string[] => {
  const hits: string[] = [];
  const visit = (node: ts.Node): void => {
    const spread =
      (ts.isSpreadElement(node) || ts.isSpreadAssignment(node)) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === VAR;
    if (spread) {
      hits.push(`${file}: copy of ${VAR} (spread) - reference it instead`);
    }
    if (ts.isCallExpression(node)) {
      const callee = ts.isIdentifier(node.expression)
        ? node.expression.text
        : ts.isPropertyAccessExpression(node.expression)
          ? node.expression.name.text
          : "";
      const copiesArg = node.arguments.some(
        arg => ts.isIdentifier(arg) && arg.text === VAR,
      );
      if (copiesArg && (callee === "structuredClone" || callee === "assign")) {
        hits.push(`${file}: copy of ${VAR} (${callee}) - reference it instead`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(parse(file, src));
  return hits;
};

/** An implementation slot named `capabilities` must be the shared binding. */
const slotViolations = (file: string, src: string): string[] => {
  const hits: string[] = [];
  let isFound = 0;
  const visit = (node: ts.Node): void => {
    const named =
      (ts.isPropertyAssignment(node) || ts.isPropertyDeclaration(node)) &&
      ts.isIdentifier(node.name) &&
      node.name.text === "capabilities";
    if (named && "initializer" in node && node.initializer) {
      isFound += 1;
      const init = node.initializer;
      if (!(ts.isIdentifier(init) && init.text === VAR)) {
        hits.push(`${file}: capabilities is not the shared ${VAR} binding`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(parse(file, src));
  if (isFound === 0) {
    hits.push(`${file}: no capabilities slot found (guard must not pass vacuously)`);
  }
  return hits;
};

/** Strip the type-only wrappers a const assertion adds (as const, satisfies). */
const unwrap = (expr: ts.Expression): ts.Expression => {
  let node = expr;
  while (
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isTypeAssertionExpression(node) ||
    ts.isParenthesizedExpression(node)
  ) {
    node = node.expression;
  }
  return node;
};

const isFrozenCall = (expr: ts.Node): expr is ts.CallExpression =>
  ts.isCallExpression(expr) &&
  ts.isPropertyAccessExpression(expr.expression) &&
  ts.isIdentifier(expr.expression.expression) &&
  expr.expression.expression.text === "Object" &&
  expr.expression.name.text === "freeze";

/** The declared table must be Object.freeze at top level and on every nested
 *  object, hold version 1, and spell register bits as literal booleans. */
const structuralViolations = (src: string): string[] => {
  const hits: string[] = [];
  let table: ts.Expression | undefined;
  const visit = (node: ts.Node): void => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === VAR
    ) {
      table = node.initializer ? unwrap(node.initializer) : undefined;
    }
    ts.forEachChild(node, visit);
  };
  visit(parse(PUBLIC, src));
  const payload = table && isFrozenCall(table) ? unwrap(table.arguments[0]) : undefined;
  if (!payload || !ts.isObjectLiteralExpression(payload)) {
    return [`${PUBLIC}: ${VAR} must be Object.freeze({...}) at the top level`];
  }
  const props = new Map<string, ts.ObjectLiteralElementLike>();
  for (const prop of payload.properties) {
    if (ts.isPropertyAssignment(prop) && ts.isIdentifier(prop.name)) {
      props.set(prop.name.text, prop);
    }
  }
  const version = props.get("version");
  const versionInit =
    version && ts.isPropertyAssignment(version) ? version.initializer : undefined;
  const versionOk =
    versionInit !== undefined &&
    ts.isIdentifier(versionInit) &&
    versionInit.text === "LAYER_API_VERSION";
  if (!versionOk) {
    hits.push(
      `${PUBLIC}: capabilities.version must be LAYER_API_VERSION directly (no Number/string wrapper)`,
    );
  }
  // The capabilities are deferred: the public capabilities table must not advertise an
  // extensions namespace at all. A reintroduced property is a RED guard hit,
  // not a null default that third parties can feature-detect forever.
  if (props.has("extensions")) {
    hits.push(`${PUBLIC}: capabilities must not expose extensions`);
  }
  const frozenObject = (name: string): Map<string, ts.Node> | undefined => {
    const prop = props.get(name);
    if (!prop || !ts.isPropertyAssignment(prop)) return undefined;
    const init = prop.initializer;
    const inner = isFrozenCall(init) ? unwrap(init.arguments[0]) : undefined;
    if (!inner || !ts.isObjectLiteralExpression(inner)) {
      hits.push(`${PUBLIC}: capabilities.${name} must be Object.freeze({...})`);
      return undefined;
    }
    const entries = new Map<string, ts.Node>();
    for (const entry of inner.properties) {
      if (ts.isPropertyAssignment(entry) && ts.isIdentifier(entry.name)) {
        entries.set(entry.name.text, entry.initializer);
      }
    }
    return entries;
  };
  const register = frozenObject("register");
  if (register) {
    for (const bit of ["transient", "layerType", "rowAction"]) {
      const value = register.get(bit);
      if (
        !value ||
        (value.kind !== ts.SyntaxKind.FalseKeyword &&
          value.kind !== ts.SyntaxKind.TrueKeyword)
      ) {
        hits.push(`${PUBLIC}: register.${bit} must be a literal boolean`);
      }
    }
  }
  return hits;
};

/** Advertised-but-unimplemented register bits. */
const advertisedButUnimplemented = (
  register: Readonly<Record<string, boolean>>,
  implemented: ReadonlyArray<readonly [string, string]>,
): string[] => {
  const allowed = new Set(implemented.map(([bit]) => bit));
  return Object.keys(register)
    .filter(bit => register[bit] === true && !allowed.has(`register.${bit}`))
    .map(bit => `register.${bit}`);
};

/** Allowed bits that are not actually advertised (stale allowlist). */
const staleImplemented = (
  register: Readonly<Record<string, boolean>>,
  implemented: ReadonlyArray<readonly [string, string]>,
): string[] =>
  implemented
    .map(([bit]) => bit)
    .filter(bit => register[bit.replace("register.", "")] !== true);

/** Public surface names come from the interface AST, never from a copied list. */
const publicInterfaceNames = (src: string): string[] => {
  const sf = parse(QTYPE, src);
  const names: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isInterfaceDeclaration(node) && node.name.text === "LayerApi") {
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

/** The documentation table is the second source; rows are the backticked first
 *  cells between the two explicit MyST comment markers, so no other Markdown
 *  table can leak in. Entries keep duplicates so a doubled row stays visible. */
const documentedSurfaceEntries = (src: string): Array<readonly [string, string]> => {
  const start = src.indexOf(DOC_START);
  const end = src.indexOf(DOC_END);
  if (start < 0 || end <= start) return [];
  const rows: Array<readonly [string, string]> = [];
  for (const line of src.slice(start, end).split(/\r?\n/)) {
    const match = /^\s*\|\s*`([^`]+)`\s*\|/.exec(line);
    if (match?.[1]) rows.push([match[1], line]);
  }
  return rows;
};

const documentedSurfaceNames = (src: string): string[] =>
  documentedSurfaceEntries(src)
    .map(([name]) => name)
    .sort();

/** Members of the LayerApi interface declared optional (`?`): the type tells a
 *  consumer the slot may be absent at runtime. */
const optionalInterfaceNames = (src: string): string[] => {
  const sf = parse(QTYPE, src);
  const names: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isInterfaceDeclaration(node) && node.name.text === "LayerApi") {
      for (const member of node.members) {
        if (
          (ts.isPropertySignature(member) || ts.isMethodSignature(member)) &&
          member.questionToken
        ) {
          names.push(member.name.getText(sf));
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return names.sort();
};

/** Optional-marker parity over the documented rows. Pure over its inputs so
 *  the real guide and an injected copy run the same check. */
const optionalDocViolations = (
  optional: readonly string[],
  rows: ReadonlyArray<readonly [string, string]>,
): string[] => {
  const hits: string[] = [];
  // A duplicate row must be a problem, not silently collapsed: `new Map(rows)`
  // keeps only the last one, so a true row followed by a false row would mask
  // the true one. Report the duplicate and keep the last for the checks below.
  const byName = new Map<string, string>();
  for (const [name, row] of rows) {
    if (byName.has(name)) hits.push(`${name}: duplicate documented row`);
    byName.set(name, row);
  }
  if (rows.length <= 20) hits.push(`anti-vacuous: documented rows=${rows.length}`);
  for (const name of optional) {
    const row = byName.get(name);
    if (row === undefined) {
      hits.push(`${name}: optional interface member has no documented row`);
    } else if (!row.includes("Optional")) {
      hits.push(`${name}: optional interface member is not marked Optional`);
    }
  }
  const optionalSet = new Set(optional);
  for (const [name, row] of byName) {
    if (!optionalSet.has(name) && row.includes("Optional")) {
      hits.push(`${name}: required interface member is marked Optional`);
    }
  }
  return hits;
};

/** Slot names of the deferred section, one per documented row. Same marker
 *  discipline as the surface table: only the rows between the two comments. */
const documentedDeferredNames = (src: string): string[] => {
  const start = src.indexOf(DEFERRED_START);
  const end = src.indexOf(DEFERRED_END);
  if (start < 0 || end <= start) return [];
  const rows: string[] = [];
  for (const line of src.slice(start, end).split(/\r?\n/)) {
    const match = /^\s*\|\s*`([^`]+)`\s*\|/.exec(line);
    if (match?.[1]) rows.push(match[1]);
  }
  return rows.sort();
};

/** Fields of every interface in one source that are not `readonly`. The public
 *  view shapes are read-only by contract, so a mutable field is a violation. */
const readonlyProblems = (file: string, src: string): string[] => {
  const problems: string[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isPropertySignature(node) &&
      !node.modifiers?.some(m => m.kind === ts.SyntaxKind.ReadonlyKeyword)
    ) {
      const owner = ts.findAncestor(
        node,
        n => ts.isInterfaceDeclaration(n) || ts.isTypeLiteralNode(n),
      );
      const name =
        owner && ts.isInterfaceDeclaration(owner) ? owner.name.text : "<type>";
      problems.push(`${file}:${name}.${node.name.getText()} is not readonly`);
    }
    ts.forEachChild(node, visit);
  };
  visit(parse(file, src));
  return problems;
};

describe("LayerApi capability contract", () => {
  const sources = productionSources(ROOT);
  const surface = readSurface();

  it("publishes one frozen table whose advertised bits are implemented", () => {
    expect(LAYER_API_CAPABILITIES.version).toBe(surface.version);
    expect(Object.isFrozen(LAYER_API_CAPABILITIES)).toBe(true);
    expect(Object.isFrozen(LAYER_API_CAPABILITIES.register)).toBe(true);
    expect(Object.isFrozen(LAYER_API_CAPABILITIES.filter)).toBe(true);
    expect(LAYER_API_CAPABILITIES.filter).toEqual({ hostContract: 1 });
    expect(
      Object.prototype.hasOwnProperty.call(LAYER_API_CAPABILITIES, "extensions"),
      "public capabilities no longer expose extensions",
    ).toBe(false);
    // The version value has one source; the machine copy and the guide derive.
    expect(surface.version).toBe(LAYER_API_CAPABILITIES.version);
    expect(documentedVersion(read(DOC))).toBe(LAYER_API_CAPABILITIES.version);
    // The reason vocabulary is published in the guide, family by family, and
    // is not a LayerApi member (the contract count must not move).
    const guide = read(DOC);
    const reasonStart = guide.indexOf("## Reason codes");
    const reasonEnd = guide.indexOf("## Public surface");
    expect(reasonStart).toBeGreaterThanOrEqual(0);
    expect(reasonEnd).toBeGreaterThan(reasonStart);
    const documentedReasons = [
      ...guide.slice(reasonStart, reasonEnd).matchAll(/`([a-zA-Z]+\.[a-zA-Z]+)`/g),
    ]
      .map(match => match[1])
      .sort();
    const reasonValues = Object.values(LAYER_REASON)
      .flatMap(family => Object.values(family))
      .sort();
    expect(documentedReasons).toEqual(reasonValues);
    // The dead ancestor code was removed from the published vocabulary with
    // its factor; it must not resurface on either face.
    expect(reasonValues).not.toContain("visibility.ancestor");
    expect(documentedReasons).not.toContain("visibility.ancestor");
    expect(read(SURFACE)).not.toContain("LAYER_REASON");
    expect(
      advertisedButUnimplemented(LAYER_API_CAPABILITIES.register, IMPLEMENTED),
      "a true register bit needs an implementation entry",
    ).toEqual([]);
    expect(
      staleImplemented(LAYER_API_CAPABILITIES.register, IMPLEMENTED),
      "stale IMPLEMENTED entry: the bit is not advertised true",
    ).toEqual([]);
    // An implementation entry names WHY the bit is deferred: a reader greps the
    // guide by reason, so an empty one would point nowhere.
    for (const [bit, reason] of IMPLEMENTED) {
      expect(reason.trim(), `IMPLEMENTED reason for ${bit} must be non-empty`).not.toBe(
        "",
      );
    }
  });

  it("pins one numeric API version literal", () => {
    const surface = readSurface();
    const match = /const LAYER_API_VERSION = (\d+) as const;/.exec(read(PUBLIC));
    expect(match?.[1]).toBeDefined();
    expect(Number(match![1])).toBe(surface.version);
    expect(LAYER_API_CAPABILITIES.version).toBe(surface.version);
    // Every non-literal form is rejected by the text guard, not just Number:
    // a string, a cast that widens the type, and the old hard-coded 3.
    const invalid = [
      "Number(LAYER_API_VERSION)",
      '"7"',
      "LAYER_API_VERSION as number",
      "3",
    ];
    for (const initializer of invalid) {
      const src = read(PUBLIC).replace(
        "version: LAYER_API_VERSION",
        `version: ${initializer}`,
      );
      expect(structuralViolations(src), initializer).toContain(
        `${PUBLIC}: capabilities.version must be LAYER_API_VERSION directly (no Number/string wrapper)`,
      );
    }
  });

  it("declares the table exactly once, in query/public.ts", () => {
    expect(declarationFiles(sources)).toEqual([PUBLIC]);
  });

  it("keeps the ownership set exact, so a new consumer is deliberate", () => {
    expect(referencingFiles(sources)).toEqual(OWNER_FILES);
    expect(sources.size).toBeGreaterThan(300);
  });

  it("fails on a copy of the table anywhere in production", () => {
    const hits = [...sources].flatMap(([file, src]) => copyViolations(file, src));
    expect(hits, "reference the binding instead of copying it").toEqual([]);
  });

  it("freezes the declared shape at every level", () => {
    expect(structuralViolations(read(PUBLIC))).toEqual([]);
  });

  it("declares every folder view field readonly", () => {
    expect(readonlyProblems(FOLDER_VIEW, read(FOLDER_VIEW))).toEqual([]);
  });

  it("turns RED on a mutable folder view field", () => {
    const source = read(FOLDER_VIEW).replace("readonly key: string;", "key: string;");
    expect(readonlyProblems(FOLDER_VIEW, source)).toEqual([
      `${FOLDER_VIEW}:FolderEntry.key is not readonly`,
    ]);
  });

  it("both implementations reference the shared binding", () => {
    expect(slotViolations(API, read(API))).toEqual([]);
    expect(slotViolations(CONTROLLER, read(CONTROLLER))).toEqual([]);
  });

  it("publishes the derived type and the verdict through the barrel", () => {
    expect(read(QTYPE)).toContain(`type LayerApiCapabilities = typeof ${VAR};`);
    expect(read(QTYPE)).toContain("type VisibilityVerdict");
    expect(read(BARREL)).toContain(`${VAR},`);
    expect(read(BARREL)).toContain("LAYER_REASON");
  });

  it("turns RED on an injected spread copy in an implementation slot", () => {
    const injected = read(API).replace(
      `capabilities: ${VAR},`,
      `capabilities: { ...${VAR} },`,
    );
    expect(injected).not.toBe(read(API));
    expect(slotViolations(API, injected).length).toBeGreaterThan(0);
    expect(copyViolations(API, injected).length).toBeGreaterThan(0);
    expect(read(PUBLIC)).toBe(read(PUBLIC));
    expect(slotViolations(API, read(API))).toEqual([]);
  });

  it("turns RED on a copy assigned to the controller field", () => {
    const injected = read(CONTROLLER).replace(`= ${VAR};`, `= { ...${VAR} };`);
    expect(injected).not.toBe(read(CONTROLLER));
    expect(slotViolations(CONTROLLER, injected).length).toBeGreaterThan(0);
    expect(slotViolations(CONTROLLER, read(CONTROLLER))).toEqual([]);
  });

  it("does not count a comment or string mention as a declaration", () => {
    const mentioned = new Map(sources);
    mentioned.set(
      "foliplus/js/core/layer/mention.ts",
      [`// const ${VAR} = {};`, `const note = "const ${VAR} =";`].join("\n"),
    );
    expect(declarationFiles(mentioned)).toEqual([PUBLIC]);
    mentioned.set("foliplus/js/core/layer/fake.ts", `const ${VAR} = {};`);
    expect(declarationFiles(mentioned)).toHaveLength(2);
  });

  it("turns RED on a second declaration or a structuredClone copy", () => {
    const duplicated = new Map(sources);
    duplicated.set("foliplus/js/core/layer/fake.ts", `const ${VAR} = {};`);
    expect(declarationFiles(duplicated)).toHaveLength(2);
    expect(
      copyViolations("fake.ts", `const x = structuredClone(${VAR});`),
    ).toHaveLength(1);
    expect(declarationFiles(sources)).toEqual([PUBLIC]);
  });

  it("turns RED on an advertised bit without an implementation", () => {
    expect(
      advertisedButUnimplemented(
        { transient: true, layerType: false, rowAction: false },
        IMPLEMENTED,
      ),
    ).toEqual(["register.transient"]);
    expect(
      advertisedButUnimplemented(
        { transient: true, layerType: false, rowAction: false },
        [["register.transient", "PR B"]],
      ),
    ).toEqual([]);
    expect(
      staleImplemented({ transient: false, layerType: false, rowAction: false }, [
        ["register.transient", "PR B"],
      ]),
    ).toEqual(["register.transient"]);
  });

  it("keeps the public interface names in sync with the documentation table", () => {
    const names = publicInterfaceNames(read(QTYPE));
    const rows = documentedSurfaceNames(read(DOC));
    expect(names.length).toBeGreaterThan(20);
    expect(new Set(rows).size).toBe(rows.length);
    expect(rows).toEqual(names);
  });

  it("marks no interface slot Optional in the guide", () => {
    // v6 is all-required: the AST is the proof of the zero, and the guide must
    // not keep an "Optional slot" note for a slot that no longer is one.
    expect(optionalInterfaceNames(read(QTYPE))).toEqual([]);
    const rows = documentedSurfaceEntries(read(DOC));
    expect(rows.length).toBeGreaterThan(20);
    expect(rows.filter(([, row]) => row.includes("Optional"))).toEqual([]);
  });

  it("turns RED when an optional slot loses its Optional marker (injected)", () => {
    // The mechanism keeps its teeth for a future optional slot: the real rows
    // are fed a synthetic optional member.
    expect(
      optionalDocViolations(["getStyle"], documentedSurfaceEntries(read(DOC))),
    ).toContain("getStyle: optional interface member is not marked Optional");
  });

  it("turns RED when a required slot gains an Optional marker", () => {
    const injected = read(DOC).replace(
      "The ordered, read-only layer view derived",
      "Optional slot: injected. The ordered, read-only layer view derived",
    );
    expect(injected).not.toBe(read(DOC));
    expect(
      optionalDocViolations(
        optionalInterfaceNames(read(QTYPE)),
        documentedSurfaceEntries(injected),
      ),
    ).toContain("view: required interface member is marked Optional");
  });

  it("turns RED on an empty or truncated documentation table", () => {
    const hits = optionalDocViolations(["getStyle"], []);
    expect(hits).toContain("anti-vacuous: documented rows=0");
    expect(hits).toContain("getStyle: optional interface member has no documented row");
  });

  it("turns RED on a duplicate documented row instead of keeping the last", () => {
    const duplicated = [
      ["view", "| `view` | read | Optional slot: injected. |"],
      ["view", "| `view` | read | plain |"],
    ] as const;
    // The plain row comes last, so a Map(rows) would drop the Optional row and
    // report nothing about `view`; the duplicate itself must be reported.
    expect(optionalDocViolations(["getStyle"], duplicated)).toContain(
      "view: duplicate documented row",
    );
  });

  it("turns RED on a doc row added without an interface slot", () => {
    const injected = read(DOC).replace(
      DOC_START,
      [DOC_START, "| `ghostSlot` | read | injected |", ""].join("\n"),
    );
    expect(documentedSurfaceNames(injected)).toContain("ghostSlot");
    expect(documentedSurfaceNames(injected)).not.toEqual(
      publicInterfaceNames(read(QTYPE)),
    );
  });
  it("turns RED on an interface slot missing from the doc table", () => {
    const injected = read(QTYPE).replace(
      "  notifyDataChanged: (layerId: string) => void;",
      "  notifyDataChanged: (layerId: string) => void;\n  ghostSlot: boolean;",
    );
    expect(injected).not.toBe(read(QTYPE));
    const names = publicInterfaceNames(injected);
    expect(names).toContain("ghostSlot");
    expect(documentedSurfaceNames(read(DOC))).not.toEqual(names);
  });

  it("turns RED on a renamed interface slot the doc still spells", () => {
    const injected = read(QTYPE).replace(
      "  view(): LayerView;",
      "  viewSnapshot(): LayerView;",
    );
    expect(injected).not.toBe(read(QTYPE));
    const names = publicInterfaceNames(injected);
    expect(names).toContain("viewSnapshot");
    expect(names).not.toContain("view");
    expect(documentedSurfaceNames(read(DOC))).toContain("view");
    expect(documentedSurfaceNames(read(DOC))).not.toEqual(names);
  });

  it("rejects a mutable or hand-spelled table shape", () => {
    const mutable = read(PUBLIC).replace(
      `const ${VAR} = Object.freeze({`,
      `const ${VAR} = ({`,
    );
    expect(structuralViolations(mutable).length).toBeGreaterThan(0);
    const unfrozenRegister = read(PUBLIC).replace(
      "register: Object.freeze({",
      "register: ({",
    );
    expect(structuralViolations(unfrozenRegister).length).toBeGreaterThan(0);
    expect(structuralViolations(read(PUBLIC))).toEqual([]);
  });
});

/** Members of the mounted facade: the object literal `narrowLayerApi` returns.
 *  Getters count - `layers` must stay a getter for isRealLayerControl. */
const facadeKeys = (
  src: string,
): { keys: string[]; spread: boolean; isFound: boolean } => {
  const sf = parse(CONTROLLER, src);
  let literal: ts.ObjectLiteralExpression | undefined;
  const visit = (node: ts.Node): void => {
    if (literal) return;
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === "narrowLayerApi" &&
      node.initializer
    ) {
      const init = node.initializer;
      if (ts.isArrowFunction(init)) {
        const body = ts.isParenthesizedExpression(init.body)
          ? init.body.expression
          : init.body;
        if (ts.isObjectLiteralExpression(body)) literal = body;
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  if (!literal) return { keys: [], spread: false, isFound: false };
  const keys: string[] = [];
  let spread = false;
  for (const prop of literal.properties) {
    if (ts.isSpreadAssignment(prop)) {
      spread = true;
      continue;
    }
    if (prop.name) keys.push(prop.name.getText(sf));
  }
  return { keys: keys.sort(), spread, isFound: true };
};

/** The mount must call narrowLayerApi(this). Parsed, not grepped: a comment
 *  mentioning the call must not satisfy the pin. */
const mountViolations = (src: string): string[] => {
  const sf = parse(CONTROLLER, src);
  const hits: string[] = [];
  let isFound = false;
  const visit = (node: ts.Node): void => {
    if (ts.isPropertyAssignment(node) && node.name.getText(sf) === "layerApiOf") {
      isFound = true;
      let mounts = false;
      const walk = (n: ts.Node): void => {
        if (
          ts.isCallExpression(n) &&
          ts.isIdentifier(n.expression) &&
          n.expression.text === "narrowLayerApi"
        ) {
          mounts = true;
        }
        ts.forEachChild(n, walk);
      };
      walk(node.initializer);
      if (!mounts) {
        hits.push(`${CONTROLLER}: layerApiOf does not mount narrowLayerApi(this)`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  if (!isFound) hits.push(`${CONTROLLER}: layerApiOf not found`);
  return hits;
};

describe("LayerApi mounted facade", () => {
  it("exposes exactly the contract members, never the controller", () => {
    // The mounted object is the runtime entry point: a member outside the
    // interface is a second entry point the type never showed. The key set is
    // compared with the interface AST, so there is no hand-copied list.
    const { keys, spread, isFound } = facadeKeys(read(CONTROLLER));
    expect(isFound, "narrowLayerApi facade object literal must exist").toBe(true);
    expect(spread, "a spread would hide the exposed key set").toBe(false);
    expect(keys).toEqual(publicInterfaceNames(read(QTYPE)));
    expect(mountViolations(read(CONTROLLER))).toEqual([]);
  });

  it("turns RED on an extra member", () => {
    const injected = read(CONTROLLER).replace(
      "  getVisibility: layerId => ctrl.getVisibility(layerId),",
      "  getVisibility: layerId => ctrl.getVisibility(layerId),\n  ui: ctrl.ui,",
    );
    expect(injected).not.toBe(read(CONTROLLER));
    const contract = new Set(publicInterfaceNames(read(QTYPE)));
    expect(facadeKeys(injected).keys.filter(key => !contract.has(key))).toEqual(["ui"]);
  });

  it("turns RED when the mount reverts to the controller", () => {
    const mount = "layerApiOf: () => (this.layerApi ??= narrowLayerApi(this)),";
    const reverted = read(CONTROLLER).replace(mount, "layerApiOf: () => this,");
    expect(reverted).not.toBe(read(CONTROLLER));
    expect(mountViolations(reverted)).toEqual([
      `${CONTROLLER}: layerApiOf does not mount narrowLayerApi(this)`,
    ]);
    // A comment naming the call is not a mount.
    const commented = read(CONTROLLER).replace(
      mount,
      "layerApiOf: () => /* narrowLayerApi(this) */ this,",
    );
    expect(mountViolations(commented)).toHaveLength(1);
  });

  it("turns RED on a dropped contract member", () => {
    const injected = read(CONTROLLER).replace(
      "  notifyDataChanged: layerId => ctrl.notifyDataChanged(layerId),",
      "",
    );
    expect(injected).not.toBe(read(CONTROLLER));
    const keys = new Set(facadeKeys(injected).keys);
    expect(publicInterfaceNames(read(QTYPE)).filter(key => !keys.has(key))).toEqual([
      "notifyDataChanged",
    ]);
  });
});

/** The v1 contract copy: the machine half of the whitelist. The design note is
 *  local-only, so this tracked fixture is what CI can read. */
type DeferredSlot = { reason: string; card: string };
type SurfaceContract = {
  version: number;
  contract: string[];
  deferred: Record<string, DeferredSlot>;
  commands: string[];
  events: string[];
  filter: { hostContract: number };
};

/** The guide's one version statement, or null when it is absent (fail closed). */
const documentedVersion = (guide: string): number | null => {
  const match = guide.match(/currently `(\d+)`/);
  return match ? Number(match[1]) : null;
};

const readSurface = (file: string = SURFACE): SurfaceContract =>
  JSON.parse(read(file)) as SurfaceContract;

const has = (hits: readonly string[], prefix: string): boolean =>
  hits.some(hit => hit.startsWith(prefix));

/** R1-R5 + R7 over an injected copy. Pure: the real fixture and an in-memory
 *  mutation go through the same function, so every death case is a RED without
 *  writing the tracked file. */
const contractViolations = (
  contract: readonly string[],
  deferred: Readonly<Record<string, DeferredSlot>>,
  interfaceNames: readonly string[],
): string[] => {
  const hits: string[] = [];
  const implemented = new Set(interfaceNames);
  const slots = new Set(contract);
  for (const name of contract) {
    if (!implemented.has(name) && !(name in deferred)) {
      hits.push(`R1 ${name}: not in the interface and not deferred`);
    }
  }
  for (const name of interfaceNames) {
    if (!slots.has(name)) {
      hits.push(`R2 ${name}: interface slot missing from the contract`);
    }
  }
  for (const name of Object.keys(deferred)) {
    if (implemented.has(name)) {
      hits.push(`R3 ${name}: deferred but already implemented`);
    }
  }
  for (const name of Object.keys(deferred)) {
    if (!slots.has(name)) {
      hits.push(`R4 ${name}: deferred entry is not a contract slot`);
    }
  }
  for (const [name, entry] of Object.entries(deferred)) {
    if (entry.reason.trim() === "") hits.push(`R5 ${name}: empty reason`);
    if (!/^#\d+$/.test(entry.card)) {
      hits.push(`R5 ${name}: card must be a real GitHub id`);
    }
  }
  if (contract.length <= 20 || interfaceNames.length <= 20) {
    hits.push(
      `R7 anti-vacuous: contract=${contract.length} interface=${interfaceNames.length}`,
    );
  }
  return hits;
};

/** R6: the advertised capability bits and the pinned command/event lists must
 *  agree with the public names. */
const capabilityViolations = (
  capabilities: {
    readonly commands: readonly string[];
    readonly events: readonly string[];
    readonly register: Readonly<Record<string, boolean>>;
    readonly extensions?: unknown;
    readonly filter?: { readonly hostContract: number };
  },
  interfaceNames: readonly string[],
  pinned: Pick<SurfaceContract, "commands" | "events" | "filter">,
): string[] => {
  const hits: string[] = [];
  const names = new Set(interfaceNames);
  const extensionSlots = ["setExtension", "clearExtension"].some(name =>
    names.has(name),
  );
  if (capabilities.register.layerType !== names.has("registerLayerType")) {
    hits.push("R6 register.layerType");
  }
  if (capabilities.register.rowAction !== names.has("registerRowAction")) {
    hits.push("R6 register.rowAction");
  }
  if ("extensions" in capabilities !== extensionSlots) hits.push("R6 extensions");
  if (capabilities.commands.join(",") !== pinned.commands.join(",")) {
    hits.push("R6 commands");
  }
  if (capabilities.events.join(",") !== pinned.events.join(",")) hits.push("R6 events");
  if (capabilities.filter?.hostContract !== pinned.filter.hostContract) {
    hits.push("R6 filter.hostContract");
  }
  return hits;
};

describe("LayerApi v1 contract copy", () => {
  it("keeps the machine whitelist closed over the public interface", () => {
    const surface = readSurface();
    expect(new Set(surface.contract).size).toBe(surface.contract.length);
    expect(
      contractViolations(
        surface.contract,
        surface.deferred,
        publicInterfaceNames(read(QTYPE)),
      ),
    ).toEqual([]);
  });

  it("keeps the capability bits and pinned lists honest", () => {
    expect(
      capabilityViolations(
        LAYER_API_CAPABILITIES,
        publicInterfaceNames(read(QTYPE)),
        readSurface(),
      ),
    ).toEqual([]);
  });

  it("turns RED on an unregistered contract name", () => {
    const surface = readSurface();
    const names = publicInterfaceNames(read(QTYPE));
    const hits = contractViolations(
      [...surface.contract, "ghostSlot"],
      surface.deferred,
      names,
    );
    expect(has(hits, "R1 ghostSlot")).toBe(true);
    expect(contractViolations(surface.contract, surface.deferred, names)).toEqual([]);
  });

  it("turns RED when a deferred slot loses its deferral", () => {
    const surface = readSurface();
    const deferred = { ...surface.deferred };
    delete deferred.registerLayerType;
    expect(
      has(
        contractViolations(
          surface.contract,
          deferred,
          publicInterfaceNames(read(QTYPE)),
        ),
        "R1 registerLayerType",
      ),
    ).toBe(true);
  });

  it("turns RED when an implemented slot is also deferred", () => {
    const surface = readSurface();
    const deferred = {
      ...surface.deferred,
      view: { reason: "injected", card: "#1776" },
    };
    expect(
      has(
        contractViolations(
          surface.contract,
          deferred,
          publicInterfaceNames(read(QTYPE)),
        ),
        "R3 view",
      ),
    ).toBe(true);
  });

  it("turns RED on an interface slot missing from the contract", () => {
    const injected = read(QTYPE).replace(
      "  view(): LayerView;",
      "  view(): LayerView;\n  probe: boolean;",
    );
    expect(injected).not.toBe(read(QTYPE));
    const names = publicInterfaceNames(injected);
    expect(names).toContain("probe");
    const surface = readSurface();
    expect(
      has(contractViolations(surface.contract, surface.deferred, names), "R2 probe"),
    ).toBe(true);
  });

  it("turns RED on an empty reason or an internal card id", () => {
    const surface = readSurface();
    const names = publicInterfaceNames(read(QTYPE));
    const blank = {
      ...surface.deferred,
      registerLayerType: { reason: "  ", card: "#1776" },
    };
    expect(
      has(
        contractViolations(surface.contract, blank, names),
        "R5 registerLayerType: empty",
      ),
    ).toBe(true);
    const internal = {
      ...surface.deferred,
      registerLayerType: { reason: "deferred", card: "internal-card" },
    };
    expect(
      has(
        contractViolations(surface.contract, internal, names),
        "R5 registerLayerType: card",
      ),
    ).toBe(true);
  });

  it("turns RED when a capability bit lies about the interface", () => {
    const surface = readSurface();
    const names = publicInterfaceNames(read(QTYPE));
    const capabilities = {
      ...LAYER_API_CAPABILITIES,
      register: { ...LAYER_API_CAPABILITIES.register, layerType: true },
    };
    expect(
      has(capabilityViolations(capabilities, names, surface), "R6 register.layerType"),
    ).toBe(true);
    expect(capabilityViolations(LAYER_API_CAPABILITIES, names, surface)).toEqual([]);
  });

  it("turns RED on an empty contract instead of passing vacuously", () => {
    expect(
      has(
        contractViolations(
          [],
          readSurface().deferred,
          publicInterfaceNames(read(QTYPE)),
        ),
        "R7 anti-vacuous",
      ),
    ).toBe(true);
  });
});

describe("G1 derived types are readonly", () => {
  /** file -> the named types whose every member must be readonly. */
  const READONLY_TYPES: readonly (readonly [string, readonly string[]])[] = [
    ["foliplus/js/core/layer/resolve/tree.ts", ["ParentView"]],
    ["foliplus/js/core/layer/resolve/aggregate.ts", ["RoleAggregates"]],
    ["foliplus/js/core/layer/model/type.ts", ["LayerFilterModel"]],
    ["foliplus/js/core/layer/query/type.ts", ["LayerStyleSnapshot"]],
    ["foliplus/js/core/layer/paint/read.ts", ["LayerPaint"]],
  ];

  it("keeps every declared member readonly (positive control)", () => {
    for (const [file, names] of READONLY_TYPES) {
      expect(mutableMembers(file, read(file), names)).toEqual([]);
    }
  });

  it("reports a removed readonly (negative fixture)", () => {
    const [file, names] = READONLY_TYPES[0];
    const src = read(file);
    const broken = src.replace("readonly children: string[];", "children: string[];");
    expect(broken).not.toBe(src);
    expect(mutableMembers(file, broken, names)).toContain(
      `${file}: ParentView.children is missing readonly`,
    );
  });

  it("reports an injected mutable member (negative fixture)", () => {
    const [file, names] = READONLY_TYPES[1];
    const src = read(file);
    const broken = src.replace(
      "type RoleAggregates = {",
      "type RoleAggregates = {\n  mutableProbe: boolean;",
    );
    expect(broken).not.toBe(src);
    expect(mutableMembers(file, broken, names)).toContain(
      `${file}: RoleAggregates.mutableProbe is missing readonly`,
    );
  });

  it("reports a nested anonymous member (negative fixture)", () => {
    const [file, names] = READONLY_TYPES[0];
    const src = read(file);
    const broken = src.replace(
      "readonly children: string[];",
      "readonly children: string[];\n  nestedProbe: { inner: string };",
    );
    expect(broken).not.toBe(src);
    expect(mutableMembers(file, broken, names)).toContain(
      `${file}: ParentView.nestedProbe.inner is missing readonly`,
    );
  });

  it("reports a mutable nested member on LayerStyleSnapshot (negative fixture)", () => {
    // Read the pin through the list: deleting the entry must fail here instead
    // of silently shrinking the positive control.
    const pin = READONLY_TYPES.find(([, names]) =>
      names.includes("LayerStyleSnapshot"),
    );
    expect(pin, "LayerStyleSnapshot stays pinned").toBeDefined();
    const [file] = pin!;
    const src = read(file);
    const n = (s: string) => s.split("value?: Readonly<ValueConfig>").length;
    expect([n(src), n(src.replace("Readonly<ValueConfig>", ""))]).toEqual([3, 2]);
    const broken = src.replace("readonly min: number;", "min: number;");
    expect(broken).not.toBe(src);
    expect(mutableMembers(file, broken, ["LayerStyleSnapshot"])).toContain(
      `${file}: LayerStyleSnapshot.zoomRange.min is missing readonly`,
    );
  });
});

describe("deferred slot documentation", () => {
  it("documents every deferred slot and invents none", () => {
    const surface = readSurface();
    const documented = documentedDeferredNames(read(DOC));
    // Anti-vacuous: the section must exist and list exactly the deferred slots.
    expect(documented.length).toBe(Object.keys(surface.deferred).length);
    expect(documented).toEqual(Object.keys(surface.deferred).sort());
  });

  it("turns RED on a missing deferred row", () => {
    const injected = read(DOC).replace("| `registerRowAction` |", "| `goneSlot` |");
    expect(injected).not.toBe(read(DOC));
    expect(documentedDeferredNames(injected)).not.toEqual(
      Object.keys(readSurface().deferred).sort(),
    );
  });

  it("turns RED on a ghost deferred row", () => {
    const injected = read(DOC).replace(
      DEFERRED_START,
      [DEFERRED_START, "", "| `ghostSlot` | deferred | injected | #1 |"].join("\n"),
    );
    expect(documentedDeferredNames(injected)).toContain("ghostSlot");
    expect(documentedDeferredNames(injected)).not.toEqual(
      Object.keys(readSurface().deferred).sort(),
    );
  });

  it("turns RED when the whole section is missing", () => {
    const injected = read(DOC)
      .replace(DEFERRED_START, "gone")
      .replace(DEFERRED_END, "gone");
    expect(documentedDeferredNames(injected)).toEqual([]);
  });
});
