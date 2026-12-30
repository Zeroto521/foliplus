// test/js/script/build/emit-config-schema.mirror.test.ts — the Python ↔ JS
// ShapeTag mirror, split out of emit-config-schema.test.ts so that file stays
// under the 1200-line test-size limit (this one covers a distinct aspect: the
// generator's render tables must mirror the Python enum, not the schema dump).
import { readFileSync } from "fs";
import { resolve } from "path";
import { describe, expect, it } from "vitest";
import { RENDER_MAP, SHAPE_PRIMITIVES } from "#script/build/emit-config-schema.mjs";

// The ShapeTag enum is the single source of truth: each member carries its
// TS render (`.ts`) and its leaf legality (`.is_shape_leaf`). The JS
// RENDER_MAP and SHAPE_PRIMITIVES must mirror it item by item, so a new
// member, a changed render or a changed leaf flag on one side fails the
// mirror instead of silently emitting a type the other side does not know.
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

// Non-enum tags the JS OBJECTS/RENDER_MAP legitimately carries (FOREIGN_TAGS
// minus NormalizerSpec, which is only a shape leaf, never a ts tag).
const FOREIGN = ["ControlPosition", "string | CustomProvider"];

const mirrorProblems = (source: string): string[] => {
  const members = parseTagMembers(source);
  if (members.size === 0) return ["no ShapeTag members parsed"];
  // The two tables are object literals without an index signature; index
  // them as Records so a string key is a legal lookup in the comparison.
  const renderMap = RENDER_MAP as Record<string, string | undefined>;
  const shapePrims = SHAPE_PRIMITIVES as Record<string, string | undefined>;
  const problems: string[] = [];
  for (const [value, { ts, leaf }] of members) {
    if (renderMap[value] !== ts) {
      problems.push(`RENDER_MAP[${value}] = ${renderMap[value]}, expected ${ts}`);
    }
    if (leaf) {
      if (shapePrims[value] !== ts) {
        problems.push(
          `SHAPE_PRIMITIVES[${value}] = ${shapePrims[value]}, expected ${ts}`,
        );
      }
    } else if (shapePrims[value] !== undefined) {
      problems.push(`non-leaf ${value} is a JS shape primitive`);
    }
  }
  for (const key of Object.keys(renderMap)) {
    if (!members.has(key) && !FOREIGN.includes(key)) {
      problems.push(`RENDER_MAP has unknown tag ${key}`);
    }
  }
  for (const key of Object.keys(shapePrims)) {
    if (!members.has(key) && key !== "NormalizerSpec") {
      problems.push(`SHAPE_PRIMITIVES has unknown leaf ${key}`);
    }
  }
  return problems;
};

describe("Python / JS ShapeTag mirror", () => {
  it("mirrors every ShapeTag member in RENDER_MAP and SHAPE_PRIMITIVES", () => {
    expect(mirrorProblems(pythonTagSource())).toEqual([]);
  });

  it("RED: a changed render string is caught", () => {
    const wrong = pythonTagSource().replace(
      '    ARRAY_NUMBER = "array_number", "number[]", True',
      '    ARRAY_NUMBER = "array_number", "number", True',
    );
    expect(wrong).not.toBe(pythonTagSource());
    expect(mirrorProblems(wrong)).toContain(
      "RENDER_MAP[array_number] = number[], expected number",
    );
  });

  it("RED: an extra unknown member is caught", () => {
    const extra = pythonTagSource() + '\n    BOGUS = "bogus", "bogus", False\n';
    const problems = mirrorProblems(extra);
    expect(problems.some(p => p.includes("bogus"))).toBe(true);
  });

  it("RED: a dropped member is caught by the RENDER_MAP over-scan", () => {
    const missing = pythonTagSource().replace(
      '    OBJECT_UNKNOWN = "object_unknown", "Record<string, unknown>", True\n',
      "",
    );
    expect(missing).not.toBe(pythonTagSource());
    expect(parseTagMembers(missing).has("object_unknown")).toBe(false);
    expect(mirrorProblems(missing)).toContain(
      "RENDER_MAP has unknown tag object_unknown",
    );
  });
});
