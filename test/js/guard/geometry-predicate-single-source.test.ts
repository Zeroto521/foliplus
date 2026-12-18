// test/js/guard/geometry-predicate-single-source — geometry-family classification has one home.
//
// Point / path (Polygon before Polyline) family membership lives in
// core/layer/geometry.ts. A production module that spells its own
// `instanceof L.Marker|CircleMarker|Circle|Polyline|Polygon|Rectangle`
// classification is a second answer that can drift (a bare marker counted by
// one walk but not another, a polygon double-counted as a line). The scan
// strips comments, catches direct, window/globalThis/self-qualified and
// direct const/destructured alias forms, reports every offender outside the
// exact allowlist, and fails on a stale entry or a too-short reason. Two
// retained sites are carrier/DOM boundaries, not family classification, and
// each carries its reason.
//
// Known limit (deliberate, documented): a class obtained indirectly (for
// example returned from a helper or passed as a parameter under an alias that
// was never bound directly from L.*) is outside this lexical scan. Those
// aliases still have to be reviewed; the shared predicates remain the
// default and the tests pin the family behavior.
import { stripComments, walkProductionTs } from "./shared/source-scan.js";
import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const JS = resolve(process.cwd(), "foliplus", "js");
const CLASS_NAMES = "Marker|CircleMarker|Circle|Polyline|Polygon|Rectangle";
const L_GLOBAL = "(?:(?:window|globalThis|self)\\.)?L";

/** Direct instanceof, a direct const/let/var alias of a Leaflet class, and a
 *  destructured class binding are all second answers to the family question. */
const CLASSIFICATION_PATTERNS: readonly RegExp[] = [
  new RegExp(`\\binstanceof\\s+${L_GLOBAL}\\s*\\.\\s*(?:${CLASS_NAMES})\\b`, "g"),
  new RegExp(
    `\\b(?:const|let|var)\\s+[A-Za-z_$][\\w$]*\\s*=\\s*${L_GLOBAL}\\s*\\.\\s*(?:${CLASS_NAMES})\\b`,
    "g",
  ),
  new RegExp(
    `\\b(?:const|let|var)\\s*\\{[^}]*\\b(?:${CLASS_NAMES})\\b[^}]*\\}\\s*=\\s*${L_GLOBAL}\\b`,
    "g",
  ),
];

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

const copiesOf = (src: string): number =>
  CLASSIFICATION_PATTERNS.reduce(
    (n, pattern) => n + (src.match(pattern) ?? []).length,
    0,
  );

const offendersOf = (files: Record<string, string>): string[] =>
  Object.keys(files)
    .filter(stem => !(stem in ALLOWED))
    .filter(stem => copiesOf(files[stem]!) > 0)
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
    expect(copiesOf(files["core/layer/geometry.ts"]!)).toBeGreaterThanOrEqual(2);
    expect(files["core/layer/geometry.ts"]).toMatch(/const isPointGeometryLeaf\b/);
    expect(files["core/layer/geometry.ts"]).toMatch(/const isPathGeometryLeaf\b/);
  });

  it("keeps Leaflet class-list classification inside the shared predicates and carrier boundaries", () => {
    expect(offendersOf(files)).toEqual([]);
  });

  it("keeps the allowlist exact: every exception still needs its instanceof read", () => {
    const stale = Object.keys(ALLOWED).filter(
      stem => !files[stem] || copiesOf(files[stem]!) === 0,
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

  it("catches window/globalThis-qualified and direct alias forms (RED)", () => {
    const cases = [
      "const bad = (leaf: L.Layer) => leaf instanceof window.L.Polygon;",
      "const bad = (leaf: L.Layer) => leaf instanceof globalThis.L.CircleMarker;",
      "const M = L.Marker; const bad = (leaf: L.Layer) => leaf instanceof M;",
      "const M = window.L.Polyline; const bad = (leaf: L.Layer) => leaf instanceof M;",
      "const { Marker: M } = L; const bad = (leaf: L.Layer) => leaf instanceof M;",
    ];
    for (const [index, src] of cases.entries()) {
      const injected = {
        ...files,
        [`core/layer/injected-${index}.ts`]: src,
      };
      expect(offendersOf(injected)).toContain(`core/layer/injected-${index}.ts`);
    }
  });

  it("does not count a commented instanceof or alias as code", () => {
    const commented = stripComments(
      "// leaf instanceof L.Polyline\n// const M = L.Marker;\nconst x = 1;",
    );
    expect(copiesOf(commented)).toBe(0);
  });
});
