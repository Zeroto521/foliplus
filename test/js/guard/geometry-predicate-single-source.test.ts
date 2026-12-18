// test/js/guard/geometry-predicate-single-source — geometry-family classification has one home.
//
// Point / path (Polygon before Polyline) family membership lives in
// core/layer/geometry.ts. A production module that spells its own
// `instanceof L.Marker|CircleMarker|Circle|Polyline|Polygon|Rectangle`
// classification is a second answer that can drift (a bare marker counted by
// one walk but not another, a polygon double-counted as a line). The scan
// strips comments, reports every offender outside the exact allowlist, and
// fails on a stale allowlist entry. Two retained sites are carrier/DOM
// boundaries, not family classification, and each carries its reason.
import { stripComments, walkProductionTs } from "./shared/source-scan.js";
import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const JS = resolve(process.cwd(), "foliplus", "js");

const CLASSIFICATION =
  /\binstanceof\s+L\.(?:Marker|CircleMarker|Circle|Polyline|Polygon|Rectangle)\b/g;

/** The one owner plus the two carrier/DOM boundaries that legitimately ask
 *  `instanceof L.Marker` / `L.Polygon` for a Leaflet object's DOM or fill
 *  capability. Every entry must still contain a match (stale check below). */
const ALLOWED: Readonly<Record<string, string>> = {
  "core/layer/geometry.ts": "owner: the shared point/path family predicates themselves",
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

const copiesOf = (src: string): number => (src.match(CLASSIFICATION) ?? []).length;

const offendersOf = (files: Record<string, string>): string[] =>
  Object.keys(files)
    .filter(stem => !(stem in ALLOWED))
    .filter(stem => copiesOf(files[stem]!) > 0)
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

  it("reports an injected classification in another module (RED)", () => {
    const injected = {
      ...files,
      "core/layer/injected.ts":
        "const bad = (leaf: L.Layer) => leaf instanceof L.Marker;",
    };
    expect(offendersOf(injected)).toEqual(["core/layer/injected.ts"]);
  });

  it("does not count a commented instanceof as code", () => {
    const commented = stripComments("// leaf instanceof L.Polyline\nconst x = 1;");
    expect(copiesOf(commented)).toBe(0);
  });
});
