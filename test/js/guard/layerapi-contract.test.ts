// test/js/guard/layerapi-contract — the LayerAPI capability table is one frozen
// object, referenced (never copied) by both implementations, and it advertises
// only bits the code can honour today.
//
// Third parties feature-detect against capabilities instead of sniffing the
// mounted implementation, so two rules must hold:
//   1. one value, one owner - the table is declared once in core/layer/const.ts
//      and every LayerAPI implementation references that binding. A same-value
//      copy would let the lightweight stub and LayerController drift apart.
//   2. no aspirational bits - register.* true means the entry point exists. A
//      true bit without an implementation is a lie the consumer cannot detect.
// The frozen shape is checked structurally (AST over const.ts), so a spread, a
// reassignment or a nested mutable sub-object fails here, not at runtime.
// The v1 contract copy (test/js/guard/layerapi-surface.json) is the machine half
// of the whitelist: it closes the contract over the interface and records the
// deferred slots. It is the only copy: the design note in .foliplus/ is local and
// untracked, so CI never reads it and no guard may depend on it.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { globSync } from "tinyglobby";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { LAYER_API_CAPABILITIES } from "#core/layer/index.js";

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
 *  implementation; a listed bit that is false is stale and fails. Empty in S1:
 *  transient registration (PR B), layer types and row actions land later. */
const IMPLEMENTED: ReadonlyArray<readonly [string, string]> = [];

const read = (rel: string): string => readFileSync(resolve(ROOT, rel), "utf8");

const productionSources = (): Map<string, string> => {
  const out = new Map<string, string>();
  const files = globSync({ cwd: ROOT, patterns: ["foliplus/js/**/*.ts"] });
  for (const file of files) {
    const rel = file.replaceAll("\\", "/");
    out.set(rel, read(rel));
  }
  return out;
};

const parse = (file: string, src: string): ts.SourceFile =>
  ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);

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
const referencingFiles = (sources: Map<string, string>): string[] => {
  const hits: string[] = [];
  for (const [file, src] of sources) {
    let found = false;
    const visit = (node: ts.Node): void => {
      if (found) return;
      if (ts.isIdentifier(node) && node.text === VAR) {
        found = true;
        return;
      }
      ts.forEachChild(node, visit);
    };
    visit(parse(file, src));
    if (found) hits.push(file);
  }
  return hits.sort();
};

/** Files that declare the table. AST, not text: a declaration is unique and
 *  this check is about count, so a comment or string spelling the same words
 *  must not count as a second owner. */
