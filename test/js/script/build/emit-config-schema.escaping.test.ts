// test/js/script/build/emit-config-schema.escaping.test.ts — literal and note
// escaping in the generated TS, split out of emit-config-schema.test.ts so
// that file stays under the 1200-line test-size limit.
import { VOCAB } from "./config-schema-vocab.fixture.js";
import { describe, expect, it } from "vitest";
import { buildConfigSchema } from "#script/build/emit-config-schema.mjs";

const SLOW = 30000;
const TEST_FP = "aaaaaaaaaaaa";

describe("literal and note escaping", () => {
  it(
    "JSON-escapes union literal values and keeps a note's comment terminator out of the JSDoc",
    async () => {
      const hostile = {
        version: 1,
        common: {
          mode: {
            ts: "union",
            values: ['a"b', "c\\d"],
            optional: true,
            nullable: false,
            dynamic: false,
          },
          kind: {
            ts: "union",
            name: "Mode",
            values: ['a"b', "c\\d"],
            optional: true,
            nullable: false,
            dynamic: false,
          },
          doc: {
            ts: "string",
            optional: true,
            nullable: false,
            dynamic: false,
            note: `${"x".repeat(60)} */ still the note`,
          },
        },
        controls: {},
      };
      const text = await buildConfigSchema(hostile, TEST_FP, VOCAB);
      // Prettier picks the quote that needs fewer escapes, so the literal may
      // come out as 'a"b' or "a\"b"; either spelling is valid TS, and the
      // backslash literal keeps its JSON escape.
      expect(text).toMatch(/mode\?: (?:'a"b'|"a\\"b") \| "c\\\\d";/);
      expect(text).toMatch(/type Mode = (?:'a"b'|"a\\"b") \| "c\\\\d";/);
      // A note containing a closing block-comment terminator falls back to a
      // `//` line comment: the note text stays intact and the generated file
      // carries no visible escape backslash.
      expect(text).toContain(`// ${"x".repeat(60)} */ still the note`);
      expect(text).not.toContain("*\\/");
    },
    SLOW,
  );
});
