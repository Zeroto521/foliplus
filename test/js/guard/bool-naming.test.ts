// test/js/guard/bool-naming.test.ts — boolean declaration names must carry a
// boolean prefix: a bare adjective or participle used as a bool (active,
// focused, hidden, destroyed, running, ...) is RED and must be renamed to
// isX / hasX / canX.
//
// Rule: bare adjectives and past participles are NOT exempt.
// A boolean-semantic declaration — a variable, a parameter, a
// class field or an interface/type-literal member whose type is boolean or
// whose initializer is a true/false literal — whose name does not start with
// is/can/has/should/was/does/are/did and is a bare adjective or participle is a
// violation. A verb or noun used as a bool (collides, show, payload, capture,
// span, toWgs84, ...) is NOT a bare adjective and is never flagged.
//
// Scope: the whole production tree plus the test tree (`test/js`). The
// control/**, ui/** and core/layer/** directory exemptions (the sibling naming
// batches) were dropped in 2026-12-31 and their bare-adjective bools burned
// down; config-schema.ts is the generated CONFIG wire contract (snake_case by
// design, pinned by config-contract-key) and is exempt at file level. Test
// declarations are covered too: a test variable, parameter or local shape field
// with a bare adjective is renamed, except the exact contract-field allowlist
// (external Leaflet options, production getters/record fields the test shape
// mirrors).
//
// The remaining bare-adjective bools are a burn-down allowlist: one row per
// (file, name) with the exact declaration count and a reason. A row that
// grows, a row that stops matching, or a new bare-adjective bool that is not
// allowlisted is RED, so the table can only shrink.
import { sourceFile } from "./kit/ast.js";
import { productionSources, walkFiles } from "./kit/sourceScan.js";
import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();

// ── scope ─────────────────────────────────────────────────────────────────────

/** Generated CONFIG wire contract: snake_case keys are the cross-language
 *  payload (pinned by config-contract-key), not a JS naming choice. */
const EXEMPT_FILES = new Set(["foliplus/js/config-schema.ts"]);

const isExempt = (file: string): boolean => EXEMPT_FILES.has(file);

// ── predicate ─────────────────────────────────────────────────────────────────

/** A bool name already on the boolean prefix is compliant by construction. */
const BOOL_PREFIX = /^(is|can|has|should|was|does|are|did)[A-Z_$]/;
const isCompliant = (name: string): boolean => BOOL_PREFIX.test(name);

/** A single lowercase word: the shape a bare participle/adjective has. A
 *  compound name (allowReserved, escPassthroughOnEditable, inTransaction) is a
 *  verb phrase or a deliberate compound and is judged by the adjective table. */
const isSingleLower = (name: string): boolean => /^[a-z][a-z0-9]*$/.test(name);

/** Base words that end in -ed/-ing but are NOT formed by adding the participle
 *  suffix to a verb stem (string, thing, ring, spring, ...): these are nouns or
 *  verb bases, not participles, and a bool named after one is a naming question
 *  outside the adjective rule. */
const BASE_WORD_DENY = new Set([
  "red",
  "bed",
  "led",
  "fed",
  "wed",
  "shed",
  "need",
  "seed",
  "feed",
  "deed",
  "speed",
  "indeed",
  "string",
  "thing",
  "ring",
  "spring",
  "wing",
  "king",
  "sing",
  "bring",
  "swing",
  "fling",
]);

const isParticiple = (name: string): boolean =>
  isSingleLower(name) && /(ed|ing)$/.test(name) && !BASE_WORD_DENY.has(name);

/** Non-participle bare adjectives and compound adjective phrases the suffix
 *  rule cannot see. One word per entry; a compound adjective (inFlight,
 *  alwaysVisible) is a single camelCase identifier and lives here. */