const declarationFiles = (sources: Map<string, string>): string[] => {
  const hits: string[] = [];
  for (const [file, src] of sources) {
    let found = false;
    const visit = (node: ts.Node): void => {
      if (found) return;
      if (
        ts.isVariableDeclaration(node) &&
        ts.isIdentifier(node.name) &&
        node.name.text === VAR
      ) {
        found = true;
        return;
      }
      ts.forEachChild(node, visit);
    };
    visit(parse(file, src));
    if (found) hits.push(file);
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
  let found = 0;
  const visit = (node: ts.Node): void => {
    const named =
      (ts.isPropertyAssignment(node) || ts.isPropertyDeclaration(node)) &&
      ts.isIdentifier(node.name) &&
      node.name.text === "capabilities";
    if (named && "initializer" in node && node.initializer) {
      found += 1;
      const init = node.initializer;
      if (!(ts.isIdentifier(init) && init.text === VAR)) {
        hits.push(`${file}: capabilities is not the shared ${VAR} binding`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(parse(file, src));
  if (found === 0) {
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
    ((ts.isNumericLiteral(versionInit) && versionInit.text === "3") ||
      (ts.isCallExpression(versionInit) &&
        ts.isIdentifier(versionInit.expression) &&
        versionInit.expression.text === "Number" &&
        versionInit.arguments.length === 1 &&
        ts.isIdentifier(versionInit.arguments[0]) &&
        versionInit.arguments[0].text === "LAYER_API_VERSION"));
  if (!versionOk) {
    hits.push(`${PUBLIC}: capabilities.version must be 3 or Number(LAYER_API_VERSION)`);
  }
  // S3/S4 are deferred: the public capabilities table must not advertise an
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
  const filter = frozenObject("filter");
  if (filter) {
    const hosts = filter.get("hosts");
    if (!hosts || hosts.kind !== ts.SyntaxKind.TrueKeyword) {
      hits.push(`${PUBLIC}: filter.hosts must be true (the host is implemented)`);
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

/** The documentation table is the second source; rows are the backticked first
 *  cells between the two explicit MyST comment markers, so no other Markdown
 *  table can leak in. */
const documentedSurfaceNames = (src: string): string[] => {
  const start = src.indexOf(DOC_START);
  const end = src.indexOf(DOC_END);
  if (start < 0 || end <= start) return [];
  const rows: string[] = [];
  for (const line of src.slice(start, end).split(/\r?\n/)) {
    const match = /^\s*\|\s*`([^`]+)`\s*\|/.exec(line);
    if (match?.[1]) rows.push(match[1]);
  }
  return rows.sort();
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

const isG5Token = (text: string): boolean =>
  text.endsWith("Element") ||
  (text.startsWith("L.") && text !== "L.Marker" && text !== "L.CircleMarker");

type G5Hit = { context: string; text: string; token: string };

/** Every DOM/Leaflet type token in the public type file, with the declaration
 *  (and LayerAPI member) that owns it. AST-based, so comments cannot satisfy or
 *  trip it. */
const g5Hits = (src: string, file: string = QTYPE): G5Hit[] => {
  const sf = parse(file, src);
  const hits: G5Hit[] = [];
  const collect = (node: ts.Node, context: string, text: string): void => {
    if (ts.isTypeReferenceNode(node)) {
      const token = node.typeName.getText(sf);
      if (isG5Token(token)) hits.push({ context, text, token });
    }
    ts.forEachChild(node, child => collect(child, context, text));
  };
  const visit = (node: ts.Node): void => {
    if (ts.isInterfaceDeclaration(node)) {
      for (const member of node.members) {
        const memberName = member.name?.getText(sf) ?? "(anonymous)";
        collect(member, `${node.name.text}.${memberName}`, member.getText(sf));
      }
      return;
    }
    if (ts.isTypeAliasDeclaration(node)) {
      collect(node, node.name.text, node.getText(sf));
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return hits;
};

/** The one sunset for every DOM exemption: the public face removes them at v1.1. */
const G5_SUNSET = "v1.1";

type G5Allowance = { context: string; token: string; sunset: string };

/** Live exemptions. The two historical entries (`registerLayer` returned
 *  `HTMLElement`, `getLayerPanes` took `L.Layer`) were removed by #2080. The
 *  export snapshot deliberately exposes the carrier and canvas it reports, so
 *  those two tokens are the only live ones; a stale exemption is a failure. */
const G5_ALLOWLIST: readonly G5Allowance[] = [
  { context: "LayerExportSnapshot.carrier", token: "L.Layer", sunset: G5_SUNSET },
  {
    context: "LayerExportSnapshot.canvas",
    token: "HTMLCanvasElement",
    sunset: G5_SUNSET,
  },
];

/** The two pre-#2080 entries, kept as retirement proof: re-adding either to the
 *  live list must be rejected as stale. */
const G5_RETIRED: readonly G5Allowance[] = [
  { context: "LayerAPI.registerLayer", token: "HTMLElement", sunset: G5_SUNSET },
  { context: "LayerAPI.getLayerPanes", token: "L.Layer", sunset: G5_SUNSET },
];

/** Exemptions that no longer match a token: pointing at a deleted line is RED. */
const staleG5 = (
  hits: readonly G5Hit[],
  allowlist: readonly G5Allowance[] = G5_ALLOWLIST,
): string[] =>
  allowlist
    .filter(
      entry =>
        !hits.some(hit => hit.context === entry.context && hit.token === entry.token),
    )
    .map(entry => `${entry.context}:${entry.token} (sunset ${entry.sunset})`);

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

describe("LayerAPI capability contract", () => {
  const sources = productionSources();

  it("publishes one frozen table whose advertised bits are implemented", () => {
    expect(LAYER_API_CAPABILITIES.version).toBe(3);
    expect(Object.isFrozen(LAYER_API_CAPABILITIES)).toBe(true);
    expect(Object.isFrozen(LAYER_API_CAPABILITIES.register)).toBe(true);
    expect(Object.isFrozen(LAYER_API_CAPABILITIES.filter)).toBe(true);
    expect(
      Object.prototype.hasOwnProperty.call(LAYER_API_CAPABILITIES, "extensions"),
      "public capabilities no longer expose extensions",
    ).toBe(false);
    expect(LAYER_API_CAPABILITIES.filter.hosts).toBe(true);
    expect(
      advertisedButUnimplemented(LAYER_API_CAPABILITIES.register, IMPLEMENTED),
      "a true register bit needs an implementation entry",
    ).toEqual([]);
    expect(
      staleImplemented(LAYER_API_CAPABILITIES.register, IMPLEMENTED),
      "stale IMPLEMENTED entry: the bit is not advertised true",
    ).toEqual([]);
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
    expect(read(BARREL)).toContain("VisibilityReason");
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
      "  dataChanged: (id: string) => void;",
      "  dataChanged: (id: string) => void;\n  ghostSlot: boolean;",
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
): { keys: string[]; spread: boolean; found: boolean } => {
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
  if (!literal) return { keys: [], spread: false, found: false };
  const keys: string[] = [];
  let spread = false;
  for (const prop of literal.properties) {
    if (ts.isSpreadAssignment(prop)) {
      spread = true;
      continue;
    }
    if (prop.name) keys.push(prop.name.getText(sf));
  }
  return { keys: keys.sort(), spread, found: true };
};

/** The mount must call narrowLayerApi(this). Parsed, not grepped: a comment
 *  mentioning the call must not satisfy the pin. */
const mountViolations = (src: string): string[] => {
  const sf = parse(CONTROLLER, src);
  const hits: string[] = [];
  let found = false;
  const visit = (node: ts.Node): void => {
    if (ts.isPropertyAssignment(node) && node.name.getText(sf) === "layerApiOf") {
      found = true;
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
  if (!found) hits.push(`${CONTROLLER}: layerApiOf not found`);
  return hits;
};

describe("LayerAPI mounted facade", () => {
  it("exposes exactly the contract members, never the controller", () => {
    // The mounted object is the runtime entry point: a member outside the
    // interface is a second entry point the type never showed. The key set is
    // compared with the interface AST, so there is no hand-copied list.
    const { keys, spread, found } = facadeKeys(read(CONTROLLER));
    expect(found, "narrowLayerApi facade object literal must exist").toBe(true);
    expect(spread, "a spread would hide the exposed key set").toBe(false);
    expect(keys).toEqual(publicInterfaceNames(read(QTYPE)));
    expect(mountViolations(read(CONTROLLER))).toEqual([]);
  });

  it("turns RED on an extra member", () => {
    const injected = read(CONTROLLER).replace(
      "  visibilityOf: id => ctrl.visibilityOf(id),",
      "  visibilityOf: id => ctrl.visibilityOf(id),\n  ui: ctrl.ui,",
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
      "  dataChanged: id => ctrl.dataChanged(id),",
      "",
    );
    expect(injected).not.toBe(read(CONTROLLER));
    const keys = new Set(facadeKeys(injected).keys);
    expect(publicInterfaceNames(read(QTYPE)).filter(key => !keys.has(key))).toEqual([
      "dataChanged",
    ]);
  });
});

describe("G5 public DOM surface", () => {
  it("keeps the public face to the sunset allowlist", () => {
    const hits = [...g5Hits(read(QTYPE), QTYPE), ...g5Hits(read(PUBLIC), PUBLIC)];
    // Prove the scan read real sources before trusting an empty result.
    expect(publicInterfaceNames(read(QTYPE)).length).toBeGreaterThan(20);
    expect(read(PUBLIC)).toContain("LAYER_API_CAPABILITIES");
    expect(hits.map(hit => `${hit.context}:${hit.token}`).sort()).toEqual(
      G5_ALLOWLIST.map(entry => `${entry.context}:${entry.token}`).sort(),
    );
    for (const entry of G5_ALLOWLIST) expect(entry.sunset).toBe(G5_SUNSET);
    expect(staleG5(hits)).toEqual([]);
  });

  it("turns RED on an allowlist entry whose token is gone", () => {
    expect(staleG5([], G5_RETIRED)).toEqual([
      "LayerAPI.registerLayer:HTMLElement (sunset v1.1)",
      "LayerAPI.getLayerPanes:L.Layer (sunset v1.1)",
    ]);
  });

  it("turns RED on a DOM or Leaflet token", () => {
    const inject = (member: string) =>
      read(QTYPE).replace("  view(): LayerView;", `  view(): LayerView;\n${member}`);
    const contexts = (src: string) =>
      g5Hits(src).map(hit => `${hit.context}:${hit.token}`);

    const dom = inject("  probeDom(el: HTMLElement): void;");
    expect(dom).not.toBe(read(QTYPE));
    expect(contexts(dom)).toContain("LayerAPI.probeDom:HTMLElement");

    const canvas = inject("  probeCanvas(el: HTMLCanvasElement): void;");
    expect(contexts(canvas)).toContain("LayerAPI.probeCanvas:HTMLCanvasElement");

    const leaflet = inject("  probeLayer(l: L.Layer): void;");
    expect(contexts(leaflet)).toContain("LayerAPI.probeLayer:L.Layer");
  });
});

/** The v1 contract copy: the machine half of the whitelist. The design note is
 *  local-only, so this tracked fixture is what CI can read. */
type DeferredSlot = { reason: string; card: string };
/** A slot that hands out a runtime object on purpose, with the first-party
 *  consumer and the ruling recorded as data. */
type PrivilegedSlot = { reason: string; card: string };
type SurfaceContract = {
  contract: string[];
  deferred: Record<string, DeferredSlot>;
  privileged: Record<string, PrivilegedSlot>;
  commands: string[];
  events: string[];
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

/** Slots whose declared face hands out a runtime object rather than a View
 *  subtree: Leaflet objects (\`L.\` tokens, in a return or in a callback
 *  parameter) or the registry record (\`LayerInfo\`). Derived from the
 *  interface AST, never from a copied list. */
const internalFaceSlots = (src: string): string[] => {
  const sf = parse(QTYPE, src);
  const slots: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isInterfaceDeclaration(node) && node.name.text === "LayerAPI") {
      for (const member of node.members) {
        const name = member.name?.getText(sf);
        if (!name) continue;
        if (!ts.isMethodSignature(member) && !ts.isPropertySignature(member)) continue;
        const face = member.getText(sf);
        if (/(^|[^A-Za-z0-9_.])L\.[A-Z]|\bLayerInfo\b/.test(face)) slots.push(name);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return slots.sort();
};

/** R8-R12: the first-party read face is declared data. Every internal-face
 *  slot is privileged, every privilege is live, in the contract, and reasoned
 *  with a real card; a derivation that finds nothing is a failure, not a pass. */
const privilegedViolations = (
  privileged: Readonly<Record<string, PrivilegedSlot>> | undefined,
  derived: readonly string[],
  slots: readonly string[],
  deferred: Readonly<Record<string, unknown>> = {},
): string[] => {
  const hits: string[] = [];
  if (privileged === undefined) {
    // Fail closed: a missing section must never read as "no privileges".
    return ["R13 privileged section missing from the surface contract"];
  }
  const pinned = new Set(Object.keys(privileged));
  for (const name of pinned) {
    if (name in deferred) hits.push(`R14 ${name}: both deferred and privileged`);
  }
  for (const name of derived) {
    if (!pinned.has(name)) hits.push(`R8 ${name}: internal face not privileged`);
  }
  for (const name of pinned) {
    if (!derived.includes(name))
      hits.push(`R9 ${name}: privileged but no internal face`);
  }
  for (const name of pinned) {
    if (!slots.includes(name))
      hits.push(`R10 ${name}: privileged entry is not a contract slot`);
  }
  for (const [name, entry] of Object.entries(privileged)) {
    if (entry.reason.trim() === "") hits.push(`R11 ${name}: empty reason`);
    if (!/^#\d+$/.test(entry.card))
      hits.push(`R11 ${name}: card must be a real GitHub id`);
  }
  if (derived.length === 0)
    hits.push("R12 anti-vacuous: no internal face slot derived");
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
  },
  interfaceNames: readonly string[],
  pinned: Pick<SurfaceContract, "commands" | "events">,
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
  return hits;
};

describe("LayerAPI v1 contract copy", () => {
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

  it("keeps the first-party read face declared", () => {
    const surface = readSurface();
    expect(
      privilegedViolations(
        surface.privileged,
        internalFaceSlots(read(QTYPE)),
        surface.contract,
        surface.deferred,
      ),
    ).toEqual([]);
  });

  it("turns RED on an undeclared first-party read", () => {
    const surface = readSurface();
    const privileged = { ...surface.privileged };
    delete privileged.forEachPoint;
    expect(
      has(
        privilegedViolations(
          privileged,
          internalFaceSlots(read(QTYPE)),
          surface.contract,
        ),
        "R8 forEachPoint",
      ),
    ).toBe(true);
  });

  it("turns RED on a stale privilege", () => {
    const surface = readSurface();
    const privileged = {
      ...surface.privileged,
      view: { reason: "injected", card: "#1776" },
    };
    expect(
      has(
        privilegedViolations(
          privileged,
          internalFaceSlots(read(QTYPE)),
          surface.contract,
        ),
        "R9 view",
      ),
    ).toBe(true);
  });

  it("turns RED on a slot classified twice", () => {
    const surface = readSurface();
    const privileged = {
      ...surface.privileged,
      registerLayerType: { reason: "injected", card: "#1776" },
    };
    expect(
      has(
        privilegedViolations(
          privileged,
          internalFaceSlots(read(QTYPE)),
          surface.contract,
          surface.deferred,
        ),
        "R14 registerLayerType",
      ),
    ).toBe(true);
  });

  it("turns RED when the privileged section is missing", () => {
    expect(privilegedViolations(undefined, internalFaceSlots(read(QTYPE)), [])).toEqual(
      ["R13 privileged section missing from the surface contract"],
    );
  });

  it("turns RED on an empty privilege reason", () => {
    const surface = readSurface();
    const privileged = {
      ...surface.privileged,
      layers: { reason: "  ", card: "#1776" },
    };
    expect(
      has(
        privilegedViolations(
          privileged,
          internalFaceSlots(read(QTYPE)),
          surface.contract,
        ),
        "R11 layers: empty",
      ),
    ).toBe(true);
  });

  it("derives the internal face from the interface AST", () => {
    const injected =
      "interface LayerAPI { view: () => View; ghost: L.Marker; record: readonly LayerInfo[]; }";
    expect(internalFaceSlots(injected)).toEqual(["ghost", "record"]);
    expect(internalFaceSlots("interface LayerAPI { view: () => View; }")).toEqual([]);
  });
});

describe("G1 derived types are readonly", () => {
  /** file -> the named types whose every member must be readonly. */
  const READONLY_TYPES: readonly (readonly [string, readonly string[]])[] = [
    ["foliplus/js/core/layer/resolve/tree.ts", ["ParentView"]],
    ["foliplus/js/core/layer/resolve/aggregate.ts", ["RoleAggregates"]],
    ["foliplus/js/core/layer/model/filterAst.ts", ["LayerFilterModel"]],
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
