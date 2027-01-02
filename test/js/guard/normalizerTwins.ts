// test/js/guard/normalizerTwins — the normalizer cross-stack twin subjects.
//
// The five normalizer limits, slot names and forbidden keys live in two
// runtimes (Python normalizer.py, JS normalizer.ts / protoSafe.ts). They are
// pinned in the one twin-literal-sync subjects table; this support module
// holds the subject definitions and the literal helpers they share with the
// rest of that table, so the table file stays under the test-size cap.
import {
  type TwinSubject,
  assertCrossLangLiteral,
  readSource,
} from "./crossLangLiteral.js";
import { expect } from "vitest";
import { FORBIDDEN_KEYS as JS_FORBIDDEN_KEYS } from "#platform/protoSafe.js";

export const PY_NORMALIZER = "foliplus/_config_schema/normalizer.py";
export const JS_NORMALIZER = "foliplus/js/core/geocode/normalizer.ts";
export const JS_PROTO_SAFE = "foliplus/js/platform/protoSafe.ts";
export const PY_NORMALIZER_CASES = "test/data/core/geocode/normalizer_cases.json";

/** Quoted words out of a text fragment (Python tuple body or TS union). */
export const quotedWords = (raw: string): string[] =>
  [...raw.matchAll(/["']([^"']+)["']/g)].map(match => match[1]);

/** One normalizer limit from the shared cross-stack fixture, as text. */
export const normalizerLimit = (
  key: "max_nodes" | "max_depth" | "max_path_length",
): string => {
  const fixture = JSON.parse(readSource(PY_NORMALIZER_CASES)) as {
    limits: Record<string, number>;
  };
  return String(fixture.limits[key]);
};

/** Strip the quotes around a Python/TS string literal word. */
const bareWord = (word: string): string => word.trim().replace(/^["']|["']$/g, "");

/** Words out of a Python ``Literal[...]`` list, in declaration order. */
export const pyLiteralWords = (literal: string): string[] =>
  literal.split(",").map(bareWord).filter(Boolean);

/** Quoted values out of a JS const object body, in declaration order.
 *  A non-literal entry (e.g. ``DEFAULT: CONFIG.agg``) is a runtime default,
 *  not a vocabulary word, so it is excluded — but only when its key is in
 *  `skipNonLiteral`. A non-literal under any other key is a RED: a value the
 *  author meant to be part of the twin vocabulary would silently vanish from
 *  the comparison. */
export const jsObjectValues = (
  block: string,
  skipNonLiteral: string[] = [],
): string[] => {
  const skip = new Set(skipNonLiteral);
  const values: string[] = [];
  for (const entry of block.matchAll(/(\w+):\s*([^,}]+)/g)) {
    const key = entry[1];
    const value = entry[2].trim();
    const literal = value.match(/^["']([^"']+)["']$/);
    if (literal) {
      values.push(literal[1]);
    } else if (!skip.has(key)) {
      throw new Error(`jsObjectValues: ${key} has a non-literal value ${value}`);
    }
  }
  return values;
};

export const NORMALIZER_TWIN_SUBJECTS: readonly TwinSubject[] = [
  {
    name: "normalizer max nodes",
    reason:
      "the Python normalizer and the JS evaluator enforce one MAX_NODES bound and the shared fixture records it",
    py: { file: PY_NORMALIZER, locator: /^MAX_NODES\s*=\s*(\d+)\s*$/m },
    js: { file: JS_NORMALIZER, locator: /^const MAX_NODES = (\d+);/m },
    extras: [
      {
        name: "keeps the 256-node bound and matches the shared fixture",
        run: (py, js) => {
          expect([py, js]).toEqual(["256", "256"]);
          expect(normalizerLimit("max_nodes")).toBe(js);
        },
      },
    ],
  },
  {
    name: "normalizer max depth",
    reason:
      "the Python normalizer and the JS evaluator enforce one MAX_DEPTH bound and the shared fixture records it",
    py: { file: PY_NORMALIZER, locator: /^MAX_DEPTH\s*=\s*(\d+)\s*$/m },
    js: { file: JS_NORMALIZER, locator: /^const MAX_DEPTH = (\d+);/m },
    extras: [
      {
        name: "keeps the 32-level bound and matches the shared fixture",
        run: (py, js) => {
          expect([py, js]).toEqual(["32", "32"]);
          expect(normalizerLimit("max_depth")).toBe(js);
        },
      },
    ],
  },
  {
    name: "normalizer max path length",
    reason:
      "the Python normalizer and the JS evaluator enforce one MAX_PATH_LENGTH bound and the shared fixture records it",
    py: { file: PY_NORMALIZER, locator: /^MAX_PATH_LENGTH\s*=\s*(\d+)\s*$/m },
    js: { file: JS_NORMALIZER, locator: /^const MAX_PATH_LENGTH = (\d+);/m },
    extras: [
      {
        name: "keeps the 512-character bound and matches the shared fixture",
        run: (py, js) => {
          expect([py, js]).toEqual(["512", "512"]);
          expect(normalizerLimit("max_path_length")).toBe(js);
        },
      },
    ],
  },
  {
    name: "normalizer slots",
    reason:
      "the Python normalizer slot tuple and the JS evaluator slot union name the same three slots",
    py: { file: PY_NORMALIZER, locator: /^SLOTS\s*=\s*\(([^)]*)\)/m },
    js: {
      file: JS_NORMALIZER,
      locator: /const slot = \(name: ("suggest" \| "search" \| "reverse")\) => \{/,
    },
    compare: (py, js) => {
      assertCrossLangLiteral(
        JSON.stringify(quotedWords(py)),
        JSON.stringify(quotedWords(js)),
        "normalizer slots",
      );
    },
    extras: [
      {
        name: "keeps the three slots in order",
        run: (py, js) => {
          expect(quotedWords(py)).toEqual(["suggest", "search", "reverse"]);
          expect(quotedWords(js)).toEqual(quotedWords(py));
        },
      },
    ],
  },
  {
    name: "normalizer forbidden keys",
    reason:
      "the Python normalizer and the JS proto-safe gate reject the same prototype-reaching key set",
    py: {
      file: PY_NORMALIZER,
      locator: /^FORBIDDEN_KEYS\s*=\s*frozenset\(\(([^)]*)\)\)/m,
    },
    js: {
      file: JS_PROTO_SAFE,
      locator: /const FORBIDDEN_KEYS: ReadonlySet<string> = new Set\(\[([\s\S]*?)\]\)/,
    },
    compare: (py, js) => {
      assertCrossLangLiteral(
        JSON.stringify(pyLiteralWords(py).sort()),
        JSON.stringify(pyLiteralWords(js).sort()),
        "normalizer forbidden keys",
      );
    },
    extras: [
      {
        name: "pins the three prototype-reaching keys and the runtime set",
        run: (py, js) => {
          const runtime = [...JS_FORBIDDEN_KEYS].sort();
          expect(runtime).toEqual(["__proto__", "constructor", "prototype"]);
          expect(runtime).toEqual(pyLiteralWords(py).sort());
          expect(runtime).toEqual(pyLiteralWords(js).sort());
        },
      },
    ],
  },
];
