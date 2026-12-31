// test/js/guard/naming-convention.test.ts — the core naming conventions with a
// burn-down baseline: pure camelCase (no embedded acronym runs), first-letter
// propriety per identifier kind, no snake_case in JS identifiers, and UPPER_SNAKE
// for module/class-level static-data constants.
//
// Rule set (rules 1, 2, 3 and 4 of the naming-convention audit, this guard's
// scope):
//   RULE 1  pure camel: no run of 2+ consecutive uppercase that is not a single
//           leading letter starting a word (LayerAPI -> LayerApi, baseURL ->
//           baseUrl, layerID -> layerId; zIndex / ZArgs / setZOverride are the
//           allowed single-letter-acronym shape).
//   RULE 2  first letter: class/interface/type alias/enum names are PascalCase;
//           variables/params/functions/methods/properties are lowerCamelCase.
//           An all-caps name is legal only on a const binding or a static class
//           constant; on a function/let/param it is a camel-case violation. A
//           class-valued binding (new X(), defineControl(...), this.constructor,
//           MODE_MAP[mode], class {}), a leading-underscore private field
//           (_map), a single-letter shorthand (T, K, V, i), a $ operator name
//           (the geocode normalizer $op DSL) and an all-caps parameter (CONFIG)
//           are the deliberate exceptions — an all-caps parameter keeps the
//           acronym rule (R1) but not the first-letter rule (R2).
//   RULE 3  no snake_case in JS identifiers (foo_bar): leading _ is the private
//           / unused-param marker and is allowed; interface and type-literal
//           members are exempt because they mirror cross-language wire contracts
//           (CONFIG snake_case keys are pinned by config-contract-keys).
//   RULE 4  UPPER_SNAKE for module/class-level const whose initializer is a
//           scalar literal, an `as const` assertion, or a plain object literal
//           (a static data table / method dispatch table); a mutable handle
//           (CONFIG as ConfigX, Object.keys(...), a singleton service object)
//           stays camelCase. The object-literal arm is what the s4w21-2
//           adjudication pins: a module-level const object literal is a
//           constant table, so a camelCase one is RED unless it is a reviewed
//           singleton service handle (CONST_UPPER_ALLOWED).
//
// Boolean-prefix ruling (recorded): a bare-adjective or bare-past-participle
// boolean (focused / hidden / changed / …) is NOT exempt from the
// is/has/can prefix convention. The existing occurrences are a burn-down batch
// (236 production + 153 test sites, measured), renamed to isFocused / isHidden /
// isChanged and landing with the JS naming batch; a new bare-adjective boolean
// in foliplus/js is a naming violation under RULE 2's first-letter propriety
// and the boolean-prefix convention, not a reviewable allowance.
//
// Exclusions: only declaration identifiers are scanned (a DOM/Leaflet member
// name like classList/innerHTML appears as a property access, not a definition,
// so external API names are inherently out). An `as` cast type mirrors an
// external API shape (L.CRS as { Baidu }, window.L as { MarkerClusterGroup })
// and is not scanned; object-literal keys and their accessor names are property
// names, not declarations. String literals and comments are not identifiers.
// test/js is out of scope (fixtures and mocks create noise; a follow-up guard
// can mirror the production scan). config-schema.ts is a generated CONFIG wire
// contract (snake_case by design, pinned by config-contract-keys) and is exempt
// at file level.
//
// The existing violations are a burn-down baseline: one row per file with the
// exact acronym count. A count that grows, a file that stops violating, or a
// file that disappears is RED, so the baseline can only shrink.
import { sourceFile } from "./kit/ast.js";
import { productionSources } from "./kit/sourceScan.js";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();

// ── predicates ────────────────────────────────────────────────────────────────

const UPPER_SNAKE = /^[A-Z][A-Z0-9]*(_[A-Z0-9]+)*$/;
const ALL_CAPS = /^[A-Z0-9_]+$/;
const isUpperSnake = (name: string): boolean => UPPER_SNAKE.test(name);
const isAllCapsish = (name: string): boolean => ALL_CAPS.test(name);
const isPascal = (name: string): boolean => /^[A-Z]/.test(name);
const isCamel = (name: string): boolean => /^[a-z]/.test(name);
const isPrivateish = (name: string): boolean => name.startsWith("_");
const isDollar = (name: string): boolean => name.startsWith("$");

