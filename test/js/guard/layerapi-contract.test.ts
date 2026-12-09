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
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { globSync } from "tinyglobby";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { LAYER_API_CAPABILITIES } from "#core/layer/index.js";

const ROOT = resolve(".");
const CONST = "foliplus/js/core/layer/const.ts";
const API = "foliplus/js/core/layer/api.ts";
const CONTROLLER = "foliplus/js/control/LayerControl/controller.ts";
const QTYPE = "foliplus/js/core/layer/query/type.ts";
const BARREL = "foliplus/js/core/layer/index.ts";
const DOC = "doc/source/guide/layer-api.md";
const DOC_START = "<!-- layer-api-surface-start -->";
const DOC_END = "<!-- layer-api-surface-end -->";
const VAR = "LAYER_API_CAPABILITIES";

/** Files allowed to mention the table: declaration, barrel, derived type, and
 *  the two implementations. A new consumer must be added here deliberately. */
const OWNER_FILES: readonly string[] = [CONST, BARREL, QTYPE, API, CONTROLLER].sort();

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
  visit(parse(CONST, src));
  const payload = table && isFrozenCall(table) ? unwrap(table.arguments[0]) : undefined;
  if (!payload || !ts.isObjectLiteralExpression(payload)) {
    return [`${CONST}: ${VAR} must be Object.freeze({...}) at the top level`];
  }
  const props = new Map<string, ts.ObjectLiteralElementLike>();
  for (const prop of payload.properties) {
    if (ts.isPropertyAssignment(prop) && ts.isIdentifier(prop.name)) {
      props.set(prop.name.text, prop);
    }
  }
  const version = props.get("version");
  if (
    !version ||
    !ts.isPropertyAssignment(version) ||
    !ts.isNumericLiteral(version.initializer) ||
    version.initializer.text !== "1"
  ) {
    hits.push(`${CONST}: capabilities.version must be the literal 1`);
  }
  // S3/S4 are deferred: the public capabilities table must not advertise an
  // extensions namespace at all. A reintroduced property is a RED guard hit,
  // not a null default that third parties can feature-detect forever.
  if (props.has("extensions")) {
    hits.push(`${CONST}: capabilities must not expose extensions`);
  }
  const frozenObject = (name: string): Map<string, ts.Node> | undefined => {
    const prop = props.get(name);
    if (!prop || !ts.isPropertyAssignment(prop)) return undefined;
    const init = prop.initializer;
    const inner = isFrozenCall(init) ? unwrap(init.arguments[0]) : undefined;
    if (!inner || !ts.isObjectLiteralExpression(inner)) {
      hits.push(`${CONST}: capabilities.${name} must be Object.freeze({...})`);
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
        hits.push(`${CONST}: register.${bit} must be a literal boolean`);
      }
    }
  }
  const filter = frozenObject("filter");
  if (filter) {
    const hosts = filter.get("hosts");
    if (!hosts || hosts.kind !== ts.SyntaxKind.TrueKeyword) {
      hits.push(`${CONST}: filter.hosts must be true (the host is implemented)`);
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

/** Legacy DOM/Leaflet tokens still on the public LayerAPI. This is an
 *  additive allowlist: v1.1 removes the signatures, so every entry names its
 *  sunset and is stale-checked. A fourth DOM token is a new escape hatch and
 *  fails without an entry. */
type G5Allow = { file: string; anchor: string; reason: string; sunset: string };
const G5_ALLOW: readonly G5Allow[] = [
  {
    file: QTYPE,
    anchor: "registerLayer: (opts: RegisterLayerOpts) => HTMLElement | null;",
    reason: "legacy row element; v1.1 returns void and the row is read through view()",
    sunset: "v1.1",
  },
  {
    file: QTYPE,
    anchor: "getLayerPanes: (layer: L.Layer) => string[];",
    reason: "legacy Leaflet parameter; v1.1 takes the layer id",
    sunset: "v1.1",
  },
  {
    file: QTYPE,
    anchor: "getLayersByType:",
    reason: "legacy return field layer; v1.1 drops it",
    sunset: "v1.1",
  },
];

/** DOM/Leaflet type tokens that must not grow on the public face. Concrete
 *  geometry types are not the opaque escape hatch this rule is about. */
const isG5Token = (text: string): boolean =>
  text.endsWith("Element") ||
  (text.startsWith("L.") && text !== "L.Marker" && text !== "L.CircleMarker");

type G5Hit = { context: string; text: string; token: string };

/** Every DOM/Leaflet type token in the public type file, with the declaration
 *  (and LayerAPI member) that owns it. AST-based, so comments cannot satisfy or
 *  trip it. */
const g5Hits = (src: string): G5Hit[] => {
  const sf = parse(QTYPE, src);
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

/** G5 violations: non-empty source, structured allow entries, each allow
 *  matching exactly one hit, every hit covered. */
const g5Violations = (src: string, allow: readonly G5Allow[]): string[] => {
  if (src.trim().length === 0) return [`{QTYPE}: empty source`];
  const hits = g5Hits(src);
  const problems: string[] = [];
  const covered = new Set<number>();
  for (const entry of allow) {
    if (entry.file !== QTYPE) {
      problems.push(`G5 allow ${entry.anchor}: file must be ${QTYPE}`);
    }
    if (!entry.reason.trim()) {
      problems.push(`G5 allow ${entry.anchor}: reason is empty`);
    }
    if (entry.sunset !== "v1.1") {
      problems.push(`G5 allow ${entry.anchor}: sunset must be v1.1`);
    }
    const matched = hits
      .map((hit, index) => ({ hit, index }))
      .filter(({ hit }) => hit.text.includes(entry.anchor));
    if (matched.length !== 1) {
      problems.push(
        `G5 allow ${entry.anchor}: matched ${matched.length} DOM token(s), expected exactly 1 (stale or ambiguous)`,
      );
      continue;
    }
    covered.add(matched[0].index);
  }
  hits.forEach((hit, index) => {
    if (!covered.has(index)) {
      problems.push(`unallowlisted ${hit.token} in ${hit.context}`);
    }
  });
  return problems;
};

describe("LayerAPI capability contract", () => {
  const sources = productionSources();

  it("publishes one frozen table whose advertised bits are implemented", () => {
    expect(LAYER_API_CAPABILITIES.version).toBe(1);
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

  it("declares the table exactly once, in const.ts", () => {
    expect(declarationFiles(sources)).toEqual([CONST]);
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
    expect(structuralViolations(read(CONST))).toEqual([]);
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
    expect(read(CONST)).toBe(read(CONST));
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
    expect(declarationFiles(mentioned)).toEqual([CONST]);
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
    expect(declarationFiles(sources)).toEqual([CONST]);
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
    const mutable = read(CONST).replace(
      `const ${VAR} = Object.freeze({`,
      `const ${VAR} = ({`,
    );
    expect(structuralViolations(mutable).length).toBeGreaterThan(0);
    const unfrozenRegister = read(CONST).replace(
      "register: Object.freeze({",
      "register: ({",
    );
    expect(structuralViolations(unfrozenRegister).length).toBeGreaterThan(0);
    expect(structuralViolations(read(CONST))).toEqual([]);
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

describe("G5 legacy DOM surface", () => {
  it("allowlists every DOM/Leaflet token on the public face for v1.1", () => {
    expect(
      g5Violations(read(QTYPE), G5_ALLOW),
      "every legacy DOM token needs a sunset allow entry",
    ).toEqual([]);
  });

  it("turns RED on a stale allowlist anchor", () => {
    const stale = G5_ALLOW.map((entry, index) =>
      index === G5_ALLOW.length - 1
        ? { ...entry, anchor: "getLayersByTypeGone:" }
        : entry,
    );
    const problems = g5Violations(read(QTYPE), stale);
    expect(problems.some(p => /matched 0 DOM token/.test(p))).toBe(true);
    expect(problems).toContain("unallowlisted L.Layer in LayerAPI.getLayersByType");
  });

  it("turns RED on a fourth DOM token", () => {
    const injected = read(QTYPE).replace(
      "  view(): LayerView;",
      "  view(): LayerView;\n  probeDom(el: HTMLElement): void;",
    );
    expect(injected).not.toBe(read(QTYPE));
    expect(g5Violations(injected, G5_ALLOW)).toContain(
      "unallowlisted HTMLElement in LayerAPI.probeDom",
    );
    const canvas = read(QTYPE).replace(
      "  view(): LayerView;",
      "  view(): LayerView;\n  probeCanvas(el: HTMLCanvasElement): void;",
    );
    expect(g5Violations(canvas, G5_ALLOW)).toContain(
      "unallowlisted HTMLCanvasElement in LayerAPI.probeCanvas",
    );
  });

  it("turns RED when an allow entry loses its sunset", () => {
    const bad = G5_ALLOW.map((entry, index) =>
      index === 0 ? { ...entry, sunset: "" } : entry,
    );
    expect(
      g5Violations(read(QTYPE), bad).some(p => /sunset must be v1\.1/.test(p)),
    ).toBe(true);
  });
});
