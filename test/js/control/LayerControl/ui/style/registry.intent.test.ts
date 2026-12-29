// test/js/control/LayerControl/ui/style/registry.intent - the one intent >
// declared resolver: precedence, the declared-reader table and the guard that
// keeps raw intent/declared merges out of every other style module.
import { asInvalidInput } from "../../../../fixture.js";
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
  /** Raw intent > declared merges outside the resolver: a getIntent(...) call
   *  followed by ?? or || and a declared fallback. The call is read with
   *  balanced parentheses (an argument may contain ')'), newlines are flattened
   *  first, and both the camelCase readers and the DECLARED_ table count. A
   *  merge onto a non-declared derived value (size's firstAuthorRadius) and one
   *  hidden behind an intermediate variable are out of this guard's contract. */
  const rawMerges = (sources: Record<string, string>): string[] => {
    const hits: string[] = [];
    for (const [file, src] of Object.entries(sources)) {
      const flat = src.replace(/\s+/g, " ");
      for (const match of flat.matchAll(/\bgetIntent\s*\(/g)) {
        let i = (match.index ?? 0) + match[0].length;
        let depth = 1;
        while (i < flat.length && depth > 0) {
          if (flat[i] === "(") depth += 1;
          else if (flat[i] === ")") depth -= 1;
          i += 1;
        }
        const after = flat.slice(i, i + 60);
        if (/^\s*(?:\?\?|\|\|)\s*(?:DECLARED_|declared)/.test(after)) {
          hits.push(
            `${file}: ${flat.slice(match.index, i)}${after.trim().split(/[ (]/)[0]}`,
          );
        }
      }
    }
    return hits;
  };

  it("prefers a stored intent over the declared fallback", () => {
    const { ui } = initFixture();
    setIntent(ui, "layer-x", INTENT.FILL_COLOR, "#123456");
    expect(resolveIntent(ui, "layer-x", INTENT.FILL_COLOR)).toBe("#123456");
  });

  it("answers undefined for an intent key no dimension owns", () => {
    const { ui } = initFixture();
    expect(
      resolveIntent(
        ui,
        "layer-x",
        asInvalidInput<Parameters<typeof resolveIntent>[2]>("not.an.intent"),
      ),
    ).toBeUndefined();
  });

  it("keeps the fill fallback table on the declared readers", () => {
    expect(DECLARED_FILL[INTENT.FILL_COLOR]).toBe(declaredFillColor);
    expect(DECLARED_FILL[INTENT.FILL_OPACITY]).toBe(declaredFillOpacity);
    expect(DECLARED_FILL[INTENT.FILL_VALUE]).toBe(declaredValue);
  });

  it("spells the merge only in resolveIntent", () => {
    expect(rawMerges(styleSources())).toEqual([]);
    // Teeth: every spelling shape is caught, never silently allowed.
    expect(
      rawMerges({
        "probe.ts": [
          "const a = getIntent(ui, id, INTENT.FILL_COLOR) ?? declaredFillColor(ui, id);",
          "const b = getIntent(fn(x), INTENT.FILL_OPACITY) || DECLARED_FILL[INTENT.FILL_OPACITY];",
        ].join("\n"),
      }),
    ).toHaveLength(2);
    // Out of contract: a derived (non-declared) fallback is not a raw merge.
    expect(
      rawMerges({
        "probe.ts":
          "const c = getIntent(ui, id, INTENT.SIZE) ?? firstAuthorRadius(ui, id);",
      }),
    ).toEqual([]);
  });
});