const ADJECTIVE_NAMES = new Set([
  "active",
  "visible",
  "interactive",
  "numeric",
  "open",
  "closed",
  "manual",
  "native",
  "valid",
  "ready",
  "live",
  "dirty",
  "clean",
  "empty",
  "full",
  "fresh",
  "stale",
  "busy",
  "idle",
  "quiet",
  // Adjective leaks reviewed in the 2027-01-01 AST pass (renamed to
  // isX / shouldX; the table keeps future bare uses RED).
  "custom",
  "draggable",
  "final",
  "immediate",
  "inline",
  "lossy",
  "multiple",
  "original",
  "present",
  "relocatable",
  "same",
  "silent",
  // Irregular past participles (no -ed/-ing suffix).
  "shown",
  "hidden",
  "done",
  "gone",
  "found",
  "lost",
  "built",
  "made",
  "seen",
  "taken",
  "broken",
  "chosen",
  "driven",
  "written",
  "kept",
  "sent",
  "held",
  "worn",
  "torn",
  // Compound adjective phrases (camelCase, not single-lower).
  "inFlight",
  "inTransaction",
  "pressInside",
  "alwaysVisible",
  "bottomWhenAbove",
  "atPoint",
  "inProgress",
  "inUse",
  "inView",
  "onScreen",
  "outOfBounds",
  "lightFace",
]);

/** True when a non-compliant bool name is a bare adjective or participle —
 *  the shape the boolean-prefix rule targets. */
const isBareAdjective = (name: string): boolean =>
  !isCompliant(name) && (isParticiple(name) || ADJECTIVE_NAMES.has(name));

// ── scan ──────────────────────────────────────────────────────────────────────

type BoolDecl = {
  readonly line: number;
  readonly name: string;
};

/** Is the type annotation boolean (possibly in a union)? */
const isBoolType = (typeNode: ts.TypeNode | undefined): boolean => {
  if (!typeNode) return false;
  if (typeNode.kind === ts.SyntaxKind.BooleanKeyword) return true;
  if (ts.isUnionTypeNode(typeNode)) {
    return typeNode.types.some(t => t.kind === ts.SyntaxKind.BooleanKeyword);
  }
  if (ts.isTypeReferenceNode(typeNode)) {
    return typeNode.typeName.getText(typeNode.getSourceFile()) === "boolean";
  }
  if (ts.isParenthesizedTypeNode(typeNode)) return isBoolType(typeNode.type);
  return false;
};

/** Is the initializer a true/false literal (possibly negated/parenthesized)? */
const isBoolInit = (init: ts.Node | undefined): boolean => {
  if (!init) return false;
  if (
    init.kind === ts.SyntaxKind.TrueKeyword ||
    init.kind === ts.SyntaxKind.FalseKeyword
  ) {
    return true;
  }
  if (ts.isPrefixUnaryExpression(init)) return isBoolInit(init.operand);
  if (ts.isParenthesizedExpression(init)) return isBoolInit(init.expression);
  return false;
};

/** Scan one source for boolean-semantic declarations and return the non-
 *  compliant ones. A declaration site is reported once per bool name. */
const scanSource = (file: string, src: string): BoolDecl[] => {
  if (isExempt(file)) return [];
  const sf = sourceFile(file, src);
  const out: BoolDecl[] = [];

  const lineOf = (node: ts.Node): number =>
    sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;

  const scan = (node: ts.Node): void => {
    if (ts.isPropertyDeclaration(node) || ts.isPropertySignature(node)) {
      if (
        ts.isIdentifier(node.name) &&
        (isBoolType(node.type) ||
          (ts.isPropertyDeclaration(node) && isBoolInit(node.initializer)))
      ) {
        out.push({ line: lineOf(node), name: node.name.text });
      }
    } else if (ts.isParameter(node)) {
      if (
        ts.isIdentifier(node.name) &&
        (isBoolType(node.type) || isBoolInit(node.initializer))
      ) {
        out.push({ line: lineOf(node), name: node.name.text });
      }
    } else if (ts.isVariableDeclaration(node)) {
      if (
        ts.isIdentifier(node.name) &&
        (isBoolType(node.type) || isBoolInit(node.initializer))
      ) {
        out.push({ line: lineOf(node), name: node.name.text });
      }
    }
    ts.forEachChild(node, scan);
  };

  scan(sf);
  return out.filter(d => isBareAdjective(d.name));
};

