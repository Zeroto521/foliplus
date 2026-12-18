// test/js/guard/geometry-predicate-single-source — geometry-family classification has one home.
//
// Point / path (Polygon before Polyline) family membership lives in
// core/layer/geometry.ts. A production module that spells its own
// `instanceof L.Marker|CircleMarker|Circle|Polyline|Polygon|Rectangle`
// classification is a second answer that can drift (a bare marker counted by
// one walk but not another, a polygon double-counted as a line). The scan
// parses each file, follows direct, window/globalThis/self-qualified,
// computed (`L["Marker"]`), destructured, assignment and named-function-return
// aliases, reports every offender outside the exact allowlist, and fails on a
// stale entry or a too-short reason. Two retained sites are carrier/DOM
// boundaries, not family classification, and each carries its reason.
//
// Known limit (deliberate, documented): the alias closure is intra-file and
// lexical. A class that arrives through an import, a function parameter, a
// property of another object, or a helper in another module is outside it.
// Those aliases still have to be reviewed; the shared predicates remain the
// default and the tests pin the family behavior.
import { GEOMETRY_CLASSES, classificationHits } from "./shared/leafletClassRefs.js";
import { stripComments, walkProductionTs } from "./shared/source-scan.js";
import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const JS = resolve(process.cwd(), "foliplus", "js");

/** The regex scanner this guard replaced. Kept only as RED evidence that the
 *  AST rule catches forms the old one missed; it is not part of the guard. */
const LEGACY_PATTERNS: readonly RegExp[] = [
  /\binstanceof\s+(?:(?:window|globalThis|self)\.)?L\s*\.\s*(?:Marker|CircleMarker|Circle|Polyline|Polygon|Rectangle)\b/g,
  /\b(?:const|let|var)\s+[A-Za-z_$][\w$]*\s*=\s*(?:(?:window|globalThis|self)\.)?L\s*\.\s*(?:Marker|CircleMarker|Circle|Polyline|Polygon|Rectangle)\b/g,
  /\b(?:const|let|var)\s*\{[^}]*\b(?:Marker|CircleMarker|Circle|Polyline|Polygon|Rectangle)\b[^}]*\}\s*=\s*(?:(?:window|globalThis|self)\.)?L\b/g,
];

const legacyCopiesOf = (src: string): number =>
  LEGACY_PATTERNS.reduce((n, pattern) => n + (src.match(pattern) ?? []).length, 0);

const MIN_REASON_LENGTH = 24;

/** The one owner plus the two carrier/DOM boundaries that legitimately ask
 *  `instanceof L.Marker` / `L.Polygon` for a Leaflet object's DOM or fill
 *  capability. Every entry must still contain a match (stale check below) and
 *  carry a meaningful reason. */
const ALLOWED: Readonly<Record<string, string>> = {
  "core/layer/geometry.ts":
    "owner: the shared point/path family predicates themselves (Polygon before Polyline)",
  "core/layer/runtime/capabilityProbe.ts":
    "carrier capability boundary: marker-shadow pane needs only L.Marker and must survive a stripped Leaflet mock; areal fill is a write capability, not a geometry family",
  "core/layer/runtime/pane.ts":
    "DOM/shadow carrier: only L.Marker owns an icon and shadow pane; CircleMarker/Circle are point geometry but have no marker DOM to move",
};

const sources = (): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const file of walkProductionTs(JS)) {
    out[relative(JS, file).replace(/\\/g, "/")] = stripComments(
      readFileSync(file, "utf8"),
    );
  }
  return out;
};

const hitsOf = (src: string): string[] => classificationHits("injected.ts", src);

const offendersOf = (files: Record<string, string>): string[] =>
  Object.keys(files)
    .filter(stem => !(stem in ALLOWED))
    .filter(stem => hitsOf(files[stem]!).length > 0)
    .sort();

const reasonProblemsOf = (allowed: Readonly<Record<string, string>>): string[] =>
  Object.entries(allowed)
    .filter(
      ([, reason]) =>
        typeof reason !== "string" || reason.trim().length < MIN_REASON_LENGTH,
    )
    .map(([stem]) => stem)
    .sort();

