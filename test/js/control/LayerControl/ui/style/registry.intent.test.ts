// test/js/control/LayerControl/ui/style/registry.intent - the one intent >
// declared resolver: precedence, the declared-reader table and the guard that
// keeps raw intent/declared merges out of every other style module.
import { initFixture } from "../fixture.js";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { globSync } from "tinyglobby";
import { describe, expect, it } from "vitest";
import { INTENT } from "#core/layer/index.js";
import { setIntent } from "#control/LayerControl/ui/intent.js";
import {
  DECLARED_FILL,
  declaredFillColor,
  declaredFillOpacity,
  declaredValue,
} from "#control/LayerControl/ui/style/fillValue.js";
import { resolveIntent } from "#control/LayerControl/ui/style/registry.js";

describe("resolveIntent: the one intent > declared merge", () => {
  /** Every production source of the style directory keyed by file name. */
  const styleSources = (): Record<string, string> => {
    const dir = join(process.cwd(), "foliplus/js/control/LayerControl/ui/style");
    const sources: Record<string, string> = {};
    for (const file of globSync({ cwd: dir, patterns: ["*.ts"] })) {
      sources[file] = readFileSync(join(dir, file), "utf8");
    }
    return sources;
  };
  /** Raw intent > declared merges outside the resolver: the stored value
   *  followed by a declared reader. Newlines are flattened first so a wrapped
   *  merge cannot hide from the scan. A merge onto a non-declared derived value
   *  (size's firstAuthorRadius) is out of this guard's contract. */
  const rawMerges = (sources: Record<string, string>): string[] =>
    Object.entries(sources).flatMap(([file, src]) =>
      [
        ...src.replace(/\s+/g, " ").matchAll(/\bgetIntent\([^)]*\)\s*\?\?\s*declared/g),
      ].map(match => `${file}: ${match[0]}`),
    );

  it("prefers a stored intent over the declared fallback", () => {
    const { ui } = initFixture();
    setIntent(ui, "layer-x", INTENT.FILL_COLOR, "#123456");
    expect(resolveIntent(ui, "layer-x", INTENT.FILL_COLOR)).toBe("#123456");
  });

  it("answers undefined for an intent key no dimension owns", () => {
    const { ui } = initFixture();
    expect(resolveIntent(ui, "layer-x", "not.an.intent" as never)).toBeUndefined();
  });

  it("keeps the fill fallback table on the declared readers", () => {
    expect(DECLARED_FILL[INTENT.FILL_COLOR]).toBe(declaredFillColor);
    expect(DECLARED_FILL[INTENT.FILL_OPACITY]).toBe(declaredFillOpacity);
    expect(DECLARED_FILL[INTENT.FILL_VALUE]).toBe(declaredValue);
  });

  it("spells the merge only in resolveIntent", () => {
    expect(rawMerges(styleSources())).toEqual([]);
    // Teeth: a raw merge in a consumer is caught, never silently allowed.
    expect(
      rawMerges({
        "probe.ts":
          "const x = getIntent(ui, id, INTENT.FILL_COLOR) ?? declaredFillColor(ui, id);",
      }),
    ).toHaveLength(1);
  });
});