/** The acronym run in `name` that violates the pure-camel rule, or null.
 *
 *  A maximal run of consecutive uppercase letters is an acronym unless it is a
 *  single leading letter that starts the next word: `zIndex` (run `ZI` followed
 *  by `n`) and `ZArgs` (run `ZA` followed by `r`) are the allowed single-letter
 *  shape, while `LayerAPI` (run `API` at the end), `LayerUI` (run `UI` at the
 *  end) and `UiIntent` (run `UII` followed by `n`, acronym length 2) are not. */
const acronymRun = (name: string): string | null => {
  for (let i = 0; i < name.length; i += 1) {
    if (/[A-Z]/.test(name[i])) {
      let j = i;
      while (j < name.length && /[A-Z]/.test(name[j])) j += 1;
      const runLength = j - i;
      const followedByLower = j < name.length && /[a-z]/.test(name[j]);
      const acronymLength = followedByLower ? runLength - 1 : runLength;
      if (acronymLength >= 2) return name.slice(i, j);
      i = j;
    }
  }
  return null;
};

/** True when `name` has an underscore that is not a leading private marker:
 *  `foo_bar` (snake) is a violation; `_foo` (private field / unused param) is
 *  allowed; `foo_` (trailing) is a violation. All-caps names are handled by the
 *  UPPER_SNAKE rule, not here. */
const hasSnake = (name: string): boolean => {
  if (!name.includes("_")) return false;
  if (name.startsWith("_")) return name.slice(1).includes("_");
  return true;
};

/** Pure static data: a scalar literal or an explicit `as const` assertion. A
 *  mutable handle (CONFIG as ConfigX, Object.keys(...), an empty array holder)
 *  is NOT static data and stays camelCase, so the rule has a clean distinction
 *  between a vocabulary constant and an instance handle. */
const isStaticData = (node: ts.Node | undefined): boolean => {
  if (!node) return false;
  if (
    ts.isStringLiteral(node) ||
    ts.isNumericLiteral(node) ||
    ts.isBigIntLiteral(node)
  ) {
    return true;
  }
  if (
    node.kind === ts.SyntaxKind.TrueKeyword ||
    node.kind === ts.SyntaxKind.FalseKeyword ||
    node.kind === ts.SyntaxKind.NullKeyword
  ) {
    return true;
  }
  if (ts.isNoSubstitutionTemplateLiteral(node)) return true;
  if (ts.isRegularExpressionLiteral(node)) return true;
  // Only `as const` makes a literal type; `as ConfigX` is a cast of a handle.
  // `node.type.kind` is not ConstKeyword for `as const` (the type node is not a
  // keyword token), so compare the type's source text instead: `as const` spans
  // exactly "const", while `as ConfigX` spans the referenced name.
  if (ts.isAsExpression(node)) {
    return node.type.getText(node.type.getSourceFile()).trim() === "const";
  }
  if (ts.isPrefixUnaryExpression(node)) {
    const op = node.operator;
    if (
      op === ts.SyntaxKind.MinusToken ||
      op === ts.SyntaxKind.PlusToken ||
      op === ts.SyntaxKind.TildeToken
    ) {
      return isStaticData(node.operand);
    }
    return false;
  }
  if (ts.isParenthesizedExpression(node)) return isStaticData(node.expression);
  return false;
};

/** A value binding that holds a class or constructor: `const X = class {...}`,
 *  `const LayerControl = defineControl(...)`, `const Ctor = this.constructor`,
 *  `const ModeClass = MODE_MAP[mode]`, `const Alias = SomeClass`. Such a binding
 *  is PascalCase by the class convention, not a lowerCamelCase value. The
 *  predicate is deliberately narrow — only a class literal, the control-class
 *  factory, a constructor handle (`new`), a PascalCase identifier reference, a
 *  `constructor` member or an all-caps class-map lookup — so an ordinary
 *  PascalCase factory/property/index binding is NOT exempt and is flagged. */
