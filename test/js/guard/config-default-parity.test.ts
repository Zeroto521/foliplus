// test/js/guard/config-default-parity — live JS default constants mirror the Python schema fixture
//
// `test/js/config-fixture.ts` is generated from `python -m foliplus._config_schema`
// and pytest pins that projection, so the js job can read it without Python. A
// hand-written JS constant that is still a live consumer of the same list must
// match that fixture: otherwise Python and JS disagree about the offered values
// even though every CONFIG field is serialized correctly.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { DEFAULT_SCHEMES } from "#core/value/index.js";

const FIXTURE = resolve(process.cwd(), "test/js/config-fixture.ts");

/** Read the HeatmapControl.schemes default out of the generated fixture. */
const fixtureSchemes = (src: string): string[] => {
  const block = src.match(/  HeatmapControl: \{\n((?:^    .*\n)*)^  \},/m);
  expect(block).not.toBeNull();
  const values = block?.[1].match(/schemes: \[([^\]]*)\]/);
  expect(values).not.toBeNull();
  return (values?.[1] ?? "")
    .split(",")
    .map(value => value.trim().replace(/^"|"$/g, ""))
    .filter(Boolean);
};

const assertParity = (src: string, schemes: readonly string[]): void => {
  expect(fixtureSchemes(src)).toEqual([...schemes]);
};

const committedFixture = (): string =>
  readFileSync(FIXTURE, "utf8").replace(/\r\n?/g, "\n");

describe("Python schema default parity for live JS constants", () => {
  it("keeps DEFAULT_SCHEMES equal to the generated Heatmap schemes default", () => {
    assertParity(committedFixture(), DEFAULT_SCHEMES);
  });

  it("rejects a drifted fixture (negative fixture)", () => {
    const drifted = committedFixture().replace(
      /schemes: \[([^\]]*)\]/,
      'schemes: ["DriftedScheme"]',
    );
    expect(drifted).not.toBe(committedFixture());
    expect(() => assertParity(drifted, DEFAULT_SCHEMES)).toThrow();
  });

  it("rejects a drifted JS constant (negative fixture)", () => {
    const drifted = [...DEFAULT_SCHEMES.slice(0, -1), "DriftedScheme"];
    expect(() => assertParity(committedFixture(), drifted)).toThrow();
  });
});
