// test/js/guard/config-default-parity — live JS default constants mirror the Python schema fixture
//
// `test/js/config-fixture.ts` is generated from `python -m foliplus._config_schema`
// and pytest pins that projection, so the js job can read it without Python. A
// hand-written JS constant that is still a live consumer of the same default must
// match that fixture: otherwise Python and JS disagree about the offered schemes
// or the label typography even though every CONFIG field is serialized correctly.
// Four twins are pinned here: DEFAULT_SCHEMES, LABEL_SIZE.SIZE_DEFAULT,
// DEFAULT_LABEL_COLOR and the geocode provider fallback (resolveProvider()'s
// built-in id). The colour compare normalizes hex because Python #fff and the
// JS #ffffff are the same value after platform/color expansion. LocateControl
// has no JS `config.zoom ?? N` fallback; a second numeric default stays red.
//
// Tree guard, not a script module: registered under GUARD_TREE_SUBJECTS.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { resolveProvider } from "#core/geocode/index.js";
import { DEFAULT_SCHEMES } from "#core/value/index.js";
import { normalizeHexColor } from "#platform/color.js";
import { DEFAULT_LABEL_COLOR, LABEL_SIZE } from "#ui/index.js";

const FIXTURE = resolve(process.cwd(), "test/js/config-fixture.ts");

/** Read the HeatmapControl.schemes default out of the generated fixture. */
const fixtureHeatmap = (src: string): string => {
  const block = src.match(/  HeatmapControl: \{\n((?:^    .*\n)*)^  \},/m);
  expect(block).not.toBeNull();
  return block?.[1] ?? "";
};

const fixtureSchemes = (src: string): string[] => {
  const values = fixtureHeatmap(src).match(/schemes: \[([^\]]*)\]/);
  expect(values).not.toBeNull();
  return (values?.[1] ?? "")
    .split(",")
    .map(value => value.trim().replace(/^"|"$/g, ""))
    .filter(Boolean);
};

/** A scalar Heatmap default from the generated fixture, as literal text. */
const fixtureScalar = (src: string, field: string): string => {
  const m = fixtureHeatmap(src).match(new RegExp(`^    ${field}: (.+),$`, "m"));
  expect(m, `fixture has no HeatmapControl.${field}`).not.toBeNull();
  return m?.[1] ?? "";
};

const committedFixture = (): string =>
  readFileSync(FIXTURE, "utf8").replace(/\r\n?/g, "\n");

/** Read a scalar default from one control block of the generated fixture. */
const fixtureControlScalar = (src: string, control: string, field: string): string => {
  const block = src.match(
    new RegExp(`  ${control}: \\{\\n((?:^    .*\\n)*)^  \\},`, "m"),
  );
  expect(block, `fixture has no ${control} block`).not.toBeNull();
  const m = block?.[1].match(new RegExp(`^    ${field}: (.+),$`, "m"));
  expect(m, `fixture has no ${control}.${field}`).not.toBeNull();
  return m?.[1] ?? "";
};

const assertGeocodeProvider = (src: string, expected: string): void => {
  const actual = fixtureControlScalar(src, "SearchControl", "provider").replace(
    /^"|"$/g,
    "",
  );
  expect(actual, "SearchControl.provider vs resolveProvider() fallback").toBe(expected);
};

const assertSchemes = (src: string, schemes: readonly string[]): void => {
  expect(fixtureSchemes(src)).toEqual([...schemes]);
};

/** The expected value is explicit so a negative test can pass a drifted value
 *  without mutating the production constants. */
const assertLabelSize = (src: string, expected: number): void => {
  expect(Number(fixtureScalar(src, "label_size")), "LABEL_SIZE.SIZE_DEFAULT").toBe(
    expected,
  );
};

const assertLabelColor = (src: string, expected: string): void => {
  const actual = fixtureScalar(src, "label_color").replace(/^"|"$/g, "");
  expect(normalizeHexColor(actual), "DEFAULT_LABEL_COLOR").toBe(
    normalizeHexColor(expected),
  );
};

describe("Python schema default parity for live JS constants", () => {
  it("keeps DEFAULT_SCHEMES equal to the generated Heatmap schemes default", () => {
    assertSchemes(committedFixture(), DEFAULT_SCHEMES);
  });

  it("keeps LABEL_SIZE.SIZE_DEFAULT equal to the generated label_size default", () => {
    assertLabelSize(committedFixture(), LABEL_SIZE.SIZE_DEFAULT);
  });

  it("keeps DEFAULT_LABEL_COLOR equal to the generated label_color after normalization", () => {
    assertLabelColor(committedFixture(), DEFAULT_LABEL_COLOR);
  });

  it("keeps resolveProvider()'s built-in kind equal to the generated Search provider default", () => {
    assertGeocodeProvider(committedFixture(), resolveProvider().kind);
  });

  it("keeps LocateControl free of a second zoom default", () => {
    const src = readFileSync(
      resolve(process.cwd(), "foliplus/js/control/LocateControl/logic.ts"),
      "utf8",
    );
    expect(src).not.toMatch(/config\.zoom\s*\?\?/);
  });

  it("rejects a drifted fixture scheme (negative fixture)", () => {
    const drifted = committedFixture().replace(
      /schemes: \[([^\]]*)\]/,
      `schemes: ["DriftedScheme"]`,
    );
    expect(drifted).not.toBe(committedFixture());
    expect(() => assertSchemes(drifted, DEFAULT_SCHEMES)).toThrow();
  });

  it("rejects a drifted JS scheme constant (negative fixture)", () => {
    const drifted = [...DEFAULT_SCHEMES.slice(0, -1), "DriftedScheme"];
    expect(() => assertSchemes(committedFixture(), drifted)).toThrow();
  });

  it("rejects a drifted fixture label_size (negative fixture)", () => {
    const drifted = committedFixture().replace(/(label_size: )\d+/, "$112");
    expect(drifted).not.toBe(committedFixture());
    expect(() => assertLabelSize(drifted, LABEL_SIZE.SIZE_DEFAULT)).toThrow();
  });

  it("rejects a drifted JS label_size constant (negative fixture)", () => {
    expect(() =>
      assertLabelSize(committedFixture(), LABEL_SIZE.SIZE_DEFAULT + 1),
    ).toThrow();
  });

  it("rejects a drifted fixture label_color (negative fixture)", () => {
    const drifted = committedFixture().replace(
      `label_color: "#fff"`,
      `label_color: "#000000"`,
    );
    expect(drifted).not.toBe(committedFixture());
    expect(() => assertLabelColor(drifted, DEFAULT_LABEL_COLOR)).toThrow();
  });

  it("rejects a drifted JS label_color constant (negative fixture)", () => {
    expect(() => assertLabelColor(committedFixture(), "#000000")).toThrow();
  });

  it("rejects a drifted Search provider default (negative fixture)", () => {
    const drifted = committedFixture().replace(
      /provider: "nominatim"/,
      'provider: "drifted"',
    );
    expect(drifted).not.toBe(committedFixture());
    expect(() => assertGeocodeProvider(drifted, resolveProvider().id)).toThrow();
  });

  it("rejects a drifted JS provider fallback (negative fixture)", () => {
    expect(() => assertGeocodeProvider(committedFixture(), "drifted")).toThrow();
  });
});