const isClassLikeBinding = (init: ts.Node | undefined): boolean => {
  if (!init) return false;
  if (ts.isClassExpression(init)) return true;
  if (ts.isNewExpression(init)) return true;
  if (ts.isCallExpression(init)) {
    const callee = init.expression;
    const name = ts.isIdentifier(callee)
      ? callee.text
      : ts.isPropertyAccessExpression(callee)
        ? callee.name.text
        : "";
    return name === "defineControl" || name === "registerControl";
  }
  if (ts.isIdentifier(init) && isPascal(init.text)) return true;
  if (ts.isPropertyAccessExpression(init)) return init.name.text === "constructor";
  if (ts.isElementAccessExpression(init)) {
    return ts.isIdentifier(init.expression) && isAllCapsish(init.expression.text);
  }
  if (ts.isAsExpression(init)) return isClassLikeBinding(init.expression);
  if (ts.isParenthesizedExpression(init)) return isClassLikeBinding(init.expression);
  return false;
};

/** Generated CONFIG wire contract: snake_case keys are the cross-language
 *  payload (pinned by config-contract-keys) and are not a JS naming choice. */
const EXEMPT_FILES = new Set(["foliplus/js/config-schema.ts"]);

// ── scan ──────────────────────────────────────────────────────────────────────

type Rule = "acronym" | "firstLetter" | "snake" | "constUpper";

type Violation = {
  readonly rule: Rule;
  readonly line: number;
  readonly name: string;
};

type ScanOptions = {
  readonly classLike?: boolean;
  readonly isConst?: boolean;
  readonly isStaticDataInit?: boolean;
  readonly isConstLevel?: boolean;
  readonly isTypeMember?: boolean;
  readonly isParam?: boolean;
};

/** Scan one source and return the naming violations it declares. A declaration
 *  site is reported once (a `const` is one variable declaration, checked for the
 *  camel rules once and for the UPPER_SNAKE rule additionally). */