describe("geometry-family predicates have one source", () => {
  const files = sources();

  it("scans a non-vacuous production tree", () => {
    expect(Object.keys(files).length).toBeGreaterThan(400);
    expect(files["core/layer/geometry.ts"]).toBeDefined();
    expect(hitsOf(files["core/layer/geometry.ts"]!).length).toBeGreaterThanOrEqual(2);
    expect(files["core/layer/geometry.ts"]).toMatch(/const isPointGeometryLeaf\b/);
    expect(files["core/layer/geometry.ts"]).toMatch(/const isPathGeometryLeaf\b/);
    expect(GEOMETRY_CLASSES.size).toBe(6);
  });

  it("keeps Leaflet class-list classification inside the shared predicates and carrier boundaries", () => {
    expect(offendersOf(files)).toEqual([]);
  });

  it("keeps the allowlist exact: every exception still needs its classification read", () => {
    const stale = Object.keys(ALLOWED).filter(
      stem => !files[stem] || hitsOf(files[stem]!).length === 0,
    );
    expect(stale).toEqual([]);
  });

  it("keeps every allowlist reason meaningful (non-empty and long enough)", () => {
    expect(reasonProblemsOf(ALLOWED)).toEqual([]);
    expect(reasonProblemsOf({ "core/x.ts": "" })).toEqual(["core/x.ts"]);
    expect(reasonProblemsOf({ "core/x.ts": "too short" })).toEqual(["core/x.ts"]);
  });

  it("reports an injected classification in another module (RED)", () => {
    const injected = {
      ...files,
      "core/layer/injected.ts":
        "const bad = (leaf: L.Layer) => leaf instanceof L.Marker;",
    };
    expect(offendersOf(injected)).toEqual(["core/layer/injected.ts"]);
  });

  it("catches computed, assignment, chained and function-return aliases the old scan missed (RED)", () => {
    // [name, source, an AST-only hit]. The legacy scan sees strictly fewer
    // hits than the AST closure for every case; for "new on alias" it does see
    // the alias binding, and the AST additionally reports the `new` use.
    const cases: ReadonlyArray<readonly [string, string, string]> = [
      [
        "computed member",
        'const bad = (leaf: L.Layer) => leaf instanceof L["Marker"];',
        "instanceof L.Marker",
      ],
      [
        "computed global member",
        'const bad = (leaf: L.Layer) => leaf instanceof window.L["Polygon"];',
        "instanceof L.Polygon",
      ],
      [
        "post-assignment alias",
        "let M; M = L.Marker; const bad = (leaf: L.Layer) => leaf instanceof M;",
        "instanceof M (alias of Marker)",
      ],
      [
        "chained alias",
        "let M; M = L.Marker; const N = M; const bad = (leaf: L.Layer) => leaf instanceof N;",
        "instanceof N (alias of Marker)",
      ],
      [
        "new on alias",
        "const M = L.Marker; const made = new M();",
        "new M (alias of Marker)",
      ],
      [
        "arrow return alias",
        "const helper = () => L.Marker; const M = helper(); const bad = (leaf: L.Layer) => leaf instanceof M;",
        "instanceof M (alias of Marker)",
      ],
      [
        "declaration return alias",
        "function helper() { return L.CircleMarker; } const M = helper(); const bad = (leaf: L.Layer) => leaf instanceof M;",
        "instanceof M (alias of CircleMarker)",
      ],
      [
        "computed destructuring",
        'const { ["Polygon"]: P } = L; const bad = (leaf: L.Layer) => leaf instanceof P;',
        "instanceof P (alias of Polygon)",
      ],
    ];
    for (const [name, src, expected] of cases) {
      const hits = hitsOf(src);
      expect(
        hits.some(hit => hit.includes(expected)),
        `${name}: ${hits}`,
      ).toBe(true);
      // At least one hit is beyond the legacy regex's reach.
      expect(legacyCopiesOf(src), name).toBeLessThan(hits.length);
    }
  });

  it("does not count factories, comments or strings as classification", () => {
    const clean = [
      "const marker = L.marker([1, 2]);",
      "// leaf instanceof L.Marker",
      'const text = "instanceof L.Marker";',
      "const { map: M } = L;",
    ];
    for (const src of clean) {
      expect(hitsOf(stripComments(src))).toEqual([]);
    }
  });
});
