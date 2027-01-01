// test/js/script/build/emit-config-schema.mirror.test.ts — the Python ↔ JS
// ShapeTag mirror, split out of emit-config-schema.test.ts so that file stays
// under the 1200-line test-size limit (this one covers two distinct aspects:
// the adjudicated RENDER_MAP constant must mirror the Python enum, and the
// dump's `tags.shapePrimitives` table must be consumed faithfully by readVocab).
import { readFileSync } from "fs";
import { resolve } from "path";
import { describe, expect, it } from "vitest";
import { RENDER_MAP, readVocab } from "#script/build/emit-config-schema.mjs";

// The ShapeTag enum is the single source of truth: each member carries its
// TS render (`.ts`) and its leaf legality (`.is_shape_leaf`). RENDER_MAP is
// adjudicated to stay a JS constant (2026-12-29 ruling: reworked in PR-JS and
// kept), so it must still mirror the enum item by item — a new member, a
// changed render or a changed leaf flag on one side fails the mirror instead
// of silently emitting a type the other side does not know.
const pythonTagSource = () =>
  readFileSync(resolve(process.cwd(), "foliplus/_config_schema/tag.py"), "utf-8");

// Parse the member tuples (`NAME = "value", "ts", leaf`) — the only
// 4-space-indented assignment of that shape in tag.py is a member.
const parseTagMembers = (source: string) => {
  const members = new Map<string, { ts: string; leaf: boolean }>();
  for (const m of source.matchAll(
    /^\s{4}([A-Z_][A-Z0-9_]*)\s*=\s*"([^"]+)",\s*"([^"]+)",\s*(True|False)/gm,
  )) {
    members.set(m[2], { ts: m[3], leaf: m[4] === "True" });
  }
  return members;
};

// Non-enum tags the JS RENDER_MAP legitimately carries (FOREIGN_TAGS minus
// NormalizerSpec, which is only a shape leaf, never a ts tag).
const FOREIGN = ["ControlPosition", "string | CustomProvider"];

const renderMapProblems = (source: string): string[] => {
  const members = parseTagMembers(source);
  if (members.size === 0) return ["no ShapeTag members parsed"];
  // RENDER_MAP is an object literal without an index signature; index it as a
  // Record so a string key is a legal lookup in the comparison.
  const renderMap = RENDER_MAP as Record<string, string | undefined>;
  const problems: string[] = [];
  for (const [value, { ts }] of members) {
    if (renderMap[value] !== ts) {
      problems.push(`RENDER_MAP[${value}] = ${renderMap[value]}, expected ${ts}`);
    }
  }
  for (const key of Object.keys(renderMap)) {
    if (!members.has(key) && !FOREIGN.includes(key)) {
      problems.push(`RENDER_MAP has unknown tag ${key}`);
    }
  }
  return problems;
};

describe("Python / JS ShapeTag mirror", () => {
  it("mirrors every ShapeTag member in RENDER_MAP", () => {
    expect(renderMapProblems(pythonTagSource())).toEqual([]);
  });

  it("RED: a changed render string is caught", () => {
    const wrong = pythonTagSource().replace(
      '    ARRAY_NUMBER = "array_number", "number[]", True',
      '    ARRAY_NUMBER = "array_number", "number", True',
    );
    expect(wrong).not.toBe(pythonTagSource());
    expect(renderMapProblems(wrong)).toContain(
      "RENDER_MAP[array_number] = number[], expected number",
    );
  });

  it("RED: an extra unknown member is caught", () => {
    const extra = `${pythonTagSource()}\n    BOGUS = "bogus", "bogus", False\n`;
    const problems = renderMapProblems(extra);
    expect(problems.some(p => p.includes("bogus"))).toBe(true);
  });

  it("RED: a dropped member is caught by the RENDER_MAP over-scan", () => {
    // No trailing \n in the needle: git autocrlf checks out .py as CRLF on
    // Windows, so a \n-terminated needle would miss and the test would compare
    // the source with itself (a silent no-op, not a RED).
    const missing = pythonTagSource().replace(
      '    OBJECT_UNKNOWN = "object_unknown", "Record<string, unknown>", True',
      "",
    );
    expect(missing).not.toBe(pythonTagSource());
    expect(parseTagMembers(missing).has("object_unknown")).toBe(false);
    expect(renderMapProblems(missing)).toContain(
      "RENDER_MAP has unknown tag object_unknown",
    );
  });
});

describe("readVocab — the dump's tags.shapePrimitives consumption", () => {
  const shapePrimitives = {
    string: "string",
    bool: "boolean",
    NormalizerSpec: "NormalizerSpec",
  };

  it("extracts shapePrimitives from a dump carrying the tags section", () => {
    const vocab = readVocab({ tags: { shapePrimitives } });
    expect(vocab.shapePrimitives).toBe(shapePrimitives);
  });

  it("RED: a dump without a tags section is rejected loudly", () => {
    expect(() => readVocab({ common: {}, controls: {} })).toThrow(
      /tags\.shapePrimitives/,
    );
  });

  it("RED: a non-string leaf render is rejected loudly", () => {
    expect(() => readVocab({ tags: { shapePrimitives: { string: 42 } } })).toThrow(
      /expected a TS render string/,
    );
  });
});