const scanSource = (file: string, src: string): Violation[] => {
  if (EXEMPT_FILES.has(file)) return [];
  const sf = sourceFile(file, src);
  const out: Violation[] = [];

  const check = (
    name: string,
    line: number,
    kind: "type" | "value",
    opts: ScanOptions,
  ): void => {
    if (!name) return;
    const isTypePosition = kind === "type";
    // An all-caps name is the constant shape and is only legal on a const
    // binding; on a function/let/param it is a camel-case violation (R1 + R2).
    const isConstName = isAllCapsish(name) && opts.isConst === true;
    const acr = acronymRun(name);
    if (acr && !isConstName) out.push({ rule: "acronym", line, name });
    if (hasSnake(name) && !isAllCapsish(name) && !opts.isTypeMember) {
      out.push({ rule: "snake", line, name });
    }
    if (isTypePosition) {
      if (!isPascal(name)) out.push({ rule: "firstLetter", line, name });
    } else {
      const ok =
        isCamel(name) ||
        isPrivateish(name) ||
        isConstName ||
        isDollar(name) ||
        // A single-letter name (T, K, V, i, n) is a loop counter, a generic
        // shorthand or the translator alias — it carries no case propriety.
        name.length === 1 ||
        opts.classLike === true ||
        (opts.isConst === true && opts.isStaticDataInit === true) ||
        // Option B: an all-caps parameter is the config/key shorthand (CONFIG,
        // KEY, T); it keeps the acronym rule (R1) but not the first-letter rule.
        (opts.isParam === true && isAllCapsish(name));
      if (!ok) out.push({ rule: "firstLetter", line, name });
    }
  };

  /** A bare `_`/`__` positional parameter is an unused placeholder, never a
   *  naming decision. */
  const isPlaceholder = (name: string): boolean => name === "_" || name === "__";

  /** Scan a function-like node's parameters: every named identifier parameter is
   *  a value declaration (camelCase + acronym + snake), placeholders excluded. */
  const checkParams = (params: readonly ts.ParameterDeclaration[]): void => {
    for (const p of params) {
      if (ts.isIdentifier(p.name) && !isPlaceholder(p.name.text)) {
        check(p.name.text, lineOf(p), "value", { isParam: true });
      }
    }
  };

  const checkConstUpper = (
    name: string,
    line: number,
    init: ts.Node | undefined,
  ): void => {
    if (!name) return;
    // RULE 4: static data (scalar / as-const) OR a plain object literal (a
    // constant table / method dispatch table). A call initializer (a handle), a
    // Map/WeakMap/class instance and a function value are not static data and
    // are not object literals, so they stay camelCase.
    const isTable =
      isStaticData(init) || (init !== undefined && ts.isObjectLiteralExpression(init));
    if (!isTable) return;
    if (!isUpperSnake(name)) out.push({ rule: "constUpper", line, name });
  };

  const lineOf = (node: ts.Node): number =>
    sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;

  const visit = (
    node: ts.Node,
    ctx: {
      inClass: boolean;
      funcDepth: number;
      isTypeMember?: boolean;
      inObjectLiteral?: boolean;
    },
  ): void => {
    const { inClass, funcDepth } = ctx;

    if (ts.isClassDeclaration(node) && node.name) {
      check(node.name.text, lineOf(node), "type", {});
      ts.forEachChild(node, child => visit(child, { inClass: true, funcDepth }));
      return;
    }
    if (ts.isInterfaceDeclaration(node) && node.name) {
      check(node.name.text, lineOf(node), "type", {});
      ts.forEachChild(node, child =>
        visit(child, { inClass, funcDepth, isTypeMember: true }),
      );
      return;
    }
    if (ts.isTypeAliasDeclaration(node) && node.name) {
      check(node.name.text, lineOf(node), "type", {});
      ts.forEachChild(node, child =>
        visit(child, { inClass, funcDepth, isTypeMember: true }),
      );
      return;
    }
    if (ts.isEnumDeclaration(node) && node.name) {
      check(node.name.text, lineOf(node), "type", {});
      return;
    }
    if (ts.isFunctionDeclaration(node)) {
      if (node.name) check(node.name.text, lineOf(node), "value", {});
      checkParams(node.parameters);
      if (node.body) visit(node.body, { inClass, funcDepth: funcDepth + 1 });
      return;
    }
    if (ts.isVariableStatement(node)) {
      const isModuleLevel = funcDepth === 0 && !inClass;
      for (const decl of node.declarationList.declarations) {
        if (!ts.isIdentifier(decl.name)) continue;
        const isConst = (node.declarationList.flags & ts.NodeFlags.Const) !== 0;
        const line = lineOf(decl);
        const classLike = isClassLikeBinding(decl.initializer);
        const staticInit = isStaticData(decl.initializer);
        check(decl.name.text, line, "value", {
          classLike,
          isConst,
          isStaticDataInit: staticInit,
        });
        if (isConst && isModuleLevel) {
          checkConstUpper(decl.name.text, line, decl.initializer);
        }
        // Recurse into the initializer so a const-arrow's parameters and body
        // (const createControlEnv = (CONFIG, icon) => {}) are scanned too.
        if (decl.initializer) {
          visit(decl.initializer, { inClass, funcDepth });
        }
      }
      return;
    }
    if (ts.isMethodDeclaration(node)) {
      if (node.name && ts.isIdentifier(node.name)) {
        check(node.name.text, lineOf(node), "value", {});
      }
      checkParams(node.parameters);
      if (node.body) visit(node.body, { inClass, funcDepth: funcDepth + 1 });
      return;
    }
    if (ts.isPropertyDeclaration(node) && node.name && ts.isIdentifier(node.name)) {
      const line = lineOf(node);
      const isStatic =
        ts.getModifiers(node)?.some(m => m.kind === ts.SyntaxKind.StaticKeyword) ??
        false;
      // A static class property is a class-level constant (all-caps legal);
      // an instance property is a per-instance field (lowerCamelCase).
      check(node.name.text, line, "value", { isConst: isStatic });
      if (inClass && isStatic) {
        checkConstUpper(node.name.text, line, node.initializer);
      }
      return;
    }
    if (ts.isPropertySignature(node) && node.name && ts.isIdentifier(node.name)) {
      check(node.name.text, lineOf(node), "value", { isTypeMember: true });
      return;
    }
    if (ts.isMethodSignature(node) && node.name && ts.isIdentifier(node.name)) {
      check(node.name.text, lineOf(node), "value", { isTypeMember: true });
      return;
    }
    if (
      (ts.isGetAccessorDeclaration(node) || ts.isSetAccessorDeclaration(node)) &&
      node.name &&
      ts.isIdentifier(node.name)
    ) {
      // An object-literal getter/setter name is a property key (like an object
      // key), not a declaration; only a class accessor is a real identifier.
      if (!ctx.inObjectLiteral) check(node.name.text, lineOf(node), "value", {});
      return;
    }
    if (
      ts.isFunctionExpression(node) ||
      ts.isArrowFunction(node) ||
      ts.isConstructorDeclaration(node)
    ) {
      checkParams(node.parameters);
      if (node.body) visit(node.body, { inClass, funcDepth: funcDepth + 1 });
      return;
    }
    // An `as` assertion casts to a shape mirroring an external API (e.g.
    // `L.CRS as { Baidu?: L.CRS }`, `window.L as { MarkerClusterGroup?: ... }`).
    // The cast TYPE is not our declaration; scan the value side, skip the type.
    if (ts.isAsExpression(node)) {
      visit(node.expression, ctx);
      return;
    }
    // Object-literal keys (and accessor names on them) are property names, not
    // declarations; recurse for nested functions but keep the key out of scope.
    if (ts.isObjectLiteralExpression(node)) {
      ts.forEachChild(node, child => visit(child, { ...ctx, inObjectLiteral: true }));
      return;
    }
    ts.forEachChild(node, child => visit(child, ctx));
  };

  visit(sf, { inClass: false, funcDepth: 0 });
  return out;
};

