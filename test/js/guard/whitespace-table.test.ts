// test/js/guard/whitespace-table — one machine-readable table feeds both stacks.
//
// The Python and JS hosts disagree about whitespace in both directions, so both
// stacks normalise with their UNION. The union lives once, in
// foliplus/_whitespace.json: foliplus/_whitespace.py reads it at import and
// script/build/emit-whitespace.mjs renders the JS table from it. This guard
// fails when either derived side drifts from the source, and its teeth show a
// changed source or a hand-edited generated file turning it red.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { describe, expect, it } from "vitest";
import { SHARED_WHITESPACE_CODEPOINTS } from "#platform/whitespaceTable.js";
import {
  parseCodepoints,
  renderWhitespaceTable,
} from "#script/build/emit-whitespace.mjs";

const SOURCE = "foliplus/_whitespace.json";
const GENERATED = "foliplus/js/platform/whitespaceTable.ts";
/** LF-normalised read: a Windows checkout may carry CRLF, and the table's
 *  content is line-ending independent. */
const read = (path: string): string =>
  readFileSync(path, "utf8").replace(/\r\n/g, "\n");

/** The code points of the generated TS array, in order. */
const generatedCodepoints = (source: string): number[] => {
  const match =
    /const SHARED_WHITESPACE_CODEPOINTS: readonly number\[\] = \[([\s\S]*?)\];/.exec(
      source,
    );
  if (!match) throw new Error("generated whitespace table not found");
  return [...match[1].matchAll(/0x([0-9a-fA-F]+)/g)].map(match =>
    parseInt(match[1], 16),
  );
};

describe("the shared whitespace table", () => {
  const source = parseCodepoints(read(SOURCE));

  it("is the runtime table the JS helpers consume", () => {
    expect([...SHARED_WHITESPACE_CODEPOINTS]).toEqual(source);
  });

  it("contains every JS host whitespace code point", () => {
    const jsHost = new Set<number>();
    for (let codepoint = 0; codepoint <= 0x10ffff; codepoint++) {
      if (/\s/u.test(String.fromCodePoint(codepoint))) jsHost.add(codepoint);
    }
    for (const codepoint of jsHost) expect(source).toContain(codepoint);
    // The exact union needs Python's str.isspace(), so it is asserted where
    // Python runs: test/python/guard/test_face_vocabulary.py. No second
    // hand-written host list lives here.
    expect(source).toHaveLength(30);
  });

  it("is committed as the generator's current output", () => {
    expect(read(GENERATED)).toBe(renderWhitespaceTable(source));
  });

  it("reads a CRLF checkout as the same table", () => {
    const dir = mkdtempSync(join(tmpdir(), "whitespace-crlf-"));
    try {
      const file = join(dir, "table.json");
      const lf = read(SOURCE);
      expect(lf.length).toBeGreaterThan(0);
      writeFileSync(file, lf.replace(/\n/g, "\r\n"));
      expect(read(file)).toBe(lf);
      expect(read(file)).not.toContain("\r");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("is labelled as generated, naming its source and generator", () => {
    const text = read(GENERATED);
    expect(text).toContain("GENERATED from foliplus/_whitespace.json; do not edit.");
    expect(text).toContain("node script/build/emit-whitespace.mjs");
  });
});

describe("the table guard has teeth", () => {
  it("notices a changed source code point", () => {
    const mutated = read(SOURCE).replace("\n  28,", "\n  27,");
    expect(mutated).not.toBe(read(SOURCE));
    expect(parseCodepoints(mutated)).not.toEqual(parseCodepoints(read(SOURCE)));
    expect(renderWhitespaceTable(parseCodepoints(mutated))).not.toBe(read(GENERATED));
  });

  it("notices a hand-edited generated table", () => {
    const mutated = read(GENERATED).replace("0x1c,", "0x1d,");
    expect(mutated).not.toBe(read(GENERATED));
    expect(generatedCodepoints(mutated)).not.toEqual(parseCodepoints(read(SOURCE)));
  });

  it("refuses a malformed source", () => {
    expect(() => parseCodepoints("{}")).toThrow(/JSON array/);
    expect(() => parseCodepoints("[]")).toThrow(/empty/);
    expect(() => parseCodepoints("[32, 9]")).toThrow(/sorted/);
    expect(() => parseCodepoints("[9, 9]")).toThrow(/sorted/);
    expect(() => parseCodepoints("[true]")).toThrow(/code point/);
    expect(() => parseCodepoints("[1114112]")).toThrow(/code point/);
  });
});
