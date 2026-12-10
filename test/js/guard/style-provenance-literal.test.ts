// test/js/guard/style-provenance-literal — StyleProvenance is one vocabulary in STYLE_PROVENANCE.
//
// Three value emit sites speak this vocabulary: dimensionRegistry.ts is where
// a dimension source is DECIDED (none / intent / author), styleQuery.ts prov()
// maps that source onto the host-facing snapshot (adding declared), and
// paintObservation.ts supplies the fallback when a channel is absent. Both
// types derive from the constant: StyleProvenance in const.ts (re-exported by
// query/type.ts), and DimensionValueSource in control/LayerControl/type.ts
// (the same tiers minus declared).
//
// "none" is deliberately NOT banned repo-wide: it is a generic word shared
// with capability tiers (CAP_TIER.NONE), CSS display:none, SVG fill, and
// uiIntent. Only the three emit blocks speak the provenance vocabulary, so
// only they are pinned. A bare quoted value there can drift from the
// constant without a type error - a typo stays green and the host page reads
// a value the constant no longer declares. Comments are stripped first:
// prose names all four words naturally and is not executable vocabulary.
import { nonVacuous } from "./shared/guardHygiene.js";
import { bareProvenance as bare } from "./shared/styleProvenance.js";
import { codeOnly } from "./shared/vocabulary-scan.js";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(".");
const CONST = "foliplus/js/core/layer/const.ts";
const STYLE_QUERY = "foliplus/js/control/LayerControl/domain/styleQuery.ts";
const PAINT = "foliplus/js/core/layer/paintObservation.ts";
const REGISTRY = "foliplus/js/control/LayerControl/ui/style/dimensionRegistry.ts";
const CONTROL_TYPE = "foliplus/js/control/LayerControl/type.ts";

const read = (rel: string): string =>
  codeOnly(readFileSync(resolve(ROOT, rel), "utf8"));

/** Only the executable provenance-emission blocks are in scope. */
const between = (src: string, start: string, end: string): string => {
  const from = src.indexOf(start);
  expect(from, `missing block start: ${start}`).toBeGreaterThanOrEqual(0);
  const to = src.indexOf(end, from);
  expect(to, `missing block end: ${end}`).toBeGreaterThan(from);
  return src.slice(from, to + end.length);
};

const emitText = (): string =>
  [
    between(
      read(REGISTRY),
      "valueSource: (ui: LayerUI, layerId: string): DimensionValueSource => {",
      "        },\n      }\n    : base;",
    ),
    between(
      read(STYLE_QUERY),
      "const prov = (key: string): StyleProvenance => {",
      "};",
    ),
    between(
      read(PAINT),
      "const NO_SOURCE: Record<PaintChannel, StyleProvenance> = {",
      "};",
    ),
    between(read(PAINT), "source: style", ": NO_SOURCE,"),
  ].join("\n");

const isDerivedType = (src: string): boolean =>
  /type StyleProvenance = \(typeof STYLE_PROVENANCE\)\[keyof typeof STYLE_PROVENANCE\];/.test(
    src,
  );

const isDerivedSourceType = (src: string): boolean =>
  /type DimensionValueSource = Exclude<[\s\S]*?StyleProvenance[\s\S]*?typeof STYLE_PROVENANCE\.DECLARED[\s\S]*?>;/.test(
    src,
  );

describe("StyleProvenance vocabulary single source", () => {
  it("owns all four values in STYLE_PROVENANCE", () => {
    const src = read(CONST);
    for (const [member, value] of [
      ["INTENT", "intent"],
      ["AUTHOR", "author"],
      ["DECLARED", "declared"],
      ["NONE", "none"],
    ]) {
      expect(src, `STYLE_PROVENANCE.${member}`).toContain(`${member}: "${value}"`);
    }
  });

  it("derives the StyleProvenance type from the constant", () => {
    expect(isDerivedType(read(CONST))).toBe(true);
  });

  it("derives DimensionValueSource from the same vocabulary", () => {
    expect(isDerivedSourceType(read(CONTROL_TYPE))).toBe(true);
  });

  it("emits provenance only through STYLE_PROVENANCE members", () => {
    const emitted = nonVacuous(emitText().split("\n"), "provenance emit blocks");
    expect(bare(emitted.join("\n"))).toEqual([]);
  });

  // Negative controls: a reintroduced bare literal and a hand-written union
  // must both be rejected, otherwise the two checks above prove nothing.
  it("rejects a bare provenance literal in an emit block (negative fixture)", () => {
    expect(bare('return "none";')).toEqual(['"none"']);
  });

  it("rejects a hand-written provenance union (negative fixture)", () => {
    expect(isDerivedType('type StyleProvenance = "intent" | "author";')).toBe(false);
  });

  it("rejects a hand-written DimensionValueSource union (negative fixture)", () => {
    expect(
      isDerivedSourceType('type DimensionValueSource = "intent" | "author";'),
    ).toBe(false);
  });
});