/** Per-file acronym violation counts across every production source. */
const acronymCounts = (sources: ReadonlyMap<string, string>): Map<string, number> => {
  const counts = new Map<string, number>();
  for (const [file, src] of sources) {
    const n = scanSource(file, src).filter(v => v.rule === "acronym").length;
    if (n > 0) counts.set(file, n);
  }
  return counts;
};

// ── baseline ──────────────────────────────────────────────────────────────────

/** Burn-down baseline: one row per file with the exact acronym count and a
 *  reason naming the identifiers and the acronym run. A count that grows, a
 *  file that stops violating, or a file that disappears is RED, so the table
 *  can only shrink. Reasons are >= 20 characters (auditable). */
const ACRONYM_BASELINE: Readonly<Record<string, { count: number; reason: string }>> = {
  "foliplus/js/control/ExportControl/manager.ts": {
    count: 1,
    reason: "attachUI method: the UI acronym must be attachUi",
  },
  "foliplus/js/control/ExportControl/renderer/index.ts": {
    count: 1,
    reason: "renderPaneSVG method: the SVG acronym must be renderPaneSvg",
  },
  "foliplus/js/control/ExportControl/renderer/marker.ts": {
    count: 1,
    reason: "rootCS const: the CS acronym must be rootCs",
  },
  "foliplus/js/control/ExportControl/renderer/markerIcon.ts": {
    count: 7,
    reason:
      "iconCS/iconDX/iconDY/iconDW/iconDH/rootCS/textCS locals: the CS/DX/DY/DW/DH acronyms must be lowercased (iconCs, iconDx, ...)",
  },
  "foliplus/js/control/ExportControl/renderer/svg.ts": {
    count: 1,
    reason: "renderPaneSVG const: the SVG acronym must be renderPaneSvg",
  },
  "foliplus/js/control/ExportControl/renderer/util.ts": {
    count: 1,
    reason:
      "inlineSVGComputedStyles const: the SVG acronym must be inlineSvgComputedStyles",
  },
  "foliplus/js/control/FullscreenControl/logic.ts": {
    count: 1,
    reason: "updateUI const: the UI acronym must be updateUi",
  },
  "foliplus/js/control/HeatmapControl/template.ts": {
    count: 1,
    reason: "panelContentHTML const: the HTML acronym must be panelContentHtml",
  },
  "foliplus/js/control/HeatmapControl/ui/type.ts": {
    count: 1,
    reason: "HeatmapControlUI interface: the UI acronym must be HeatmapControlUi",
  },
  "foliplus/js/control/LayerControl/controller.ts": {
    count: 1,
    reason: "attachUI method: the UI acronym must be attachUi",
  },
  "foliplus/js/control/LayerControl/domain/filterHost.ts": {
    count: 1,
    reason: "getUI property: the UI acronym must be getUi",
  },
  "foliplus/js/control/LayerControl/ui/index.ts": {
    count: 2,
    reason:
      "LayerUI class + attachUI method: the UI acronym must be LayerUi / attachUi",
  },
  "foliplus/js/control/LayerControl/ui/lifecycle.ts": {
    count: 2,
    reason:
      "attachUI const (line 135) + attachUI property (line 810): the UI acronym must be attachUi",
  },
  "foliplus/js/control/LayerControl/ui/surface.ts": {
    count: 1,
    reason: "LayerUI interface: the UI acronym must be LayerUi",
  },
  "foliplus/js/control/LayerControl/util.ts": {
    count: 1,
    reason: "getTypeSVG const: the SVG acronym must be getTypeSvg",
  },
  "foliplus/js/control/SearchControl/index.ts": {
    count: 1,
    reason: "createDOM method: the DOM acronym must be createDom",
  },
  "foliplus/js/core/event/eventBus.ts": {
    count: 1,
    reason:
      "EventSubscriptionAPI interface: the API acronym must be EventSubscriptionApi",
  },
  "foliplus/js/core/geocode/mapProvider.ts": {
    count: 1,
    reason: "withMapCRS const: the CRS acronym must be withMapCrs",
  },
  "foliplus/js/core/layer/query/type.ts": {
    count: 1,
    reason:
      "LayerUIIntentCommand interface: the UI acronym must be LayerUiIntentCommand",
  },
  "foliplus/js/core/lifecycle/defineControl.ts": {
    count: 1,
    reason: "CONFIG parameter: the all-caps config shorthand must be config",
  },
  "foliplus/js/core/sanitize.ts": {
    count: 2,
    reason: "parseSVG + safeSVG consts: the SVG acronym must be parseSvg / safeSvg",
  },
};