/** Per (file, name) bare-adjective bool counts, keyed repo-relative. */
const bareCounts = (sources: ReadonlyMap<string, string>): Map<string, number> => {
  const counts = new Map<string, number>();
  for (const [file, src] of sources) {
    for (const decl of scanSource(file, src)) {
      const key = `${file}:${decl.name}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  return counts;
};

// ── allowlist ─────────────────────────────────────────────────────────────────

/** Burn-down baseline of the deliberate bare-adjective bools: a public
 *  contract field, an external API member, or a backing field behind a
 *  compliant getter. One row per (file, name) with the exact declaration count
 *  and a reason. A count that grows, a row that stops matching, or a new
 *  bare-adjective bool is RED, so the table can only shrink. Reasons are
 *  >= 20 characters (auditable). */
const ALLOWLIST: Readonly<Record<string, { count: number; reason: string }>> = {
  "foliplus/js/core/interaction/suspend.ts:interactive": {
    count: 1,
    reason:
      "L.LayerOptions.interactive Leaflet external type member, not our declaration",
  },
};

/** The test-tree allowlist: declarations that mirror a production/external
 *  contract field rather than naming a local boolean. Exact (file, name) rows
 *  with the declaration count and an auditable reason. */
const TEST_ALLOWLIST: Readonly<Record<string, { count: number; reason: string }>> = {
  "test/js/control/LayerControl/domain/attribution.test.ts:retired": {
    count: 1,
    reason: "mirrors the production LayerSurface.retired getter that attribution reads",
  },
  "test/js/control/LayerControl/ui/focus/index.test.ts:interactive": {
    count: 1,
    reason:
      "Leaflet L.Path options.interactive external contract field read by production",
  },
  "test/js/control/MeasureControl/manager/index.filter.test.ts:touched": {
    count: 1,
    reason: "mirrors the persisted filter-record {touched, value} contract field",
  },
  "test/js/control/MeasureControl/manager/index.fixture.ts:touched": {
    count: 1,
    reason: "mirrors the persisted filter-record {touched, value} contract field",
  },
  "test/js/control/MeasureControl/manager/index.mode.test.ts:interactive": {
    count: 1,
    reason:
      "Leaflet L.Path options.interactive external contract field read by production",
  },
  "test/js/control/MeasureControl/mode/distance.test.ts:interactive": {
    count: 1,
    reason:
      "Leaflet L.Path options.interactive external contract field read by production",
  },
  "test/js/control/MeasureControl/mode/polygon.test.ts:interactive": {
    count: 1,
    reason:
      "Leaflet L.Path options.interactive external contract field read by production",
  },
  "test/js/script/build/emit-config-schema.ir.test.ts:exported": {
    count: 1,
    reason: "mirrors the buildSchemaIr IR result field produced by the emit script",
  },
};

/** Every `.ts` implementation file under test/js (ambient types excluded). */
const testSources = (root: string): ReadonlyMap<string, string> => {
  const out = new Map<string, string>();
  for (const abs of walkFiles(resolve(root, "test/js"), { extensions: [".ts"] })) {
    if (abs.endsWith(".d.ts")) continue;
    const rel = relative(root, abs).replaceAll("\\", "/");
    out.set(rel, readFileSync(abs, "utf8"));
  }
  return out;
};

// ── tests ─────────────────────────────────────────────────────────────────────

describe("boolean naming", () => {
  const sources = productionSources(ROOT);
  const tests = testSources(ROOT);
  // Parse the two trees once; every assertion below reads the same counts.
  const sourceCounts = bareCounts(sources);
  const testCounts = bareCounts(tests);
  it("scans the real naming-rule tree, not an empty walk", () => {
    expect(sources.size).toBeGreaterThan(100);
  });

  it("keeps every bare boolean name compliant or allowlisted", () => {
    const counts = sourceCounts;
    const actual = [...counts].map(([key, count]) => `${key}:${count}`);
    const expected = Object.entries(ALLOWLIST).map(
      ([key, row]) => `${key}:${row.count}`,
    );
    expect(
      actual,
      "bare-adjective bool counts must match the burn-down allowlist exactly",
    ).toEqual(expected);
  });

  it("scans the real test tree, not an empty walk", () => {
    expect(tests.size).toBeGreaterThan(500);
  });

  it("keeps every test bare boolean name compliant or allowlisted", () => {
    const counts = testCounts;
    const actual = [...counts].map(([key, count]) => `${key}:${count}`).sort();
    const expected = Object.entries(TEST_ALLOWLIST)
      .map(([key, row]) => `${key}:${row.count}`)
      .sort();
    expect(
      actual,
      "test bare-adjective bool counts must match the test allowlist exactly",
    ).toEqual(expected);
  });

  it("keeps the test allowlist exact, non-empty and non-stale", () => {
    expect(Object.keys(TEST_ALLOWLIST).length).toBeGreaterThan(0);
    const counts = testCounts;
    for (const [key, row] of Object.entries(TEST_ALLOWLIST)) {
      expect(
        counts.get(key),
        `${key}: allowlist entry must still be a bare-adjective bool (count drifted)`,
      ).toBe(row.count);
      expect(row.reason.trim().length).toBeGreaterThanOrEqual(20);
    }
  });

  it("RED: a new bare-adjective bool in a test file is reported", () => {
    const probe = scanSource("test/js/fake.test.ts", "let focused = false;");
    expect(probe.some(d => d.name === "focused")).toBe(true);
    // One injected file, merged onto the cached tree counts (no full rescan).
    const injected = bareCounts(
      new Map([["test/js/fake.test.ts", "const active: boolean = true;"]]),
    );
    const counts = new Map(testCounts);
    for (const [key, count] of injected) counts.set(key, count);
    expect([...counts.keys()]).toContain("test/js/fake.test.ts:active");
    // Growth against the exact allowlist is a violation, not a silent pass.
    const grown = new Map(testCounts);
    const first = [...grown.keys()][0];
    if (first) grown.set(first, (grown.get(first) ?? 0) + 1);
    const actual = [...grown].map(([k, c]) => `${k}:${c}`).sort();
    const expected = Object.entries(TEST_ALLOWLIST)
      .map(([k, row]) => `${k}:${row.count}`)
      .sort();
    expect(actual).not.toEqual(expected);
  });

  it("keeps the allowlist exact, non-empty and non-stale", () => {
    expect(Object.keys(ALLOWLIST).length).toBeGreaterThan(0);
    const counts = sourceCounts;
    for (const [key, row] of Object.entries(ALLOWLIST)) {
      expect(
        counts.get(key),
        `${key}: allowlist entry must still be a bare-adjective bool (count drifted)`,
      ).toBe(row.count);
      expect(row.reason.trim().length).toBeGreaterThanOrEqual(20);
    }
  });

  it("RED: a new bare-adjective bool is reported", () => {
    const focused = scanSource("probe.ts", "let focused = false;");
    expect(focused.some(d => d.name === "focused")).toBe(true);
    const running = scanSource("probe.ts", "let running = false;");
    expect(running.some(d => d.name === "running")).toBe(true);
    const active = scanSource("probe.ts", "let active: boolean = true;");
    expect(active.some(d => d.name === "active")).toBe(true);
    // A compound bare adjective (the inTransaction shape) is reported too.
    const inProgress = scanSource("probe.ts", "let inProgress = false;");
    expect(inProgress.some(d => d.name === "inProgress")).toBe(true);
  });

  it("GREEN: a compliant bool or a verb/noun bool is not reported", () => {
    const compliant = scanSource(
      "probe.ts",
      "let isFocused = false; let hasWritten = false; let canZoom = false;",
    );
    expect(compliant).toEqual([]);
    const verbs = scanSource(
      "probe.ts",
      "let collides = false; let show = false; let capture = false; let span = false; let toWgs84 = false;",
    );
    expect(verbs).toEqual([]);
    // A compound verb phrase (allowReserved) is not a bare adjective.
    const compound = scanSource("probe.ts", "let allowReserved = false;");
    expect(compound).toEqual([]);
    // A base word ending in -ed/-ing is not a participle.
    const base = scanSource("probe.ts", "let string = false;");
    expect(base).toEqual([]);
  });

  it("RED: an allowlist row whose count grows is a violation", () => {
    const counts = bareCounts(sources);
    const withGrowth = new Map(counts);
    const first = [...counts.keys()][0];
    if (first) withGrowth.set(first, (counts.get(first) ?? 0) + 1);
    const actual = [...withGrowth].map(([k, c]) => `${k}:${c}`);
    const expected = Object.entries(ALLOWLIST).map(([k, row]) => `${k}:${row.count}`);
    expect(actual).not.toEqual(expected);
  });
});