/** Reviewed module-level const object literals that stay camelCase: each is a
 *  singleton service object (the module's public service surface) whose methods
 *  read/write live state, not a static name -> handler dispatch table. A stale row
 *  (the camelCase object literal is gone or renamed) is RED; a second camelCase
 *  module-level const object literal that is not here is RED by the no-debt
 *  test. Exact file + name, so the row can only shrink. */
type ConstUpperAllowance = {
  readonly file: string;
  readonly name: string;
  readonly reason: string;
};
const CONST_UPPER_ALLOWED: readonly ConstUpperAllowance[] = [
  {
    file: "foliplus/js/core/layer/runtime/revisionStore.ts",
    name: "revisionStore",
    reason:
      "singleton revision-store service handle: the exported object exposes stateful get/bump/delete methods over a module-level Map, not a static dispatch table",
  },
  {
    file: "foliplus/js/core/persistence/storage.ts",
    name: "platformStorage",
    reason:
      "singleton storage-port handle: the exported object exposes read/write/remove methods over the platform localStorage seam, not a static dispatch table",
  },
  {
    file: "foliplus/js/platform/dom.ts",
    name: "dom",
    reason:
      "singleton DOM utility namespace: the exported object exposes element/attribute helpers that create and mutate DOM nodes, not a static dispatch table",
  },
];

// ── tests ─────────────────────────────────────────────────────────────────────

describe("naming convention", () => {
  const sources = productionSources(ROOT);
  it("scans the real production tree, not an empty walk", () => {
    expect(sources.size).toBeGreaterThan(400);
  });

  it("keeps every production identifier on the naming rules", () => {
    const acronym = acronymCounts(sources);
    const expected = Object.entries(ACRONYM_BASELINE).map(
      ([file, row]) => `${file}:${row.count}`,
    );
    expect(
      [...acronym].map(([file, count]) => `${file}:${count}`),
      "acronym counts must match the burn-down baseline exactly",
    ).toEqual(expected);
  });

  it("keeps first-letter, snake_case and UPPER_SNAKE clean (no existing debt)", () => {
    const problems: string[] = [];
    for (const [file, src] of sources) {
      for (const v of scanSource(file, src)) {
        if (v.rule === "acronym") continue;
        // RULE 4's object-literal arm has a reviewed singleton-handle allowance;
        // every other constUpper violation (scalar / as-const / unallowed table)
        // is a real debt entry.
        if (
          v.rule === "constUpper" &&
          CONST_UPPER_ALLOWED.some(a => a.file === file && a.name === v.name)
        ) {
          continue;
        }
        problems.push(`${file}:${v.line} ${v.rule} ${v.name}`);
      }
    }
    expect(problems).toEqual([]);
  });

  it("keeps the object-literal allowance exact, non-empty and non-stale", () => {
    expect(CONST_UPPER_ALLOWED.length).toBeGreaterThan(0);
    // The live set: every module-level camelCase const object literal (and any
    // scalar/as-const constUpper violation) the scan actually sees.
    const live = new Set<string>();
    for (const [file, src] of sources) {
      for (const v of scanSource(file, src)) {
        if (v.rule === "constUpper") live.add(`${file}:${v.name}`);
      }
    }
    // Every allowance is a live violation (non-stale) and carries an auditable
    // reason; the live set is exactly the allowance set, so the scan really saw
    // the three singleton handles and no camelCase table escaped unallowed.
    for (const a of CONST_UPPER_ALLOWED) {
      expect(a.reason.trim().length).toBeGreaterThanOrEqual(20);
      expect(
        live.has(`${a.file}:${a.name}`),
        `${a.file}:${a.name} is a stale allowance - the camelCase module-level object literal is gone, delete the row`,
      ).toBe(true);
    }
    expect(live.size).toBe(CONST_UPPER_ALLOWED.length);
  });

  it("RED: a module-level const object literal that is not UPPER_SNAKE is reported", () => {
    const v = scanSource(
      "probe.ts",
      "const methodTable = { crop() {} };\nconst METHOD_TABLE = { crop() {} };\nconst store = new Map();",
    );
    expect(v.some(x => x.rule === "constUpper" && x.name === "methodTable")).toBe(true);
    expect(v.some(x => x.rule === "constUpper" && x.name === "METHOD_TABLE")).toBe(
      false,
    );
    expect(v.some(x => x.rule === "constUpper" && x.name === "store")).toBe(false);
    // A function-local object literal handle is not module-level, so it is not
    // a table and stays camelCase.
    const local = scanSource(
      "probe.ts",
      "function f() { const styleDefaults = { a: 1 }; return styleDefaults; }",
    );
    expect(local).toEqual([]);
    // An as-const object literal stays on the static-data arm and is a table,
    // so a camelCase name is a constUpper violation (RED: if the as-const arm
    // ever stopped recognizing as-const as static data, this probe would turn
    // green and stop guarding the rule).
    const asConst = scanSource("probe.ts", "const foo = { a: 1 } as const;");
    expect(asConst.some(x => x.rule === "constUpper" && x.name === "foo")).toBe(true);
  });

  it("keeps the acronym baseline exact, non-empty and non-stale", () => {
    expect(Object.keys(ACRONYM_BASELINE).length).toBeGreaterThan(0);
    const acronym = acronymCounts(sources);
    for (const [file, row] of Object.entries(ACRONYM_BASELINE)) {
      expect(
        acronym.get(file),
        `${file}: baseline entry must still violate (file or count drifted)`,
      ).toBe(row.count);
      expect(row.reason.trim().length).toBeGreaterThanOrEqual(20);
    }
  });

  it("RED: an acronym run in a declaration is reported", () => {
    expect(acronymRun("LayerAPI")).toBe("API");
    expect(acronymRun("baseURL")).toBe("URL");
    expect(acronymRun("layerID")).toBe("ID");
    expect(acronymRun("LayerApi")).toBeNull();
    expect(acronymRun("UiIntent")).toBeNull();
    expect(acronymRun("zIndex")).toBeNull();
    expect(acronymRun("ZArgs")).toBeNull();
    expect(acronymRun("setZOverride")).toBeNull();
    // scan-level: a new `const LayerAPI` is reported.
    const v = scanSource("probe.ts", "const LayerAPI = 1;");
    expect(v.some(x => x.rule === "acronym" && x.name === "LayerAPI")).toBe(true);
  });

  it("RED: a snake_case identifier is reported", () => {
    expect(hasSnake("foo_bar")).toBe(true);
    expect(hasSnake("fooBar")).toBe(false);
    expect(hasSnake("_foo")).toBe(false);
    expect(hasSnake("foo_")).toBe(true);
    // scan-level: a new `foo_bar` function is reported.
    const v = scanSource("probe.ts", "function foo_bar() {}");
    expect(v.some(x => x.rule === "snake" && x.name === "foo_bar")).toBe(true);
  });

  it("RED: a non-UPPER_SNAKE static constant is reported", () => {
    expect(isUpperSnake("MAX_LEVELS")).toBe(true);
    expect(isUpperSnake("MAX_Value")).toBe(false);
    expect(isUpperSnake("baseUrl")).toBe(false);
    // scan-level: a new `MAX_Value` constant is reported.
    const v = scanSource("probe.ts", "const MAX_Value = 5;");
    expect(v.some(x => x.rule === "constUpper" && x.name === "MAX_Value")).toBe(true);
  });

  it("RED: a parameter acronym is reported (params are in scope)", () => {
    // P2-1: function/arrow parameters are value declarations and are scanned,
    // so the CONFIG parameter (controlEnv.ts) is a reported acronym.
    const v = scanSource(
      "probe.ts",
      "const createControlEnv = (CONFIG: string, icon?: string): void => {};",
    );
    expect(v.some(x => x.rule === "acronym" && x.name === "CONFIG")).toBe(true);
    // A single-letter parameter (translator T) is a shorthand, not a decision.
    const t = scanSource("probe.ts", "const f = (T: string): string => T;");
    expect(t.filter(x => x.rule === "acronym" || x.rule === "firstLetter")).toEqual([]);
  });

  it("RED: an all-caps name on a non-const value is a violation", () => {
    // P3-3: all-caps is the constant shape and is only legal on a const;
    // `function FOO` / `let MAX` are camel-case violations (R1 + R2).
    const fn = scanSource("probe.ts", "function FOO() {}");
    expect(fn.some(x => x.rule === "acronym" && x.name === "FOO")).toBe(true);
    expect(fn.some(x => x.rule === "firstLetter" && x.name === "FOO")).toBe(true);
    const letV = scanSource("probe.ts", "let MAX = 5;");
    expect(letV.some(x => x.rule === "acronym" && x.name === "MAX")).toBe(true);
    expect(letV.some(x => x.rule === "firstLetter" && x.name === "MAX")).toBe(true);
    // A UPPER_SNAKE const is the legal all-caps shape.
    const ok = scanSource("probe.ts", "const MAX_LEVELS = 5;");
    expect(ok).toEqual([]);
  });

  it("RED: a non-class factory call is a value, not a class binding", () => {
    // P3-2: an ordinary PascalCase factory call is NOT a class binding; only a
    // class literal / constructor handle / control factory / class map is.
    const factory = scanSource("probe.ts", "const FooBar = makeWidget();");
    expect(factory.some(x => x.rule === "firstLetter" && x.name === "FooBar")).toBe(
      true,
    );
    // The narrowed class-like shapes stay legal.
    expect(scanSource("probe.ts", "const ModeClass = MODE_MAP[k];")).toEqual([]);
    expect(scanSource("probe.ts", "const Ctor = this.constructor;")).toEqual([]);
    expect(scanSource("probe.ts", "const C = class {};")).toEqual([]);
    expect(scanSource("probe.ts", "const LayerControl = defineControl();")).toEqual([]);
  });

  it("GREEN: legal names pass every rule", () => {
    // A call initializer is a handle (camelCase), a UPPER_SNAKE static const is
    // legal, a leading-underscore handle is a private field, and a camelCase
    // function is legal. Only a non-handle scalar const would be a violation.
    const v = scanSource(
      "probe.ts",
      "const layerApi = makeHandle(); function layerApiFn() {} const MAX_LEVELS = 5; const _privateHandle = makeHandle();",
    );
    expect(v).toEqual([]);
  });

  it("RED: a baseline row whose count grows is a violation", () => {
    const acronym = acronymCounts(sources);
    const withGrowth = new Map(acronym);
    const first = [...acronym.keys()][0];
    if (first) withGrowth.set(first, (acronym.get(first) ?? 0) + 1);
    const matches = [...withGrowth].map(([f, c]) => `${f}:${c}`);
    const expected = Object.entries(ACRONYM_BASELINE).map(
      ([f, row]) => `${f}:${row.count}`,
    );
    expect(matches).not.toEqual(expected);
  });
});
